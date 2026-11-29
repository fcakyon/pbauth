# pbauth Integration Reference

## Same-tab OAuth2 redirect flow and security controls

1. **Start (`GET <RoutePrefix>/oauth/{provider}/start`):**
   - Validates `return_to` (or `returnTo`) as a strict relative path starting with a single `/` and containing no scheme, host, control bytes, backslashes `\`, `//`, `/\`, `/%2f`, or `%5c`. Unsafe inputs fall back to `/`.
   - Sets `Cache-Control: no-store` and `Pragma: no-cache`.
   - Binds a fresh `HttpOnly`, `SameSite=Lax`, `Max-Age >= 600` cookie (`__pbauth_oauth_state`, `Path=/api/oauth2-redirect`, adding `Secure` on HTTPS) via SHA-256 hash to the one-time server transaction keyed by `pbauth_<random>` state.
   - Generates a fresh PKCE `S256` verifier/challenge (`code_challenge_method=S256`).
   - Sends `response_mode=form_post` for Apple and forwards `login_hint` (when provided by the 1-click remembered login button) or `prompt=select_account` (when chosen from the provider grid).

2. **Callback (`GET|POST <PUBLIC_URL>/api/oauth2-redirect`):**
   - Intercepts only requests whose `state` starts with `pbauth_`. Other requests call `e.Next()` unchanged so PocketBase's native SSE popup flow keeps working.
   - Clears `__pbauth_oauth_state` (`Max-Age=-1`) and sets `Cache-Control: no-store` on every outcome (success, cancel, mismatch, expiry).
   - Answers a `pbauth_` POST (Apple `form_post`) with `303 See Other` to `GET /api/oauth2-redirect?state=...&code=...&error=...`, leaving the cookie untouched and keeping the posted first-login name on the pending transaction so it stays out of the URL and request logs. A cross-site POST omits the `SameSite=Lax` cookie, while the top-level GET that follows carries it, so a forged form POST with another browser's `state` and `code` cannot sign anyone in.
   - Verifies the cookie hash with `subtle.ConstantTimeCompare` on every callback, consumes the server transaction atomically, and only then stores Apple's first-login `name` under `@redirect_name_<code>`.
   - Recovers missing/expired state or `error=access_denied` via `303 See Other` back to `<returnTo>?auth_error=...&auth_provider=...` instead of exposing raw `401`/`400` JSON.
   - On success, issues a 60-second single-use handoff `ticket` and redirects `303 See Other` to `<returnTo>#pbauth_ticket=<ticket>&pbauth_mode=login|connect&pbauth_provider=<provider>` (fragment stays out of server access logs and HTTP `Referer` headers).

3. **Exchange (`POST <RoutePrefix>/oauth/exchange`, `Cache-Control: no-store`):**
   - Accepts `{ "ticket": "..." }`, consumes the ticket atomically, and dispatches internally to `/api/collections/<collection>/auth-with-oauth2` with the server-stored `codeVerifier` and `redirectURL`.
   - Strips any client-supplied proof headers when `mode == "login"` and injects `cfg.proofHeaders()[0]: "1"` only when `mode == "connect"` with the caller's `Authorization` header.

## Remembered 1-click last login

- Stored client-side in `localStorage` under `pbauth.lastLogin` (configurable via `rememberKey`) as non-secret `{ email, provider }`.
- Persists across sign-out so returning visitors get a single 44px button (`[Logo] email [Last used]`) that triggers `login_hint=<email>` for social providers or prefills the email input for password logins.
- Never used for authorization, auto-linking, or bypassing provider authentication. Passwords, OAuth codes, and session tokens are never stored in `rememberKey`.
- Selecting another provider from the grid omits `login_hint` and requests `prompt=select_account` where supported (Google, Microsoft, Hugging Face, ChatGPT).

## Provider notes and PocketBase slots

- **Google:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` -> `google`
- **Microsoft:** `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` -> `microsoft` with `Extra["idTokenEmailClaim"] = "any_verified"` (blocks unverified `xms_edov=false` claims on Entra ID and accepts `verified_primary_email` on consumer MSA)
- **GitHub:** `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` -> `github` reading verified primary email from `/user/emails`
- **Apple:** `APPLE_CLIENT_ID` + (`APPLE_CLIENT_SECRET` or `APPLE_TEAM_ID` + `APPLE_KEY_ID` + `APPLE_PRIVATE_KEY`) -> `apple` (mints 150-day ES256 client secrets and rotates weekly)
- **Hugging Face:** `HF_CLIENT_ID` + `HF_CLIENT_SECRET` -> PocketBase slot `oidc` (mapped to canonical key `huggingface`)
- **ChatGPT / OpenAI:** `CHATGPT_CLIENT_ID` + `CHATGPT_CLIENT_SECRET` -> PocketBase slot `oidc2` (mapped to canonical key `chatgpt`, verifies ID tokens against OpenAI JWKS) and Hugging Face sets JWKS `https://huggingface.co/oauth/jwks`

## Account linking and last-identity guard

- `_externalAuths` migration (`RegisterMigrations()` and `ApplyExternalAuthsSchema`) converts `idx_externalAuths_record_provider` to a non-unique index so a single user record can link multiple identities of the same provider (for example personal Google + work Google).
- `DELETE <RoutePrefix>/accounts/{id}` and `DELETE /api/collections/_externalAuths/records/{id}` run in a transaction and reject deleting the final identity unless `AllowUnlinkLastWhenPasswordSet: true` is configured and the user has a verified password login.
- Explicit `MaxPerProvider` entries set to `0` block linking for that provider (`GET /methods` and `GET /accounts` preserve `0`), while omitted keys remain unlimited.


## Cache headers, memory pruning, and native PocketBase RateLimits

- `GET <RoutePrefix>/methods` emits `Cache-Control: public, max-age=60, stale-while-revalidate=300` while `/accounts*` emits `Cache-Control: private, no-store` and `Vary: Authorization`.
- `pruneExpiredOAuthEntries` evicts expired state/ticket entries using PocketBase v0.40's native `app.Store().Keys()`.
- Native PocketBase `RateLimits` protect password auth (`10/60s`), verification (`5/60s`), reset (`5/60s`), OAuth start (`GET <prefix>/oauth/` `60/60s`), and ticket exchange (`POST <prefix>/oauth/exchange` `40/60s`).
