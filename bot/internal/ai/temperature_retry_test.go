package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type temperatureServer struct {
	*httptest.Server
	bodies []map[string]any
}

func newTemperatureServer(t *testing.T, handle func(w http.ResponseWriter, hasTemperature bool)) *temperatureServer {
	t.Helper()
	s := &temperatureServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode request: %v", err)
		}
		s.bodies = append(s.bodies, body)
		_, hasTemperature := body["temperature"]
		handle(w, hasTemperature)
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *temperatureServer) client() *OpenAICompatibleClient {
	return newOpenAICompatibleClientWithHTTPClient(s.URL, "test", time.Second, nil, s.Server.Client())
}

func writeVerdict(w http.ResponseWriter) {
	fmt.Fprint(w, `{"choices":[{"message":{"content":"{\"verdict\":\"normal\"}"}}]}`)
}

func rejectTemperature(w http.ResponseWriter) {
	w.WriteHeader(http.StatusBadRequest)
	fmt.Fprint(w, `{"error":{"message":"invalid temperature: only 1 is allowed for this model"}}`)
}

func TestFixedTemperatureModelRetriesOnceAndIsRemembered(t *testing.T) {
	calls := map[string]func(*OpenAICompatibleClient) error{
		"moderation": func(c *OpenAICompatibleClient) error {
			_, err := c.Check(context.Background(), CheckRequest{Model: "m", Temperature: 0.1})
			return err
		},
		"probe": func(c *OpenAICompatibleClient) error {
			_, err := c.Probe(context.Background(), "m")
			return err
		},
		"chat": func(c *OpenAICompatibleClient) error {
			_, err := c.Chat(context.Background(), CheckRequest{Model: "m"})
			return err
		},
	}
	for name, call := range calls {
		t.Run(name, func(t *testing.T) {
			server := newTemperatureServer(t, func(w http.ResponseWriter, hasTemperature bool) {
				if hasTemperature {
					rejectTemperature(w)
					return
				}
				writeVerdict(w)
			})
			client := server.client()
			for i := 0; i < 2; i++ {
				if err := call(client); err != nil {
					t.Fatalf("call %d: %v", i+1, err)
				}
			}
			if len(server.bodies) != 3 {
				t.Fatalf("got %d requests, want 3 (rejected, retried, remembered)", len(server.bodies))
			}
			if _, ok := server.bodies[2]["temperature"]; ok {
				t.Fatal("remembered model still sent temperature")
			}
		})
	}
}

func TestTemperatureIsSentUnchangedToOtherModels(t *testing.T) {
	server := newTemperatureServer(t, func(w http.ResponseWriter, _ bool) { writeVerdict(w) })
	client := server.client()
	if _, err := client.Check(context.Background(), CheckRequest{Model: "m", Temperature: 0.1}); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Probe(context.Background(), "m"); err != nil {
		t.Fatal(err)
	}
	if len(server.bodies) != 2 || server.bodies[0]["temperature"] != 0.1 || server.bodies[1]["temperature"] != 0.0 {
		t.Fatalf("unexpected requests: %v", server.bodies)
	}
}

func TestUnrelatedBadRequestIsNotRetried(t *testing.T) {
	server := newTemperatureServer(t, func(w http.ResponseWriter, _ bool) {
		w.WriteHeader(http.StatusBadRequest)
		fmt.Fprint(w, `{"error":{"message":"context length exceeded"}}`)
	})
	_, err := server.client().Check(context.Background(), CheckRequest{Model: "m", Temperature: 0.1})
	var providerErr *ProviderError
	if !errors.As(err, &providerErr) || providerErr.StatusCode != http.StatusBadRequest {
		t.Fatalf("got %v, want provider status 400", err)
	}
	if len(server.bodies) != 1 {
		t.Fatalf("got %d requests, want 1", len(server.bodies))
	}
}

func TestRateLimitAfterTemperatureRetryIsReportedAndRemembered(t *testing.T) {
	server := newTemperatureServer(t, func(w http.ResponseWriter, hasTemperature bool) {
		if hasTemperature {
			rejectTemperature(w)
			return
		}
		w.WriteHeader(http.StatusForbidden)
	})
	client := server.client()
	for i := 0; i < 2; i++ {
		_, err := client.Check(context.Background(), CheckRequest{Model: "m", Temperature: 0.1})
		var providerErr *ProviderError
		if !errors.As(err, &providerErr) || providerErr.StatusCode != http.StatusForbidden {
			t.Fatalf("call %d: got %v, want provider status 403", i+1, err)
		}
	}
	if len(server.bodies) != 3 {
		t.Fatalf("got %d requests, want 3", len(server.bodies))
	}
}
