package oauth_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
)

type mockEnterpriseIdP struct {
	srv           *httptest.Server
	rsaKey        *rsa.PrivateKey
	ecKey         *ecdsa.PrivateKey
	useRFC8414    atomic.Bool
	overrideIss   atomic.Value
	overrideJWKS  atomic.Value
	jwksFetchHits atomic.Int32
}

func newMockEnterpriseIdP(t *testing.T) *mockEnterpriseIdP {
	t.Helper()
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	m := &mockEnterpriseIdP{rsaKey: rsaKey, ecKey: ecKey}
	m.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			if m.useRFC8414.Load() {
				http.NotFound(w, r)
				return
			}
			m.writeDiscovery(w)
		case "/.well-known/oauth-authorization-server":
			m.writeDiscovery(w)
		case "/jwks.json":
			m.jwksFetchHits.Add(1)
			m.writeJWKS(w)
		case "/oauth/cimd-private-key-jwt.json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"client_id":                  m.srv.URL + r.URL.Path,
				"redirect_uris":              []string{"https://client.example/cb"},
				"grant_types":                []string{"authorization_code", oauth.GrantTypeJWTBearer},
				"token_endpoint_auth_method": "private_key_jwt",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(m.srv.Close)
	return m
}

func (m *mockEnterpriseIdP) issuer() string {
	return m.srv.URL
}

func (m *mockEnterpriseIdP) writeDiscovery(w http.ResponseWriter) {
	iss := m.issuer()
	if v := m.overrideIss.Load(); v != nil && v.(string) != "" {
		iss = v.(string)
	}
	jwksURI := m.srv.URL + "/jwks.json"
	if v := m.overrideJWKS.Load(); v != nil && v.(string) != "" {
		jwksURI = v.(string)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{
		"issuer":   iss,
		"jwks_uri": jwksURI,
	})
}

func (m *mockEnterpriseIdP) writeJWKS(w http.ResponseWriter) {
	xBytes := make([]byte, 32)
	yBytes := make([]byte, 32)
	m.ecKey.X.FillBytes(xBytes)
	m.ecKey.Y.FillBytes(yBytes)

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"keys": []map[string]any{
			{
				"kty": "EC",
				"kid": "ec-1",
				"use": "sig",
				"alg": "ES256",
				"crv": "P-256",
				"x":   base64.RawURLEncoding.EncodeToString(xBytes),
				"y":   base64.RawURLEncoding.EncodeToString(yBytes),
			},
			{
				"kty": "RSA",
				"kid": "rsa-1",
				"use": "sig",
				"alg": "RS256",
				"n":   base64.RawURLEncoding.EncodeToString(m.rsaKey.N.Bytes()),
				"e":   base64.RawURLEncoding.EncodeToString([]byte{0x01, 0x00, 0x01}),
			},
		},
	})
}

func (m *mockEnterpriseIdP) signES256(t *testing.T, typ string, claims jwt.MapClaims) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	if typ != "" {
		tok.Header["typ"] = typ
	}
	tok.Header["kid"] = "ec-1"
	signed, err := tok.SignedString(m.ecKey)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func (m *mockEnterpriseIdP) signRS256(t *testing.T, claims jwt.MapClaims) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["typ"] = oauth.IDJAGTokenType
	tok.Header["kid"] = "rsa-1"
	signed, err := tok.SignedString(m.rsaKey)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func TestSEP990IDJAGFlowsAndStrictValidation(t *testing.T) {
	idp := newMockEnterpriseIdP(t)
	testHTTP := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
	}

	cimdClientID := idp.issuer() + "/oauth/cimd-no-jwt-bearer.json"
	cimdWithGrantID := "https://claude.ai/oauth/mcp-oauth-client-metadata"
	appURL := "https://api.example.test"

	var resolveErr error
	app, _, h := setupOAuthTestApp(t, oauth.Config{
		PublicURL:             appURL,
		AllowLoopbackCIMDHTTP: true,
		CIMDHTTPClient:        testHTTP,
		PredefinedClients: map[string]oauth.ClientMetadata{
			cimdWithGrantID: {
				ClientID:     cimdWithGrantID,
				ClientName:   "Claude",
				RedirectURIs: []string{"https://claude.ai/api/mcp/auth_callback"},
				GrantTypes:   []string{"authorization_code", "refresh_token", oauth.GrantTypeJWTBearer},
			},
			cimdClientID: {
				ClientID:     cimdClientID,
				ClientName:   "No JWT Bearer Client",
				RedirectURIs: []string{"https://client.example/cb"},
				GrantTypes:   []string{"authorization_code", "refresh_token"},
			},
		},
		Scopes: []oauth.Scope{
			{Name: "notes:read", Default: true},
			{Name: "notes:ask", Default: true},
			{Name: "admin:only", Default: false},
			{Name: "ema_issuer:manage", Default: false},
		},
		EnterpriseAuth: &oauth.EnterpriseConfig{
			TrustedIssuerResolver:      oauth.SingleTenantIssuer(idp.issuer(), "notes:read", "notes:ask", "ema_issuer:manage"),
			JWKSHTTPClient:             testHTTP,
			AllowLoopbackDiscoveryHTTP: true,
			ResolveSubject: func(ctx context.Context, tx core.App, claims oauth.SubjectClaims) (*core.Record, error) {
				if resolveErr != nil {
					return nil, resolveErr
				}
				if !claims.EmailVerified {
					return nil, nil
				}
				return tx.FindAuthRecordByEmail("users", claims.Email)
			},
		},
	})

	// Check ASM advertises jwt-bearer
	asm, _ := doJSONReq(t, h, http.MethodGet, "/.well-known/oauth-authorization-server", "", nil, http.StatusOK)
	if !slicesContainsAny(asm["grant_types_supported"], oauth.GrantTypeJWTBearer) {
		t.Fatalf("expected jwt-bearer in grant_types_supported: %v", asm["grant_types_supported"])
	}

	user, _ := createVerifiedUser(t, app, "corp@example.com", true)
	now := time.Now().UTC()

	baseClaims := func(jti string) jwt.MapClaims {
		return jwt.MapClaims{
			"iss":            idp.issuer(),
			"sub":            "idp-user-1",
			"email":          user.Email(),
			"email_verified": true,
			"aud":            appURL,
			"resource":       appURL + "/mcp",
			"client_id":      cimdWithGrantID,
			"scope":          "notes:read notes:ask",
			"iat":            now.Unix(),
			"exp":            now.Add(180 * time.Second).Unix(),
			"jti":            jti,
		}
	}

	exchangeIDJAG := func(assertion, clientID, scope, resource string, wantStatus int) map[string]any {
		t.Helper()
		form := url.Values{
			"grant_type": {oauth.GrantTypeJWTBearer},
			"assertion":  {assertion},
			"client_id":  {clientID},
		}
		if scope != "" {
			form.Set("scope", scope)
		}
		if resource != "" {
			form.Set("resource", resource)
		}
		out, _ := doForm(t, h, "/oauth/token", form, nil, wantStatus)
		return out
	}

	// 1. Valid ES256 ID-JAG via OIDC discovery succeeds (no refresh_token emitted)
	resES := exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, baseClaims("jti-es-1")), cimdWithGrantID, "notes:read", "", http.StatusOK)
	if _, hasRT := resES["refresh_token"]; hasRT {
		t.Fatalf("jwt-bearer should not return refresh_token: %v", resES)
	}
	if resES["scope"] != "notes:read" {
		t.Fatalf("unexpected jwt-bearer scope: %v", resES["scope"])
	}

	// 2. Valid RS256 ID-JAG via RFC 8414 fallback succeeds and reuses cached JWKS
	idp.useRFC8414.Store(true)
	resRS := exchangeIDJAG(idp.signRS256(t, baseClaims("jti-rs-1")), cimdWithGrantID, "", appURL+"/mcp", http.StatusOK)
	if resRS["access_token"] == "" || idp.jwksFetchHits.Load() != 1 {
		t.Fatalf("expected cached JWKS reuse (hits=%d), res=%v", idp.jwksFetchHits.Load(), resRS)
	}

	// 3. Replay of (iss, jti) fails with invalid_grant
	rep := exchangeIDJAG(idp.signRS256(t, baseClaims("jti-rs-1")), cimdWithGrantID, "", "", http.StatusBadRequest)
	if rep["error"] != "invalid_grant" {
		t.Fatalf("expected invalid_grant on replay, got %v", rep)
	}

	// 4. Negative controls in strict verification order:
	// Wrong typ
	exchangeIDJAG(idp.signES256(t, "JWT", baseClaims("jti-bad-typ")), cimdWithGrantID, "", "", http.StatusBadRequest)

	// alg: none and symmetric HS256
	noneTok, _ := jwt.NewWithClaims(jwt.SigningMethodNone, baseClaims("jti-none")).SignedString(jwt.UnsafeAllowNoneSignatureType)
	exchangeIDJAG(noneTok, cimdWithGrantID, "", "", http.StatusBadRequest)
	hsTok := jwt.NewWithClaims(jwt.SigningMethodHS256, baseClaims("jti-hs"))
	hsTok.Header["typ"] = oauth.IDJAGTokenType
	hsSigned, _ := hsTok.SignedString([]byte("secret"))
	exchangeIDJAG(hsSigned, cimdWithGrantID, "", "", http.StatusBadRequest)

	// Untrusted issuer
	badIss := baseClaims("jti-iss")
	badIss["iss"] = "https://untrusted.example"
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, badIss), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Discovery metadata.issuer != iss
	idp.overrideIss.Store("https://spoofed.example")
	// Force fresh lookup on a new Server instance so cached JWKS from step 1 doesn't mask discovery check
	_, _, hFresh := setupOAuthTestApp(t, oauth.Config{
		PublicURL: appURL,
		EnterpriseAuth: &oauth.EnterpriseConfig{
			TrustedIssuerResolver:      oauth.SingleTenantIssuer(idp.issuer(), "notes:read"),
			JWKSHTTPClient:             testHTTP,
			AllowLoopbackDiscoveryHTTP: true,
			ResolveSubject: func(_ context.Context, tx core.App, claims oauth.SubjectClaims) (*core.Record, error) {
				return tx.FindAuthRecordByEmail("users", claims.Email)
			},
		},
	})
	doForm(t, hFresh, "/oauth/token", url.Values{
		"grant_type": {oauth.GrantTypeJWTBearer},
		"assertion":  {idp.signES256(t, oauth.IDJAGTokenType, baseClaims("jti-disc-mismatch"))},
		"client_id":  {cimdWithGrantID},
	}, nil, http.StatusBadRequest)
	idp.overrideIss.Store("")

	// aud == token_endpoint instead of issuer
	badAud := baseClaims("jti-aud")
	badAud["aud"] = appURL + "/oauth/token"
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, badAud), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Lifetime > 300s
	longLife := baseClaims("jti-long")
	longLife["exp"] = now.Add(301 * time.Second).Unix()
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, longLife), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Expired
	expired := baseClaims("jti-exp")
	expired["iat"] = now.Add(-120 * time.Second).Unix()
	expired["exp"] = now.Add(-60 * time.Second).Unix()
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, expired), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Future nbf
	futureNbf := baseClaims("jti-nbf")
	futureNbf["nbf"] = now.Add(120 * time.Second).Unix()
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, futureNbf), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Mismatched resource
	badRes := baseClaims("jti-res")
	badRes["resource"] = "https://other.example/mcp"
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, badRes), cimdWithGrantID, "", "", http.StatusBadRequest)

	// Client without jwt-bearer grant_type
	noGrant := baseClaims("jti-nogrant")
	noGrant["client_id"] = cimdClientID
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, noGrant), cimdClientID, "", "", http.StatusBadRequest)

	// Client declaring private_key_jwt, which the server never checks, cannot use jwt-bearer
	pkjClientID := idp.issuer() + "/oauth/cimd-private-key-jwt.json"
	pkjClaims := baseClaims("jti-pkj")
	pkjClaims["client_id"] = pkjClientID
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, pkjClaims), pkjClientID, "", "", http.StatusBadRequest)

	// Mismatched calling client_id
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, baseClaims("jti-clicm")), "claude-connector", "", "", http.StatusBadRequest)

	// DCR client rejected
	dcrResp, _ := doJSONReq(t, h, http.MethodPost, "/oauth/register", "", map[string]any{
		"redirect_uris": []string{"https://dcr.example/cb"},
	}, http.StatusCreated)
	dcrID := dcrResp["client_id"].(string)
	dcrClaims := baseClaims("jti-dcr")
	dcrClaims["client_id"] = dcrID
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, dcrClaims), dcrID, "", "", http.StatusBadRequest)

	// Scope exceeding bounds and ema_issuer:manage forbidden
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, baseClaims("jti-sc-admin")), cimdWithGrantID, "admin:only", "", http.StatusBadRequest)
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, baseClaims("jti-sc-ema")), cimdWithGrantID, "ema_issuer:manage", "", http.StatusBadRequest)

	// Non-member subject rejected without auto-provisioning
	nonMember := baseClaims("jti-nonmember")
	nonMember["email"] = "outsider@othercorp.example"
	exchangeIDJAG(idp.signES256(t, oauth.IDJAGTokenType, nonMember), cimdWithGrantID, "", "", http.StatusBadRequest)
	if n, _ := app.CountRecords("users"); n != 1 {
		t.Fatalf("expected zero cross-tenant auto-provisioned users, got count=%d", n)
	}
}

func slicesContainsAny(raw any, target string) bool {
	arr, _ := raw.([]any)
	for _, item := range arr {
		if item == target {
			return true
		}
	}
	return false
}
