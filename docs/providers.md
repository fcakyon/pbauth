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

1. `GET <RoutePrefix>/oauth/{provider}/start` validates `return_to` (or `returnTo`) as a strict relative path, mints PKCE `S256` (`code_challenge_method=S256`) plus `state` (`pbauth_...`) paired to a 10-minute `HttpOnly` `SameSite=Lax` cookie (`__pbauth_oauth_state` scoped to `Path=/api/oauth2-redirect`), sets `Cache-Control: no-store`, and redirects to the provider.
2. All 6 providers return to `<PUBLIC_URL>/api/oauth2-redirect`. Apple uses `response_mode=form_post`, which `pbauth` answers with `303 See Other` to the same path as a GET carrying the posted `state`, `code` and `error`, so the state cookie is checked for every provider. Apple's first-login `user` stays on the server and never enters that URL. On error, cancellation (`access_denied`), or cookie mismatch, `pbauth` clears the state cookie and redirects `303 See Other` back to `<return_to>?auth_error=...`. On success, it mints a 60-second single-use ticket and redirects to `<return_to>#pbauth_ticket=...`.
3. `POST <RoutePrefix>/oauth/exchange` (`Cache-Control: no-store`) exchanges the ticket once for a PocketBase `{ token, record }` session (or `{ meta: { proof, owner, email, provider } }` when `mode=connect`).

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

Set `HF_CLIENT_ID` and `HF_CLIENT_SECRET` (or `HUGGINGFACE_CLIENT_ID` and `HUGGINGFACE_CLIENT_SECRET`). Uses `https://huggingface.co/oauth/authorize`, `https://huggingface.co/oauth/token`, and `https://huggingface.co/oauth/userinfo` with issuer `https://huggingface.co`, and RS256 JWKS `https://huggingface.co/oauth/jwks`.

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


## Provider app registration and official docs

Use `<PUBLIC_URL>/api/oauth2-redirect` (plus `http://127.0.0.1:8090/api/oauth2-redirect` locally) as the redirect URI across every provider below.

| Provider | How to create and configure the app | Official documentation |
| --- | --- | --- |
| Google | Google Cloud Console -> Google Auth Platform -> Web application OAuth client -> add redirect URI -> copy Client ID and Secret | [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect), [Web Server OAuth2](https://developers.google.com/identity/protocols/oauth2/web-server) |
| Apple | Apple Developer -> App ID (Sign in with Apple) -> Services ID (domains + Return URL) -> ES256 `.p8` key (Key ID + Team ID) | [Environment setup](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple), [Other platforms](https://developer.apple.com/documentation/signinwithapple/incorporating-sign-in-with-apple-into-other-platforms), [Client secrets](https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret) |
| Microsoft | Entra admin center -> App registrations -> Web platform redirect URI -> Client Secret -> Token configuration optional ID claims `email` and `xms_edov` | [Register app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app), [OIDC protocol](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc), [Optional claims](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims) |
| GitHub | GitHub Developer settings -> **GitHub App** (Account permission `Email addresses: Read-only`) or legacy OAuth App -> Callback URL + Client Secret | [Creating GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/about-creating-github-apps), [User access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) |
| Hugging Face | `huggingface.co/settings/connected-applications` -> New OAuth App -> enable `openid`, `profile`, `email` scopes + redirect URI | [Hugging Face OAuth docs](https://huggingface.co/docs/hub/oauth) |
| ChatGPT | OpenAI auth client -> register callback URI -> set `CHATGPT_CLIENT_ID` and `CHATGPT_CLIENT_SECRET` (`JWKS` verified against OpenAI) | Verified via OpenAI OIDC discovery and JWKS |
