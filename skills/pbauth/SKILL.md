---
name: pbauth
description: Use when adding, auditing, or upgrading multi-provider social login, PocketBase email authentication, same-tab OAuth2 redirect flows, remembered 1-click sign-in, or multi-account linking in a PocketBase Go + React app with github.com/fcakyon/pbauth.
---

# pbauth integration and audit skill

Use this skill when wiring `github.com/fcakyon/pbauth` (PocketBase `v0.40.6`) into a Go backend and React frontend, configuring OAuth apps for any of the 6 supported providers, or auditing an existing repo for auth, cookie, cache, and memory inefficiencies.

## 1. Audit an existing repo first

Run the zero-dependency static auditor (add `--url http://127.0.0.1:8090` when a server is running to also execute the live zero-credential OAuth probe suite):

```bash
node skills/pbauth/scripts/audit-repo.mjs /path/to/repo
node skills/pbauth/scripts/audit-repo.mjs /path/to/repo --fix
node skills/pbauth/scripts/audit-repo.mjs /path/to/repo --url http://127.0.0.1:8090
```

It flags outdated or mismatched `github.com/fcakyon/pbauth` and `pocketbase-auth` dependencies, missing `pbauth.RegisterMigrations()` calls alongside `pbauth.Register(...)`, remembered OAuth logins saving `record.email` instead of preferring `auth.meta?.email`, popup-only OAuth (`authWithOAuth2(` / `window.open`), missing `login_hint` 1-click remembered login, missing `prompt=select_account`, broad `Path: "/"` OAuth cookies, missing `Cache-Control` headers, missing Microsoft `xms_edov` (`any_verified`) checks, outdated PocketBase versions (`< v0.40.6`), heavy auth stacks (`~130 MiB` to `3 GB`) alongside PocketBase + `pbauth` (`~37 MiB`), and repeated `tests.NewTestApp(t.TempDir())` calls in `*_test.go` without a pre-migrated `templateDir` / `sync.Once` template pattern. Passing `--fix` (or calling `fixRepo`) automatically updates `go.mod` and `package.json` to the target `pbauth` release, rewrites remembered OAuth `record.email` calls to prefer `auth.meta?.email`, and emits `fixed` plus `agentInstructions` for any remaining steps.

## 2. Go backend setup (PocketBase v0.40.6)

1. Add or upgrade dependencies: `go get github.com/pocketbase/pocketbase@v0.40.6 github.com/fcakyon/pbauth@latest`
2. Call `pbauth.RegisterMigrations()` before `app.Bootstrap()` so `_externalAuths` gets the non-unique `(collectionRef, recordRef, provider)` index and `email` column during migrations (preserving linked identity emails even when repeat OAuth logins omit email).
3. Call `pbauth.Register(app, cfg)` with `pbauth.Config`:
   - Leave `Providers: nil` to auto-load configured providers from environment variables (`GOOGLE_CLIENT_*`, `MICROSOFT_CLIENT_*`, `GITHUB_CLIENT_*`, `APPLE_CLIENT_*` or `APPLE_TEAM_ID` + `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY`, `HF_CLIENT_*`, `CHATGPT_CLIENT_*`).
   - Use `AllowedProviders` to restrict which canonical or PocketBase names (`google`, `microsoft`, `github`, `apple`, `huggingface`/`oidc`, `chatgpt`/`oidc2`) the app accepts.
   - Set `ExposeMethodsRoute: true` when rendering `<AuthCard />`.
   - Use `EmailAuth: pbauth.EmailAuthFromEnv()` (or explicit `EmailAuthConfig`) plus `PUBLIC_URL`, `MAIL_FROM`, and `SMTP_URL` for 6-digit OTP verification/reset (default `"otp"` mode, `"link"` fallback, optional `EnablePasswordlessOTP`, localized emails via `Accept-Language`/`LocaleFromRequest`/`RenderEmail`), and native PocketBase `RateLimits`.
   - Use lifecycle hooks `OnBeforeOAuthCreate`, `OnAccountProof`, and `OnAccountConnect` when custom fields or extra proof/connect metadata/transaction work is required (reserved proof claim/meta keys are protected).
   - Leave `OnMerge: nil` unless you intend to merge two existing user records inside one SQL transaction when a user links an already-owned social identity. Otherwise connecting an existing identity belonging to another user safely returns `409 Conflict`.
   - Leave `AllowExistingUnlinkedEmailMatch: false` unless pre-seeded allowlisted accounts should link cleanly on their first OAuth2 login.

## 3. Provider app setup and protocol rules

- Read [provider app setup guide](references/provider-setup.md) for step-by-step instructions, required scopes/optional claims (Google, Apple Services ID + `.p8`, Microsoft Entra `xms_edov`, GitHub App vs OAuth App, Hugging Face OAuth + JWKS, ChatGPT), and official documentation links.
- Every provider shares one callback URI: `<PUBLIC_URL>/api/oauth2-redirect`.
- Same-tab flow runs through `GET <RoutePrefix>/oauth/{provider}/start`, `<PUBLIC_URL>/api/oauth2-redirect` (`__pbauth_oauth_state` cookie scoped strictly to `Path=/api/oauth2-redirect`), and `POST <RoutePrefix>/oauth/exchange` (`Cache-Control: no-store`).
- Read [integration reference](references/integration.md) for return-destination validation, cache directives, `Store().Keys()` expiry pruning, Apple `user_cancelled_authorize` / `form_post`, Microsoft nOAuth defense, and remembered-profile rules.

## 4. React frontend setup

1. Run `npm install pocketbase-auth pocketbase` and import `"pocketbase-auth/pbauth.css"`.
2. Create the client with `createPBAuthClient(pb)` using the same `collection` and `routePrefix` (`"/api/auth"`) as Go. `flow` defaults to `"redirect"` (same tab) and `getMethods()` coalesces concurrent in-flight calls.
3. Render `<AuthCard client={client} onAuthenticated={...} />` (`brand` omitted by default, compact single-row `1..6` provider grids, solid hero remembered login, editable identifier-first email reveal, tinted footer band, 6-digit OTP verification/reset by default, optional passwordless OTP, and built-in `en` plus tree-shakeable `pocketbase-auth/locales/*` packs with `PBAuthProvider` and RTL support). Dedicated routes can wrap it in `<AuthPage>` with an optional `<AuthFeaturePanel>`. It finishes a same-tab redirect only while mounted on the return page, so a header **Sign in** goes to a sign-in page, or the app owns the return for a dialog. Read "Who finishes the redirect on the return page" in the [integration reference](references/integration.md) for both patterns and their acceptance checks.
4. Render `<LinkedAccounts client={client} />` inside authenticated settings so users can view, add (multiple accounts per provider when allowed), and safely unlink providers.
5. Never read `localStorage` saved login metadata before verified authentication or trust it for authorization.
6. In custom OAuth exchange or remembered-login handlers outside `createPBAuthClient(pb)`, always prefer `(typeof auth.meta?.email === "string" && auth.meta.email.trim()) || auth.record.email` (or `meta?.email`) over `auth.record.email` alone. Multi-account sign-ins return the primary user's email in `record.email` and the linked identity's email in `meta.email`, while email-password logins keep `auth.record.email`.

## 5. OAuth 2.1 server and MCP setup (`pbauth/oauth` + `pocketbase-auth/oauth`)

1. Backend: import `github.com/fcakyon/pbauth/oauth`, call `oauth.RegisterMigrations()` before `app.Bootstrap()`, mount endpoints with `oauth.Register(app, oauthCfg)` or `srv.Mount(se)` inside `app.OnServe()`, and guard `/mcp` (or any HTTP endpoint) with `srv.MountProtectedHTTP` / `srv.ProtectedMiddleware`.
2. Frontend: import `"pocketbase-auth/pbauth.css"` and `"pocketbase-auth/oauth"`, create `createPBOAuthClient(pb)`, render `<OAuthConsentCard client={oauthClient} />` on the authorize page, and render `<ConnectedApps client={oauthClient} />` and `<MCPSetupCard mcpUrl={...} />` in settings. See `docs/oauth.md` for CIMD, DCR, SEP-990 ID-JAG (`EnterpriseAuth`), SEP-2127 Server Card, and custom `CollectionNames`.

## 6. Fast Go tests with `tests.NewTestApp` template cloning

- **Root problem:** Calling `tests.NewTestApp(t.TempDir())` inside per-test helpers replays all PocketBase and app migrations under pure-Go SQLite (`-race`) and hashes throwaway test passwords on every single test, dominating Go CI time across `pbauth` consumer apps.
- **Canonical solution:** Build ONE pre-migrated (and optionally pre-seeded) `templateDir` once via `sync.Once` (`os.MkdirTemp`), run `app.Bootstrap()`, `app.RunAllMigrations()`, and optional seed/settings setup, flush SQLite WAL on both `app.DB()` and `app.AuxDB()` with `PRAGMA wal_checkpoint(TRUNCATE)`, call `app.ClearBootstrap()`, remove `templateDir` in `TestMain` after `m.Run()` (before `os.Exit(code)`), and pass `templateDir` into `tests.NewTestApp(templateDir)` per test (PocketBase `TempDirClone` clones it into an isolated dir cleaned by `app.Cleanup`).
- **5 critical pitfalls:**
  1. Checkpoint WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) on both `DB()` and `AuxDB()` and call `ClearBootstrap()` before cloning, otherwise uncheckpointed writes vanish when data files are copied.
  2. Clean up `templateDir` in `TestMain` after `m.Run()` and before `os.Exit(code)` (`defer` does not execute after `os.Exit`).
  3. Keep migration-from-scratch and schema-upgrade tests on empty `tests.NewTestApp(t.TempDir())`.
  4. Re-bind Go runtime hooks (`pbauth.Register`, `oauth.Register`, `OnServe`, etc.) and re-apply per-test env/settings overrides on every cloned app (`pbauth.Register` only registers runtime hooks on the `core.App` instance).
  5. Never share one live `*tests.TestApp` across mutating tests, always clone `templateDir` per test so test DB state stays 100% isolated.
- Read [Fast Go tests with `tests.NewTestApp` template cloning](references/integration.md#fast-go-tests-with-testsnewtestapp-template-cloning) for the full copy-pastable Go helper.

## 7. Verification commands

Run Go static checks and race tests with the in-process `mockidp` server:

```bash
go vet ./...
go test -race -count=1 ./...
```

Run React typecheck, tests, and library + demo build:

```bash
cd web
npm ci
npm run typecheck
npm test
npm run build
```

Verify live same-tab OAuth security controls (PKCE `S256`, `Cache-Control: no-store`, `Path=/api/oauth2-redirect` cookie scoping, open-redirect rejection, `SameSite=Lax`, cancellation and mismatch recovery):

```bash
node skills/pbauth/scripts/check-oauth.mjs   --start http://127.0.0.1:8090/api/auth/oauth/google/start   --callback http://127.0.0.1:8090/api/oauth2-redirect   --origin http://127.0.0.1:8090
```
