# Social provider app creation and setup guide

Configure each provider with the shared callback URI `<PUBLIC_URL>/api/oauth2-redirect` (and `http://127.0.0.1:8090/api/oauth2-redirect` for local testing).

Every provider below uses same-tab OAuth2 with PKCE `S256` (`GET <RoutePrefix>/oauth/{provider}/start`) and verifies email ownership server-side before creating or linking accounts.

## 1. Google

1. **Branding**: Open Google Cloud Console (**APIs & Services -> Google Auth Platform -> Branding**) and set:
   - App name and a square App logo (`>= 120x120`)
   - User support email and Developer contact email
   - Authorized domains (your root domain)
   - Application home page (`<PUBLIC_URL>`, with the app name and description visible in HTML `<title>` and `<h1>`)
   - Application privacy policy link (`<PUBLIC_URL>/privacy`, publicly reachable without login and serving English when inspected by US reviewers)
2. **Search Console ownership**: Verify ownership of the root authorized domain in Google Search Console under the same Google account managing the GCP project.
3. **Audience & Branding Verification (default)**: Under **Audience**, click **Publish app** (`Testing` -> `In production`). Create the Web OAuth client under **Clients -> Create client -> Web application** with Authorized redirect URI `<PUBLIC_URL>/api/oauth2-redirect`. Once `<PUBLIC_URL>` and `<PUBLIC_URL>/privacy` are live, **submit Branding Verification in Verification Center** by default. Unverified External apps hide the custom App name and logo and display `"Sign in to <root-domain>"` instead of `"Sign in to <App Name>"`. Standard `openid`, `email`, and `profile` sign-in needs only Branding Verification (no CASA security audit and no verification video).
4. Copy the Client ID and Client Secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Best practices handled by `pbauth`: requests minimal `openid`, `email`, and `profile` scopes, verifies `email_verified`, uses immutable Google `sub` in `_externalAuths.providerId`, sends `login_hint` for 1-click remembered login, and passes `prompt=select_account` for fresh account switching.

Official documentation:
- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)

## 2. Sign in with Apple

Apple requires a Services ID and ES256 private key JWT rather than a static password secret.

1. In Apple Developer (**Certificates, Identifiers & Profiles -> Identifiers**), ensure a primary **App ID** exists with **Sign in with Apple** enabled.
2. Create a **Services ID** (for example `com.example.web`), check **Sign in with Apple**, click **Configure**, select your Primary App ID, add your web domain, and add Return URL `<PUBLIC_URL>/api/oauth2-redirect`.
3. Under **Keys**, create a key with **Sign in with Apple** enabled, download the `.p8` file, and record the 10-character **Key ID** and your 10-character **Team ID**.
4. Set `APPLE_CLIENT_ID` (the Services ID), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY` (`\n` newlines normalized automatically).
5. Best practices handled by `pbauth`: requests `response_mode=form_post` and `name email` scopes, handles POST callbacks on `/api/oauth2-redirect` including `error=user_cancelled_authorize`, stores Apple's first-login name under `@redirect_name_<code>`, mints short-horizon ES256 secrets rotated weekly via cron (`AppleRefreshCron`), and verifies Apple JWKS ID tokens (`https://appleid.apple.com/auth/keys`).
6. Optional compliance: configure Server-to-Server Notifications if your product requires Apple revocation webhooks.

Official documentation:
- [Configuring your environment for Sign in with Apple](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple)
- [Incorporating Sign in with Apple into other platforms](https://developer.apple.com/documentation/signinwithapple/incorporating-sign-in-with-apple-into-other-platforms)
- [Creating a client secret](https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret)

## 3. Microsoft (Entra ID and personal Microsoft accounts)

Microsoft Entra ID requires verified-email defense against mutable `email` claims (nOAuth pre-hijacking).

1. Sign in to the Microsoft Entra admin center and open **Entra ID -> App registrations -> New registration**.
2. Choose **Accounts in any organizational directory and personal Microsoft accounts** (or single/multi-tenant as needed).
3. Under **Authentication -> Add a platform -> Web**, register `<PUBLIC_URL>/api/oauth2-redirect`.
4. Under **Certificates & secrets -> Client secrets**, create a secret and copy its **Value** (not the Secret ID) into `MICROSOFT_CLIENT_SECRET`, alongside the Application (client) ID in `MICROSOFT_CLIENT_ID`.
5. Under **Token configuration -> Add optional claim -> ID**, add `email` and `xms_edov` so Entra ID emits domain-verification status on organizational tokens.
6. Under **Entra ID -> App registrations -> Branding & properties**, configure the **Display name**, **Logo**, **Home page URL** (`<PUBLIC_URL>`), and **Privacy statement URL** (`<PUBLIC_URL>/privacy`).
7. Best practices handled by `pbauth`: sets `Extra["idTokenEmailClaim"] = "any_verified"`, accepting `verified_primary_email` on consumer MSA and requiring `xms_edov=true` on Entra ID while failing closed on unverified claims.

Official documentation:
- [Quickstart: Register an application with the Microsoft identity platform](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
- [Microsoft identity platform and OpenID Connect](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc)
- [Configure optional claims (`xms_edov`)](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims)

## 4. GitHub (GitHub App recommended, or OAuth App)

GitHub recommends **GitHub Apps** over legacy OAuth Apps for fine-grained permissions and short-lived user tokens.

1. Open GitHub **Settings -> Developer settings -> GitHub Apps -> New GitHub App** (or **OAuth Apps -> New OAuth App** for legacy setups).
2. Set Callback URL to `<PUBLIC_URL>/api/oauth2-redirect`.
3. For a GitHub App, open **Permissions & events -> Account permissions** and set **Email addresses** to **Read-only** (keep repository permissions disabled unless needed).
4. Generate a Client Secret and set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
5. Best practices handled by `pbauth`: requests minimal `read:user` and `user:email`, fetches verified primary email via GitHub's `/user/emails` endpoint (handling private email settings safely), sends PKCE `S256` where enabled, forwards `login` hint for 1-click remembered sign-in, and stores GitHub's immutable numeric user `id` in `_externalAuths`.

Official documentation:
- [About creating GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/about-creating-github-apps)
- [Generating a user access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)
- [Authorizing OAuth Apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)

## 5. Hugging Face (Sign in with Hugging Face)

1. Open Hugging Face **Settings -> Connected Applications** (`https://huggingface.co/settings/connected-applications`) or your organization application settings (`https://huggingface.co/organizations/<org>/settings/applications`) and create a confidential OAuth App.
2. Add Redirect URI `<PUBLIC_URL>/api/oauth2-redirect`.
3. Enable `openid`, `profile`, and `email` scopes (keep write/repo scopes disabled unless required by your app).
4. Copy the Client ID and Client Secret into `HF_CLIENT_ID` and `HF_CLIENT_SECRET` (or `HUGGINGFACE_CLIENT_ID` and `HUGGINGFACE_CLIENT_SECRET`).
5. Best practices handled by `pbauth`: binds to PocketBase's `oidc` slot under canonical key `huggingface`, configures `https://huggingface.co/oauth/authorize`, `https://huggingface.co/oauth/token`, `https://huggingface.co/oauth/userinfo`, issuer `https://huggingface.co`, RS256 JWKS verification at `https://huggingface.co/oauth/jwks`, PKCE `S256`, `login_hint`, and `prompt=select_account`.

Official documentation:
- [Hugging Face OAuth guide](https://huggingface.co/docs/hub/oauth)
- [Hugging Face OIDC discovery metadata](https://huggingface.co/.well-known/openid-configuration)

## 6. ChatGPT / OpenAI OAuth

1. Create an OAuth client with OpenAI auth (`https://auth.openai.com`) and register `<PUBLIC_URL>/api/oauth2-redirect` as its callback URI.
2. Set `CHATGPT_CLIENT_ID` and `CHATGPT_CLIENT_SECRET` (or `OPENAI_OAUTH_CLIENT_ID` and `OPENAI_OAUTH_CLIENT_SECRET`).
3. Best practices handled by `pbauth`: binds to PocketBase's `oidc2` slot under canonical key `chatgpt`, verifies RS256 ID tokens against `https://auth.openai.com/.well-known/jwks.json` with issuer `https://auth.openai.com`, and sends PKCE `S256`, `login_hint`, and `prompt=select_account`.
