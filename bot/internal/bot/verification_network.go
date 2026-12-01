package bot

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openclaw/clawguard/internal/redact"
	"github.com/openclaw/clawguard/internal/store"
	"go.uber.org/zap"
	tele "gopkg.in/telebot.v3"
)

var errVerificationStartNetworkNotSent = errors.New("Telegram 网络异常，未发送验证限制")

type verificationPreDispatchError struct {
	cause error
}

func (e *verificationPreDispatchError) Error() string { return e.cause.Error() }
func (e *verificationPreDispatchError) Unwrap() error { return e.cause }

func newTelegramHTTPTransport(dialTimeout, tlsHandshakeTimeout, idleConnTimeout time.Duration) *http.Transport {
	dialer := &net.Dialer{
		Timeout:   dialTimeout,
		KeepAlive: 30 * time.Second,
	}
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	protocols.SetHTTP2(true)
	return &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		Protocols:             &protocols,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       idleConnTimeout,
		TLSHandshakeTimeout:   tlsHandshakeTimeout,
		ExpectContinueTimeout: time.Second,
		HTTP2: &http.HTTP2Config{
			SendPingTimeout: 20 * time.Second,
			PingTimeout:     10 * time.Second,
		},
	}
}

var initialHTTPDefaultTransport = http.DefaultTransport

type telegramDefaultAwareTransport struct {
	tuned *http.Transport
}

func (t telegramDefaultAwareTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if current := http.DefaultTransport; current != nil && current != initialHTTPDefaultTransport {
		return current.RoundTrip(req)
	}
	return t.tuned.RoundTrip(req)
}

func telegramBotHTTPClient() *http.Client {
	return &http.Client{
		Transport: telegramDefaultAwareTransport{
			tuned: newTelegramHTTPTransport(10*time.Second, 10*time.Second, 5*time.Minute),
		},
		Timeout: time.Minute,
	}
}

func verificationStartHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	transport := newTelegramHTTPTransport(5*time.Second, 5*time.Second, 5*time.Minute)
	// Wrap both TCP dial and TLS handshake inside DialTLSContext: any reset,
	// EOF, or timeout before HandshakeContext completes is guaranteed to have
	// occurred before a single HTTP request byte was transmitted.
	transport.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		rawConn, err := dialer.DialContext(ctx, network, addr)
		if err != nil {
			return nil, &verificationPreDispatchError{cause: err}
		}
		host, _, splitErr := net.SplitHostPort(addr)
		if splitErr != nil {
			host = addr
		}
		tlsCfg := &tls.Config{
			ServerName: host,
			NextProtos: []string{"h2", "http/1.1"},
		}
		if transport.TLSClientConfig != nil {
			tlsCfg = transport.TLSClientConfig.Clone()
			if tlsCfg.ServerName == "" {
				tlsCfg.ServerName = host
			}
			if len(tlsCfg.NextProtos) == 0 {
				tlsCfg.NextProtos = []string{"h2", "http/1.1"}
			}
		}
		tlsConn := tls.Client(rawConn, tlsCfg)
		hsCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := tlsConn.HandshakeContext(hsCtx); err != nil {
			_ = rawConn.Close()
			return nil, &verificationPreDispatchError{cause: err}
		}
		return tlsConn, nil
	}
	return &http.Client{
		Transport:     telegramDefaultAwareTransport{tuned: transport},
		Timeout:       8 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// The dedicated start client never follows redirects. A typed pre-dispatch error
// (TCP dial or TLS handshake failure) on that client proves this POST did not
// reach Telegram. Post-handshake read/write timeouts and resets are handled via
// explicit getChatMember state inspection instead.
func verificationRequestNotSent(err error) bool {
	var u *url.Error
	if !errors.As(err, &u) || errors.Is(err, context.Canceled) {
		return false
	}
	var pre *verificationPreDispatchError
	if errors.As(u.Err, &pre) {
		return true
	}
	var op *net.OpError
	return errors.As(u.Err, &op) && op.Op == "dial" && (op.Net == "tcp" || op.Net == "tcp4" || op.Net == "tcp6")
}

type verificationStartNotSentError struct{ cause error }

func (e *verificationStartNotSentError) Error() string {
	return "verification start not sent; manual review required: " + e.cause.Error()
}
func (e *verificationStartNotSentError) Unwrap() error { return e.cause }

// cleanupNotSentError is only returned when the dedicated no-redirect client
// proves every cleanup attempt failed before any HTTP request bytes left the host.
type cleanupNotSentError struct{ cause error }

func (e *cleanupNotSentError) Error() string { return e.cause.Error() }
func (e *cleanupNotSentError) Unwrap() error { return e.cause }

// Check authoritative DB state rather than cache. The shared safety query
// rejects group-ban records and active/pending independent AI mute ownership.
func (s *Service) verificationStartRecoveryAllowed(ctx context.Context, chatID, userID int64) (bool, error) {
	if s.queries == nil {
		return false, errors.New("recovery state unavailable")
	}
	state, err := s.queries.GetSystemState(ctx)
	if err != nil || state.Frozen || state.ActionsPaused {
		return false, err
	}
	safe, err := s.queries.DualCaptchaSafety(ctx, chatID, userID)
	if err != nil || !safe {
		return false, err
	}
	exempt, banned, err := s.queries.GroupExemptionStatus(ctx, chatID, userID)
	return err == nil && !exempt && !banned, err
}

// Only a newly claimed verification_start calls this function. Old dispatched
// records never enter it. Each dedicated HTTP call is bounded to eight seconds,
// with at most three restrict calls and bounded getChatMember probes; no new
// call is begun after 35 seconds, so the transport bounds the total to at most
// 43 seconds plus DB.
func (s *Service) inspectVerificationMemberWithRetry(ctx context.Context, b *tele.Bot, chat *tele.Chat, user *tele.User, started time.Time, maxProbes int) (*tele.ChatMember, error) {
	var lastErr error
	for probe := 0; probe < maxProbes; probe++ {
		if probe > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(probe)*500*time.Millisecond); err != nil {
				return nil, errors.Join(lastErr, err)
			}
		}
		if time.Since(started) >= 35*time.Second {
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, context.DeadlineExceeded
		}
		actual, err := b.ChatMemberOf(chat, user)
		if err == nil {
			return actual, nil
		}
		lastErr = err
		if !verificationRequestNotSent(err) && !transientVerificationNetworkError(err) {
			return nil, err
		}
	}
	return nil, lastErr
}

func (s *Service) restrictVerificationStartWithRecovery(ctx context.Context, chat *tele.Chat, user *tele.User, member *tele.ChatMember, generation string) error {
	b := s.verificationStartBot
	if b == nil {
		// Services without the dedicated no-redirect transport cannot prove a
		// request was unsent. Preserve the existing conservative path.
		return telegramConfirmedRestrict(s.bot, chat, member)
	}
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	started := time.Now()
	var last error
	allPreDispatch := true
	for attempt := 0; attempt < 3; attempt++ {
		last = telegramConfirmedRestrict(b, chat, member)
		if last == nil {
			return nil
		}
		preDispatch := verificationRequestNotSent(last)
		if !preDispatch {
			allPreDispatch = false
		}
		if !preDispatch && !transientVerificationNetworkError(last) {
			return last
		}
		if generation == "" || time.Since(started) >= 35*time.Second {
			if allPreDispatch {
				return &verificationStartNotSentError{last}
			}
			return last
		}
		if preDispatch && attempt == 2 {
			break
		}
		if err := waitVerificationRetry(ctx, time.Duration(attempt+1)*400*time.Millisecond); err != nil {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, err)}
			}
			return errors.Join(last, err)
		}
		if time.Since(started) >= 35*time.Second {
			if allPreDispatch {
				break
			}
			return last
		}
		current, err := s.membershipSessionCurrent(ctx, chat.ID, user.ID, generation)
		if err != nil || !current {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("membership changed"), err)}
			}
			return errors.Join(last, errors.New("membership changed"), err)
		}
		allowed, err := s.verificationStartRecoveryAllowed(ctx, chat.ID, user.ID)
		if err != nil || !allowed {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("action, exemption or independent punishment state"), err)}
			}
			return errors.Join(last, errors.New("action, exemption or independent punishment state"), err)
		}
		actual, err := s.inspectVerificationMemberWithRetry(ctx, b, chat, user, started, 2)
		if err != nil {
			if preDispatch && (verificationRequestNotSent(err) || transientVerificationNetworkError(err)) {
				// The prior restrict POST never left the host, and getChatMember failed
				// only due to a transient network glitch; keep retrying within budget
				// instead of abandoning after a single failed attempt.
				last = errors.Join(last, err)
				if attempt < 2 && time.Since(started) < 35*time.Second {
					continue
				}
			}
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("member absent, privileged, restricted, or unavailable"), err)}
			}
			return errors.Join(last, errors.New("member unavailable after transient network error"), err)
		}
		if actual == nil || actual.User == nil || actual.User.ID != user.ID {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("member absent, privileged, restricted, or unavailable"))}
			}
			return errors.Join(last, errors.New("member unavailable after transient network error"))
		}
		allowed, err = s.verificationStartRecoveryAllowed(ctx, chat.ID, user.ID)
		if err != nil || !allowed || ctx.Err() != nil {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("action, exemption or independent punishment state"), err, ctx.Err())}
			}
			return errors.Join(last, errors.New("action, exemption or independent punishment state"), err, ctx.Err())
		}
		current, err = s.membershipSessionCurrent(ctx, chat.ID, user.ID, generation)
		if err != nil || !current || time.Since(started) >= 35*time.Second {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("membership or action state changed"), err)}
			}
			return errors.Join(last, errors.New("membership or action state changed"), err)
		}
		if !preDispatch && verificationRestrictionApplied(actual) {
			return nil
		}
		if actual.Role != tele.Member {
			if allPreDispatch {
				return &verificationStartNotSentError{errors.Join(last, errors.New("member absent, privileged, restricted, or unavailable"))}
			}
			return errors.Join(last, errors.New("member absent, privileged, or independently restricted"))
		}
		if attempt == 2 {
			return last
		}
	}
	return &verificationStartNotSentError{last}
}

func transientVerificationNetworkError(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	var tg *tele.Error
	if errors.As(err, &tg) {
		return false
	}
	var ne net.Error
	if errors.As(err, &ne) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	text := strings.ToLower(err.Error())
	for _, marker := range []string{
		"connection reset by peer",
		"broken pipe",
		"tls handshake timeout",
		"i/o timeout",
		"unexpected eof",
		"http2: client connection lost",
		"http2: server sent goaway",
		"server closed idle connection",
		"use of closed network connection",
	} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func verificationRestrictionApplied(m *tele.ChatMember) bool {
	if m == nil || m.Role != tele.Restricted || !m.Member || m.RestrictedUntil != 0 {
		return false
	}
	r := m.Rights
	return !r.CanSendMessages && !r.CanSendMedia && !r.CanSendAudios && !r.CanSendDocuments && !r.CanSendPhotos && !r.CanSendVideos && !r.CanSendVideoNotes && !r.CanSendVoiceNotes && !r.CanSendPolls && !r.CanSendOther && !r.CanAddPreviews && !r.CanInviteUsers && !r.CanChangeInfo && !r.CanPinMessages && !r.CanManageTopics
}

// Only retry this particular restriction after reading its actual outcome.
// Never add generic HTTP retries: other Telegram methods are not idempotent.
func restrictVerificationWithRecovery(ctx context.Context, restrict func() error, inspect func() (*tele.ChatMember, error), wait func(context.Context, time.Duration) error) error {
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := restrict()
		if err == nil || !transientVerificationNetworkError(err) {
			return err
		}
		if waitErr := wait(ctx, time.Duration(attempt+1)*300*time.Millisecond); waitErr != nil {
			return waitErr
		}
		member, checkErr := inspect()
		if checkErr != nil {
			return fmt.Errorf("Telegram 网络异常，限制结果未确认；未重复处罚: %w", errors.Join(redact.Error(err), redact.Error(checkErr)))
		}
		if verificationRestrictionApplied(member) {
			return nil
		}
		if member == nil || (member.Role != tele.Member && !(member.Role == tele.Restricted && member.Member)) {
			return fmt.Errorf("Telegram 网络异常后成员身份已变化；未重试限制: %w", redact.Error(err))
		}
		if attempt == 2 {
			return err
		}
	}
	return nil
}

func waitVerificationRetry(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// A transaction serializes notices for the same generation, and rolls back
// on a failed send. Telegram delivery followed by a crash before commit can
// still produce a duplicate; the API does not support an idempotency key.
func (s *Service) sendVerificationStartFailureNotice(ctx context.Context, chat *tele.Chat, user *tele.User, generation string, cause error) error {
	message := fmt.Sprintf("%s 成员 ID：<code>%d</code>；请管理员核查成员状态并处理验证。", verificationStartFailureNotice(cause), user.ID)
	send := func() error {
		var err error
		for attempt := 0; attempt < 2; attempt++ {
			_, err = s.sendThrottled(ctx, chat, message, &tele.SendOptions{ParseMode: tele.ModeHTML, DisableWebPagePreview: true})
			if err == nil || !transientVerificationNetworkError(err) {
				return err
			}
			if attempt == 0 {
				if waitErr := waitVerificationRetry(ctx, 400*time.Millisecond); waitErr != nil {
					return errors.Join(err, waitErr)
				}
			}
		}
		return err
	}
	key := membershipCleanupKey("verification_start_notice", chat.ID, user.ID, generation)
	var err error
	if key == "" || s.queries == nil {
		err = send()
	} else {
		err = s.queries.Transact(ctx, func(q *store.Queries) error {
			sent, err := q.LockVerificationStartNotice(ctx, key, chat.ID, user.ID)
			if err != nil || sent {
				return err
			}
			if err := send(); err != nil {
				return err
			}
			return q.CompleteCleanupDispatch(ctx, key, "sent")
		})
	}
	if err != nil {
		s.logger.Warn("send verification start warning failed", zap.Error(err), zap.Int64("chat_id", chat.ID), zap.Int64("user_id", user.ID))
	}
	return err
}

func verificationStartFailureNotice(err error) string {
	text := strings.ToLower(redact.ErrorString(err))
	suffix := "请检查 Telegram 返回错误及成员状态。"
	if errors.Is(err, errVerificationStartNetworkNotSent) || transientVerificationNetworkError(err) || strings.Contains(text, "网络异常") {
		suffix = "连接 Telegram 时发生网络异常，无法确认验证限制已生效；不代表 bot 缺少权限。"
	} else if strings.Contains(text, "缺 ban/禁言权限") || strings.Contains(text, "not enough rights") || strings.Contains(text, "administrator rights") {
		suffix = "请检查 bot 是否拥有封禁/禁言成员权限。"
	}
	return "⚠️ 新人入群验证启动失败。" + suffix
}

func isTerminalTelegramMemberInspectError(err error) bool {
	var tg *tele.Error
	if !errors.As(err, &tg) || tg == nil || tg.Code < 400 || tg.Code >= 500 {
		return false
	}
	return isTerminalTelegramCleanupError(err)
}

func memberPresentInChat(m *tele.ChatMember, userID int64) bool {
	if m == nil || m.User == nil || m.User.ID != userID {
		return false
	}
	return m.Role == tele.Member || (m.Role == tele.Restricted && m.Member)
}

func (s *Service) inspectCleanupMemberWithRetry(ctx context.Context, b *tele.Bot, chat *tele.Chat, user *tele.User, deadline time.Time, maxProbes int) (*tele.ChatMember, error) {
	var lastErr error
	for probe := 0; probe < maxProbes; probe++ {
		if probe > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(probe)*500*time.Millisecond); err != nil {
				return nil, errors.Join(lastErr, err)
			}
		}
		if !time.Now().Before(deadline) {
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, context.DeadlineExceeded
		}
		actual, err := b.ChatMemberOf(chat, user)
		if err == nil {
			return actual, nil
		}
		lastErr = err
		if !verificationRequestNotSent(err) && !transientVerificationNetworkError(err) {
			return nil, err
		}
	}
	return nil, lastErr
}

// applyVerificationFailActionWithRecovery uses the dedicated no-redirect client
// to distinguish pre-dispatch transport failures from post-handshake uncertainty
// and inspect Telegram membership before retrying. Services without that client
// preserve the conservative single-shot path.
func (s *Service) applyVerificationFailActionWithRecovery(
	ctx context.Context,
	chat *tele.Chat,
	user *tele.User,
	failAction string,
	canRetry func(context.Context) (bool, error),
) (string, error) {
	b := s.verificationStartBot
	if b == nil {
		return s.applyVerificationFailActionLocked(chat, user, failAction)
	}
	if chat == nil || user == nil {
		return "", fmt.Errorf("invalid verification subject")
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	deadline := time.Now().Add(25 * time.Second)

	switch failAction {
	case "", "kick":
		return s.kickVerificationWithRecovery(ctx, b, chat, user, deadline, canRetry)
	case "ban":
		return s.banVerificationWithRecovery(ctx, b, chat, user, deadline, canRetry)
	case "mute_permanent":
		return s.muteVerificationWithRecovery(ctx, b, chat, user, deadline, canRetry)
	default:
		s.logger.Warn("unknown verify fail action, fallback to kick", zap.Int64("chat_id", chat.ID), zap.Int64("user_id", user.ID), zap.String("fail_action", failAction))
		return s.kickVerificationWithRecovery(ctx, b, chat, user, deadline, canRetry)
	}
}

func (s *Service) checkCleanupRetryAllowed(ctx context.Context, canRetry func(context.Context) (bool, error)) (bool, error) {
	if canRetry == nil {
		return true, nil
	}
	return canRetry(ctx)
}

func (s *Service) kickVerificationWithRecovery(
	ctx context.Context,
	b *tele.Bot,
	chat *tele.Chat,
	user *tele.User,
	deadline time.Time,
	canRetry func(context.Context) (bool, error),
) (string, error) {
	member := &tele.ChatMember{User: user}
	var lastBanErr error
	allPreDispatch := true
	banned := false

	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(attempt)*400*time.Millisecond); err != nil {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, err))}
				}
				return "", fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, err))
			}
			if !time.Now().Before(deadline) {
				break
			}
			allowed, err := s.checkCleanupRetryAllowed(ctx, canRetry)
			if err != nil || !allowed {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, err))}
				}
				return "", fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, err))
			}
		}

		banErr := telegramConfirmedBan(b, chat, member)
		if banErr == nil {
			banned = true
			break
		}
		lastBanErr = banErr
		if isExplicitTelegramRejection(banErr) {
			return "", fmt.Errorf("kick user via ban: %w", banErr)
		}
		preDispatch := verificationRequestNotSent(banErr)
		if !preDispatch {
			allPreDispatch = false
		}
		if !preDispatch && !transientVerificationNetworkError(banErr) {
			return "", fmt.Errorf("kick user via ban: %w", banErr)
		}
		if preDispatch {
			continue
		}

		// Post-handshake transport uncertainty: inspect Telegram state before
		// deciding whether the ban took effect or was dropped.
		if err := waitVerificationRetry(ctx, 400*time.Millisecond); err != nil {
			return "", fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, err))
		}
		actual, inspectErr := s.inspectCleanupMemberWithRetry(ctx, b, chat, user, deadline, 2)
		if inspectErr != nil {
			if isTerminalTelegramMemberInspectError(inspectErr) {
				return "already_absent", nil
			}
			return "", fmt.Errorf("kick user via ban: %w", errors.Join(lastBanErr, inspectErr))
		}
		if actual == nil || actual.User == nil || actual.User.ID != user.ID {
			return "", fmt.Errorf("kick user via ban: %w", lastBanErr)
		}
		if actual.Role == tele.Left {
			return "already_absent", nil
		}
		if !memberPresentInChat(actual, user.ID) {
			// Never unban an unconfirmed kick/ban: an existing ban may belong to
			// an independent moderation decision.
			return "", fmt.Errorf("kick user via ban: %w", lastBanErr)
		}
		if attempt == 2 {
			return "", fmt.Errorf("kick user via ban: %w", lastBanErr)
		}
	}

	if !banned {
		if allPreDispatch {
			return "", &cleanupNotSentError{cause: fmt.Errorf("kick user via ban: %w", lastBanErr)}
		}
		return "", fmt.Errorf("kick user via ban: %w", lastBanErr)
	}

	// Ban is confirmed to be created by this operation; bounded unban retries
	// are safe and prevent transient network glitches from stranding partial_kick.
	var lastUnbanErr error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(attempt)*400*time.Millisecond); err != nil {
				lastUnbanErr = errors.Join(lastUnbanErr, err)
				break
			}
			if !time.Now().Before(deadline) {
				break
			}
		}
		unbanErr := telegramConfirmedUnban(b, chat, user)
		if unbanErr == nil {
			return "kick", nil
		}
		if isExplicitTelegramRejection(unbanErr) && isTerminalTelegramCleanupError(unbanErr) && !isAlreadyBannedTelegramError(unbanErr) {
			return "kick", nil
		}
		lastUnbanErr = unbanErr
		preDispatch := verificationRequestNotSent(unbanErr)
		if !preDispatch && !transientVerificationNetworkError(unbanErr) {
			break
		}
		if preDispatch {
			continue
		}
		if err := waitVerificationRetry(ctx, 400*time.Millisecond); err != nil {
			lastUnbanErr = errors.Join(lastUnbanErr, err)
			break
		}
		actual, inspectErr := s.inspectCleanupMemberWithRetry(ctx, b, chat, user, deadline, 2)
		if inspectErr != nil {
			if isTerminalTelegramMemberInspectError(inspectErr) {
				return "kick", nil
			}
			lastUnbanErr = errors.Join(lastUnbanErr, inspectErr)
			break
		}
		if actual == nil || actual.User == nil || actual.User.ID != user.ID {
			break
		}
		if actual.Role == tele.Left {
			return "kick", nil
		}
		if actual.Role != tele.Kicked {
			break
		}
	}

	return "", &actionAppliedError{action: "ban", err: fmt.Errorf("unban kicked user: %w", lastUnbanErr)}
}

func (s *Service) banVerificationWithRecovery(
	ctx context.Context,
	b *tele.Bot,
	chat *tele.Chat,
	user *tele.User,
	deadline time.Time,
	canRetry func(context.Context) (bool, error),
) (string, error) {
	member := &tele.ChatMember{User: user}
	var lastErr error
	allPreDispatch := true

	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(attempt)*400*time.Millisecond); err != nil {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("ban user: %w", errors.Join(lastErr, err))}
				}
				return "", fmt.Errorf("ban user: %w", errors.Join(lastErr, err))
			}
			if !time.Now().Before(deadline) {
				break
			}
			allowed, err := s.checkCleanupRetryAllowed(ctx, canRetry)
			if err != nil || !allowed {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("ban user: %w", errors.Join(lastErr, err))}
				}
				return "", fmt.Errorf("ban user: %w", errors.Join(lastErr, err))
			}
		}

		err := telegramConfirmedBan(b, chat, member)
		if err == nil {
			return "ban", nil
		}
		lastErr = err
		if isExplicitTelegramRejection(err) {
			return "", fmt.Errorf("ban user: %w", err)
		}
		preDispatch := verificationRequestNotSent(err)
		if !preDispatch {
			allPreDispatch = false
		}
		if !preDispatch && !transientVerificationNetworkError(err) {
			return "", fmt.Errorf("ban user: %w", err)
		}
		if preDispatch {
			continue
		}

		if err := waitVerificationRetry(ctx, 400*time.Millisecond); err != nil {
			return "", fmt.Errorf("ban user: %w", errors.Join(lastErr, err))
		}
		actual, inspectErr := s.inspectCleanupMemberWithRetry(ctx, b, chat, user, deadline, 2)
		if inspectErr != nil {
			return "", fmt.Errorf("ban user: %w", errors.Join(lastErr, inspectErr))
		}
		if actual == nil || actual.User == nil || actual.User.ID != user.ID {
			return "", fmt.Errorf("ban user: %w", lastErr)
		}
		if actual.Role == tele.Kicked {
			return "ban", nil
		}
		if !memberPresentInChat(actual, user.ID) {
			return "", fmt.Errorf("ban user: %w", lastErr)
		}
		if attempt == 2 {
			return "", fmt.Errorf("ban user: %w", lastErr)
		}
	}

	if allPreDispatch {
		return "", &cleanupNotSentError{cause: fmt.Errorf("ban user: %w", lastErr)}
	}
	return "", fmt.Errorf("ban user: %w", lastErr)
}

func (s *Service) muteVerificationWithRecovery(
	ctx context.Context,
	b *tele.Bot,
	chat *tele.Chat,
	user *tele.User,
	deadline time.Time,
	canRetry func(context.Context) (bool, error),
) (string, error) {
	member := &tele.ChatMember{
		User:            user,
		Rights:          tele.NoRights(),
		RestrictedUntil: 0,
	}
	var lastErr error
	allPreDispatch := true

	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			if err := waitVerificationRetry(ctx, time.Duration(attempt)*400*time.Millisecond); err != nil {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, err))}
				}
				return "", fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, err))
			}
			if !time.Now().Before(deadline) {
				break
			}
			allowed, err := s.checkCleanupRetryAllowed(ctx, canRetry)
			if err != nil || !allowed {
				if allPreDispatch {
					return "", &cleanupNotSentError{cause: fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, err))}
				}
				return "", fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, err))
			}
		}

		err := telegramConfirmedRestrict(b, chat, member)
		if err == nil {
			return "mute", nil
		}
		lastErr = err
		if isExplicitTelegramRejection(err) {
			return "", fmt.Errorf("mute user permanently: %w", err)
		}
		preDispatch := verificationRequestNotSent(err)
		if !preDispatch {
			allPreDispatch = false
		}
		if !preDispatch && !transientVerificationNetworkError(err) {
			return "", fmt.Errorf("mute user permanently: %w", err)
		}
		if preDispatch {
			continue
		}

		if err := waitVerificationRetry(ctx, 400*time.Millisecond); err != nil {
			return "", fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, err))
		}
		actual, inspectErr := s.inspectCleanupMemberWithRetry(ctx, b, chat, user, deadline, 2)
		if inspectErr != nil {
			if isTerminalTelegramMemberInspectError(inspectErr) {
				return "already_absent", nil
			}
			return "", fmt.Errorf("mute user permanently: %w", errors.Join(lastErr, inspectErr))
		}
		if actual == nil || actual.User == nil || actual.User.ID != user.ID {
			return "", fmt.Errorf("mute user permanently: %w", lastErr)
		}
		if actual.Role == tele.Left {
			return "already_absent", nil
		}
		if verificationRestrictionApplied(actual) {
			return "mute", nil
		}
		if !memberPresentInChat(actual, user.ID) {
			return "", fmt.Errorf("mute user permanently: %w", lastErr)
		}
		if attempt == 2 {
			return "", fmt.Errorf("mute user permanently: %w", lastErr)
		}
	}

	if allPreDispatch {
		return "", &cleanupNotSentError{cause: fmt.Errorf("mute user permanently: %w", lastErr)}
	}
	return "", fmt.Errorf("mute user permanently: %w", lastErr)
}

// reconcileDispatchedVerificationCleanup performs a read-only Telegram membership
// check for an already-dispatched verification cleanup. It never replays any
// mutating Telegram API call; it only settles dispatches whose target outcome is
// already unambiguously established on Telegram.
func (s *Service) reconcileDispatchedVerificationCleanup(
	ctx context.Context,
	dispatchKey string,
	chat *tele.Chat,
	user *tele.User,
	failAction string,
) (string, bool, error) {
	b := s.verificationStartBot
	if b == nil || s.queries == nil || dispatchKey == "" || chat == nil || user == nil {
		return "", false, nil
	}
	state, _, err := s.queries.CleanupDispatchState(ctx, dispatchKey)
	if err != nil || state != "dispatched" {
		return "", false, err
	}
	probeCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	actual, inspectErr := s.inspectCleanupMemberWithRetry(probeCtx, b, chat, user, time.Now().Add(15*time.Second), 2)
	resolved := ""
	if inspectErr != nil {
		if isTerminalTelegramMemberInspectError(inspectErr) && failAction != "ban" {
			resolved = "already_absent"
		} else {
			return "", false, inspectErr
		}
	} else if actual != nil && actual.User != nil && actual.User.ID == user.ID {
		switch failAction {
		case "ban":
			if actual.Role == tele.Kicked {
				resolved = "ban"
			}
		case "mute_permanent":
			if actual.Role == tele.Left {
				resolved = "already_absent"
			} else if verificationRestrictionApplied(actual) {
				resolved = "mute"
			}
		default: // "", "kick", unknown fallback to kick
			if actual.Role == tele.Left {
				resolved = "already_absent"
			}
		}
	}
	if resolved == "" {
		return "", false, nil
	}
	if err := s.queries.CompleteCleanupDispatch(ctx, dispatchKey, resolved); err != nil {
		return "", false, err
	}
	s.logger.Info(
		"reconciled dispatched verification cleanup from telegram member state",
		zap.String("dispatch_key", dispatchKey),
		zap.Int64("chat_id", chat.ID),
		zap.Int64("user_id", user.ID),
		zap.String("fail_action", failAction),
		zap.String("resolved_action", resolved),
	)
	return resolved, true, nil
}
