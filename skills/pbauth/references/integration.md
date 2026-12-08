# pbauth Integration Reference

## Same-tab OAuth2 redirect flow and security controls

1. **Start (`GET <RoutePrefix>/oauth/{provider}/start`):**
   - Validates `return_to` (or `returnTo`) as a strict relative path starting with a single `/` and containing no scheme, host, control bytes, backslashes `\`, `//`, `/\`, `/%2f`, or `%5c`. Unsafe inputs fall back to `/`, and a value over 3072 bytes keeps only its path, or falls back to `/` when the path alone is longer.
   - Sets `Cache-Control: no-store` and `Pragma: no-cache`.
   - Binds a fresh `HttpOnly`, `SameSite=Lax`, `Max-Age >= 600` cookie (`__pbauth_oauth_state`, `Path=/api/oauth2-redirect`, adding `Secure` on HTTPS) via SHA-256 hash to the one-time server transaction keyed by `pbauth_<random>` state.
   - Keeps a successful start out of PocketBase's activity log, because its URL can carry the `login_hint` email.
   - Generates a fresh PKCE `S256` verifier/challenge (`code_challenge_method=S256`).
   - Sends `response_mode=form_post` for Apple. Where supported, the provider gets `login_hint` from the remembered button or `prompt=select_account` from the provider grid. GitHub uses `login` for the remembered account.

2. **Callback (`GET|POST <PUBLIC_URL>/api/oauth2-redirect`):**
   - Intercepts only requests whose `state` starts with `pbauth_`. Other requests call `e.Next()` unchanged so PocketBase's native SSE popup flow keeps working.
   - Keeps a successful callback out of PocketBase's activity log, because its URL carries the provider's `code`.
   - Clears `__pbauth_oauth_state` (`Max-Age=-1`) and sets `Cache-Control: no-store` on every outcome (success, cancel, mismatch, expiry).
   - Answers a `pbauth_` POST (Apple `form_post`) with `303 See Other` to `GET /api/oauth2-redirect?state=...&code=...&error=...`, leaving the cookie untouched and keeping the posted first-login name on the pending transaction so it stays out of the URL and request logs. A cross-site POST omits the `SameSite=Lax` cookie, while the top-level GET that follows carries it, so a forged form POST with another browser's `state` and `code` cannot sign anyone in.
   - Verifies the cookie hash with `subtle.ConstantTimeCompare` on every callback, consumes the server transaction atomically, and only then stores Apple's first-login `name` under `@redirect_name_<code>`.
   - Recovers missing/expired state or `error=access_denied` via `303 See Other` back to `<returnTo>?auth_error=...&auth_provider=...` instead of exposing raw `401`/`400` JSON.
   - On success, issues a 60-second single-use handoff `ticket` and redirects `303 See Other` to `<returnTo>#pbauth_ticket=<ticket>&pbauth_mode=login|connect&pbauth_provider=<provider>` (fragment stays out of server access logs and HTTP `Referer` headers).

3. **Exchange (`POST <RoutePrefix>/oauth/exchange`, `Cache-Control: no-store`):**
   - Accepts `{ "ticket": "..." }`, consumes the ticket atomically, and dispatches internally to `/api/collections/<collection>/auth-with-oauth2` with the server-stored `codeVerifier` and `redirectURL`.
   - Strips any client-supplied proof headers when `mode == "login"` and injects `cfg.proofHeaders()[0]: "1"` only when `mode == "connect"` with the caller's `Authorization` header.

## Who finishes the redirect on the return page

- The first `client.completeRedirect()` on the return page consumes the ticket or `auth_error` and cleans the URL. Every later call returns `{ kind: "none" }`.
- `<AuthCard />` finishes `login` and `error` only while mounted on that page. `<LinkedAccounts />` finishes `connect` and `error`. A sign-in dialog that starts closed on page load finishes nothing, so the user lands signed out with no message.
- A lost server transaction (older than 10 minutes, or a reused callback link) redirects to `/?auth_error=expired` whatever `return_to` was.
- Pick the least change, both shown with code in `docs/ui.md` of the pbauth repo (section "Where the sign-in returns"):
  1. **Sign-in page:** the header **Sign in** links to `/signin?next=<path+query>`, which renders `<AuthCard />` (its default `returnTo` keeps `next`). `onAuthenticated` validates `next` as same-origin, then replace-navigates. `/` forwards `?auth_error=` to `/signin`.
  2. **App-level owner:** for a dialog or custom gated UI, hold the first `completeRedirect()` promise in the mounted owner across effect replays. Route on `login` (the session is already saved), and on `error` open the dialog with `result.message` in a `role="alert"`. Mount it on the possible login return routes including `/` for expiry. Keep `<LinkedAccounts />` on its own connect return route. Render `<AuthCard />` only while the dialog is open, because a hidden mounted card consumes the result first. A UI without the card uses `client.readRememberedLogin()` and `signInWithProvider(p, { emailHint })` for the saved account, and no hint for the chooser.
- Keep the public page usable signed out. Don't add a client API for this or gate the whole route.

Acceptance, against a local server with the real start and callback routes. Steps 1 to 4 need no provider account, only a configured provider (placeholder credentials are enough to render its tile and start the flow):

1. **Signed out, 1280 px and 390 px wide:** the public page shows its content and **Sign in** without horizontal scroll. Tab reaches **Sign in** and Enter opens the sign-in UI. A dialog moves focus inside itself, and on a sign-in page the first Tab stop inside the card is the remembered hero button, an editable **Email** input, or the first provider tile.
2. **Provider choices:** every enabled provider shows. Selecting a tile opens the chooser where the provider supports it. With a remembered Google account, **Last used** shows that email and Google receives `login_hint`. For a remembered GitHub account, check `login` on the provider redirect. With `rememberedStyle="collapsed"`, **Sign in with another account** reveals the tiles.
3. **Cancel:** click the Google tile, block the navigation at the provider host and read `state` from that URL, then open `/api/oauth2-redirect?state=<state>&error=access_denied` in the same tab. The sign-in UI shows "Google sign-in was cancelled. Nothing changed." with every option usable. Only `auth_error` and `auth_provider` leave the address bar, and `next` stays.
4. **Expired:** open `/api/oauth2-redirect?state=pbauth_gone`. The user sees "Provider sign-in took too long and expired. Try again." next to the options, not a silent `/`.
5. **Success (the one step that needs a real sign-in, by a person with their own test account):** the user lands signed in on the original `next` page, and no `pbauth_ticket` stays in the address bar. Reload makes no second `/oauth/exchange`. `next=//evil.example` or `next=https://evil.example` lands on `/`.

## Remembered 1-click last login

- Stored client-side in `localStorage` under `pbauth.lastLogin` (configurable via `rememberKey`) as non-secret `{ email, provider }`.
- Persists across sign-out so returning visitors see a solid `--pbauth-control` hero button (`[Logo] Continue as {email}`) with a corner **Last used** pill and centered **Use another account** link, or open directly on step 2 with an editable email input tagged with the corner **Last used** pill when password login was last used.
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

## Testing with mockidp in CI

The `mockidp` package starts an in-process `httptest.Server` simulating Google, Microsoft (personal MSA, Entra ID, and unverified spoof rejection), GitHub `/user/emails`, Apple (ES256 `id_token`, `/apple/keys`, Hide My Email, and `.p8` client secret verification), Hugging Face (`oidc`), and ChatGPT (`oidc2` with RS256 `id_token`, `/chatgpt/userinfo`, and `/chatgpt/keys`).

For multi-test suites, clone a pre-migrated `templateDir` via `newTestApp(t)` (defined in the next section) instead of passing `t.TempDir()` on every test:

```go
func TestAuth(t *testing.T) {
	idp := mockidp.New(t)
	idp.Register("alice-google", mockidp.User{
		Subject: "g-1",
		Email:   "alice@example.com",
		Name:    "Alice",
	})

	app := newTestApp(t)

	pbauth.Register(app, pbauth.Config{
		Providers:          idp.Providers(),
		ExposeMethodsRoute: true,
	})
}
```

## Fast Go tests with `tests.NewTestApp` template cloning

### Why `tests.NewTestApp(t.TempDir())` slows down Go CI

PocketBase's `tests.NewTestApp(optTestDataDir...)` calls `TempDirClone` on the directory you pass, bootstraps SQLite (`data.db` and `auxiliary.db`), and runs `RunAllMigrations()`. When a per-test helper passes an empty `t.TempDir()`, every test replays every PocketBase system migration and every application migration from scratch under pure-Go SQLite (`modernc.org/sqlite`), and every test that creates throwaway users or OTP records pays default bcrypt hashing cost repeatedly. With `go test -race`, those repeated migrations and hashes quickly dominate Go test runtime.

### Canonical `TestMain` + `sync.Once` template helper

Build ONE pre-migrated (and optionally pre-seeded) `templateDir` per test package, flush its SQLite WAL files, close its DB connections with `ClearBootstrap()`, and pass `templateDir` into `tests.NewTestApp(templateDir)` in each test. PocketBase copies the pre-migrated files via `TempDirClone` so each test still runs against a completely isolated SQLite database.

```go
package myapp_test

import (
	"fmt"
	"net/http"
	"os"
	"sync"
	"testing"

	"github.com/fcakyon/pbauth"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
	"golang.org/x/crypto/bcrypt"
)

var (
	templateOnce sync.Once
	templateDir  string
	templateErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if templateDir != "" {
		_ = os.RemoveAll(templateDir)
	}
	os.Exit(code)
}

func getTemplateDir(t *testing.T) string {
	t.Helper()
	templateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "pb_test_template_*")
		if err != nil {
			templateErr = err
			return
		}
		if err := buildTestTemplate(dir); err != nil {
			_ = os.RemoveAll(dir)
			templateErr = err
			return
		}
		templateDir = dir
	})
	if templateErr != nil {
		t.Fatalf("init test template dir: %v", templateErr)
	}
	return templateDir
}

func buildTestTemplate(dir string) error {
	// Match tests.NewTestApp's EncryptionEnv so encrypted settings/fields stay compatible.
	app := core.NewBaseApp(core.BaseAppConfig{
		DataDir:       dir,
		EncryptionEnv: "pb_test_env",
	})
	if err := app.Bootstrap(); err != nil {
		return fmt.Errorf("bootstrap template app: %w", err)
	}
	defer func() { _ = app.ClearBootstrap() }()

	// If your package also has explicit migration-from-scratch tests, apply schema helpers
	// directly here (e.g. pbauth.ApplyExternalAuthsSchema(app), oauth.EnsureCollections(app))
	// instead of mutating global core.AppMigrations inside template setup.
	if err := app.RunAllMigrations(); err != nil {
		return fmt.Errorf("run template migrations: %w", err)
	}
	if err := pbauth.ApplyExternalAuthsSchema(app); err != nil {
		return fmt.Errorf("apply pbauth schema: %w", err)
	}

	// Optional: pre-seed shared test fixtures or lower bcrypt cost on test templates only
	// (never in production) so throwaway test users/OTPs don't pay full hash cost per test.
	for _, colName := range []string{"users", core.CollectionNameOTPs} {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil {
			continue
		}
		if pw, ok := col.Fields.GetByName(core.FieldNamePassword).(*core.PasswordField); ok && pw != nil {
			pw.Cost = bcrypt.MinCost
			if err := app.SaveNoValidate(col); err != nil {
				return fmt.Errorf("set test bcrypt cost on %s: %w", colName, err)
			}
		}
	}

	// Flush SQLite WAL into the main DB files before cloning.
	if _, err := app.DB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint main DB WAL: %w", err)
	}
	if _, err := app.AuxDB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint aux DB WAL: %w", err)
	}

	if err := app.ClearBootstrap(); err != nil {
		return fmt.Errorf("clear template bootstrap: %w", err)
	}
	return nil
}

func newTestApp(t *testing.T) *tests.TestApp {
	t.Helper()
	app, err := tests.NewTestApp(getTemplateDir(t))
	if err != nil {
		t.Fatalf("new cloned test app: %v", err)
	}
	t.Cleanup(app.Cleanup)
	return app
}

func setupTestServer(t *testing.T, cfg pbauth.Config) (*tests.TestApp, http.Handler) {
	t.Helper()
	app := newTestApp(t)

	// Always re-bind Go runtime hooks and per-test settings/env overrides on every cloned app.
	pbauth.Register(app, cfg)
	if err := pbauth.ApplySettings(app, cfg); err != nil {
		t.Fatalf("apply settings: %v", err)
	}
	app.Settings().RateLimits.Enabled = false

	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("new router: %v", err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: router}); err != nil {
		t.Fatalf("trigger OnServe: %v", err)
	}
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatalf("build mux: %v", err)
	}
	return app, mux
}
```

### 5 critical pitfalls to avoid

1. **Always checkpoint WAL on both `DB()` and `AuxDB()` and call `ClearBootstrap()` before cloning.** SQLite writes in WAL mode live in `-wal` until checkpointed or cleanly closed. Run `PRAGMA wal_checkpoint(TRUNCATE)` on both `app.DB()` and `app.AuxDB()`, then call `app.ClearBootstrap()`, otherwise uncheckpointed writes vanish when `TempDirClone` copies the template directory.
2. **Clean up `templateDir` in `TestMain` after `m.Run()` and before `os.Exit(code)`.** `os.Exit` exits immediately without running deferred functions, so remove `templateDir` explicitly right after `m.Run()` returns.
3. **Keep migration-from-scratch and schema-upgrade tests on empty `tests.NewTestApp(t.TempDir())`.** Pre-migrated templates already contain migrated tables and `_migrations` rows. Any test verifying `RegisterMigrations()`, `Up`/`Down`, or first-run schema backfills must start from an empty `t.TempDir()`.
4. **Re-bind Go runtime hooks and per-test env/settings overrides on every cloned app.** `pbauth.Register`, `oauth.Register`, `OnServe`, `OnRecordAuthWithOAuth2Request`, and `t.Setenv(...)`-driven settings only live in Go memory on each `core.App` instance. Calling `Register` on the template builder does not register hooks on cloned `*tests.TestApp` instances.
5. **Never share one live `*tests.TestApp` across mutating tests.** Always clone `templateDir` into a fresh per-test app with `tests.NewTestApp(getTemplateDir(t))` + `t.Cleanup(app.Cleanup)` so parallel or sequential mutating tests stay 100% isolated.
