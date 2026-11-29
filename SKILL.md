# pbauth integration skill

The cross-harness plugin manifests at the repository root (`plugin.json` for Antigravity and `.claude-plugin/plugin.json` for Claude Code) point to [skills/pbauth/SKILL.md](skills/pbauth/SKILL.md).

## Backend checklist

1. Call `pbauth.RegisterMigrations()` before `app.Bootstrap()`.
2. Call `pbauth.Register(app, cfg)` with `pbauth.Config` (`EmailAuth: pbauth.EmailAuthFromEnv()`, `ExposeMethodsRoute: true`).
3. Leave `Config.Providers` nil to load Google, Microsoft, GitHub, Apple (static secret or `.p8`), Hugging Face (`oidc`), and ChatGPT (`oidc2`) from environment variables.
4. Set `PUBLIC_URL`, `MAIL_FROM`, and `SMTP_URL` when using email verification or password reset.
5. Set `OnMerge` only when you want two existing accounts merged transactionally on conflict. Without `OnMerge`, connecting an already-owned social identity returns `409 Conflict`.

## Frontend checklist

1. Import `"pbauth/pbauth.css"` and create the client with `createPBAuthClient(pb)` (defaults to `flow: "redirect"` same-tab OAuth2 and `rememberKey: "pbauth.lastLogin"`).
2. Render `<AuthCard client={client} onAuthenticated={...} />` (`brand` is omitted by default so the header stays compact).
3. Render `<LinkedAccounts client={client} />` inside authenticated settings.

## Verification

Run Go tests (`mockidp`), React unit tests, and the zero-credential live OAuth check:

```bash
go vet ./... && go test -race -count=1 ./...
cd web && npm run typecheck && npm test && npm run build
node skills/pbauth/scripts/check-oauth.mjs --start http://127.0.0.1:8090/api/auth/oauth/google/start --callback http://127.0.0.1:8090/api/oauth2-redirect --origin http://127.0.0.1:8090
```
