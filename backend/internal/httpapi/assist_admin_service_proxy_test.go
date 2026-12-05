package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// assistServiceStub plays the companion phone platform server's streaming
// service-proxy surface for the Phase B page-mirror hop: POST /api/admin/login
// (counts mints, shared cache with the Phase A face) plus the full
// /api/admin/assist/sessions/{id}/service/* subtree (records forwarded calls,
// default response exercises the header-hygiene contract: frame-blocking
// headers + Set-Cookie that the Go leg must strip).
type assistServiceStub struct {
	server *httptest.Server

	mu             sync.Mutex
	loginCount     int
	serviceCalls   []recordedAssistServiceCall
	serviceHandler func(w http.ResponseWriter, req *http.Request)
}

type recordedAssistServiceCall struct {
	Method            string
	Path              string
	Query             string
	AdminToken        string
	AdminConsole      string
	Accept            string
	ContentType       string
	Range             string
	IfNoneMatch       string
	IfModifiedSince   string
	IfUnmodifiedSince string
	Authorization     string
	Cookie            string
	Body              string
}

func newAssistServiceStub(t *testing.T) *assistServiceStub {
	t.Helper()

	const adminPassword = "phone-admin-password"
	const adminToken = "awt_assist_stub_session"
	stub := &assistServiceStub{}
	stub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == http.MethodPost && req.URL.Path == "/api/admin/login" {
			var body struct {
				Password string `json:"password"`
			}
			_ = json.NewDecoder(req.Body).Decode(&body)
			if body.Password != adminPassword {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			stub.mu.Lock()
			stub.loginCount++
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(fmt.Sprintf(`{"token":%q,"expires_at":%q}`,
				adminToken, time.Now().UTC().Add(24*time.Hour).Format(time.RFC3339))))
			return
		}
		// 镜像子树:必须携带服务端 awt_ 管理凭据(isAdminConsoleRequest 闸)。
		if strings.HasPrefix(req.URL.Path, "/api/admin/assist/sessions/") && strings.Contains(req.URL.Path, "/service/") {
			if req.Header.Get("x-admin-token") != adminToken || req.Header.Get("x-admin-console") != "1" {
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"admin_only"}`))
				return
			}
			bodyRaw := readAllBody(req)
			stub.mu.Lock()
			stub.serviceCalls = append(stub.serviceCalls, recordedAssistServiceCall{
				Method:            req.Method,
				Path:              req.URL.Path,
				Query:             req.URL.RawQuery,
				AdminToken:        req.Header.Get("x-admin-token"),
				AdminConsole:      req.Header.Get("x-admin-console"),
				Accept:            req.Header.Get("Accept"),
				ContentType:       req.Header.Get("Content-Type"),
				Range:             req.Header.Get("Range"),
				IfNoneMatch:       req.Header.Get("If-None-Match"),
				IfModifiedSince:   req.Header.Get("If-Modified-Since"),
				IfUnmodifiedSince: req.Header.Get("If-Unmodified-Since"),
				Authorization:     req.Header.Get("Authorization"),
				Cookie:            req.Header.Get("Cookie"),
				Body:              string(bodyRaw),
			})
			handler := stub.serviceHandler
			stub.mu.Unlock()
			if handler != nil {
				handler(w, req)
				return
			}
			// 默认响应:携带 Go 腿必须剥除的三类头(帧阻断 + 凭据渗漏)。
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Add("Content-Security-Policy", "frame-ancestors 'self'; script-src 'self'")
			w.Header().Add("Set-Cookie", "aliang_dashboard_session=stub; Path=/")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<html><body>mirror</body></html>"))
			return
		}
		t.Errorf("unexpected phone server call: %s %s", req.Method, req.URL.Path)
	}))
	t.Cleanup(stub.server.Close)
	return stub
}

func (s *assistServiceStub) loginCountValue() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loginCount
}

func (s *assistServiceStub) serviceCallCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.serviceCalls)
}

func (s *assistServiceStub) lastServiceCall() recordedAssistServiceCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.serviceCalls) == 0 {
		return recordedAssistServiceCall{}
	}
	return s.serviceCalls[len(s.serviceCalls)-1]
}

// newAssistServiceTestRoutes 直呼形态的 routes 实例(绕开鉴权中间件,中间件
// 由既有注册测试覆盖;handler 级断言聚焦流式/头卫生契约)。
func newAssistServiceTestRoutes(stub *assistServiceStub) *routes {
	return &routes{
		phoneServerAdminURL:      stub.server.URL,
		phoneServerAdminPassword: "phone-admin-password",
	}
}

func doServiceProxy(t *testing.T, r *routes, method, target string, body *strings.Reader, extraHeaders map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body != nil {
		req = httptest.NewRequest(method, target, body)
	} else {
		req = httptest.NewRequest(method, target, nil)
	}
	// 直呼 handler 绕开了 mux:{id} 通配值须手工注入(SetPathValue,mux 匹配
	// 形态下由 ServeMux 填充)。
	segments := strings.Split(req.URL.Path, "/")
	if len(segments) > 4 {
		req.SetPathValue("id", segments[4])
	}
	for name, value := range extraHeaders {
		req.Header.Set(name, value)
	}
	rec := httptest.NewRecorder()
	r.handleAdminAssistServiceProxy(rec, req)
	return rec
}

// TestHandleAdminAssistServiceProxyForwardsAndStrips 锁定 Go 腿核心契约:
//   - 请求方向只转白名单头;浏览器 Authorization/Cookie 绝不下行;
//   - PS 管理面凭据走 x-admin-token + x-admin-console;
//   - 响应 Set-Cookie / X-Frame-Options 剥净,CSP 仅摘 frame-ancestors;
//   - status + body + content-type 原样透传。
func TestHandleAdminAssistServiceProxyForwardsAndStrips(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)

	rec := doServiceProxy(t, r, http.MethodGet, "/admin/assist/sessions/assist-42/service/assets/app.js?x=1", nil, map[string]string{
		"Accept":        "text/html,application/xhtml+xml",
		"Range":         "bytes=0-1023",
		"Authorization": "Bearer browser-session-token",
		"Cookie":        "aliang_dashboard_session=leak; other=1",
		"X-Admin-Extra": "spoof",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
	}

	call := stub.lastServiceCall()
	if call.Path != "/api/admin/assist/sessions/assist-42/service/assets/app.js" {
		t.Fatalf("forwarded path = %q, want the PS-shaped mirror path", call.Path)
	}
	if call.Query != "x=1" {
		t.Fatalf("forwarded query = %q, want x=1", call.Query)
	}
	if !strings.HasPrefix(call.AdminToken, "awt_") || call.AdminConsole != "1" {
		t.Fatalf("PS admin credentials missing: token=%q console=%q", call.AdminToken, call.AdminConsole)
	}
	if call.Accept != "text/html,application/xhtml+xml" || call.Range != "bytes=0-1023" {
		t.Fatalf("whitelisted headers must be forwarded verbatim: accept=%q range=%q", call.Accept, call.Range)
	}
	if call.Authorization != "" {
		t.Fatalf("browser Authorization must not leak downstream, got %q", call.Authorization)
	}
	if call.Cookie != "" {
		t.Fatalf("browser Cookie must not leak downstream, got %q", call.Cookie)
	}

	// 响应头卫生。
	if got := rec.Header().Get("Set-Cookie"); got != "" {
		t.Fatalf("Set-Cookie must be stripped, got %q", got)
	}
	if got := rec.Header().Get("X-Frame-Options"); got != "" {
		t.Fatalf("X-Frame-Options must be stripped, got %q", got)
	}
	if got := rec.Header().Get("Content-Security-Policy"); got != "script-src 'self'" {
		t.Fatalf("CSP = %q, want only frame-ancestors removed", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("content-type = %q, must pass through", got)
	}
	if got := rec.Body.String(); got != "<html><body>mirror</body></html>" {
		t.Fatalf("body = %q, must pass through verbatim", got)
	}
}

// TestHandleAdminAssistServiceProxySharesCredentialCache 铸一次、全 assist 面
// 复用:镜像流是高频小请求面,凭据必须走既有缓存,绝不每请求现铸 awt_。
func TestHandleAdminAssistServiceProxySharesCredentialCache(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)

	for i := 0; i < 3; i++ {
		rec := doServiceProxy(t, r, http.MethodGet, fmt.Sprintf("/admin/assist/sessions/assist-1/service/api/dashboard/%d", i), nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("request %d: status = %d, body=%s", i, rec.Code, rec.Body.String())
		}
	}
	if got := stub.loginCountValue(); got != 1 {
		t.Fatalf("phone server logins = %d, want 1 (cached credential shared)", got)
	}
	if got := stub.serviceCallCount(); got != 3 {
		t.Fatalf("service calls = %d, want 3", got)
	}
}

// TestHandleAdminAssistServiceProxyDoesNotFollowRedirects 3xx 必须原样透传
// (ErrUseLastResponse),绝不在 Go 腿内跟随——Location 的重挂责任在 PS/Next
// 两跳,这里跟随会把追链解析进错误 origin。
func TestHandleAdminAssistServiceProxyDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)
	stub.mu.Lock()
	stub.serviceHandler = func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Location", "/api/admin/assist/sessions/assist-1/service/login?next=1")
		w.WriteHeader(http.StatusFound)
	}
	stub.mu.Unlock()

	rec := doServiceProxy(t, r, http.MethodGet, "/admin/assist/sessions/assist-1/service/", nil, nil)
	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302 passed through", rec.Code)
	}
	if got := rec.Header().Get("Location"); got != "/api/admin/assist/sessions/assist-1/service/login?next=1" {
		t.Fatalf("location = %q, must pass through verbatim", got)
	}
	if got := stub.serviceCallCount(); got != 1 {
		t.Fatalf("service calls = %d, want 1 (redirect must not be followed)", got)
	}
}

// TestHandleAdminAssistServiceProxyConditionalHeadersAndCaching 条件请求族
// 与缓存语义契约(m1 三跳白名单的 Go 腿半边):
//   - if-none-match / if-modified-since / if-unmodified-since 必须逐字下行——
//     浏览器 etag revalidation 不透传就退化成每次全量 200,四跳 WAN 链把
//     页面 Tab 加载时长成倍放大;
//   - 上游 cache-control / etag 响应头原样透传(整包 copyHeaders 的契约钉:
//     未来的白名单化不得丢掉缓存语义)。
func TestHandleAdminAssistServiceProxyConditionalHeadersAndCaching(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)
	stub.mu.Lock()
	stub.serviceHandler = func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=60")
		w.Header().Set("ETag", `"mirror-etag-1"`)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<html><body>cached</body></html>"))
	}
	stub.mu.Unlock()

	rec := doServiceProxy(t, r, http.MethodGet, "/admin/assist/sessions/assist-1/service/assets/app.css", nil, map[string]string{
		"If-None-Match":       `"mirror-etag-1"`,
		"If-Modified-Since":   "Thu, 04 Dec 2026 00:00:00 GMT",
		"If-Unmodified-Since": "Thu, 04 Dec 2026 12:00:00 GMT",
		// 浏览器 Cookie 只在本跳换装,绝不随行(既有契约,顺手同钉)。
		"Cookie": "aliang_dashboard_session=leak",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
	}

	call := stub.lastServiceCall()
	if call.Path != "/api/admin/assist/sessions/assist-1/service/assets/app.css" {
		t.Fatalf("forwarded path = %q", call.Path)
	}
	if call.IfNoneMatch != `"mirror-etag-1"` {
		t.Fatalf("if-none-match = %q, must be forwarded verbatim", call.IfNoneMatch)
	}
	if call.IfModifiedSince != "Thu, 04 Dec 2026 00:00:00 GMT" {
		t.Fatalf("if-modified-since = %q, must be forwarded verbatim", call.IfModifiedSince)
	}
	if call.IfUnmodifiedSince != "Thu, 04 Dec 2026 12:00:00 GMT" {
		t.Fatalf("if-unmodified-since = %q, must be forwarded verbatim", call.IfUnmodifiedSince)
	}
	if call.Cookie != "" {
		t.Fatalf("browser Cookie must not leak downstream, got %q", call.Cookie)
	}

	if got := rec.Header().Get("Cache-Control"); got != "public, max-age=60" {
		t.Fatalf("cache-control = %q, must pass through to the browser", got)
	}
	if got := rec.Header().Get("ETag"); got != `"mirror-etag-1"` {
		t.Fatalf("etag = %q, must pass through to the browser", got)
	}
}

// TestHandleAdminAssistServiceProxyStreamsLargeBody >1MB 响应不得被截断:
// 1MB LimitReader 是 forwardPhoneServerBody 的控制面病根,本腿必须整流直通。
func TestHandleAdminAssistServiceProxyStreamsLargeBody(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)
	const bodySize = 2 << 20 // 2MiB,跨过 1MB LimitReader 的病根线
	stub.mu.Lock()
	stub.serviceHandler = func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.WriteHeader(http.StatusOK)
		chunk := strings.Repeat("a", 64<<10)
		for written := 0; written < bodySize; written += len(chunk) {
			_, _ = w.Write([]byte(chunk))
		}
	}
	stub.mu.Unlock()

	rec := doServiceProxy(t, r, http.MethodGet, "/admin/assist/sessions/assist-1/service/assets/big.bin", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if got := rec.Body.Len(); got != bodySize {
		t.Fatalf("streamed body = %d bytes, want %d (no truncation)", got, bodySize)
	}
}

// TestHandleAdminAssistServiceProxyFlushWriterPerWrite 逐写即 flush 的写包装
// 契约:每次 Write 触发一次 Flush,小帧(SSE/事件流)不得滞缓冲;io.Copy 走的
// 正是本包装的 per-Write 通道(刻意不实现 ReaderFrom)。
func TestHandleAdminAssistServiceProxyFlushWriterPerWrite(t *testing.T) {
	t.Parallel()

	rec := httptest.NewRecorder()
	spy := &flushSpyWriter{ResponseWriter: rec}
	w := assistProxyFlushWriter{ResponseWriter: spy, flush: spy.Flush}
	w.Write([]byte("chunk-1"))
	w.Write([]byte("chunk-2"))
	if got := rec.Body.String(); got != "chunk-1chunk-2" {
		t.Fatalf("buffered body = %q", got)
	}
	if spy.flushes != 2 {
		t.Fatalf("flushes = %d, want one per Write (2)", spy.flushes)
	}
}

// TestHandleAdminAssistServiceProxyMethodWhitelist 裸路径注册下 mux 不分方法,
// 方法白名单在 handler 内唯一生效:TRACE 405 且零上游调用,DELETE 照常转发。
func TestHandleAdminAssistServiceProxyMethodWhitelist(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)

	rec := doServiceProxy(t, r, http.MethodTrace, "/admin/assist/sessions/assist-1/service/", nil, nil)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("TRACE status = %d, want 405", rec.Code)
	}
	if got := stub.serviceCallCount(); got != 0 {
		t.Fatalf("service calls = %d, want 0 after 405", got)
	}

	rec = doServiceProxy(t, r, http.MethodDelete, "/admin/assist/sessions/assist-1/service/api/dashboard/items/7", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE status = %d, want forwarded", rec.Code)
	}
	if got := stub.lastServiceCall(); got.Method != http.MethodDelete {
		t.Fatalf("forwarded method = %q, want DELETE", got.Method)
	}
}

// TestHandleAdminAssistServiceProxyForwardedBody 写方法的 body 原样流穿
// (镜像操作面是 POST/PUT 携带的,PROXY-FIRST 零解析)。
func TestHandleAdminAssistServiceProxyForwardedBody(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	r := newAssistServiceTestRoutes(stub)

	payload := `{"action":"save","value":"保持原样"}`
	rec := doServiceProxy(t, r, http.MethodPost, "/admin/assist/sessions/assist-1/service/api/dashboard/config",
		strings.NewReader(payload), map[string]string{"Content-Type": "application/json"})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
	}
	call := stub.lastServiceCall()
	if call.Body != payload {
		t.Fatalf("forwarded body = %q, want verbatim %q", call.Body, payload)
	}
	if call.ContentType != "application/json" {
		t.Fatalf("forwarded content-type = %q, want application/json", call.ContentType)
	}
}

// TestAssistProxyPathHasDotSegment 点段守卫(纯函数):字面与 %2e 解码形态
// 全覆盖,合法路径零误杀。
func TestAssistProxyPathHasDotSegment(t *testing.T) {
	t.Parallel()

	cases := []struct {
		pathValue string
		want      bool
	}{
		{"assets/app.js", false},
		{"a.b/c.d.js", false},
		{"", false},
		{"..", true},
		{"assets/../secret", true},
		{"./secret", true},
	}
	for _, tt := range cases {
		if got := assistProxyPathHasDotSegment(tt.pathValue); got != tt.want {
			t.Fatalf("assistProxyPathHasDotSegment(%q) = %v, want %v", tt.pathValue, got, tt.want)
		}
	}
}

// TestHandleAdminAssistServiceProxyRegisteredViaMux 端到端注册形态:裸模式
// 通配子树挂在 authenticated(RequireAdmin) 之后,mux 按形状命中本 handler,
// 与 approve/reject/end 的方法限定模式互不冲突。
func TestHandleAdminAssistServiceProxyRegisteredViaMux(t *testing.T) {
	t.Parallel()

	stub := newAssistServiceStub(t)
	database := setupTestDB(t)
	m := http.NewServeMux()
	RegisterRoutesWithOptions(m, database, RoutesOptions{
		PhoneServerAdminURL:      stub.server.URL,
		PhoneServerAdminPassword: "phone-admin-password",
	})
	token := seedUserWithSession(t, database, "mirror-admin@example.com", "admin")

	req := httptest.NewRequest(http.MethodGet, "/admin/assist/sessions/assist-9/service/assets/index.html", nil)
	setBearerAuth(req, token)
	rec := httptest.NewRecorder()
	m.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("mux-routed status = %d, body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Set-Cookie"); got != "" {
		t.Fatalf("Set-Cookie must be stripped through the full chain, got %q", got)
	}
}

// flushSpyWriter 计数 Flush 的 ResponseWriter(逐写 flush 契约的探针)。
type flushSpyWriter struct {
	http.ResponseWriter
	flushes int
}

func (w *flushSpyWriter) Flush() {
	w.flushes++
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// decodeJSONBody / readAllBody 测试侧小工具(stub 内用,与 handler 面解耦)。
func readAllBody(req *http.Request) []byte {
	raw, _ := io.ReadAll(req.Body)
	return raw
}
