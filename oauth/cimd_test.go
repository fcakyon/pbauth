package oauth_test

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

func TestIsCIMDClientIDAndSSRFBlockedIPs(t *testing.T) {
	validIDs := []struct {
		id           string
		allowLoop    bool
		expectValid  bool
	}{
		{"https://claude.ai/oauth/mcp-oauth-client-metadata", false, true},
		{"https://example.com/a/b.json", false, true},
		{"https://example.com/", false, false},
		{"https://example.com", false, false},
		{"http://example.com/client.json", false, false},
		{"http://localhost:8080/client.json", false, false},
		{"http://localhost:8080/client.json", true, true},
		{"http://127.0.0.1:8080/client.json", true, true},
		{"http://[::1]:8080/client.json", true, true},
		{"https://user:pass@example.com/client.json", false, false},
		{"https://example.com/client.json?foo=bar", false, false},
		{"https://example.com/client.json#frag", false, false},
		{"https://example.com/a/../client.json", false, false},
		{"https://example.com/a/%2e%2e/client.json", false, false},
		{"https://example.com/./client.json", false, false},
		{"https://example.com/%2e/client.json", false, false},
		{"https://example.com/" + strings.Repeat("a", 500), false, false},
	}
	for _, tc := range validIDs {
		got := oauth.IsCIMDClientID(tc.id, tc.allowLoop)
		if got != tc.expectValid {
			t.Errorf("IsCIMDClientID(%q, %v) = %v, want %v", tc.id, tc.allowLoop, got, tc.expectValid)
		}
	}

	blockedIPs := []string{
		"127.0.0.1",
		"::1",
		"10.0.0.1",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"fe80::1",
		"224.0.0.1",
		"ff02::1",
		"0.0.0.0",
		"0.1.2.3",
		"::",
		"100.64.0.1",
		"100.127.255.254",
		"198.18.0.1",
		"198.19.255.254",
		"240.0.0.1",
		"255.255.255.255",
		"64:ff9b::1.2.3.4",
		"64:ff9b:1::1",
		"::ffff:127.0.0.1",
		"::ffff:10.0.0.1",
		"::ffff:100.64.0.1",
		"::ffff:169.254.169.254",
		"::ffff:0.1.2.3",
	}
	for _, raw := range blockedIPs {
		ip := net.ParseIP(raw)
		if ip == nil {
			t.Fatalf("failed to parse IP %q", raw)
		}
		if !oauth.IsBlockedSSRFIP(ip) {
			t.Errorf("IsBlockedSSRFIP(%q) = false, want true", raw)
		}
	}
	if !oauth.IsBlockedSSRFIP(nil) {
		t.Error("IsBlockedSSRFIP(nil) = false, want true")
	}

	allowedIPs := []string{
		"93.184.216.34",
		"8.8.8.8",
		"2606:2800:220:1:248:1893:25c8:1946",
	}
	for _, raw := range allowedIPs {
		ip := net.ParseIP(raw)
		if oauth.IsBlockedSSRFIP(ip) {
			t.Errorf("IsBlockedSSRFIP(%q) = true, want false", raw)
		}
	}
}

func TestLoopbackRedirectMatchingRFC8252(t *testing.T) {
	registered := []string{
		"https://claude.ai/api/mcp/auth_callback",
		"http://localhost:3000/callback",
		"http://127.0.0.1:8788/callback",
		"http://[::1]:9000/callback",
		"http://localhost/exact-query?mode=cli",
	}
	cases := []struct {
		req  string
		want bool
	}{
		{"https://claude.ai/api/mcp/auth_callback", true},
		{"https://claude.ai:8443/api/mcp/auth_callback", false},
		{"https://claude.ai/api/mcp/other", false},
		{"http://localhost:49152/callback", true},
		{"http://localhost/callback", true},
		{"http://127.0.0.1:51111/callback", true},
		{"http://[::1]:42222/callback", true},
		{"http://[::1]/callback", true},
		{"http://127.0.0.1:9000/callback", true},
		{"http://localhost:49152/other", false},
		{"http://localhost:49152/exact-query?mode=cli", true},
		{"http://localhost:49152/exact-query?mode=other", false},
		{"http://localhost:99999/callback", false},
		{"http://localhost/callback#frag", false},
		{"http://user@localhost/callback", false},
	}
	for _, tc := range cases {
		if got := oauth.MatchesRegisteredRedirectURI(registered, tc.req); got != tc.want {
			t.Errorf("MatchesRegisteredRedirectURI(%q) = %v, want %v", tc.req, got, tc.want)
		}
	}
}

func TestCIMDLiveFetchPrecedenceSecurityAndFallback(t *testing.T) {
	var hits atomic.Int32
	var mode atomic.Value
	mode.Store("ok")

	var clientURL string
	cimdSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch mode.Load().(string) {
		case "redirect":
			http.Redirect(w, r, "https://other.example/client.json", http.StatusFound)
		case "oversized":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(strings.Repeat("a", oauth.MaxCIMDBytes+10)))
		case "mismatch":
			_, _ = w.Write([]byte(`{"client_id":"https://other.example/id.json","redirect_uris":["https://app.example/cb"]}`))
		case "symmetric":
			_, _ = w.Write([]byte(`{"client_id":"` + clientURL + `","token_endpoint_auth_method":"client_secret_post","redirect_uris":["https://app.example/cb"]}`))
		case "503", "403", "429":
			status, _ := strconv.Atoi(mode.Load().(string))
			w.WriteHeader(status)
		default:
			_, _ = w.Write([]byte(`{
				"client_id":"` + clientURL + `",
				"client_name":"Live Overridden Name",
				"redirect_uris":["https://claude.ai/api/mcp/auth_callback","http://[::1]/callback"],
				"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"]
			}`))
		}
	}))
	defer cimdSrv.Close()
	clientURL = cimdSrv.URL + "/oauth/client.json"

	// Transport permitting loopback TLS cert for local httptest server.
	testHTTP := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
	}

	app := newClonedOAuthTestApp(t)

	predefined := map[string]oauth.ClientMetadata{
		clientURL: {
			ClientID:     clientURL,
			ClientName:   "Offline Fallback Name",
			RedirectURIs: []string{"https://fallback.example/cb"},
		},
	}

	srv := oauth.NewServer(app, oauth.Config{
		PublicURL:             "https://api.example.test",
		AllowLoopbackCIMDHTTP: true,
		CIMDHTTPClient:        testHTTP,
		PredefinedClients:     predefined,
	})
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.Mount(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatal(err)
	}
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}

	challenge := pkceChallenge("verifier-for-cimd-test-with-enough-length-over-43-chars")
	callReq := func(cid, redir string) (int, map[string]any) {
		req := httptest.NewRequest(http.MethodGet, "/oauth/request?client_id="+urlEscape(cid)+"&redirect_uri="+urlEscape(redir)+"&code_challenge="+challenge+"&code_challenge_method=S256", nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec.Code, decodeJSONMap(t, rec.Body.Bytes())
	}

	// 1. Live CIMD wins over PredefinedClients (never shadowed!).
	code, body := callReq(clientURL, "http://[::1]:55123/callback")
	if code != http.StatusOK {
		t.Fatalf("live CIMD request status = %d; body=%v", code, body)
	}
	if body["client_name"] != "Live Overridden Name" {
		t.Fatalf("client_name = %v, want Live Overridden Name (PredefinedClients shadowed live CIMD!)", body["client_name"])
	}
	// Second request hits DB cache without dialing remote server again.
	code, _ = callReq(clientURL, "https://claude.ai/api/mcp/auth_callback")
	if code != http.StatusOK || hits.Load() != 1 {
		t.Fatalf("expected cached CIMD hit count 1, got %d (status=%d)", hits.Load(), code)
	}

	clearClientCache := func() {
		_, err := app.DB().Delete(oauth.DefaultClientsCollection, nil).Execute()
		if err != nil {
			t.Fatal(err)
		}
	}

	// 2. Redirect, oversized body, client_id mismatch, and symmetric auth methods are rejected (never fall back!).
	for _, m := range []string{"redirect", "oversized", "mismatch", "symmetric"} {
		clearClientCache()
		mode.Store(m)
		c, _ := callReq(clientURL, "https://fallback.example/cb")
		if c != http.StatusBadRequest {
			t.Fatalf("CIMD mode %q status = %d, want 400 (must not fall back to predefined)", m, c)
		}
	}

	// 3. 5xx, bot challenges and rate limits fall back cleanly to PredefinedClients.
	for _, m := range []string{"503", "403", "429"} {
		clearClientCache()
		mode.Store(m)
		code, body = callReq(clientURL, "https://fallback.example/cb")
		if code != http.StatusOK || body["client_name"] != "Offline Fallback Name" {
			t.Fatalf("expected offline PredefinedClients fallback on %s, got %d %v", m, code, body)
		}
	}

	// 4. SSRF-blocked server without AllowLoopbackCIMDHTTP rejects loopback literal IP and never falls back.
	ssrfApp := newClonedOAuthTestApp(t)
	ssrfSrv := oauth.NewServer(ssrfApp, oauth.Config{
		PublicURL:         "https://api.example.test",
		PredefinedClients: predefined,
	})
	ssrfRouter, _ := apis.NewRouter(ssrfApp)
	if err := ssrfSrv.Mount(&core.ServeEvent{App: ssrfApp, Router: ssrfRouter}); err != nil {
		t.Fatal(err)
	}
	ssrfMux, _ := ssrfRouter.BuildMux()
	req := httptest.NewRequest(http.MethodGet, "/oauth/request?client_id="+urlEscape(clientURL)+"&redirect_uri="+urlEscape("https://fallback.example/cb")+"&code_challenge="+challenge+"&code_challenge_method=S256", nil)
	rec := httptest.NewRecorder()
	ssrfMux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("SSRF blocked status = %d, want 400", rec.Code)
	}
	if desc := decodeJSONMap(t, rec.Body.Bytes())["error_description"].(string); strings.Contains(desc, "127.0.0.1") || strings.Contains(desc, "SSRF") {
		t.Fatalf("error_description leaks the fetch failure: %q", desc)
	}

	// Verify SSRF client itself blocks dialing 127.0.0.1 when allowLoopback=false.
	safeClient := oauth.NewSSRFSafeHTTPClient(false)
	_, err = safeClient.Get(clientURL)
	if !errors.Is(err, oauth.ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked from SSRF-safe client, got %v", err)
	}
	_ = context.Background()
}
