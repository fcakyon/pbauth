# Run an OAuth 2.1 and MCP server

`github.com/fcakyon/pbauth/oauth` adds an OAuth 2.1 authorization server, Protected Resource Metadata, Client ID Metadata Documents (CIMD), Dynamic Client Registration (DCR), optional SEP-990 ID-JAG (`EnterpriseAuth`), and Model Context Protocol (MCP) middleware inside your PocketBase Go binary.

## Set up the Go server

Register the OAuth database migrations alongside `pbauth.RegisterMigrations()`, configure your resource path and scopes, and mount both the OAuth endpoints and protected MCP handler inside `app.OnServe()`.

```go
app := pocketbase.New()
pbauth.RegisterMigrations()
oauth.RegisterMigrations()

pbCfg := pbauth.Config{
	EmailAuth: pbauth.EmailAuthFromEnv(), ExposeMethodsRoute: true,
}
pbauth.Register(app, pbCfg)

oauthSrv := oauth.NewServer(app, oauth.Config{
	Auth: pbCfg, PublicURL: "https://api.your_app.example",
	ResourcePath: "/mcp", ResourceName: "Acme MCP",
	Scopes: []oauth.Scope{
		{Name: "notes:read", Title: "Read notes", Default: true},
		{Name: "notes:write", Title: "Write notes"},
	},
})
app.OnServe().BindFunc(func(se *core.ServeEvent) error {
	if err := oauthSrv.Mount(se); err != nil { return err }
	oauthSrv.MountProtectedHTTP(se.Router, "/mcp", mcpHandler)
	return se.Next()
})
```

For setups without extra `OnServe` routes, call `oauth.Register(app, cfg)` or attach `oauthSrv.ServeHook()`. `Mount` (invoked by `Register` and `ServeHook`) schedules hourly `oauthSrv.Cleanup()` pruning for expired codes, revoked grants, and redeemed JTIs.

## Endpoints and discovery metadata

With default `RoutePrefix: "/oauth"` and `ResourcePath: "/mcp"`, `Mount` exposes discovery, authorization, grant, and revocation routes:

| Endpoint                                    | Purpose                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/.well-known/oauth-protected-resource`     | RFC 9728 metadata for the root resource                                                           |
| `/.well-known/oauth-protected-resource/mcp` | RFC 9728 metadata for `ResourcePath` and each `ResourceAliases` entry                             |
| `/.well-known/oauth-authorization-server`   | RFC 8414 metadata advertising `client_id_metadata_document_supported: true`                       |
| `/.well-known/openid-configuration`         | OpenID Discovery alias of the OAuth 2.1 server metadata                                           |
| `POST /oauth/register`                      | RFC 7591 Dynamic Client Registration (rate-limited when `EnableDCR` is enabled)                   |
| `GET /oauth/request`                        | Pre-validates authorize parameters before login and resolves client metadata                      |
| `POST /oauth/consent`                       | Authenticated approval endpoint returning `redirect_to`, `code`, `state`, and `iss`               |
| `POST /oauth/token`                         | Issues tokens for `authorization_code`, `refresh_token`, and optional `jwt-bearer` and device grants                  |
| `POST /oauth/revoke`                        | RFC 7009 token revocation (returns HTTP `200`)                                                    |
| `GET /oauth/grants`                         | Lists non-revoked grants owned by the authenticated user (expired grants are pruned after 7 days) |
| `DELETE /oauth/grants/{id}`                 | Revokes one user-owned grant and clears its active tokens                                         |

## Sign in from a CLI or headless device

Enable [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628) by setting the browser verification path and naming each allowed public client. The application owns the verification page, just as it owns the PKCE consent page. Use a dedicated issuer and resource for account access.

```go
dcr := false
cfg := oauth.Config{
    PublicURL: "https://login.example.com", ResourcePath: "/connect",
    DeviceVerificationPath: "/activate", EnableUserInfo: true, EnableDCR: &dcr,
    Scopes: []oauth.Scope{{Name: "openid", Default: true}, {Name: "email"}, {Name: "profile"}},
    PredefinedClients: map[string]oauth.ClientMetadata{
        "console": {
            ClientID: "console", ClientName: "Example CLI",
            RedirectURIs: []string{"http://127.0.0.1:34338/callback"},
            GrantTypes: []string{"authorization_code", "refresh_token", oauth.GrantTypeDeviceCode},
            Scope: "openid email profile",
        },
    },
}
```

1. The CLI sends a form POST to `/oauth/device_authorization` with `client_id=console` and `scope=openid profile email offline_access`. Display the returned `verification_uri` and `user_code`. Keep `device_code` private. Requests expire after ten minutes.
2. Serve `/activate` with `oauth.ConsentPageHeaders()`. After PocketBase sign-in, have the user enter the code from their own device, or read it from the `#user_code=` fragment that `verification_uri_complete` carries. Call `const request = await client.previewDevice(code)` on the client returned by `createPBOAuthClient(pb)`. Show the client name, code, resource, scopes and signed-in account. Ask the user to confirm that they initiated this request.
3. On an explicit choice, call `await client.decideDevice(code, request, "approve")` or pass `"deny"`. Both methods POST JSON to `/oauth/device/consent`. Preview sends only `user_code`. A decision also sends `decision`, `request_id` and `expected_user_id` from the preview.
4. `signInWithDevice` below handles this step and step 1. To write your own client, poll `/oauth/token` with form fields `client_id`, `device_code` and `grant_type=urn:ietf:params:oauth:grant-type:device_code`. Wait `interval` seconds between attempts, initially five. Continue on `authorization_pending`, add five seconds to all subsequent waits on `slow_down` and stop on denial or expiry. Keep polling after a lost connection or a `5xx`. If only the response was lost, repeating the exchange returns the same tokens until the code expires, the first refresh or a revocation. Include `refresh_token` in the client's grant types to enable refresh.
5. With `EnableUserInfo`, send the OAuth access token as a bearer token to `GET /oauth/userinfo`. Require the expected `resource`, allowed `client_id` and scopes in the consuming service. Use `sub` as the stable user ID. The endpoint requires the configured `openid` scope, includes `name` for `profile` and returns `email` and `email_verified` for `email`. Trust only verified addresses. This endpoint checks the current grant and user on every call. It does not issue an ID token.

JavaScript clients, including React Native apps, can use `pocketbase-auth/device`, which needs neither React nor PocketBase. It keeps waiting when a phone drops the connection behind the browser.

```ts
import { signInWithDevice } from "pocketbase-auth/device";

const tokens = await signInWithDevice({
  issuer: "https://login.example.com",
  clientId: "console",
  scope: "openid email profile",
  userInfo: true,
  onCode: ({ userCode, verificationUriComplete }) => showCode(userCode, verificationUriComplete),
});
```

`userInfo` adds the claims from step 5 as `tokens.userinfo`. The function throws a `DeviceSignInError` whose `code` is the OAuth error, `unavailable` when the server cannot be reached to start, or `aborted` when your `signal` ends it.

Mounting the device flow creates a private collection named after the codes collection with suffix `_device`. Only hashes of the two codes are stored. Hourly cleanup removes expired requests. Both features are off by default. For native clients, use a registered HTTPS callback or a loopback redirect with PKCE. For clients that use both flows, list both grant types and include `refresh_token` if the client needs renewable access. The host owns account deletion handling, for example via PocketBase's `OnRecordAfterDeleteSuccess` hook.

## Client registration and lookup

pbauth resolves `client_id` values across live CIMD metadata documents, bundled MCP defaults, and DCR registrations in a fixed order:

| Lookup path                 | When it runs                                             | Security rules                                                                               |
| --------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Live CIMD fetch             | HTTPS URL `client_id` with non-root path                 | Exact `client_id` match, `64 KB` cap, `5s` timeout, zero redirects, SSRF private-IP blocking |
| `PredefinedClients`         | Non-URL aliases or offline `ErrCIMDUnavailable` fallback | Defaults to `oauth.DefaultMCPClients()` (`Claude`, `Claude Code`, `ChatGPT`)                 |
| Dynamic Client Registration | Clients created via `POST /oauth/register`               | HTTPS or loopback redirects capped by `MaxDCRRedirectURIs` (default `5`), always public (`none` plus S256 PKCE, no client secret) |

A CIMD fetch counts as offline on network errors, `5xx`, `403`, and `429`. Clients see only `client metadata document unavailable`, so resolved addresses and dial errors stay out of responses.

Loopback redirects for `localhost`, `127.0.0.1`, and `::1` follow RFC 8252 Section 7.3 and permit ephemeral ports even when a fixed port was registered. To test CIMD against a local test fixture, set `AllowLoopbackCIMDHTTP: true`.

## Tokens, scopes, and consent security

Every authorization, rotation, and consent response enforces strict cryptographic and origin controls:

- **Mandatory PKCE**: `code_challenge` (`S256`) is verified on every authorization code flow with `redirect_uri` bound on the code
- **Default scope fallback**: Generic scopes (`openid`, `profile`, `email`, `offline_access`) are ignored unless declared in `Config.Scopes`, falling back to configured default scopes
- **Hashed storage**: Access tokens (`your_token_prefix` + `at_…`), codes (`ac_…`), and refresh tokens (`rt_…`) are stored hashed in collections with `nil` API rules (`"pbo_"` prefix by default)
- **Replay-safe rotation**: Refresh token exchanges rotate both tokens with a `60s` retry grace window (`RefreshReplayGrace`) and a 32-entry history ring that revokes the grant on replay
- **Bound consent checks**: `POST /oauth/consent` checks `expected_user_id` against the session and returns `iss` (RFC 9207)
- **Frame protection**: Attach `oauth.ConsentPageHeaders()` on your consent route to set `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Cache-Control: no-store`, and `X-Robots-Tag: noindex, nofollow`

## Publish a SEP-2127 server card

Set `Config.ServerCard` to serve pre-connection MCP metadata at `your_resource_path/server-card` and `/.well-known/ai-catalog.json`:

```go
ServerCard: &oauth.ServerCard{
	Name:        "com.example/notes-mcp",
	Title:       "Acme Notes",
	Description: "Read and manage Acme Notes from any MCP client.",
	Version:     "0.3.0",
	WebsiteURL:  "https://your_app.example",
	Remotes: []oauth.ServerCardRemote{
		{Type: "streamable-http", URL: "https://api.your_app.example/mcp"},
	},
}
```

## Accept Enterprise ID-JAG assertions

Configure `Config.EnterpriseAuth` to exchange external identity provider `oauth-id-jag+jwt` assertions for scoped access tokens:

```go
EnterpriseAuth: &oauth.EnterpriseConfig{
	TrustedIssuerResolver: oauth.SingleTenantIssuer(
		"https://idp.your_app.example", "notes:read",
	),
	ResolveSubject: func(
		ctx context.Context, tx core.App, c oauth.SubjectClaims,
	) (*core.Record, error) {
		return tx.FindAuthRecordByEmail("users", c.Email)
	},
}
```

Token exchange enforces these checks before issuing an access token:

- **JWT claims and signature**: Verifies `typ == "oauth-id-jag+jwt"`, trusted `iss`, matching `aud` and `resource`, RSA (`>= 2048`) or EC P-256 keys from SSRF-safe JWKS discovery, `300s` lifetime, and `30s` clock skew
- **Atomic replay defense**: Stores `(iss, jti)` inside the token transaction so assertions execute once
- **Active local account**: Verifies `IsAuthorizedUser` and looks up existing records without auto-provisioning
- **Public clients only**: pbauth does not verify `private_key_jwt` or other declared client authentication, so a CIMD client that declares one cannot use `jwt-bearer`

## Protect MCP and HTTP handlers

Wrap PocketBase routes with `MountProtectedHTTP` (or standard handlers with `ProtectedMiddleware`) to validate scopes, origins, and rate limits:

```go
oauthSrv.MountProtectedHTTP(se.Router, "/mcp", mcpHandler,
	oauth.WithRequiredScopes("notes:read"),
	oauth.WithRateLimit(600),
)
```

Read token metadata inside handlers via `oauth.TokenInfoFromContext(r.Context())`, enforce per-tool scopes with `oauth.RequireScopes(ctx, "notes:write")`, and accept existing JWTs alongside OAuth tokens via `Config.ExtraTokenVerifier`:

| Middleware layer            | Behavior                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Origin and Host validation  | Enforces exact `Origin` allowlists (default `Issuer()`) and loopback host matching                                 |
| Accept header normalization | Clones `POST` requests to include `application/json` and `text/event-stream`                                       |
| Bearer auth and scopes      | Validates tokens before HTTP method checks and sets `WWW-Authenticate` `Bearer resource_metadata=…` on `401`/`403` |
| Per-grant rate limiter      | Caps requests per grant and returns `429` with `Retry-After: 60`                                                   |

## Override collection names

Pass `oauth.CollectionNames` to both `RegisterMigrations` and `oauth.Config` when your database already has conflicting collection names:

```go
names := oauth.CollectionNames{
	Clients: "mcp_oauth_clients", Codes: "mcp_oauth_codes",
	Tokens: "mcp_oauth_tokens", JTIs: "mcp_oauth_jtis",
	Users: "users",
}
oauth.RegisterMigrations(names)
oauth.Register(app, oauth.Config{Collections: names})
```

## React components

Import `pocketbase-auth/oauth` and `pbauth.css` to render authorization consent, grant management, and MCP onboarding UIs without bundling them into login-only pages.

| Consent screen (`OAuthConsentCard`)                                                                                           | Connected apps (`ConnectedApps`)                                                                                                                             | MCP client onboarding (`MCPSetupCard`)                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| ![OAuth consent card pairing Claude and the host app mark for verified host claude.ai](assets/screenshots/oauth-consent.webp) | ![Connected apps card listing Claude, Codex, and unverified Notes Sync with granted scopes and Revoke buttons](assets/screenshots/oauth-connected-apps.webp) | ![MCP setup card showing copyable endpoint URL, 8 client tabs, and Claude setup action](assets/screenshots/oauth-mcp-setup.webp) |

Use the three exported components to cover your authorize and integration settings routes:

```tsx
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { ConnectedApps, MCPSetupCard } from "pocketbase-auth/oauth";
import { OAuthConsentCard, createPBOAuthClient } from "pocketbase-auth/oauth";

const pb = new PocketBase(window.location.origin);
const oauth = createPBOAuthClient(pb);
const mcpUrl = "https://api.your_app.example/mcp";

export const AuthorizePage = () => <OAuthConsentCard client={oauth} />;

export const IntegrationsPage = () => (
    <>
        <MCPSetupCard mcpUrl={mcpUrl} serverName="Acme" />
        <ConnectedApps client={oauth} hideWhenEmpty />
    </>
);
```

Each component pairs with [AuthCard](ui.md#authcard) and supports [shared localization and RTL props](ui.md#localize-and-mirror-for-rtl):

| Component              | Key capabilities                                                                                                                                                                                            | Notable props                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `<OAuthConsentCard />` | Pre-validates `/oauth/request`, renders inline `AuthCard` when signed out, assigns verified client logos only from verified hosts or predefined connector IDs, switches accounts, checks `expected_user_id` | `appName`, `appIcon`, `clientIcon`, `brand`, `showScopeCodes`, `scopeLabels`, `renderSignIn`, `authCardProps`, `onRedirect` |
| `<ConnectedApps />`    | Loads `GET /oauth/grants`, shows client logos and verified hosts, displays scope tags and last-used dates, and revokes tokens via `DELETE /oauth/grants/{id}` (`404` idempotent)                            | `scopeLabels`, `hideWhenEmpty`, `onGrantsLoaded`, `onRevoke`                                                                |
| `<MCPSetupCard />`     | Copyable MCP URL, install links for Claude, ChatGPT (`chatgptPluginUrl`), VS Code, and Grok Build, and setup snippets for Claude Code, Codex, VS Code, Grok Build, Antigravity, and T3 Code                                                               | `mcpUrl`, `serverName`, `title`, `defaultClient`, `chatgptPluginUrl`, `onCopy`                                                                  |
