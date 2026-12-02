package oauth_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
)

func TestConsentPageHeadersAndProtectedHTTPMiddleware(t *testing.T) {
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Cleanup()

	var observedAccept string
	var observedUserID string
	var observedExtraToken bool

	srv := oauth.NewServer(app, oauth.Config{
		PublicURL: "https://api.example.test",
		Scopes: []oauth.Scope{
			{Name: "mcp:read", Default: true},
			{Name: "mcp:write", Default: false},
		},
		ExtraTokenVerifier: func(ctx context.Context, token string, req *http.Request) (*oauth.TokenInfo, error) {
			if token == "legacy-extra-token" {
				return &oauth.TokenInfo{
					UserID:   "extra-u1",
					Scopes:   []string{"mcp:read"},
					TokenID:  "extra-grant",
					Resource: "https://api.example.test/mcp",
				}, nil
			}
			return nil, oauth.ErrInvalidToken
		},
	})

	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.Mount(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatal(err)
	}

	router.GET("/authorize", func(e *core.RequestEvent) error {
		return e.String(http.StatusOK, "consent")
	}).BindFunc(oauth.ConsentPageHeaders())

	mcpHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observedAccept = r.Header.Get("Accept")
		info := oauth.TokenInfoFromContext(r.Context())
		if info != nil {
			observedUserID = info.UserID
			observedExtraToken = info.UserID == "extra-u1"
		}
		if err := oauth.RequireScopes(r.Context(), "mcp:read"); err != nil {
			http.Error(w, err.Error(), http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	srv.MountProtectedHTTP(router, "/mcp", mcpHandler)
	srv.MountProtectedHTTP(router, "/mcp-admin", mcpHandler, oauth.WithRequiredScopes("mcp:write"), oauth.WithRateLimit(2))

	mux, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}

	// 1. ConsentPageHeaders sets anti-framing & no-store headers
	consentReq := httptest.NewRequest(http.MethodGet, "/authorize", nil)
	consentRec := httptest.NewRecorder()
	mux.ServeHTTP(consentRec, consentReq)
	if consentRec.Header().Get("X-Frame-Options") != "DENY" ||
		consentRec.Header().Get("Content-Security-Policy") != "frame-ancestors 'none'" ||
		!strings.Contains(consentRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("unexpected consent security headers: %v", consentRec.Header())
	}

	// 2. Obtain a real OAuth access token and refresh token
	user, pbTok := createVerifiedUser(t, app, "mcp@example.com", true)
	verifier := "protected-middleware-verifier-over-43-characters"
	challenge := pkceChallenge(verifier)
	appResp, _ := doJSONReq(t, mux, http.MethodPost, "/oauth/consent", pbTok, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user.Id,
		"client_id":             "claude-connector",
		"redirect_uri":          "https://claude.ai/api/mcp/auth_callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
		"scope":                 "mcp:read",
	}, http.StatusOK)
	u, _ := url.Parse(appResp["redirect_to"].(string))
	tokResp, _ := doForm(t, mux, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {"claude-connector"},
		"code":          {u.Query().Get("code")},
		"code_verifier": {verifier},
	}, nil, http.StatusOK)
	accessTok := tokResp["access_token"].(string)
	refreshTok := tokResp["refresh_token"].(string)

	callMCP := func(method, path, origin, host, bearer string, extraOrigins ...string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(`{}`))
		req.Host = host
		if origin != "" {
			req.Header.Add("Origin", origin)
		}
		for _, o := range extraOrigins {
			req.Header.Add("Origin", o)
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// 3. Origin and Host checks
	if rec := callMCP(http.MethodPost, "/mcp", "https://evil.example", "api.example.test", accessTok); rec.Code != http.StatusForbidden {
		t.Fatalf("disallowed Origin = %d, want 403", rec.Code)
	}
	if rec := callMCP(http.MethodPost, "/mcp", "null", "api.example.test", accessTok); rec.Code != http.StatusForbidden {
		t.Fatalf("null Origin = %d, want 403", rec.Code)
	}
	if rec := callMCP(http.MethodPost, "/mcp", "https://api.example.test", "api.example.test", accessTok, "https://api.example.test"); rec.Code != http.StatusForbidden {
		t.Fatalf("duplicate Origin = %d, want 403", rec.Code)
	}
	if rec := callMCP(http.MethodPost, "/mcp", "", "evil-host.example", accessTok); rec.Code != http.StatusForbidden {
		t.Fatalf("wrong Host on non-loopback = %d, want 403", rec.Code)
	}

	// 4. Unauthenticated GET / POST / DELETE return 401 + WWW-Authenticate BEFORE 405
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		rec := callMCP(method, "/mcp", "", "api.example.test", "")
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("unauthenticated %s /mcp = %d, want 401", method, rec.Code)
		}
		www := rec.Header().Get("WWW-Authenticate")
		if !strings.Contains(www, `resource_metadata="https://api.example.test/.well-known/oauth-protected-resource/mcp"`) {
			t.Fatalf("missing resource_metadata in WWW-Authenticate: %q", www)
		}
	}

	// Refresh token rejected as bearer token with invalid_token challenge
	recRT := callMCP(http.MethodPost, "/mcp", "", "api.example.test", refreshTok)
	if recRT.Code != http.StatusUnauthorized || !strings.Contains(recRT.Header().Get("WWW-Authenticate"), `error="invalid_token"`) {
		t.Fatalf("refresh token as bearer got %d (%q)", recRT.Code, recRT.Header().Get("WWW-Authenticate"))
	}

	// 5. Authenticated GET / DELETE return 405 + Allow: POST
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		rec := callMCP(method, "/mcp", "", "api.example.test", accessTok)
		if rec.Code != http.StatusMethodNotAllowed || rec.Header().Get("Allow") != http.MethodPost {
			t.Fatalf("authenticated %s /mcp = %d Allow=%q, want 405 Allow=POST", method, rec.Code, rec.Header().Get("Allow"))
		}
	}

	// 6. Valid POST normalizes Accept: application/json, binds TokenInfo + e.Auth, and updates last_used_at
	okRec := callMCP(http.MethodPost, "/mcp", "https://api.example.test", "api.example.test", accessTok)
	if okRec.Code != http.StatusOK || !strings.Contains(observedAccept, "application/json") || observedUserID != user.Id {
		t.Fatalf("valid POST /mcp failed: status=%d accept=%q user=%q", okRec.Code, observedAccept, observedUserID)
	}

	grants, _ := doJSONReq(t, mux, http.MethodGet, "/oauth/grants", pbTok, nil, http.StatusOK)
	gMap := grants["grants"].([]any)[0].(map[string]any)
	if gMap["last_used_at"] == "" || gMap["last_used_at"] == nil {
		t.Fatalf("expected last_used_at to be updated on grant: %v", gMap)
	}

	// 7. ExtraTokenVerifier fallback works
	extraRec := callMCP(http.MethodPost, "/mcp", "", "api.example.test", "legacy-extra-token")
	if extraRec.Code != http.StatusOK || !observedExtraToken {
		t.Fatalf("ExtraTokenVerifier failed: status=%d extra=%v", extraRec.Code, observedExtraToken)
	}

	// 8. WithRequiredScopes returns 403 + insufficient_scope
	insufRec := callMCP(http.MethodPost, "/mcp-admin", "", "api.example.test", accessTok)
	if insufRec.Code != http.StatusForbidden || !strings.Contains(insufRec.Header().Get("WWW-Authenticate"), `error="insufficient_scope"`) {
		t.Fatalf("missing scope expected 403 + insufficient_scope, got %d (%q)", insufRec.Code, insufRec.Header().Get("WWW-Authenticate"))
	}

	// 9. Per-grant rate limit returns 429
	rateApp, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer rateApp.Cleanup()
	rateSrv := oauth.NewServer(rateApp, oauth.Config{
		PublicURL: "http://127.0.0.1:8090",
		ExtraTokenVerifier: func(ctx context.Context, token string, req *http.Request) (*oauth.TokenInfo, error) {
			return &oauth.TokenInfo{UserID: "u1", TokenID: "g1", Expiration: time.Now().Add(time.Hour)}, nil
		},
	})
	if !rateSrv.IsLoopbackPublicURL() {
		t.Fatal("expected IsLoopbackPublicURL() to be true")
	}
	rlHandler := rateSrv.ProtectedMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}), oauth.WithRateLimit(2))
	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8090/mcp", nil)
		req.Header.Set("Authorization", "Bearer any")
		rec := httptest.NewRecorder()
		rlHandler.ServeHTTP(rec, req)
		if i < 2 && rec.Code != http.StatusOK {
			t.Fatalf("call %d = %d, want 200", i, rec.Code)
		}
		if i == 2 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("call 2 = %d, want 429", rec.Code)
		}
	}
}
