package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	maxModelResponseBytes = 2 << 20
	maxErrorDetailBytes   = 4 << 10
)

func decodeModelResponse(body io.Reader, result *chatCompletionResponse) error {
	raw, err := io.ReadAll(io.LimitReader(body, maxModelResponseBytes+1))
	if err != nil {
		return err
	}
	if len(raw) > maxModelResponseBytes {
		return fmt.Errorf("model response exceeds %d bytes", maxModelResponseBytes)
	}
	return json.Unmarshal(raw, result)
}

var openAIHTTPClient = newSafeOpenAIHTTPClient()

type OpenAICompatibleClient struct {
	baseURL        string
	apiKey         string
	extraHeaders   map[string]string
	client         *http.Client
	defaultTimeout time.Duration
	// fixedTemperature holds model keys that reject a custom temperature.
	fixedTemperature sync.Map
}

func NewOpenAICompatibleClient(baseURL, apiKey string, timeout time.Duration, extraHeaders map[string]string) *OpenAICompatibleClient {
	return newOpenAICompatibleClientWithHTTPClient(baseURL, apiKey, timeout, extraHeaders, openAIHTTPClient)
}

func newOpenAICompatibleClientWithHTTPClient(baseURL, apiKey string, timeout time.Duration, extraHeaders map[string]string, client *http.Client) *OpenAICompatibleClient {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	if client == nil {
		client = openAIHTTPClient
	}
	return &OpenAICompatibleClient{
		baseURL:        strings.TrimRight(baseURL, "/"),
		apiKey:         strings.TrimSpace(apiKey),
		extraHeaders:   cloneHeaders(extraHeaders),
		client:         client,
		defaultTimeout: timeout,
	}
}

func applyExtraHeaders(req *http.Request, extra map[string]string) {
	for key, value := range extra {
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if key == "" || value == "" {
			continue
		}
		if strings.ContainsAny(key, "\r\n") || strings.ContainsAny(value, "\r\n") {
			continue
		}
		switch strings.ToLower(key) {
		case "host", "content-length", "transfer-encoding", "connection":
			continue
		}
		req.Header.Set(key, value)
	}
}

type thinkingControl struct {
	Type string `json:"type"`
}

func disabledThinking(disable bool) *thinkingControl {
	if disable {
		return &thinkingControl{Type: "disabled"}
	}
	return nil
}

type chatCompletionRequest struct {
	Thinking    *thinkingControl `json:"thinking,omitempty"`
	Model       string           `json:"model"`
	Messages    []Message        `json:"messages"`
	Temperature *float64         `json:"temperature,omitempty"`
	MaxTokens   int              `json:"max_tokens,omitempty"`
}

type chatCompletionResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

// postChat sends a chat completion request. Some models only accept their
// default temperature, so a 400 naming that parameter is retried once without
// it and the model is remembered for the lifetime of the client.
func (c *OpenAICompatibleClient) postChat(ctx context.Context, payload chatCompletionRequest) (*http.Response, error) {
	if _, fixed := c.fixedTemperature.Load(payload.Model); fixed {
		payload.Temperature = nil
	}
	resp, err := c.sendChat(ctx, payload)
	if err != nil || resp.StatusCode != http.StatusBadRequest || payload.Temperature == nil {
		return resp, err
	}
	detail, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorDetailBytes))
	_ = resp.Body.Close()
	resp.Body = io.NopCloser(bytes.NewReader(detail))
	if !bytes.Contains(bytes.ToLower(detail), []byte("temperature")) {
		return resp, nil
	}

	payload.Temperature = nil
	resp, err = c.sendChat(ctx, payload)
	if err != nil {
		return nil, err
	}
	// Any other status, including rate limits, still means the parameter was the
	// cause of the first rejection.
	if resp.StatusCode != http.StatusBadRequest {
		c.fixedTemperature.Store(payload.Model, struct{}{})
	}
	return resp, nil
}

func (c *OpenAICompatibleClient) sendChat(ctx context.Context, payload chatCompletionRequest) (*http.Response, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal request: %w", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if c.apiKey != "" {
		httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	applyExtraHeaders(httpReq, c.extraHeaders)
	return c.client.Do(httpReq)
}

func (c *OpenAICompatibleClient) Check(ctx context.Context, req CheckRequest) (*CheckResult, error) {
	ctx, cancel := c.withRequestTimeout(ctx, req.Timeout)
	defer cancel()

	startedAt := time.Now()
	resp, err := c.postChat(ctx, chatCompletionRequest{
		Model:       req.Model,
		Thinking:    disabledThinking(req.DisableThinking),
		Messages:    append([]Message{{Role: "system", Content: req.SystemPrompt}}, req.Messages...),
		Temperature: &req.Temperature,
		MaxTokens:   req.MaxTokens,
	})
	if err != nil {
		return nil, fmt.Errorf("call llm: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
		return nil, providerHTTPError(resp, fmt.Errorf("llm status %d", resp.StatusCode))
	}

	var decoded chatCompletionResponse
	if err := decodeModelResponse(resp.Body, &decoded); err != nil {
		return nil, fmt.Errorf("decode llm response: %w", err)
	}
	if len(decoded.Choices) == 0 {
		return nil, fmt.Errorf("llm returned no choices")
	}

	verdicts, err := parseVerdicts(decoded.Choices[0].Message.Content)
	if err != nil {
		return nil, err
	}

	return &CheckResult{
		Verdicts:         verdicts,
		Model:            decoded.Model,
		LatencyMs:        int(time.Since(startedAt) / time.Millisecond),
		CostCents:        estimateCostCents(decoded.Usage.PromptTokens, decoded.Usage.CompletionTokens),
		PromptTokens:     decoded.Usage.PromptTokens,
		CompletionTokens: decoded.Usage.CompletionTokens,
	}, nil
}

func (c *OpenAICompatibleClient) withRequestTimeout(ctx context.Context, timeout time.Duration) (context.Context, context.CancelFunc) {
	if timeout <= 0 {
		timeout = c.defaultTimeout
	}
	if timeout <= 0 {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, timeout)
}

func estimateCostCents(promptTokens, completionTokens int) float64 {
	total := promptTokens + completionTokens
	if total <= 0 {
		return 0
	}
	return float64(total) * 0.001 / 100.0
}

func cloneHeaders(src map[string]string) map[string]string {
	if len(src) == 0 {
		return nil
	}
	dst := make(map[string]string, len(src))
	for key, value := range src {
		dst[key] = value
	}
	return dst
}

// Probe issues a minimal chat request to verify the model is reachable and
// responding. It does not parse verdicts; any 2xx with at least one choice
// counts as healthy.
func (c *OpenAICompatibleClient) Probe(ctx context.Context, modelKey string) (int, error) {
	temperature := 0.0
	startedAt := time.Now()
	resp, err := c.postChat(ctx, chatCompletionRequest{
		Model: modelKey,
		Messages: []Message{
			{Role: "system", Content: "你是内容审核探活测试。无论用户输入什么，请严格返回 JSON：{\"verdict\":\"normal\"}，不要加其他文字。"},
			{Role: "user", Content: "请严格返回 JSON。"},
		},
		Temperature: &temperature,
		MaxTokens:   32,
	})
	if err != nil {
		return 0, fmt.Errorf("call probe: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
		return 0, providerHTTPError(resp, fmt.Errorf("probe status %d", resp.StatusCode))
	}

	var decoded chatCompletionResponse
	if err := decodeModelResponse(resp.Body, &decoded); err != nil {
		return 0, fmt.Errorf("decode probe response: %w", err)
	}
	if len(decoded.Choices) == 0 {
		return 0, fmt.Errorf("probe returned no choices")
	}
	return int(time.Since(startedAt) / time.Millisecond), nil
}

// ChatRawResult is what the admin "test" button uses: the raw assistant text
// reply and latency. No JSON parsing, no verdict extraction.
type ChatRawResult struct {
	Model            string
	Content          string
	LatencyMs        int
	PromptTokens     int
	CompletionTokens int
	CostCents        float64
}

// Chat sends a plain chat request and returns the first assistant message as
// raw text. Used by the admin console's test button and any future free-form
// probe that needs the model's actual output rather than a strict verdict.
func (c *OpenAICompatibleClient) Chat(ctx context.Context, req CheckRequest) (*ChatRawResult, error) {
	ctx, cancel := c.withRequestTimeout(ctx, req.Timeout)
	defer cancel()

	startedAt := time.Now()
	resp, err := c.postChat(ctx, chatCompletionRequest{
		Model:       req.Model,
		Messages:    append([]Message{{Role: "system", Content: req.SystemPrompt}}, req.Messages...),
		Temperature: &req.Temperature,
		MaxTokens:   req.MaxTokens,
	})
	if err != nil {
		return nil, fmt.Errorf("call chat: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
		return nil, providerHTTPError(resp, fmt.Errorf("chat status %d", resp.StatusCode))
	}
	var decoded chatCompletionResponse
	if err := decodeModelResponse(resp.Body, &decoded); err != nil {
		return nil, fmt.Errorf("decode chat response: %w", err)
	}
	if len(decoded.Choices) == 0 {
		return nil, fmt.Errorf("chat returned no choices")
	}
	return &ChatRawResult{
		Model:            decoded.Model,
		Content:          decoded.Choices[0].Message.Content,
		LatencyMs:        int(time.Since(startedAt) / time.Millisecond),
		PromptTokens:     decoded.Usage.PromptTokens,
		CompletionTokens: decoded.Usage.CompletionTokens,
		CostCents:        estimateCostCents(decoded.Usage.PromptTokens, decoded.Usage.CompletionTokens),
	}, nil
}
