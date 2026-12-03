# OAuth 2.1 server and MCP authorization

`github.com/fcakyon/pbauth/oauth` adds an OAuth 2.1 authorization server, Protected Resource Metadata, Client ID Metadata Documents (CIMD), Dynamic Client Registration (DCR), optional Enterprise-Managed Authorization (SEP-990 ID-JAG), and bearer middleware directly inside your PocketBase binary. It uses only the Go standard library and dependencies already in `github.com/fcakyon/pbauth`.

The companion UI entry point `pocketbase-auth/oauth` exports React components for consent (`OAuthConsentCard`), grant revocation (`ConnectedApps`), and client onboarding (`MCPSetupCard`).

## Quickstart

Register the OAuth collections alongside `pbauth` migrations, mount the server on PocketBase `OnServe`, and protect your HTTP or MCP handler.

```go
package main

import (
	"log"
	"net/http"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/core"
)

func main() {
	app := pocketbase.New()
	pbauth.RegisterMigrations()
	oauth.RegisterMigrations()

	pbCfg := pbauth.Config{
		EmailAuth:          pbauth.EmailAuthFromEnv(),
		ExposeMethodsRoute: true,
	}
	pbauth.Register(app, pbCfg)

	oauthSrv := oauth.NewServer(app, oauth.Config{
		Auth:         pbCfg,
		PublicURL:    "https://api.example.com",
		ResourcePath: "/mcp",
		ResourceName: "Acme MCP",
		Scopes: []oauth.Scope{
			{Name: "notes:read", Title: "Read notes", Description: "Search and read saved notes.", Default: true},
			{Name: "notes:write", Title: "Write notes", Description: "Create and edit notes."},
		},
	})

	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		if err := oauthSrv.Mount(se); err != nil {
			return err
		}
		oauthSrv.MountProtectedHTTP(se.Router, "/mcp", mcpHandler)
		return se.Next()
	})

	if err := app.Start(); err != nil {
		log.Fatal(err)
	}
}
```

You can also call `oauth.Register(app, cfg)` or hook `oauthSrv.ServeHook()` on `app.OnServe()` when you do not need custom route registration on the same hook. Call `oauthSrv.Cleanup()` from `app.Cron()` (or rely on the hourly job registered automatically by `NewServer` / `Register`) to prune expired codes, revoked grants, and redeemed JTIs.

## Endpoints and discovery metadata

With the default `RoutePrefix: "/oauth"` and `ResourcePath: "/mcp"`, `Mount` registers:

| Endpoint                                    | Purpose                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/.well-known/oauth-protected-resource`     | RFC 9728 Protected Resource Metadata for root resource                                            |
| `/.well-known/oauth-protected-resource/mcp` | RFC 9728 Protected Resource Metadata (and each path in `ResourceAliases`)                         |
| `/.well-known/oauth-authorization-server`   | RFC 8414 Authorization Server Metadata (`client_id_metadata_document_supported: true`)            |
| `/.well-known/openid-configuration`         | Identical OAuth 2.1 discovery document for OpenID Discovery clients                               |
| `POST /oauth/register`                      | RFC 7591 Dynamic Client Registration (when `EnableDCR` is true, rate-limited per IP)              |
| `GET /oauth/request`                        | Pre-validates authorize parameters before login and returns resolved client + scope metadata      |
| `POST /oauth/consent`                       | Authenticated consent endpoint returning `redirect_to` with `code`, `state`, and `iss` (RFC 9207) |
| `POST /oauth/token`                         | Exchanges `authorization_code`, `refresh_token`, or `urn:ietf:params:oauth:grant-type:jwt-bearer` |
| `POST /oauth/revoke`                        | RFC 7009 token revocation (always returns HTTP `200`)                                             |
| `GET /oauth/grants`                         | Lists active non-expired grants for the authenticated PocketBase user                             |
| `DELETE /oauth/grants/{id}`                 | Revokes a single user-owned grant and clears matching active tokens                               |

## Client registration: CIMD, predefined clients, and DCR

HTTPS URL `client_id` values trigger a live SSRF-safe CIMD fetch first (`fetchCIMD` validates exact `doc.ClientID == clientID`, HTTPS/non-root paths without dot segments, 64 KiB payload cap, 5s timeout, zero redirects, no proxy, and connect-time IP filtering blocking loopback unless `AllowLoopbackCIMDHTTP` is set, RFC 1918, link-local, multicast, CGNAT `100.64.0.0/10`, `0.0.0.0/8`, benchmarking, reserved, and NAT64 ranges after unmapping IPv4-mapped IPv6).

- `PredefinedClients` (defaulting to `oauth.DefaultMCPClients()` when `nil`) never shadows live CIMD fetches. It serves as an offline/network-failure fallback (`ErrCIMDUnavailable`) for known URL `client_id` values and as the primary lookup for non-URL aliases.
- `oauth.DefaultMCPClients()` includes Claude, Claude Code, and ChatGPT with loopback callbacks including IPv6 `http://[::1]/callback`.
- Loopback redirect matching follows RFC 8252 Section 7.3 for `localhost`, `127.0.0.1`, and `::1`, ignoring ephemeral port differences even when a fixed port was registered.
- Dynamic Client Registration (`EnableDCR`) defaults to enabled and accepts HTTPS or loopback HTTP redirects up to `MaxDCRRedirectURIs` (default `5`).

## Tokens, scopes, rotation, and consent security

- PKCE `S256` (`code_challenge` and `code_verifier`) is mandatory on every authorization code flow.
- `redirect_uri` is bound on the issued authorization code and optional on `POST /oauth/token` (exact-matched when supplied).
- Generic OIDC/offline scopes (`openid`, `profile`, `email`, `offline_access`) are ignored unless explicitly declared in `Config.Scopes`, falling back to configured default scopes so clients requesting broad defaults do not silently drop or degrade scopes.
- Access tokens use `<TokenPrefix>at_...` (`pbo_` by default), codes use `<TokenPrefix>ac_...`, and refresh tokens use `<TokenPrefix>rt_...`. All values are stored as SHA-256 hashes or HMAC digests in PocketBase collections with `nil` API rules.
- Every refresh token exchange rotates both access and refresh tokens with a 60s `RefreshReplayGrace` window for safe retries and a 32-entry history ring that revokes the entire grant on replay reuse.
- `POST /oauth/consent` checks `expected_user_id` against the authenticated PocketBase session and includes `iss` (RFC 9207) on authorization responses and error redirects.
- Use `oauth.ConsentPageHeaders()` middleware on your SPA/consent page route to apply `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `Cache-Control: no-store`, and `X-Robots-Tag: noindex, nofollow`.

## SEP-2127 Server Card and AI catalog

Set `Config.ServerCard` to serve static pre-connection metadata at `<ResourcePath>/server-card` and `/.well-known/ai-catalog.json`:

```go
ServerCard: &oauth.ServerCard{
	Name:        "com.example/notes-mcp",
	Title:       "Acme Notes",
	Description: "Read and manage Acme Notes from any MCP client.",
	Version:     "0.2.0",
	WebsiteURL:  "https://example.com",
	Remotes: []oauth.ServerCardRemote{
		{Type: "streamable-http", URL: "https://api.example.com/mcp"},
	},
}
```

## Enterprise-Managed Authorization (SEP-990 ID-JAG)

Provide `Config.EnterpriseAuth` to exchange external identity provider ID-JAG assertions (`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`) for resource-scoped `pbo_at_...` access tokens:

```go
EnterpriseAuth: &oauth.EnterpriseConfig{
	TrustedIssuerResolver: oauth.SingleTenantIssuer("https://idp.example.com", "notes:read"),
	ResolveSubject: func(ctx context.Context, tx core.App, claims oauth.SubjectClaims) (*core.Record, error) {
		return tx.FindAuthRecordByEmail("users", claims.Email)
	},
}
```

Verification checks `typ == "oauth-id-jag+jwt"`, trusted issuer allowlist, `aud` matching the server `Issuer()`, `resource` matching configured resource URLs, HTTPS issuer discovery and SSRF-safe JWKS signature verification (RSA >= 2048 and EC P-256), `exp`/`iat`/`nbf` bounds (`MaxAssertionLifetime` 300s default, `ClockSkew` 30s default), atomic `(iss, jti)` replay prevention inside the token transaction, active `IsAuthorizedUser` status, and non-auto-provisioning subject lookup.

## Protecting MCP and HTTP handlers

Use `MountProtectedHTTP` on PocketBase routers or `ProtectedMiddleware` on standard `http.Handler` chains:

```go
oauthSrv.MountProtectedHTTP(se.Router, "/mcp", mcpHandler,
	oauth.WithRequiredScopes("notes:read"),
	oauth.WithRateLimit(600),
)
```

- `ProtectedMiddleware` enforces exact `Origin` allowlists (defaulting to `Issuer()`), `Host` header validation (supporting loopback hostnames when `PublicURL` is loopback), cloned `POST` `Accept` normalization adding `application/json` and `text/event-stream`, Bearer authentication BEFORE method checks (emitting RFC 9728 `WWW-Authenticate` `Bearer resource_metadata=...` challenges on `401` and `403`), required scopes, and per-grant rate limiting (`429` + `Retry-After: 60`).
- Read the verified caller inside downstream handlers with `oauth.TokenInfoFromContext(r.Context())`, enforce per-tool scopes with `oauth.RequireScopes(ctx, "notes:write")`, and verify active viewer links against grant revocation via `oauthSrv.HasActiveGrant(userID, tokenID)`. On PocketBase routes, `MountProtectedHTTP` also sets `e.Auth` to the resolved user record.
- Pass `Config.ExtraTokenVerifier` to also accept existing first-party bearer credentials such as PocketBase auth JWTs alongside `pbo_at_...` tokens.

## Custom collection names

Apps with existing OAuth tables can override the default `pb_oauth_clients`, `pb_oauth_codes`, `pb_oauth_tokens`, and `pb_oauth_jtis` names in both migrations and server config:

```go
names := oauth.CollectionNames{
	Clients: "mcp_oauth_clients",
	Codes:   "mcp_oauth_codes",
	Tokens:  "mcp_oauth_tokens",
	JTIs:    "mcp_oauth_jtis",
	Users:   "users",
}
oauth.RegisterMigrations(names)
oauth.Register(app, oauth.Config{Collections: names})
```

## React components (`pocketbase-auth/oauth`)

Import `"pocketbase-auth/oauth"` and `"pocketbase-auth/pbauth.css"`. Apps that only use `"pocketbase-auth"` do not bundle the OAuth consent or MCP setup UI.

```tsx
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { ConnectedApps, MCPSetupCard, OAuthConsentCard, createPBOAuthClient } from "pocketbase-auth/oauth";

const pb = new PocketBase(window.location.origin);
const oauthClient = createPBOAuthClient(pb);

export function AuthorizePage() {
    return <OAuthConsentCard client={oauthClient} appName="Acme" />;
}

export function SettingsIntegrationsPage() {
    return (
        <>
            <MCPSetupCard mcpUrl="https://api.example.com/mcp" serverName="Acme MCP" />
            <ConnectedApps client={oauthClient} />
        </>
    );
}
```

- `OAuthConsentCard` pre-validates query parameters via `GET /oauth/request` before login and renders `AuthCard` inline (or a custom `renderSignIn` component) when signed out. Signed in, it pairs the client's official logo with your app (`appIcon` for a mark tile, or `brand` for a mark or full lockup), names the verified client host (`claude.ai`, `claude.com`, `chatgpt.com`, `openai.com`) with a check, lists permission titles and descriptions (`scopeLabels` override supported), and offers the account switcher, Allow and Cancel, and collapsible technical details with `expected_user_id` protection and `safeHttpUrl` redirect validation. Raw scope names stay in Technical details unless `showScopeCodes` is set. A remote redirect host appears for unverified clients, or when it belongs to another vendor than the verified client host (claude.ai and claude.com count as one vendor, as do chatgpt.com and openai.com), so loopback callbacks from CLIs stay out of the way. `appIcon` also brands the loading, error and inline sign-in cards. `clientIcon` replaces the detected logo.
- `ConnectedApps` loads `GET /oauth/grants`, notifies `onGrantsLoaded`, optionally hides empty state via `hideWhenEmpty`, retries failed loads, shows each client's logo, verified host and granted scopes, and revokes grants via `DELETE /oauth/grants/{id}` (treating `404` as already revoked).
- `MCPSetupCard` renders a copyable MCP server URL, optional header docs link (`docsHref` and `docsLabel`), copy analytics hook (`onCopy`), loopback HTTPS warning when applicable, direct connectors for Claude and ChatGPT, and keyboard-accessible setup snippets for Claude Code, Codex CLI, VS Code, Cursor, Gemini CLI, and T3 Code, each tab carrying the client's logo.
- `ClientLogo` draws the official mark for a `VerifiedClientKind` (`claude`, `claude-code`, `chatgpt`, `codex`, `cursor`, `vscode`, `gemini`, `t3-code`) inline, with a neutral mark for `generic`. `resolveVerifiedClient` assigns a brand kind only from a verified client ID host or the predefined `claude-connector` and `chatgpt-connector` IDs, never from `client_name` alone, so a dynamically registered app named "Codex" keeps the neutral mark. On a verified host the name picks Codex over ChatGPT and Claude Code over Claude.
