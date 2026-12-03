# Set up sign-in providers

Turn on any of six social providers and email login with environment variables. `pbauth.Register` reads them at startup, so you don't need to touch the PocketBase admin UI.

![Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT and email sign-in](assets/providers.svg)

> [!IMPORTANT]
> Every provider sends users back to `<PUBLIC_URL>/api/oauth2-redirect`. Register that URL in each provider app, plus `http://127.0.0.1:8090/api/oauth2-redirect` for local development.

## Social providers

Create an app with each provider you want, then set its two variables. A provider without credentials stays hidden from the sign-in card.

| Provider     | Variables                                                   | Where to create the app                                                                                                                                                     |
| ------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google       | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                  | [Google Auth Platform](https://developers.google.com/identity/protocols/oauth2/web-server): Web application client                                                          |
| Microsoft    | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`            | [Entra app registrations](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app): Web platform                                                  |
| GitHub       | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                  | [GitHub App](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/about-creating-github-apps) with `Email addresses: Read-only`, or an OAuth App |
| Apple        | `APPLE_CLIENT_ID` plus a `.p8` key ([below](#apple-p8-key)) | [Apple Developer](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple): App ID, Services ID and key               |
| Hugging Face | `HF_CLIENT_ID`, `HF_CLIENT_SECRET`                          | [Connected applications](https://huggingface.co/docs/hub/oauth) with `openid`, `profile` and `email` scopes                                                                 |
| ChatGPT      | `CHATGPT_CLIENT_ID`, `CHATGPT_CLIENT_SECRET`                | An OpenAI OAuth client with your callback URL                                                                                                                               |

Hugging Face also reads `HUGGINGFACE_CLIENT_ID` and `HUGGINGFACE_CLIENT_SECRET`, and ChatGPT also reads `OPENAI_OAUTH_CLIENT_ID` and `OPENAI_OAUTH_CLIENT_SECRET`.

What each provider needs beyond its two variables:

- **Microsoft**: add the optional ID claims `email` and `xms_edov` under Token configuration. pbauth then accepts only verified emails from personal and work accounts, which blocks the [nOAuth](linking.md#why-email-matching-is-blocked) takeover.
- **GitHub**: pbauth reads the verified primary email from `/user/emails`, so the app needs email read access.
- **Hugging Face and ChatGPT**: PocketBase has no built-in provider for them, so pbauth registers them in its generic `oidc` and `oidc2` slots and checks each ID token against the provider's published keys.

### Apple .p8 key

Apple's client secret is a JWT that expires within 6 months. Give pbauth the `.p8` key instead and it signs a 150-day secret at startup and renews it every Sunday at 03:00 (`Config.AppleRefreshCron`).

| Variable            | Value                                                  |
| ------------------- | ------------------------------------------------------ |
| `APPLE_CLIENT_ID`   | Services ID, for example `com.example.web`             |
| `APPLE_TEAM_ID`     | 10-character Team ID                                   |
| `APPLE_KEY_ID`      | 10-character Key ID of the Sign in with Apple key      |
| `APPLE_PRIVATE_KEY` | The `.p8` file contents. Escaped `\n` line breaks work |

A fixed `APPLE_CLIENT_SECRET` also works, but you have to replace it yourself before it expires.

## Email and password

Pass `pbauth.EmailAuthFromEnv()` as `Config.EmailAuth` to configure email login from these variables:

| Variable                            | Default | Effect                                                    |
| ----------------------------------- | ------- | --------------------------------------------------------- |
| `PBAUTH_EMAIL_AUTH`                 | `false` | Turns on email and password login                         |
| `PBAUTH_EMAIL_SIGNUP`               | `false` | Lets new users sign up with email                         |
| `PBAUTH_MIN_PASSWORD_LENGTH`        | `8`     | Shortest accepted password                                |
| `PBAUTH_DISABLE_EMAIL_VERIFICATION` | `false` | Lets unverified users sign in                             |
| `PBAUTH_DISABLE_PASSWORD_RESET`     | `false` | Turns off password reset                                  |
| `PBAUTH_ALLOW_EMAIL_CHANGE`         | `false` | Lets users change their email                             |
| `PBAUTH_VERIFICATION_MODE`          | `"otp"` | `"otp"` for 6-digit email codes, `"link"` for links       |
| `PBAUTH_PASSWORD_RESET_MODE`        | `"otp"` | `"otp"` for 6-digit email codes, `"link"` for reset links |
| `PBAUTH_OTP_LOGIN`                  | `false` | Enables PocketBase passwordless email OTP sign-in         |
| `PBAUTH_OTP_LENGTH`                 | `6`     | Numeric OTP length (clamped `6..10`)                      |
| `PBAUTH_OTP_DURATION_SECONDS`       | `300`   | OTP lifetime in seconds (default 5 minutes)               |

Verification is on by default (`"otp"` mode): new email signups verify with a 6-digit code via `POST /api/auth/otp/verify/request` and `/otp/verify/confirm` (which checks the user's password to block pre-hijacking), and password resets use `POST /api/auth/otp/reset/request` and `/otp/reset/confirm`. Set `VerificationMode` / `PasswordResetMode` to `"link"` to use PocketBase's verification and reset links instead. Built-in email templates are localized across `en`, `tr`, `ar` (`dir="rtl"`), `es`, `fr`, and `de` via `Accept-Language` or `LocaleFromRequest`, and can be overridden with `RenderEmail`.

Verification and reset emails need SMTP:

| Variable     | Effect                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL` | Base URL for the links inside emails                                                              |
| `MAIL_FROM`  | Sender, for example `Acme <hi@acme.dev>`                                                          |
| `SMTP_URL`   | `smtp://user:pass@host` for STARTTLS on port 587, or `smtps://user:pass@host` for TLS on port 465 |

pbauth also rate limits password login to 10 attempts per minute, and verification and reset emails to 5 per minute. `Config.AllowEmail`, when set, applies to email signup, verification, password reset and email change too.

## How same-tab sign-in works

![Same-tab sign-in from provider redirect to session exchange](assets/auth-flow.svg)

The whole sign-in runs in the tab the user started in, so popup blockers and in-app browsers can't break it:

1. **Start**: `GET /api/auth/oauth/{provider}/start` checks that `return_to` is a path on your site (over 3072 bytes it keeps only the path, or `/` when the path alone is longer), creates a PKCE `S256` challenge and a 10-minute state, and binds the state to an `HttpOnly` cookie that only `/api/oauth2-redirect` receives.
2. **Callback**: the provider returns to `/api/oauth2-redirect`. pbauth checks the cookie, then sends the user back to `return_to` with a single-use ticket in the URL fragment, which stays out of server logs. PocketBase's activity log skips successful start and callback requests, since their URLs carry the `login_hint` email and the provider's code. A cancel or an error returns `?auth_error=` instead.
3. **Exchange**: the React client posts the ticket to `/api/auth/oauth/exchange` within 60 seconds and receives the PocketBase session.

Apple posts its callback as a form, so pbauth converts it into a `303` redirect to the same URL first, and the cookie check covers Apple too. PocketBase's own popup flow still works: callbacks whose state doesn't start with `pbauth_` pass straight through, so `flow: "popup"` behaves as before.

## Provider names in the API

PocketBase stores Hugging Face as `oidc` and ChatGPT as `oidc2`. pbauth's routes always return the readable key, and `Config.AllowedProviders` and `Config.MaxPerProvider` accept either form.

| Provider                         | Key in pbauth | Name in PocketBase |
| -------------------------------- | ------------- | ------------------ |
| Hugging Face                     | `huggingface` | `oidc`             |
| ChatGPT                          | `chatgpt`     | `oidc2`            |
| Google, Microsoft, GitHub, Apple | Same in both  | Same in both       |

`pbauth.CanonicalProviderKey` and `pbauth.PocketBaseProviderName` convert between them.

## Config options

Every field is optional.

| Field                             | Default                                     | What it does                                                                                    |
| --------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `Collection`                      | `"users"`                                   | Auth collection pbauth manages                                                                  |
| `AllowedProviders`                | all 6                                       | Providers this collection accepts                                                               |
| `Providers`                       | from env                                    | Provider configs, when you don't use environment variables                                      |
| `MaxPerProvider`                  | unlimited                                   | Linked accounts allowed per provider. `0` blocks a provider                                     |
| `EmailAuth`                       | off                                         | Email login rules, usually `EmailAuthFromEnv()`                                                 |
| `SessionDuration`                 | collection default                          | Session token lifetime                                                                          |
| `RoutePrefix`                     | `"/api/auth"`                               | Base path for pbauth's routes                                                                   |
| `ExposeMethodsRoute`              | `false`                                     | Serves `GET /api/auth/methods` to signed-out visitors                                           |
| `AllowEmail`                      | none                                        | Decides which emails may sign in or sign up                                                     |
| `IsAuthorizedUser`                | none                                        | Checked on every session, sign-in and account route                                             |
| `AllowExistingUnlinkedEmailMatch` | `false`                                     | Lets a social login claim a user that has no linked accounts yet                                |
| `AllowUnlinkLastWhenPasswordSet`  | `false`                                     | Lets a user with a verified password remove their last linked account                           |
| `OnUserSync`                      | none                                        | Copies provider data onto the user after each social login                                      |
| `OnBeforeOAuthCreate`             | none                                        | Supplies `e.CreateData` on brand-new OAuth signups after `AllowEmail` passes                    |
| `OnAccountProof`                  | none                                        | Adds non-reserved claims to the proof JWT and extra metadata to the proof response              |
| `OnAccountConnect`                | none                                        | Runs inside `/accounts/connect` SQL transaction with `claims` and optional `extra` payload      |
| `OnOAuthSuccess`                  | none                                        | Runs after `OnUserSync` on each completed social login                                          |
| `OnMerge`                         | none                                        | Merges two users when one links an account the other owns. Without it the link fails with `409` |
| `ProofHeaders`                    | `X-Account-Proof`, `X-PBAuth-Account-Proof` | Headers that turn a login into an account-linking proof                                         |
| `ProofSecretSuffix`               | `"pbauth-account-proof"`                    | Added to the user's token key to sign proofs                                                    |
| `ProofTTL`                        | `5m`                                        | How long a linking proof stays valid                                                            |
| `DisableCOOPMiddleware`           | `false`                                     | Stops pbauth from setting `Cross-Origin-Opener-Policy`                                          |
| `AppleRefreshCron`                | `"0 3 * * 0"`                               | When the Apple secret is renewed                                                                |
