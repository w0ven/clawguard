package config

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/openclaw/clawguard/internal/store"
)

type GuardPolicy struct {
	Verify         VerifyPolicy         `json:"verify"`
	JoinProtection JoinProtectionPolicy `json:"join_protection"`
	Filter         FilterConfig         `json:"filter"`
	Messages       MessagesPolicy       `json:"messages"`
	AntiSpam       AntiSpamPolicy       `json:"anti_spam"`
	Warnings       WarningsConfig       `json:"warnings"`
	Logging        LoggingConfig        `json:"logging"`
	AI             AIPolicy             `json:"ai"`
	Feedback       ActionFeedbackPolicy `json:"feedback"`
}

// ActionFeedback 单个动作的群内反馈配置
type ActionFeedback struct {
	Enabled           bool   `json:"enabled"`
	Template          string `json:"template"`
	AutoDeleteSeconds int    `json:"auto_delete_seconds"`
	ReplyToMessage    bool   `json:"reply_to_message"`
	ParseMode         string `json:"parse_mode"`
}

// ActionFeedbackPolicy 各种动作的反馈配置
type ActionFeedbackPolicy struct {
	DeleteMsg      ActionFeedback `json:"delete_msg"`
	Mute           ActionFeedback `json:"mute"`
	Kick           ActionFeedback `json:"kick"`
	Ban            ActionFeedback `json:"ban"`
	Warn           ActionFeedback `json:"warn"`
	VerifyPass     ActionFeedback `json:"verify_pass"`
	VerifyFail     ActionFeedback `json:"verify_fail"`
	CASHit         ActionFeedback `json:"cas_hit"`
	TrustGraduated ActionFeedback `json:"trust_graduated"`
	AdminAction    ActionFeedback `json:"admin_action"`
}

type VerifyPolicy struct {
	Enabled           bool                 `json:"enabled"`
	Method            string               `json:"method"`
	TimeoutSeconds    int                  `json:"timeout_seconds"`
	FailAction        string               `json:"fail_action"`
	DeleteJoinMessage bool                 `json:"delete_join_message"`
	WelcomeMessage    WelcomeMessageConfig `json:"welcome_message"`
	CheckProfile      bool                 `json:"check_profile"`
	// ProfileCheckMode: keyword | ai | off
	ProfileCheckMode string   `json:"profile_check_mode"`
	ProfileBlacklist []string `json:"profile_blacklist"`
}

type WelcomeMessageConfig struct {
	Enabled            bool    `json:"enabled"`
	Template           *string `json:"template"`
	RulesLink          string  `json:"rules_link"`
	DeleteAfterSeconds int     `json:"delete_after_seconds"`
	ParseMode          string  `json:"parse_mode"`
}

func (w *WelcomeMessageConfig) UnmarshalJSON(data []byte) error {
	raw := strings.TrimSpace(string(data))
	switch raw {
	case "", "null":
		*w = WelcomeMessageConfig{}
		return nil
	}

	if len(raw) > 0 && raw[0] == '"' {
		var legacy string
		if err := json.Unmarshal(data, &legacy); err != nil {
			return err
		}
		*w = WelcomeMessageConfig{
			Enabled:            true,
			Template:           stringPtr(strings.TrimSpace(legacy)),
			DeleteAfterSeconds: DefaultPolicy.Verify.WelcomeMessage.DeleteAfterSeconds,
		}
		return nil
	}

	type alias WelcomeMessageConfig
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*w = WelcomeMessageConfig(decoded)
	return nil
}

func (w WelcomeMessageConfig) MarshalJSON() ([]byte, error) {
	type alias WelcomeMessageConfig
	return json.Marshal(alias(w))
}

type FilterConfig struct {
	Keywords                 FilterKeywordPolicy        `json:"keywords"`
	Regex                    FilterRegexPolicy          `json:"regex"`
	Links                    FilterLinksPolicy          `json:"links"`
	Usernames                FilterUsernamePolicy        `json:"usernames"`
	RequireUsername          FilterRequireUsernamePolicy `json:"require_username"`
	DeletedAccount           FilterDeletedAccountPolicy  `json:"deleted_account"`
	NewUser                  FilterNewUserPolicy        `json:"new_user"`
	NonTextMessages          string                     `json:"non_text_messages"`
	OtherBotsAction          string                     `json:"other_bots_action"` // "audit" | "kick" | "ban" | "off"
	BotWhitelist             []string                   `json:"bot_whitelist"`     // username (without @)
	BanBotInviterOnViolation bool                       `json:"ban_bot_inviter_on_violation"`
	BanSenderChats           bool                       `json:"ban_sender_chats"`
	SenderChatsAction        string                     `json:"sender_chats_action,omitempty"` // "delete" | "delete_ban"
}

// FilterDeletedAccountPolicy permanently bans users whose display name or
// username contains "Deleted Account" after Unicode/punctuation normalization.
type FilterDeletedAccountPolicy struct {
	Enabled bool `json:"enabled"`
}

type FilterKeywordPolicy struct {
	Enabled       bool     `json:"enabled"`
	List          []string `json:"list"`
	Action        string   `json:"action"`
	CaseSensitive bool     `json:"case_sensitive"`
}

type FilterRegexPolicy struct {
	Enabled  bool     `json:"enabled"`
	Patterns []string `json:"patterns"`
	Action   string   `json:"action"`
}

type FilterLinksPolicy struct {
	Enabled      bool     `json:"enabled"`
	Whitelist    []string `json:"whitelist"`
	Action       string   `json:"action"`
	ExemptAdmins bool     `json:"exempt_admins"`
}

type FilterUsernamePolicy struct {
	Enabled   bool     `json:"enabled"`
	Blacklist []string `json:"blacklist"`
	Action    string   `json:"action"`
}

type FilterRequireUsernamePolicy struct {
	Enabled           bool   `json:"enabled"`
	Scope             string `json:"scope"`
	MuteSeconds       int    `json:"mute_seconds"`
	AutoDeleteSeconds int    `json:"auto_delete_seconds"`
}

type FilterNewUserPolicy struct {
	Enabled bool `json:"enabled"`
	// DurationHours is kept for backward-compatible config shape. Ungraduated
	// restrictions are based on user_trust.status, not join age.
	DurationHours        int  `json:"duration_hours"`
	NoLinks              bool `json:"no_links"`
	NoForwards           bool `json:"no_forwards"`
	NoMedia              bool `json:"no_media"`
	NoInvites            bool `json:"no_invites"`
	MaxMessagesPerMinute int  `json:"max_messages_per_minute"`
}

type MessagesPolicy struct {
	KeywordReplies []KeywordReplyRule `json:"keyword_replies"`
}

type KeywordReplyButton struct {
	Text string `json:"text"`
	URL  string `json:"url"`
}

type KeywordReplyRule struct {
	ID                string               `json:"id"`
	Name              string               `json:"name"`
	Enabled           bool                 `json:"enabled"`
	MatchType         string               `json:"match_type"`
	Keywords          []string             `json:"keywords"`
	CaseSensitive     bool                 `json:"case_sensitive"`
	ReplyText         string               `json:"reply_text"`
	Buttons           []KeywordReplyButton `json:"buttons,omitempty"`
	AutoDeleteSeconds int                  `json:"auto_delete_seconds"`
	CooldownSeconds   int                  `json:"cooldown_seconds"`
	SkipAdmins        bool                 `json:"skip_admins"`
	ParseMode         string               `json:"parse_mode,omitempty"`
	TriggerCount      int64                `json:"trigger_count,omitempty"`
	LastTriggeredAt   *string              `json:"last_triggered_at,omitempty"`
}

type AntiSpamPolicy struct {
	CASEnabled bool               `json:"cas_enabled"`
	RateLimit  AntiSpamRatePolicy `json:"rate_limit"`
}

type AntiSpamRatePolicy struct {
	Enabled        bool   `json:"enabled"`
	MessagesPer10s int    `json:"messages_per_10s"`
	Action         string `json:"action"`
}

type WarningsConfig struct {
	Enabled     bool   `json:"enabled"`
	MaxWarns    int    `json:"max_warns"`
	ActionAtMax string `json:"action_at_max"`
	DecayDays   int    `json:"decay_days"`
}

type LoggingConfig struct {
	LogChatID *int64 `json:"log_chat_id"`
}

type AIPolicy struct {
	UnknownUsersAsNew      bool     `json:"unknown_users_as_new,omitempty"`
	DisableThinking        bool     `json:"disable_thinking,omitempty"`
	Enabled                bool     `json:"enabled"`
	ImageModerationEnabled bool     `json:"image_moderation_enabled"`
	PrimaryProvider        string   `json:"primary_provider"`
	PrimaryModel           string   `json:"primary_model"`
	FallbackChain          []string `json:"fallback_chain"`
	PrimaryModelRef        string   `json:"primary_model_ref,omitempty"`
	FallbackModelRefs      []string `json:"fallback_model_refs,omitempty"`
	CapabilityRequirements []string `json:"capability_requirements,omitempty"`
	AutoDegrade            bool     `json:"auto_degrade,omitempty"`
	ProbeEnabled           bool     `json:"probe_enabled,omitempty"`
	ProbeIntervalSeconds   int      `json:"probe_interval_seconds,omitempty"`
	Temperature            float64  `json:"temperature"`
	TimeoutMs              int      `json:"timeout_ms"`
	MaxRetries             int      `json:"max_retries"`
	GraduateAfterMessages  int      `json:"graduate_after_messages"`
	// DEPRECATED: 不再用于毕业判定，仅为向后兼容保留
	GraduateAfterDays       int               `json:"graduate_after_days"`
	PerUserDailyLimit       int               `json:"per_user_daily_limit"`
	SkipMessagesShorterThan int               `json:"skip_messages_shorter_than"`
	BatchWindowMs           int               `json:"batch_window_ms"`
	CacheTTLHours           int               `json:"cache_ttl_hours"`
	CustomRules             string            `json:"custom_rules,omitempty"`
	MessageRules            string            `json:"message_rules"`
	BioRules                string            `json:"bio_rules"`
	Thresholds              AIThresholds      `json:"thresholds"`
	ActionsByCategory       map[string]string `json:"actions_by_category"`
	TriggerKeywords         []string          `json:"trigger_keywords"`
	// 未毕业用户（new/suspicious）发言前，针对其 bio 做一次审核
	CheckProfileOnMessage  bool           `json:"check_profile_on_message"`
	ProfileOnMessageMode   string         `json:"profile_on_message_mode"` // "keyword" | "ai"
	BioCacheTTLMinutes     int            `json:"bio_cache_ttl_minutes"`   // 0 表示不缓存
	VideoModerationEnabled bool           `json:"video_moderation_enabled"`
	VideoMaxBytes          int64          `json:"video_max_bytes"`
	VideoMaxDurationSec    int            `json:"video_max_duration_sec"`
	VideoFrameCount        int            `json:"video_frame_count"`
	VideoConcurrency       int            `json:"video_concurrency"`
	IncludeVideoNote       bool           `json:"include_video_note"`
	AdKiller               AdKillerPolicy `json:"adkiller"`
}

// AdKillerPolicy is a text-only advertising prefilter that runs before the
// existing LLM moderation chain, including join and on-message bio checks.
// Score bands decide the action and must partition scores 0-100 without
// overlap or gaps. Anything unresolved, including API failure, falls through
// to later models unless on_failure=skip.
type AdKillerPolicy struct {
	Enabled        bool                `json:"enabled"`
	MinScore       int                 `json:"min_score"`
	TimeoutMs      int                 `json:"timeout_ms"`
	OnFailure      string              `json:"on_failure"` // fallback | skip
	EnabledChatIDs []int64             `json:"enabled_chat_ids"`
	ScoreBands     []AdKillerScoreBand `json:"score_bands"`
}

type AdKillerScoreBand struct {
	MinScore int    `json:"min_score"`
	MaxScore int    `json:"max_score"`
	Action   string `json:"action"`
}

type AIThresholds struct {
	Ban  float64 `json:"ban"`
	Mute float64 `json:"mute"`
	Warn float64 `json:"warn"`
	Flag float64 `json:"flag"`
}

var DefaultPolicy = GuardPolicy{
	Verify: VerifyPolicy{
		Enabled:           true,
		Method:            "button",
		TimeoutSeconds:    300,
		FailAction:        "kick",
		DeleteJoinMessage: true,
		WelcomeMessage: WelcomeMessageConfig{
			Enabled:            true,
			Template:           stringPtr("🎉 欢迎 {user_mention} 加入 {group_title}！\n\n👋 看一下群规，交流愉快。\n\n🔗 群规：{rules_link}\n📱 有问题私聊管理员：{admin_list}"),
			DeleteAfterSeconds: 300,
		},
		CheckProfile:     true,
		ProfileCheckMode: "keyword",
		ProfileBlacklist: []string{
			"加我私聊",
			"加微信",
			"加vx",
			"刷单",
			"代刷",
			"币圈",
		},
	},
	JoinProtection: DefaultJoinProtectionPolicy,
	Filter: FilterConfig{
		Keywords: FilterKeywordPolicy{
			Enabled: true,
			Action:  "delete_warn",
		},
		Regex: FilterRegexPolicy{
			Enabled: false,
			Action:  "delete_warn",
		},
		Links: FilterLinksPolicy{
			Enabled:      true,
			Whitelist:    []string{"t.me", "telegram.me", "telegram.org"},
			Action:       "delete_warn",
			ExemptAdmins: true,
		},
		Usernames: FilterUsernamePolicy{
			Enabled: false,
			Action:  "delete_warn",
		},
		RequireUsername: FilterRequireUsernamePolicy{
			Enabled:           true,
			Scope:             "ungraduated",
			MuteSeconds:       600,
			AutoDeleteSeconds: 180,
		},
		DeletedAccount: FilterDeletedAccountPolicy{
			Enabled: true,
		},
		NewUser: FilterNewUserPolicy{
			Enabled:              true,
			DurationHours:        24,
			NoLinks:              true,
			NoForwards:           true,
			NoMedia:              true,
			NoInvites:            false,
			MaxMessagesPerMinute: 5,
		},
		NonTextMessages:          "ai_review",
		OtherBotsAction:          "audit",
		BotWhitelist:             []string{},
		BanBotInviterOnViolation: false,
		BanSenderChats:           false,
		SenderChatsAction:        "delete_ban",
	},
	Messages: MessagesPolicy{
		KeywordReplies: []KeywordReplyRule{},
	},
	AntiSpam: AntiSpamPolicy{
		CASEnabled: true,
		RateLimit: AntiSpamRatePolicy{
			Enabled:        true,
			MessagesPer10s: 8,
			Action:         "mute_5m",
		},
	},
	Warnings: WarningsConfig{
		Enabled:     true,
		MaxWarns:    3,
		ActionAtMax: "kick",
		DecayDays:   30,
	},
	Logging: LoggingConfig{
		LogChatID: nil,
	},
	AI: AIPolicy{
		Enabled:                 false,
		ImageModerationEnabled:  false,
		PrimaryProvider:         "newapi",
		PrimaryModel:            "glm-5",
		FallbackChain:           []string{"newapi/minimax-m2.5", "newapi/claude-sonnet-4-6"},
		CapabilityRequirements:  []string{"moderation"},
		ProbeIntervalSeconds:    60,
		Temperature:             0,
		TimeoutMs:               10000,
		MaxRetries:              2,
		GraduateAfterMessages:   5,
		GraduateAfterDays:       7,
		PerUserDailyLimit:       50,
		SkipMessagesShorterThan: 5,
		BatchWindowMs:           500,
		CacheTTLHours:           24,
		Thresholds: AIThresholds{
			Ban:  0.9,
			Mute: 0.75,
			Warn: 0.5,
			Flag: 0.3,
		},
		CheckProfileOnMessage:  false,
		ProfileOnMessageMode:   "ai",
		BioCacheTTLMinutes:     10,
		VideoModerationEnabled: false,
		VideoMaxBytes:          20 * 1024 * 1024,
		VideoMaxDurationSec:    300,
		VideoFrameCount:        3,
		VideoConcurrency:       2,
		IncludeVideoNote:       false,
		ActionsByCategory: map[string]string{
			"招聘": "warn",
			"交友": "mute",
			"币圈": "ban",
			"刷单": "ban",
			"引流": "mute",
			"政治": "delete",
			"色情": "ban",
			"正常": "none",
			"ad": "warn",
		},
		AdKiller: AdKillerPolicy{
			Enabled:        false,
			MinScore:       81,
			TimeoutMs:      1500,
			OnFailure:      "fallback",
			EnabledChatIDs: []int64{},
			ScoreBands: []AdKillerScoreBand{
				{MinScore: 0, MaxScore: 80, Action: "none"},
				{MinScore: 81, MaxScore: 90, Action: "warn"},
				{MinScore: 91, MaxScore: 100, Action: "kick"},
			},
		},
	},
	Feedback: ActionFeedbackPolicy{
		DeleteMsg: ActionFeedback{
			Enabled:           false,
			Template:          "🧹 消息已清理 · {user_mention}\n原因：{reason}",
			AutoDeleteSeconds: 15,
			ReplyToMessage:    false,
		},
		Mute: ActionFeedback{
			Enabled:           true,
			Template:          "🔇 临时禁言 · {user_mention}\n时长：{duration} · 原因：{reason}",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    false,
		},
		Kick: ActionFeedback{
			Enabled:           true,
			Template:          "🚪 移出群聊 · {user_mention}\n原因：{reason}（遵守群规后可重新加入）",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    false,
		},
		Ban: ActionFeedback{
			Enabled:           true,
			Template:          "🚫 成员封禁 · {user_mention}\n原因：{reason}",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    false,
		},
		Warn: ActionFeedback{
			Enabled:           true,
			Template:          "⚠️ 违规警告 · {user_mention}（{current}/{limit}）\n原因：{reason}",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    true,
		},
		VerifyPass: ActionFeedback{
			Enabled:           false,
			Template:          "✅ 入群验证通过 · 欢迎 {user_mention} 加入，请遵守群规理性交流",
			AutoDeleteSeconds: 15,
			ReplyToMessage:    false,
		},
		VerifyFail: ActionFeedback{
			Enabled:           true,
			Template:          "⌛ 入群验证未通过 · {user_mention}\n原因：{reason}（已移出群聊，可重新申请）",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    false,
		},
		CASHit: ActionFeedback{
			Enabled:           true,
			Template:          "🛡 CAS 反垃圾拦截 · {user_mention} 命中黑名单，已移出封禁",
			AutoDeleteSeconds: 60,
			ReplyToMessage:    false,
		},
		TrustGraduated: ActionFeedback{
			Enabled:           false,
			Template:          "🎓 信任升级 · {user_mention} 已通过新成员观察期，解锁完整发言权限",
			AutoDeleteSeconds: 30,
			ReplyToMessage:    false,
		},
		AdminAction: ActionFeedback{
			Enabled:           true,
			Template:          "🛡 管理员处置 · {admin_mention} 对 {user_mention} 执行了「{action}」\n原因：{reason}",
			AutoDeleteSeconds: 30,
			ReplyToMessage:    false,
		},
	},
}

func LoadPolicy(ctx context.Context, queries *store.Queries, chatID int64) (GuardPolicy, error) {
	documents := make([][]byte, 0, 2)
	var globalRaw []byte

	globalConfig, err := queries.GetGlobalConfig(ctx)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return GuardPolicy{}, fmt.Errorf("get global config: %w", err)
	}
	if err == nil {
		globalRaw = globalConfig.Config
		documents = append(documents, globalRaw)
	}

	group, err := queries.GetGroupByChatID(ctx, chatID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return GuardPolicy{}, fmt.Errorf("get group config: %w", err)
	}
	if err == nil {
		documents = append(documents, group.Config)
	}

	policy, err := MergePolicyDocuments(documents...)
	if err != nil {
		return GuardPolicy{}, fmt.Errorf("merge guard policy: %w", err)
	}
	if len(globalRaw) > 0 {
		globalPolicy, globalErr := MergePolicyDocuments(globalRaw)
		if globalErr == nil {
			policy.AI.AdKiller = globalPolicy.AI.AdKiller
		}
	}
	return policy, nil
}

// MergePolicyDocuments overlays partial JSON policy documents on the built-in
// defaults in the supplied order. It is shared by runtime loading and config
// write validation so both paths use identical merge semantics.
func MergePolicyDocuments(documents ...[]byte) (GuardPolicy, error) {
	merged := map[string]any{}
	if err := mergeJSONBytesIntoMap(merged, mustJSON(DefaultPolicy)); err != nil {
		return GuardPolicy{}, err
	}
	for index, document := range documents {
		if err := mergeJSONBytesIntoMap(merged, document); err != nil {
			return GuardPolicy{}, fmt.Errorf("merge policy document %d: %w", index+1, err)
		}
	}

	raw, err := json.Marshal(merged)
	if err != nil {
		return GuardPolicy{}, fmt.Errorf("marshal merged policy: %w", err)
	}

	var policy GuardPolicy
	if err := json.Unmarshal(raw, &policy); err != nil {
		return GuardPolicy{}, fmt.Errorf("decode merged policy: %w", err)
	}

	applyVerifyDefaults(&policy.Verify)
	applyJoinProtectionDefaults(&policy.JoinProtection)
	applyFilterDefaults(&policy.Filter)
	applyMessagesDefaults(&policy.Messages)
	applyWarningsDefaults(&policy.Warnings)
	applyAIDefaults(&policy.AI)
	return policy, nil
}

func applyVerifyDefaults(policy *VerifyPolicy) {
	if policy == nil {
		return
	}
	policy.Method = strings.TrimSpace(policy.Method)
	if policy.Method == "" {
		policy.Method = DefaultPolicy.Verify.Method
	}
	if policy.TimeoutSeconds <= 0 {
		policy.TimeoutSeconds = DefaultPolicy.Verify.TimeoutSeconds
	}
	if policy.FailAction == "" {
		policy.FailAction = DefaultPolicy.Verify.FailAction
	}
	applyWelcomeDefaults(&policy.WelcomeMessage)
	// ProfileCheckMode fallback to keyword
	policy.ProfileCheckMode = strings.TrimSpace(policy.ProfileCheckMode)
	if policy.ProfileCheckMode == "" {
		policy.ProfileCheckMode = DefaultPolicy.Verify.ProfileCheckMode
	}
}

func applyWelcomeDefaults(policy *WelcomeMessageConfig) {
	if policy == nil {
		return
	}
	if policy.Template == nil || strings.TrimSpace(*policy.Template) == "" {
		policy.Template = DefaultPolicy.Verify.WelcomeMessage.Template
	}
	if policy.DeleteAfterSeconds < 0 {
		policy.DeleteAfterSeconds = DefaultPolicy.Verify.WelcomeMessage.DeleteAfterSeconds
	}
}

func applyFilterDefaults(policy *FilterConfig) {
	if policy == nil {
		return
	}
	if strings.TrimSpace(policy.NonTextMessages) == "" {
		policy.NonTextMessages = DefaultPolicy.Filter.NonTextMessages
	}
	policy.OtherBotsAction = strings.TrimSpace(strings.ToLower(policy.OtherBotsAction))
	switch policy.OtherBotsAction {
	case "off", "audit", "kick", "ban":
	default:
		policy.OtherBotsAction = DefaultPolicy.Filter.OtherBotsAction
	}
	policy.BotWhitelist = normalizeBotWhitelist(policy.BotWhitelist)
	if policy.Keywords.Action == "" {
		policy.Keywords.Action = DefaultPolicy.Filter.Keywords.Action
	}
	if policy.Links.Action == "" {
		policy.Links.Action = DefaultPolicy.Filter.Links.Action
	}
	if policy.Regex.Action == "" {
		policy.Regex.Action = DefaultPolicy.Filter.Regex.Action
	}
	if policy.Usernames.Action == "" {
		policy.Usernames.Action = DefaultPolicy.Filter.Usernames.Action
	}
	policy.RequireUsername.Scope = strings.TrimSpace(strings.ToLower(policy.RequireUsername.Scope))
	if policy.RequireUsername.Scope == "" {
		policy.RequireUsername.Scope = DefaultPolicy.Filter.RequireUsername.Scope
	}
	if policy.RequireUsername.MuteSeconds <= 0 {
		policy.RequireUsername.MuteSeconds = DefaultPolicy.Filter.RequireUsername.MuteSeconds
	}
	if policy.RequireUsername.AutoDeleteSeconds < 0 {
		policy.RequireUsername.AutoDeleteSeconds = DefaultPolicy.Filter.RequireUsername.AutoDeleteSeconds
	}
	if policy.NewUser.DurationHours <= 0 {
		policy.NewUser.DurationHours = DefaultPolicy.Filter.NewUser.DurationHours
	}
	if policy.NewUser.MaxMessagesPerMinute < 0 {
		policy.NewUser.MaxMessagesPerMinute = DefaultPolicy.Filter.NewUser.MaxMessagesPerMinute
	}
	policy.SenderChatsAction = strings.TrimSpace(strings.ToLower(policy.SenderChatsAction))
	if policy.SenderChatsAction == "" {
		policy.SenderChatsAction = DefaultPolicy.Filter.SenderChatsAction
	}
}

func normalizeBotWhitelist(values []string) []string {
	if len(values) == 0 {
		return []string{}
	}
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		username := strings.TrimPrefix(strings.TrimSpace(strings.ToLower(value)), "@")
		if username == "" {
			continue
		}
		if _, ok := seen[username]; ok {
			continue
		}
		seen[username] = struct{}{}
		out = append(out, username)
	}
	return out
}

func applyMessagesDefaults(policy *MessagesPolicy) {
	if policy == nil {
		return
	}
	if policy.KeywordReplies == nil {
		policy.KeywordReplies = []KeywordReplyRule{}
		return
	}
	for i := range policy.KeywordReplies {
		if len(policy.KeywordReplies[i].Buttons) == 0 {
			policy.KeywordReplies[i].Buttons = nil
			continue
		}
		clean := make([]KeywordReplyButton, 0, len(policy.KeywordReplies[i].Buttons))
		for _, btn := range policy.KeywordReplies[i].Buttons {
			text := strings.TrimSpace(btn.Text)
			link := strings.TrimSpace(btn.URL)
			if text == "" && link == "" {
				continue
			}
			clean = append(clean, KeywordReplyButton{Text: text, URL: link})
		}
		if len(clean) == 0 {
			policy.KeywordReplies[i].Buttons = nil
		} else {
			policy.KeywordReplies[i].Buttons = clean
		}
	}
}

func applyWarningsDefaults(policy *WarningsConfig) {
	if policy == nil {
		return
	}
	if policy.MaxWarns <= 0 {
		policy.MaxWarns = DefaultPolicy.Warnings.MaxWarns
	}
	if policy.ActionAtMax == "" {
		policy.ActionAtMax = DefaultPolicy.Warnings.ActionAtMax
	}
	if policy.DecayDays < 0 {
		policy.DecayDays = DefaultPolicy.Warnings.DecayDays
	}
}

func applyAIDefaults(policy *AIPolicy) {
	if policy == nil {
		return
	}
	if strings.TrimSpace(policy.PrimaryProvider) == "" {
		policy.PrimaryProvider = DefaultPolicy.AI.PrimaryProvider
	}
	if strings.TrimSpace(policy.PrimaryModel) == "" {
		policy.PrimaryModel = DefaultPolicy.AI.PrimaryModel
	}
	if policy.ProbeIntervalSeconds <= 0 {
		policy.ProbeIntervalSeconds = DefaultPolicy.AI.ProbeIntervalSeconds
	}
	if policy.TimeoutMs <= 0 {
		policy.TimeoutMs = DefaultPolicy.AI.TimeoutMs
	}
	if policy.MaxRetries < 0 {
		policy.MaxRetries = DefaultPolicy.AI.MaxRetries
	}
	if policy.GraduateAfterMessages <= 0 {
		policy.GraduateAfterMessages = DefaultPolicy.AI.GraduateAfterMessages
	}
	if policy.GraduateAfterDays <= 0 {
		policy.GraduateAfterDays = DefaultPolicy.AI.GraduateAfterDays
	}
	if policy.PerUserDailyLimit <= 0 {
		policy.PerUserDailyLimit = DefaultPolicy.AI.PerUserDailyLimit
	}
	if policy.SkipMessagesShorterThan <= 0 {
		policy.SkipMessagesShorterThan = DefaultPolicy.AI.SkipMessagesShorterThan
	}
	if policy.BatchWindowMs <= 0 {
		policy.BatchWindowMs = DefaultPolicy.AI.BatchWindowMs
	}
	if policy.CacheTTLHours <= 0 {
		policy.CacheTTLHours = DefaultPolicy.AI.CacheTTLHours
	}
	if policy.VideoMaxBytes <= 0 {
		policy.VideoMaxBytes = DefaultPolicy.AI.VideoMaxBytes
	}
	if policy.VideoMaxDurationSec <= 0 {
		policy.VideoMaxDurationSec = DefaultPolicy.AI.VideoMaxDurationSec
	}
	if policy.VideoFrameCount <= 0 {
		policy.VideoFrameCount = DefaultPolicy.AI.VideoFrameCount
	}
	if policy.VideoConcurrency <= 0 {
		policy.VideoConcurrency = DefaultPolicy.AI.VideoConcurrency
	}
	applyAIThresholdDefaults(&policy.Thresholds)
	applyAdKillerDefaults(&policy.AdKiller)
	if strings.TrimSpace(policy.MessageRules) == "" && strings.TrimSpace(policy.CustomRules) != "" {
		policy.MessageRules = policy.CustomRules
	}
	if strings.TrimSpace(policy.BioRules) == "" && strings.TrimSpace(policy.CustomRules) != "" {
		policy.BioRules = policy.CustomRules
	}
}

func applyAdKillerDefaults(policy *AdKillerPolicy) {
	if policy == nil {
		return
	}
	if policy.TimeoutMs <= 0 {
		policy.TimeoutMs = DefaultPolicy.AI.AdKiller.TimeoutMs
	}
	switch strings.ToLower(strings.TrimSpace(policy.OnFailure)) {
	case "fallback", "skip":
		policy.OnFailure = strings.ToLower(strings.TrimSpace(policy.OnFailure))
	default:
		policy.OnFailure = DefaultPolicy.AI.AdKiller.OnFailure
	}
	if policy.EnabledChatIDs == nil {
		policy.EnabledChatIDs = []int64{}
	}
	if len(policy.ScoreBands) == 0 {
		policy.ScoreBands = append([]AdKillerScoreBand(nil), DefaultPolicy.AI.AdKiller.ScoreBands...)
	}
	for i := range policy.ScoreBands {
		policy.ScoreBands[i].Action = normalizeAdKillerAction(policy.ScoreBands[i].Action)
	}
	lowest := 0
	found := false
	for _, band := range policy.ScoreBands {
		if band.Action == "none" || band.Action == "" {
			continue
		}
		if !found || band.MinScore < lowest {
			lowest = band.MinScore
			found = true
		}
	}
	if found {
		policy.MinScore = lowest
	} else if policy.MinScore <= 0 {
		policy.MinScore = DefaultPolicy.AI.AdKiller.MinScore
	}
}

func normalizeAdKillerAction(action string) string {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "warn", "delete_warn", "delete_and_warn":
		return "warn"
	case "mute", "mute_5m", "mute_1h", "delete_mute":
		return "mute"
	case "kick":
		return "kick"
	case "ban", "delete_ban":
		return "ban"
	case "delete":
		return "delete"
	default:
		return "none"
	}
}

func applyAIThresholdDefaults(policy *AIThresholds) {
	if policy == nil {
		return
	}
	if policy.Ban < 0 {
		policy.Ban = DefaultPolicy.AI.Thresholds.Ban
	}
	if policy.Mute < 0 {
		policy.Mute = DefaultPolicy.AI.Thresholds.Mute
	}
	if policy.Warn < 0 {
		policy.Warn = DefaultPolicy.AI.Thresholds.Warn
	}
	if policy.Flag < 0 {
		policy.Flag = DefaultPolicy.AI.Thresholds.Flag
	}
}

func mustJSON(v any) []byte {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return raw
}

func stringPtr(value string) *string {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return &value
}

func mergeJSONBytesIntoMap(dst map[string]any, raw []byte) error {
	if len(raw) == 0 {
		return nil
	}

	var src map[string]any
	if err := json.Unmarshal(raw, &src); err != nil {
		return err
	}

	deepMerge(dst, src)
	return nil
}

func deepMerge(dst, src map[string]any) {
	for key, value := range src {
		if value == nil {
			continue
		}

		srcMap, srcIsMap := value.(map[string]any)
		dstMap, dstIsMap := dst[key].(map[string]any)
		if srcIsMap && dstIsMap {
			// actions_by_category is a user-owned map rather than a nested policy
			// section. An explicit empty object must therefore clear defaults.
			if key == "actions_by_category" && len(srcMap) == 0 {
				dst[key] = srcMap
				continue
			}
			deepMerge(dstMap, srcMap)
			continue
		}

		dst[key] = value
	}
}
