package oauth

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
)

const (
	// DefaultRoutePrefix is the default mount prefix for OAuth endpoints.
	DefaultRoutePrefix = "/oauth"
	// DefaultResourcePath is the default protected MCP resource endpoint path.
	DefaultResourcePath = "/mcp"
	// DefaultTokenPrefix is prepended to opaque OAuth codes, access tokens, and refresh tokens.
	DefaultTokenPrefix = "pbo_"

	// DefaultCodeTTL is the lifetime of an authorization code.
	DefaultCodeTTL = 5 * time.Minute
	// DefaultAccessTokenTTL is the lifetime of an issued OAuth access token.
	DefaultAccessTokenTTL = 1 * time.Hour
	// DefaultRefreshTokenTTL is the lifetime of a refresh token.
	DefaultRefreshTokenTTL = 30 * 24 * time.Hour
	// DefaultRefreshReplayGrace is the grace window during which a lost-response refresh retry succeeds.
	DefaultRefreshReplayGrace = 60 * time.Second

	// DefaultMaxCIMDRedirectURIs bounds the number of redirect URIs accepted in a CIMD document.
	DefaultMaxCIMDRedirectURIs = 25
	// DefaultMaxDCRRedirectURIs bounds the number of redirect URIs accepted in dynamic registration.
	DefaultMaxDCRRedirectURIs = 5
	// DefaultMaxClientIDLen bounds client_id lengths.
	DefaultMaxClientIDLen = 512

	// GrantTypeDeviceCode is the RFC 8628 device authorization grant.
	GrantTypeDeviceCode = "urn:ietf:params:oauth:grant-type:device_code"

	// GrantTypeJWTBearer is the RFC 7523 / SEP-990 ID-JAG grant type.
	GrantTypeJWTBearer = "urn:ietf:params:oauth:grant-type:jwt-bearer"
	// IDJAGTokenType is the required JWT header typ for SEP-990 ID-JAG assertions.
	IDJAGTokenType = "oauth-id-jag+jwt"
	// ServerCardSchemaURL is the canonical JSON Schema URI for SEP-2127 server cards.
	ServerCardSchemaURL = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json"

	// DefaultClientsCollection is the default collection name for OAuth clients.
	DefaultClientsCollection = "pb_oauth_clients"
	// DefaultCodesCollection is the default collection name for authorization codes.
	DefaultCodesCollection = "pb_oauth_codes"
	// DefaultTokensCollection is the default collection name for OAuth grants/tokens.
	DefaultTokensCollection = "pb_oauth_tokens"
	// DefaultJTIsCollection is the default collection name for redeemed ID-JAG JTIs.
	DefaultJTIsCollection = "pb_oauth_jtis"
)

// Scope describes an OAuth 2.1 scope advertised by the authorization server and consent UI.
type Scope struct {
	Name        string `json:"name"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Default     bool   `json:"default,omitempty"`
}

// ClientMetadata describes a predefined or CIMD-resolved OAuth 2.1 client.
type ClientMetadata struct {
	ClientID                string   `json:"client_id"`
	ClientName              string   `json:"client_name"`
	ClientURI               string   `json:"client_uri,omitempty"`
	RedirectURIs            []string `json:"redirect_uris"`
	GrantTypes              []string `json:"grant_types,omitempty"`
	ResponseTypes           []string `json:"response_types,omitempty"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method,omitempty"`
	Scope                   string   `json:"scope,omitempty"`
}

// CollectionNames configures the PocketBase collection names used by the OAuth server.
// Setting custom names preserves compatibility with existing database schemas.
type CollectionNames struct {
	Clients string
	Codes   string
	Tokens  string
	JTIs    string
	Users   string
}

func (c CollectionNames) withDefaults(authCollection string) CollectionNames {
	if strings.TrimSpace(c.Clients) == "" {
		c.Clients = DefaultClientsCollection
	}
	if strings.TrimSpace(c.Codes) == "" {
		c.Codes = DefaultCodesCollection
	}
	if strings.TrimSpace(c.Tokens) == "" {
		c.Tokens = DefaultTokensCollection
	}
	if strings.TrimSpace(c.JTIs) == "" {
		c.JTIs = DefaultJTIsCollection
	}
	if strings.TrimSpace(c.Users) == "" {
		if strings.TrimSpace(authCollection) != "" {
			c.Users = strings.TrimSpace(authCollection)
		} else {
			c.Users = "users"
		}
	}
	return c
}

// ServerCardIcon describes an icon entry in a SEP-2127 Server Card.
type ServerCardIcon struct {
	Src      string   `json:"src"`
	MIMEType string   `json:"mimeType,omitempty"`
	Sizes    []string `json:"sizes,omitempty"`
	Theme    string   `json:"theme,omitempty"`
}

// ServerCardRemote describes a transport remote endpoint in a SEP-2127 Server Card.
type ServerCardRemote struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}

// ServerCard defines static SEP-2127 pre-connection metadata published at
// <ResourcePath>/server-card and /.well-known/ai-catalog.json.
type ServerCard struct {
	Schema      string             `json:"$schema,omitempty"`
	Name        string             `json:"name"`
	Title       string             `json:"title,omitempty"`
	Description string             `json:"description,omitempty"`
	Version     string             `json:"version"`
	WebsiteURL  string             `json:"websiteUrl,omitempty"`
	Icons       []ServerCardIcon   `json:"icons,omitempty"`
	Remotes     []ServerCardRemote `json:"remotes,omitempty"`
}

// TokenInfo describes the authenticated caller associated with a validated bearer token.
type TokenInfo struct {
	UserID     string
	User       *core.Record
	Scopes     []string
	Expiration time.Time
	TokenID    string
	ClientID   string
	ClientName string
	Resource   string
	Extra      map[string]any
}

// HasScope reports whether the token carries scope.
func (t *TokenInfo) HasScope(scope string) bool {
	if t == nil {
		return false
	}
	return slices.Contains(t.Scopes, scope)
}

// HasAllScopes reports whether the token carries every scope in required.
func (t *TokenInfo) HasAllScopes(required ...string) bool {
	if t == nil {
		return false
	}
	for _, s := range required {
		if !slices.Contains(t.Scopes, s) {
			return false
		}
	}
	return true
}

// TokenVerifier validates non-OAuth fallback bearer tokens (such as PocketBase JWTs) when configured.
type TokenVerifier func(ctx context.Context, token string, req *http.Request) (*TokenInfo, error)

// TrustedIssuer describes an allowlisted SEP-990 ID-JAG issuer and tenant boundary.
type TrustedIssuer struct {
	Issuer         string
	TenantID       string
	AllowedScopes  []string
	AllowedClients []string
}

// SubjectClaims contains the verified claims extracted from an ID-JAG assertion.
type SubjectClaims struct {
	Issuer        string
	TenantID      string
	Subject       string
	Email         string
	EmailVerified bool
	ClientID      string
	Scopes        []string
	RawClaims     jwt.MapClaims
}

// EnterpriseConfig enables SEP-990 Enterprise-Managed Authorization (ID-JAG / jwt-bearer).
type EnterpriseConfig struct {
	// TrustedIssuerResolver matches an exact issuer URL to a TrustedIssuer.
	// Return nil, nil when the issuer is unknown or untrusted.
	TrustedIssuerResolver func(ctx context.Context, issuer string) (*TrustedIssuer, error)

	// ResolveSubject resolves an existing active PocketBase user for the verified claims inside tx.
	// Never auto-provisions cross-tenant accounts, returning nil and an error when not a member.
	ResolveSubject func(ctx context.Context, tx core.App, claims SubjectClaims) (*core.Record, error)

	// MaxAssertionLifetime caps (exp - iat). Defaults to 300 seconds.
	MaxAssertionLifetime time.Duration
	// ClockSkew bounds exp/iat/nbf checks. Defaults to 30 seconds.
	ClockSkew time.Duration
	// JWKSCacheTTL caches fetched signing keys per (iss, kid). Defaults to 15 minutes.
	JWKSCacheTTL time.Duration
	// JWKSHTTPClient optionally overrides the SSRF-safe HTTP client used for discovery and JWKS fetches.
	JWKSHTTPClient *http.Client
	// AllowLoopbackDiscoveryHTTP permits HTTP/loopback issuer discovery and JWKS fetches for tests.
	AllowLoopbackDiscoveryHTTP bool
}

// SingleTenantIssuer returns a TrustedIssuerResolver accepting only exactURL.
func SingleTenantIssuer(exactURL string, allowedScopes ...string) func(context.Context, string) (*TrustedIssuer, error) {
	pinned := strings.TrimRight(strings.TrimSpace(exactURL), "/")
	scopes := slices.Clone(allowedScopes)
	return func(_ context.Context, issuer string) (*TrustedIssuer, error) {
		if pinned == "" || issuer != pinned {
			return nil, nil
		}
		return &TrustedIssuer{
			Issuer:        pinned,
			AllowedScopes: scopes,
		}, nil
	}
}

// Config configures the PocketBase OAuth 2.1 server and protected HTTP middleware.
type Config struct {
	// Auth reuses pbauth settings such as Collection, IsAuthorizedUser, AllowEmail, and RoutePrefix.
	Auth pbauth.Config

	// PublicURL pins the public base URL used as OAuth issuer and to build metadata URLs.
	// Falls back to PUBLIC_URL env var and then app.Settings().Meta.AppURL.
	PublicURL string

	// RoutePrefix is the mount prefix for OAuth endpoints (/register, /request, /consent, /token, /revoke, /grants).
	// Defaults to "/oauth".
	RoutePrefix string

	// AuthorizePath overrides the browser authorization_endpoint path advertised in ASM.
	// Defaults to "<RoutePrefix>/authorize".
	AuthorizePath string

	// DeviceVerificationPath enables RFC 8628 for predefined public clients that list
	// GrantTypeDeviceCode. The app serves the signed-in confirmation page at this path.
	DeviceVerificationPath string

	// EnableUserInfo exposes scoped identity claims for OAuth access tokens with openid.
	EnableUserInfo bool

	// ResourcePath is the primary protected resource path (for example "/mcp"). Defaults to "/mcp".
	ResourcePath string

	// ResourceAliases lists additional protected resource paths accepted during resource binding
	// and published under /.well-known/oauth-protected-resource<alias>.
	ResourceAliases []string

	ResourceName          string
	ResourceDocumentation string
	ResourcePolicyURI     string
	ServiceDocumentation  string
	OpPolicyURI           string

	// Scopes defines supported application scopes. Defaults to a single "mcp" scope when empty.
	Scopes []Scope

	// EnableDCR controls whether POST <RoutePrefix>/register is mounted and advertised. Defaults to true.
	EnableDCR *bool

	// PredefinedClients serves as offline/network-failure fallback for URL client_ids (never shadowing
	// live CIMD fetches) and primary lookup for non-URL aliases. Defaults to DefaultMCPClients() when nil.
	PredefinedClients map[string]ClientMetadata

	// TokenPrefix sets the prefix on issued authorization codes and bearer/refresh tokens. Defaults to "pbo_".
	TokenPrefix string

	// Collections overrides the four OAuth collection names and the target users collection.
	Collections CollectionNames

	CodeTTL            time.Duration
	AccessTokenTTL     time.Duration
	RefreshTokenTTL    time.Duration
	RefreshReplayGrace time.Duration

	MaxCIMDRedirectURIs int
	MaxDCRRedirectURIs  int
	MaxClientIDLen      int

	AllowLoopbackCIMDHTTP bool
	CIMDHTTPClient        *http.Client

	// ServerCard optionally enables SEP-2127 static metadata at <ResourcePath>/server-card
	// and /.well-known/ai-catalog.json.
	ServerCard *ServerCard

	// ExtraTokenVerifier optionally validates non-pbo_ bearer tokens (for example PocketBase user JWTs).
	ExtraTokenVerifier TokenVerifier

	// EnterpriseAuth optionally enables SEP-990 ID-JAG (urn:ietf:params:oauth:grant-type:jwt-bearer).
	EnterpriseAuth *EnterpriseConfig
}

// DefaultMCPClients returns predefined client metadata for Claude, Claude Code, and ChatGPT,
// including IPv6 loopback callbacks (http://[::1]/callback) alongside localhost and 127.0.0.1.
func DefaultMCPClients() map[string]ClientMetadata {
	claudeRedirects := []string{
		"https://claude.ai/api/mcp/auth_callback",
		"https://claude.com/api/mcp/auth_callback",
		"http://localhost/callback",
		"http://127.0.0.1/callback",
		"http://[::1]/callback",
	}
	chatgptRedirects := []string{
		"https://chatgpt.com/connector_platform_oauth_redirect",
		"https://chatgpt.com/aip/oauth/callback",
		"https://chat.openai.com/aip/oauth/callback",
		"http://localhost/callback",
		"http://127.0.0.1/callback",
		"http://[::1]/callback",
	}
	return map[string]ClientMetadata{
		"https://claude.ai/oauth/mcp-oauth-client-metadata": {
			ClientID:                "https://claude.ai/oauth/mcp-oauth-client-metadata",
			ClientName:              "Claude",
			ClientURI:               "https://claude.ai",
			RedirectURIs:            slices.Clone(claudeRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token", GrantTypeJWTBearer},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
		"https://claude.ai/api/oauth/mcp-oauth-client-metadata": {
			ClientID:                "https://claude.ai/api/oauth/mcp-oauth-client-metadata",
			ClientName:              "Claude",
			ClientURI:               "https://claude.ai",
			RedirectURIs:            slices.Clone(claudeRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token", GrantTypeJWTBearer},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
		"https://claude.ai/oauth/claude-code-client-metadata": {
			ClientID:                "https://claude.ai/oauth/claude-code-client-metadata",
			ClientName:              "Claude Code",
			ClientURI:               "https://claude.ai",
			RedirectURIs:            slices.Clone(claudeRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token", GrantTypeJWTBearer},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
		"https://chatgpt.com/oauth/client.json": {
			ClientID:                "https://chatgpt.com/oauth/client.json",
			ClientName:              "ChatGPT",
			ClientURI:               "https://chatgpt.com",
			RedirectURIs:            slices.Clone(chatgptRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token"},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
		"claude-connector": {
			ClientID:                "claude-connector",
			ClientName:              "Claude",
			ClientURI:               "https://claude.ai",
			RedirectURIs:            slices.Clone(claudeRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token"},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
		"chatgpt-connector": {
			ClientID:                "chatgpt-connector",
			ClientName:              "ChatGPT",
			ClientURI:               "https://chatgpt.com",
			RedirectURIs:            slices.Clone(chatgptRedirects),
			GrantTypes:              []string{"authorization_code", "refresh_token"},
			ResponseTypes:           []string{"code"},
			TokenEndpointAuthMethod: "none",
		},
	}
}

func normalizePath(raw, fallback string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		p = fallback
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	p = strings.TrimRight(p, "/")
	if p == "" {
		return "/"
	}
	return p
}

func normalizeTokenPrefix(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return DefaultTokenPrefix
	}
	if !strings.HasSuffix(p, "_") {
		p += "_"
	}
	return p
}
