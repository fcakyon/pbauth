---
name: pbauth
description: Use when adding or updating multi-provider social login, PocketBase email authentication, same-tab OAuth2 redirect flows, remembered 1-click sign-in, or multi-account linking in a PocketBase Go + React app with github.com/fcakyon/pbauth.
---

# pbauth integration skill

Use this skill when wiring `github.com/fcakyon/pbauth` into a PocketBase Go backend and React frontend. `pbauth` uses **same-tab OAuth2 redirect + PKCE `S256` by default**, offers a **1-click remembered last login**, supports **6 providers** (Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT) alongside **PocketBase email/password, verification, and password reset**, and defends against **nOAuth pre-hijacking**.

## 1. Go backend setup

1. Add the dependency: `go get github.com/fcakyon/pbauth@v0.1.0`
2. Call `pbauth.RegisterMigrations()` before `app.Bootstrap()`.
3. Call `pbauth.Register(app, cfg)` with `pbauth.Config`:
   - Leave `Providers: nil` to auto-load configured providers from environment variables (`GOOGLE_CLIENT_*`, `MICROSOFT_CLIENT_*`, `GITHUB_CLIENT_*`, `APPLE_CLIENT_*` / `APPLE_TEAM_ID` + `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY`, `HF_CLIENT_*`, `CHATGPT_CLIENT_*`).
   - Use `AllowedProviders` to restrict which canonical or PocketBase names (`google`, `microsoft`, `github`, `apple`, `huggingface`/`oidc`, `chatgpt`/`oidc2`) the app accepts.
   - Set `ExposeMethodsRoute: true` when rendering `<AuthCard />`.
   - Use `EmailAuth: pbauth.EmailAuthFromEnv()` (or explicit `EmailAuthConfig`) plus `PUBLIC_URL`, `MAIL_FROM`, and `SMTP_URL` for verification and reset links.
   - Leave `OnMerge: nil` unless you intend to merge two existing user records inside one SQL transaction when a user links an already-owned social identity. Otherwise connecting an existing identity belonging to another user safely returns `409 Conflict`.
   - Leave `AllowExistingUnlinkedEmailMatch: false` unless you deliberately want unlinked first-time OAuth logins to match existing zero-link email accounts.

## 2. Redirect and callback rules

- Every provider shares a single callback URI: `<PUBLIC_URL>/api/oauth2-redirect`.
- Same-tab flow runs through `GET <RoutePrefix>/oauth/{provider}/start`, `<PUBLIC_URL>/api/oauth2-redirect`, and `POST <RoutePrefix>/oauth/exchange`.
- Non-`pbauth_` state values on `/api/oauth2-redirect` pass through to PocketBase's built-in popup handler untouched so native popups (`flow: "popup"`) also work.
- Read [integration reference](references/integration.md) for return-destination validation, Apple `form_post`, Microsoft nOAuth `any_verified` claims, and remembered-profile rules.

## 3. React frontend setup

1. Install from `github.com/fcakyon/pbauth` or copy `web/src/` and import `"pbauth/pbauth.css"`.
2. Create the client with `createPBAuthClient(pb)` using the same `collection` and `routePrefix` (`"/api/auth"`) as Go. `flow` defaults to `"redirect"` (same tab).
3. Render `<AuthCard client={client} onAuthenticated={...} />` (`brand` is omitted by default so the header stays clean).
4. Render `<LinkedAccounts client={client} />` inside authenticated settings so users can view, add (multiple accounts per provider when allowed), and safely unlink providers.
5. Do not read `localStorage` saved login metadata before verified authentication or trust it for authorization.

## 4. Verification commands

Run Go static checks and race tests with the in-process `mockidp` server:

```bash
go vet ./...
go test -race -count=1 ./...
```

Run React checks and demo build:

```bash
cd web
npm ci
npm run typecheck
npm test
npm run build
```

Verify live same-tab OAuth security controls (PKCE `S256`, `Cache-Control: no-store`, open-redirect rejection, `SameSite=Lax` cookie attributes, cancellation and mismatch recovery) against a running server without credentials:

```bash
node skills/pbauth/scripts/check-oauth.mjs \
  --start http://127.0.0.1:8090/api/auth/oauth/google/start \
  --callback http://127.0.0.1:8090/api/oauth2-redirect \
  --origin http://127.0.0.1:8090
```
