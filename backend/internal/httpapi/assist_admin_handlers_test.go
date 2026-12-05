package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// phoneServerAssistStub plays the companion phone platform server's admin
// console for the assist proxy face: POST /api/admin/login (counts mints),
// GET /api/admin/assist/sessions and POST /api/admin/assist/sessions/{id}/{action}
// (records forwarded bodies). expiresAt 是每次 login 回给的凭据寿命,供缓存
// 临期重铸断言使用。
type phoneServerAssistStub struct {
	server *httptest.Server

	mu           sync.Mutex
	loginCount   int
	listCount    int
	actionCount  int
	actionBodies []string
	expiresAt    string
}

func newPhoneServerAssistStub(t *testing.T, expiresAt string) *phoneServerAssistStub {
	t.Helper()

	const adminPassword = "phone-admin-password"
	const adminToken = "awt_assist_stub_session"
	stub := &phoneServerAssistStub{expiresAt: expiresAt}
	stub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		// Login first: admin routes only accept the short-lived awt_ session
		// issued by POST /api/admin/login, never a static credential.
		if req.Method == http.MethodPost && req.URL.Path == "/api/admin/login" {
			var body struct {
				Password string `json:"password"`
			}
			_ = json.NewDecoder(req.Body).Decode(&body)
			if body.Password != adminPassword {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"invalid_admin_password"}`))
				return
			}
			stub.mu.Lock()
			stub.loginCount++
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(fmt.Sprintf(`{"token":%q,"expires_at":%q}`, adminToken, stub.expiresAt)))
			return
		}
		if req.Header.Get("x-admin-token") != adminToken || req.Header.Get("x-admin-console") != "1" {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"admin_only"}`))
			return
		}
		switch {
		case req.Method == http.MethodGet && req.URL.Path == "/api/admin/assist/sessions":
			stub.mu.Lock()
			stub.listCount++
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"sessions":[]}`))
		case req.Method == http.MethodPost && strings.HasPrefix(req.URL.Path, "/api/admin/assist/sessions/"):
			var body map[string]any
			_ = json.NewDecoder(req.Body).Decode(&body)
			stub.mu.Lock()
			stub.actionCount++
			stub.actionBodies = append(stub.actionBodies, string(mustJSON(t, body)))
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"session":{"session_id":"sess_1","state":"active"}}`))
		default:
			t.Fatalf("unexpected phone server call: %s %s", req.Method, req.URL.Path)
		}
	}))
	t.Cleanup(stub.server.Close)
	return stub
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal stub body: %v", err)
	}
	return raw
}

func (s *phoneServerAssistStub) loginCountValue() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loginCount
}

func (s *phoneServerAssistStub) listCountValue() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listCount
}

func (s *phoneServerAssistStub) lastActionBody() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.actionBodies) == 0 {
		return nil
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(s.actionBodies[len(s.actionBodies)-1]), &body); err != nil {
		return nil
	}
	return body
}

func newAssistTestRoutes(t *testing.T, stub *phoneServerAssistStub) (*http.ServeMux, string) {
	t.Helper()

	database := setupTestDB(t)
	m := http.NewServeMux()
	RegisterRoutesWithOptions(m, database, RoutesOptions{
		PhoneServerAdminURL:      stub.server.URL,
		PhoneServerAdminPassword: "phone-admin-password",
	})
	token := seedUserWithSession(t, database, "assist-admin@example.com", "admin")
	return m, token
}

// TestHandleAdminAssistTokenReusedUntilNearExpiry locks in the assist-face
// credential cache: the awt_ mint is reused across list/actions/session-token
// calls and only re-minted when the cached credential is within the refresh
// ahead of expiry — not once per request.
func TestHandleAdminAssistTokenReusedUntilNearExpiry(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		expiresAt   func() string
		wantLogins  int
		description string
	}{
		{
			name: "far expiry reuses the cached credential",
			// 每请求回同一个远期寿命:两个请求只应现铸一次。
			expiresAt:  func() string { return time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339) },
			wantLogins: 1,
		},
		{
			name: "near expiry re-mints on the next request",
			// 剩余 4 分钟 < refresh-ahead(5 分钟):第二个请求必须重铸。
			expiresAt:  func() string { return time.Now().UTC().Add(4 * time.Minute).Format(time.RFC3339) },
			wantLogins: 2,
		},
		{
			name: "unparseable expires_at falls back to a bounded short cache",
			// expires_at 缺失:按 10 分钟兜底折算,窗口内两个请求仍只铸一次。
			expiresAt:  func() string { return "" },
			wantLogins: 1,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			stub := newPhoneServerAssistStub(t, tt.expiresAt())
			mux, token := newAssistTestRoutes(t, stub)

			for i := 0; i < 2; i++ {
				req := httptest.NewRequest(http.MethodGet, "/admin/assist/sessions", nil)
				setBearerAuth(req, token)
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("request %d: status = %d, body=%s", i, rec.Code, rec.Body.String())
				}
			}

			if got := stub.listCountValue(); got != 2 {
				t.Fatalf("phone server list calls = %d, want 2", got)
			}
			if got := stub.loginCountValue(); got != tt.wantLogins {
				t.Fatalf("phone server logins = %d, want %d (%s)", got, tt.wantLogins, tt.name)
			}
		})
	}
}

// TestHandleAdminAssistSessionTokenHandsSharedCredential verifies the
// session-token endpoint serves the same cached credential as the list proxy
// (one mint shared across the whole assist face).
func TestHandleAdminAssistSessionTokenHandsSharedCredential(t *testing.T) {
	t.Parallel()

	stub := newPhoneServerAssistStub(t, time.Now().UTC().Add(24*time.Hour).Format(time.RFC3339))
	mux, token := newAssistTestRoutes(t, stub)

	// 先走一次 list,把凭据铸进缓存。
	req := httptest.NewRequest(http.MethodGet, "/admin/assist/sessions", nil)
	setBearerAuth(req, token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d, body=%s", rec.Code, rec.Body.String())
	}

	// session-token 端点必须复用同一枚凭据,不再触发第二次 login。
	req = httptest.NewRequest(http.MethodGet, "/admin/assist/session-token", nil)
	setBearerAuth(req, token)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("session-token status = %d, body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		PSWsBaseURL string `json:"ps_ws_base_url"`
		Token       string `json:"token"`
		ExpiresAt   string `json:"expires_at"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode session-token response: %v", err)
	}
	if payload.Token != "awt_assist_stub_session" {
		t.Fatalf("token = %q, want the stub credential", payload.Token)
	}
	if payload.PSWsBaseURL != stub.server.URL {
		t.Fatalf("ps_ws_base_url = %q, want %q", payload.PSWsBaseURL, stub.server.URL)
	}
	if payload.ExpiresAt == "" {
		t.Fatalf("expires_at must be forwarded to the browser")
	}
	if got := stub.loginCountValue(); got != 1 {
		t.Fatalf("phone server logins = %d, want 1 (cache must be shared)", got)
	}
}

// TestHandleAdminAssistActionAdminEmailAuthority locks in the authority-first
// admin_email injection: the authenticated admin's email always wins, and an
// empty admin email deletes the client-declared key outright.
func TestHandleAdminAssistActionAdminEmailAuthority(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name          string
		adminEmail    string
		requestBody   string
		wantAdminMail string // "" = 键必须不存在
	}{
		{
			name:          "authenticated admin email overrides the client-declared one",
			adminEmail:    "chief@example.com",
			requestBody:   `{"admin_email":"spoof@example.com","reason":"misbehaving"}`,
			wantAdminMail: "chief@example.com",
		},
		{
			name:          "empty admin email deletes the client-declared key",
			adminEmail:    "",
			requestBody:   `{"admin_email":"spoof@example.com","reason":"misbehaving"}`,
			wantAdminMail: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			stub := newPhoneServerAssistStub(t, time.Now().UTC().Add(24*time.Hour).Format(time.RFC3339))
			database := setupTestDB(t)
			m := http.NewServeMux()
			RegisterRoutesWithOptions(m, database, RoutesOptions{
				PhoneServerAdminURL:      stub.server.URL,
				PhoneServerAdminPassword: "phone-admin-password",
			})
			token := seedUserWithSession(t, database, tt.adminEmail, "admin")

			req := httptest.NewRequest(http.MethodPost, "/admin/assist/sessions/sess_1/approve", strings.NewReader(tt.requestBody))
			setBearerAuth(req, token)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			m.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
			}

			body := stub.lastActionBody()
			if body == nil {
				t.Fatalf("expected the stub to record a forwarded body")
			}
			if got, _ := body["admin_email"].(string); got != tt.wantAdminMail {
				t.Fatalf("forwarded admin_email = %q, want %q", got, tt.wantAdminMail)
			}
			if _, hasKey := body["admin_email"]; hasKey && tt.wantAdminMail == "" {
				t.Fatalf("forwarded body must not carry admin_email, got %v", body)
			}
			// 与 admin_email 无关的业务字段必须原样保留。
			if got, _ := body["reason"].(string); got != "misbehaving" {
				t.Fatalf("forwarded reason = %q, want %q", got, "misbehaving")
			}
		})
	}
}
