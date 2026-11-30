# pbauth

Multi-provider OAuth2, email/password auth, remembered 1-click sign-in, and proof-verified multi-account linking for PocketBase Go backends and React apps.

- **Docs and live playground:** [pbauth.akyonlabs.com](https://pbauth.akyonlabs.com) and [pbauth.akyonlabs.com/demo/](https://pbauth.akyonlabs.com/demo/)
- **Flow:** Same-tab PKCE `S256` redirect by default (`GET /api/auth/oauth/{provider}/start` -> `/api/oauth2-redirect`), with `flow: "popup"` available as an opt-in
- **Agent plugin:** Works with Antigravity (`plugin.json`), Claude Code (`.claude-plugin/plugin.json`), and Codex (`npx skills add fcakyon/pbauth`)

![Account linking and sign-in flow](docs/assets/auth-flow.svg)

## Footprint per deployed app

When you self-host 5 small apps on one machine, per-app baseline RAM decides whether everything fits on one modest VPS. Below is **PocketBase + `pbauth`** measured on Linux (`24.23 MiB` stripped Go binary, SQLite embedded) beside **Better Auth** and **Self-hosted Supabase**:

| Stack                      | Process model                                                | 1 self-hosted app                                       | 5 isolated self-hosted apps                           | Extra services  |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------- | --------------- |
| **PocketBase + `pbauth`**  | 1 static Go binary + SQLite                                  | **`37.16 MiB`** idle RSS (`37.79 MiB` active, measured) | **`185.55 MiB`** total RSS (5 processes, measured)    | None            |
| **Better Auth**            | Node.js server + Postgres (or SQLite)                        | `130-300 MiB` (`80-150 MiB` on SQLite)                  | `450-900 MiB` shared Postgres (`0.7-1.5 GB` isolated) | Node + Postgres |
| **Supabase (self-hosted)** | Postgres, GoTrue, Kong, PostgREST, Studio, Realtime, Storage | `1.5-3 GB` idle stack (`4 GB` docs min)                 | `7.5-15+ GB` isolated stacks                          | 7+ containers   |

> [!NOTE]
> Centralized SSO servers (**Keycloak** / **Authentik**) share one ~`512 MiB` to `1.5 GB` stack across apps. `pbauth` targets per-app self-hosted PocketBase instances where every app keeps its own SQLite database and isolated `users` table. Full methodology in [Footprint benchmarks](docs/benchmarks.md).

![1 app vs 5 self-hosted apps RAM comparison](docs/assets/ram-comparison.svg)

![React sign-in and linked accounts preview](docs/assets/ui-preview.svg)

## Quick start in Go

Install the module:

```bash
go get github.com/fcakyon/pbauth@v0.1.2
```

Register `pbauth` on a PocketBase app. Provider credentials load from environment variables automatically, and `OnServe` mounts the same-tab redirect endpoints, account-linking routes, `_externalAuths` schema update, providers, and SMTP settings:

```go
app := pocketbase.New()
pbauth.RegisterMigrations()
pbauth.Register(app, pbauth.Config{
	EmailAuth:          pbauth.EmailAuthFromEnv(),
	ExposeMethodsRoute: true,
})
err := app.Start()
if err != nil {
	log.Fatal(err)
}
```

## Environment variables

Set credentials only for the providers your app enables. Every OAuth2 callback URI uses `<PUBLIC_URL>/api/oauth2-redirect`.

| Provider or setting | Environment variables                                                                            | Notes                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Google              | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                       | Standard OAuth2 userinfo with PKCE `S256`                                                                  |
| Microsoft           | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`                                                 | Sets `idTokenEmailClaim=any_verified` for MSA and Entra ID                                                 |
| GitHub              | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                                                       | Reads verified primary email from `/user/emails`                                                           |
| Apple               | `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET` or `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Uses `form_post`, mints 150-day ES256 JWT from `.p8`, rotates weekly                                       |
| Hugging Face        | `HF_CLIENT_ID`, `HF_CLIENT_SECRET` (or `HUGGINGFACE_CLIENT_*`)                                   | Uses PocketBase slot `oidc`                                                                                |
| ChatGPT             | `CHATGPT_CLIENT_ID`, `CHATGPT_CLIENT_SECRET` (or `OPENAI_OAUTH_CLIENT_*`)                        | Uses PocketBase slot `oidc2` with OpenAI JWKS verification                                                 |
| Email auth          | `PBAUTH_EMAIL_AUTH`, `PBAUTH_EMAIL_SIGNUP`, `PBAUTH_MIN_PASSWORD_LENGTH`                         | Optional `PBAUTH_DISABLE_EMAIL_VERIFICATION`, `PBAUTH_DISABLE_PASSWORD_RESET`, `PBAUTH_ALLOW_EMAIL_CHANGE` |
| SMTP                | `PUBLIC_URL`, `MAIL_FROM`, `SMTP_URL`                                                            | Supports `smtp://` (STARTTLS) and `smtps://` (TLS)                                                         |

## React components

Install from `web/` alongside the PocketBase JS SDK:

```bash
npm install pocketbase ./web
```

```tsx
import PocketBase from "pocketbase";
import "pbauth/pbauth.css";
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pbauth";

const pb = new PocketBase(window.location.origin);
const client = createPBAuthClient(pb);

export function SignInPage() {
  return <AuthCard client={client} onAuthenticated={() => location.assign("/")} />;
}

export function AccountSettingsPage() {
  return <LinkedAccounts client={client} />;
}
```

`<AuthCard />` uses a clean header by default (`brand` optional), completes same-tab OAuth redirects while mounted on the return page ([dialogs and gated UI](docs/ui.md#where-the-sign-in-returns)), offers 1-click remembered last login (`[Logo] email [Last used]`), and adapts 1 to 6 provider tiles cleanly across desktop and phone widths.

## Agent plugin installation

This repository ships cross-harness manifests at the root (`plugin.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`) pointing to [skills/pbauth/SKILL.md](skills/pbauth/SKILL.md) and the live zero-credential check script [skills/pbauth/scripts/check-oauth.mjs](skills/pbauth/scripts/check-oauth.mjs).

```bash
npx skills add fcakyon/pbauth
```

## Config options

| Field                             | Default                                     | Purpose                                                                                   |
| --------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Collection`                      | `"users"`                                   | Target PocketBase auth collection                                                         |
| `AllowedProviders`                | all 6                                       | Canonical or PocketBase names allowed on this collection                                  |
| `Providers`                       | `ProvidersFromEnv()`                        | Explicit `[]core.OAuth2ProviderConfig` slice when non-nil                                 |
| `MaxPerProvider`                  | `nil` (unlimited)                           | Max connected accounts per user per provider (`0` blocks connecting)                      |
| `EmailAuth`                       | disabled                                    | Email/password sign-in, signup, verification, reset, and email-change rules               |
| `SessionDuration`                 | collection default                          | Auth token lifetime when greater than zero                                                |
| `RoutePrefix`                     | `"/api/auth"`                               | Base path for `/methods`, `/oauth/*`, `/accounts`, `/accounts/connect`, `/accounts/{id}`  |
| `ExposeMethodsRoute`              | `false`                                     | Serves `GET <RoutePrefix>/methods` without authentication                                 |
| `ProofHeaders`                    | `X-Account-Proof`, `X-PBAuth-Account-Proof` | Request headers that switch OAuth2 exchange into proof-token mode                         |
| `ProofSecretSuffix`               | `"pbauth-account-proof"`                    | Suffix appended to `record.TokenKey()` when signing proof JWTs                            |
| `ProofTTL`                        | `5m`                                        | Expiration window for account proof JWTs                                                  |
| `AllowEmail`                      | `nil`                                       | Predicate gating OAuth2 login, signup, verification, and password reset                   |
| `IsAuthorizedUser`                | `nil`                                       | Predicate checked on sessions, sign-ins, and account routes                               |
| `AllowExistingUnlinkedEmailMatch` | `false`                                     | Allows OAuth2 to link an existing unlinked user with zero `_externalAuths` rows           |
| `AllowUnlinkLastWhenPasswordSet`  | `false`                                     | Permits removing the final OAuth2 link when password auth is active on a verified account |
| `OnUserSync`                      | `nil`                                       | Syncs user fields after OAuth2 login commits, before writing the HTTP response            |
| `OnOAuthSuccess`                  | `nil`                                       | Runs after `OnUserSync` on completed non-proof OAuth2 logins                              |
| `OnMerge`                         | `nil` (`409 Conflict`)                      | Transaction callback to merge another user when linking an already-owned identity         |
| `DisableCOOPMiddleware`           | `false`                                     | Skips `Cross-Origin-Opener-Policy` headers on regular and redirect routes                 |
| `AppleRefreshCron`                | `"0 3 * * 0"`                               | Weekly schedule to rotate Apple ES256 client secrets                                      |

## Testing with mockidp in CI

The `mockidp` package starts an in-process `httptest.Server` simulating Google, Microsoft (personal MSA, Entra ID, and unverified spoof rejection), GitHub `/user/emails`, Apple (ES256 `id_token`, `/apple/keys`, Hide My Email, and `.p8` client secret verification), Hugging Face (`oidc`), and ChatGPT (`oidc2` with RS256 `id_token`, `/chatgpt/userinfo`, and `/chatgpt/keys`).

```go
func TestAuth(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("alice-google", mockidp.User{
		Subject: "g-1",
		Email:   "alice@example.com",
		Name:    "Alice",
	})

	app, err := tests.NewTestApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer app.Cleanup()

	pbauth.Register(app, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
	})
}
```

## Documentation

- [Provider setup and same-tab OAuth2](docs/providers.md)
- [Account linking and nOAuth defense](docs/linking.md)
- [React UI components and theming](docs/ui.md)
- [Footprint benchmarks (1 vs 5 apps)](docs/benchmarks.md)
- [Design system rules](DESIGN.md)
- [Provider app setup guides](skills/pbauth/references/provider-setup.md)
- [Agent integration skill](skills/pbauth/SKILL.md)
