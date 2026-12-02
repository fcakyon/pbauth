package oauth

import (
	"bytes"
	"cmp"
	"context"
	"crypto"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
)

const (
	defaultMaxAssertionLifetime = 300 * time.Second
	defaultClockSkew            = 30 * time.Second
	defaultJWKSCacheTTL         = 15 * time.Minute
	maxAssertionBytes           = 16 * 1024
	minJWKForcedRefreshInterval = 10 * time.Second
)

type cachedJWKS struct {
	jwksURI     string
	fetchedAt   time.Time
	lastRefresh time.Time
	keysByKid   map[string]jwkEntry
	singleKey   *jwkEntry
}

type jwkEntry struct {
	kty string
	alg string
	use string
	pub crypto.PublicKey
}

type oidcDiscoveryDoc struct {
	Issuer  string `json:"issuer"`
	JWKSURI string `json:"jwks_uri"`
}

type jwkSetDoc struct {
	Keys []jwkRaw `json:"keys"`
}

type jwkRaw struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`
	E   string `json:"e"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

// handleJWTBearerGrant enforces SEP-990 ID-JAG verification in strict order:
// 1. header typ == "oauth-id-jag+jwt"
// 2. asymmetric alg in {"ES256", "RS256"}
// 3. exact trusted issuer lookup
// 4. SSRF-safe OIDC discovery (with RFC 8414 fallback) verifying metadata.issuer == iss
// 5. SSRF-safe jwks_uri fetch with (iss, kid) caching and signature verification
// 6. exp, iat (<= 300s lifetime), nbf, aud == issuer, and resource validation
// 7. calling client_id == assertion client_id + CIMD grant_types check (no DCR)
// 8. scope bounding
// 9. (iss, jti) replay prevention until exp
// 10. existing member resolution without cross-tenant auto-provisioning
func (s *Server) handleJWTBearerGrant(r *core.RequestEvent) error {
	ctx := r.Request.Context()
	ent := s.cfg.EnterpriseAuth
	if ent == nil || ent.TrustedIssuerResolver == nil || ent.ResolveSubject == nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "enterprise jwt-bearer authentication is incomplete"))
		return nil
	}

	assertion := strings.TrimSpace(r.Request.Form.Get("assertion"))
	if assertion == "" || len(assertion) > maxAssertionBytes {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "missing or invalid assertion"))
		return nil
	}

	parts := strings.Split(assertion, ".")
	if len(parts) != 3 {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "malformed JWT assertion"))
		return nil
	}

	hdrBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "malformed JWT header"))
		return nil
	}
	var hdr struct {
		Typ string `json:"typ"`
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "malformed JWT header JSON"))
		return nil
	}

	// Step 1: require header typ: "oauth-id-jag+jwt"
	if hdr.Typ != IDJAGTokenType {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion typ must be oauth-id-jag+jwt"))
		return nil
	}

	// Step 2: asymmetric ES256 or RS256 only
	if hdr.Alg != "ES256" && hdr.Alg != "RS256" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "unsupported assertion signing algorithm"))
		return nil
	}

	rawClaims, err := decodeUnverifiedClaims(parts[1])
	if err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "malformed assertion claims"))
		return nil
	}

	// Step 3: exact iss validation and TrustedIssuerResolver lookup
	iss, _ := rawClaims["iss"].(string)
	if !isValidDiscoveryURL(iss, ent.AllowLoopbackDiscoveryHTTP, false) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "invalid assertion issuer"))
		return nil
	}
	trusted, err := ent.TrustedIssuerResolver(ctx, iss)
	if err != nil || trusted == nil || trusted.Issuer != iss {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "untrusted assertion issuer"))
		return nil
	}

	// Step 4: SSRF-safe OIDC discovery with RFC 8414 fallback verifying metadata.issuer == iss
	meta, err := s.discoverIssuerMetadata(ctx, iss, ent.AllowLoopbackDiscoveryHTTP)
	if err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "issuer metadata discovery failed"))
		return nil
	}
	if meta.Issuer != iss {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "discovered issuer mismatch"))
		return nil
	}
	if !isValidDiscoveryURL(meta.JWKSURI, ent.AllowLoopbackDiscoveryHTTP, true) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "invalid jwks_uri in issuer metadata"))
		return nil
	}

	// Step 5: SSRF-safe jwks_uri fetch with (iss, kid) cache + verify signature
	pubKey, err := s.resolveJWK(ctx, iss, meta.JWKSURI, hdr.Kid, hdr.Alg, ent)
	if err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "failed to resolve assertion verification key"))
		return nil
	}

	verifiedClaims := jwt.MapClaims{}
	parser := jwt.NewParser(
		jwt.WithValidMethods([]string{hdr.Alg}),
		jwt.WithoutClaimsValidation(),
		jwt.WithJSONNumber(),
	)
	parsedTok, err := parser.ParseWithClaims(assertion, verifiedClaims, func(t *jwt.Token) (any, error) {
		return pubKey, nil
	})
	if err != nil || parsedTok == nil || !parsedTok.Valid {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion signature verification failed"))
		return nil
	}

	// Step 6: exp, iat <= 300s lifetime, nbf, aud == issuer, resource match
	now := time.Now().UTC()
	skew := cmp.Or(ent.ClockSkew, defaultClockSkew)
	maxLife := cmp.Or(ent.MaxAssertionLifetime, defaultMaxAssertionLifetime)

	expUnix, okExp := claimUnixInt64(verifiedClaims["exp"])
	iatUnix, okIat := claimUnixInt64(verifiedClaims["iat"])
	if !okExp || !okIat {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion requires exp and iat claims"))
		return nil
	}
	if expUnix <= iatUnix || time.Duration(expUnix-iatUnix)*time.Second > maxLife {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion lifetime exceeds allowed maximum"))
		return nil
	}
	if now.After(time.Unix(expUnix, 0).Add(skew)) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion has expired"))
		return nil
	}
	if time.Unix(iatUnix, 0).After(now.Add(skew)) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion issued in the future"))
		return nil
	}
	if rawNbf, hasNbf := verifiedClaims["nbf"]; hasNbf {
		nbfUnix, okNbf := claimUnixInt64(rawNbf)
		if !okNbf || now.Add(skew).Before(time.Unix(nbfUnix, 0)) {
			writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion is not active yet"))
			return nil
		}
	}

	if !matchesAudience(verifiedClaims["aud"], s.Issuer()) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion audience does not match issuer"))
		return nil
	}

	jwtResource, _ := verifiedClaims["resource"].(string)
	normJWTRes, err := s.normalizeAndValidateResource(jwtResource)
	if err != nil || strings.TrimSpace(jwtResource) == "" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion resource does not match server"))
		return nil
	}
	if formResource := strings.TrimSpace(r.Request.Form.Get("resource")); formResource != "" {
		normFormRes, err := s.normalizeAndValidateResource(formResource)
		if err != nil || normFormRes != normJWTRes {
			writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "requested resource does not match assertion resource"))
			return nil
		}
	}

	// Step 7: client_id match + CIMD grant_types check + client auth (no DCR clients)
	callingClientID, clientSecret, _, conflict := extractClientCredentials(r.Request)
	jwtClientID, _ := verifiedClaims["client_id"].(string)
	jwtClientID = strings.TrimSpace(jwtClientID)
	if conflict || callingClientID == "" || jwtClientID == "" || jwtClientID != callingClientID {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "client_id does not match assertion"))
		return nil
	}
	if len(trusted.AllowedClients) > 0 && !slices.Contains(trusted.AllowedClients, callingClientID) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "client_id is not allowlisted for issuer"))
		return nil
	}

	client, err := s.resolveClient(ctx, callingClientID, r.RealIP())
	if err != nil || client.IsDCR {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "client is not eligible for jwt-bearer"))
		return nil
	}
	if !slices.Contains(client.GrantTypes, GrantTypeJWTBearer) {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "client does not declare jwt-bearer grant_type"))
		return nil
	}
	if err := verifyResolvedClientAuth(client, clientSecret); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "client authentication failed"))
		return nil
	}

	// Step 8: scope bounding
	activeScopes, err := s.boundJWTBearerScopes(r.Request.Form.Get("scope"), verifiedClaims, trusted)
	if err != nil || len(activeScopes) == 0 {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "requested scopes exceed assertion or issuer allowance"))
		return nil
	}

	// Step 9 & 10: (iss, jti) replay prevention until exp and member resolution without auto-provisioning
	jti, _ := verifiedClaims["jti"].(string)
	jti = strings.TrimSpace(jti)
	sub, _ := verifiedClaims["sub"].(string)
	sub = strings.TrimSpace(sub)
	if jti == "" || len(jti) > 256 || sub == "" || len(sub) > 512 {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_grant", "assertion requires valid jti and sub claims"))
		return nil
	}
	email, _ := verifiedClaims["email"].(string)
	emailVerified, _ := verifiedClaims["email_verified"].(bool)

	claimsInfo := SubjectClaims{
		Issuer:        iss,
		TenantID:      trusted.TenantID,
		Subject:       sub,
		Email:         strings.TrimSpace(email),
		EmailVerified: emailVerified,
		ClientID:      callingClientID,
		Scopes:        slices.Clone(activeScopes),
		RawClaims:     verifiedClaims,
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	jtiHash := sha256Hex(iss + "\x00" + jti)
	var outcome tokenOutcome
	err = s.app.RunInTransaction(func(tx core.App) error {
		if existing, err := tx.FindFirstRecordByData(s.collections.JTIs, "jti_hash", jtiHash); err == nil && existing != nil {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "assertion jti has already been redeemed")}
			return nil
		}

		userRec, resolveErr := ent.ResolveSubject(ctx, tx, claimsInfo)
		if resolveErr != nil || !s.isAuthorizedUser(userRec) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "subject is not an authorized member")}
			return nil
		}

		jtiCol, err := tx.FindCollectionByNameOrId(s.collections.JTIs)
		if err != nil {
			return err
		}
		jtiRec := core.NewRecord(jtiCol)
		jtiRec.Set("jti_hash", jtiHash)
		jtiRec.Set("issuer", iss)
		jtiRec.Set("expires", time.Unix(expUnix, 0).UTC().Add(skew))
		if err := tx.Save(jtiRec); err != nil {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "assertion jti has already been redeemed")}
			return nil
		}

		tokCol, err := tx.FindCollectionByNameOrId(s.collections.Tokens)
		if err != nil {
			return err
		}
		accessToken := s.tokenPrefix + "at_" + randomHex(32)
		tokenID := "grant_" + randomHex(16)

		tokRec := core.NewRecord(tokCol)
		tokRec.Set("token_id", tokenID)
		tokRec.Set("access_token_hash", sha256Hex(accessToken))
		tokRec.Set("refresh_token_hash", "")
		tokRec.Set("prev_refresh_token_hash", "")
		tokRec.Set("refresh_token_history", []string{})
		tokRec.Set("grant_secret", randomHex(32))
		tokRec.Set("client_id", client.ClientID)
		tokRec.Set("client_name", client.ClientName)
		tokRec.Set("user", userRec.Id)
		tokRec.Set("resource", normJWTRes)
		tokRec.Set("scopes", activeScopes)
		tokRec.Set("access_expires", now.Add(s.cfg.AccessTokenTTL))
		tokRec.Set("revoked", false)
		if err := tx.Save(tokRec); err != nil {
			return err
		}

		outcome = tokenOutcome{
			status:      http.StatusOK,
			grant:       tokRec,
			access:      accessToken,
			remaining:   s.cfg.AccessTokenTTL,
			omitRefresh: true,
		}
		return nil
	})
	if err != nil {
		writeCORSJSON(r.Response, http.StatusInternalServerError, oauthErrorBody("server_error", "failed to issue jwt-bearer token"))
		return nil
	}
	if outcome.errBody != nil {
		writeCORSJSON(r.Response, outcome.status, outcome.errBody)
		return nil
	}
	writeTokenResponse(r.Response, outcome.grant, outcome.access, "", outcome.remaining, true)
	return nil
}

func (s *Server) boundJWTBearerScopes(formScope string, claims jwt.MapClaims, trusted *TrustedIssuer) ([]string, error) {
	explicitForm := strings.TrimSpace(formScope) != ""
	requested, err := s.parseAndValidateScopes(formScope, s.defaultScopes)
	if err != nil {
		return nil, err
	}

	// Exclude setup-only admin scope from MCP resource tokens.
	filtered := make([]string, 0, len(requested))
	for _, sc := range requested {
		if sc == "ema_issuer:manage" {
			if explicitForm {
				return nil, errors.New("ema_issuer:manage scope is not permitted for jwt-bearer")
			}
			continue
		}
		filtered = append(filtered, sc)
	}

	var assertionScopes []string
	hasAssertionScopes := false
	if rawScope, ok := claims["scope"].(string); ok && strings.TrimSpace(rawScope) != "" {
		hasAssertionScopes = true
		assertionScopes = strings.Fields(rawScope)
	}

	hasTrustedScopes := len(trusted.AllowedScopes) > 0
	var out []string
	for _, sc := range filtered {
		if hasAssertionScopes && !slices.Contains(assertionScopes, sc) {
			if explicitForm {
				return nil, fmt.Errorf("scope %q exceeds assertion scopes", sc)
			}
			continue
		}
		if hasTrustedScopes && !slices.Contains(trusted.AllowedScopes, sc) {
			if explicitForm {
				return nil, fmt.Errorf("scope %q exceeds trusted issuer scopes", sc)
			}
			continue
		}
		out = append(out, sc)
	}
	if len(out) == 0 {
		return nil, errors.New("no permitted scopes remain")
	}
	return out, nil
}

func decodeUnverifiedClaims(segment string) (jwt.MapClaims, error) {
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var claims jwt.MapClaims
	if err := dec.Decode(&claims); err != nil {
		return nil, err
	}
	return claims, nil
}

func claimUnixInt64(val any) (int64, bool) {
	switch v := val.(type) {
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return i, true
		}
		if f, err := v.Float64(); err == nil {
			return int64(f), true
		}
		return 0, false
	case float64:
		return int64(v), true
	case int64:
		return v, true
	case int:
		return int64(v), true
	default:
		return 0, false
	}
}

func matchesAudience(aud any, issuer string) bool {
	switch v := aud.(type) {
	case string:
		return v == issuer
	case []string:
		return slices.Contains(v, issuer)
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && s == issuer {
				return true
			}
		}
	}
	return false
}

func isValidDiscoveryURL(raw string, allowLoopback, allowQuery bool) bool {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	if !allowQuery && u.RawQuery != "" {
		return false
	}
	if strings.EqualFold(u.Scheme, "https") {
		return true
	}
	return allowLoopback && strings.EqualFold(u.Scheme, "http") && isLoopbackHostname(u.Hostname())
}

func (s *Server) discoverIssuerMetadata(ctx context.Context, iss string, allowLoopback bool) (*oidcDiscoveryDoc, error) {
	u, err := url.Parse(iss)
	if err != nil {
		return nil, err
	}
	trimmedPath := strings.TrimRight(u.EscapedPath(), "/")
	oidcURL := strings.TrimRight(iss, "/") + "/.well-known/openid-configuration"
	rfc8414URL := u.Scheme + "://" + u.Host + "/.well-known/oauth-authorization-server" + trimmedPath

	doc, err := s.fetchDiscoveryJSON(ctx, oidcURL, allowLoopback)
	if err == nil {
		return doc, nil
	}
	if errors.Is(err, ErrSSRFBlocked) {
		return nil, err
	}
	return s.fetchDiscoveryJSON(ctx, rfc8414URL, allowLoopback)
}

func (s *Server) fetchDiscoveryJSON(ctx context.Context, targetURL string, allowLoopback bool) (*oidcDiscoveryDoc, error) {
	raw, err := s.fetchSSRFJSONBytes(ctx, targetURL, allowLoopback)
	if err != nil {
		return nil, err
	}
	var doc oidcDiscoveryDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	return &doc, nil
}

func (s *Server) fetchSSRFJSONBytes(ctx context.Context, targetURL string, allowLoopback bool) ([]byte, error) {
	u, err := url.Parse(targetURL)
	if err != nil {
		return nil, err
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil {
		if !(allowLoopback && ip.IsLoopback()) && IsBlockedSSRFIP(ip) {
			return nil, fmt.Errorf("%w: literal IP %s is disallowed", ErrSSRFBlocked, ip.String())
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")

	clientCopy := *s.jwksClient
	if clientCopy.Timeout == 0 {
		clientCopy.Timeout = CIMDHTTPTimeout
	}
	clientCopy.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	resp, err := clientCopy.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("unexpected HTTP status %d from %s", resp.StatusCode, targetURL)
	}
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if ct != "" && !strings.HasPrefix(ct, "application/json") && !strings.Contains(ct, "+json") {
		return nil, fmt.Errorf("unexpected Content-Type %q", ct)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxCIMDBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > MaxCIMDBytes {
		return nil, fmt.Errorf("metadata body exceeds %d bytes", MaxCIMDBytes)
	}
	return raw, nil
}

func (s *Server) resolveJWK(ctx context.Context, iss, jwksURI, kid, alg string, ent *EnterpriseConfig) (crypto.PublicKey, error) {
	cacheTTL := cmp.Or(ent.JWKSCacheTTL, defaultJWKSCacheTTL)
	now := time.Now()

	s.jwksMu.Lock()
	cached, ok := s.jwks[iss]
	if ok && cached.jwksURI == jwksURI && now.Sub(cached.fetchedAt) < cacheTTL {
		if entry, found := lookupJWK(cached, kid, alg); found {
			s.jwksMu.Unlock()
			return entry.pub, nil
		}
		if now.Sub(cached.lastRefresh) < minJWKForcedRefreshInterval {
			s.jwksMu.Unlock()
			return nil, errors.New("matching JWK not found")
		}
	}
	s.jwksMu.Unlock()

	raw, err := s.fetchSSRFJSONBytes(ctx, jwksURI, ent.AllowLoopbackDiscoveryHTTP)
	if err != nil {
		return nil, err
	}
	var set jwkSetDoc
	if err := json.Unmarshal(raw, &set); err != nil {
		return nil, err
	}

	next := cachedJWKS{
		jwksURI:     jwksURI,
		fetchedAt:   now,
		lastRefresh: now,
		keysByKid:   make(map[string]jwkEntry, len(set.Keys)),
	}
	for _, k := range set.Keys {
		entry, err := parseJWKEntry(k)
		if err != nil {
			continue
		}
		if k.Kid != "" {
			next.keysByKid[k.Kid] = entry
		}
		if len(set.Keys) == 1 && next.singleKey == nil {
			copied := entry
			next.singleKey = &copied
		}
	}

	s.jwksMu.Lock()
	if len(s.jwks) >= 512 {
		clear(s.jwks)
	}
	s.jwks[iss] = next
	s.jwksMu.Unlock()

	entry, found := lookupJWK(next, kid, alg)
	if !found {
		return nil, fmt.Errorf("no matching JWK found for kid %q and alg %q", kid, alg)
	}
	return entry.pub, nil
}

func lookupJWK(set cachedJWKS, kid, alg string) (jwkEntry, bool) {
	matches := func(e jwkEntry) bool {
		if e.use != "" && e.use != "sig" {
			return false
		}
		if e.alg != "" && e.alg != alg {
			return false
		}
		switch alg {
		case "RS256":
			return e.kty == "RSA"
		case "ES256":
			return e.kty == "EC"
		default:
			return false
		}
	}
	if kid != "" {
		if e, ok := set.keysByKid[kid]; ok && matches(e) {
			return e, true
		}
		return jwkEntry{}, false
	}
	if set.singleKey != nil && matches(*set.singleKey) {
		return *set.singleKey, true
	}
	return jwkEntry{}, false
}

func parseJWKEntry(raw jwkRaw) (jwkEntry, error) {
	switch raw.Kty {
	case "RSA":
		nb, err := base64.RawURLEncoding.DecodeString(raw.N)
		if err != nil || len(nb) == 0 {
			return jwkEntry{}, errors.New("invalid RSA modulus")
		}
		eb, err := base64.RawURLEncoding.DecodeString(raw.E)
		if err != nil || len(eb) == 0 {
			return jwkEntry{}, errors.New("invalid RSA exponent")
		}
		n := new(big.Int).SetBytes(nb)
		if n.BitLen() < 2048 {
			return jwkEntry{}, errors.New("RSA key size below 2048 bits")
		}
		eVal := new(big.Int).SetBytes(eb)
		if !eVal.IsInt64() || eVal.Int64() < 3 || eVal.Int64()%2 == 0 {
			return jwkEntry{}, errors.New("invalid RSA exponent value")
		}
		return jwkEntry{
			kty: "RSA",
			alg: raw.Alg,
			use: raw.Use,
			pub: &rsa.PublicKey{N: n, E: int(eVal.Int64())},
		}, nil
	case "EC":
		if raw.Crv != "P-256" {
			return jwkEntry{}, fmt.Errorf("unsupported EC curve %q", raw.Crv)
		}
		xb, err := base64.RawURLEncoding.DecodeString(raw.X)
		if err != nil || len(xb) > 32 {
			return jwkEntry{}, errors.New("invalid EC x coordinate")
		}
		yb, err := base64.RawURLEncoding.DecodeString(raw.Y)
		if err != nil || len(yb) > 32 {
			return jwkEntry{}, errors.New("invalid EC y coordinate")
		}
		uncompressed := make([]byte, 65)
		uncompressed[0] = 0x04
		copy(uncompressed[1+32-len(xb):33], xb)
		copy(uncompressed[33+32-len(yb):65], yb)
		if _, err := ecdh.P256().NewPublicKey(uncompressed); err != nil {
			return jwkEntry{}, fmt.Errorf("EC point not on P-256: %w", err)
		}
		return jwkEntry{
			kty: "EC",
			alg: raw.Alg,
			use: raw.Use,
			pub: &ecdsa.PublicKey{
				Curve: elliptic.P256(),
				X:     new(big.Int).SetBytes(uncompressed[1:33]),
				Y:     new(big.Int).SetBytes(uncompressed[33:65]),
			},
		}, nil
	default:
		return jwkEntry{}, fmt.Errorf("unsupported JWK kty %q", raw.Kty)
	}
}
