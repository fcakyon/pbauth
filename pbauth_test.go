package pbauth_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/mockidp"
	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
	"github.com/pocketbase/pocketbase/tools/auth"
	"github.com/pocketbase/pocketbase/tools/security"
)

func setupTestServer(t *testing.T, cfg pbauth.Config) (*tests.TestApp, http.Handler) {
	t.Helper()
	app := newClonedTestApp(t)

	pbauth.Register(app, cfg)
	if err := pbauth.ApplySettings(app, cfg); err != nil {
		t.Fatalf("apply settings: %v", err)
	}
	app.Settings().RateLimits.Enabled = false

	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("new router: %v", err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatalf("trigger OnServe: %v", err)
	}
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatalf("build mux: %v", err)
	}
	return app, mux
}

func doJSON(t *testing.T, h http.Handler, method, path, token string, body any, headers map[string]string, wantStatus int) (map[string]any, *httptest.ResponseRecorder) {
	t.Helper()
	var bodyReader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		bodyReader = bytes.NewReader(raw)
	} else {
		bodyReader = bytes.NewReader(nil)
	}

	req := httptest.NewRequest(method, path, bodyReader)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != wantStatus {
		t.Fatalf("%s %s: status %d, want %d; body=%s", method, path, rec.Code, wantStatus, rec.Body.String())
	}

	out := map[string]any{}
	if rec.Code != http.StatusNoContent && rec.Body.Len() > 0 {
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
	}
	return out, rec
}

func oauthSignIn(t *testing.T, h http.Handler, provider, code, bearer string, proofHeader bool, wantStatus int) map[string]any {
	t.Helper()
	var hdr map[string]string
	if proofHeader {
		hdr = map[string]string{"X-Account-Proof": "1"}
	}
	out, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-oauth2", bearer, map[string]any{
		"provider":     provider,
		"code":         code,
		"codeVerifier": "verifier",
		"redirectURL":  "http://localhost/api/oauth2-redirect",
	}, hdr, wantStatus)
	return out
}

func TestAllSixProvidersAndMultiAccountLinking(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("google-1", mockidp.User{Subject: "g-1", Email: "primary@gmail.com", Name: "Alice Primary"})
	idp.Register("google-2", mockidp.User{Subject: "g-2", Email: "work@gmail.com", Name: "Alice Work"})
	idp.Register("ms-msa", mockidp.User{Subject: "ms-1", Email: "alice@outlook.com", Name: "Alice MSA", MicrosoftKind: "msa"})
	idp.Register("ms-entra", mockidp.User{Subject: "ms-2", Email: "alice@contoso.com", Name: "Alice Entra", MicrosoftKind: "entra"})
	idp.Register("gh-1", mockidp.User{Subject: "7001", Email: "alice@github.example", Username: "alicegh", Name: "Alice GH"})
	idp.Register("apple-hide", mockidp.User{Subject: "ap-1", HideMyEmail: true, Name: "Alice Apple"})
	idp.Register("hf-1", mockidp.User{Subject: "hf-1", Email: "alice@hf.example", Username: "alicehf", Name: "Alice HF"})
	idp.Register("cg-1", mockidp.User{Subject: "cg-1", Email: "alice@openai.example", Username: "alicecg", Name: "Alice CG"})

	var synced []string
	var succeeded []string
	app, h := setupTestServer(t, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
		SessionDuration:    14 * 24 * time.Hour,
		OnUserSync: func(app core.App, record *core.Record, oauthUser *auth.AuthUser, isNew bool) error {
			synced = append(synced, oauthUser.Email)
			if isNew {
				record.Set("name", oauthUser.Name+" (synced)")
			}
			return nil
		},
		OnOAuthSuccess: func(e *core.RecordAuthWithOAuth2RequestEvent) error {
			succeeded = append(succeeded, e.ProviderName)
			return nil
		},
	})

	// Public methods check
	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	provMap := methods["providers"].(map[string]any)
	for _, key := range []string{"google", "microsoft", "github", "apple", "huggingface", "chatgpt"} {
		if provMap[key] != true {
			t.Fatalf("methods.providers[%q] = %v, want true", key, provMap[key])
		}
	}

	// Sign up with Google #1
	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "google-1", "", false, http.StatusOK)
	userRec := res["record"].(map[string]any)
	userID := userRec["id"].(string)
	token := res["token"].(string)
	if userRec["name"] != "Alice Primary (synced)" {
		t.Fatalf("OnUserSync mutation missing from auth response: %v", userRec["name"])
	}
	if len(synced) != 1 || len(succeeded) != 1 {
		t.Fatalf("expected 1 sync & success callback, got %d/%d", len(synced), len(succeeded))
	}

	// Attach Google #2, Microsoft MSA, Microsoft Entra, GitHub, Apple Hide My Email, Hugging Face, ChatGPT to the SAME user
	attach := []struct {
		provider      string
		canonical     string
		code          string
		expectedEmail string
	}{
		{pbauth.ProviderGoogle, "google", "google-2", "work@gmail.com"},
		{pbauth.ProviderMicrosoft, "microsoft", "ms-msa", "alice@outlook.com"},
		{pbauth.ProviderMicrosoft, "microsoft", "ms-entra", "alice@contoso.com"},
		{pbauth.ProviderGitHub, "github", "gh-1", "alice@github.example"},
		{pbauth.ProviderApple, "apple", "apple-hide", "ap-1@privaterelay.appleid.com"},
		{pbauth.ProviderHuggingFace, "huggingface", "hf-1", "alice@hf.example"},
		{pbauth.ProviderChatGPT, "chatgpt", "cg-1", "alice@openai.example"},
	}

	for _, item := range attach {
		proofResp := oauthSignIn(t, h, item.provider, item.code, token, true, http.StatusOK)
		if proofResp["record"].(map[string]any)["id"] != userID {
			t.Fatalf("proof flow switched logged-in record")
		}
		meta := proofResp["meta"].(map[string]any)
		if meta["provider"] != item.canonical {
			t.Fatalf("proof meta provider = %v, want %q", meta["provider"], item.canonical)
		}
		if meta["email"] != item.expectedEmail {
			t.Fatalf("proof meta email = %v, want %q", meta["email"], item.expectedEmail)
		}
		connectResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", token, map[string]any{
			"proof": meta["proof"],
		}, nil, http.StatusOK)
		if connectResp["record"].(map[string]any)["id"] != userID {
			t.Fatalf("connect changed user ID")
		}
	}

	// Verify GET /api/auth/accounts returns all 8 linked identities with canonical keys
	acctResp, _ := doJSON(t, h, http.MethodGet, "/api/auth/accounts", token, nil, nil, http.StatusOK)
	accounts := acctResp["accounts"].([]any)
	if len(accounts) != 8 {
		t.Fatalf("connected accounts count = %d, want 8", len(accounts))
	}
	if _, hasMax := acctResp["max_per_provider"]; hasMax {
		t.Fatalf("expected max_per_provider omitted when nil, got %v", acctResp["max_per_provider"])
	}

	// Every single linked identity signs back into the EXACT SAME user ID
	logins := []struct {
		provider string
		code     string
	}{
		{pbauth.ProviderGoogle, "google-1"},
		{pbauth.ProviderGoogle, "google-2"},
		{pbauth.ProviderMicrosoft, "ms-msa"},
		{pbauth.ProviderMicrosoft, "ms-entra"},
		{pbauth.ProviderGitHub, "gh-1"},
		{pbauth.ProviderApple, "apple-hide"},
		{pbauth.ProviderHuggingFace, "hf-1"},
		{pbauth.ProviderChatGPT, "cg-1"},
	}
	for _, login := range logins {
		signIn := oauthSignIn(t, h, login.provider, login.code, "", false, http.StatusOK)
		gotID := signIn["record"].(map[string]any)["id"].(string)
		if gotID != userID {
			t.Fatalf("sign-in with (%s, %s) resolved to user %s, want %s", login.provider, login.code, gotID, userID)
		}
	}

	// Verify SessionDuration applied
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	if col.AuthToken.Duration != int64((14 * 24 * time.Hour).Seconds()) {
		t.Fatalf("AuthToken.Duration = %d, want %d", col.AuthToken.Duration, int64((14 * 24 * time.Hour).Seconds()))
	}
}

func TestChatGPTIDTokenJWKSValidation(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("cg-idtoken", mockidp.User{Subject: "cg-99", Email: "idtoken@openai.example", Name: "Token User"})

	_, h := setupTestServer(t, pbauth.Config{
		Providers: []core.OAuth2ProviderConfig{
			idp.ChatGPTIDTokenConfig("mock-chatgpt-client", "mock-chatgpt-secret"),
		},
	})

	res := oauthSignIn(t, h, pbauth.ProviderChatGPT, "cg-idtoken", "", false, http.StatusOK)
	rec := res["record"].(map[string]any)
	if rec["email"] != "idtoken@openai.example" {
		t.Fatalf("unexpected email from ChatGPT RS256 id_token: %v", rec["email"])
	}
}

func TestMicrosoftSpoofAndNOAuthCollisionRejection(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-alice", mockidp.User{Subject: "g-alice", Email: "alice@company.com"})
	idp.Register("ms-spoof", mockidp.User{Subject: "ms-spoof", Email: "alice@company.com", MicrosoftKind: "entra_spoof"})
	idp.Register("gh-collision", mockidp.User{Subject: "9901", Email: "alice@company.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})

	// 1. Entra spoof (xms_edov=false) gives empty email, so it cannot create or hijack Alice.
	oauthSignIn(t, h, pbauth.ProviderMicrosoft, "ms-spoof", "", false, http.StatusBadRequest)

	// 2. Create Alice via Google
	aliceRes := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-alice", "", false, http.StatusOK)
	aliceToken := aliceRes["token"].(string)

	// 3. Even after Alice exists, Entra spoof with same email fails and creates no link
	oauthSignIn(t, h, pbauth.ProviderMicrosoft, "ms-spoof", "", false, http.StatusBadRequest)

	// 4. Silent email-collision auto-linking from GitHub with same verified email MUST fail with 400
	oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-collision", "", false, http.StatusBadRequest)

	// 5. Logged-in Alice calling OAuth2 without proof header for a different provider MUST fail with 400
	oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-collision", aliceToken, false, http.StatusBadRequest)

	links, err := app.FindAllRecords(core.CollectionNameExternalAuths)
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 {
		t.Fatalf("expected exactly 1 externalAuth row, got %d", len(links))
	}
}

func TestAllowExistingUnlinkedEmailMatch(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-unlinked", mockidp.User{Subject: "g-u", Email: "existing@example.com"})
	idp.Register("gh-second", mockidp.User{Subject: "551", Email: "existing@example.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers:                       idp.Providers(),
		AllowExistingUnlinkedEmailMatch: true,
	})

	users, _ := app.FindCollectionByNameOrId("users")
	u := core.NewRecord(users)
	u.SetEmail("existing@example.com")
	u.SetPassword("supersecret123")
	u.SetVerified(true)
	if err := app.Save(u); err != nil {
		t.Fatal(err)
	}

	// First external link succeeds because len(links) == 0 and AllowExistingUnlinkedEmailMatch == true
	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-unlinked", "", false, http.StatusOK)
	if res["record"].(map[string]any)["id"] != u.Id {
		t.Fatalf("expected match to existing user %s, got %v", u.Id, res["record"].(map[string]any)["id"])
	}

	// Second unlinked provider with the same email MUST be blocked because len(links) >= 1
	oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-second", "", false, http.StatusBadRequest)
}

func TestMaxPerProviderLimit(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g1", mockidp.User{Subject: "g1", Email: "g1@gmail.com"})
	idp.Register("g2", mockidp.User{Subject: "g2", Email: "g2@gmail.com"})
	idp.Register("g3", mockidp.User{Subject: "g3", Email: "g3@gmail.com"})
	idp.Register("gh1", mockidp.User{Subject: "8101", Email: "gh1@example.com"})
	idp.Register("gh2", mockidp.User{Subject: "8102", Email: "gh2@example.com"})

	_, h := setupTestServer(t, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
		MaxPerProvider: map[string]int{
			"google": 2,
			"github": 1,
		},
	})

	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	maxMap := methods["max_per_provider"].(map[string]any)
	if int(maxMap["google"].(float64)) != 2 || int(maxMap["github"].(float64)) != 1 {
		t.Fatalf("unexpected max_per_provider: %v", maxMap)
	}

	tok := oauthSignIn(t, h, pbauth.ProviderGoogle, "g1", "", false, http.StatusOK)["token"].(string)

	// Google #2 allowed
	p2 := oauthSignIn(t, h, pbauth.ProviderGoogle, "g2", tok, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": p2}, nil, http.StatusOK)

	// Google #3 rejected (limit 2)
	p3 := oauthSignIn(t, h, pbauth.ProviderGoogle, "g3", tok, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": p3}, nil, http.StatusBadRequest)

	// GitHub #1 allowed
	gh1 := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh1", tok, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": gh1}, nil, http.StatusOK)

	// GitHub #2 rejected (limit 1)
	gh2 := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh2", tok, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": gh2}, nil, http.StatusBadRequest)
}

func TestConflict409VsOnMergeAndLastIdentityGuard(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-a", mockidp.User{Subject: "ga", Email: "a@example.com"})
	idp.Register("g-b", mockidp.User{Subject: "gb", Email: "b@example.com"})
	idp.Register("g-a2", mockidp.User{Subject: "ga2", Email: "a2@example.com"})

	// 1. When OnMerge is nil, connecting an account owned by another user returns 409 Conflict
	_, hNoMerge := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
	})
	tokA := oauthSignIn(t, hNoMerge, pbauth.ProviderGoogle, "g-a", "", false, http.StatusOK)["token"].(string)
	oauthSignIn(t, hNoMerge, pbauth.ProviderGoogle, "g-b", "", false, http.StatusOK)
	proofB := oauthSignIn(t, hNoMerge, pbauth.ProviderGoogle, "g-b", tokA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	doJSON(t, hNoMerge, http.MethodPost, "/api/auth/accounts/connect", tokA, map[string]any{"proof": proofB, "merge": true}, nil, http.StatusConflict)

	// 2. Last-identity guard on custom DELETE and PocketBase _externalAuths DELETE
	acctResp, _ := doJSON(t, hNoMerge, http.MethodGet, "/api/auth/accounts", tokA, nil, nil, http.StatusOK)
	firstLinkID := acctResp["accounts"].([]any)[0].(map[string]any)["id"].(string)
	doJSON(t, hNoMerge, http.MethodDelete, "/api/auth/accounts/"+firstLinkID, tokA, nil, nil, http.StatusBadRequest)
	doJSON(t, hNoMerge, http.MethodDelete, "/api/collections/_externalAuths/records/"+firstLinkID, tokA, nil, nil, http.StatusBadRequest)

	// Attaching second account allows deleting the first, then deleting the remaining last one fails again
	proofA2 := oauthSignIn(t, hNoMerge, pbauth.ProviderGoogle, "g-a2", tokA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	connectA2, _ := doJSON(t, hNoMerge, http.MethodPost, "/api/auth/accounts/connect", tokA, map[string]any{"proof": proofA2}, nil, http.StatusOK)
	var secondLinkID string
	for _, raw := range connectA2["accounts"].([]any) {
		m := raw.(map[string]any)
		if m["id"].(string) != firstLinkID {
			secondLinkID = m["id"].(string)
		}
	}
	doJSON(t, hNoMerge, http.MethodDelete, "/api/auth/accounts/"+secondLinkID, tokA, nil, nil, http.StatusNoContent)
	doJSON(t, hNoMerge, http.MethodDelete, "/api/auth/accounts/"+firstLinkID, tokA, nil, nil, http.StatusBadRequest)

	// 3. With OnMerge configured: requires merge=true and valid currentProof, then merges in transaction
	var mergedPairs [][2]string
	app, hMerge := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnMerge: func(tx core.App, current, other *core.Record) (*core.Record, error) {
			mergedPairs = append(mergedPairs, [2]string{current.Id, other.Id})
			if _, err := tx.DB().Update(core.CollectionNameExternalAuths, dbx.Params{"recordRef": current.Id}, dbx.HashExp{
				"collectionRef": other.Collection().Id,
				"recordRef":     other.Id,
			}).Execute(); err != nil {
				return nil, err
			}
			other.RefreshTokenKey()
			if err := tx.Save(other); err != nil {
				return nil, err
			}
			return current, nil
		},
	})
	resA := oauthSignIn(t, hMerge, pbauth.ProviderGoogle, "g-a", "", false, http.StatusOK)
	idA := resA["record"].(map[string]any)["id"].(string)
	tokenA := resA["token"].(string)

	resB := oauthSignIn(t, hMerge, pbauth.ProviderGoogle, "g-b", "", false, http.StatusOK)
	idB := resB["record"].(map[string]any)["id"].(string)
	tokenB := resB["token"].(string)

	proofOther := oauthSignIn(t, hMerge, pbauth.ProviderGoogle, "g-b", tokenA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	// Missing merge=true -> 400
	doJSON(t, hMerge, http.MethodPost, "/api/auth/accounts/connect", tokenA, map[string]any{"proof": proofOther}, nil, http.StatusBadRequest)
	// Missing currentProof -> 403
	doJSON(t, hMerge, http.MethodPost, "/api/auth/accounts/connect", tokenA, map[string]any{"proof": proofOther, "merge": true}, nil, http.StatusForbidden)
	// Wrong currentProof (pointing to B instead of A) -> 403
	doJSON(t, hMerge, http.MethodPost, "/api/auth/accounts/connect", tokenA, map[string]any{"proof": proofOther, "currentProof": proofOther, "merge": true}, nil, http.StatusForbidden)

	// Valid currentProof -> 200
	proofCurrent := oauthSignIn(t, hMerge, pbauth.ProviderGoogle, "g-a", tokenA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	mergedResp, _ := doJSON(t, hMerge, http.MethodPost, "/api/auth/accounts/connect", tokenA, map[string]any{
		"proof":        proofOther,
		"currentProof": proofCurrent,
		"merge":        true,
	}, nil, http.StatusOK)
	if len(mergedPairs) != 1 || mergedPairs[0] != [2]string{idA, idB} {
		t.Fatalf("unexpected OnMerge pairs: %v", mergedPairs)
	}
	if len(mergedResp["accounts"].([]any)) != 2 {
		t.Fatalf("expected 2 accounts after merge, got %d", len(mergedResp["accounts"].([]any)))
	}
	if _, err := app.FindAuthRecordByToken(tokenB, core.TokenTypeAuth); err == nil {
		t.Fatalf("expected retired user B token to be invalidated")
	}
	// Identity B now logs into user A
	loginB := oauthSignIn(t, hMerge, pbauth.ProviderGoogle, "g-b", "", false, http.StatusOK)
	if loginB["record"].(map[string]any)["id"] != idA {
		t.Fatalf("merged identity B logged into %v, want %s", loginB["record"].(map[string]any)["id"], idA)
	}
}

func TestAllowEmailIsAuthorizedCOOPAndCreateDataStripped(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("allowed", mockidp.User{Subject: "ok", Email: "ok@allowed.org", Name: "Real Name"})
	idp.Register("blocked", mockidp.User{Subject: "no", Email: "outsider@gmail.com"})

	banned := false
	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		AllowEmail: func(email string) bool {
			return strings.HasSuffix(strings.ToLower(email), "@allowed.org")
		},
		IsAuthorizedUser: func(record *core.Record) bool {
			return !banned
		},
	})

	// Disallowed email creates zero users and zero externalAuths
	oauthSignIn(t, h, pbauth.ProviderGoogle, "blocked", "", false, http.StatusForbidden)
	if n, _ := app.CountRecords("users"); n != 0 {
		t.Fatalf("disallowed email created %d user(s)", n)
	}
	if n, _ := app.CountRecords(core.CollectionNameExternalAuths); n != 0 {
		t.Fatalf("disallowed email created %d externalAuth(s)", n)
	}

	// Client CreateData is stripped
	res, rec := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-oauth2", "", map[string]any{
		"provider":     "google",
		"code":         "allowed",
		"codeVerifier": "v",
		"redirectURL":  "http://localhost/api/oauth2-redirect",
		"createData":   map[string]any{"name": "Spoofed Name"},
	}, nil, http.StatusOK)
	if res["record"].(map[string]any)["name"] != "Real Name" {
		t.Fatalf("CreateData was not stripped: name=%v", res["record"].(map[string]any)["name"])
	}
	if got := rec.Header().Get("Cross-Origin-Opener-Policy"); got != "same-origin-allow-popups" {
		t.Fatalf("COOP header = %q, want same-origin-allow-popups", got)
	}

	// Redirect endpoint sets unsafe-none COOP header
	_, redirectRec := doJSON(t, h, http.MethodGet, "/api/oauth2-redirect", "", nil, nil, http.StatusTemporaryRedirect)
	if got := redirectRec.Header().Get("Cross-Origin-Opener-Policy"); got != "unsafe-none" {
		t.Fatalf("oauth2-redirect COOP header = %q, want unsafe-none", got)
	}

	// Revoking authorization via IsAuthorizedUser blocks both token requests and re-login
	tok := res["token"].(string)
	banned = true
	doJSON(t, h, http.MethodGet, "/api/auth/accounts", tok, nil, nil, http.StatusUnauthorized)
	oauthSignIn(t, h, pbauth.ProviderGoogle, "allowed", "", false, http.StatusForbidden)
}

func TestAllowEmailAllowsLinkedHideMyEmailAndBlocksOutsider(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("ok-g", mockidp.User{Subject: "ok-sub", Email: "ok@allowed.org", Name: "Ada"})
	idp.Register("apple-relay", mockidp.User{Subject: "apple-sub-1", HideMyEmail: true})
	idp.Register("personal-g", mockidp.User{Subject: "ok-personal-sub", Email: "ok.personal@gmail.com", Name: "Ada Personal"})
	idp.Register("outsider-g", mockidp.User{Subject: "out-sub", Email: "outsider@gmail.com", Name: "Outsider"})

	allowOwner := true
	_, h := setupTestServer(t, pbauth.Config{
		Providers:        idp.Providers(),
		AllowedProviders: []string{pbauth.ProviderGoogle, pbauth.ProviderApple},
		AllowEmail: func(email string) bool {
			return allowOwner && strings.EqualFold(email, "ok@allowed.org")
		},
	})

	// 1. Disallowed provider returns 303 redirect on browser start and 403 JSON when requested.
	startRedirectReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/huggingface/start?return_to=%2F", nil)
	startRedirectRec := httptest.NewRecorder()
	h.ServeHTTP(startRedirectRec, startRedirectReq)
	if startRedirectRec.Code != http.StatusSeeOther {
		t.Fatalf("browser disallowed start status = %d, want 303", startRedirectRec.Code)
	}
	startJSONReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/huggingface/start?return_to=%2F", nil)
	startJSONReq.Header.Set("Accept", "application/json")
	startJSONRec := httptest.NewRecorder()
	h.ServeHTTP(startJSONRec, startJSONReq)
	if startJSONRec.Code != http.StatusForbidden {
		t.Fatalf("JSON disallowed start status = %d, want 403", startJSONRec.Code)
	}

	// 2. Outsider email is rejected on sign-in.
	oauthSignIn(t, h, pbauth.ProviderGoogle, "outsider-g", "", false, http.StatusForbidden)

	// 3. Allowlisted user signs in and connects Apple Hide My Email + personal Gmail.
	login := oauthSignIn(t, h, pbauth.ProviderGoogle, "ok-g", "", false, http.StatusOK)
	tok := login["token"].(string)
	userID := login["record"].(map[string]any)["id"].(string)

	for _, tc := range []struct {
		provider string
		code     string
	}{
		{pbauth.ProviderApple, "apple-relay"},
		{pbauth.ProviderGoogle, "personal-g"},
	} {
		// Drive same-tab start -> callback -> exchange (connect mode) -> /accounts/connect.
		sReq := httptest.NewRequest(http.MethodGet, "/api/auth/oauth/"+tc.provider+"/start?mode=connect&return_to=%2Fsettings", nil)
		sReq.Host = "app.example.test"
		sRec := httptest.NewRecorder()
		h.ServeHTTP(sRec, sReq)
		if sRec.Code != http.StatusFound {
			t.Fatalf("%s connect start = %d", tc.provider, sRec.Code)
		}
		loc := sRec.Header().Get("Location")
		q := strings.SplitN(loc, "?", 2)[1]
		state := ""
		for _, kv := range strings.Split(q, "&") {
			if strings.HasPrefix(kv, "state=") {
				state = strings.TrimPrefix(kv, "state=")
			}
		}
		stateCookie := findStateCookie(sRec)
		var cbRec *httptest.ResponseRecorder
		if tc.provider == pbauth.ProviderApple {
			cbRec = postAppleCallback(t, h, url.Values{"state": {state}, "code": {tc.code}}, stateCookie)
		} else {
			cbReq := httptest.NewRequest(http.MethodGet, "/api/oauth2-redirect?code="+tc.code+"&state="+state, nil)
			cbReq.Host = "app.example.test"
			cbReq.AddCookie(stateCookie)
			cbRec = httptest.NewRecorder()
			h.ServeHTTP(cbRec, cbReq)
		}
		if cbRec.Code != http.StatusSeeOther {
			t.Fatalf("%s callback = %d; loc=%s", tc.provider, cbRec.Code, cbRec.Header().Get("Location"))
		}
		frag := strings.SplitN(cbRec.Header().Get("Location"), "#", 2)[1]
		ticket := ""
		for _, kv := range strings.Split(frag, "&") {
			if strings.HasPrefix(kv, "pbauth_ticket=") {
				ticket = strings.TrimPrefix(kv, "pbauth_ticket=")
			}
		}
		ex, _ := doJSON(t, h, http.MethodPost, "/api/auth/oauth/exchange", tok, map[string]string{"ticket": ticket}, nil, http.StatusOK)
		proof := ex["meta"].(map[string]any)["proof"].(string)
		conn, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": proof}, nil, http.StatusOK)
		if conn["record"].(map[string]any)["id"] != userID {
			t.Fatalf("%s connect switched user", tc.provider)
		}
	}

	// 4. Signing back in with Apple Hide My Email logs into the allowlisted owner's user ID.
	relaySignIn := oauthSignIn(t, h, pbauth.ProviderApple, "apple-relay", "", false, http.StatusOK)
	if relaySignIn["record"].(map[string]any)["id"] != userID {
		t.Fatalf("Hide My Email sign-in returned user %v, want %s", relaySignIn["record"].(map[string]any)["id"], userID)
	}

	// 5. Removing owner email from AllowEmail immediately blocks Hide My Email re-login.
	allowOwner = false
	oauthSignIn(t, h, pbauth.ProviderApple, "apple-relay", "", false, http.StatusForbidden)
}

func TestAllowUnlinkLastWhenPasswordSet(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-pw", mockidp.User{Subject: "gpw", Email: "pw@example.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:     true,
			AllowSignup: true,
		},
		AllowUnlinkLastWhenPasswordSet: true,
	})

	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-pw", "", false, http.StatusOK)
	tok := res["token"].(string)
	accts, _ := doJSON(t, h, http.MethodGet, "/api/auth/accounts", tok, nil, nil, http.StatusOK)
	linkID := accts["accounts"].([]any)[0].(map[string]any)["id"].(string)

	// Allowed because PasswordAuth is enabled and user is verified with email + password hash
	doJSON(t, h, http.MethodDelete, "/api/auth/accounts/"+linkID, tok, nil, nil, http.StatusNoContent)

	// Unverified user cannot unlink even when AllowUnlinkLastWhenPasswordSet is true
	users, _ := app.FindCollectionByNameOrId("users")
	unverified := core.NewRecord(users)
	unverified.SetEmail("unverified@example.com")
	unverified.SetPassword("password123")
	unverified.SetVerified(false)
	if err := app.Save(unverified); err != nil {
		t.Fatal(err)
	}
	link := core.NewExternalAuth(app)
	link.SetCollectionRef(users.Id)
	link.SetRecordRef(unverified.Id)
	link.SetProvider(pbauth.ProviderGoogle)
	link.SetProviderId("unv-1")
	if err := app.Save(link); err != nil {
		t.Fatal(err)
	}
	unvTok, err := unverified.NewAuthToken()
	if err != nil {
		t.Fatal(err)
	}
	doJSON(t, h, http.MethodDelete, "/api/auth/accounts/"+link.Id, unvTok, nil, nil, http.StatusBadRequest)
}

func TestMigrationBackfillsSingleLinkEmailsAndAllowsMultiProvider(t *testing.T) {
	// Starts from an unmigrated DB to exercise ApplyExternalAuthsSchema backfill and index update.
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Cleanup()

	users, _ := app.FindCollectionByNameOrId("users")
	u := core.NewRecord(users)
	u.SetEmail("legacy@example.com")
	u.SetPassword("secret12345")
	u.SetVerified(true)
	if err := app.Save(u); err != nil {
		t.Fatal(err)
	}

	legacyLink := core.NewExternalAuth(app)
	legacyLink.SetCollectionRef(users.Id)
	legacyLink.SetRecordRef(u.Id)
	legacyLink.SetProvider("google")
	legacyLink.SetProviderId("legacy-sub")
	if err := app.Save(legacyLink); err != nil {
		t.Fatal(err)
	}

	if err := pbauth.ApplyExternalAuthsSchema(app); err != nil {
		t.Fatal(err)
	}
	// Idempotent re-apply
	if err := pbauth.ApplyExternalAuthsSchema(app); err != nil {
		t.Fatal(err)
	}

	updatedLink, err := app.FindRecordById(core.CollectionNameExternalAuths, legacyLink.Id)
	if err != nil {
		t.Fatal(err)
	}
	if updatedLink.GetString("email") != "legacy@example.com" {
		t.Fatalf("backfilled email = %q, want legacy@example.com", updatedLink.GetString("email"))
	}

	// Second Google link on the same user must succeed after migration
	second := core.NewExternalAuth(app)
	second.SetCollectionRef(users.Id)
	second.SetRecordRef(u.Id)
	second.SetProvider("google")
	second.SetProviderId("second-sub")
	second.Set("email", "second@gmail.com")
	if err := app.Save(second); err != nil {
		t.Fatalf("expected multiple identities per provider after migration: %v", err)
	}

	// Duplicate (collectionRef, provider, providerId) across users must still fail
	u2 := core.NewRecord(users)
	u2.SetEmail("other@example.com")
	u2.SetPassword("secret12345")
	u2.SetVerified(true)
	_ = app.Save(u2)
	dup := core.NewExternalAuth(app)
	dup.SetCollectionRef(users.Id)
	dup.SetRecordRef(u2.Id)
	dup.SetProvider("google")
	dup.SetProviderId("second-sub")
	if err := app.Save(dup); err == nil {
		t.Fatalf("expected global uniqueness on (collectionRef, provider, providerId)")
	}
}

func TestAllowedProvidersFilteringAndEnvHelpers(t *testing.T) {
	t.Setenv("GOOGLE_CLIENT_ID", "g-id")
	t.Setenv("GOOGLE_CLIENT_SECRET", "g-sec")
	t.Setenv("MICROSOFT_CLIENT_ID", "m-id")
	t.Setenv("MICROSOFT_CLIENT_SECRET", "m-sec")
	t.Setenv("GITHUB_CLIENT_ID", "gh-id")
	t.Setenv("GITHUB_CLIENT_SECRET", "gh-sec")
	t.Setenv("APPLE_CLIENT_ID", "com.example.app")
	t.Setenv("APPLE_CLIENT_SECRET", "a-sec")
	t.Setenv("HF_CLIENT_ID", "hf-id")
	t.Setenv("HF_CLIENT_SECRET", "hf-sec")
	t.Setenv("CHATGPT_CLIENT_ID", "cg-id")
	t.Setenv("CHATGPT_CLIENT_SECRET", "cg-sec")

	providers, err := pbauth.ProvidersFromEnv()
	if err != nil {
		t.Fatalf("ProvidersFromEnv error: %v", err)
	}
	if len(providers) != 6 {
		t.Fatalf("expected 6 env providers, got %d", len(providers))
	}

	configured := pbauth.ConfiguredProvidersFromEnv()
	for _, key := range []string{"google", "microsoft", "github", "apple", "huggingface", "chatgpt"} {
		if !configured[key] {
			t.Fatalf("ConfiguredProvidersFromEnv missing %q", key)
		}
	}

	if got := pbauth.CanonicalProviderKey("oidc"); got != "huggingface" {
		t.Fatalf("CanonicalProviderKey(oidc) = %q", got)
	}
	if got := pbauth.CanonicalProviderKey("oidc2"); got != "chatgpt" {
		t.Fatalf("CanonicalProviderKey(oidc2) = %q", got)
	}
	if got := pbauth.PocketBaseProviderName("huggingface"); got != "oidc" {
		t.Fatalf("PocketBaseProviderName(huggingface) = %q", got)
	}
	if got := pbauth.PocketBaseProviderName("chatgpt"); got != "oidc2" {
		t.Fatalf("PocketBaseProviderName(chatgpt) = %q", got)
	}

	app := newClonedTestApp(t)

	cfg := pbauth.Config{
		AllowedProviders: []string{"huggingface", "oidc2", "google"},
	}
	if err := pbauth.ApplyProviders(app, cfg); err != nil {
		t.Fatal(err)
	}
	enabled := pbauth.EnabledProviders(app, cfg)
	if len(enabled) != 3 || !enabled["google"] || !enabled["huggingface"] || !enabled["chatgpt"] {
		t.Fatalf("unexpected EnabledProviders: %v", enabled)
	}
}

func TestCustomRoutePrefixAndProofHeaders(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g1", mockidp.User{Subject: "g1", Email: "one@example.com"})
	idp.Register("g2", mockidp.User{Subject: "g2", Email: "two@example.com"})

	_, h := setupTestServer(t, pbauth.Config{
		Providers:          idp.Providers(),
		RoutePrefix:        "/api/custom-auth/",
		ExposeMethodsRoute: true,
		ProofHeaders:       []string{"X-Custom-Proof"},
	})

	doJSON(t, h, http.MethodGet, "/api/custom-auth/methods", "", nil, nil, http.StatusOK)

	tok := oauthSignIn(t, h, pbauth.ProviderGoogle, "g1", "", false, http.StatusOK)["token"].(string)
	proofRes, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-oauth2", tok, map[string]any{
		"provider":     "google",
		"code":         "g2",
		"codeVerifier": "v",
		"redirectURL":  "http://localhost/api/oauth2-redirect",
	}, map[string]string{"X-Custom-Proof": "true"}, http.StatusOK)
	proof := proofRes["meta"].(map[string]any)["proof"].(string)

	connectRes, _ := doJSON(t, h, http.MethodPost, "/api/custom-auth/accounts/connect", tok, map[string]any{"proof": proof}, nil, http.StatusOK)
	if len(connectRes["accounts"].([]any)) != 2 {
		t.Fatalf("expected 2 accounts on custom route prefix, got %v", connectRes)
	}
}

func TestProofTamperAndExpiryAndCustomSecret(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g1", mockidp.User{Subject: "g1", Email: "one@example.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers:         idp.Providers(),
		ProofSecretSuffix: "custom-suffix",
		ProofTTL:          time.Minute,
	})

	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g1", "", false, http.StatusOK)
	tok := res["token"].(string)
	userID := res["record"].(map[string]any)["id"].(string)
	rec, err := app.FindRecordById("users", userID)
	if err != nil {
		t.Fatal(err)
	}

	expired, err := security.NewJWT(jwt.MapClaims{
		"provider": "google",
		"identity": "g2",
		"email":    "g2@example.com",
	}, rec.TokenKey()+"custom-suffix", -time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": expired}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": "forged"}, nil, http.StatusBadRequest)
}

func TestOnMergeRollbackOnError(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-a", mockidp.User{Subject: "ga", Email: "a@example.com"})
	idp.Register("g-b", mockidp.User{Subject: "gb", Email: "b@example.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnMerge: func(tx core.App, current, other *core.Record) (*core.Record, error) {
			return nil, errors.New("boom")
		},
	})
	tokA := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-a", "", false, http.StatusOK)["token"].(string)
	oauthSignIn(t, h, pbauth.ProviderGoogle, "g-b", "", false, http.StatusOK)
	pOther := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-b", tokA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	pCurr := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-a", tokA, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)

	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tokA, map[string]any{
		"proof":        pOther,
		"currentProof": pCurr,
		"merge":        true,
	}, nil, http.StatusBadRequest)

	// Confirm both accounts still exist unchanged
	if count, _ := app.CountRecords("users"); count != 2 {
		t.Fatalf("expected 2 users after aborted merge, got %d", count)
	}
}

func TestZeroConfigOnServeAutoApplyAndPBProofHeader(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g1", mockidp.User{Subject: "g1", Email: "zero@example.com"})
	idp.Register("g2", mockidp.User{Subject: "g2", Email: "zero2@example.com"})

	// Starts from an unmigrated DB to verify OnServe automatically applies schema and settings.
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Cleanup()

	// Call Register without calling ApplySettings directly, so OnServe applies everything automatically.
	pbauth.Register(app, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
	})
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatal(err)
	}
	app.Settings().RateLimits.Enabled = false
	h, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}

	doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	tok := oauthSignIn(t, h, pbauth.ProviderGoogle, "g1", "", false, http.StatusOK)["token"].(string)

	// Verify X-PBAuth-Account-Proof works by default alongside X-Account-Proof
	proofRes, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-oauth2", tok, map[string]any{
		"provider":     "google",
		"code":         "g2",
		"codeVerifier": "v",
		"redirectURL":  "http://localhost/api/oauth2-redirect",
	}, map[string]string{"X-PBAuth-Account-Proof": "1"}, http.StatusOK)
	proof := proofRes["meta"].(map[string]any)["proof"].(string)
	conn, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", tok, map[string]any{"proof": proof}, nil, http.StatusOK)
	if len(conn["accounts"].([]any)) != 2 {
		t.Fatalf("expected 2 linked accounts via X-PBAuth-Account-Proof, got %d", len(conn["accounts"].([]any)))
	}
}

func TestRegisterMigrationsUpAndDown(t *testing.T) {
	pbauth.RegisterMigrations()
	pbauth.RegisterMigrations() // idempotent

	count := 0
	var mig *core.Migration
	for _, item := range core.AppMigrations.Items() {
		if item.File == pbauth.ExternalAuthsMigrationFile {
			count++
			mig = item
		}
	}
	if count != 1 || mig == nil {
		t.Fatalf("expected exactly 1 migration entry for %s, got %d", pbauth.ExternalAuthsMigrationFile, count)
	}

	// Starts from an unmigrated DB to exercise RegisterMigrations Up and Down end-to-end.
	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Cleanup()

	if err := mig.Up(app); err != nil {
		t.Fatalf("migration Up failed: %v", err)
	}

	users, _ := app.FindCollectionByNameOrId("users")
	u := core.NewRecord(users)
	u.SetEmail("mig@example.com")
	u.SetPassword("password123")
	u.SetVerified(true)
	if err := app.Save(u); err != nil {
		t.Fatal(err)
	}

	for _, id := range []string{"sub-1", "sub-2"} {
		l := core.NewExternalAuth(app)
		l.SetCollectionRef(users.Id)
		l.SetRecordRef(u.Id)
		l.SetProvider("google")
		l.SetProviderId(id)
		if err := app.Save(l); err != nil {
			t.Fatal(err)
		}
	}

	// Down migration must refuse while multi-account per provider exists
	if err := mig.Down(app); err == nil {
		t.Fatalf("expected migration Down to refuse when multiple links exist for one provider")
	}

	// Removing second link allows clean Down revert
	second, _ := app.FindFirstExternalAuthByExpr(dbx.HashExp{"providerId": "sub-2"})
	if err := app.Delete(second); err != nil {
		t.Fatal(err)
	}
	if err := mig.Down(app); err != nil {
		t.Fatalf("migration Down failed after removing duplicate provider link: %v", err)
	}
}

func TestAllowExistingUnlinkedUnverifiedWithVerifiedAuthGate(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-allow", mockidp.User{Subject: "g-allow", Email: "allowed@example.com"})
	idp.Register("g-block", mockidp.User{Subject: "g-block", Email: "blocked@example.com"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers:                       idp.Providers(),
		AllowExistingUnlinkedEmailMatch: true,
		IsAuthorizedUser: func(record *core.Record) bool {
			return record != nil && record.Verified() && !strings.EqualFold(record.Email(), "blocked@example.com")
		},
	})

	users, _ := app.FindCollectionByNameOrId("users")
	for _, email := range []string{"allowed@example.com", "blocked@example.com"} {
		u := core.NewRecord(users)
		u.SetEmail(email)
		u.SetPassword("supersecret123")
		u.SetVerified(false)
		if err := app.Save(u); err != nil {
			t.Fatal(err)
		}
	}

	// Pre-seeded unverified allowlisted user succeeds on first OAuth2 sign-in and becomes verified.
	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-allow", "", false, http.StatusOK)
	rec := res["record"].(map[string]any)
	if rec["email"] != "allowed@example.com" || rec["verified"] != true {
		t.Fatalf("expected verified allowed user, got %v", rec)
	}

	// Pre-seeded unverified unauthorized user is rejected before persisting any link or verified state.
	oauthSignIn(t, h, pbauth.ProviderGoogle, "g-block", "", false, http.StatusForbidden)
	blocked, err := app.FindAuthRecordByEmail("users", "blocked@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if blocked.Verified() {
		t.Fatal("blocked user unexpectedly became verified")
	}
	links, err := app.FindAllExternalAuthsByRecord(blocked)
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 0 {
		t.Fatalf("expected 0 external links for blocked user, got %d", len(links))
	}
}

func TestHuggingFaceJWKSFromEnv(t *testing.T) {
	t.Setenv("HF_CLIENT_ID", "hf-id")
	t.Setenv("HF_CLIENT_SECRET", "hf-secret")
	providers, err := pbauth.ProvidersFromEnv()
	if err != nil {
		t.Fatalf("ProvidersFromEnv failed: %v", err)
	}
	for _, p := range providers {
		if p.Name == pbauth.ProviderHuggingFace {
			if got := p.Extra["jwksURL"]; got != "https://huggingface.co/oauth/jwks" {
				t.Fatalf("Hugging Face jwksURL = %v, want https://huggingface.co/oauth/jwks", got)
			}
			return
		}
	}
	t.Fatal("Hugging Face provider not returned from ProvidersFromEnv")
}

func TestUnverifiedEmailMatchWithOnUserSyncKeepsTokenAndLink(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-sync", mockidp.User{Subject: "g-sync", Email: "pending@example.com", Name: "Pending Person"})

	app, h := setupTestServer(t, pbauth.Config{
		Providers:                       idp.Providers(),
		AllowExistingUnlinkedEmailMatch: true,
		OnUserSync: func(app core.App, record *core.Record, oauthUser *auth.AuthUser, isNew bool) error {
			record.Set("name", oauthUser.Name)
			return nil
		},
	})

	users, _ := app.FindCollectionByNameOrId("users")
	u := core.NewRecord(users)
	u.SetEmail("pending@example.com")
	u.SetPassword("supersecret123")
	u.SetVerified(false)
	if err := app.Save(u); err != nil {
		t.Fatal(err)
	}

	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-sync", "", false, http.StatusOK)
	rec := res["record"].(map[string]any)
	if rec["id"] != u.Id || rec["verified"] != true || rec["name"] != "Pending Person" {
		t.Fatalf("unexpected auth record: %v", rec)
	}

	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-refresh", res["token"].(string), nil, nil, http.StatusOK)

	links, err := app.FindAllExternalAuthsByRecord(u)
	if err != nil {
		t.Fatal(err)
	}
	if len(links) != 1 {
		t.Fatalf("expected 1 external auth, got %d", len(links))
	}
}

func TestOnUserSyncEmailChangeReturnsWorkingToken(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-rename", mockidp.User{Subject: "g-rename", Email: "old@example.com"})

	_, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnUserSync: func(app core.App, record *core.Record, oauthUser *auth.AuthUser, isNew bool) error {
			record.SetEmail("new@example.com")
			return nil
		},
	})

	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-rename", "", false, http.StatusOK)
	if rec := res["record"].(map[string]any); rec["email"] != "new@example.com" {
		t.Fatalf("unexpected auth record: %v", rec)
	}
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-refresh", res["token"].(string), nil, nil, http.StatusOK)
}

func TestOnBeforeOAuthCreate(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-new", mockidp.User{Subject: "g-new", Email: "newbie@example.com", Name: "Newbie"})
	idp.Register("g-reject", mockidp.User{Subject: "g-reject", Email: "reject@example.com"})

	calls := 0
	var app *tests.TestApp
	var h http.Handler
	app, h = setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnBeforeOAuthCreate: func(e *core.RecordAuthWithOAuth2RequestEvent) (map[string]any, error) {
			calls++
			if e.OAuth2User.Email == "reject@example.com" {
				return nil, e.ForbiddenError("signup rejected", nil)
			}
			return map[string]any{"role": "member"}, nil
		},
	})

	// Add a required custom text field to users to prove OnBeforeOAuthCreate satisfies schema constraints on signup.
	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	users.Fields.Add(&core.TextField{Name: "role", Required: true})
	if err := app.Save(users); err != nil {
		t.Fatal(err)
	}

	// Brand-new signup invokes OnBeforeOAuthCreate and sets role=member
	res := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-new", "", false, http.StatusOK)
	if res["record"].(map[string]any)["role"] != "member" || calls != 1 {
		t.Fatalf("expected role=member and calls=1, got rec=%v calls=%d", res["record"], calls)
	}

	// Subsequent login of existing user does NOT call OnBeforeOAuthCreate again
	oauthSignIn(t, h, pbauth.ProviderGoogle, "g-new", "", false, http.StatusOK)
	if calls != 1 {
		t.Fatalf("expected OnBeforeOAuthCreate skipped for existing user, calls=%d", calls)
	}

	// Returning an error aborts signup cleanly
	oauthSignIn(t, h, pbauth.ProviderGoogle, "g-reject", "", false, http.StatusForbidden)
	if count, _ := app.CountRecords("users"); count != 1 {
		t.Fatalf("expected 1 user after rejected signup, got %d", count)
	}
}

func TestOnAccountProofReservedProtectionAndOnAccountConnect(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("g-main", mockidp.User{Subject: "g-main", Email: "main@example.com"})
	idp.Register("gh-link", mockidp.User{Subject: "8801", Email: "link@example.com"})
	idp.Register("gh-fail", mockidp.User{Subject: "8802", Email: "fail@example.com"})
	idp.Register("gh-owned", mockidp.User{Subject: "8803", Email: "owned@example.com"})

	var sawOwnedOwner bool
	var connectExtra string
	var connectClaimScope string
	var failConnect bool

	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnAccountProof: func(e *core.RecordAuthWithOAuth2RequestEvent, owner *core.Record) (map[string]any, map[string]any, error) {
			if owner != nil {
				sawOwnedOwner = true
			}
			return map[string]any{
				// Reserved overrides MUST be ignored
				"provider": "spoofed",
				"identity": "spoofed",
				"email":    "spoofed@evil.test",
				"owner":    "spoofed-owner",
				"exp":      int64(1),
				"iat":      int64(1),
				"nbf":      int64(1),
				"sub":      "spoofed-sub",
				// Custom claims preserved
				"custom_scope": "read:org",
			}, map[string]any{
				// Reserved meta overrides MUST be ignored
				"proof":    "spoofed-proof",
				"owner":    "spoofed-owner",
				"email":    "spoofed@evil.test",
				"provider": "spoofed",
				// Custom meta preserved
				"workspace": "acme",
			}, nil
		},
		OnAccountConnect: func(tx core.App, canonical *core.Record, claims map[string]any, extra json.RawMessage) error {
			connectClaimScope, _ = claims["custom_scope"].(string)
			connectExtra = string(extra)
			if failConnect {
				return errors.New("connect aborted")
			}
			return nil
		},
	})

	mainAuth := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-main", "", false, http.StatusOK)
	mainTok := mainAuth["token"].(string)

	// 1. Unowned proof preserves reserved keys and includes custom meta/claims
	proofResp := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-link", mainTok, true, http.StatusOK)
	meta := proofResp["meta"].(map[string]any)
	if meta["provider"] != "github" || meta["email"] != "link@example.com" || meta["owner"] != "" || meta["workspace"] != "acme" {
		t.Fatalf("unexpected proof meta: %v", meta)
	}
	proof := meta["proof"].(string)
	if proof == "" || proof == "spoofed-proof" {
		t.Fatalf("unexpected proof token: %q", proof)
	}

	// Verify JWT claims directly
	mainRec, _ := app.FindAuthRecordByEmail("users", "main@example.com")
	parsed, err := security.ParseJWT(proof, mainRec.TokenKey()+"pbauth-account-proof")
	if err != nil {
		t.Fatalf("parse proof JWT: %v", err)
	}
	if parsed["provider"] != "github" || parsed["identity"] != "8801" || parsed["email"] != "link@example.com" || parsed["owner"] != "" || parsed["custom_scope"] != "read:org" {
		t.Fatalf("unexpected proof JWT claims: %v", parsed)
	}

	// 2. Connect passes claims + extra JSON to OnAccountConnect
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", mainTok, map[string]any{
		"proof": proof,
		"extra": map[string]any{"label": "Work GitHub"},
	}, nil, http.StatusOK)
	if connectClaimScope != "read:org" || !strings.Contains(connectExtra, "Work GitHub") {
		t.Fatalf("unexpected OnAccountConnect args: scope=%q extra=%q", connectClaimScope, connectExtra)
	}

	// 3. Error from OnAccountConnect rolls back _externalAuths row creation
	failProof := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-fail", mainTok, true, http.StatusOK)["meta"].(map[string]any)["proof"].(string)
	failConnect = true
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", mainTok, map[string]any{"proof": failProof}, nil, http.StatusBadRequest)
	failConnect = false
	links, _ := app.FindAllExternalAuthsByRecord(mainRec)
	if len(links) != 2 {
		t.Fatalf("expected rollback leaving 2 links, got %d", len(links))
	}

	// 4. Owned identity passes non-nil owner *core.Record to OnAccountProof
	oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-owned", "", false, http.StatusOK)
	oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-owned", mainTok, true, http.StatusOK)
	if !sawOwnedOwner {
		t.Fatalf("expected OnAccountProof to receive non-nil owner record")
	}
}

func TestEmptyRepeatOAuthEmailPreservesLinkedEmailAndBackfillsProofAndSync(t *testing.T) {
	idp := mockidp.New(t)
	unverified := false
	idp.Register("gh-main", mockidp.User{Subject: "9201", Email: "primary@github.example", Username: "ghmain"})
	idp.Register("g-link", mockidp.User{Subject: "sub-link-g", Email: "secondary@gmail.com"})
	idp.Register("g-link-empty", mockidp.User{Subject: "sub-link-g", Email: "ignored@gmail.com", EmailVerified: &unverified})

	var syncedEmails []string
	app, h := setupTestServer(t, pbauth.Config{
		Providers: idp.Providers(),
		OnUserSync: func(app core.App, record *core.Record, oauthUser *auth.AuthUser, isNew bool) error {
			syncedEmails = append(syncedEmails, oauthUser.Email)
			return nil
		},
	})

	mainAuth := oauthSignIn(t, h, pbauth.ProviderGitHub, "gh-main", "", false, http.StatusOK)
	mainTok := mainAuth["token"].(string)
	mainID := mainAuth["record"].(map[string]any)["id"].(string)

	// Connect secondary Google identity with email.
	proofMeta := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-link", mainTok, true, http.StatusOK)["meta"].(map[string]any)
	doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", mainTok, map[string]any{
		"proof": proofMeta["proof"],
	}, nil, http.StatusOK)

	// 1. Repeat OAuth login with empty OAuth2User.Email backfills OnUserSync and meta.email without erasing _externalAuths.email.
	repeatAuth := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-link-empty", "", false, http.StatusOK)
	if len(syncedEmails) == 0 || syncedEmails[len(syncedEmails)-1] != "secondary@gmail.com" {
		t.Fatalf("OnUserSync received %v, want trailing secondary@gmail.com", syncedEmails)
	}
	if got := repeatAuth["meta"].(map[string]any)["email"]; got != "secondary@gmail.com" {
		t.Fatalf("repeat auth meta.email = %v, want secondary@gmail.com", got)
	}

	// 2. handleAccountProof for the linked identity with empty OAuth2User.Email falls back to identity email in both meta and JWT claims.
	emptyProofResp := oauthSignIn(t, h, pbauth.ProviderGoogle, "g-link-empty", mainTok, true, http.StatusOK)
	emptyProofMeta := emptyProofResp["meta"].(map[string]any)
	if emptyProofMeta["email"] != "secondary@gmail.com" {
		t.Fatalf("proof meta.email = %v, want secondary@gmail.com", emptyProofMeta["email"])
	}
	mainRec, err := app.FindRecordById("users", mainID)
	if err != nil {
		t.Fatal(err)
	}
	parsedClaims, err := security.ParseJWT(emptyProofMeta["proof"].(string), mainRec.TokenKey()+"pbauth-account-proof")
	if err != nil {
		t.Fatalf("parse proof JWT: %v", err)
	}
	if parsedClaims["email"] != "secondary@gmail.com" {
		t.Fatalf("proof JWT email = %v, want secondary@gmail.com", parsedClaims["email"])
	}

	// 3. connectAccountHandler does not overwrite a saved link email with an empty proof email.
	emptyEmailProof, err := security.NewJWT(jwt.MapClaims{
		"provider": pbauth.ProviderGoogle,
		"identity": "sub-link-g",
		"email":    "",
		"owner":    mainID,
	}, mainRec.TokenKey()+"pbauth-account-proof", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	connRes, _ := doJSON(t, h, http.MethodPost, "/api/auth/accounts/connect", mainTok, map[string]any{
		"proof": emptyEmailProof,
	}, nil, http.StatusOK)
	var gotGoogleEmail string
	for _, raw := range connRes["accounts"].([]any) {
		m := raw.(map[string]any)
		if m["provider"] == "google" {
			gotGoogleEmail, _ = m["email"].(string)
		}
	}
	if gotGoogleEmail != "secondary@gmail.com" {
		t.Fatalf("connect overwrote saved identity email to %q, want secondary@gmail.com", gotGoogleEmail)
	}
}
