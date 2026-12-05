package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ai-api-portal/backend/internal/auth"
)

const (
	// phoneServerAssistTokenRefreshAhead:缓存凭据剩余寿命不足 5 分钟即视为临期,
	// 下一次使用前先重铸,避免把将过期的 awt_ 发给 PS 换一张 403。
	phoneServerAssistTokenRefreshAhead = 5 * time.Minute
	// phoneServerAssistTokenUnknownTTL:expires_at 缺失/不可解析时的保守兜底,
	// 按 10 分钟折算寿命(受 refresh-ahead 钳制,实际复用窗口约 5 分钟)——
	// 既给缓存留一点收益,又不把未知寿命的凭据长期钉死。
	phoneServerAssistTokenUnknownTTL = 10 * time.Minute
)

// Remote-assist admin proxies (Phase A vertical slice). The phone platform
// server (PS) owns the assist session state; these handlers are thin
// authority-first proxies in front of its admin console REST surface:
//
//	GET  /admin/assist/sessions                    → PS GET  /api/admin/assist/sessions
//	POST /admin/assist/sessions/{id}/approve|reject|end → PS POST same shape
//	GET  /admin/assist/session-token               → PS POST /api/admin/login (mint awt_)
//
// 上游调用统一携带一枚 PS awt_ 管理会话(POST /api/admin/login 现铸,与
// account-delete 镜像清理同链路;口令不出后端)。该凭据不是 short-lived
// 一次性票据:PS 下发的 expires_at 就是它的真实寿命(ADMIN_WEB_TOKEN_TTL_MS,
// 缺省 30 天)且是全权 admin 凭据——故由 assist 代理面集中缓存复用到临期
// (剩余不足 5 分钟才重铸,phoneServerAssistMu 兼任单飞锁防并发重铸),
// 尽量少铸。与 best-effort 的 account-delete 镜像不同,assist 在这里就是
// 权威面:PS 失败必须以 502 透出给管理员,绝不允许吞掉。
func (r *routes) phoneServerAssistReady() (string, string, bool) {
	baseURL := strings.TrimRight(strings.TrimSpace(r.phoneServerAdminURL), "/")
	password := strings.TrimSpace(r.phoneServerAdminPassword)
	if baseURL == "" || password == "" {
		return "", "", false
	}
	return baseURL, password, true
}

// forwardPhoneServerBody streams an upstream PS response through to the admin
// browser with the upstream status code preserved (200/404/409 all matter:
// 409 device_offline and 404 session_not_found drive the queue UI).
func forwardPhoneServerBody(w http.ResponseWriter, resp *http.Response) {
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to read phone server response")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(body)
}

// mintPhoneServerAdminSession is the assist-face variant of
// loginPhoneServerAdmin: same POST /api/admin/login re-mint, but it also
// returns the PS-reported expires_at so callers (assist 面缓存做临期判定,
// 浏览器端据此展示凭据寿命) know the real TTL — loginPhoneServerAdmin keeps
// its single-token signature for the account-delete mirror, which does not
// care about expiry.
func mintPhoneServerAdminSession(ctx context.Context, baseURL, password string) (string, string, error) {
	body, err := json.Marshal(map[string]string{"password": password})
	if err != nil {
		return "", "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/admin/login", bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	resp, err := phoneServerHTTPClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", "", fmt.Errorf("admin login: status %d: %s", resp.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var payload struct {
		Token     string `json:"token"`
		ExpiresAt string `json:"expires_at"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return "", "", err
	}
	if strings.TrimSpace(payload.Token) == "" {
		return "", "", fmt.Errorf("admin login response carries no token")
	}
	return payload.Token, payload.ExpiresAt, nil
}

// phoneServerAssistAdminToken returns the awt_ admin web session used by the
// whole assist proxy face (list/actions/session-token 共用一枚缓存),连同其
// 到期时间(调用方读字段无须再碰锁)。缓存命中且距过期尚有富余
// (>= phoneServerAssistTokenRefreshAhead)时直接复用;否则重铸。单飞:整段
// 重铸持 phoneServerAssistMu,并发请求只会触发一次 login,其余等结果。
func (r *routes) phoneServerAssistAdminToken(ctx context.Context, baseURL, password string) (string, time.Time, error) {
	r.phoneServerAssistMu.Lock()
	defer r.phoneServerAssistMu.Unlock()
	if r.phoneServerAssistToken != "" && time.Until(r.phoneServerAssistExpiresAt) >= phoneServerAssistTokenRefreshAhead {
		return r.phoneServerAssistToken, r.phoneServerAssistExpiresAt, nil
	}
	token, expiresAtRaw, err := mintPhoneServerAdminSession(ctx, baseURL, password)
	if err != nil {
		return "", time.Time{}, err
	}
	expiresAt, err := time.Parse(time.RFC3339, strings.TrimSpace(expiresAtRaw))
	if err != nil || expiresAt.IsZero() {
		// PS 未给出可解析的 expires_at:按最保守的短 TTL 兜底缓存。
		expiresAt = time.Now().Add(phoneServerAssistTokenUnknownTTL)
	}
	r.phoneServerAssistToken = token
	r.phoneServerAssistExpiresAt = expiresAt
	return token, expiresAt, nil
}

// handleAdminAssistListSessions proxies the assist queue snapshot. The
// include_ended query flag is passed through verbatim.
func (r *routes) handleAdminAssistListSessions(w http.ResponseWriter, req *http.Request) {
	baseURL, password, ok := r.phoneServerAssistReady()
	if !ok {
		writeError(w, http.StatusInternalServerError, "phone server admin is not configured")
		return
	}

	ctx, cancel := context.WithTimeout(req.Context(), accountDeleteUpstreamTimeout)
	defer cancel()
	token, _, err := r.phoneServerAssistAdminToken(ctx, baseURL, password)
	if err != nil {
		slog.Warn("assist list phone server login failed", "error", err)
		writeError(w, http.StatusBadGateway, "failed to authenticate with phone server")
		return
	}

	listURL := baseURL + "/api/admin/assist/sessions"
	if includeEnded := req.URL.Query().Get("include_ended"); includeEnded != "" {
		listURL += "?include_ended=" + url.QueryEscape(includeEnded)
	}
	listReq, err := http.NewRequestWithContext(ctx, http.MethodGet, listURL, nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to build phone server request")
		return
	}
	setPhoneServerAdminHeaders(listReq.Header, token)

	resp, err := phoneServerHTTPClient.Do(listReq)
	if err != nil {
		slog.Warn("assist list phone server request failed", "error", err)
		writeError(w, http.StatusBadGateway, "phone server request failed")
		return
	}
	defer resp.Body.Close()
	forwardPhoneServerBody(w, resp)
}

// assistSessionActions is the whitelist of session actions this proxy is
// willing to forward; anything else is a 404 before PS is ever contacted.
var assistSessionActions = map[string]bool{
	"approve": true,
	"reject":  true,
	"end":     true,
}

func (r *routes) handleAdminAssistSessionApprove(w http.ResponseWriter, req *http.Request) {
	r.handleAdminAssistSessionAction("approve", w, req)
}

func (r *routes) handleAdminAssistSessionReject(w http.ResponseWriter, req *http.Request) {
	r.handleAdminAssistSessionAction("reject", w, req)
}

func (r *routes) handleAdminAssistSessionEnd(w http.ResponseWriter, req *http.Request) {
	r.handleAdminAssistSessionAction("end", w, req)
}

// handleAdminAssistSessionAction is the shared implementation behind the three
// whitelisted session actions. The acting admin's identity is injected into
// the request body as admin_email — the PS has no per-admin concept and does
// not verify it; it is recorded as approved_by + audit only. 注入走权威优先:
// 值只来自认证管理员的 Email,无条件覆盖;Email 缺位时显式删除该键——客户端
// 自报的 admin_email 绝不透传进 approved_by + 审计。
func (r *routes) handleAdminAssistSessionAction(action string, w http.ResponseWriter, req *http.Request) {
	baseURL, password, ok := r.phoneServerAssistReady()
	if !ok {
		writeError(w, http.StatusInternalServerError, "phone server admin is not configured")
		return
	}
	if !assistSessionActions[action] {
		writeError(w, http.StatusNotFound, "unknown assist action")
		return
	}
	sessionID := strings.TrimSpace(req.PathValue("id"))
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing session id")
		return
	}

	// The browser may send {reason} (reject) or nothing at all; decode
	// leniently and re-emit the canonical body with admin_email injected.
	var payload map[string]any
	if req.Body != nil {
		raw, err := io.ReadAll(io.LimitReader(req.Body, 64<<10))
		if err != nil {
			writeError(w, http.StatusBadRequest, "failed to read request body")
			return
		}
		if len(strings.TrimSpace(string(raw))) > 0 {
			if err := json.Unmarshal(raw, &payload); err != nil {
				writeError(w, http.StatusBadRequest, "invalid json body")
				return
			}
		}
	}
	if payload == nil {
		payload = map[string]any{}
	}
	// admin_email 权威优先:认证管理员的 Email 无条件覆盖客户端自报值;Email
	// 为空(或上下文无用户——路由已挂 RequireAdmin,理论不可达)时显式删除,
	// 客户端声明值绝不透传。
	if user, ok := auth.UserFromContext(req.Context()); ok {
		if email := strings.TrimSpace(user.Email); email != "" {
			payload["admin_email"] = email
		} else {
			delete(payload, "admin_email")
		}
	} else {
		delete(payload, "admin_email")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to encode phone server request")
		return
	}

	ctx, cancel := context.WithTimeout(req.Context(), accountDeleteUpstreamTimeout)
	defer cancel()
	token, _, err := r.phoneServerAssistAdminToken(ctx, baseURL, password)
	if err != nil {
		slog.Warn("assist action phone server login failed", "action", action, "error", err)
		writeError(w, http.StatusBadGateway, "failed to authenticate with phone server")
		return
	}

	actionReq, err := http.NewRequestWithContext(
		ctx, http.MethodPost,
		baseURL+"/api/admin/assist/sessions/"+url.PathEscape(sessionID)+"/"+action,
		bytes.NewReader(body),
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to build phone server request")
		return
	}
	setPhoneServerAdminHeaders(actionReq.Header, token)
	actionReq.Header.Set("Content-Type", "application/json")

	resp, err := phoneServerHTTPClient.Do(actionReq)
	if err != nil {
		slog.Warn("assist action phone server request failed", "action", action, "session_id", sessionID, "error", err)
		writeError(w, http.StatusBadGateway, "phone server request failed")
		return
	}
	defer resp.Body.Close()
	forwardPhoneServerBody(w, resp)
}

// handleAdminAssistSessionToken hands the assist-face shared awt_ admin web
// session (缓存复用到临期、临期才重铸,见 phoneServerAssistAdminToken) to the
// browser together with the PS base URL, so the operation page can open its
// own WebSocket to the existing /ws/admin endpoint. The PS WebSocket side
// authenticates it via ?token= exactly like the built-in console does. 注意:
// 这是一枚 TTL 全长(缺省 30 天)的全权 admin 凭据,集中由后端持有、经本端点
// 供给浏览器;expires_at(归一成 RFC3339 UTC)一并回传,前端可据此感知凭据寿命。
func (r *routes) handleAdminAssistSessionToken(w http.ResponseWriter, req *http.Request) {
	baseURL, password, ok := r.phoneServerAssistReady()
	if !ok {
		writeError(w, http.StatusInternalServerError, "phone server admin is not configured")
		return
	}

	ctx, cancel := context.WithTimeout(req.Context(), accountDeleteUpstreamTimeout)
	defer cancel()
	token, expiresAt, err := r.phoneServerAssistAdminToken(ctx, baseURL, password)
	if err != nil {
		slog.Warn("assist token phone server login failed", "error", err)
		writeError(w, http.StatusBadGateway, "failed to authenticate with phone server")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		// Original value, scheme untouched (http/ws swapped by the browser).
		// 浏览器可达基址优先(评审返工):phone_server_admin_url 是集群内
		// service DNS,浏览器解析不了——配置了 phone_server_admin_ws_public_url
		// (如 wss://ws-vb-phone.aliang.one)时,操作页 WS 据此直连公开入口。
		"ps_ws_base_url": r.browserReachablePSBaseURL(),
		"token":          token,
		"expires_at":     expiresAt.UTC().Format(time.RFC3339),
	})
}

// browserReachablePSBaseURL 浏览器可达的 PS 基址:配置了
// phone_server_admin_ws_public_url(公开 wss 入口)时优先;缺省回落集群内
// admin API 基址(仅同域代理/集群内部署形态下浏览器可达)。
func (r *routes) browserReachablePSBaseURL() string {
	if u := strings.TrimSpace(r.phoneServerAdminWSPublicURL); u != "" {
		return u
	}
	return r.phoneServerAdminURL
}
