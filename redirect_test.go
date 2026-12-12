package pbauth_test

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/mockidp"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/auth"
	"github.com/pocketbase/pocketbase/tools/subscriptions"
)

func TestSameTabOAuthGoogleLoginAndConnect(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-same-1", mockidp.User{
		Subject: "sub-same-g1",
		Email:   "ada@gmail.com",
		Name:    "Ada Lovelace",
	})
	idp.Register("gh-same-1", mockidp.User{
		Subject:  "9001",
		Email:    "ada@github.example",
		Username: "ada",
	})

	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth:          pbauth.EmailAuthConfig{Enabled: true},
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
	})

	// 1. Start Google same-tab OAuth with login_hint and return_to.
	startReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2Fapp%3Ftab%3Dhome&login_hint=ada%40gmail.com", nil)
	startReq.Host = "app.example.test"
	startRec := httptest.NewRecorder()
	h.ServeHTTP(startRec, startReq)
	if startRec.Code != http.StatusFound {
		t.Fatalf("start status = %d, want 302; body=%s", startRec.Code, startRec.Body.String())
	}
	if cc := startRec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("missing Cache-Control: no-store on start: %q", cc)
	}
	loc, err := url.Parse(startRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("invalid redirect Location: %v", err)
	}
	q := loc.Query()
	state := q.Get("state")
	if !strings.HasPrefix(state, "pbauth_") {
		t.Fatalf("unexpected state: %q", state)
	}
	if q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
		t.Fatalf("missing PKCE S256 params: %v", q)
	}
	if q.Get("login_hint") != "ada@gmail.com" {
		t.Fatalf("expected login_hint, got %q", q.Get("login_hint"))
	}
	if !strings.HasSuffix(q.Get("redirect_uri"), "/api/oauth2-redirect") {
		t.Fatalf("unexpected redirect_uri: %q", q.Get("redirect_uri"))
	}

	stateCookie := findStateCookie(startRec)
	if stateCookie == nil || !stateCookie.HttpOnly || stateCookie.MaxAge < 600 || stateCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected state cookie: %+v", stateCookie)
	}

	// 2. Callback returns one-time ticket in URL fragment and clears state cookie.
	cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code=g-same-1&state="+url.QueryEscape(state), nil)
	cbReq.Host = "app.example.test"
	cbReq.AddCookie(stateCookie)
	cbRec := httptest.NewRecorder()
	h.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusSeeOther {
		t.Fatalf("callback status = %d, want 303; body=%s", cbRec.Code, cbRec.Body.String())
	}
	if cc := cbRec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("missing Cache-Control: no-store on callback: %q", cc)
	}
	cleared := false
	for _, c := range cbRec.Result().Cookies() {
		if c.Name == "__pbauth_oauth_state" && c.MaxAge < 0 {
			cleared = true
		}
	}
	if !cleared {
		t.Fatal("expected __pbauth_oauth_state cookie to be cleared")
	}

	cbLoc, err := url.Parse(cbRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse callback Location: %v", err)
	}
	if cbLoc.Path != "/app" || cbLoc.RawQuery != "tab=home" {
		t.Fatalf("unexpected callback redirect target: %s", cbLoc.String())
	}
	frag, _ := url.ParseQuery(cbLoc.Fragment)
	ticket := frag.Get("pbauth_ticket")
	if ticket == "" || frag.Get("pbauth_mode") != "login" || frag.Get("pbauth_provider") != "google" {
		t.Fatalf("unexpected callback fragment: %v", frag)
	}

	// 3. Exchange the ticket while a password session for another account is still present.
	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	emailOwner := core.NewRecord(users)
	emailOwner.SetEmail("password-account@example.com")
	emailOwner.SetVerified(true)
	emailOwner.SetPassword("password account fixture")
	if err := app.Save(emailOwner); err != nil {
		t.Fatal(err)
	}
	pwAuth, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]string{
		"identity": emailOwner.Email(),
		"password": "password account fixture",
	}, nil, http.StatusOK)
	exResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", "Bearer "+pwAuth["token"].(string),
		map[string]string{"ticket": ticket}, nil, http.StatusOK)
	token, _ := exResp["token"].(string)
	recObj, _ := exResp["record"].(map[string]any)
	userID, _ := recObj["id"].(string)
	if token == "" || userID == "" {
		t.Fatalf("expected token and user record on exchange, got %v", exResp)
	}
	if recObj["email"] != "ada@gmail.com" || userID == emailOwner.Id {
		t.Fatal("the login exchange must select the account from Google")
	}

	// Ticket cannot be replayed.
	doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", "", map[string]string{"ticket": ticket}, nil, http.StatusBadRequest)

	// 4. Same-tab connect mode links GitHub onto the same canonical user.
	cStartReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/github/start?mode=connect&return_to=%2Fsettings", nil)
	cStartReq.Host = "app.example.test"
	cStartRec := httptest.NewRecorder()
	h.ServeHTTP(cStartRec, cStartReq)
	cLoc, _ := url.Parse(cStartRec.Header().Get("Location"))
	cState := cLoc.Query().Get("state")
	cCookie := findStateCookie(cStartRec)

	cCbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code=gh-same-1&state="+url.QueryEscape(cState), nil)
	cCbReq.Host = "app.example.test"
	cCbReq.AddCookie(cCookie)
	cCbRec := httptest.NewRecorder()
	h.ServeHTTP(cCbRec, cCbReq)
	cCbLoc, _ := url.Parse(cCbRec.Header().Get("Location"))
	cFrag, _ := url.ParseQuery(cCbLoc.Fragment)
	if cFrag.Get("pbauth_mode") != "connect" || cFrag.Get("pbauth_provider") != "github" {
		t.Fatalf("unexpected connect fragment: %v", cFrag)
	}

	proofResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", token, map[string]string{"ticket": cFrag.Get("pbauth_ticket")}, nil, http.StatusOK)
	meta, _ := proofResp["meta"].(map[string]any)
	proof, _ := meta["proof"].(string)
	if proof == "" {
		t.Fatalf("expected proof in meta, got %v", proofResp)
	}

	connectResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", token, map[string]any{"proof": proof}, nil, http.StatusOK)
	if rec, _ := connectResp["record"].(map[string]any); rec["id"] != userID {
		t.Fatalf("user changed during connect: %v vs %v", rec["id"], userID)
	}
	accounts, _ := connectResp["accounts"].([]any)
	if len(accounts) != 2 {
		t.Fatalf("expected 2 connected accounts, got %d (%v)", len(accounts), accounts)
	}
}

func startAppleSameTab(t *testing.T, h http.Handler, returnTo string) (string, *http.Cookie) {
	t.Helper()
	startReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/apple/start?return_to="+url.QueryEscape(returnTo), nil)
	startReq.Host = "app.example.test"
	startRec := httptest.NewRecorder()
	h.ServeHTTP(startRec, startReq)
	loc, _ := url.Parse(startRec.Header().Get("Location"))
	if loc.Query().Get("response_mode") != "form_post" {
		t.Fatalf("expected response_mode=form_post on Apple auth URL, got %q", loc.Query().Get("response_mode"))
	}
	cookie := findStateCookie(startRec)
	if cookie == nil {
		t.Fatal("missing __pbauth_oauth_state cookie on Apple start")
	}
	return loc.Query().Get("state"), cookie
}

func findStateCookie(rec *httptest.ResponseRecorder) *http.Cookie {
	for _, c := range rec.Result().Cookies() {
		if c.Name == "__pbauth_oauth_state" {
			return c
		}
	}
	return nil
}

// postAppleCallback submits a cookieless form_post like a cross-site Apple callback, then follows the 303 GET with cookie.
func postAppleCallback(t *testing.T, h http.Handler, form url.Values, cookie *http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	postReq := httptest.NewRequest(http.MethodPost, "/api/oauth2-redirect", strings.NewReader(form.Encode()))
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	loc, _ := url.Parse(postRec.Header().Get("Location"))
	if postRec.Code != http.StatusSeeOther || loc.Path != "/api/oauth2-redirect" {
		t.Fatalf("form_post callback = %d %q, want 303 to GET /api/oauth2-redirect", postRec.Code, loc)
	}
	if len(postRec.Result().Cookies()) != 0 {
		t.Fatalf("form_post callback must not touch cookies, got %+v", postRec.Result().Cookies())
	}
	want := url.Values{"state": form["state"], "code": form["code"], "error": form["error"]}
	if got := loc.Query(); got.Encode() != want.Encode() {
		t.Fatalf("form_post redirect query = %v, want %v", got, want)
	}
	getReq := httptest.NewRequest(http.MethodGet, loc.String(), nil)
	if cookie != nil {
		getReq.AddCookie(cookie)
	}
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	return getRec
}

func TestSameTabOAuthAppleFormPostWithName(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("apple-same-1", mockidp.User{
		Subject:     "001122.apple-same",
		HideMyEmail: true,
	})

	_, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	state, cookie := startAppleSameTab(t, h, "/welcome")
	cbRec := postAppleCallback(t, h, url.Values{
		"state": {state},
		"code":  {"apple-same-1"},
		"user":  {`{"name":{"firstName":"Grace","lastName":"Hopper"}}`},
	}, cookie)
	if cbRec.Code != http.StatusSeeOther {
		t.Fatalf("Apple callback status = %d, want 303; body=%s", cbRec.Code, cbRec.Body.String())
	}

	cbLoc, _ := url.Parse(cbRec.Header().Get("Location"))
	frag, _ := url.ParseQuery(cbLoc.Fragment)
	exResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", "", map[string]string{"ticket": frag.Get("pbauth_ticket")}, nil, http.StatusOK)
	recObj, _ := exResp["record"].(map[string]any)
	if recObj["name"] != "Grace Hopper" {
		t.Fatalf("expected Apple redirect name Grace Hopper, got %v", recObj["name"])
	}
}

func TestSameTabOAuthAppleFormPostRequiresBindingCookie(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("apple-attacker", mockidp.User{Subject: "001122.attacker", HideMyEmail: true})

	_, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	// The attacker starts their own flow and forces the victim's browser to submit its state and code.
	_, victimCookie := startAppleSameTab(t, h, "/welcome")
	for name, cookie := range map[string]*http.Cookie{"no cookie": nil, "victim cookie": victimCookie} {
		state, _ := startAppleSameTab(t, h, "/welcome")
		cbRec := postAppleCallback(t, h, url.Values{"state": {state}, "code": {"apple-attacker"}}, cookie)
		loc, _ := url.Parse(cbRec.Header().Get("Location"))
		if strings.Contains(loc.Fragment, "pbauth_ticket") || loc.Query().Get("auth_error") != "expired" {
			t.Fatalf("%s: forged Apple form_post signed in, Location=%q", name, loc)
		}
	}
}

func TestSameTabOAuthSafetyAndNativePassthrough(t *testing.T) {
	idp := mockidp.New(t)
	app, h := setupTestServer(t, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
		MaxPerProvider:     map[string]int{"github": 0},
	})

	// 1. Open redirect targets sanitize to "/".
	for _, unsafe := range []string{
		"https://evil.example/phish",
		"//evil.example/phish",
		"/\\evil.example/phish",
		"/%2fevil.example",
		"/%5cevil.example",
		"javascript:alert(1)",
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to="+url.QueryEscape(unsafe), nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		loc, _ := url.Parse(rec.Header().Get("Location"))
		cookie := findStateCookie(rec)
		cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?error=access_denied&state="+url.QueryEscape(loc.Query().Get("state")), nil)
		cbReq.AddCookie(cookie)
		cbRec := httptest.NewRecorder()
		h.ServeHTTP(cbRec, cbReq)
		if got := cbRec.Header().Get("Location"); got != "/?auth_error=cancelled&auth_provider=google" {
			t.Fatalf("unsafe return_to %q produced %q", unsafe, got)
		}
	}

	// 2. Cookie mismatch returns 303 expired and clears cookie.
	req := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2Flogin", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	loc, _ := url.Parse(rec.Header().Get("Location"))
	cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code=abc&state="+url.QueryEscape(loc.Query().Get("state")), nil)
	cbReq.AddCookie(&http.Cookie{Name: "__pbauth_oauth_state", Value: "wrong"})
	cbRec := httptest.NewRecorder()
	h.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusSeeOther || cbRec.Header().Get("Location") != "/login?auth_error=expired&auth_provider=google" {
		t.Fatalf("cookie mismatch produced %d %q", cbRec.Code, cbRec.Header().Get("Location"))
	}

	// 3. Explicit MaxPerProvider=0 stays 0 in /methods and blocks linking.
	methodsResp, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	maxMap, _ := methodsResp["max_per_provider"].(map[string]any)
	if v, ok := maxMap["github"].(float64); !ok || v != 0 {
		t.Fatalf("expected max_per_provider.github=0, got %v", maxMap)
	}

	idp.Register("g-lim", mockidp.User{Subject: "sub-lim-g", Email: "lim@gmail.com"})
	idp.Register("gh-lim", mockidp.User{Subject: "sub-lim-gh", Email: "lim@github.com"})
	gAuth := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-lim", "", false, http.StatusOK)
	gToken, _ := gAuth["token"].(string)
	ghProof := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-lim", gToken, true, http.StatusOK)
	pToken, _ := ghProof["meta"].(map[string]any)["proof"].(string)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", gToken, map[string]any{"proof": pToken}, nil, http.StatusBadRequest)

	// 4. Non-pbauth_ state passes through to native PocketBase /api/oauth2-redirect handler (both GET & POST).
	client := subscriptions.NewDefaultClient()
	client.Subscribe("@oauth2")
	app.SubscriptionsBroker().Register(client)
	defer app.SubscriptionsBroker().Unregister(client.Id())

	msgCh := make(chan subscriptions.Message, 1)
	go func() {
		msgCh <- <-client.Channel()
	}()

	nativeForm := url.Values{
		"state": {client.Id()},
		"code":  {"native-code"},
		"user":  {`{"name":{"firstName":"Native","lastName":"Popup"}}`},
	}.Encode()
	nativeReq := httptest.NewRequest(http.MethodPost, "/api/oauth2-redirect", strings.NewReader(nativeForm))
	nativeReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	nativeRec := httptest.NewRecorder()
	h.ServeHTTP(nativeRec, nativeReq)
	msg := <-msgCh
	if !strings.Contains(string(msg.Data), "native-code") {
		t.Fatalf("expected native @oauth2 message with native-code, got %s", string(msg.Data))
	}
	if got, ok := app.Store().Get("@redirect_name_native-code").(string); !ok || got != "Native Popup" {
		t.Fatalf("native PocketBase POST /api/oauth2-redirect was intercepted: name=%q ok=%v status=%d", got, ok, nativeRec.Code)
	}
}

func TestSameTabCookiePathHeadersHintsAppleCancelAndRateLimits(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("gh-hint", mockidp.User{Subject: "7001", Email: "octo@example.com", Username: "octo"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
	})

	// 1. Native RateLimits rules include custom same-tab OAuth routes.
	rules := app.Settings().RateLimits.Rules
	for _, label := range []string{"GET /api/auth/oauth/", "POST /api/auth/oauth/exchange"} {
		if !slices.ContainsFunc(rules, func(r core.RateLimitRule) bool { return r.Label == label }) {
			t.Fatalf("expected RateLimit rule %q in %+v", label, rules)
		}
	}

	// 2. /api/auth/methods sets public short-lived SWR cache headers.
	_, mRec := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if cc := mRec.Header().Get("Cache-Control"); cc != "public, max-age=60, stale-while-revalidate=300" {
		t.Fatalf("unexpected methods Cache-Control: %q", cc)
	}

	// 3. GitHub start forwards ?login=<email> and scopes __pbauth_oauth_state cookie to /api/oauth2-redirect.
	ghStart := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/github/start?return_to=%2F&login_hint=octo%40example.com", nil)
	ghStartRec := httptest.NewRecorder()
	h.ServeHTTP(ghStartRec, ghStart)
	if ghStartRec.Code != http.StatusFound {
		t.Fatalf("github start status = %d", ghStartRec.Code)
	}
	ghLoc, _ := url.Parse(ghStartRec.Header().Get("Location"))
	if ghLoc.Query().Get("login") != "octo@example.com" {
		t.Fatalf("expected GitHub login param, got %v", ghLoc.Query())
	}
	startCookie := findStateCookie(ghStartRec)
	if startCookie == nil || startCookie.Path != "/api/oauth2-redirect" {
		t.Fatalf("expected __pbauth_oauth_state cookie Path=/api/oauth2-redirect, got %+v", startCookie)
	}

	// 4. Apple user_cancelled_authorize form_post maps to auth_error=cancelled and clears scoped cookie.
	apState, apCookie := startAppleSameTab(t, h, "/login")
	apCbRec := postAppleCallback(t, h, url.Values{
		"state": {apState},
		"error": {"user_cancelled_authorize"},
	}, apCookie)
	if got := apCbRec.Header().Get("Location"); got != "/login?auth_error=cancelled&auth_provider=apple" {
		t.Fatalf("Apple cancel redirect = %q, want /login?auth_error=cancelled&auth_provider=apple", got)
	}
	var clearCookie *http.Cookie
	for _, c := range apCbRec.Result().Cookies() {
		if c.Name == "__pbauth_oauth_state" && c.MaxAge < 0 {
			clearCookie = c
		}
	}
	if clearCookie == nil || clearCookie.Path != "/api/oauth2-redirect" {
		t.Fatalf("expected cleared cookie Path=/api/oauth2-redirect, got %+v", clearCookie)
	}

	// 5. Successful exchange emits Cache-Control: no-store, and /accounts emits private, no-store + Vary: Authorization.
	cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code=gh-hint&state="+url.QueryEscape(ghLoc.Query().Get("state")), nil)
	cbReq.AddCookie(startCookie)
	cbRec := httptest.NewRecorder()
	h.ServeHTTP(cbRec, cbReq)
	cbLoc, _ := url.Parse(cbRec.Header().Get("Location"))
	frag, _ := url.ParseQuery(cbLoc.Fragment)

	exResp, exRec := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", "", map[string]string{"ticket": frag.Get("pbauth_ticket")}, nil, http.StatusOK)
	if cc := exRec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("expected Cache-Control: no-store on exchange, got %q", cc)
	}
	token := exResp["token"].(string)
	_, accRec := doJSON(t, h, http.MethodGet, "/api/auth/accounts", token, nil, nil, http.StatusOK)
	if cc := accRec.Header().Get("Cache-Control"); cc != "private, no-store" {
		t.Fatalf("expected Cache-Control: private, no-store on /accounts, got %q", cc)
	}
	if vary := accRec.Header().Get("Vary"); !strings.Contains(vary, "Authorization") {
		t.Fatalf("expected Vary: Authorization on /accounts, got %q", vary)
	}
}

func TestResolveBaseURLTrustedProxyHeaders(t *testing.T) {
	idp := mockidp.New(t)
	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	startWithHeaders := func(fwdHost, fwdProto string) (string, *http.Cookie) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2F", nil)
		req.Host = "app.example.test"
		if fwdHost != "" {
			req.Header.Set("X-Forwarded-Host", fwdHost)
		}
		if fwdProto != "" {
			req.Header.Set("X-Forwarded-Proto", fwdProto)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusFound {
			t.Fatalf("start status = %d, want 302; body=%s", rec.Code, rec.Body.String())
		}
		loc, err := url.Parse(rec.Header().Get("Location"))
		if err != nil {
			t.Fatalf("parse Location: %v", err)
		}
		return loc.Query().Get("redirect_uri"), findStateCookie(rec)
	}

	// 1. When TrustedProxy.Headers is empty, forwarded headers must be ignored.
	settings := app.Settings()
	settings.TrustedProxy.Headers = nil
	if err := app.Save(settings); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	redir, cookie := startWithHeaders("spoofed.example, other.example", "https, http")
	if redir != "http://app.example.test/api/oauth2-redirect" {
		t.Fatalf("untrusted proxy redirect_uri = %q, want http://app.example.test/api/oauth2-redirect", redir)
	}
	if cookie == nil || cookie.Secure {
		t.Fatalf("untrusted proxy expected Secure=false cookie, got %+v", cookie)
	}

	// 2. When TrustedProxy.Headers is configured, X-Forwarded-Host and X-Forwarded-Proto are honored.
	settings.TrustedProxy.Headers = []string{"X-Forwarded-For"}
	if err := app.Save(settings); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	redir, cookie = startWithHeaders("proxy.example.com, internal.hop", "https, http")
	if redir != "https://proxy.example.com/api/oauth2-redirect" {
		t.Fatalf("trusted proxy redirect_uri = %q, want https://proxy.example.com/api/oauth2-redirect", redir)
	}
	if cookie == nil || !cookie.Secure {
		t.Fatalf("trusted proxy expected Secure=true cookie, got %+v", cookie)
	}

	// 3. PUBLIC_URL takes precedence over forwarded headers regardless of TrustedProxy settings.
	t.Setenv("PUBLIC_URL", "https://pinned.example")
	redir, cookie = startWithHeaders("spoofed.example", "http")
	if redir != "https://pinned.example/api/oauth2-redirect" {
		t.Fatalf("PUBLIC_URL redirect_uri = %q, want https://pinned.example/api/oauth2-redirect", redir)
	}
	if cookie == nil || !cookie.Secure {
		t.Fatalf("PUBLIC_URL expected Secure=true cookie, got %+v", cookie)
	}
}

func TestCustomProviderScopesPreserved(t *testing.T) {
	idp := mockidp.New(t)
	_, hDefault := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	// Stock provider scopes resolve to pbauth's defaults (openid email profile).
	defReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2F", nil)
	defRec := httptest.NewRecorder()
	hDefault.ServeHTTP(defRec, defReq)
	defLoc, _ := url.Parse(defRec.Header().Get("Location"))
	defScopes := strings.Fields(defLoc.Query().Get("scope"))
	if !slices.Equal(defScopes, []string{"openid", "email", "profile"}) {
		t.Fatalf("default google scopes = %v, want [openid email profile]", defScopes)
	}

	// Custom scopes set on auth.Providers[...] must be preserved without injecting profile.
	origFactory := auth.Providers[pbauth.ProviderGoogle]
	t.Cleanup(func() { auth.Providers[pbauth.ProviderGoogle] = origFactory })
	customScopes := []string{"openid", "email", "https://www.googleapis.com/auth/drive.readonly"}
	auth.Providers[pbauth.ProviderGoogle] = func() auth.Provider {
		p := origFactory()
		p.SetScopes(customScopes)
		return p
	}

	_, hCustom := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})
	custReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2F", nil)
	custRec := httptest.NewRecorder()
	hCustom.ServeHTTP(custRec, custReq)
	custLoc, _ := url.Parse(custRec.Header().Get("Location"))
	gotScopes := strings.Fields(custLoc.Query().Get("scope"))
	if !slices.Equal(gotScopes, customScopes) {
		t.Fatalf("custom google scopes = %v, want %v", gotScopes, customScopes)
	}
}

func TestSameTabOAuthStaysOutOfActivityLogAndCapsReturnTo(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-log-1", mockidp.User{Subject: "sub-log-g1", Email: "lin@gmail.com"})
	app, h := setupTestServer(t, pbauth.Config{Providers: idp.Providers()})
	app.Settings().Logs.MaxDays = 1
	serve := func(target string, cookie *http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Host = "app.example.test"
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// A long authorize URL stays whole, over the cap only the path stays, a path over it becomes "/", fragments keep escapes.
	// 512 bytes of the 4 KB proxy buffer stay free for the status line, Date and the app's own headers.
	authorize := "/oauth/authorize?state=" + strings.Repeat("a", 3072-len("/oauth/authorize?state="))
	for returnTo, want := range map[string]string{authorize: authorize + "#", "/signin?next=" + strings.Repeat("a", 3072): "/signin#", "/" + strings.Repeat("a", 3072): "/#", "/p#x%25y": "/p#x%25y&"} {
		start := serve("/api/auth/oauth/google/start?login_hint=lin%40gmail.com&return_to="+url.QueryEscape(returnTo), nil)
		loc, _ := url.Parse(start.Header().Get("Location"))
		callback := serve("/api/oauth2-redirect?code=g-log-1&state="+url.QueryEscape(loc.Query().Get("state")), findStateCookie(start))
		var head strings.Builder
		callback.Header().Write(&head)
		if back := callback.Header().Get("Location"); callback.Code != http.StatusSeeOther || !strings.HasPrefix(back, want+"pbauth_mode=") || head.Len() > 4096-512 {
			t.Errorf("return_to %.20s: %d %.40s, %d header bytes", returnTo, callback.Code, back, head.Len())
		}
	}
	serve("/api/collections/users/auth-methods", nil)

	// PocketBase queues each request log from a goroutine, so flush until the last request arrives.
	var urls []string
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		if err := app.OnBootstrapClear().Trigger(&core.BootstrapEvent{App: app}); err != nil {
			t.Fatal(err)
		}
		var logs []core.Log
		if err := app.LogQuery().All(&logs); err != nil {
			t.Fatal(err)
		}
		urls = urls[:0]
		for _, l := range logs {
			u, _ := l.Data["url"].(string)
			urls = append(urls, u)
		}
		if slices.Contains(urls, "/api/collections/users/auth-methods") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the control request is missing from the activity log: %q", urls)
		}
	}
	for _, u := range urls {
		if strings.Contains(u, "login_hint") || strings.Contains(u, "code=") {
			t.Fatalf("the activity log holds a sign-in URL: %q", u)
		}
	}
}

func runSameTabOAuthExchange(t *testing.T, h http.Handler, provider, code, mode, bearer string) map[string]any {
	t.Helper()
	startPath := "/api/auth/oauth/" + provider + "/start?return_to=%2Fapp"
	if mode != "" {
		startPath += "&mode=" + url.QueryEscape(mode)
	}
	startReq := httptest.NewRequest(http.MethodGet, startPath, nil)
	startReq.Host = "app.example.test"
	startRec := httptest.NewRecorder()
	h.ServeHTTP(startRec, startReq)
	if startRec.Code != http.StatusFound {
		t.Fatalf("start status = %d, want 302; body=%s", startRec.Code, startRec.Body.String())
	}
	loc, err := url.Parse(startRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse start Location: %v", err)
	}
	stateCookie := findStateCookie(startRec)
	if stateCookie == nil {
		t.Fatal("missing __pbauth_oauth_state cookie")
	}

	cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(loc.Query().Get("state")), nil)
	cbReq.Host = "app.example.test"
	cbReq.AddCookie(stateCookie)
	cbRec := httptest.NewRecorder()
	h.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusSeeOther {
		t.Fatalf("callback status = %d, want 303; body=%s", cbRec.Code, cbRec.Body.String())
	}
	cbLoc, err := url.Parse(cbRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse callback Location: %v", err)
	}
	frag, _ := url.ParseQuery(cbLoc.Fragment)
	ticket := frag.Get("pbauth_ticket")
	if ticket == "" {
		t.Fatalf("missing pbauth_ticket in callback fragment: %q", cbLoc.Fragment)
	}

	exResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", bearer, map[string]string{"ticket": ticket}, nil, http.StatusOK)
	return exResp
}

func TestSameTabOAuthExchangeReturnsIdentityEmailInMeta(t *testing.T) {
	idp := mockidp.New(t)
	unverified := false
	idp.Register("gh-primary", mockidp.User{
		Subject:  "7101",
		Email:    "primary@github.example",
		Username: "primarygh",
		Name:     "Primary User",
	})
	idp.Register("g-secondary", mockidp.User{
		Subject: "sub-sec-g",
		Email:   "secondary@gmail.com",
		Name:    "Secondary Google",
	})
	idp.Register("g-sec-empty", mockidp.User{
		Subject:       "sub-sec-g",
		Email:         "ignored@gmail.com",
		EmailVerified: &unverified,
		Name:          "Secondary Google",
	})

	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	// 1. Create primary user via GitHub.
	ghAuth := runSameTabOAuthExchange(t, h, "github", "gh-primary", "login", "")
	token, _ := ghAuth["token"].(string)
	ghRecord, _ := ghAuth["record"].(map[string]any)
	userID, _ := ghRecord["id"].(string)
	if ghRecord["email"] != "primary@github.example" || userID == "" {
		t.Fatalf("unexpected GitHub auth record: %v", ghRecord)
	}

	// 2. Link secondary Google account via connect flow.
	proofResp := runSameTabOAuthExchange(t, h, "google", "g-secondary", "connect", token)
	proof, _ := proofResp["meta"].(map[string]any)["proof"].(string)
	if proof == "" {
		t.Fatalf("expected proof in connect exchange meta: %v", proofResp)
	}
	connResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", token, map[string]any{"proof": proof}, nil, http.StatusOK)
	if len(connResp["accounts"].([]any)) != 2 {
		t.Fatalf("expected 2 linked accounts after connect, got %v", connResp["accounts"])
	}

	// 3. Sign in via same-tab OAuth using the secondary Google account.
	secResp := runSameTabOAuthExchange(t, h, "google", "g-secondary", "login", "")
	secRecord, _ := secResp["record"].(map[string]any)
	secMeta, _ := secResp["meta"].(map[string]any)
	if secRecord["id"] != userID || secRecord["email"] != "primary@github.example" {
		t.Fatalf("unexpected record on secondary Google login: %v", secRecord)
	}
	if secMeta["email"] != "secondary@gmail.com" {
		t.Fatalf("meta.email = %v, want secondary@gmail.com", secMeta["email"])
	}

	// 4. Repeat login with empty OAuth2User.Email keeps _externalAuths.email and backfills meta.email.
	repeatResp := runSameTabOAuthExchange(t, h, "google", "g-sec-empty", "login", "")
	repeatRecord, _ := repeatResp["record"].(map[string]any)
	repeatMeta, _ := repeatResp["meta"].(map[string]any)
	if repeatRecord["id"] != userID || repeatRecord["email"] != "primary@github.example" {
		t.Fatalf("unexpected record on repeat empty-email login: %v", repeatRecord)
	}
	if repeatMeta["email"] != "secondary@gmail.com" {
		t.Fatalf("repeat login meta.email = %v, want secondary@gmail.com", repeatMeta["email"])
	}

	link, err := app.FindFirstExternalAuthByExpr(dbx.HashExp{
		"provider":   pbauth.ProviderGoogle,
		"providerId": "sub-sec-g",
	})
	if err != nil {
		t.Fatalf("find linked Google identity: %v", err)
	}
	if got := link.GetString("email"); got != "secondary@gmail.com" {
		t.Fatalf("_externalAuths.email = %q, want secondary@gmail.com", got)
	}
}

func TestSameTabOAuthExchangeStripsAcceptEncodingUnderGzip(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-gzip", mockidp.User{
		Subject: "sub-gzip-1",
		Email:   "gzip@gmail.com",
		Name:    "Gzip User",
	})

	app := newClonedTestApp(t)
	cfg := pbauth.Config{
		Providers: idp.Providers(),
	}
	pbauth.Register(app, cfg)
	if err := pbauth.ApplySettings(app, cfg); err != nil {
		t.Fatalf("apply settings: %v", err)
	}
	app.Settings().RateLimits.Enabled = false

	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("new router: %v", err)
	}
	router.Bind(apis.Gzip())
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatalf("trigger OnServe: %v", err)
	}
	h, err := router.BuildMux()
	if err != nil {
		t.Fatalf("build mux: %v", err)
	}

	startReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/google/start?return_to=%2Fapp", nil)
	startReq.Host = "app.example.test"
	startRec := httptest.NewRecorder()
	h.ServeHTTP(startRec, startReq)
	if startRec.Code != http.StatusFound {
		t.Fatalf("start status = %d, want 302", startRec.Code)
	}
	loc, err := url.Parse(startRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse start location: %v", err)
	}
	stateCookie := findStateCookie(startRec)
	if stateCookie == nil {
		t.Fatal("missing oauth state cookie")
	}

	cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code=g-gzip&state="+url.QueryEscape(loc.Query().Get("state")), nil)
	cbReq.Host = "app.example.test"
	cbReq.AddCookie(stateCookie)
	cbRec := httptest.NewRecorder()
	h.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusSeeOther {
		t.Fatalf("callback status = %d, want 303", cbRec.Code)
	}
	cbLoc, err := url.Parse(cbRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse callback location: %v", err)
	}
	frag, _ := url.ParseQuery(cbLoc.Fragment)
	ticket := frag.Get("pbauth_ticket")

	body, err := json.Marshal(map[string]string{"ticket": ticket})
	if err != nil {
		t.Fatal(err)
	}
	exReq := httptest.NewRequest(http.MethodPost, "/api/auth/oauth/exchange", bytes.NewReader(body))
	exReq.Header.Set("Content-Type", "application/json")
	exReq.Header.Set("Accept-Encoding", "gzip")
	exRec := httptest.NewRecorder()
	h.ServeHTTP(exRec, exReq)
	if exRec.Code != http.StatusOK {
		t.Fatalf("exchange status = %d, want 200; body=%s", exRec.Code, exRec.Body.String())
	}
	if ce := exRec.Header().Get("Content-Encoding"); ce != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", ce)
	}

	gr, err := gzip.NewReader(bytes.NewReader(exRec.Body.Bytes()))
	if err != nil {
		t.Fatalf("gzip.NewReader failed: %v", err)
	}
	raw, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("read gzip body failed: %v", err)
	}
	if err := gr.Close(); err != nil {
		t.Fatalf("close gzip reader failed: %v", err)
	}

	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("single-gzip decoded body is not valid JSON: %v; raw=%q", err, string(raw))
	}
	recObj, _ := out["record"].(map[string]any)
	metaObj, _ := out["meta"].(map[string]any)
	if tok, _ := out["token"].(string); tok == "" || recObj["email"] != "gzip@gmail.com" || metaObj["email"] != "gzip@gmail.com" {
		t.Fatalf("unexpected decoded gzip payload: %v", out)
	}
}
