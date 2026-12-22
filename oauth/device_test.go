package oauth_test

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/tools/types"
)

func deviceConfig() oauth.Config {
	return oauth.Config{
		PublicURL: "https://login.example.test", ResourcePath: "/connect", DeviceVerificationPath: "/activate", EnableUserInfo: true,
		Scopes: []oauth.Scope{{Name: "openid", Default: true}, {Name: "profile"}, {Name: "email"}, {Name: "admin"}},
		PredefinedClients: map[string]oauth.ClientMetadata{
			"console": {ClientID: "console", ClientName: "Example CLI", GrantTypes: []string{oauth.GrantTypeDeviceCode, "refresh_token"}, Scope: "openid email profile"},
			"other":   {ClientID: "other", GrantTypes: []string{oauth.GrantTypeDeviceCode}},
			"browser": {ClientID: "browser"},
		},
	}
}

func startDevice(t *testing.T, h http.Handler, scope string) (string, url.Values) {
	t.Helper()
	auth, resp := doForm(t, h, "/oauth/device_authorization", url.Values{"client_id": {"console"}, "scope": {scope}}, nil, 200)
	if auth["verification_uri"] != "https://login.example.test/activate" || auth["interval"] != float64(5) || auth["expires_in"] != float64(600) || resp.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("unexpected device authorization response")
	}
	if auth["verification_uri_complete"] != "https://login.example.test/activate#user_code="+auth["user_code"].(string) {
		t.Fatal(auth["verification_uri_complete"])
	}
	return auth["user_code"].(string), url.Values{"client_id": {"console"}, "device_code": {auth["device_code"].(string)}, "grant_type": {oauth.GrantTypeDeviceCode}}
}

func deviceDecision(t *testing.T, h http.Handler, token, code, decision string) map[string]any {
	t.Helper()
	preview, resp := doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]string{"user_code": strings.ToLower(strings.ReplaceAll(code, "-", ""))}, 200)
	if preview["client_name"] != "Example CLI" || preview["resource"] != "https://login.example.test/connect" || preview["request_id"] == nil || preview["device_code"] != nil || !strings.Contains(resp.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("invalid preview")
	}
	return map[string]any{"decision": decision, "user_code": code, "expected_user_id": preview["expected_user_id"], "request_id": preview["request_id"]}
}

func TestDeviceAuthorization(t *testing.T) {
	app, s, h := setupOAuthTestApp(t, deviceConfig())
	user, token := createVerifiedUser(t, app, "example@example.test", true)
	_, other := createVerifiedUser(t, app, "other@example.test", true)
	doc := s.AuthorizationServerMetadata()
	if doc["device_authorization_endpoint"] != s.Issuer()+"/oauth/device_authorization" || doc["userinfo_endpoint"] != s.Issuer()+"/oauth/userinfo" {
		t.Fatal(doc)
	}
	code, poll := startDevice(t, h, "openid profile email offline_access")
	col, err := app.FindCollectionByNameOrId("pb_oauth_codes_device")
	if err != nil || col.ListRule != nil || col.ViewRule != nil || col.UpdateRule != nil || col.CreateRule != nil || col.DeleteRule != nil {
		t.Fatal("device collection must be private", err)
	}
	for _, want := range []string{"authorization_pending", "slow_down"} {
		got, _ := doForm(t, h, "/oauth/token", poll, nil, 400)
		if got["error"] != want {
			t.Fatalf("expected %s, got %v", want, got)
		}
	}
	records, err := app.FindAllRecords(col)
	if err != nil || len(records) != 1 || records[0].GetInt("interval_seconds") != 10 {
		t.Fatal("missing persisted slow_down", err)
	}
	decision := deviceDecision(t, h, token, code, "approve")
	doJSONReq(t, h, "POST", "/oauth/device/consent", other, decision, 403)
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, decision, 200)
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, decision, 400)
	poll.Set("client_id", "other")
	doForm(t, h, "/oauth/token", poll, nil, 400)
	poll.Set("client_id", "console")
	poll.Set("resource", "https://other.example.test")
	doForm(t, h, "/oauth/token", poll, nil, 400)
	poll.Del("resource")
	issued, _ := doForm(t, h, "/oauth/token", poll, nil, 200)
	again, _ := doForm(t, h, "/oauth/token", poll, nil, 200)
	if again["access_token"] != issued["access_token"] || again["refresh_token"] != issued["refresh_token"] {
		t.Fatal("a repeated exchange must return the same tokens")
	}
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, decision, 400)
	access := issued["access_token"].(string)
	claims, _ := doJSONReq(t, h, "GET", "/oauth/userinfo", access, nil, 200)
	if claims["sub"] != user.Id || claims["email"] != user.Email() || claims["email_verified"] != true || claims["client_id"] != "console" || claims["resource"] != s.ResourceURL() || claims["scope"] != "openid profile email" {
		t.Fatal("incorrect user claims")
	}
	doJSONReq(t, h, "GET", "/oauth/userinfo", token, nil, 401)
	refreshed, _ := doForm(t, h, "/oauth/token", url.Values{"client_id": {"console"}, "grant_type": {"refresh_token"}, "refresh_token": {issued["refresh_token"].(string)}, "scope": {"openid"}}, nil, 200)
	doJSONReq(t, h, "GET", "/oauth/userinfo", access, nil, 401)
	again, _ = doForm(t, h, "/oauth/token", poll, nil, 400)
	if again["error"] != "invalid_grant" {
		t.Fatal("replayed a device code after its tokens rotated", again)
	}
	access = refreshed["access_token"].(string)
	claims, _ = doJSONReq(t, h, "GET", "/oauth/userinfo", access, nil, 200)
	if claims["sub"] != user.Id || claims["email"] != nil || claims["name"] != nil || claims["email_verified"] != nil {
		t.Fatal("identity claims exceeded scopes")
	}
	doForm(t, h, "/oauth/revoke", url.Values{"client_id": {"console"}, "token": {access}}, nil, 200)
	doJSONReq(t, h, "GET", "/oauth/userinfo", access, nil, 401)
}

func TestDeviceLabelAndOverride(t *testing.T) {
	app, _, h := setupOAuthTestApp(t, deviceConfig())
	_, token := createVerifiedUser(t, app, "label@example.test", true)
	doForm(t, h, "/oauth/device_authorization", url.Values{"client_id": {"console"}, "label": {"bad\tname"}}, nil, 400)
	doForm(t, h, "/oauth/device_authorization", url.Values{"client_id": {"console"}, "label": {strings.Repeat("x", 81)}}, nil, 400)
	auth, _ := doForm(t, h, "/oauth/device_authorization", url.Values{"client_id": {"console"}, "scope": {"openid"}, "label": {"  work-mac  "}}, nil, 200)
	code := auth["user_code"].(string)
	preview, _ := doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]string{"user_code": code}, 200)
	if preview["label"] != "work-mac" {
		t.Fatalf("expected preview label work-mac, got %v", preview)
	}
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]any{
		"decision": "approve", "user_code": code, "expected_user_id": preview["expected_user_id"], "request_id": preview["request_id"], "label": "bad\nlabel",
	}, 400)
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]any{
		"decision": "approve", "user_code": code, "expected_user_id": preview["expected_user_id"], "request_id": preview["request_id"], "label": "  akyon-server  ",
	}, 200)
	doForm(t, h, "/oauth/token", url.Values{"client_id": {"console"}, "device_code": {auth["device_code"].(string)}, "grant_type": {oauth.GrantTypeDeviceCode}}, nil, 200)
	grants, _ := doJSONReq(t, h, "GET", "/oauth/grants", token, nil, 200)
	g := grants["grants"].([]any)[0].(map[string]any)
	if g["label"] != "akyon-server" {
		t.Fatalf("expected grant label akyon-server, got %v", g)
	}
	plainAuth, _ := doForm(t, h, "/oauth/device_authorization", url.Values{"client_id": {"console"}, "scope": {"openid"}}, nil, 200)
	plainPreview, _ := doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]string{"user_code": plainAuth["user_code"].(string)}, 200)
	if _, has := plainPreview["label"]; has {
		t.Fatalf("expected empty label omitted in preview, got %v", plainPreview)
	}
}

func TestDeviceDeniedExpiredAndDisabled(t *testing.T) {
	_, s, off := setupOAuthTestApp(t, oauth.Config{})
	if s.AuthorizationServerMetadata()["device_authorization_endpoint"] != nil || s.AuthorizationServerMetadata()["userinfo_endpoint"] != nil {
		t.Fatal("opt-in routes advertised by default")
	}
	doForm(t, off, "/oauth/token", url.Values{"grant_type": {oauth.GrantTypeDeviceCode}}, nil, 400)
	app, s, h := setupOAuthTestApp(t, deviceConfig())
	_, token := createVerifiedUser(t, app, "owner@example.test", true)
	_, unverified := createVerifiedUser(t, app, "new@example.test", false)
	for _, bad := range []url.Values{{"client_id": {"browser"}}, {"client_id": {"console"}, "scope": {"admin"}}, {"client_id": {"unknown"}}, {"client_id": {"console"}, "resource": {"https://elsewhere.example.test"}}} {
		doForm(t, h, "/oauth/device_authorization", bad, nil, 400)
	}
	code, poll := startDevice(t, h, "openid")
	doJSONReq(t, h, "POST", "/oauth/device/consent", unverified, map[string]string{"user_code": code}, 403)
	decision := deviceDecision(t, h, token, code, "deny")
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, decision, 200)
	denied, _ := doForm(t, h, "/oauth/token", poll, nil, 400)
	if denied["error"] != "access_denied" {
		t.Fatal(denied)
	}
	code, poll = startDevice(t, h, "openid")
	decision["user_code"] = code
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, decision, 400)
	records, err := app.FindAllRecords("pb_oauth_codes_device")
	if err != nil || len(records) != 2 {
		t.Fatal("expected two requests", err)
	}
	for _, record := range records {
		record.Set("expires", types.NowDateTime().Add(-time.Minute))
		if err := app.Save(record); err != nil {
			t.Fatal(err)
		}
	}
	expired, _ := doForm(t, h, "/oauth/token", poll, nil, 400)
	if expired["error"] != "expired_token" {
		t.Fatal(expired)
	}
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, map[string]string{"user_code": code}, 400)
	if err := s.Cleanup(); err != nil {
		t.Fatal(err)
	}
	if rest, err := app.FindAllRecords("pb_oauth_codes_device"); err != nil || len(rest) != 0 {
		t.Fatal("cleanup retained pending requests", err)
	}
}

func TestConcurrentDeviceRedemption(t *testing.T) {
	cfg := deviceConfig()
	cfg.PredefinedClients["console"] = oauth.ClientMetadata{ClientID: "console", ClientName: "Example CLI", GrantTypes: []string{oauth.GrantTypeDeviceCode}}
	app, _, h := setupOAuthTestApp(t, cfg)
	_, token := createVerifiedUser(t, app, "cli@example.test", true)
	code, poll := startDevice(t, h, "profile")
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, deviceDecision(t, h, token, code, "approve"), 200)
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			r := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(poll.Encode()))
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			results <- w
		}()
	}
	var access any
	for range 2 {
		w := <-results
		got := decodeJSONMap(t, w.Body.Bytes())
		if w.Code != 200 || got["refresh_token"] != nil || access != nil && got["access_token"] != access {
			t.Fatalf("unexpected duplicate response %d", w.Code)
		}
		access = got["access_token"]
		doJSONReq(t, h, "GET", "/oauth/userinfo", access.(string), nil, 403)
	}
	if grants, err := app.FindAllRecords("pb_oauth_tokens"); err != nil || len(grants) != 1 {
		t.Fatalf("issued %d grants: %v", len(grants), err)
	}
	doForm(t, h, "/oauth/revoke", url.Values{"client_id": {"console"}, "token": {access.(string)}}, nil, 200)
	doForm(t, h, "/oauth/token", poll, nil, 400)
}

func TestDeviceApprovalRechecksAuthorization(t *testing.T) {
	app, _, h := setupOAuthTestApp(t, deviceConfig())
	user, token := createVerifiedUser(t, app, "cli@example.test", true)
	code, poll := startDevice(t, h, "openid")
	doJSONReq(t, h, "POST", "/oauth/device/consent", token, deviceDecision(t, h, token, code, "approve"), 200)
	user.SetVerified(false)
	if err := app.Save(user); err != nil {
		t.Fatal(err)
	}
	denied, _ := doForm(t, h, "/oauth/token", poll, nil, 400)
	if denied["error"] != "invalid_grant" {
		t.Fatal("issued a grant to an inactive account")
	}
}

func TestDeviceAndBrowserClientSharePolicy(t *testing.T) {
	cfg := deviceConfig()
	client := cfg.PredefinedClients["console"]
	client.RedirectURIs = []string{"http://127.0.0.1:34338/callback"}
	client.GrantTypes = []string{"authorization_code", oauth.GrantTypeDeviceCode}
	cfg.PredefinedClients["console"] = client
	app, _, h := setupOAuthTestApp(t, cfg)
	user, token := createVerifiedUser(t, app, "browser@example.test", true)
	verifier := strings.Repeat("a", 48)
	consent := map[string]string{
		"decision": "approve", "expected_user_id": user.Id, "client_id": "console",
		"redirect_uri": client.RedirectURIs[0], "code_challenge": pkceChallenge(verifier),
		"code_challenge_method": "S256", "scope": "admin",
	}
	doJSONReq(t, h, "POST", "/oauth/consent", token, consent, 400)
	consent["scope"] = "openid email"
	approved, _ := doJSONReq(t, h, "POST", "/oauth/consent", token, consent, 200)
	callback, err := url.Parse(approved["redirect_to"].(string))
	if err != nil {
		t.Fatal(err)
	}
	issued, _ := doForm(t, h, "/oauth/token", url.Values{
		"client_id": {"console"}, "grant_type": {"authorization_code"},
		"code": {callback.Query().Get("code")}, "code_verifier": {verifier},
	}, nil, 200)
	claims, _ := doJSONReq(t, h, "GET", "/oauth/userinfo", issued["access_token"].(string), nil, 200)
	if claims["sub"] != user.Id || issued["refresh_token"] != nil {
		t.Fatal("unexpected browser grant")
	}
}
