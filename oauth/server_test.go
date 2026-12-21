package oauth_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
	"github.com/pocketbase/pocketbase/tools/types"
)

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func urlEscape(v string) string {
	return url.QueryEscape(v)
}

func decodeJSONMap(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("decode JSON %q: %v", string(raw), err)
	}
	return out
}

func setupOAuthTestApp(t *testing.T, cfg oauth.Config) (*tests.TestApp, *oauth.Server, http.Handler) {
	t.Helper()
	app := newClonedOAuthTestApp(t)

	srv := oauth.NewServer(app, cfg)
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("new router: %v", err)
	}
	if err := srv.Mount(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatalf("mount oauth: %v", err)
	}
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatalf("build mux: %v", err)
	}
	return app, srv, mux
}

func createVerifiedUser(t *testing.T, app core.App, email string, verified bool) (*core.Record, string) {
	t.Helper()
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	rec := core.NewRecord(col)
	rec.SetEmail(email)
	rec.SetPassword("supersecret123")
	rec.SetVerified(verified)
	if err := app.Save(rec); err != nil {
		t.Fatal(err)
	}
	tok, err := rec.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}
	return rec, tok
}

func doForm(t *testing.T, h http.Handler, path string, form url.Values, headers map[string]string, wantStatus int) (map[string]any, *httptest.ResponseRecorder) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != wantStatus {
		t.Fatalf("POST %s status = %d, want %d; body=%s", path, rec.Code, wantStatus, rec.Body.String())
	}
	return decodeJSONMap(t, rec.Body.Bytes()), rec
}

func doJSONReq(t *testing.T, h http.Handler, method, path, bearer string, body any, wantStatus int) (map[string]any, *httptest.ResponseRecorder) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != wantStatus {
		t.Fatalf("%s %s status = %d, want %d; body=%s", method, path, rec.Code, wantStatus, rec.Body.String())
	}
	if rec.Body.Len() == 0 {
		return map[string]any{}, rec
	}
	return decodeJSONMap(t, rec.Body.Bytes()), rec
}

func TestDiscoveryMetadataServerCardAndNilAPIRules(t *testing.T) {
	dcrOff := false
	app, _, h := setupOAuthTestApp(t, oauth.Config{
		PublicURL:       "https://app.example.test",
		ResourcePath:    "/mcp",
		ResourceAliases: []string{"/v1/mcp"},
		ResourceName:    "Acme MCP",
		EnableDCR:       &dcrOff,
		Scopes: []oauth.Scope{
			{Name: "notes:read", Title: "Read notes", Default: true},
			{Name: "notes:write", Title: "Write notes", Default: false},
		},
		ServerCard: &oauth.ServerCard{
			Name:        "com.example/acme",
			Title:       "Acme Workspace",
			Description: "Remote MCP for Acme",
			Version:     "1.2.3",
		},
	})

	// 1. PRM variants + CORS + OPTIONS preflight
	for _, path := range []string{
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/",
		"/.well-known/oauth-protected-resource/mcp",
		"/.well-known/oauth-protected-resource/v1/mcp",
	} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d", path, rec.Code)
		}
		if rec.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("GET %s missing CORS header", path)
		}
		doc := decodeJSONMap(t, rec.Body.Bytes())
		wantRes := "https://app.example.test/mcp"
		if strings.HasSuffix(path, "/v1/mcp") {
			wantRes = "https://app.example.test/v1/mcp"
		}
		if doc["resource"] != wantRes {
			t.Fatalf("GET %s resource = %v, want %s", path, doc["resource"], wantRes)
		}

		optReq := httptest.NewRequest(http.MethodOptions, path, nil)
		optRec := httptest.NewRecorder()
		h.ServeHTTP(optRec, optReq)
		if optRec.Code != http.StatusNoContent {
			t.Fatalf("OPTIONS %s status = %d", path, optRec.Code)
		}
	}

	// 2. ASM and OIDC discovery are identical and omit registration_endpoint when DCR is disabled
	asmDoc, _ := doJSONReq(t, h, http.MethodGet, "/.well-known/oauth-authorization-server", "", nil, http.StatusOK)
	oidcDoc, _ := doJSONReq(t, h, http.MethodGet, "/.well-known/openid-configuration", "", nil, http.StatusOK)
	if !reflect.DeepEqual(asmDoc, oidcDoc) {
		t.Fatalf("ASM and OIDC discovery differ:\nASM=%v\nOIDC=%v", asmDoc, oidcDoc)
	}
	if _, hasReg := asmDoc["registration_endpoint"]; hasReg {
		t.Fatalf("expected registration_endpoint omitted when EnableDCR=false")
	}
	if asmDoc["authorization_response_iss_parameter_supported"] != true || asmDoc["client_id_metadata_document_supported"] != true {
		t.Fatalf("missing required metadata flags: %v", asmDoc)
	}

	// DCR route is not mounted when EnableDCR=false
	dcrReq := httptest.NewRequest(http.MethodPost, "/oauth/register", strings.NewReader(`{"redirect_uris":["https://app.example/cb"]}`))
	dcrRec := httptest.NewRecorder()
	h.ServeHTTP(dcrRec, dcrReq)
	if dcrRec.Code == http.StatusCreated {
		t.Fatalf("expected DCR to be disabled when EnableDCR=false")
	}

	// 3. SEP-2127 server-card and ai-catalog
	cardDoc, _ := doJSONReq(t, h, http.MethodGet, "/mcp/server-card", "", nil, http.StatusOK)
	if cardDoc["name"] != "com.example/acme" || cardDoc["$schema"] != oauth.ServerCardSchemaURL {
		t.Fatalf("unexpected server card: %v", cardDoc)
	}
	catDoc, _ := doJSONReq(t, h, http.MethodGet, "/.well-known/ai-catalog.json", "", nil, http.StatusOK)
	entries, _ := catDoc["entries"].([]any)
	if len(entries) != 1 || entries[0].(map[string]any)["type"] != "application/mcp-server-card+json" {
		t.Fatalf("unexpected ai-catalog: %v", catDoc)
	}

	// 4. All OAuth collections enforce nil API rules (not accessible via /api/collections/*)
	_, userTok := createVerifiedUser(t, app, "ada@example.com", true)
	for _, colName := range []string{
		oauth.DefaultClientsCollection,
		oauth.DefaultCodesCollection,
		oauth.DefaultTokensCollection,
		oauth.DefaultJTIsCollection,
	} {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil {
			t.Fatalf("missing collection %s: %v", colName, err)
		}
		if col.ListRule != nil || col.ViewRule != nil || col.CreateRule != nil || col.UpdateRule != nil || col.DeleteRule != nil {
			t.Fatalf("collection %s must have nil API rules", colName)
		}
		req := httptest.NewRequest(http.MethodGet, "/api/collections/"+colName+"/records", nil)
		req.Header.Set("Authorization", "Bearer "+userTok)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusOK {
			t.Fatalf("user token could list protected collection %s", colName)
		}
	}
}

func TestDCRRequestConsentCodeExchangeSmartScopesAndRevocation(t *testing.T) {
	disabled := false
	app, _, h := setupOAuthTestApp(t, oauth.Config{
		PublicURL: "https://api.example.test",
		Auth: pbauth.Config{
			AllowEmail: func(email string) bool {
				return email != "blocked@example.com"
			},
			IsAuthorizedUser: func(record *core.Record) bool {
				return !disabled
			},
		},
		Scopes: []oauth.Scope{
			{Name: "notes:read", Title: "Read notes", Description: "Read all notes", Default: true},
			{Name: "notes:ask", Title: "Ask notes", Description: "Ask questions", Default: true},
			{Name: "profile:read", Title: "Read profile", Description: "View profile", Default: false},
			{Name: "admin:write", Title: "Admin", Description: "Modify workspace", Default: false},
		},
	})

	// 1. DCR validation & registration
	tooMany := make([]string, 6)
	for i := range tooMany {
		tooMany[i] = "https://client.example/cb"
	}
	doJSONReq(t, h, http.MethodPost, "/oauth/register", "", map[string]any{
		"client_name":   "Too Many",
		"redirect_uris": tooMany,
	}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPost, "/oauth/register", "", map[string]any{
		"client_name":   "Too Long URI",
		"redirect_uris": []string{"https://client.example/" + strings.Repeat("x", 200)},
	}, http.StatusBadRequest)

	dcrResp, _ := doJSONReq(t, h, http.MethodPost, "/oauth/register", "", map[string]any{
		"client_name":                "My CLI Tool",
		"redirect_uris":              []string{"http://[::1]:4567/callback", "https://cli.example/cb"},
		"token_endpoint_auth_method": "client_secret_basic",
	}, http.StatusCreated)
	clientID := dcrResp["client_id"].(string)
	// A requested client_secret_basic is replaced with a public PKCE registration and no secret.
	if _, hasSecret := dcrResp["client_secret"]; dcrResp["client_name"] != "My CLI Tool" || clientID == "" || hasSecret || dcrResp["token_endpoint_auth_method"] != "none" {
		t.Fatalf("unexpected DCR response: %v", dcrResp)
	}
	asmDoc, _ := doJSONReq(t, h, http.MethodGet, "/.well-known/oauth-authorization-server", "", nil, http.StatusOK)
	if !reflect.DeepEqual(asmDoc["token_endpoint_auth_methods_supported"], []any{"none"}) {
		t.Fatalf("token_endpoint_auth_methods_supported = %v, want [none]", asmDoc["token_endpoint_auth_methods_supported"])
	}

	// 2. GET /oauth/request: unknown client or unregistered redirect never produces "back"
	verifier := "verifier-with-more-than-43-characters-0123456789abcdef"
	challenge := pkceChallenge(verifier)

	unknownResp, _ := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id=missing&redirect_uri=https://evil.example/cb&code_challenge="+challenge+"&code_challenge_method=S256", "", nil, http.StatusBadRequest)
	if _, hasBack := unknownResp["back"]; hasBack {
		t.Fatalf("unknown client must not return redirect back URL: %v", unknownResp)
	}
	badRedirResp, _ := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id="+urlEscape(clientID)+"&redirect_uri=https://evil.example/cb&code_challenge="+challenge+"&code_challenge_method=S256", "", nil, http.StatusBadRequest)
	if _, hasBack := badRedirResp["back"]; hasBack {
		t.Fatalf("unregistered redirect_uri must not return back URL: %v", badRedirResp)
	}

	// Valid client+redirect with bad PKCE/target/scope returns "back" redirect with state & RFC 9207 iss
	badPKCE, _ := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id="+urlEscape(clientID)+"&redirect_uri="+urlEscape("http://[::1]:9999/callback")+"&code_challenge=short&code_challenge_method=S256&state=st1", "", nil, http.StatusBadRequest)
	backURL, err := url.Parse(badPKCE["back"].(string))
	if err != nil || backURL.Query().Get("iss") != "https://api.example.test" || backURL.Query().Get("state") != "st1" || backURL.Query().Get("error") != "invalid_request" {
		t.Fatalf("unexpected back error redirect: %v", badPKCE)
	}
	badRes, _ := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id="+urlEscape(clientID)+"&redirect_uri="+urlEscape("http://[::1]:9999/callback")+"&code_challenge="+challenge+"&code_challenge_method=S256&resource="+urlEscape("https://wrong.example/mcp"), "", nil, http.StatusBadRequest)
	if !strings.Contains(badRes["back"].(string), "error=invalid_target") {
		t.Fatalf("expected invalid_target in back URL, got %v", badRes)
	}
	badScope, _ := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id="+urlEscape(clientID)+"&redirect_uri="+urlEscape("http://[::1]:9999/callback")+"&code_challenge="+challenge+"&code_challenge_method=S256&scope=bogus:scope", "", nil, http.StatusBadRequest)
	if !strings.Contains(badScope["back"].(string), "error=invalid_scope") {
		t.Fatalf("expected invalid_scope in back URL, got %v", badScope)
	}

	// Smart scope parsing: generic OIDC/offline scopes alone fall back to all Default=true scopes (not profile:read-only!)
	reqInfo, reqRec := doJSONReq(t, h, http.MethodGet, "/oauth/request?client_id="+urlEscape(clientID)+"&redirect_uri="+urlEscape("http://[::1]:9999/callback")+"&code_challenge="+challenge+"&code_challenge_method=S256&scope="+urlEscape("openid profile email offline_access")+"&state=st2", "", nil, http.StatusOK)
	if !strings.Contains(reqRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected no-store on /oauth/request")
	}
	gotScopes := toStringSlice(reqInfo["scopes"])
	if !slices.Equal(gotScopes, []string{"notes:read", "notes:ask"}) {
		t.Fatalf("smart scope fallback = %v, want [notes:read notes:ask]", gotScopes)
	}

	// 3. POST /oauth/consent requires auth, checks IsAuthorizedUser and expected_user_id
	user1, tok1 := createVerifiedUser(t, app, "ada@example.com", true)
	_, tok2 := createVerifiedUser(t, app, "grace@example.com", true)
	_, blockedTok := createVerifiedUser(t, app, "blocked@example.com", true)

	doJSONReq(t, h, http.MethodPost, "/oauth/consent", "", map[string]any{"decision": "approve"}, http.StatusUnauthorized)
	doJSONReq(t, h, http.MethodPost, "/oauth/consent", blockedTok, map[string]any{"decision": "approve"}, http.StatusForbidden)

	// expected_user_id mismatch guard
	doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{
		"decision":              "approve",
		"expected_user_id":      "someone-else",
		"client_id":             clientID,
		"redirect_uri":          "http://[::1]:9999/callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
	}, http.StatusForbidden)

	// Deny returns access_denied + iss + state
	denyResp, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{
		"decision":              "deny",
		"expected_user_id":      user1.Id,
		"client_id":             clientID,
		"redirect_uri":          "http://[::1]:9999/callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
		"state":                 "deny-st",
	}, http.StatusOK)
	denyURL, _ := url.Parse(denyResp["redirect_to"].(string))
	if denyURL.Query().Get("error") != "access_denied" || denyURL.Query().Get("iss") != "https://api.example.test" || denyURL.Query().Get("state") != "deny-st" {
		t.Fatalf("unexpected deny redirect: %v", denyResp)
	}

	// Approve returns code + iss + state
	approveResp, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user1.Id,
		"client_id":             clientID,
		"redirect_uri":          "http://[::1]:9999/callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
		"scope":                 "openid profile email offline_access",
		"state":                 "ok-st",
	}, http.StatusOK)
	appURL, _ := url.Parse(approveResp["redirect_to"].(string))
	authCode := appURL.Query().Get("code")
	if !strings.HasPrefix(authCode, "pbo_ac_") || appURL.Query().Get("iss") != "https://api.example.test" || appURL.Query().Get("state") != "ok-st" {
		t.Fatalf("unexpected approve redirect: %v", approveResp)
	}

	// 4. Token exchange with Basic auth (URL-encoded client_id, empty secret) + omitted redirect_uri
	basicAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte(url.QueryEscape(clientID)+":"))
	// Conflicting Basic and form client_id fails with 400
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type": {"authorization_code"},
		"client_id":  {"other"},
		"code":       {authCode},
	}, map[string]string{"Authorization": basicAuth}, http.StatusBadRequest)

	// Valid exchange WITHOUT redirect_uri succeeds and sets no-store + Pragma: no-cache
	tokResp, tokRec := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {authCode},
		"code_verifier": {verifier},
	}, map[string]string{"Authorization": basicAuth}, http.StatusOK)
	if !strings.Contains(tokRec.Header().Get("Cache-Control"), "no-store") || tokRec.Header().Get("Pragma") != "no-cache" {
		t.Fatalf("missing cache headers on /oauth/token: %v", tokRec.Header())
	}
	access1 := tokResp["access_token"].(string)
	refresh1 := tokResp["refresh_token"].(string)
	if !strings.HasPrefix(access1, "pbo_at_") || !strings.HasPrefix(refresh1, "pbo_rt_") {
		t.Fatalf("unexpected token prefixes: %v", tokResp)
	}
	if tokResp["scope"] != "notes:read notes:ask" {
		t.Fatalf("unexpected token scope: %v", tokResp["scope"])
	}

	// Replaying authorization code revokes the issued grant!
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {authCode},
		"code_verifier": {verifier},
	}, map[string]string{"Authorization": basicAuth}, http.StatusBadRequest)

	if _, err := app.FindFirstRecordByData(oauth.DefaultTokensCollection, "user", user1.Id); err != nil {
		t.Fatal(err)
	}
	grantsAfterReplay, _ := doJSONReq(t, h, http.MethodGet, "/oauth/grants", tok1, nil, http.StatusOK)
	if len(grantsAfterReplay["grants"].([]any)) != 0 {
		t.Fatalf("expected replayed auth code to revoke grant, got %v", grantsAfterReplay)
	}

	// 5. New grant via consent -> exchange WITH matching redirect_uri -> grants list + cross-user revoke 404 + revoke endpoint
	approve2, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user1.Id,
		"client_id":             clientID,
		"redirect_uri":          "https://cli.example/cb",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
		"scope":                 "notes:read notes:ask",
	}, http.StatusOK)
	u2, _ := url.Parse(approve2["redirect_to"].(string))
	code2 := u2.Query().Get("code")

	// Mismatched redirect_uri fails and consumes code2
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code2},
		"redirect_uri":  {"https://cli.example/wrong"},
		"code_verifier": {verifier},
	}, map[string]string{"Authorization": basicAuth}, http.StatusBadRequest)

	// Re-approve and exchange with matching redirect_uri
	approve3, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user1.Id,
		"client_id":             clientID,
		"redirect_uri":          "https://cli.example/cb",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
		"scope":                 "notes:read notes:ask",
	}, http.StatusOK)
	u3, _ := url.Parse(approve3["redirect_to"].(string))
	tokResp3, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {u3.Query().Get("code")},
		"redirect_uri":  {"https://cli.example/cb"},
		"code_verifier": {verifier},
	}, map[string]string{"Authorization": basicAuth}, http.StatusOK)

	grantsResp, grantsRec := doJSONReq(t, h, http.MethodGet, "/oauth/grants", tok1, nil, http.StatusOK)
	if grantsRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("unexpected grants Cache-Control: %q", grantsRec.Header().Get("Cache-Control"))
	}
	grantsList := grantsResp["grants"].([]any)
	if len(grantsList) != 1 {
		t.Fatalf("expected 1 active grant, got %v", grantsList)
	}
	grantID := grantsList[0].(map[string]any)["id"].(string)

	// User 2 cannot rename or delete User 1's grant
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok2, map[string]any{"label": "Other"}, http.StatusNotFound)
	doJSONReq(t, h, http.MethodDelete, "/oauth/grants/"+grantID, tok2, nil, http.StatusNotFound)
	// Invalid labels and missing label field are rejected
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "\nWork"}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "Work\u202E"}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "\uFEFF"}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "bad\nlabel"}, http.StatusBadRequest)
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": strings.Repeat("a", 81)}, http.StatusBadRequest)
	// User 1 can rename, re-save idempotently, and clear own grant label
	renamed, _ := doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "  Work MacBook  "}, http.StatusOK)
	if renamed["id"] != grantID || renamed["label"] != "Work MacBook" {
		t.Fatalf("unexpected rename response: %v", renamed)
	}
	sameName, _ := doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "Work MacBook"}, http.StatusOK)
	if sameName["label"] != "Work MacBook" {
		t.Fatalf("unexpected idempotent rename response: %v", sameName)
	}
	afterRename, _ := doJSONReq(t, h, http.MethodGet, "/oauth/grants", tok1, nil, http.StatusOK)
	if afterRename["grants"].([]any)[0].(map[string]any)["label"] != "Work MacBook" {
		t.Fatalf("expected persisted label, got %v", afterRename)
	}
	cleared, _ := doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "   "}, http.StatusOK)
	if cleared["label"] != "" {
		t.Fatalf("expected empty cleared label, got %v", cleared)
	}
	afterClear, _ := doJSONReq(t, h, http.MethodGet, "/oauth/grants", tok1, nil, http.StatusOK)
	if _, hasLabel := afterClear["grants"].([]any)[0].(map[string]any)["label"]; hasLabel {
		t.Fatalf("expected label omitted after clearing, got %v", afterClear)
	}
	// User 1 can delete own grant
	doJSONReq(t, h, http.MethodDelete, "/oauth/grants/"+grantID, tok1, nil, http.StatusOK)
	// Renaming a revoked grant returns 404
	doJSONReq(t, h, http.MethodPatch, "/oauth/grants/"+grantID, tok1, map[string]any{"label": "Revoked"}, http.StatusNotFound)
	afterDel, _ := doJSONReq(t, h, http.MethodGet, "/oauth/grants", tok1, nil, http.StatusOK)
	if len(afterDel["grants"].([]any)) != 0 {
		t.Fatalf("expected 0 grants after delete")
	}

	// Revoking via /oauth/revoke succeeds cleanly
	doForm(t, h, "/oauth/revoke", url.Values{"token": {tokResp3["access_token"].(string)}}, nil, http.StatusOK)
	doForm(t, h, "/oauth/revoke", url.Values{"token": {"nonexistent"}}, nil, http.StatusOK)

	// Disabled user (IsAuthorizedUser == false) cannot approve consent
	disabled = true
	doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok1, map[string]any{"decision": "approve"}, http.StatusForbidden)
	disabled = false

	// DefaultMCPClients includes Claude, Claude Code, ChatGPT with http://[::1]/callback
	defaults := oauth.DefaultMCPClients()
	for _, cid := range []string{
		"https://claude.ai/oauth/mcp-oauth-client-metadata",
		"https://claude.ai/oauth/claude-code-client-metadata",
		"https://chatgpt.com/oauth/client.json",
	} {
		meta, ok := defaults[cid]
		if !ok || !slices.Contains(meta.RedirectURIs, "http://[::1]/callback") {
			t.Fatalf("DefaultMCPClients[%q] missing http://[::1]/callback: %+v", cid, meta)
		}
	}
}

func TestRefreshRotationGraceWindowHistoryReplayAndCleanup(t *testing.T) {
	app, srv, h := setupOAuthTestApp(t, oauth.Config{
		PublicURL: "https://api.example.test",
		Collections: oauth.CollectionNames{
			Clients: "custom_oauth_clients",
			Codes:   "custom_oauth_codes",
			Tokens:  "custom_oauth_tokens",
			JTIs:    "custom_oauth_jtis",
		},
		TokenPrefix:        "alim_",
		RefreshReplayGrace: 60 * time.Second,
		Scopes: []oauth.Scope{
			{Name: "read", Default: true},
			{Name: "write", Default: true},
		},
	})

	user, tok := createVerifiedUser(t, app, "grace@example.com", true)
	clientID := "claude-connector"
	verifier := "grace-verifier-must-be-at-least-43-characters-long"
	challenge := pkceChallenge(verifier)

	approve, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user.Id,
		"client_id":             clientID,
		"redirect_uri":          "https://claude.ai/api/mcp/auth_callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
	}, http.StatusOK)
	codeURL, _ := url.Parse(approve["redirect_to"].(string))

	initial, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {clientID},
		"code":          {codeURL.Query().Get("code")},
		"code_verifier": {verifier},
	}, nil, http.StatusOK)
	rt0 := initial["refresh_token"].(string)
	if !strings.HasPrefix(rt0, "alim_rt_") {
		t.Fatalf("expected custom token prefix alim_rt_, got %q", rt0)
	}

	// Rotate rt0 -> (at1, rt1), downscoping to "read"
	rot1, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt0},
		"scope":         {"read"},
	}, nil, http.StatusOK)
	at1 := rot1["access_token"].(string)
	rt1 := rot1["refresh_token"].(string)
	if rt1 == rt0 || rot1["scope"] != "read" {
		t.Fatalf("refresh token rotation failed: %v", rot1)
	}

	// Retry rt0 within 60s grace returns exact same deterministic pair (at1, rt1)
	retry1, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt0},
	}, nil, http.StatusOK)
	if retry1["access_token"] != at1 || retry1["refresh_token"] != rt1 {
		t.Fatalf("grace retry mismatch: got (%v, %v), want (%s, %s)", retry1["access_token"], retry1["refresh_token"], at1, rt1)
	}

	// Scope escalation beyond downscoped grant is rejected with invalid_scope
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt1},
		"scope":         {"write"},
	}, nil, http.StatusBadRequest)

	// Rotate rt1 -> rt2, then rt2 -> rt3 so rt0 is in refresh_token_history (not prev_refresh_token_hash)
	rot2, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt1},
	}, nil, http.StatusOK)
	rt2 := rot2["refresh_token"].(string)
	rot3, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt2},
	}, nil, http.StatusOK)
	rt3 := rot3["refresh_token"].(string)

	// Replaying ancestor rt0 in refresh_token_history revokes the entire grant immediately!
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt0},
	}, nil, http.StatusBadRequest)
	// Current rt3 must now be revoked too
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rt3},
	}, nil, http.StatusBadRequest)

	// Also verify post-grace replay on prev_refresh_token_hash revokes grant
	approve2, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user.Id,
		"client_id":             clientID,
		"redirect_uri":          "https://claude.ai/api/mcp/auth_callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
	}, http.StatusOK)
	u2, _ := url.Parse(approve2["redirect_to"].(string))
	t2, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {clientID},
		"code":          {u2.Query().Get("code")},
		"code_verifier": {verifier},
	}, nil, http.StatusOK)
	rA := t2["refresh_token"].(string)
	rBMap, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rA},
	}, nil, http.StatusOK)
	rB := rBMap["refresh_token"].(string)

	// Backdate rotated_at past grace window
	tokRec, err := app.FindFirstRecordByData("custom_oauth_tokens", "revoked", false)
	if err != nil {
		t.Fatal(err)
	}
	oldRotated, _ := types.ParseDateTime(time.Now().UTC().Add(-2 * time.Minute))
	tokRec.Set("rotated_at", oldRotated)
	if err := app.Save(tokRec); err != nil {
		t.Fatal(err)
	}
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rA},
	}, nil, http.StatusBadRequest)
	// rB is now revoked too
	doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {clientID},
		"refresh_token": {rB},
	}, nil, http.StatusBadRequest)

	// Verify /oauth/revoke matches refresh_token_history as well
	approve3, _ := doJSONReq(t, h, http.MethodPost, "/oauth/consent", tok, map[string]any{
		"decision":              "approve",
		"expected_user_id":      user.Id,
		"client_id":             clientID,
		"redirect_uri":          "https://claude.ai/api/mcp/auth_callback",
		"code_challenge":        challenge,
		"code_challenge_method": "S256",
	}, http.StatusOK)
	u3, _ := url.Parse(approve3["redirect_to"].(string))
	t3, _ := doForm(t, h, "/oauth/token", url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {clientID},
		"code":          {u3.Query().Get("code")},
		"code_verifier": {verifier},
	}, nil, http.StatusOK)
	h0 := t3["refresh_token"].(string)
	h1Map, _ := doForm(t, h, "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "client_id": {clientID}, "refresh_token": {h0}}, nil, http.StatusOK)
	h1 := h1Map["refresh_token"].(string)
	h2Map, _ := doForm(t, h, "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "client_id": {clientID}, "refresh_token": {h1}}, nil, http.StatusOK)
	h2 := h2Map["refresh_token"].(string)
	doForm(t, h, "/oauth/revoke", url.Values{"token": {h0}}, nil, http.StatusOK)
	doForm(t, h, "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "client_id": {clientID}, "refresh_token": {h2}}, nil, http.StatusBadRequest)

	// Verify Cleanup removes expired codes and JTIs
	codesCol, _ := app.FindCollectionByNameOrId("custom_oauth_codes")
	oldCode := core.NewRecord(codesCol)
	oldCode.Set("code_hash", "expired-code-hash")
	oldCode.Set("client_id", clientID)
	oldCode.Set("user", user.Id)
	oldCode.Set("redirect_uri", "https://claude.ai/api/mcp/auth_callback")
	oldCode.Set("code_challenge", challenge)
	oldCode.Set("code_challenge_method", "S256")
	oldCode.Set("resource", "https://api.example.test/mcp")
	oldCode.Set("scopes", []string{"read"})
	oldExp, _ := types.ParseDateTime(time.Now().UTC().Add(-2 * time.Hour))
	oldCode.Set("expires", oldExp)
	if err := app.Save(oldCode); err != nil {
		t.Fatal(err)
	}
	if err := srv.Cleanup(); err != nil {
		t.Fatalf("Cleanup failed: %v", err)
	}
	if _, err := app.FindRecordById("custom_oauth_codes", oldCode.Id); err == nil {
		t.Fatal("expected Cleanup to remove expired code")
	}

	// RegisterMigrations + Register binds cleanly onto an independent unmigrated app.
	oauth.RegisterMigrations()
	oauth.RegisterMigrations()
	regApp, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer regApp.Cleanup()
	oauth.Register(regApp, oauth.Config{PublicURL: "https://reg.example.test"})
	regRouter, err := apis.NewRouter(regApp)
	if err != nil {
		t.Fatal(err)
	}
	if err := regApp.OnServe().Trigger(&core.ServeEvent{App: regApp, Router: regRouter}); err != nil {
		t.Fatalf("Register OnServe trigger failed: %v", err)
	}
	if _, err := regApp.FindCollectionByNameOrId(oauth.DefaultTokensCollection); err != nil {
		t.Fatalf("expected Register OnServe to ensure OAuth collections: %v", err)
	}
}

func toStringSlice(raw any) []string {
	arr, _ := raw.([]any)
	out := make([]string, 0, len(arr))
	for _, v := range arr {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func TestTokenRateLimitIgnoresCallerClientID(t *testing.T) {
	_, _, h := setupOAuthTestApp(t, oauth.Config{PublicURL: "https://api.example.test"})
	// 601 calls span at most two one-minute windows, so one window sees more than the 300 allowance.
	for i := range 601 {
		form := url.Values{"grant_type": {"authorization_code"}, "client_id": {fmt.Sprintf("unknown-%d", i)}}
		req := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			return
		}
	}
	t.Fatal("a new client_id per call kept the token endpoint under its rate limit")
}
