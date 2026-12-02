package oauth

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketbase/pocketbase/tools/types"
)

// ErrInvalidToken indicates an absent, expired, revoked, or resource-mismatched bearer token.
var ErrInvalidToken = errors.New("invalid or expired bearer token")

type tokenInfoContextKey struct{}

// TokenInfoFromContext retrieves the authenticated TokenInfo attached by ProtectedMiddleware.
func TokenInfoFromContext(ctx context.Context) *TokenInfo {
	if ctx == nil {
		return nil
	}
	info, _ := ctx.Value(tokenInfoContextKey{}).(*TokenInfo)
	return info
}

// ContextWithTokenInfo returns a child context carrying info.
func ContextWithTokenInfo(ctx context.Context, info *TokenInfo) context.Context {
	return context.WithValue(ctx, tokenInfoContextKey{}, info)
}

// InsufficientScopeError is returned by RequireScopes when the caller lacks required scopes.
type InsufficientScopeError struct {
	RequiredScopes []string
}

func (e *InsufficientScopeError) Error() string {
	return fmt.Sprintf("missing required scope(s): %s", strings.Join(e.RequiredScopes, " "))
}

// RequireScopes verifies that the TokenInfo in ctx holds every scope in scopes.
func RequireScopes(ctx context.Context, scopes ...string) error {
	info := TokenInfoFromContext(ctx)
	if info == nil || !info.HasAllScopes(scopes...) {
		return &InsufficientScopeError{RequiredScopes: slices.Clone(scopes)}
	}
	return nil
}

// ConsentPageHeaders returns PocketBase router middleware setting anti-framing and no-store
// cache headers on browser consent pages.
func ConsentPageHeaders() func(e *core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		h := e.Response.Header()
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", "frame-ancestors 'none'")
		h.Set("Cache-Control", "no-store")
		h.Set("Pragma", "no-cache")
		h.Set("X-Robots-Tag", "noindex, nofollow")
		return e.Next()
	}
}

// IsLoopbackPublicURL reports whether rawURL points to localhost, 127.0.0.1, or ::1.
func IsLoopbackPublicURL(rawURL string) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return false
	}
	return isLoopbackHostname(u.Hostname())
}

// IsLoopbackPublicURL reports whether this server's configured Issuer is a loopback address.
func (s *Server) IsLoopbackPublicURL() bool {
	return IsLoopbackPublicURL(s.Issuer())
}

// WWWAuthenticateHeader builds an RFC 6750 / RFC 9728 Bearer challenge header value.
func WWWAuthenticateHeader(resourceMetadataURL string, scopes []string, errCode, errDesc string) string {
	var parts []string
	if resourceMetadataURL != "" {
		parts = append(parts, `resource_metadata="`+escapeAuthParam(resourceMetadataURL)+`"`)
	}
	if len(scopes) > 0 {
		parts = append(parts, `scope="`+escapeAuthParam(strings.Join(scopes, " "))+`"`)
	}
	if errCode != "" {
		parts = append(parts, `error="`+escapeAuthParam(errCode)+`"`)
	}
	if errDesc != "" {
		parts = append(parts, `error_description="`+escapeAuthParam(errDesc)+`"`)
	}
	if len(parts) == 0 {
		return "Bearer"
	}
	return "Bearer " + strings.Join(parts, ", ")
}

func escapeAuthParam(v string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\r", "", "\n", "")
	return r.Replace(v)
}

// ProtectedOption customizes ProtectedMiddleware and MountProtectedHTTP behavior.
type ProtectedOption func(*protectedConfig)

type protectedConfig struct {
	resourceMetadataPath string
	requiredScopes       []string
	allowedOrigins       []string
	rateLimitPerMin      int
	allowNonPOST         bool
}

// WithResourceMetadataPath overrides the path used in WWW-Authenticate resource_metadata URLs.
func WithResourceMetadataPath(path string) ProtectedOption {
	return func(c *protectedConfig) {
		c.resourceMetadataPath = path
	}
}

// WithRequiredScopes requires the bearer token to carry all specified scopes, returning
// 403 Forbidden with WWW-Authenticate error="insufficient_scope" otherwise.
func WithRequiredScopes(scopes ...string) ProtectedOption {
	return func(c *protectedConfig) {
		c.requiredScopes = slices.Clone(scopes)
	}
}

// WithAllowedOrigins overrides the exact Origin allowlist (defaulting to the server's Issuer).
func WithAllowedOrigins(origins ...string) ProtectedOption {
	return func(c *protectedConfig) {
		c.allowedOrigins = slices.Clone(origins)
	}
}

// WithRateLimit sets the per-grant per-minute request allowance (default 600).
// Negative values disable the per-grant rate limit.
func WithRateLimit(perMinute int) ProtectedOption {
	return func(c *protectedConfig) {
		c.rateLimitPerMin = perMinute
	}
}

// WithAllowNonPOST permits GET and DELETE requests with a valid bearer token instead of
// responding with 405 Method Not Allowed (Allow: POST).
func WithAllowNonPOST(allow bool) ProtectedOption {
	return func(c *protectedConfig) {
		c.allowNonPOST = allow
	}
}

func (s *Server) buildProtectedConfig(defaultPath string, opts ...ProtectedOption) protectedConfig {
	cfg := protectedConfig{
		resourceMetadataPath: cmp.Or(defaultPath, s.resourcePath),
		rateLimitPerMin:      600,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return cfg
}

// HasActiveGrant reports whether tokenID is an unrevoked OAuth grant belonging to userID.
func (s *Server) HasActiveGrant(userID, tokenID string) bool {
	userID = strings.TrimSpace(userID)
	tokenID = strings.TrimSpace(tokenID)
	if s == nil || s.app == nil || userID == "" || tokenID == "" {
		return false
	}
	rec, err := s.app.FindFirstRecordByData(s.collections.Tokens, "token_id", tokenID)
	return err == nil && rec != nil && !rec.GetBool("revoked") && rec.GetString("user") == userID
}

// VerifyAccessToken validates an opaque access token issued by this Server, checking hash match,
// revocation, expiration, RFC 8707 resource binding, and active user authorization.
func (s *Server) VerifyAccessToken(ctx context.Context, token string, _ *http.Request) (*TokenInfo, error) {
	token = strings.TrimSpace(token)
	if !strings.HasPrefix(token, s.tokenPrefix+"at_") {
		return nil, ErrInvalidToken
	}

	h := sha256Hex(token)
	rec, err := s.app.FindFirstRecordByData(s.collections.Tokens, "access_token_hash", h)
	if err != nil || rec == nil {
		return nil, ErrInvalidToken
	}
	if rec.GetBool("revoked") {
		return nil, fmt.Errorf("%w: token revoked", ErrInvalidToken)
	}
	exp := rec.GetDateTime("access_expires").Time().UTC()
	now := types.NowDateTime()
	if exp.IsZero() || now.Time().After(exp) {
		return nil, fmt.Errorf("%w: token expired", ErrInvalidToken)
	}

	boundResource := strings.TrimSpace(rec.GetString("resource"))
	candidates := append(s.ResourceURLs(), s.Issuer())
	if !slices.ContainsFunc(candidates, func(candidate string) bool {
		return matchesResourceCandidate(boundResource, candidate)
	}) {
		return nil, fmt.Errorf("%w: token audience mismatch", ErrInvalidToken)
	}

	userID := strings.TrimSpace(rec.GetString("user"))
	if userID == "" {
		return nil, ErrInvalidToken
	}
	userRec, err := s.app.FindRecordById(s.collections.Users, userID)
	if err != nil || !s.isAuthorizedUser(userRec) {
		return nil, ErrInvalidToken
	}

	lastUsed := rec.GetDateTime("last_used_at")
	if lastUsed.IsZero() || now.Time().Sub(lastUsed.Time()) >= time.Minute {
		s.mu.Lock()
		_, _ = s.app.DB().Update(
			s.collections.Tokens,
			dbx.Params{"last_used_at": now},
			dbx.HashExp{"id": rec.Id, "last_used_at": lastUsed, "access_token_hash": h, "revoked": false},
		).Execute()
		s.mu.Unlock()
	}

	var scopes []string
	_ = rec.UnmarshalJSONField("scopes", &scopes)

	return &TokenInfo{
		UserID:     userID,
		User:       userRec,
		Scopes:     scopes,
		Expiration: exp,
		TokenID:    rec.GetString("token_id"),
		ClientID:   rec.GetString("client_id"),
		ClientName: rec.GetString("client_name"),
		Resource:   boundResource,
		Extra: map[string]any{
			"token_type":  "oauth",
			"token_id":    rec.GetString("token_id"),
			"client_id":   rec.GetString("client_id"),
			"client_name": rec.GetString("client_name"),
			"resource":    boundResource,
			"user_email":  userRec.Email(),
			"user_name":   userRec.GetString("name"),
		},
	}, nil
}

// VerifyBearerToken verifies an OAuth access token or delegates to Config.ExtraTokenVerifier.
// Refresh tokens and authorization codes are always rejected as bearer tokens.
func (s *Server) VerifyBearerToken(ctx context.Context, token string, req *http.Request) (*TokenInfo, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return nil, ErrInvalidToken
	}
	if strings.HasPrefix(token, s.tokenPrefix+"at_") {
		return s.VerifyAccessToken(ctx, token, req)
	}
	if strings.HasPrefix(token, s.tokenPrefix+"rt_") || strings.HasPrefix(token, s.tokenPrefix+"ac_") {
		return nil, fmt.Errorf("%w: non-access token rejected", ErrInvalidToken)
	}
	if s.cfg.ExtraTokenVerifier != nil {
		return s.cfg.ExtraTokenVerifier(ctx, token, req)
	}
	return nil, ErrInvalidToken
}

// ProtectedMiddleware wraps handler with Origin/Host checks, POST Accept normalization,
// Bearer authentication before method rejection, required scope enforcement, and per-grant rate limiting.
func (s *Server) ProtectedMiddleware(handler http.Handler, opts ...ProtectedOption) http.Handler {
	cfg := s.buildProtectedConfig(s.resourcePath, opts...)
	return s.protectedMiddleware(handler, cfg)
}

func (s *Server) protectedMiddleware(handler http.Handler, cfg protectedConfig) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.isAllowedOrigin(r.Header.Values("Origin"), cfg.allowedOrigins) {
			writeJSONError(w, http.StatusForbidden, "forbidden_origin", "Origin is not permitted for this endpoint.")
			return
		}
		if !s.isAllowedHost(r.Host) {
			writeJSONError(w, http.StatusForbidden, "forbidden_host", "Host header does not match this server.")
			return
		}
		if r.Method == http.MethodPost {
			r = r.Clone(r.Context())
			normalizePOSTAccept(r.Header)
		}

		token, hasToken := extractBearerToken(r.Header.Get("Authorization"))
		info, err := s.VerifyBearerToken(r.Context(), token, r)
		if err != nil || info == nil {
			errCode := ""
			if hasToken {
				errCode = "invalid_token"
			}
			metaURL := s.ProtectedResourceMetadataURLForPath(cfg.resourceMetadataPath)
			w.Header().Set("WWW-Authenticate", WWWAuthenticateHeader(metaURL, cfg.requiredScopes, errCode, ""))
			writeJSONError(w, http.StatusUnauthorized, "unauthorized", "Valid OAuth bearer token required.")
			return
		}

		if len(cfg.requiredScopes) > 0 && !info.HasAllScopes(cfg.requiredScopes...) {
			metaURL := s.ProtectedResourceMetadataURLForPath(cfg.resourceMetadataPath)
			w.Header().Set("WWW-Authenticate", WWWAuthenticateHeader(metaURL, cfg.requiredScopes, "insufficient_scope", "Additional OAuth scopes are required."))
			writeJSONError(w, http.StatusForbidden, "insufficient_scope", "Token does not carry the required scopes.")
			return
		}

		if cfg.rateLimitPerMin > 0 {
			rateKey := "mcp:" + cmp.Or(info.TokenID, info.UserID)
			if !s.spend(rateKey, cfg.rateLimitPerMin) {
				w.Header().Set("Retry-After", "60")
				writeJSONError(w, http.StatusTooManyRequests, "rate_limit_exceeded", "Too many requests for this token grant. Try again shortly.")
				return
			}
		}

		if !cfg.allowNonPOST && r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeJSONError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Use POST for stateless HTTP MCP requests.")
			return
		}

		req := r.WithContext(ContextWithTokenInfo(r.Context(), info))
		handler.ServeHTTP(w, req)
	})
}

// MountProtectedHTTP mounts handler on POST, GET, and DELETE at path through ProtectedMiddleware,
// propagating authenticated PocketBase user records onto e.Auth.
func (s *Server) MountProtectedHTTP(r *router.Router[*core.RequestEvent], path string, handler http.Handler, opts ...ProtectedOption) {
	normPath := normalizePath(path, s.resourcePath)
	allOpts := append([]ProtectedOption{WithResourceMetadataPath(normPath)}, opts...)
	cfg := s.buildProtectedConfig(normPath, allOpts...)

	pbHandler := func(e *core.RequestEvent) error {
		bridge := http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if info := TokenInfoFromContext(req.Context()); info != nil && info.User != nil {
				e.Auth = info.User
			}
			e.Request = req
			handler.ServeHTTP(w, req)
		})
		s.protectedMiddleware(bridge, cfg).ServeHTTP(e.Response, e.Request)
		return nil
	}

	r.POST(normPath, pbHandler)
	r.GET(normPath, pbHandler)
	r.DELETE(normPath, pbHandler)
}

func (s *Server) isAllowedOrigin(origins, customAllowed []string) bool {
	if len(origins) == 0 {
		return true
	}
	if len(origins) > 1 {
		return false
	}
	origin := strings.TrimSpace(origins[0])
	if origin == "" || strings.EqualFold(origin, "null") {
		return false
	}
	allowed := customAllowed
	if len(allowed) == 0 {
		if pub, err := url.Parse(s.Issuer()); err == nil && pub.Scheme != "" && pub.Host != "" {
			allowed = []string{strings.ToLower(pub.Scheme) + "://" + strings.ToLower(pub.Host)}
		}
	}
	normOrigin := canonicalOrigin(origin)
	if normOrigin == "" {
		return false
	}
	for _, candidate := range allowed {
		if cand := canonicalOrigin(candidate); cand != "" && normOrigin == cand {
			return true
		}
	}
	return false
}

func canonicalOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	return scheme + "://" + canonicalHostPort(scheme, u.Host)
}

func (s *Server) isAllowedHost(reqHost string) bool {
	reqHost = strings.TrimSpace(reqHost)
	if reqHost == "" {
		return false
	}
	pub, err := url.Parse(s.Issuer())
	if err != nil || pub.Host == "" {
		return false
	}
	if s.IsLoopbackPublicURL() {
		hostOnly := splitHostNoPort(reqHost)
		return isLoopbackHostname(hostOnly)
	}
	return canonicalHostPort(pub.Scheme, reqHost) == canonicalHostPort(pub.Scheme, pub.Host)
}

func splitHostNoPort(hostPort string) string {
	if h, _, err := net.SplitHostPort(hostPort); err == nil {
		return h
	}
	return strings.Trim(hostPort, "[]")
}

func canonicalHostPort(scheme, hostPort string) string {
	lower := strings.ToLower(strings.TrimSpace(hostPort))
	if h, p, err := net.SplitHostPort(lower); err == nil {
		if (strings.EqualFold(scheme, "https") && p == "443") || (strings.EqualFold(scheme, "http") && p == "80") {
			return h
		}
		return net.JoinHostPort(h, p)
	}
	return strings.Trim(lower, "[]")
}

func normalizePOSTAccept(h http.Header) {
	values := h.Values("Accept")
	joined := strings.TrimSpace(strings.Join(values, ", "))
	if joined == "" {
		h.Set("Accept", "application/json, text/event-stream")
		return
	}
	lower := strings.ToLower(joined)
	hasJSON := strings.Contains(lower, "application/json")
	hasSSE := strings.Contains(lower, "text/event-stream")
	if hasJSON && hasSSE {
		return
	}
	var add []string
	if !hasJSON {
		add = append(add, "application/json")
	}
	if !hasSSE {
		add = append(add, "text/event-stream")
	}
	if joined == "*/*" {
		h.Set("Accept", strings.Join(add, ", ")+", */*")
		return
	}
	h.Set("Accept", joined+", "+strings.Join(add, ", "))
}

func extractBearerToken(headerVal string) (string, bool) {
	trimmed := strings.TrimSpace(headerVal)
	if len(trimmed) < len("bearer ") || !strings.EqualFold(trimmed[:len("bearer ")], "bearer ") {
		return "", false
	}
	tok := strings.TrimSpace(trimmed[len("bearer "):])
	return tok, tok != ""
}

func writeJSONError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"error":             code,
		"error_description": message,
	})
}
