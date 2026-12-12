---
name: pbauth
description: Multi-provider OAuth2, PocketBase email auth, same-tab redirect PKCE, remembered 1-click login, repo auditing, and multi-account linking with github.com/fcakyon/pbauth.
---

# pbauth integration skill

The cross-harness plugin manifests at the repository root (`plugin.json` for Antigravity and `.claude-plugin/plugin.json` for Claude Code) point to [skills/pbauth/SKILL.md](skills/pbauth/SKILL.md).

## Backend checklist

1. Call `pbauth.RegisterMigrations()` before `app.Bootstrap()` so `_externalAuths` gets the non-unique multi-account index and `email` column during migrations (and preserves linked identity emails across repeat logins).
2. Call `pbauth.Register(app, cfg)` with `pbauth.Config` (`EmailAuth: pbauth.EmailAuthFromEnv()`, `ExposeMethodsRoute: true`).
3. Leave `Config.Providers` nil to load Google, Microsoft, GitHub, Apple (static secret or `.p8`), Hugging Face (`oidc`), and ChatGPT (`oidc2`) from environment variables.
4. Set `PUBLIC_URL`, `MAIL_FROM`, and `SMTP_URL` when using email verification or password reset.
5. Read [provider setup guide](skills/pbauth/references/provider-setup.md) for app registration steps (Apple Services ID + `.p8`, Entra `xms_edov`, GitHub App permissions, Hugging Face JWKS) and official vendor links.

## Frontend checklist

1. Import `"pocketbase-auth/pbauth.css"` and create the client with `createPBAuthClient(pb)` (defaults to `flow: "redirect"` same-tab OAuth2 and `rememberKey: "pbauth.lastLogin"`, with concurrent `getMethods()` request coalescing).
2. Render `<AuthCard client={client} onAuthenticated={...} />` on the page the redirect returns to (`brand` is omitted by default so the header stays compact). A closed dialog can't finish the redirect, so see [Where the sign-in returns](docs/ui.md#where-the-sign-in-returns).
3. Render `<LinkedAccounts client={client} />` inside authenticated settings.
4. If you write custom OAuth exchange or remembered-login handlers, prefer `(typeof auth.meta?.email === "string" && auth.meta.email.trim()) || auth.record.email` over `auth.record.email` alone so secondary linked identities remember their own email (`createPBAuthClient(pb)` already handles this, while email-password flows keep `auth.record.email`).

## OAuth 2.1 server and MCP checklist

1. Call `oauth.RegisterMigrations()` before `app.Bootstrap()`, then `oauth.Register(app, oauthCfg)` (or `oauth.NewServer` + `srv.Mount(se)` inside `OnServe`) and protect routes via `srv.MountProtectedHTTP(se.Router, "/mcp", handler)` or `srv.ProtectedMiddleware`.
2. Reuse `pbauth.Config` in `oauth.Config.Auth` so `IsAuthorizedUser`, `AllowEmail`, and `Collection` match.
3. Wrap consent page routes with `oauth.ConsentPageHeaders()`, render `<OAuthConsentCard client={oauthClient} />` from `"pocketbase-auth/oauth"` (plus `"pocketbase-auth/pbauth.css"`), and add `<ConnectedApps />` + `<MCPSetupCard />` in user settings. See [OAuth 2.1 and MCP guide](docs/oauth.md).

## Verification and auditing

Run the static repo audit (add `--fix` to update `go.mod`, `package.json`, and remembered OAuth `auth.meta?.email` calls in place and print `agentInstructions`), live probe check, Go tests (`mockidp`), and React unit tests:

```bash
node skills/pbauth/scripts/audit-repo.mjs /path/to/repo --fix
node skills/pbauth/scripts/audit-repo.mjs /path/to/repo --url http://127.0.0.1:8090
go vet ./... && go test -race -count=1 ./...
cd web && npm run typecheck && npm test && npm run build
node skills/pbauth/scripts/check-oauth.mjs --start http://127.0.0.1:8090/api/auth/oauth/google/start --callback http://127.0.0.1:8090/api/oauth2-redirect --origin http://127.0.0.1:8090
```
