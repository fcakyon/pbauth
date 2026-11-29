# Providers, same-tab OAuth2, and email authentication

`pbauth` supports six OAuth2 providers plus PocketBase's built-in email/password authentication. Provider credentials load automatically from environment variables or `Config.Providers`.

## Canonical keys and PocketBase slots

PocketBase stores `"oidc"` and `"oidc2"` in `_externalAuths.provider` for Hugging Face and ChatGPT. `pbauth` maps those slots to canonical keys in HTTP payloads (`/methods` and `/accounts`) and accepts either form in `Config.AllowedProviders` and `Config.MaxPerProvider`.

| Provider     | Canonical key | PocketBase name | Display name |
| ------------ | ------------- | --------------- | ------------ |
| Google       | `google`      | `google`        | Google       |
| Microsoft    | `microsoft`   | `microsoft`     | Microsoft    |
| GitHub       | `github`      | `github`        | GitHub       |
| Apple        | `apple`       | `apple`         | Apple        |
| Hugging Face | `huggingface` | `oidc`          | Hugging Face |
| ChatGPT      | `chatgpt`     | `oidc2`         | ChatGPT      |

Use `pbauth.CanonicalProviderKey(name)` and `pbauth.PocketBaseProviderName(key)` when converting manually.

## Same-tab redirect flow (default) and popup compatibility

By default, `pbauth` runs a full-page **same-tab OAuth2 redirect flow** so browsers, mobile webviews, and popup blockers never block login or account connection:

1. `GET <RoutePrefix>/oauth/{provider}/start` validates `return_to` (or `returnTo`) as a strict relative path, mints PKCE `S256` (`code_challenge_method=S256`) plus `state` (`pbauth_...`) paired to a 10-minute `HttpOnly` `SameSite=Lax` cookie (`__pbauth_oauth_state`), sets `Cache-Control: no-store`, and redirects to the provider.
2. All 6 providers return to `<PUBLIC_URL>/api/oauth2-redirect` (including Apple `response_mode=form_post`). On error, cancellation (`access_denied`), or cookie mismatch, `pbauth` clears the state cookie and redirects `303 See Other` back to `<return_to>?auth_error=...`. On success, it mints a 60-second single-use ticket and redirects to `<return_to>#pbauth_ticket=...`.
3. `POST <RoutePrefix>/oauth/exchange` exchanges the ticket once for a PocketBase `{ token, record }` session (or `{ meta: { proof, owner, email, provider } }` when `mode=connect`).

Non-`pbauth_` state values on `/api/oauth2-redirect` pass straight through to PocketBase's native SSE popup handler, so `flow: "popup"` also continues to work unchanged.

## Social provider credentials

Register `<PUBLIC_URL>/api/oauth2-redirect` as the redirect URI for every enabled provider.

### Google

Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### Microsoft

Set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`. `ProvidersFromEnv` adds `Extra["idTokenEmailClaim"] = "any_verified"` so PocketBase accepts `verified_primary_email` on consumer MSA accounts and `email` with `xms_edov=true` on Entra ID accounts while ignoring unverified `mail` claims.

### GitHub

Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. PocketBase requests `read:user` and `user:email` and resolves the verified primary address from `/user/emails`.

### Apple

Set `APPLE_CLIENT_ID` plus either a static `APPLE_CLIENT_SECRET` or your `.p8` key details:

| Variable            | Value                                                               |
| ------------------- | ------------------------------------------------------------------- |
| `APPLE_CLIENT_ID`   | Services ID (for example `com.example.web`)                         |
| `APPLE_TEAM_ID`     | 10-character Apple Developer Team ID                                |
| `APPLE_KEY_ID`      | 10-character Key ID for the Sign in with Apple key                  |
| `APPLE_PRIVATE_KEY` | Contents of the `.p8` private key PEM (`\n` escapes are normalized) |

`ResolveAppleClientSecret` mints a 150-day ES256 JWT (`aud: "https://appleid.apple.com"`, `iss: APPLE_TEAM_ID`, `sub: APPLE_CLIENT_ID`, header `kid: APPLE_KEY_ID`). `pbauth.Register` installs a cron job (`Config.AppleRefreshCron`, default `"0 3 * * 0"`) to regenerate the secret weekly.

### Hugging Face

Set `HF_CLIENT_ID` and `HF_CLIENT_SECRET` (or `HUGGINGFACE_CLIENT_ID` and `HUGGINGFACE_CLIENT_SECRET`). Uses `https://huggingface.co/oauth/authorize`, `https://huggingface.co/oauth/token`, and `https://huggingface.co/oauth/userinfo` with issuer `https://huggingface.co`.

### ChatGPT

Set `CHATGPT_CLIENT_ID` and `CHATGPT_CLIENT_SECRET` (or `OPENAI_OAUTH_CLIENT_ID` and `OPENAI_OAUTH_CLIENT_SECRET`). Uses `https://auth.openai.com/api/accounts/authorize`, `https://auth.openai.com/api/accounts/oauth/token`, `https://auth.openai.com/api/accounts/oauth/userinfo`, issuer `https://auth.openai.com`, and JWKS `https://auth.openai.com/.well-known/jwks.json`.

## Email, verification, password reset, and SMTP

Set `Config.EmailAuth` manually or with `pbauth.EmailAuthFromEnv()`:

| Variable                            | Field                      | Default |
| ----------------------------------- | -------------------------- | ------- |
| `PBAUTH_EMAIL_AUTH`                 | `Enabled`                  | `false` |
| `PBAUTH_EMAIL_SIGNUP`               | `AllowSignup`              | `false` |
| `PBAUTH_DISABLE_EMAIL_VERIFICATION` | `DisableEmailVerification` | `false` |
| `PBAUTH_DISABLE_PASSWORD_RESET`     | `DisablePasswordReset`     | `false` |
| `PBAUTH_ALLOW_EMAIL_CHANGE`         | `AllowEmailChange`         | `false` |
| `PBAUTH_MIN_PASSWORD_LENGTH`        | `MinPasswordLength`        | `8`     |

When `DisableEmailVerification` is `false`, `ApplySettings` sets the collection `AuthRule` to `verified = true`, so unverified accounts receive HTTP `403` on password login until they confirm via `POST /api/collections/users/confirm-verification`.

`ApplySMTPFromEnv` configures:

| Variable     | Effect                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `PUBLIC_URL` | Sets `Meta.AppURL` for links in verification and reset emails                                    |
| `MAIL_FROM`  | Sets `Meta.SenderName` and `Meta.SenderAddress`                                                  |
| `SMTP_URL`   | Enables SMTP from `smtp://user:pass@host:port` (STARTTLS) or `smtps://user:pass@host:port` (TLS) |

`ApplySMTPFromEnv` also sets rate limits of `10/60s` on `*:authWithPassword`, `5/60s` on `*:requestVerification`, and `5/60s` on `*:requestPasswordReset`.

If `Config.AllowEmail` is set, `pbauth` enforces it on email signup, verification requests, verification confirmation, password-reset requests, password-reset confirmation, and email-change requests.
