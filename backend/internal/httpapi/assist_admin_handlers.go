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

// ── Phase B:镜像页流式代理(操作页「页面 Tab」的 Go 腿)────────────────
//
// 浏览器 iframe(/api/admin/assist/{sid}/service/*,官网同源)→ Next 流式
// catch-all → 本 handler → PS 流式反代(/api/admin/assist/sessions/{sid}/
// service/*)→ 集群内网关 public face(Host 伪装)→ 设备 core /assist/service/*
// (五段闸)→ 本机 dashboard。四跳全流式施工铁律:逐写即 flush、零硬超时、
// 不实现 ReaderFrom、不缓冲截断——alianggate agent_handler_assist_service.go
// 的 assistClient / assistServiceFlushWriter(含注释)是本腿的施工对照原文。

// assistProxyClient 镜像页流式专用 client(与 phoneServerHTTPClient 刻意分家):
//   - Timeout: 0 —— 零硬超时。镜像页的大资产/SSE 事件流不吃 10s 控制面期限,
//     长流撞上硬超时即半途掐断;生命周期兜底交给 req.Context()(浏览器断开
//     /上游断开自然取消)。
//   - CheckRedirect: ErrUseLastResponse —— 不跟随重定向。上游 3xx 原样交回
//     浏览器裁决(iframe 同源追链);代理腿自作主张跟随会解析进错误 origin,
//     且与设备腿「点段 301 → 跟随 → 自拨」的审计教训直接互锁。
//
// 绝不复用 phoneServerHTTPClient(10s 硬超时)与 forwardPhoneServerBody
// (1MB LimitReader + 强写 application/json)——两者是为小 JSON 控制面铸的,
// 搬进流式腿等于把用户反复抱怨的「卡顿感」(小帧滞缓冲、长流硬超时截断)
// 原样搬进新腿。
var assistProxyClient = &http.Client{
	Timeout: 0,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

// assistProxyAllowedMethods 镜像面方法白名单(裸路径注册下 Go mux 不分方法,
// 本闸唯一生效,与设备腿 /assist/service 同口径)。HEAD 随 GET 放行(资产探测);
// 镜像仪表盘的操作流量是 POST/PUT/PATCH/DELETE 携带的,写方法必须放行
// (设备腿评审同款修订)。CONNECT/TRACE/OPTIONS 等其余一律 405。
var assistProxyAllowedMethods = map[string]bool{
	http.MethodGet:    true,
	http.MethodHead:   true,
	http.MethodPost:   true,
	http.MethodPut:    true,
	http.MethodPatch:  true,
	http.MethodDelete: true,
}

// assistProxyForwardRequestHeaders 请求方向白名单转发头:内容协商类 + 条件
// 请求族(if-none-match / if-modified-since / if-unmodified-since——etag
// revalidation 不透传就退化成每次全量 200,四跳 WAN 链把页面 Tab 加载时长
// 成倍放大;Next 腿白名单同步放行)。浏览器 Authorization / Cookie 绝不下行
// (凭据只以服务端持有的 awt_ 形态走 x-admin-token;x-admin-* / x-piko-* /
// x-aliang-* 等一概不透传)。
var assistProxyForwardRequestHeaders = []string{
	"Accept",
	"Content-Type",
	"Range",
	"If-None-Match",
	"If-Modified-Since",
	"If-Unmodified-Since",
}

// handleAdminAssistServiceProxy 镜像页流式代理:本 handler 不做任何 body
// 解析/缓冲(PROXY-FIRST 零解析),请求方向只转白名单头,响应方向整包透传
// 后逐项剥除敏感/阻断头,逐写即 flush 直通浏览器。
func (r *routes) handleAdminAssistServiceProxy(w http.ResponseWriter, req *http.Request) {
	if !assistProxyAllowedMethods[req.Method] {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	baseURL, password, ok := r.phoneServerAssistReady()
	if !ok {
		writeError(w, http.StatusInternalServerError, "phone server admin is not configured")
		return
	}
	sessionID := strings.TrimSpace(req.PathValue("id"))
	if sessionID == "" {
		writeError(w, http.StatusBadRequest, "missing session id")
		return
	}
	remainder, dotSegment := assistProxyEscapedRemainder(req, sessionID)
	if dotSegment {
		// 点段守卫(与设备腿同防,防御纵深):点段进上游 mux 会 cleanPath
		// 失配 301,代理腿一旦跟随即形成跨跳自拨放大。Go ServeMux 在路由前
		// 已清路径,正常形态到不了这里;守卫兜直呼 handler / 未来注册形态
		// 变更的缝隙。浏览器解析相对 URL 后不会产出点段,零误杀。
		writeError(w, http.StatusBadRequest, "invalid assist service path")
		return
	}

	// 铸凭据可用短期限(控制面小调用,10s);转发必须用 req.Context()——
	// 镜像流的寿命跟着浏览器请求走,零额外期限。
	mintCtx, cancelMint := context.WithTimeout(req.Context(), accountDeleteUpstreamTimeout)
	token, _, err := r.phoneServerAssistAdminToken(mintCtx, baseURL, password)
	cancelMint()
	if err != nil {
		slog.Warn("assist service proxy phone server login failed", "error", err)
		writeError(w, http.StatusBadGateway, "failed to authenticate with phone server")
		return
	}

	// PS 收形:/api/admin/assist/sessions/{sid}/service/<rest>;设备期待前缀
	// /assist/service/<rest> 并由它自己剥离(平台侧 :id 段入设备前已剥,
	// 重挂责任在 PS 腿)。remainder 用转义形态,避免二次解码破坏含 %XX 的资产名。
	target := baseURL + "/api/admin/assist/sessions/" + url.PathEscape(sessionID) + "/service" + remainder
	if req.URL.RawQuery != "" {
		target += "?" + req.URL.RawQuery
	}

	var body io.Reader
	if req.Body != nil && req.Method != http.MethodGet && req.Method != http.MethodHead {
		body = req.Body
	}
	upReq, err := http.NewRequestWithContext(req.Context(), req.Method, target, body)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to build phone server request")
		return
	}
	if req.ContentLength >= 0 {
		upReq.ContentLength = req.ContentLength // 精确透传长度,写方法不退化 chunked
	}
	for _, name := range assistProxyForwardRequestHeaders {
		if value := req.Header.Get(name); value != "" {
			upReq.Header.Set(name, value)
		}
	}
	// PS 管理面凭据(isAdminConsoleRequest 闸):awt_ 只在服务端 hop 之间流动,
	// 不落浏览器、不进设备。
	upReq.Header.Set("x-admin-token", token)
	upReq.Header.Set("x-admin-console", "1")

	resp, err := assistProxyClient.Do(upReq)
	if err != nil {
		slog.Warn("assist service proxy phone server request failed", "session_id", sessionID, "error", err)
		writeError(w, http.StatusBadGateway, "phone server request failed")
		return
	}
	defer resp.Body.Close()

	// 响应头整包透传后逐项剥除(白名单拷贝会丢上游自定义头,拷贝再剥只掐
	// 命中的):Set-Cookie(设备腿已剥,防御性再剥——凭据绝不渗进官网 origin)、
	// 逐跳头、iframe 阻断头。
	copyHeaders(w.Header(), resp.Header)
	w.Header().Del("Set-Cookie")
	stripAssistProxyFrameHeaders(w.Header())
	stripAssistProxyHopByHopHeaders(w.Header())

	w.WriteHeader(resp.StatusCode)
	// 逐写即 flush(头发出后才装包装;不支持 Flusher 的底层不包,行为同改前)。
	if flusher, ok := w.(http.Flusher); ok {
		w = assistProxyFlushWriter{ResponseWriter: w, flush: flusher.Flush}
	}
	if _, err := io.Copy(w, resp.Body); err != nil {
		// 头已发出,状态无法回改;断流按日志透出(浏览器侧表现为连接截断)。
		slog.Warn("assist service proxy copy failed", "session_id", sessionID, "error", err)
	}
}

// assistProxyFlushWriter Write 后即 flush 的流穿包装(照 alianggate
// assistServiceFlushWriter 原文移植)。刻意不实现 ReaderFrom——io.Copy 优先
// 走 ReadFrom 通道会绕过 per-Write flush,小帧滞 2KB bufio 缓冲的迟滞原样
// 复现;嵌入字段是 http.ResponseWriter 接口,底层具体类型的 ReadFrom 不外露,
// io.Copy 恒走 per-Write 通道。
type assistProxyFlushWriter struct {
	http.ResponseWriter
	flush func()
}

func (w assistProxyFlushWriter) Write(data []byte) (int, error) {
	n, err := w.ResponseWriter.Write(data)
	w.flush()
	return n, err
}

// copyHeaders 整包拷贝(直拷式,保留上游自定义头)。
func copyHeaders(dst, src http.Header) {
	for name, values := range src {
		for _, value := range values {
			dst.Add(name, value)
		}
	}
}

// stripAssistProxyFrameHeaders 剥 iframe 阻断头(与设备腿 stripAssistFrameHeaders
// 同语义):X-Frame-Options 全剥;CSP 仅摘 frame-ancestors 指令、其余指令逐字
// 透传(改写整条 CSP 会连脚本白名单一起丢);摘空整条 CSP 则删头(纯
// frame-ancestors 的 CSP 留空值是畸形头)。CSP-Report-Only 不拦嵌入,原样透传。
func stripAssistProxyFrameHeaders(header http.Header) {
	header.Del("X-Frame-Options")
	values := header.Values("Content-Security-Policy")
	if len(values) == 0 {
		return
	}
	var kept []string
	for _, value := range values {
		if filtered := filterAssistProxyCSPFrameAncestors(value); filtered != "" {
			kept = append(kept, filtered)
		}
	}
	header.Del("Content-Security-Policy")
	for _, value := range kept {
		header.Add("Content-Security-Policy", value)
	}
}

// filterAssistProxyCSPFrameAncestors 从单条 CSP 值里摘 frame-ancestors 指令
// (指令名大小写不敏感,分号分隔),返回其余指令的分号重组;全摘/原本为空
// 返回空串。
func filterAssistProxyCSPFrameAncestors(value string) string {
	var kept []string
	for _, directive := range strings.Split(value, ";") {
		fields := strings.Fields(directive)
		if len(fields) == 0 {
			continue
		}
		if strings.EqualFold(fields[0], "frame-ancestors") {
			continue
		}
		kept = append(kept, strings.TrimSpace(directive))
	}
	return strings.Join(kept, "; ")
}

// stripAssistProxyHopByHopHeaders 剥逐跳头(RFC 7230 §6.1):固定族 + Connection
// 头点名的连接私有头(先取点名清单再删头,顺序不能反)。
func stripAssistProxyHopByHopHeaders(header http.Header) {
	var connectionNamed []string
	for _, value := range header.Values("Connection") {
		for _, token := range strings.Split(value, ",") {
			if name := strings.TrimSpace(token); name != "" {
				connectionNamed = append(connectionNamed, name)
			}
		}
	}
	for _, name := range []string{
		"Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
		"TE", "Trailer", "Transfer-Encoding", "Upgrade",
	} {
		header.Del(name)
	}
	for _, name := range connectionNamed {
		header.Del(name)
	}
}

// assistProxyEscapedRemainder 取镜像子树其余段:优先从转义路径按挂载前缀切割
// (避免二次解码破坏含 %XX 的资产名);失配(Go mux 已按同形前缀匹配,理论
// 不可达)回落解码通配段重组。第二返回值=点段命中(mux 通配值已解码,
// %2e/%2e%2e 变体在此成为字面点段,判定全覆盖)。
func assistProxyEscapedRemainder(req *http.Request, sessionID string) (string, bool) {
	escaped := req.URL.EscapedPath()
	mount := "/admin/assist/sessions/" + url.PathEscape(sessionID) + "/service"
	remainder := ""
	if strings.HasPrefix(escaped, mount) {
		remainder = strings.TrimPrefix(escaped, mount)
	} else {
		remainder = "/" + strings.Trim(req.PathValue("path"), "/")
	}
	if remainder == "" {
		remainder = "/"
	}
	return remainder, assistProxyPathHasDotSegment(req.PathValue("path"))
}

// assistProxyPathHasDotSegment 点段守卫:任一切段为 "."/".." 即真。
func assistProxyPathHasDotSegment(pathValue string) bool {
	for _, segment := range strings.Split(pathValue, "/") {
		if segment == "." || segment == ".." {
			return true
		}
	}
	return false
}
