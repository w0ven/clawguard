//go:build integration

package bot

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openclaw/clawguard/internal/store"
	tele "gopkg.in/telebot.v3"
)

type cleanupRecoveryFaultTransport struct {
	mu                sync.Mutex
	base              *telegramMockTransport
	banCalls          int
	unbanCalls        int
	restrictCalls     int
	inspectCalls      int
	banMode           string
	unbanMode         string
	restrictMode      string
	memberRole        string
	inspectErrorBody  string
	inspectStatusCode int
	userID            int64
	afterBanAttempt   func(call int)
}

func (tr *cleanupRecoveryFaultTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	method := path.Base(req.URL.Path)
	switch method {
	case "kickChatMember":
		tr.mu.Lock()
		tr.banCalls++
		call, mode, hook := tr.banCalls, tr.banMode, tr.afterBanAttempt
		tr.mu.Unlock()
		if hook != nil {
			hook(call)
		}
		switch mode {
		case "dial-once":
			if call == 1 {
				return nil, &net.OpError{Op: "dial", Net: "tcp", Err: &net.DNSError{Err: "i/o timeout", Name: "telegram.test", IsTimeout: true}}
			}
		case "dial-always":
			return nil, &net.OpError{Op: "dial", Net: "tcp", Err: &net.DNSError{Err: "i/o timeout", Name: "telegram.test", IsTimeout: true}}
		case "http2-lost-once":
			if call == 1 {
				return nil, errors.New("http2: client connection lost")
			}
		case "read-reset-once":
			if call == 1 {
				return nil, &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}
			}
		case "read-reset-always":
			return nil, &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}
		case "bad-json":
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("<html>"))}, nil
		}
	case "unbanChatMember":
		tr.mu.Lock()
		tr.unbanCalls++
		call, mode := tr.unbanCalls, tr.unbanMode
		tr.mu.Unlock()
		switch mode {
		case "dial-once":
			if call == 1 {
				return nil, &net.OpError{Op: "dial", Net: "tcp", Err: &net.DNSError{Err: "i/o timeout", Name: "telegram.test", IsTimeout: true}}
			}
		case "read-reset-once":
			if call == 1 {
				return nil, &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}
			}
		case "read-reset-always":
			return nil, &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}
		}
	case "restrictChatMember":
		tr.mu.Lock()
		tr.restrictCalls++
		call, mode := tr.restrictCalls, tr.restrictMode
		tr.mu.Unlock()
		switch mode {
		case "dial-once":
			if call == 1 {
				return nil, &net.OpError{Op: "dial", Net: "tcp", Err: &net.DNSError{Err: "i/o timeout", Name: "telegram.test", IsTimeout: true}}
			}
		case "read-reset-once":
			if call == 1 {
				return nil, &net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}
			}
		}
	case "getChatMember":
		tr.mu.Lock()
		tr.inspectCalls++
		role, errBody, statusCode, uid := tr.memberRole, tr.inspectErrorBody, tr.inspectStatusCode, tr.userID
		tr.mu.Unlock()
		if errBody != "" {
			if statusCode == 0 {
				statusCode = 400
			}
			return &http.Response{StatusCode: statusCode, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(errBody))}, nil
		}
		if role == "" {
			role = "restricted-member"
		}
		var body string
		switch role {
		case "restricted-member":
			body = fmt.Sprintf(`{"ok":true,"result":{"user":{"id":%d,"is_bot":false,"first_name":"Brenda"},"status":"restricted","is_member":true,"until_date":0,"can_send_messages":false,"can_send_media_messages":false,"can_send_audios":false,"can_send_documents":false,"can_send_photos":false,"can_send_videos":false,"can_send_video_notes":false,"can_send_voice_notes":false,"can_send_polls":false,"can_send_other_messages":false,"can_add_web_page_previews":false,"can_invite_users":false,"can_change_info":false,"can_pin_messages":false,"can_manage_topics":false}}`, uid)
		case "left":
			body = fmt.Sprintf(`{"ok":true,"result":{"user":{"id":%d,"is_bot":false,"first_name":"Brenda"},"status":"left","is_member":false}}`, uid)
		case "kicked":
			body = fmt.Sprintf(`{"ok":true,"result":{"user":{"id":%d,"is_bot":false,"first_name":"Brenda"},"status":"kicked","is_member":false}}`, uid)
		default:
			body = fmt.Sprintf(`{"ok":true,"result":{"user":{"id":%d,"is_bot":false,"first_name":"Brenda"},"status":%q,"is_member":true}}`, uid, role)
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	}
	return tr.base.RoundTrip(req)
}

func setupCleanupRecovery(t *testing.T, userID int64) (*Service, *store.Queries, *cleanupRecoveryFaultTransport, *telegramMockTransport) {
	t.Helper()
	_, q, s, base := settlementFixture(t)
	tr := &cleanupRecoveryFaultTransport{base: base, userID: userID}
	b, err := tele.NewBot(tele.Settings{
		Token:   "123:TEST",
		URL:     "http://telegram.test",
		Offline: true,
		Client: &http.Client{
			Transport:     tr,
			Timeout:       8 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.verificationStartBot = b
	return s, q, tr, base
}

func TestVerificationExpiryKickDialRecoveryIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 301)
	tr.banMode = "dial-once"
	pending := settlementPending(t, q, 301, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || !result.RetryAt.IsZero() {
		t.Fatalf("expected immediate recovery, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 2 || tr.unbanCalls != 1 {
		t.Fatalf("expected 2 ban calls and 1 unban call, got ban=%d unban=%d", tr.banCalls, tr.unbanCalls)
	}
	state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "completed" || action != "kick" {
		t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
	}
	if _, err := q.GetPendingVerification(ctx, store.GetPendingVerificationParams{ChatID: pending.ChatID, UserID: pending.UserID}); err == nil {
		t.Fatal("pending verification should have been settled and deleted")
	}
}

func TestVerificationExpiryAllPreDispatchClearsDispatchAndRetriesIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 302)
	tr.banMode = "dial-always"
	pending := settlementPending(t, q, 302, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || result.RetryAt.IsZero() || strings.Contains(result.RetryReason, "administrator review") {
		t.Fatalf("expected retryable cooldown instead of manual review, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 3 || tr.unbanCalls != 0 {
		t.Fatalf("expected 3 ban attempts and 0 unban, got ban=%d unban=%d", tr.banCalls, tr.unbanCalls)
	}
	state, _, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "" {
		t.Fatalf("pre-dispatch failure must clear dispatch guard, got state=%q err=%v", state, err)
	}

	// Simulate network recovery on next worker pass after cooldown clears.
	s.markTelegramCleanupSuccess(ctx, pending.ChatID)
	tr.mu.Lock()
	tr.banMode = ""
	tr.mu.Unlock()
	result, err = s.HandleVerificationExpiry(ctx, pending)
	if err != nil || !result.RetryAt.IsZero() {
		t.Fatalf("expected settlement after recovery, got result=%+v err=%v", result, err)
	}
	state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "completed" || action != "kick" {
		t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
	}
}

func TestVerificationExpiryPostHandshakeMemberStillRestrictedRecoversIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 303)
	tr.banMode = "http2-lost-once"
	tr.memberRole = "restricted-member"
	pending := settlementPending(t, q, 303, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || !result.RetryAt.IsZero() {
		t.Fatalf("expected recovery when member still restricted in chat, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 2 || tr.inspectCalls != 1 || tr.unbanCalls != 1 {
		t.Fatalf("unexpected calls ban=%d inspect=%d unban=%d", tr.banCalls, tr.inspectCalls, tr.unbanCalls)
	}
	state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "completed" || action != "kick" {
		t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
	}
}

func TestVerificationExpiryPostHandshakeAlreadyLeftSettlesWithoutReplayIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 304)
	tr.banMode = "read-reset-once"
	tr.memberRole = "left"
	pending := settlementPending(t, q, 304, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || !result.RetryAt.IsZero() {
		t.Fatalf("expected already_absent settlement, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 1 || tr.unbanCalls != 0 || tr.inspectCalls != 1 {
		t.Fatalf("unexpected replay ban=%d unban=%d inspect=%d", tr.banCalls, tr.unbanCalls, tr.inspectCalls)
	}
	state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "completed" || action != "already_absent" {
		t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
	}
}

func TestVerificationExpiryPostHandshakeAlreadyKickedNeverUnbansIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 305)
	tr.banMode = "read-reset-once"
	tr.memberRole = "kicked"
	pending := settlementPending(t, q, 305, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || result.RetryAt.IsZero() || !strings.Contains(result.RetryReason, "administrator review") {
		t.Fatalf("expected conservative manual review for unconfirmed kicked member, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 1 || tr.unbanCalls != 0 || tr.inspectCalls != 1 {
		t.Fatalf("must not replay ban or unban: ban=%d unban=%d inspect=%d", tr.banCalls, tr.unbanCalls, tr.inspectCalls)
	}
	state, _, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "dispatched" {
		t.Fatalf("expected dispatched state, got %q err=%v", state, err)
	}
}

func TestVerificationExpiryUnbanNetworkRecoveryAvoidsPartialKickIntegration(t *testing.T) {
	for _, tc := range []struct {
		name           string
		unbanMode      string
		memberRole     string
		wantUnbanCalls int
	}{
		{"unban_dial_retry", "dial-once", "", 2},
		{"unban_reset_confirmed_left", "read-reset-once", "left", 1},
		{"unban_reset_still_kicked_retry", "read-reset-once", "kicked", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			uid := int64(310 + len(tc.name))
			s, q, tr, _ := setupCleanupRecovery(t, uid)
			tr.unbanMode = tc.unbanMode
			tr.memberRole = tc.memberRole
			pending := settlementPending(t, q, uid, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)

			result, err := s.HandleVerificationExpiry(ctx, pending)
			if err != nil || !result.RetryAt.IsZero() {
				t.Fatalf("expected kick recovery, got result=%+v err=%v", result, err)
			}
			if tr.banCalls != 1 || tr.unbanCalls != tc.wantUnbanCalls {
				t.Fatalf("ban=%d unban=%d wantUnban=%d", tr.banCalls, tr.unbanCalls, tc.wantUnbanCalls)
			}
			state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
			if err != nil || state != "completed" || action != "kick" {
				t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
			}
		})
	}
}

func TestVerificationExpiryReconcilesHistoricalDispatchedLeftMemberIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 320)
	tr.memberRole = "left"
	pending := settlementPending(t, q, 320, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)
	key := verificationCleanupKey(pending)
	claimed, _, err := q.BeginCleanupDispatch(ctx, key, pending.ChatID, pending.UserID, "verification:verify_timeout")
	if err != nil || !claimed {
		t.Fatalf("seed dispatched: %v", err)
	}

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || !result.RetryAt.IsZero() {
		t.Fatalf("expected read-only reconciliation for absent member, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 0 || tr.unbanCalls != 0 || tr.inspectCalls != 1 {
		t.Fatalf("reconciliation must be strictly read-only: ban=%d unban=%d inspect=%d", tr.banCalls, tr.unbanCalls, tr.inspectCalls)
	}
	state, action, err := q.CleanupDispatchState(ctx, key)
	if err != nil || state != "completed" || action != "already_absent" {
		t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
	}
	backlog, err := q.GetOperationsBacklog(ctx)
	if err != nil || backlog.DueCleanup != 0 {
		t.Fatalf("expected cleared backlog, got %+v err=%v", backlog, err)
	}
}

func TestVerificationExpiryHistoricalDispatchedPresentOrKickedRemainsManualIntegration(t *testing.T) {
	for i, role := range []string{"kicked", "restricted-member"} {
		t.Run(role, func(t *testing.T) {
			ctx := context.Background()
			uid := int64(325 + i)
			s, q, tr, _ := setupCleanupRecovery(t, uid)
			tr.memberRole = role
			pending := settlementPending(t, q, uid, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)
			key := verificationCleanupKey(pending)
			claimed, _, err := q.BeginCleanupDispatch(ctx, key, pending.ChatID, pending.UserID, "verification:verify_timeout")
			if err != nil || !claimed {
				t.Fatalf("seed dispatched: %v", err)
			}

			result, err := s.HandleVerificationExpiry(ctx, pending)
			if err != nil || result.RetryAt.IsZero() || !strings.Contains(result.RetryReason, "administrator review") {
				t.Fatalf("expected manual review held, got result=%+v err=%v", result, err)
			}
			if tr.banCalls != 0 || tr.unbanCalls != 0 || tr.inspectCalls != 1 {
				t.Fatalf("must not replay mutating calls: ban=%d unban=%d inspect=%d", tr.banCalls, tr.unbanCalls, tr.inspectCalls)
			}
			state, _, err := q.CleanupDispatchState(ctx, key)
			if err != nil || state != "dispatched" {
				t.Fatalf("expected dispatched state, got %q err=%v", state, err)
			}
		})
	}
}

func TestVerificationExpiryStopRetryWhenExemptedMidwayIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 330)
	tr.banMode = "dial-once"
	pending := settlementPending(t, q, 330, "turnstile_hcaptcha", `{"_failure_action":"kick"}`)
	tr.afterBanAttempt = func(call int) {
		if call == 1 {
			if _, err := q.UpsertGroupExemptUser(ctx, pending.ChatID, pending.UserID, "exempted midway", nil); err != nil {
				t.Error(err)
			}
		}
	}

	result, err := s.HandleVerificationExpiry(ctx, pending)
	if err != nil || result.RetryAt.IsZero() {
		t.Fatalf("expected retry aborted after exemption, got result=%+v err=%v", result, err)
	}
	if tr.banCalls != 1 || tr.unbanCalls != 0 {
		t.Fatalf("must not retry after user became exempt: ban=%d unban=%d", tr.banCalls, tr.unbanCalls)
	}
	state, _, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
	if err != nil || state != "" {
		t.Fatalf("pre-dispatch abort must clear dispatch guard, got state=%q err=%v", state, err)
	}
}

func TestPromptFailurePreDispatchPersistsForRetryIntegration(t *testing.T) {
	ctx := context.Background()
	s, q, tr, _ := setupCleanupRecovery(t, 335)
	tr.banMode = "dial-always"
	chat, user := &tele.Chat{ID: -90001}, &tele.User{ID: 335}
	if err := s.rememberMembershipSession(ctx, chat.ID, user.ID, "u335"); err != nil {
		t.Fatal(err)
	}
	p := keywordReplyPolicy("", 0)
	p.Verify.FailAction = "kick"

	if err := s.handleVerificationPromptFailure(ctx, chat, user, p, fmt.Errorf("prompt failed"), "u335"); err != nil {
		t.Fatalf("expected prompt failure to persist cleanup instead of returning manual review error: %v", err)
	}
	if tr.banCalls != 3 {
		t.Fatalf("expected 3 pre-dispatch ban attempts, got %d", tr.banCalls)
	}
	state, _, err := q.CleanupDispatchState(ctx, membershipCleanupKey("prompt_failure", chat.ID, user.ID, "u335"))
	if err != nil || state != "" {
		t.Fatalf("pre-dispatch prompt failure must clear dispatch guard, got state=%q err=%v", state, err)
	}
	pending, err := q.GetPendingVerification(ctx, store.GetPendingVerificationParams{ChatID: chat.ID, UserID: user.ID})
	if err != nil || pending.Method != "cleanup" {
		t.Fatalf("expected persisted cleanup pending verification, got %+v err=%v", pending, err)
	}
}

func TestVerificationExpiryBanAndMuteRecoveryIntegration(t *testing.T) {
	t.Run("ban_post_handshake_confirmed_kicked", func(t *testing.T) {
		ctx := context.Background()
		s, q, tr, _ := setupCleanupRecovery(t, 340)
		tr.banMode = "read-reset-once"
		tr.memberRole = "kicked"
		pending := settlementPending(t, q, 340, "turnstile_hcaptcha", `{"_failure_action":"ban"}`)

		result, err := s.HandleVerificationExpiry(ctx, pending)
		if err != nil || !result.RetryAt.IsZero() {
			t.Fatalf("expected ban confirmed via getChatMember, got result=%+v err=%v", result, err)
		}
		if tr.banCalls != 1 || tr.inspectCalls != 1 {
			t.Fatalf("unexpected calls ban=%d inspect=%d", tr.banCalls, tr.inspectCalls)
		}
		state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
		if err != nil || state != "completed" || action != "ban" {
			t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
		}
	})

	t.Run("mute_permanent_post_handshake_confirmed_restricted", func(t *testing.T) {
		ctx := context.Background()
		s, q, tr, _ := setupCleanupRecovery(t, 341)
		tr.restrictMode = "read-reset-once"
		tr.memberRole = "restricted-member"
		pending := settlementPending(t, q, 341, "turnstile_hcaptcha", `{"_failure_action":"mute_permanent"}`)

		result, err := s.HandleVerificationExpiry(ctx, pending)
		if err != nil || !result.RetryAt.IsZero() {
			t.Fatalf("expected mute confirmed via getChatMember, got result=%+v err=%v", result, err)
		}
		if tr.restrictCalls != 1 || tr.inspectCalls != 1 {
			t.Fatalf("unexpected calls restrict=%d inspect=%d", tr.restrictCalls, tr.inspectCalls)
		}
		state, action, err := q.CleanupDispatchState(ctx, verificationCleanupKey(pending))
		if err != nil || state != "completed" || action != "mute" {
			t.Fatalf("dispatch state=%q action=%q err=%v", state, action, err)
		}
	})
}
