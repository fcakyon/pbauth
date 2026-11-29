// Package mockidp provides an in-process httptest OAuth2/OIDC Identity Provider
// simulating Google, Microsoft (MSA + Entra ID + unverified spoof), GitHub,
// Sign in with Apple (ES256 id_token, /apple/keys JWKS, Hide My Email, .p8 secret checks),
// Hugging Face (oidc), and ChatGPT (oidc2 with RS256 id_token, /chatgpt/userinfo, /chatgpt/keys).
package mockidp

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/auth"
)

// User describes a simulated identity returned by mockidp when exchanging an authorization code.
type User struct {
	Provider      string
	Subject       string
	Email         string
	EmailVerified *bool
	Name          string
	Username      string
	Picture       string

	// MicrosoftKind selects the Microsoft email claim shape:
	//   - "msa": personal account (verified_primary_email in id_token)
	//   - "entra": Entra ID verified account (email + xms_edov=true in id_token)
	//   - "entra_spoof": unverified spoof attempt (email + xms_edov=false in id_token, decoy mail in /me)
	//   - "": defaults to verified_primary_email
	MicrosoftKind string

	// HideMyEmail marks Apple identities with is_private_email=true and defaults
	// empty emails to <subject>@privaterelay.appleid.com.
	HideMyEmail bool
}

// Server wraps an httptest.Server implementing all 6 social provider protocols.
type Server struct {
	*httptest.Server

	mu                sync.RWMutex
	users             map[string]User
	appleKey          *ecdsa.PrivateKey
	appleKeyID        string
	chatgptKey        *rsa.PrivateKey
	chatgptKeyID      string
	appleSecretPubKey *ecdsa.PublicKey
	appleTeamID       string
	appleSecretKeyID  string
	appleClientID     string
}

// New starts a mockidp server and registers t.Cleanup(s.Close).
func New(t *testing.T) *Server {
	appleKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("mockidp: generate apple EC key: %v", err)
	}
	chatgptKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("mockidp: generate chatgpt RSA key: %v", err)
	}

	s := &Server{
		users:        make(map[string]User),
		appleKey:     appleKey,
		appleKeyID:   "mock-apple-es256",
		chatgptKey:   chatgptKey,
		chatgptKeyID: "mock-chatgpt-rs256",
	}

	mux := http.NewServeMux()
	// Google
	mux.HandleFunc("GET /google/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /google/token", s.handleGoogleToken)
	mux.HandleFunc("GET /google/userinfo", s.handleGoogleUserInfo)
	// Microsoft
	mux.HandleFunc("GET /microsoft/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /microsoft/token", s.handleMicrosoftToken)
	mux.HandleFunc("GET /microsoft/me", s.handleMicrosoftMe)
	// GitHub
	mux.HandleFunc("GET /github/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /github/token", s.handleGitHubToken)
	mux.HandleFunc("GET /github/user", s.handleGitHubUser)
	mux.HandleFunc("GET /github/user/emails", s.handleGitHubEmails)
	mux.HandleFunc("GET /user/emails", s.handleGitHubEmails)
	// Apple
	mux.HandleFunc("GET /apple/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /apple/token", s.handleAppleToken)
	mux.HandleFunc("GET /apple/keys", s.handleAppleKeys)
	// Hugging Face (oidc)
	mux.HandleFunc("GET /huggingface/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /huggingface/token", s.handleOIDCToken)
	mux.HandleFunc("GET /huggingface/userinfo", s.handleHuggingFaceUserInfo)
	// ChatGPT (oidc2)
	mux.HandleFunc("GET /chatgpt/authorize", s.handleAuthorize)
	mux.HandleFunc("POST /chatgpt/token", s.handleChatGPTToken)
	mux.HandleFunc("GET /chatgpt/userinfo", s.handleChatGPTUserInfo)
	mux.HandleFunc("GET /chatgpt/keys", s.handleChatGPTKeys)

	s.Server = httptest.NewServer(mux)
	if t != nil {
		t.Helper()
		t.Cleanup(s.Close)
	}
	return s
}

// Register binds an authorization code (which is also echoed as the access_token) to a simulated user.
func (s *Server) Register(code string, user User) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.users[code] = user
}

// RequireAppleSecret enforces ES256 .p8 JWT verification on POST /apple/token.
func (s *Server) RequireAppleSecret(teamID, keyID, clientID, privateKeyPEM string) error {
	normalized := strings.ReplaceAll(strings.TrimSpace(privateKeyPEM), `\n`, "\n")
	ecKey, err := jwt.ParseECPrivateKeyFromPEM([]byte(normalized))
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.appleSecretPubKey = &ecKey.PublicKey
	s.appleTeamID = strings.TrimSpace(teamID)
	s.appleSecretKeyID = strings.TrimSpace(keyID)
	s.appleClientID = strings.TrimSpace(clientID)
	return nil
}

// Providers returns PocketBase OAuth2ProviderConfig entries for all 6 providers wired to this mock server.
func (s *Server) Providers() []core.OAuth2ProviderConfig {
	return []core.OAuth2ProviderConfig{
		s.GoogleConfig("mock-google-client", "mock-google-secret"),
		s.MicrosoftConfig("mock-microsoft-client", "mock-microsoft-secret"),
		s.GitHubConfig("mock-github-client", "mock-github-secret"),
		s.AppleConfig("mock-apple-client", "mock-apple-secret"),
		s.HuggingFaceConfig("mock-hf-client", "mock-hf-secret"),
		s.ChatGPTConfig("mock-chatgpt-client", "mock-chatgpt-secret"),
	}
}

// GoogleConfig returns a Google OAuth2ProviderConfig pointing at this mock server.
func (s *Server) GoogleConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameGoogle,
		ClientId:     clientID,
		ClientSecret: clientSecret,
		AuthURL:      s.URL + "/google/authorize",
		TokenURL:     s.URL + "/google/token",
		UserInfoURL:  s.URL + "/google/userinfo",
	}
}

// MicrosoftConfig returns a Microsoft OAuth2ProviderConfig with nOAuth-safe idTokenEmailClaim.
func (s *Server) MicrosoftConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameMicrosoft,
		ClientId:     clientID,
		ClientSecret: clientSecret,
		AuthURL:      s.URL + "/microsoft/authorize",
		TokenURL:     s.URL + "/microsoft/token",
		UserInfoURL:  s.URL + "/microsoft/me",
		Extra:        map[string]any{"idTokenEmailClaim": "any_verified"},
	}
}

// GitHubConfig returns a GitHub OAuth2ProviderConfig pointing at this mock server.
func (s *Server) GitHubConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameGithub,
		ClientId:     clientID,
		ClientSecret: clientSecret,
		AuthURL:      s.URL + "/github/authorize",
		TokenURL:     s.URL + "/github/token",
		UserInfoURL:  s.URL + "/github/user",
	}
}

// AppleConfig returns an Apple OAuth2ProviderConfig wired to /apple/token and /apple/keys.
func (s *Server) AppleConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameApple,
		ClientId:     clientID,
		ClientSecret: clientSecret,
		AuthURL:      s.URL + "/apple/authorize",
		TokenURL:     s.URL + "/apple/token",
		Extra:        map[string]any{"jwksURL": s.URL + "/apple/keys"},
	}
}

// HuggingFaceConfig returns an oidc OAuth2ProviderConfig wired to /huggingface/*.
func (s *Server) HuggingFaceConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameOIDC,
		ClientId:     clientID,
		ClientSecret: clientSecret,
		DisplayName:  "Hugging Face",
		AuthURL:      s.URL + "/huggingface/authorize",
		TokenURL:     s.URL + "/huggingface/token",
		UserInfoURL:  s.URL + "/huggingface/userinfo",
		Extra:        map[string]any{"issuers": []string{"https://huggingface.co"}},
	}
}

// ChatGPTConfig returns an oidc2 OAuth2ProviderConfig wired to /chatgpt/userinfo and /chatgpt/keys.
func (s *Server) ChatGPTConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	return core.OAuth2ProviderConfig{
		Name:         auth.NameOIDC + "2",
		ClientId:     clientID,
		ClientSecret: clientSecret,
		DisplayName:  "ChatGPT",
		AuthURL:      s.URL + "/chatgpt/authorize",
		TokenURL:     s.URL + "/chatgpt/token",
		UserInfoURL:  s.URL + "/chatgpt/userinfo",
		Extra: map[string]any{
			"issuers": []string{"https://auth.openai.com"},
			"jwksURL": s.URL + "/chatgpt/keys",
		},
	}
}

// ChatGPTIDTokenConfig returns an oidc2 config with UserInfoURL cleared so PocketBase
// verifies the RS256 id_token directly against /chatgpt/keys.
func (s *Server) ChatGPTIDTokenConfig(clientID, clientSecret string) core.OAuth2ProviderConfig {
	cfg := s.ChatGPTConfig(clientID, clientSecret)
	cfg.UserInfoURL = ""
	return cfg
}

func (s *Server) lookup(code string) User {
	s.mu.RLock()
	u, ok := s.users[code]
	s.mu.RUnlock()

	if !ok {
		u = User{Subject: code}
	}
	if u.Subject == "" {
		u.Subject = code
	}
	if u.Email == "" {
		if u.HideMyEmail {
			u.Email = u.Subject + "@privaterelay.appleid.com"
		} else {
			u.Email = u.Subject + "@example.com"
		}
	}
	if u.Name == "" {
		u.Name = u.Subject
	}
	if u.Username == "" {
		u.Username = u.Subject
	}
	return u
}

func isEmailVerified(u User) bool {
	if u.EmailVerified == nil {
		return true
	}
	return *u.EmailVerified
}

func readClientCredentials(r *http.Request) (clientID, clientSecret string) {
	if id, secret, ok := r.BasicAuth(); ok {
		if unescapedID, err := url.QueryUnescape(id); err == nil {
			id = unescapedID
		}
		if unescapedSecret, err := url.QueryUnescape(secret); err == nil {
			secret = unescapedSecret
		}
		return id, secret
	}
	return r.FormValue("client_id"), r.FormValue("client_secret")
}

func bearerCode(r *http.Request) string {
	return strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
}

func (s *Server) handleAuthorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	redirectURI := q.Get("redirect_uri")
	if redirectURI == "" {
		http.Error(w, "missing redirect_uri", http.StatusBadRequest)
		return
	}
	code := q.Get("code")
	if code == "" {
		code = "mock-code"
	}
	target, err := url.Parse(redirectURI)
	if err != nil {
		http.Error(w, "invalid redirect_uri", http.StatusBadRequest)
		return
	}
	params := target.Query()
	params.Set("code", code)
	if state := q.Get("state"); state != "" {
		params.Set("state", state)
	}
	target.RawQuery = params.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

func (s *Server) handleGoogleToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": r.Form.Get("code"),
		"token_type":   "Bearer",
		"expires_in":   3600,
	})
}

func (s *Server) handleGoogleUserInfo(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"sub":            u.Subject,
		"name":           u.Name,
		"picture":        u.Picture,
		"email":          u.Email,
		"email_verified": isEmailVerified(u),
	})
}

func (s *Server) handleMicrosoftToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	code := r.Form.Get("code")
	u := s.lookup(code)
	clientID, _ := readClientCredentials(r)

	now := time.Now().UTC()
	claims := jwt.MapClaims{
		"iss": "https://login.microsoftonline.com/common/v2.0",
		"aud": clientID,
		"sub": u.Subject,
		"iat": now.Unix(),
		"exp": now.Add(time.Hour).Unix(),
	}

	switch u.MicrosoftKind {
	case "entra":
		claims["email"] = u.Email
		claims["xms_edov"] = true
	case "entra_spoof":
		claims["email"] = u.Email
		claims["xms_edov"] = false
	default: // "msa" or default
		claims["verified_primary_email"] = u.Email
	}

	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte("mock-microsoft-id-token-key"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": code,
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     tok,
	})
}

func (s *Server) handleMicrosoftMe(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	graphMail := ""
	if u.MicrosoftKind == "entra_spoof" {
		// Decoy unverified Graph mail to confirm PocketBase ignores it when idTokenEmailClaim="any_verified".
		graphMail = u.Email
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":          u.Subject,
		"displayName": u.Name,
		"mail":        graphMail,
	})
}

func (s *Server) handleGitHubToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": r.Form.Get("code"),
		"token_type":   "Bearer",
	})
}

func (s *Server) handleGitHubUser(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	idNum, err := strconv.ParseInt(u.Subject, 10, 64)
	if err != nil {
		h := fnv.New64a()
		_, _ = h.Write([]byte(u.Subject))
		idNum = int64(h.Sum64()&0x7fffffffffffffff) + 1
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":         idNum,
		"login":      u.Username,
		"name":       u.Name,
		"avatar_url": u.Picture,
	})
}

func (s *Server) handleGitHubEmails(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	writeJSON(w, http.StatusOK, []map[string]any{
		{"email": "secondary-" + u.Email, "verified": true, "primary": false},
		{"email": u.Email, "verified": isEmailVerified(u), "primary": true},
	})
}

func (s *Server) handleAppleToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	clientID, clientSecret := readClientCredentials(r)
	if err := s.validateAppleSecret(clientID, clientSecret); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client", "error_description": err.Error()})
		return
	}

	code := r.Form.Get("code")
	u := s.lookup(code)
	now := time.Now().UTC()
	claims := jwt.MapClaims{
		"iss":              "https://appleid.apple.com",
		"aud":              clientID,
		"sub":              u.Subject,
		"email":            u.Email,
		"email_verified":   isEmailVerified(u),
		"is_private_email": u.HideMyEmail,
		"iat":              now.Unix(),
		"exp":              now.Add(time.Hour).Unix(),
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	tok.Header["kid"] = s.appleKeyID
	signed, err := tok.SignedString(s.appleKey)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": code,
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     signed,
	})
}

func (s *Server) validateAppleSecret(clientID, clientSecret string) error {
	if strings.TrimSpace(clientSecret) == "" {
		return errors.New("missing client_secret")
	}

	s.mu.RLock()
	pub := s.appleSecretPubKey
	teamID := s.appleTeamID
	keyID := s.appleSecretKeyID
	expectedClient := s.appleClientID
	s.mu.RUnlock()

	if pub == nil {
		return nil
	}

	parsed, err := jwt.Parse(clientSecret, func(t *jwt.Token) (any, error) {
		return pub, nil
	}, jwt.WithValidMethods([]string{"ES256"}), jwt.WithAudience("https://appleid.apple.com"), jwt.WithExpirationRequired())
	if err != nil || !parsed.Valid {
		return fmt.Errorf("invalid apple ES256 client_secret: %w", err)
	}
	if keyID != "" && parsed.Header["kid"] != keyID {
		return fmt.Errorf("unexpected kid %v", parsed.Header["kid"])
	}
	claims, ok := parsed.Claims.(jwt.MapClaims)
	if !ok {
		return errors.New("invalid claims")
	}
	if teamID != "" && claims["iss"] != teamID {
		return fmt.Errorf("unexpected iss %v", claims["iss"])
	}
	sub, _ := claims["sub"].(string)
	if sub == "" || (expectedClient != "" && sub != expectedClient) || (clientID != "" && sub != clientID) {
		return fmt.Errorf("unexpected sub %q", sub)
	}
	return nil
}

func (s *Server) handleAppleKeys(w http.ResponseWriter, _ *http.Request) {
	pub := s.appleKey.PublicKey
	coordLen := (pub.Curve.Params().BitSize + 7) / 8
	pad := func(v *big.Int) string {
		b := make([]byte, coordLen)
		raw := v.Bytes()
		copy(b[coordLen-len(raw):], raw)
		return base64.RawURLEncoding.EncodeToString(b)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"keys": []map[string]any{
			{
				"kty": "EC",
				"use": "sig",
				"alg": "ES256",
				"kid": s.appleKeyID,
				"crv": "P-256",
				"x":   pad(pub.X),
				"y":   pad(pub.Y),
			},
		},
	})
}

func (s *Server) handleOIDCToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": r.Form.Get("code"),
		"token_type":   "Bearer",
		"expires_in":   3600,
	})
}

func (s *Server) handleHuggingFaceUserInfo(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"sub":                u.Subject,
		"name":               u.Name,
		"preferred_username": u.Username,
		"picture":            u.Picture,
		"email":              u.Email,
		"email_verified":     isEmailVerified(u),
	})
}

func (s *Server) handleChatGPTToken(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	code := r.Form.Get("code")
	u := s.lookup(code)
	clientID, _ := readClientCredentials(r)

	now := time.Now().UTC()
	claims := jwt.MapClaims{
		"iss":                "https://auth.openai.com",
		"aud":                clientID,
		"sub":                u.Subject,
		"name":               u.Name,
		"preferred_username": u.Username,
		"picture":            u.Picture,
		"email":              u.Email,
		"email_verified":     isEmailVerified(u),
		"iat":                now.Unix(),
		"exp":                now.Add(time.Hour).Unix(),
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = s.chatgptKeyID
	signed, err := tok.SignedString(s.chatgptKey)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": code,
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     signed,
	})
}

func (s *Server) handleChatGPTUserInfo(w http.ResponseWriter, r *http.Request) {
	u := s.lookup(bearerCode(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"sub":                u.Subject,
		"name":               u.Name,
		"preferred_username": u.Username,
		"picture":            u.Picture,
		"email":              u.Email,
		"email_verified":     isEmailVerified(u),
	})
}

func (s *Server) handleChatGPTKeys(w http.ResponseWriter, _ *http.Request) {
	pub := s.chatgptKey.PublicKey
	eBytes := big.NewInt(int64(pub.E)).Bytes()
	writeJSON(w, http.StatusOK, map[string]any{
		"keys": []map[string]any{
			{
				"kty": "RSA",
				"use": "sig",
				"alg": "RS256",
				"kid": s.chatgptKeyID,
				"n":   base64.RawURLEncoding.EncodeToString(pub.N.Bytes()),
				"e":   base64.RawURLEncoding.EncodeToString(eBytes),
			},
		},
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
