package oauth

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/types"
)

const (
	maxRefreshTokenHistory = 32
	refreshHistoryExpr     = `json_valid(refresh_token_history) AND json_type(refresh_token_history) = 'array' AND EXISTS (SELECT 1 FROM json_each(refresh_token_history) rh WHERE rh.value = {:h})`
	protectedResourcePath  = "/.well-known/oauth-protected-resource"
)

var errRateLimited = errors.New("rate limit exceeded")

// AuthorizeRequestInfo is the validated authorization request payload returned by
// GET <RoutePrefix>/request for rendering a consent screen.
type AuthorizeRequestInfo struct {
	ClientID            string   `json:"client_id"`
	ClientName          string   `json:"client_name"`
	ClientHost          string   `json:"client_host,omitempty"`
	ClientURI           string   `json:"client_uri,omitempty"`
	RedirectURI         string   `json:"redirect_uri"`
	RedirectHost        string   `json:"redirect_host"`
	LocalRedirect       bool     `json:"local_redirect"`
	CodeChallenge       string   `json:"code_challenge"`
	CodeChallengeMethod string   `json:"code_challenge_method"`
	Resource            string   `json:"resource"`
	Scopes              []string `json:"scopes"`
	ScopeDetails        []Scope  `json:"scope_details,omitempty"`
	State               string   `json:"state,omitempty"`
	Issuer              string   `json:"issuer"`
}

// ConsentRequest is the body posted by the consent UI to POST <RoutePrefix>/consent.
type ConsentRequest struct {
	Decision            string `json:"decision"`
	ExpectedUserID      string `json:"expected_user_id,omitempty"`
	ClientID            string `json:"client_id"`
	RedirectURI         string `json:"redirect_uri"`
	CodeChallenge       string `json:"code_challenge"`
	CodeChallengeMethod string `json:"code_challenge_method"`
	Resource            string `json:"resource,omitempty"`
	Scope               string `json:"scope,omitempty"`
	State               string `json:"state,omitempty"`
}

type resolvedClient struct {
	ClientID                string
	ClientSecretHash        string
	ClientName              string
	ClientURI               string
	RedirectURIs            []string
	GrantTypes              []string
	ResponseTypes           []string
	TokenEndpointAuthMethod string
	Scope                   string
	IsDCR                   bool
}

type tokenOutcome struct {
	status    int
	errBody   map[string]any
	grant     *core.Record
	access    string
	refresh   string
	remaining time.Duration
}

// Server implements a PocketBase-backed OAuth 2.1 Authorization Server, RFC 9728 Protected Resource
// Metadata, RFC 8414/OIDC discovery, CIMD + DCR, optional SEP-2127 Server Card, optional SEP-990
// ID-JAG token exchange, and protected MCP HTTP middleware.
type Server struct {
	app           core.App
	cfg           Config
	collections   CollectionNames
	routePrefix   string
	authorizePath string
	resourcePath  string
	resourceAlias []string
	tokenPrefix   string
	dcrEnabled    bool
	scopes        []Scope
	defaultScopes []string
	predefined    map[string]ClientMetadata
	deviceClients map[string]*resolvedClient
	cimdClient    *http.Client
	jwksClient    *http.Client

	mu         sync.Mutex
	rateMu     sync.Mutex
	rateMinute int64
	rateCounts map[string]int

	jwksMu sync.Mutex
	jwks   map[string]cachedJWKS
}

// NewServer constructs an OAuth 2.1 Server with defaults applied to cfg.
func NewServer(app core.App, cfg Config) *Server {
	c := cfg
	if c.CodeTTL <= 0 {
		c.CodeTTL = DefaultCodeTTL
	}
	if c.AccessTokenTTL <= 0 {
		c.AccessTokenTTL = DefaultAccessTokenTTL
	}
	if c.RefreshTokenTTL <= 0 {
		c.RefreshTokenTTL = DefaultRefreshTokenTTL
	}
	if c.RefreshReplayGrace == 0 {
		c.RefreshReplayGrace = DefaultRefreshReplayGrace
	}
	if c.MaxCIMDRedirectURIs <= 0 {
		c.MaxCIMDRedirectURIs = DefaultMaxCIMDRedirectURIs
	}
	if c.MaxDCRRedirectURIs <= 0 {
		c.MaxDCRRedirectURIs = DefaultMaxDCRRedirectURIs
	}
	if c.MaxClientIDLen <= 0 {
		c.MaxClientIDLen = DefaultMaxClientIDLen
	}

	dcr := true
	if c.EnableDCR != nil {
		dcr = *c.EnableDCR
	}

	predefined := c.PredefinedClients
	if predefined == nil {
		predefined = DefaultMCPClients()
	}

	// Only explicitly configured public clients may initiate device authorization.
	var deviceClients map[string]*resolvedClient
	if c.DeviceVerificationPath != "" {
		deviceClients = make(map[string]*resolvedClient)
		for id, meta := range predefined {
			if id == "" || id != meta.ClientID || !slices.Contains(meta.GrantTypes, GrantTypeDeviceCode) {
				continue
			}
			client := metadataToResolvedClient(meta, false)
			if client.TokenEndpointAuthMethod == "none" {
				deviceClients[id] = client
			}
		}
	}
	scopes := slices.Clone(c.Scopes)
	if len(scopes) == 0 {
		scopes = []Scope{{
			Name:        "mcp",
			Title:       "MCP access",
			Description: "Access connected MCP tools and resources",
			Default:     true,
		}}
	}
	var defaults []string
	for _, sc := range scopes {
		if sc.Default {
			defaults = append(defaults, sc.Name)
		}
	}
	if len(defaults) == 0 {
		for _, sc := range scopes {
			defaults = append(defaults, sc.Name)
		}
	}

	cimdHTTP := c.CIMDHTTPClient
	if cimdHTTP == nil {
		cimdHTTP = NewSSRFSafeHTTPClient(c.AllowLoopbackCIMDHTTP)
	}

	var jwksHTTP *http.Client
	if c.EnterpriseAuth != nil {
		if c.EnterpriseAuth.JWKSHTTPClient != nil {
			jwksHTTP = c.EnterpriseAuth.JWKSHTTPClient
		} else {
			jwksHTTP = NewSSRFSafeHTTPClient(c.EnterpriseAuth.AllowLoopbackDiscoveryHTTP)
		}
	}

	routePrefix := normalizePath(c.RoutePrefix, DefaultRoutePrefix)
	authPath := normalizePath(c.AuthorizePath, routePrefix+"/authorize")
	resourcePath := normalizePath(c.ResourcePath, DefaultResourcePath)
	aliases := make([]string, 0, len(c.ResourceAliases))
	for _, a := range c.ResourceAliases {
		norm := normalizePath(a, "")
		if norm != "" && norm != resourcePath && !slices.Contains(aliases, norm) {
			aliases = append(aliases, norm)
		}
	}

	return &Server{
		app:           app,
		cfg:           c,
		collections:   c.Collections.withDefaults(c.Auth.Collection),
		routePrefix:   routePrefix,
		authorizePath: authPath,
		resourcePath:  resourcePath,
		resourceAlias: aliases,
		tokenPrefix:   normalizeTokenPrefix(c.TokenPrefix),
		dcrEnabled:    dcr,
		scopes:        scopes,
		defaultScopes: defaults,
		predefined:    predefined,
		deviceClients: deviceClients,
		cimdClient:    cimdHTTP,
		jwksClient:    jwksHTTP,
		jwks:          make(map[string]cachedJWKS),
	}
}

// Register binds an OnServe hook on app that ensures collections, mounts OAuth routes, and starts cleanup.
func Register(app core.App, cfg Config) *Server {
	srv := NewServer(app, cfg)
	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		if err := srv.Mount(se); err != nil {
			return err
		}
		return se.Next()
	})
	return srv
}

// ServeHook returns a PocketBase OnServe handler function that mounts this Server without calling se.Next().
func (s *Server) ServeHook() func(e *core.ServeEvent) error {
	return s.Mount
}

// Mount ensures OAuth collections exist, registers the hourly cleanup cron, and attaches discovery
// and OAuth routes onto se.Router.
func (s *Server) Mount(se *core.ServeEvent) error {
	if se == nil || se.App == nil || se.Router == nil {
		return errors.New("serve event with app and router is required")
	}
	if err := EnsureCollections(se.App, s.collections); err != nil {
		return err
	}

	if s.cfg.DeviceVerificationPath != "" {
		if err := s.ensureDeviceCodes(se.App); err != nil {
			return err
		}
	}

	cronID := "pbauth_oauth_cleanup_" + sanitizeIndexSegment(s.collections.Tokens)
	if err := se.App.Cron().Add(cronID, "29 * * * *", func() {
		if err := s.Cleanup(); err != nil {
			se.App.Logger().Error("OAuth cleanup failed", "error", err)
		}
	}); err != nil {
		se.App.Logger().Warn("failed to register OAuth cleanup cron", "error", err)
	}

	mounted := map[string]bool{}
	mountCORSGet := func(path string, fn func(*core.RequestEvent) error) {
		if mounted[path] {
			return
		}
		mounted[path] = true
		se.Router.GET(path, fn)
		se.Router.OPTIONS(path, func(r *core.RequestEvent) error {
			writeCORSPreflight(r.Response, "GET, OPTIONS")
			return nil
		})
	}

	// RFC 9728 Protected Resource Metadata
	mountPRM := func(path, resourceSuffix string) {
		mountCORSGet(path, func(r *core.RequestEvent) error {
			writeCORSJSON(r.Response, http.StatusOK, s.ProtectedResourceMetadata(s.Issuer()+resourceSuffix))
			return nil
		})
	}
	mountPRM(protectedResourcePath, s.resourcePath)
	mountPRM(protectedResourcePath+"/{$}", s.resourcePath)
	if s.resourcePath != "/" {
		mountPRM(protectedResourcePath+s.resourcePath, s.resourcePath)
	}
	for _, alias := range s.resourceAlias {
		mountPRM(protectedResourcePath+alias, alias)
	}

	// RFC 8414 Authorization Server Metadata and identical OpenID Connect Discovery
	asmHandler := func(r *core.RequestEvent) error {
		writeCORSJSON(r.Response, http.StatusOK, s.AuthorizationServerMetadata())
		return nil
	}
	mountCORSGet("/.well-known/oauth-authorization-server", asmHandler)
	mountCORSGet("/.well-known/openid-configuration", asmHandler)

	// Optional SEP-2127 Server Card and ai-catalog
	if s.cfg.ServerCard != nil {
		cardHandler := func(r *core.RequestEvent) error {
			r.Response.Header().Set("Cache-Control", "public, max-age=300")
			writeCORSJSON(r.Response, http.StatusOK, s.ServerCardDocument())
			return nil
		}
		mountCORSGet(s.resourcePath+"/server-card", cardHandler)
		for _, alias := range s.resourceAlias {
			mountCORSGet(alias+"/server-card", cardHandler)
		}
		mountCORSGet("/.well-known/ai-catalog.json", func(r *core.RequestEvent) error {
			r.Response.Header().Set("Cache-Control", "public, max-age=300")
			writeCORSJSON(r.Response, http.StatusOK, s.AICatalogDocument())
			return nil
		})
	}

	g := se.Router.Group(s.routePrefix)
	if s.dcrEnabled {
		g.POST("/register", s.handleRegister)
		g.OPTIONS("/register", func(r *core.RequestEvent) error {
			writeCORSPreflight(r.Response, "POST, OPTIONS")
			return nil
		})
	}
	g.GET("/request", s.handleRequest)
	g.POST("/consent", s.handleConsent).Bind(apis.RequireAuth(s.collections.Users))
	if s.cfg.EnableUserInfo {
		mountCORSGet(s.routePrefix+"/userinfo", s.handleUserInfo)
	}
	g.POST("/token", s.handleToken)
	g.OPTIONS("/token", func(r *core.RequestEvent) error {
		writeCORSPreflight(r.Response, "POST, OPTIONS")
		return nil
	})
	g.POST("/revoke", s.handleRevoke)
	g.OPTIONS("/revoke", func(r *core.RequestEvent) error {
		writeCORSPreflight(r.Response, "POST, OPTIONS")
		return nil
	})

	grantsGroup := g.Group("").Bind(apis.RequireAuth(s.collections.Users)).BindFunc(func(r *core.RequestEvent) error {
		r.Response.Header().Set("Cache-Control", "private, no-store")
		r.Response.Header().Set("Pragma", "no-cache")
		r.Response.Header().Set("Vary", "Authorization")
		return r.Next()
	})
	if s.cfg.DeviceVerificationPath != "" {
		g.POST("/device_authorization", s.handleDeviceAuthorization)
		grantsGroup.POST("/device/consent", s.handleDeviceConsent)
	}
	grantsGroup.GET("/grants", s.handleListGrants)
	grantsGroup.PATCH("/grants/{id}", s.handleRenameGrant)
	grantsGroup.DELETE("/grants/{id}", s.handleRevokeGrant)

	return nil
}

// Issuer returns the canonical authorization server issuer URL.
func (s *Server) Issuer() string {
	if pub := strings.TrimRight(strings.TrimSpace(s.cfg.PublicURL), "/"); pub != "" {
		return pub
	}
	if pub := strings.TrimRight(strings.TrimSpace(os.Getenv("PUBLIC_URL")), "/"); pub != "" {
		return pub
	}
	if s.app != nil {
		if appURL := strings.TrimRight(strings.TrimSpace(s.app.Settings().Meta.AppURL), "/"); appURL != "" {
			return appURL
		}
	}
	return "http://127.0.0.1:8090"
}

// AuthorizeURL returns the full browser consent page URL advertised in ASM.
func (s *Server) AuthorizeURL() string {
	return s.Issuer() + s.authorizePath
}

// ResourceURL returns the primary protected resource URL (for example https://example.com/mcp).
func (s *Server) ResourceURL() string {
	return s.Issuer() + s.resourcePath
}

// ResourceURLs returns the primary resource URL followed by configured aliases.
func (s *Server) ResourceURLs() []string {
	out := make([]string, 0, 1+len(s.resourceAlias))
	out = append(out, s.ResourceURL())
	base := s.Issuer()
	for _, alias := range s.resourceAlias {
		out = append(out, base+alias)
	}
	return out
}

// ProtectedResourceMetadataURL returns the RFC 9728 metadata URL for the primary resource path.
func (s *Server) ProtectedResourceMetadataURL() string {
	return s.ProtectedResourceMetadataURLForPath(s.resourcePath)
}

// ProtectedResourceMetadataURLForPath returns the RFC 9728 metadata URL for path.
func (s *Server) ProtectedResourceMetadataURLForPath(path string) string {
	norm := normalizePath(path, s.resourcePath)
	if norm == "/" {
		return s.Issuer() + protectedResourcePath
	}
	return s.Issuer() + protectedResourcePath + norm
}

// SupportedScopes returns all configured OAuth scope names in declaration order.
func (s *Server) SupportedScopes() []string {
	out := make([]string, 0, len(s.scopes))
	for _, sc := range s.scopes {
		out = append(out, sc.Name)
	}
	return out
}

// ProtectedResourceMetadata returns the RFC 9728 protected resource metadata payload.
func (s *Server) ProtectedResourceMetadata(resourceURI string) map[string]any {
	res := strings.TrimSpace(resourceURI)
	if res == "" {
		res = s.ResourceURL()
	}
	doc := map[string]any{
		"resource":                 res,
		"authorization_servers":    []string{s.Issuer()},
		"scopes_supported":         s.SupportedScopes(),
		"bearer_methods_supported": []string{"header"},
	}
	if name := strings.TrimSpace(s.cfg.ResourceName); name != "" {
		doc["resource_name"] = name
	}
	if u := strings.TrimSpace(s.cfg.ResourceDocumentation); u != "" {
		doc["resource_documentation"] = u
	}
	if u := strings.TrimSpace(s.cfg.ResourcePolicyURI); u != "" {
		doc["resource_policy_uri"] = u
	}
	return doc
}

// AuthorizationServerMetadata returns the RFC 8414 / OIDC discovery metadata payload.
func (s *Server) AuthorizationServerMetadata() map[string]any {
	base := s.Issuer()
	scopes := append([]string(nil), s.SupportedScopes()...)
	if !slices.Contains(scopes, "offline_access") {
		scopes = append(scopes, "offline_access")
	}

	grantTypes := []string{"authorization_code", "refresh_token"}
	if s.cfg.EnterpriseAuth != nil {
		grantTypes = append(grantTypes, GrantTypeJWTBearer)
	}
	if s.cfg.DeviceVerificationPath != "" {
		grantTypes = append(grantTypes, GrantTypeDeviceCode)
	}

	doc := map[string]any{
		"issuer":                 base,
		"authorization_endpoint": s.AuthorizeURL(),
		"token_endpoint":         base + s.routePrefix + "/token",
		"revocation_endpoint":    base + s.routePrefix + "/revoke",
		"revocation_endpoint_auth_methods_supported":     []string{"none"},
		"scopes_supported":                               scopes,
		"response_types_supported":                       []string{"code"},
		"response_modes_supported":                       []string{"query"},
		"grant_types_supported":                          grantTypes,
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"code_challenge_methods_supported":               []string{"S256"},
		"client_id_metadata_document_supported":          true,
		"authorization_response_iss_parameter_supported": true,
	}
	if s.cfg.DeviceVerificationPath != "" {
		doc["device_authorization_endpoint"] = base + s.routePrefix + "/device_authorization"
	}
	if s.cfg.EnableUserInfo {
		doc["userinfo_endpoint"] = base + s.routePrefix + "/userinfo"
	}
	if s.dcrEnabled {
		doc["registration_endpoint"] = base + s.routePrefix + "/register"
	}
	if u := strings.TrimSpace(s.cfg.ServiceDocumentation); u != "" {
		doc["service_documentation"] = u
	}
	if u := strings.TrimSpace(s.cfg.OpPolicyURI); u != "" {
		doc["op_policy_uri"] = u
	}
	return doc
}

// ServerCardDocument returns the SEP-2127 Server Card metadata document.
func (s *Server) ServerCardDocument() ServerCard {
	if s.cfg.ServerCard == nil {
		return ServerCard{}
	}
	card := *s.cfg.ServerCard
	if strings.TrimSpace(card.Schema) == "" {
		card.Schema = ServerCardSchemaURL
	}
	if strings.TrimSpace(card.WebsiteURL) == "" {
		card.WebsiteURL = s.Issuer()
	}
	if len(card.Remotes) == 0 {
		card.Remotes = []ServerCardRemote{{Type: "streamable-http", URL: s.ResourceURL()}}
	}
	return card
}

// AICatalogDocument returns the /.well-known/ai-catalog.json document linking the SEP-2127 Server Card.
func (s *Server) AICatalogDocument() map[string]any {
	card := s.ServerCardDocument()
	return map[string]any{
		"specVersion": "1.0",
		"entries": []map[string]any{{
			"type": "application/mcp-server-card+json",
			"url":  s.ResourceURL() + "/server-card",
			"data": card,
		}},
	}
}

func (s *Server) spend(key string, allowance int) bool {
	if allowance <= 0 {
		return true
	}
	s.rateMu.Lock()
	defer s.rateMu.Unlock()
	minute := time.Now().Unix() / 60
	if s.rateCounts == nil || minute != s.rateMinute {
		s.rateMinute = minute
		s.rateCounts = make(map[string]int)
	}
	if len(s.rateCounts) >= 10000 {
		clear(s.rateCounts)
	}
	s.rateCounts[key]++
	return s.rateCounts[key] <= allowance
}

// Cleanup removes expired authorization codes, expired JTI replay entries, old revoked/expired
// token grants, and stale unreferenced clients.
func (s *Server) Cleanup() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := types.NowDateTime()
	cutoffHour := now.Add(-time.Hour)
	cutoffWeek := now.Add(-7 * 24 * time.Hour)
	cutoffDay := now.Add(-24 * time.Hour)

	return s.app.RunInTransaction(func(tx core.App) error {
		if _, err := tx.DB().Delete(s.collections.Codes, dbx.NewExp("expires < {:cutoff}",
			dbx.Params{"cutoff": cutoffHour})).Execute(); err != nil {
			return err
		}
		if _, err := tx.DB().Delete(s.collections.Tokens, dbx.NewExp(
			"(revoked = TRUE AND updated < {:cutoff}) OR (access_expires < {:cutoff} AND (refresh_expires = '' OR refresh_expires < {:cutoff}))",
			dbx.Params{"cutoff": cutoffWeek})).Execute(); err != nil {
			return err
		}
		if _, err := tx.DB().Delete(s.collections.JTIs, dbx.NewExp("expires < {:now}",
			dbx.Params{"now": now})).Execute(); err != nil {
			return err
		}
		if s.cfg.DeviceVerificationPath != "" {
			if _, err := tx.DB().Delete(s.deviceCollection(), dbx.NewExp("expires < {:now}", dbx.Params{"now": now})).Execute(); err != nil {
				return err
			}
		}
		clientCleanupSQL := fmt.Sprintf(
			"is_predefined = FALSE AND ((is_cimd = FALSE AND created < {:cutoff}) OR (is_cimd = TRUE AND (cimd_fetched_at < {:cutoff} OR (cimd_fetched_at = '' AND created < {:cutoff})))) AND client_id NOT IN (SELECT client_id FROM {{%s}}) AND client_id NOT IN (SELECT client_id FROM {{%s}} WHERE expires >= {:now})",
			s.collections.Tokens,
			s.collections.Codes,
		)
		_, err := tx.DB().Delete(s.collections.Clients, dbx.NewExp(clientCleanupSQL,
			dbx.Params{"cutoff": cutoffDay, "now": now})).Execute()
		return err
	})
}

func (s *Server) handleRegister(r *core.RequestEvent) error {
	if !s.spend("register:"+cmp.Or(r.RealIP(), "unknown"), 60) {
		writeCORSJSON(r.Response, http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "registration rate limit exceeded"))
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Request.Body, MaxCIMDBytes+1))
	if err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_client_metadata", "failed to read request body"))
		return nil
	}
	if len(body) > MaxCIMDBytes {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_client_metadata", fmt.Sprintf("client metadata exceeds %d bytes", MaxCIMDBytes)))
		return nil
	}
	var meta ClientMetadata
	if err := json.Unmarshal(body, &meta); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_client_metadata", "malformed JSON client metadata"))
		return nil
	}
	if err := validateClientMetadata(meta.ClientName, meta.ClientURI, meta.Scope, meta.RedirectURIs, meta.GrantTypes, meta.ResponseTypes, s.cfg.MaxDCRRedirectURIs, false); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_client_metadata", err.Error()))
		return nil
	}

	if len(meta.GrantTypes) == 0 {
		meta.GrantTypes = []string{"authorization_code", "refresh_token"}
	}
	if len(meta.ResponseTypes) == 0 {
		meta.ResponseTypes = []string{"code"}
	}
	// RFC 7591 lets the server replace requested metadata, so every registered client is public and uses S256 PKCE.
	meta.TokenEndpointAuthMethod = "none"
	meta.ClientName = cmp.Or(strings.TrimSpace(meta.ClientName), "Dynamic MCP Client")
	meta.ClientURI = strings.TrimSpace(meta.ClientURI)
	if strings.TrimSpace(meta.Scope) == "" {
		meta.Scope = strings.Join(s.defaultScopes, " ")
	} else {
		meta.Scope = strings.TrimSpace(meta.Scope)
	}

	clientID := "dcr_" + randomHex(16)

	col, err := s.app.FindCollectionByNameOrId(s.collections.Clients)
	if err != nil {
		writeCORSJSON(r.Response, http.StatusInternalServerError, oauthErrorBody("server_error", "oauth clients collection unavailable"))
		return nil
	}
	rec := core.NewRecord(col)
	rec.Set("client_id", clientID)
	rec.Set("client_name", meta.ClientName)
	rec.Set("client_uri", meta.ClientURI)
	rec.Set("redirect_uris", meta.RedirectURIs)
	rec.Set("grant_types", meta.GrantTypes)
	rec.Set("response_types", meta.ResponseTypes)
	rec.Set("token_endpoint_auth_method", meta.TokenEndpointAuthMethod)
	rec.Set("scope", meta.Scope)
	rec.Set("is_cimd", false)
	rec.Set("is_predefined", false)
	if err := s.app.Save(rec); err != nil {
		writeCORSJSON(r.Response, http.StatusInternalServerError, oauthErrorBody("server_error", "failed to persist client registration"))
		return nil
	}

	resp := map[string]any{
		"client_id":                  clientID,
		"client_id_issued_at":        time.Now().UTC().Unix(),
		"client_name":                meta.ClientName,
		"redirect_uris":              meta.RedirectURIs,
		"grant_types":                meta.GrantTypes,
		"response_types":             meta.ResponseTypes,
		"token_endpoint_auth_method": meta.TokenEndpointAuthMethod,
		"scope":                      meta.Scope,
	}
	if meta.ClientURI != "" {
		resp["client_uri"] = meta.ClientURI
	}
	writeCORSJSON(r.Response, http.StatusCreated, resp)
	return nil
}

func (s *Server) resolveClient(ctx context.Context, clientID, clientIP string) (*resolvedClient, error) {
	clientID = strings.TrimSpace(clientID)
	if clientID == "" {
		return nil, errors.New("client_id is required")
	}
	if len(clientID) > s.cfg.MaxClientIDLen {
		return nil, fmt.Errorf("client_id exceeds maximum length of %d", s.cfg.MaxClientIDLen)
	}

	isURLClient := IsCIMDClientID(clientID, s.cfg.AllowLoopbackCIMDHTTP, s.cfg.MaxClientIDLen)
	if isURLClient {
		// 1. Fresh cached CIMD record from DB (bounded by CIMDCacheTTL).
		if rec, err := s.app.FindFirstRecordByData(s.collections.Clients, "client_id", clientID); err == nil && rec != nil && rec.GetBool("is_cimd") {
			c := recordToResolvedClient(rec, false)
			fetchedAt := rec.GetDateTime("cimd_fetched_at").Time()
			if time.Since(fetchedAt) < CIMDCacheTTL && len(c.RedirectURIs) > 0 {
				return c, nil
			}
		}

		// 2. Live SSRF-safe CIMD fetch first so PredefinedClients never shadows live CIMD.
		if !s.spend("cimd:"+cmp.Or(clientIP, "unknown"), 30) {
			return nil, fmt.Errorf("%w: CIMD fetch rate limit exceeded", errRateLimited)
		}
		doc, fetchErr := fetchCIMD(
			ctx,
			clientID,
			s.cimdClient,
			s.cfg.AllowLoopbackCIMDHTTP,
			s.cfg.MaxCIMDRedirectURIs,
			s.cfg.MaxClientIDLen,
			strings.Join(s.defaultScopes, " "),
		)
		if fetchErr == nil {
			s.cacheCIMDClient(doc)
			return metadataToResolvedClient(*doc, false), nil
		}

		// 3. Offline/network-failure fallback only on ErrCIMDUnavailable (never on SSRF or invalid CIMD).
		if errors.Is(fetchErr, ErrCIMDUnavailable) {
			if pre, ok := s.predefined[clientID]; ok {
				return metadataToResolvedClient(pre, false), nil
			}
		}
		if errors.Is(fetchErr, ErrInvalidCIMDClient) {
			return nil, fetchErr
		}
		// Callers return this error to unauthenticated clients, so hide the resolved IPs and dial errors.
		s.app.Logger().Info("CIMD fetch failed", "client_id", clientID, "error", fetchErr)
		return nil, ErrCIMDUnavailable
	}

	// Non-URL client_id: check persisted DCR/DB record first, then predefined non-URL aliases.
	if rec, err := s.app.FindFirstRecordByData(s.collections.Clients, "client_id", clientID); err == nil && rec != nil && !rec.GetBool("is_cimd") {
		return recordToResolvedClient(rec, true), nil
	}
	if pre, ok := s.predefined[clientID]; ok {
		return metadataToResolvedClient(pre, false), nil
	}
	return nil, fmt.Errorf("unregistered client_id %q", clientID)
}

func (s *Server) cacheCIMDClient(doc *ClientMetadata) {
	col, err := s.app.FindCollectionByNameOrId(s.collections.Clients)
	if err != nil || col == nil {
		return
	}
	rec, _ := s.app.FindFirstRecordByData(s.collections.Clients, "client_id", doc.ClientID)
	if rec == nil {
		rec = core.NewRecord(col)
		rec.Set("client_id", doc.ClientID)
	}
	rec.Set("client_name", doc.ClientName)
	rec.Set("client_uri", doc.ClientURI)
	rec.Set("redirect_uris", doc.RedirectURIs)
	rec.Set("grant_types", doc.GrantTypes)
	rec.Set("response_types", doc.ResponseTypes)
	rec.Set("token_endpoint_auth_method", doc.TokenEndpointAuthMethod)
	rec.Set("scope", doc.Scope)
	rec.Set("is_cimd", true)
	rec.Set("is_predefined", false)
	rec.Set("cimd_fetched_at", types.NowDateTime())
	_ = s.app.Save(rec)
}

func recordToResolvedClient(rec *core.Record, isDCR bool) *resolvedClient {
	var redirectURIs, grantTypes, responseTypes []string
	_ = rec.UnmarshalJSONField("redirect_uris", &redirectURIs)
	_ = rec.UnmarshalJSONField("grant_types", &grantTypes)
	_ = rec.UnmarshalJSONField("response_types", &responseTypes)
	return &resolvedClient{
		ClientID:                rec.GetString("client_id"),
		ClientSecretHash:        rec.GetString("client_secret_hash"),
		ClientName:              rec.GetString("client_name"),
		ClientURI:               rec.GetString("client_uri"),
		RedirectURIs:            redirectURIs,
		GrantTypes:              grantTypes,
		ResponseTypes:           responseTypes,
		TokenEndpointAuthMethod: rec.GetString("token_endpoint_auth_method"),
		Scope:                   rec.GetString("scope"),
		IsDCR:                   isDCR && !rec.GetBool("is_predefined"),
	}
}

func metadataToResolvedClient(meta ClientMetadata, isDCR bool) *resolvedClient {
	grantTypes := slices.Clone(meta.GrantTypes)
	if len(grantTypes) == 0 {
		grantTypes = []string{"authorization_code", "refresh_token"}
	}
	respTypes := slices.Clone(meta.ResponseTypes)
	if len(respTypes) == 0 {
		respTypes = []string{"code"}
	}
	authMethod := strings.TrimSpace(meta.TokenEndpointAuthMethod)
	if authMethod == "" {
		authMethod = "none"
	}
	name := strings.TrimSpace(meta.ClientName)
	if name == "" {
		if u, err := url.Parse(meta.ClientID); err == nil && u.Hostname() != "" {
			name = u.Hostname()
		} else {
			name = meta.ClientID
		}
	}
	return &resolvedClient{
		ClientID:                meta.ClientID,
		ClientName:              name,
		ClientURI:               meta.ClientURI,
		RedirectURIs:            slices.Clone(meta.RedirectURIs),
		GrantTypes:              grantTypes,
		ResponseTypes:           respTypes,
		TokenEndpointAuthMethod: authMethod,
		Scope:                   meta.Scope,
		IsDCR:                   isDCR,
	}
}

func (s *Server) validateAuthorizeParams(
	ctx context.Context,
	clientIP, clientID, redirectURI, responseType, codeChallenge, codeChallengeMethod, resource, scopeStr, state string,
) (*AuthorizeRequestInfo, *resolvedClient, string, string) {
	client, err := s.resolveClient(ctx, clientID, clientIP)
	if err != nil {
		if errors.Is(err, errRateLimited) {
			return nil, nil, "temporarily_unavailable", err.Error()
		}
		return nil, nil, "unauthorized_client", err.Error()
	}
	redirectURI = strings.TrimSpace(redirectURI)
	if redirectURI == "" {
		return nil, nil, "invalid_request", "redirect_uri is required"
	}
	if !MatchesRegisteredRedirectURI(client.RedirectURIs, redirectURI) {
		return nil, nil, "invalid_request", "redirect_uri does not match any registered redirect URI for this client"
	}

	if slices.Contains(client.GrantTypes, GrantTypeDeviceCode) && !slices.Contains(client.GrantTypes, "authorization_code") {
		return nil, nil, "unauthorized_client", "client has no authorization code grant"
	}
	// Client identity and redirect_uri are verified, so subsequent errors may return a "back" redirect.
	if responseType != "" && responseType != "code" {
		return nil, client, "unsupported_response_type", "response_type must be code"
	}
	codeChallenge = strings.TrimSpace(codeChallenge)
	if !isValidS256Challenge(codeChallenge) {
		return nil, client, "invalid_request", "PKCE S256 code_challenge is missing or malformed"
	}
	if strings.TrimSpace(codeChallengeMethod) != "S256" {
		return nil, client, "invalid_request", "code_challenge_method must be S256"
	}

	normResource, err := s.normalizeAndValidateResource(resource)
	if err != nil {
		return nil, client, "invalid_target", err.Error()
	}

	scopes, err := s.clientScopes(client, scopeStr)
	if err != nil {
		return nil, client, "invalid_scope", err.Error()
	}

	var clientHost string
	if IsCIMDClientID(client.ClientID, s.cfg.AllowLoopbackCIMDHTTP, s.cfg.MaxClientIDLen) {
		if cu, err := url.Parse(client.ClientID); err == nil {
			clientHost = cu.Hostname()
		}
	}
	ru, _ := parseRedirectURI(redirectURI)
	var redirectHost string
	var localRedirect bool
	if ru != nil {
		redirectHost = ru.Hostname()
		localRedirect = strings.EqualFold(ru.Scheme, "http") && isLoopbackHostname(ru.Hostname())
	}

	return &AuthorizeRequestInfo{
		ClientID:            client.ClientID,
		ClientName:          client.ClientName,
		ClientHost:          clientHost,
		ClientURI:           client.ClientURI,
		RedirectURI:         redirectURI,
		RedirectHost:        redirectHost,
		LocalRedirect:       localRedirect,
		CodeChallenge:       codeChallenge,
		CodeChallengeMethod: "S256",
		Resource:            normResource,
		Scopes:              scopes,
		ScopeDetails:        s.scopeDetailsFor(scopes),
		State:               state,
		Issuer:              s.Issuer(),
	}, client, "", ""
}

func isValidS256Challenge(challenge string) bool {
	if len(challenge) != 43 {
		return false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(challenge)
	return err == nil && len(decoded) == sha256.Size
}

func isValidCodeVerifier(verifier string) bool {
	if len(verifier) < 43 || len(verifier) > 128 {
		return false
	}
	for i := 0; i < len(verifier); i++ {
		b := verifier[i]
		if (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') ||
			b == '-' || b == '.' || b == '_' || b == '~' {
			continue
		}
		return false
	}
	return true
}

func (s *Server) scopeDetailsFor(names []string) []Scope {
	byName := make(map[string]Scope, len(s.scopes))
	for _, sc := range s.scopes {
		byName[sc.Name] = sc
	}
	out := make([]Scope, 0, len(names))
	for _, name := range names {
		if sc, ok := byName[name]; ok {
			out = append(out, sc)
		} else {
			out = append(out, Scope{Name: name})
		}
	}
	return out
}

func (s *Server) normalizeAndValidateResource(resource string) (string, error) {
	resource = strings.TrimSpace(resource)
	if resource == "" {
		return s.ResourceURL(), nil
	}
	requested, err := url.Parse(resource)
	if err == nil && requested.User == nil && !strings.ContainsAny(resource, "?#") {
		candidates := append(s.ResourceURLs(), s.Issuer())
		for _, candidate := range candidates {
			expected, err := url.Parse(candidate)
			if err != nil {
				continue
			}
			if strings.EqualFold(requested.Scheme, expected.Scheme) &&
				strings.EqualFold(requested.Host, expected.Host) &&
				strings.TrimRight(requested.EscapedPath(), "/") == strings.TrimRight(expected.EscapedPath(), "/") {
				if candidate == s.Issuer() {
					return s.ResourceURL(), nil
				}
				return candidate, nil
			}
		}
	}
	return "", fmt.Errorf("requested resource %q does not match this server (%s)", resource, s.ResourceURL())
}

func (s *Server) matchesRequestedResource(requested, bound string) bool {
	if strings.TrimSpace(requested) == "" {
		return true
	}
	normReq, err := s.normalizeAndValidateResource(requested)
	normBound, boundErr := s.normalizeAndValidateResource(bound)
	return err == nil && boundErr == nil && normReq == normBound
}

func matchesResourceCandidate(bound, candidate string) bool {
	b, err1 := url.Parse(strings.TrimSpace(bound))
	c, err2 := url.Parse(strings.TrimSpace(candidate))
	if err1 != nil || err2 != nil || b.User != nil || c.User != nil {
		return false
	}
	return strings.EqualFold(b.Scheme, c.Scheme) &&
		strings.EqualFold(b.Host, c.Host) &&
		strings.TrimRight(b.EscapedPath(), "/") == strings.TrimRight(c.EscapedPath(), "/")
}

func isGenericOIDCScope(scope string) bool {
	switch scope {
	case "openid", "profile", "email", "offline_access":
		return true
	default:
		return false
	}
}

// parseAndValidateScopes resolves requested OAuth scopes against configured server scopes.
// Generic OIDC/offline scopes (openid, profile, email, offline_access) are accepted and ignored
// unless explicitly configured as server scopes. When only generic scopes are requested, fallback
// (defaultScopes or grantedScopes) is returned rather than narrowing the grant.
func (s *Server) parseAndValidateScopes(scopeStr string, fallback []string) ([]string, error) {
	supported := s.SupportedScopes()
	fields := strings.Fields(scopeStr)
	var out []string
	for _, f := range fields {
		if slices.Contains(supported, f) {
			if !slices.Contains(out, f) {
				out = append(out, f)
			}
			continue
		}
		if isGenericOIDCScope(f) {
			continue
		}
		return nil, fmt.Errorf("unsupported scope %q (supported: %s)", f, strings.Join(supported, " "))
	}
	if len(out) == 0 {
		return slices.Clone(fallback), nil
	}
	return out, nil
}

// A device client's configured scope limit also applies when it uses browser sign-in.
func (s *Server) clientScopes(client *resolvedClient, raw string) ([]string, error) {
	scopes, err := s.parseAndValidateScopes(raw, s.defaultScopes)
	if err != nil || client.Scope == "" || !slices.Contains(client.GrantTypes, GrantTypeDeviceCode) {
		return scopes, err
	}
	allowed := strings.Fields(client.Scope)
	for _, scope := range scopes {
		if !slices.Contains(allowed, scope) {
			return nil, errors.New("scope not allowed for this client")
		}
	}
	return scopes, nil
}

func (s *Server) buildAuthorizationErrorRedirect(redirectURI, errCode, errDesc, state string) string {
	u, err := url.Parse(redirectURI)
	if err != nil {
		return ""
	}
	q := u.Query()
	q.Set("error", errCode)
	if errDesc != "" {
		q.Set("error_description", errDesc)
	}
	if state != "" {
		q.Set("state", state)
	}
	q.Set("iss", s.Issuer())
	u.RawQuery = q.Encode()
	return u.String()
}

func (s *Server) buildAuthorizationSuccessRedirect(redirectURI, code, state string) string {
	u, _ := url.Parse(redirectURI)
	q := u.Query()
	q.Set("code", code)
	if state != "" {
		q.Set("state", state)
	}
	q.Set("iss", s.Issuer())
	u.RawQuery = q.Encode()
	return u.String()
}

// handleRequest performs public pre-login OAuth authorization validation for the consent UI.
func (s *Server) handleRequest(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")

	q := r.Request.URL.Query()
	clientID := q.Get("client_id")
	redirectURI := q.Get("redirect_uri")
	responseType := cmp.Or(q.Get("response_type"), "code")
	codeChallenge := q.Get("code_challenge")
	codeChallengeMethod := q.Get("code_challenge_method")
	resource := q.Get("resource")
	scopeStr := q.Get("scope")
	state := q.Get("state")

	info, client, errCode, errDesc := s.validateAuthorizeParams(
		r.Request.Context(),
		r.RealIP(),
		clientID,
		redirectURI,
		responseType,
		codeChallenge,
		codeChallengeMethod,
		resource,
		scopeStr,
		state,
	)
	if errCode != "" {
		return s.respondAuthorizeParamError(r, client, redirectURI, state, errCode, errDesc, false)
	}

	return r.JSON(http.StatusOK, info)
}

func (s *Server) respondAuthorizeParamError(
	r *core.RequestEvent,
	client *resolvedClient,
	redirectURI, state, errCode, errDesc string,
	includeRedirectTo bool,
) error {
	payload := oauthErrorBody(errCode, errDesc)
	payload["message"] = errDesc
	if client != nil {
		back := s.buildAuthorizationErrorRedirect(redirectURI, errCode, errDesc, state)
		payload["back"] = back
		if includeRedirectTo {
			payload["redirect_to"] = back
		}
		return r.JSON(http.StatusBadRequest, payload)
	}
	status := http.StatusBadRequest
	if errCode == "temporarily_unavailable" {
		status = http.StatusTooManyRequests
	}
	return r.JSON(status, payload)
}

func (s *Server) isAuthorizedUser(user *core.Record) bool {
	if user == nil || user.Collection() == nil || user.Collection().Name != s.collections.Users {
		return false
	}
	if !s.cfg.Auth.EmailAuth.DisableEmailVerification && !user.Verified() {
		return false
	}
	if s.cfg.Auth.AllowEmail != nil && !s.cfg.Auth.AllowEmail(user.Email()) {
		return false
	}
	if s.cfg.Auth.IsAuthorizedUser != nil && !s.cfg.Auth.IsAuthorizedUser(user) {
		return false
	}
	return true
}

func (s *Server) handleConsent(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")

	if !s.isAuthorizedUser(r.Auth) {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "authorized user session required"))
	}

	var req ConsentRequest
	body, err := io.ReadAll(io.LimitReader(r.Request.Body, 32*1024))
	if err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "failed to read consent payload"))
	}
	if err := json.Unmarshal(body, &req); err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "malformed JSON consent payload"))
	}

	if expected := strings.TrimSpace(req.ExpectedUserID); expected != "" && expected != r.Auth.Id {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "active user session changed since consent page loaded"))
	}

	info, client, errCode, errDesc := s.validateAuthorizeParams(
		r.Request.Context(),
		r.RealIP(),
		req.ClientID,
		req.RedirectURI,
		"code",
		req.CodeChallenge,
		req.CodeChallengeMethod,
		req.Resource,
		req.Scope,
		req.State,
	)
	if errCode != "" {
		return s.respondAuthorizeParamError(r, client, req.RedirectURI, req.State, errCode, errDesc, true)
	}

	decision := strings.ToLower(strings.TrimSpace(req.Decision))
	if decision != "approve" && decision != "deny" {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "decision must be approve or deny"))
	}
	if decision == "deny" {
		redirectTo := s.buildAuthorizationErrorRedirect(info.RedirectURI, "access_denied", "The user denied the authorization request", info.State)
		return r.JSON(http.StatusOK, map[string]any{
			"decision":    "deny",
			"redirect_to": redirectTo,
			"issuer":      s.Issuer(),
		})
	}

	rawCode := s.tokenPrefix + "ac_" + randomHex(24)
	codeHash := sha256Hex(rawCode)

	col, err := s.app.FindCollectionByNameOrId(s.collections.Codes)
	if err != nil {
		return r.JSON(http.StatusInternalServerError, oauthErrorBody("server_error", "oauth codes collection unavailable"))
	}
	rec := core.NewRecord(col)
	rec.Set("code_hash", codeHash)
	rec.Set("client_id", info.ClientID)
	rec.Set("client_name", info.ClientName)
	rec.Set("user", r.Auth.Id)
	rec.Set("redirect_uri", info.RedirectURI)
	rec.Set("code_challenge", info.CodeChallenge)
	rec.Set("code_challenge_method", info.CodeChallengeMethod)
	rec.Set("resource", info.Resource)
	rec.Set("scopes", info.Scopes)
	rec.Set("expires", time.Now().UTC().Add(s.cfg.CodeTTL))
	rec.Set("used", false)
	if err := s.app.Save(rec); err != nil {
		return r.JSON(http.StatusInternalServerError, oauthErrorBody("server_error", "failed to save authorization code"))
	}

	redirectTo := s.buildAuthorizationSuccessRedirect(info.RedirectURI, rawCode, info.State)
	return r.JSON(http.StatusOK, map[string]any{
		"decision":    "approve",
		"redirect_to": redirectTo,
		"issuer":      s.Issuer(),
		"scopes":      info.Scopes,
		"resource":    info.Resource,
	})
}

func extractClientCredentials(r *http.Request) (clientID, clientSecret string, hasBasic, conflict bool) {
	basicID, basicSec, hasBasicAuth := r.BasicAuth()
	formID := strings.TrimSpace(r.Form.Get("client_id"))
	formSec := r.Form.Get("client_secret")

	if hasBasicAuth {
		if decodedID, err := url.QueryUnescape(basicID); err == nil {
			basicID = decodedID
		}
		if decodedSec, err := url.QueryUnescape(basicSec); err == nil {
			basicSec = decodedSec
		}
		basicID = strings.TrimSpace(basicID)
	}
	if hasBasicAuth && basicID != "" && formID != "" && basicID != formID {
		return "", "", hasBasicAuth, true
	}
	clientID = cmp.Or(basicID, formID)
	clientSecret = cmp.Or(basicSec, formSec)
	return clientID, clientSecret, hasBasicAuth, false
}

func verifyResolvedClientAuth(client *resolvedClient, clientSecret string) error {
	switch client.TokenEndpointAuthMethod {
	case "client_secret_basic", "client_secret_post":
		if clientSecret == "" || client.ClientSecretHash == "" {
			return errors.New("client_secret is required")
		}
		providedHash := sha256Hex(clientSecret)
		if subtle.ConstantTimeCompare([]byte(providedHash), []byte(client.ClientSecretHash)) != 1 {
			return errors.New("invalid client credentials")
		}
		return nil
	case "none", "":
		return nil
	default:
		return errors.New("unsupported client authentication method")
	}
}

func (s *Server) authenticateTokenClient(r *core.RequestEvent) (*resolvedClient, int, map[string]any) {
	clientID, clientSecret, _, conflict := extractClientCredentials(r.Request)
	if conflict {
		return nil, http.StatusBadRequest, oauthErrorBody("invalid_request", "conflicting client_id in Basic auth and form body")
	}
	if clientID == "" {
		return nil, http.StatusUnauthorized, oauthErrorBody("invalid_client", "client_id is required")
	}

	client, err := s.resolveClient(r.Request.Context(), clientID, r.RealIP())
	if err != nil {
		if errors.Is(err, errRateLimited) {
			return nil, http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", err.Error())
		}
		return nil, http.StatusUnauthorized, oauthErrorBody("invalid_client", err.Error())
	}

	if err := verifyResolvedClientAuth(client, clientSecret); err != nil {
		return nil, http.StatusUnauthorized, oauthErrorBody("invalid_client", err.Error())
	}
	return client, http.StatusOK, nil
}

func (s *Server) handleToken(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")

	r.Request.Body = http.MaxBytesReader(r.Response, r.Request.Body, MaxCIMDBytes)
	if err := r.Request.ParseForm(); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "malformed form body"))
		return nil
	}

	// Key on the IP alone: a caller-chosen client_id would give each value a fresh budget and a key up to the body size.
	if !s.spend("token:"+cmp.Or(r.RealIP(), "unknown"), 300) {
		writeCORSJSON(r.Response, http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "token rate limit exceeded"))
		return nil
	}
	grantType := strings.TrimSpace(r.Request.Form.Get("grant_type"))
	if grantType == GrantTypeDeviceCode && s.cfg.DeviceVerificationPath != "" {
		return s.handleDeviceExchange(r)
	}
	if grantType == GrantTypeJWTBearer {
		if s.cfg.EnterpriseAuth == nil {
			writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("unsupported_grant_type", "jwt-bearer grant is not enabled"))
			return nil
		}
		return s.handleJWTBearerGrant(r)
	}
	if grantType != "authorization_code" && grantType != "refresh_token" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("unsupported_grant_type", fmt.Sprintf("grant_type %q is not supported", grantType)))
		return nil
	}

	client, status, errBody := s.authenticateTokenClient(r)
	if errBody != nil {
		if status == http.StatusUnauthorized {
			r.Response.Header().Set("WWW-Authenticate", `Basic realm="pbauth OAuth"`)
		}
		writeCORSJSON(r.Response, status, errBody)
		return nil
	}

	if grantType == "authorization_code" {
		return s.handleAuthorizationCodeExchange(r, client)
	}
	return s.handleRefreshTokenExchange(r, client)
}

func (s *Server) handleAuthorizationCodeExchange(r *core.RequestEvent, client *resolvedClient) error {
	rawCode := strings.TrimSpace(r.Request.Form.Get("code"))
	if rawCode == "" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "code is required"))
		return nil
	}
	codeVerifier := strings.TrimSpace(r.Request.Form.Get("code_verifier"))
	if codeVerifier == "" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "PKCE code_verifier is required"))
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	codeHash := sha256Hex(rawCode)
	var outcome tokenOutcome
	err := s.app.RunInTransaction(func(tx core.App) error {
		codeRec, err := tx.FindFirstRecordByData(s.collections.Codes, "code_hash", codeHash)
		if err != nil || codeRec == nil {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "unknown or expired authorization code")}
			return nil
		}

		// OAuth 2.1 Section 4.1.2: codes are single-use. Replaying a code revokes its issued grant.
		if codeRec.GetBool("used") {
			if prevTokenID := strings.TrimSpace(codeRec.GetString("token_id")); prevTokenID != "" {
				if tokRec, err := tx.FindFirstRecordByData(s.collections.Tokens, "token_id", prevTokenID); err == nil && tokRec != nil && !tokRec.GetBool("revoked") {
					tokRec.Set("revoked", true)
					if err := tx.Save(tokRec); err != nil {
						return err
					}
				}
			}
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "authorization code has already been used")}
			return nil
		}

		// Consume the code immediately so any validation failure below prevents reuse.
		codeRec.Set("used", true)
		if err := tx.Save(codeRec); err != nil {
			return err
		}

		if time.Now().UTC().After(codeRec.GetDateTime("expires").Time()) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "authorization code has expired")}
			return nil
		}
		if codeRec.GetString("client_id") != client.ClientID {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "authorization code was not issued to this client_id")}
			return nil
		}

		// OAuth 2.1 allows omitting redirect_uri at token exchange when PKCE binds the client,
		// but if redirect_uri is sent, it must exact-match the authorization request's redirect_uri.
		if r.Request.Form.Has("redirect_uri") {
			redirectURI := strings.TrimSpace(r.Request.Form.Get("redirect_uri"))
			if redirectURI != codeRec.GetString("redirect_uri") {
				outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "redirect_uri does not match authorization request")}
				return nil
			}
		}

		if codeRec.GetString("code_challenge_method") != "S256" || !isValidCodeVerifier(codeVerifier) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "invalid PKCE code_verifier")}
			return nil
		}
		sum := sha256.Sum256([]byte(codeVerifier))
		computedChallenge := base64.RawURLEncoding.EncodeToString(sum[:])
		expectedChallenge := codeRec.GetString("code_challenge")
		if subtle.ConstantTimeCompare([]byte(computedChallenge), []byte(expectedChallenge)) != 1 {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "PKCE S256 verification failed")}
			return nil
		}

		boundResource := codeRec.GetString("resource")
		if !s.matchesRequestedResource(r.Request.Form.Get("resource"), boundResource) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_target", "resource parameter does not match authorized resource")}
			return nil
		}

		outcome, err = s.issueGrant(tx, codeRec, client, rawCode)
		if err != nil || outcome.errBody != nil {
			return err
		}
		codeRec.Set("token_id", outcome.grant.GetString("token_id"))
		return tx.Save(codeRec)
	})
	return writeGrantOutcome(r, outcome, err)
}

// issueGrant runs in the transaction that consumes the authorization.
func (s *Server) issueGrant(tx core.App, request *core.Record, client *resolvedClient, credential string) (tokenOutcome, error) {
	userRec, err := tx.FindRecordById(s.collections.Users, strings.TrimSpace(request.GetString("user")))
	if err != nil || !s.isAuthorizedUser(userRec) {
		return tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "user is not authorized")}, nil
	}

	var scopes []string
	_ = request.UnmarshalJSONField("scopes", &scopes)
	if len(scopes) == 0 {
		scopes = slices.Clone(s.defaultScopes)
	}

	clientName := cmp.Or(request.GetString("client_name"), client.ClientName)
	allowRefresh := !slices.Contains(client.GrantTypes, GrantTypeDeviceCode) || slices.Contains(client.GrantTypes, "refresh_token")
	return s.saveGrant(tx, client.ClientID, clientName, request.GetString("label"), userRec.Id, request.GetString("resource"), scopes, allowRefresh, credential)
}

// saveGrant derives the tokens from the redeemed credential, so a lost response can be repeated without storing them.
func (s *Server) saveGrant(tx core.App, clientID, clientName, label, userID, resource string, scopes []string, allowRefresh bool, credential string) (tokenOutcome, error) {
	secret := randomHex(32)
	accessToken, refreshToken := s.deriveTokens(secret, credential)
	tokenID := "grant_" + randomHex(16)

	tokCol, err := tx.FindCollectionByNameOrId(s.collections.Tokens)
	if err != nil {
		return tokenOutcome{}, err
	}
	now := time.Now().UTC()

	tokRec := core.NewRecord(tokCol)
	tokRec.Set("token_id", tokenID)
	tokRec.Set("access_token_hash", sha256Hex(accessToken))
	tokRec.Set("grant_secret", secret)
	if allowRefresh {
		tokRec.Set("refresh_token_hash", sha256Hex(refreshToken))
		tokRec.Set("refresh_token_history", []string{})
		tokRec.Set("refresh_expires", now.Add(s.cfg.RefreshTokenTTL))
	} else {
		refreshToken = ""
	}
	tokRec.Set("client_id", clientID)
	tokRec.Set("client_name", clientName)
	tokRec.Set("label", label)
	tokRec.Set("user", userID)
	tokRec.Set("resource", resource)
	tokRec.Set("scopes", scopes)
	tokRec.Set("access_expires", now.Add(s.cfg.AccessTokenTTL))
	tokRec.Set("revoked", false)
	if err := tx.Save(tokRec); err != nil {
		return tokenOutcome{}, err
	}

	return tokenOutcome{grant: tokRec, access: accessToken, refresh: refreshToken, remaining: s.cfg.AccessTokenTTL}, nil
}

func writeGrantOutcome(r *core.RequestEvent, outcome tokenOutcome, err error) error {
	if err != nil {
		writeCORSJSON(r.Response, http.StatusInternalServerError, oauthErrorBody("server_error", "failed to issue token"))
		return nil
	}
	if outcome.errBody != nil {
		writeCORSJSON(r.Response, outcome.status, outcome.errBody)
		return nil
	}
	writeTokenResponse(r.Response, outcome.grant, outcome.access, outcome.refresh, outcome.remaining)
	return nil
}

func (s *Server) handleRefreshTokenExchange(r *core.RequestEvent, client *resolvedClient) error {
	rawRefresh := strings.TrimSpace(r.Request.Form.Get("refresh_token"))
	if rawRefresh == "" {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "refresh_token is required"))
		return nil
	}
	refreshHash := sha256Hex(rawRefresh)
	now := time.Now().UTC()
	requestedResource := r.Request.Form.Get("resource")
	reqScopeStr := strings.TrimSpace(r.Request.Form.Get("scope"))

	s.mu.Lock()
	defer s.mu.Unlock()

	var outcome tokenOutcome
	err := s.app.RunInTransaction(func(tx core.App) error {
		if replayedRec, err := tx.FindFirstRecordByData(s.collections.Tokens, "prev_refresh_token_hash", refreshHash); err == nil && replayedRec != nil {
			rotatedAt := replayedRec.GetDateTime("rotated_at").Time()
			grace := s.cfg.RefreshReplayGrace
			if replayedRec.GetString("client_id") == client.ClientID &&
				grace > 0 && !rotatedAt.IsZero() && now.Sub(rotatedAt) <= grace &&
				!now.After(replayedRec.GetDateTime("refresh_expires").Time()) &&
				s.matchesRequestedResource(requestedResource, replayedRec.GetString("resource")) {
				if replayed, ok := s.replayGrant(tx, replayedRec, rawRefresh); ok {
					outcome = replayed
					return nil
				}
			}
			if !replayedRec.GetBool("revoked") {
				replayedRec.Set("revoked", true)
				if err := tx.Save(replayedRec); err != nil {
					return err
				}
			}
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "refresh_token has already been rotated")}
			return nil
		}

		tokRec, err := tx.FindFirstRecordByData(s.collections.Tokens, "refresh_token_hash", refreshHash)
		if err != nil || tokRec == nil {
			var historyRecs []*core.Record
			if err := tx.RecordQuery(s.collections.Tokens).
				AndWhere(dbx.NewExp(refreshHistoryExpr, dbx.Params{"h": refreshHash})).
				Limit(1).
				All(&historyRecs); err == nil && len(historyRecs) > 0 {
				replayedRec := historyRecs[0]
				if !replayedRec.GetBool("revoked") {
					replayedRec.Set("revoked", true)
					if err := tx.Save(replayedRec); err != nil {
						return err
					}
				}
				outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "refresh_token has already been rotated")}
				return nil
			}
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "unknown refresh_token")}
			return nil
		}
		if tokRec.GetBool("revoked") {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "token grant has been revoked")}
			return nil
		}
		if now.After(tokRec.GetDateTime("refresh_expires").Time()) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "refresh_token has expired")}
			return nil
		}
		if tokRec.GetString("client_id") != client.ClientID {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "refresh_token was not issued to this client_id")}
			return nil
		}
		userRec, err := tx.FindRecordById(s.collections.Users, strings.TrimSpace(tokRec.GetString("user")))
		if err != nil || !s.isAuthorizedUser(userRec) {
			tokRec.Set("revoked", true)
			if err := tx.Save(tokRec); err != nil {
				return err
			}
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_grant", "user is not authorized")}
			return nil
		}
		if !s.matchesRequestedResource(requestedResource, tokRec.GetString("resource")) {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_target", "resource parameter does not match authorized resource")}
			return nil
		}

		var grantedScopes []string
		_ = tokRec.UnmarshalJSONField("scopes", &grantedScopes)
		activeScopes, err := s.parseAndValidateScopes(reqScopeStr, grantedScopes)
		if err != nil {
			outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_scope", err.Error())}
			return nil
		}
		for _, rs := range activeScopes {
			if !slices.Contains(grantedScopes, rs) {
				outcome = tokenOutcome{status: http.StatusBadRequest, errBody: oauthErrorBody("invalid_scope", fmt.Sprintf("requested scope %q exceeds original grant", rs))}
				return nil
			}
		}

		secret := tokRec.GetString("grant_secret")
		if secret == "" {
			secret = randomHex(32)
			tokRec.Set("grant_secret", secret)
		}
		var history []string
		_ = tokRec.UnmarshalJSONField("refresh_token_history", &history)
		if !slices.Contains(history, refreshHash) {
			history = append(history, refreshHash)
		}
		if len(history) > maxRefreshTokenHistory {
			history = history[len(history)-maxRefreshTokenHistory:]
		}

		newAccessToken, newRefreshToken := s.deriveTokens(secret, rawRefresh)
		tokRec.Set("prev_refresh_token_hash", refreshHash)
		tokRec.Set("refresh_token_history", history)
		tokRec.Set("rotated_at", now)
		tokRec.Set("access_token_hash", sha256Hex(newAccessToken))
		tokRec.Set("refresh_token_hash", sha256Hex(newRefreshToken))
		tokRec.Set("scopes", activeScopes)
		tokRec.Set("access_expires", now.Add(s.cfg.AccessTokenTTL))
		tokRec.Set("refresh_expires", now.Add(s.cfg.RefreshTokenTTL))
		if err := tx.Save(tokRec); err != nil {
			return err
		}

		outcome = tokenOutcome{
			status:    http.StatusOK,
			grant:     tokRec,
			access:    newAccessToken,
			refresh:   newRefreshToken,
			remaining: s.cfg.AccessTokenTTL,
		}
		return nil
	})
	return writeGrantOutcome(r, outcome, err)
}

// replayGrant repeats the response that exchanged credential, unless the grant was revoked or its tokens rotated since.
func (s *Server) replayGrant(tx core.App, grant *core.Record, credential string) (tokenOutcome, bool) {
	access, refresh := s.deriveTokens(grant.GetString("grant_secret"), credential)
	if grant.GetBool("revoked") || grant.GetString("access_token_hash") != sha256Hex(access) {
		return tokenOutcome{}, false
	}
	user, err := tx.FindRecordById(s.collections.Users, grant.GetString("user"))
	if err != nil || !s.isAuthorizedUser(user) {
		return tokenOutcome{}, false
	}
	if grant.GetString("refresh_token_hash") == "" {
		refresh = ""
	}
	return tokenOutcome{grant: grant, access: access, refresh: refresh, remaining: time.Until(grant.GetDateTime("access_expires").Time())}, true
}

func (s *Server) deriveTokens(secret, credential string) (accessToken, refreshToken string) {
	derive := func(purpose string) string {
		mac := hmac.New(sha256.New, []byte(secret))
		_, _ = io.WriteString(mac, credential+":"+purpose)
		return hex.EncodeToString(mac.Sum(nil))
	}
	return s.tokenPrefix + "at_" + derive("access"), s.tokenPrefix + "rt_" + derive("refresh")
}

func writeTokenResponse(w http.ResponseWriter, grant *core.Record, accessToken, refreshToken string, remaining time.Duration) {
	var scopes []string
	_ = grant.UnmarshalJSONField("scopes", &scopes)
	payload := map[string]any{
		"access_token": accessToken,
		"token_type":   "Bearer",
		"expires_in":   max(0, int(remaining.Seconds())),
		"scope":        strings.Join(scopes, " "),
		"resource":     grant.GetString("resource"),
	}
	if refreshToken != "" {
		payload["refresh_token"] = refreshToken
	}
	writeCORSJSON(w, http.StatusOK, payload)
}

func (s *Server) handleRevoke(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")

	if !s.spend("revoke:"+cmp.Or(r.RealIP(), "unknown"), 60) {
		writeCORSJSON(r.Response, http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "revocation rate limit exceeded"))
		return nil
	}
	r.Request.Body = http.MaxBytesReader(r.Response, r.Request.Body, MaxCIMDBytes)
	if err := r.Request.ParseForm(); err != nil {
		writeCORSJSON(r.Response, http.StatusBadRequest, oauthErrorBody("invalid_request", "malformed form body"))
		return nil
	}
	rawToken := strings.TrimSpace(r.Request.Form.Get("token"))
	if rawToken == "" {
		writeCORSJSON(r.Response, http.StatusOK, map[string]any{"revoked": false})
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	h := sha256Hex(rawToken)
	formClientID := strings.TrimSpace(r.Request.Form.Get("client_id"))
	err := s.app.RunInTransaction(func(tx core.App) error {
		var records []*core.Record
		if err := tx.RecordQuery(s.collections.Tokens).AndWhere(dbx.Or(
			dbx.HashExp{"access_token_hash": h},
			dbx.HashExp{"refresh_token_hash": h},
			dbx.HashExp{"prev_refresh_token_hash": h},
			dbx.NewExp(refreshHistoryExpr, dbx.Params{"h": h}),
		)).Limit(5).All(&records); err != nil {
			return err
		}
		for _, rec := range records {
			if formClientID != "" && rec.GetString("client_id") != formClientID {
				continue
			}
			if !rec.GetBool("revoked") {
				rec.Set("revoked", true)
				if err := tx.Save(rec); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		writeCORSJSON(r.Response, http.StatusInternalServerError, oauthErrorBody("server_error", "failed to revoke token"))
		return nil
	}
	writeCORSJSON(r.Response, http.StatusOK, map[string]any{"status": "ok"})
	return nil
}

// handleUserInfo uses the same active grant and user policy as the protected resource.
func (s *Server) handleUserInfo(r *core.RequestEvent) error {
	r.Response.Header().Set("Cache-Control", "no-store")
	r.Response.Header().Set("Pragma", "no-cache")
	token, _ := extractBearerToken(r.Request.Header.Get("Authorization"))
	info, err := s.VerifyAccessToken(r.Request.Context(), token, r.Request)
	if err != nil {
		r.Response.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		writeCORSJSON(r.Response, http.StatusUnauthorized, oauthErrorBody("invalid_token", "an active access token is required"))
		return nil
	}
	if !info.HasScope("openid") {
		r.Response.Header().Set("WWW-Authenticate", `Bearer error="insufficient_scope", scope="openid"`)
		writeCORSJSON(r.Response, http.StatusForbidden, oauthErrorBody("insufficient_scope", "openid scope required"))
		return nil
	}
	claims := map[string]any{"sub": info.UserID, "client_id": info.ClientID, "resource": info.Resource, "scope": strings.Join(info.Scopes, " ")}
	if info.HasScope("email") {
		claims["email"] = info.User.Email()
		claims["email_verified"] = info.User.Verified()
	}
	if name := info.User.GetString("name"); name != "" && info.HasScope("profile") {
		claims["name"] = name
	}
	writeCORSJSON(r.Response, 200, claims)
	return nil
}

func (s *Server) handleListGrants(r *core.RequestEvent) error {
	if !s.isAuthorizedUser(r.Auth) {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "authorized user session required"))
	}
	records, err := s.app.FindRecordsByFilter(
		s.collections.Tokens,
		"user = {:uid} && revoked = false",
		"-created",
		100,
		0,
		dbx.Params{"uid": r.Auth.Id},
	)
	if err != nil {
		return r.JSON(http.StatusOK, map[string]any{"grants": []any{}})
	}
	grants := make([]map[string]any, 0, len(records))
	for _, rec := range records {
		var scopes []string
		_ = rec.UnmarshalJSONField("scopes", &scopes)
		clientID := rec.GetString("client_id")
		var clientHost string
		if IsCIMDClientID(clientID, s.cfg.AllowLoopbackCIMDHTTP, s.cfg.MaxClientIDLen) {
			if cu, err := url.Parse(clientID); err == nil {
				clientHost = cu.Hostname()
			}
		}
		grant := map[string]any{
			"id":             rec.GetString("token_id"),
			"client_id":      clientID,
			"client_name":    rec.GetString("client_name"),
			"resource":       rec.GetString("resource"),
			"scopes":         scopes,
			"access_expires": rec.GetDateTime("access_expires").Time().UTC().Format(time.RFC3339),
			"created":        rec.GetDateTime("created").Time().UTC().Format(time.RFC3339),
		}
		if label := rec.GetString("label"); label != "" {
			grant["label"] = label
		}
		if clientHost != "" {
			grant["client_host"] = clientHost
		}
		if refExp := rec.GetDateTime("refresh_expires"); !refExp.IsZero() {
			grant["refresh_expires"] = refExp.Time().UTC().Format(time.RFC3339)
		}
		if used := rec.GetDateTime("last_used_at"); !used.IsZero() {
			grant["last_used_at"] = used.Time().UTC().Format(time.RFC3339)
		}
		grants = append(grants, grant)
	}
	return r.JSON(http.StatusOK, map[string]any{"grants": grants})
}

func isDisallowedLabelRune(r rune) bool {
	return unicode.IsControl(r) ||
		r == 0xFEFF ||
		r == 0x061C || r == 0x200E || r == 0x200F ||
		(r >= 0x202A && r <= 0x202E) ||
		(r >= 0x2066 && r <= 0x2069)
}

func normalizeGrantLabel(raw string) (string, error) {
	for _, r := range raw {
		if isDisallowedLabelRune(r) {
			return "", errors.New("label must not contain control or formatting characters")
		}
	}
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > 80 {
		return "", errors.New("label must be 80 characters or fewer")
	}
	return trimmed, nil
}

func (s *Server) updateUserGrant(userID, grantID string, mutate func(*core.Record) (ok, changed bool)) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, err := s.app.FindFirstRecordByData(s.collections.Tokens, "token_id", grantID)
	if err != nil || rec.GetString("user") != userID {
		return false, nil
	}
	ok, changed := mutate(rec)
	if !ok || !changed {
		return ok, nil
	}
	return true, s.app.Save(rec)
}

func (s *Server) handleRenameGrant(r *core.RequestEvent) error {
	if !s.isAuthorizedUser(r.Auth) {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "authorized user session required"))
	}
	if !s.spend("grant-rename:"+r.Auth.Id, 60) {
		return r.JSON(http.StatusTooManyRequests, oauthErrorBody("temporarily_unavailable", "too many rename requests"))
	}
	grantID := strings.TrimSpace(r.Request.PathValue("id"))
	if grantID == "" {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "grant id is required"))
	}
	var req struct {
		Label *string `json:"label"`
	}
	r.Request.Body = http.MaxBytesReader(r.Response, r.Request.Body, 4096)
	if err := r.BindBody(&req); err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "invalid request body"))
	}
	if req.Label == nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "label is required"))
	}
	label, err := normalizeGrantLabel(*req.Label)
	if err != nil {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", err.Error()))
	}

	found, saveErr := s.updateUserGrant(r.Auth.Id, grantID, func(rec *core.Record) (bool, bool) {
		if rec.GetBool("revoked") {
			return false, false
		}
		if rec.GetString("label") == label {
			return true, false
		}
		rec.Set("label", label)
		return true, true
	})
	if !found {
		return r.JSON(http.StatusNotFound, oauthErrorBody("not_found", "grant not found"))
	}
	if saveErr != nil {
		return r.JSON(http.StatusInternalServerError, oauthErrorBody("server_error", "failed to rename grant"))
	}
	return r.JSON(http.StatusOK, map[string]any{"id": grantID, "label": label})
}

func (s *Server) handleRevokeGrant(r *core.RequestEvent) error {
	if !s.isAuthorizedUser(r.Auth) {
		return r.JSON(http.StatusForbidden, oauthErrorBody("access_denied", "authorized user session required"))
	}
	grantID := strings.TrimSpace(r.Request.PathValue("id"))
	if grantID == "" {
		return r.JSON(http.StatusBadRequest, oauthErrorBody("invalid_request", "grant id is required"))
	}

	found, saveErr := s.updateUserGrant(r.Auth.Id, grantID, func(rec *core.Record) (bool, bool) {
		if rec.GetBool("revoked") {
			return true, false
		}
		rec.Set("revoked", true)
		return true, true
	})
	if !found {
		return r.JSON(http.StatusNotFound, oauthErrorBody("not_found", "grant not found"))
	}
	if saveErr != nil {
		return r.JSON(http.StatusInternalServerError, oauthErrorBody("server_error", "failed to revoke grant"))
	}
	return r.JSON(http.StatusOK, map[string]any{"revoked": true, "id": grantID})
}

func oauthErrorBody(code, description string) map[string]any {
	out := map[string]any{"error": code}
	if strings.TrimSpace(description) != "" {
		out["error_description"] = description
	}
	return out
}

func writeCORSJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeCORSPreflight(w http.ResponseWriter, methods string) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", methods)
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version")
	w.WriteHeader(http.StatusNoContent)
}

func randomHex(numBytes int) string {
	b := make([]byte, numBytes)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return hex.EncodeToString(b)
}

func sha256Hex(input string) string {
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:])
}
