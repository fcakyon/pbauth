# React components

Drop-in sign-in, One-Time Password (OTP), account linking, and localization components for React apps powered by pbauth. Every card supports light and dark themes and scales down to `320 px`.

| Component                              | Purpose                                                                                            | Docs                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `<AuthCard />`                         | Social buttons, identifier-first email login, 6-digit OTP verify/reset, and passwordless sign-in   | [AuthCard](#authcard)                                     |
| `<AuthPage />`, `<AuthFeaturePanel />` | Optional split-screen page wrapper with page-level legal copy and a responsive feature panel       | [AuthPage](#authpage-and-authfeaturepanel)                |
| `<LinkedAccounts />`                   | Connected identities, multi-account linking, and safe unlinking                                    | [LinkedAccounts](#linkedaccounts)                         |
| `<SocialSignIn />`                     | Standalone provider grid inside custom forms                                                       | [Set up sign-in providers](providers.md#social-providers) |
| `<ProviderLogo />`                     | Official light and dark provider SVG icons                                                         | [Theming](#theme-the-components)                          |
| `pocketbase-auth/oauth`                | Consent (`OAuthConsentCard`), active grants (`ConnectedApps`), and MCP onboarding (`MCPSetupCard`) | [OAuth 2.1 and MCP UI](oauth.md#react-components)         |

[![AuthCard in light and dark themes beside LinkedAccounts](assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

Explore live states in the [interactive playground](https://pbauth.akyonlabs.com/demo/).

## Set up the client

Install `pocketbase-auth` alongside the PocketBase SDK, import `pbauth.css` once, and share one client instance across your app.

```bash
npm install pocketbase-auth pocketbase
```

Create your client with `createPBAuthClient`:

```ts
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { createPBAuthClient } from "pocketbase-auth";

const pb = new PocketBase(window.location.origin);
export const client = createPBAuthClient(pb);
```

All client options default to match the [Go plugin configuration](providers.md#configure-the-go-plugin):

| Option           | Default                    | When to override                                                 |
| ---------------- | -------------------------- | ---------------------------------------------------------------- |
| `collection`     | `"users"`                  | Your PocketBase auth collection uses another name                |
| `routePrefix`    | `"/api/auth"`              | You set a custom `Config.RoutePrefix`                            |
| `proofHeader`    | `"X-PBAuth-Account-Proof"` | You customized `Config.ProofHeaders`                             |
| `flow`           | `"redirect"`               | You require PocketBase’s `"popup"` window flow                   |
| `storage`        | `localStorage`             | You use another store or pass `null` to disable remembered login |
| `rememberKey`    | `"pbauth.lastLogin"`       | Multiple apps share one browser origin                           |
| `providerScopes` | `PROVIDER_META` defaults   | You pass custom OAuth scopes per provider in popup mode          |

The client fetches enabled methods from `GET /api/auth/methods` and falls back to PocketBase’s native `auth-methods` when disabled.

## AuthCard

Render `<AuthCard />` on your sign-in page so returning visitors see enabled social tiles, email forms, and same-tab redirect handling in one component.

```tsx
<AuthCard client={client} onAuthenticated={() => location.assign("/")} />
```

Every screen below renders from the built component library using real provider logos and responsive inputs:

| Sign in                                                                                                                                | Sign up                                                                                                                           | Reset password                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| ![Sign in card with Continue as ada.lovelace@gmail.com, provider tiles, and Email Continue form](assets/screenshots/card-sign-in.webp) | ![Sign up card with six provider tiles, Email, optional Name, Password, and Create account](assets/screenshots/card-sign-up.webp) | ![Reset password card requesting an email to send a reset code](assets/screenshots/card-forgot.webp) |

If your page supplies the sign-in heading and surface, render the controls directly on the page:

```tsx
<AuthCard client={client} appearance="embedded" title={false} onAuthenticated={onSignedIn} />
```

Every prop aside from `client` and `onAuthenticated` is optional:

| Prop                                     | Default                | Effect                                                                |
| ---------------------------------------- | ---------------------- | --------------------------------------------------------------------- |
| `theme`                                  | `"auto"`               | Picks `"light"`, `"dark"`, or ancestor/OS theme                       |
| `appearance`                             | `"card"`               | Use `"embedded"` to let the host set the width, padding, and background |
| `layout`                                 | `"icons"`              | Renders logo tiles or full-width `"labels"` buttons                   |
| `rememberedStyle`                        | `"inline"`             | Places the saved account `"inline"`, `"collapsed"`, or `"off"`        |
| `returnTo`                               | current path and query | Same-site destination after provider redirect                         |
| `initialPhase`                           | `"sign-in"`            | Opens `"sign-in"`, `"sign-up"`, `"forgot"`, or `"otp-request"`        |
| `initialEmail`                           | none                   | Prefills the email field before user input                            |
| `emailFlow`                              | `"split"`              | Uses identifier-first `"split"` email sign-in or shows email and password together with `"combined"` |
| `nameField`                              | `true`                 | Includes the optional name field in `"sign-up"`. Pass `false` to omit it |
| `signupTerms`                            | none                   | Required checkbox node shown above the submit button in `"sign-up"`   |
| `verifyToken`, `resetToken`              | none                   | Confirms a verification link or opens new-password entry              |
| `minPasswordLength`                      | from `/methods` or `8` | Minimum accepted password length                                      |
| `methods`                                | fetched automatically  | Preloaded `PublicMethods` object to skip initial fetch                |
| `locale`, `dir`, `messages`              | `"en"`, `"ltr"`        | Locale code or pack, Right-to-Left (RTL) override, and copy overrides |
| `brand`, `title`, `description`, `legal` | no brand, `"Sign in"`  | Optional header mark, copy, and footer legal node. Pass `title={false}` to visually hide only the sign-in title.                     |

### Verify and reset with email OTP

When `verification_mode` and `password_reset_mode` are `"otp"` (the server default configured in [Email and OTP](providers.md#email-and-otp)), `AuthCard` completes signup confirmation and password recovery inline with 6-digit codes instead of leaving the page:

| Verify email OTP                                                                                                           | Reset password OTP                                                                                                   | Passwordless OTP sign-in                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| ![6-digit email verification screen with numeric code slots and 30s resend timer](assets/screenshots/card-verify-otp.webp) | ![Password reset screen combining 6-digit code slots and New password input](assets/screenshots/card-reset-otp.webp) | ![Passwordless OTP sign-in screen requesting an email to receive a one-time login code](assets/screenshots/card-otp-sign-in.webp) |

Key behavior built into the OTP screens:

- **Autofill and paste cleanup**: Uses `inputMode="numeric"` and `autoComplete="one-time-code"`, stripping spaces or dashes on paste
- **30s resend cooldown**: Disables duplicate requests for 30s while letting visitors return via **Back to sign in**
- **Passwordless opt-in**: Shows **Sign in with a one-time code** when `methods.otp_login` is `true`
- **Link fallback**: Preserves `"link"` mode emails and `?verify=` / `?reset=` token links automatically

### Last-used account

After sign-in, the client saves the email and provider (never tokens) under `rememberKey` and preserves them after sign-out so returning visitors see a solid **Continue as {email}** button (`38 px` on desktop pointers and `44 px` on touch screens) with a corner **Last used** pill and a centered **Use another account** link below it. When email was last used, sign-in opens with the editable email field tagged with the corner **Last used** pill and the password field visible. For new visits or social-only history, email sign-in starts with **Email** + **Continue** and expands the password field in place. Setting `rememberedStyle="collapsed"` hides other options behind **Sign in with another account**:

![Collapsed Sign in card showing Continue as ada.lovelace@gmail.com marked Last used and Sign in with another account](assets/screenshots/card-collapsed.webp)

### Provider layouts

Container queries keep 1 to 6 provider tiles on a single compact row on desktop without orphan singletons on mobile:

| Providers | Grid rule                                                              | Mobile (`360 px`)                                                                    |
| --------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1         | Full-width **Continue with Google** button                             | ![Full-width Continue with Google button](assets/screenshots/social-1.webp)          |
| 2         | Single 2-column row with short brand labels                            | ![Google and Microsoft labeled buttons in one row](assets/screenshots/social-2.webp) |
| 3         | Single 3-column row with short labels (icons only at `329 px` or less) | ![Three icon-only provider tiles in one row](assets/screenshots/social-3.webp)       |
| 4         | Single 4-icon row, snapping to `2 × 2` at `280 px` or less             | ![Four provider icon tiles in a 2 by 2 grid](assets/screenshots/social-4.webp)       |
| 5         | Single 5-icon row, snapping to `3 + 2` at `300 px` or less             | ![Five provider icon tiles in a 3 plus 2 grid](assets/screenshots/social-5.webp)     |
| 6         | Single 6-icon row on desktop, wrapping to `3 × 2` at `339 px` or less  | ![Six provider icon tiles in a 3 by 2 grid](assets/screenshots/social-6.webp)        |

## AuthPage and AuthFeaturePanel

Wrap `<AuthCard />` in `<AuthPage />` when rendering a dedicated sign-in route with legal copy below the card and an optional `<AuthFeaturePanel />` on the trailing side (flips automatically in RTL and hides below `900 px`):

![Split sign-in page with AuthCard on the left and AuthFeaturePanel on the right](assets/screenshots/page-split.webp)

```tsx
import { AuthCard, AuthFeaturePanel, AuthPage } from "pocketbase-auth";

export function SignInPage() {
    return (
        <AuthPage
            legal={
                <>
                    By continuing you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.
                </>
            }
            aside={
                <AuthFeaturePanel
                    title="Every note,"
                    accentTitle="always in sync."
                    badge="Free for personal use"
                    features={[
                        { text: "Sync across phone, laptop and web" },
                        { text: "Export to Markdown at any time" },
                    ]}
                    trust="Encrypted in transit and at rest."
                />
            }
        >
            <AuthCard client={client} onAuthenticated={() => location.assign("/")} />
        </AuthPage>
    );
}
```

`<AuthPage />` accepts optional `aside`, `legal`, `theme` (inherited by nested `<AuthCard />` when its own `theme` prop is omitted), `locale`, `dir`, and `className`, plus `--pbauth-page-min-height` (`100dvh` default) for embedded frames. `<AuthFeaturePanel />` accepts custom React nodes for `title`, `accentTitle`, `badge`, `badgeIcon` (`false` hides the icon), `features` (`{ icon?, text }[]`), `trust`, `trustIcon`, and `children`.

## Where the sign-in returns

OAuth returns to `returnTo` carrying `#pbauth_ticket` or `?auth_error=`, and the first `client.completeRedirect()` call consumes and clears those keys from the address bar. Subsequent calls return `{ kind: "none" }`.

> [!IMPORTANT]
> Mount a component that calls `completeRedirect()` on every return URL so returning visitors do not stay signed out without an error message. `<AuthCard />` consumes `login` and `error` outcomes while `<LinkedAccounts />` consumes `connect` and `error`, so render them on separate routes.

Expired callbacks (older than 600s or replayed links) lose their return path and land on `/?auth_error=expired`. Choose the navigation pattern matching your app:

### Dedicated sign-in route

Linking your header button to `/signin?next=next_path` lets `<AuthCard />` handle every redirect on `/signin`:

```tsx
const safeNext = (raw: string | null) => {
    if (!raw?.startsWith("/") || raw.startsWith("//")) return "/";
    const u = new URL(raw, window.location.origin);
    return u.origin === window.location.origin ? u.href : "/";
};

export function SignInPage() {
    const qs = new URLSearchParams(window.location.search);
    const next = safeNext(qs.get("next"));
    const goNext = () => window.location.replace(next);
    return <AuthCard client={client} onAuthenticated={goNext} />;
}
```

Use your router’s replace navigation instead of full page reloads, and forward `/?auth_error=` on `/` to `/signin?auth_error=` so expired redirects surface their message.

### Modal sign-in dialog

When opening `<AuthCard />` inside a modal dialog, store the first `completeRedirect()` promise in a React ref so React StrictMode replays still resolve:

```tsx
type OnLogin = (record: RecordModel) => void;

export function useSignInReturn(client: PBAuthClient, onLogin: OnLogin) {
    const pending = useRef<Promise<RedirectResult> | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        pending.current ??= client.completeRedirect();
        let active = true;
        void pending.current.then((res) => {
            if (!active) return;
            if (res.kind === "login") onLogin(res.auth.record);
            else if (res.kind === "error") setError(res.message);
        });
        return () => {
            active = false;
        };
    }, []);
    return { error, clearError: () => setError("") };
}
```

Render `<AuthCard />` only while the dialog is open, move focus into the dialog on error (`role="alert"`), and restore focus to the trigger when closing. For headless custom forms, read `client.readRememberedLogin()` and pass `{ emailHint }` to `signInWithProvider()`.

## LinkedAccounts

Place `<LinkedAccounts />` in account settings so signed-in people can view connected providers, add secondary identities, resolve account conflicts, and safely unlink logins.

```tsx
<LinkedAccounts client={client} />
```

![LinkedAccounts card listing connected Google and GitHub accounts above Add a sign-in options](assets/screenshots/linked.webp)

The final remaining sign-in locks to a neutral **Connected** badge until another login is added or password unlinking is enabled. Read [link several sign-ins to one account](linking.md) for server proof verification, `OnAccountConnect`, and `OnMerge`.

Every prop aside from `client` is optional:

| Prop                          | Default               | Effect                                                                                                      |
| ----------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `theme`                       | `"auto"`              | Picks `"light"`, `"dark"`, or ancestor/OS theme                                                             |
| `appearance`                  | `"card"`              | Use `"embedded"` to let the host set the width, padding, and background                                     |
| `allowMultiple`               | `true`                | Allows linking more than one account per provider up to the server limit                                    |
| `allowMerge`                  | `false`               | Renders an inline merge confirmation box inside the component when `onMergeConflict` is omitted             |
| `title`                       | `"Sign-in accounts"`  | Custom heading, or `false` to keep it for screen readers only and omit the default description              |
| `description`                 | built-in copy         | Custom subtitle, or `false` to omit it                                                                      |
| `onChange`, `onMergeConflict` | none                  | Callbacks for account list changes and custom merge-conflict dialogs                                        |
| `locale`, `dir`, `messages`   | `"en"`, `"ltr"`       | Locale code or pack, Right-to-Left (RTL) override, and copy overrides                                       |

## Localize and mirror for RTL

Only English (`en`) ships in the main `pocketbase-auth` entry point. Import additional built-in languages from `pocketbase-auth/locales/*` so unused packs stay tree-shaken, or pass partial message overrides with English fallback:

| Arabic (`ar`, `dir="rtl"`)                                                                                                                       | Turkish (`tr`, `dir="ltr"`)                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Arabic sign-in card mirrored right to left with localized hero button, provider tiles, and email form](assets/screenshots/card-locale-ar.webp) | ![Turkish sign-in card with localized hero button, Son kullanılan pill, provider tiles, and email form](assets/screenshots/card-locale-tr.webp) |

Built-in locale entry points and text directions:

| Code | Import path                                                 | Direction |
| ---- | ----------------------------------------------------------- | --------- |
| `en` | `pocketbase-auth` (default) or `pocketbase-auth/locales/en` | `ltr`     |
| `tr` | `pocketbase-auth/locales/tr`                                | `ltr`     |
| `ar` | `pocketbase-auth/locales/ar`                                | `rtl`     |
| `es` | `pocketbase-auth/locales/es`                                | `ltr`     |
| `fr` | `pocketbase-auth/locales/fr`                                | `ltr`     |
| `de` | `pocketbase-auth/locales/de`                                | `ltr`     |

Wrap any subtree in `<PBAuthProvider />` or pass `locale`, `dir`, and `messages` directly on a card:

```tsx
import { AuthCard, LinkedAccounts, PBAuthProvider } from "pocketbase-auth";
import ar from "pocketbase-auth/locales/ar";

export function LocalizedAuth() {
    return (
        <PBAuthProvider locale={ar} messages={{ signInTitle: "تسجيل الدخول" }}>
            <AuthCard client={client} onAuthenticated={() => {}} />
            <LinkedAccounts client={client} />
        </PBAuthProvider>
    );
}
```

Use `registerLocale({ code: "pt-BR", messages: { signInTitle: "Entrar" } })` to register custom languages dynamically. All components also map PocketBase API validation errors (`validation_not_unique`, `validation_min_text_constraint`, `429`) into the active dictionary.

## Theme the components

Set `theme="auto"` (default) to follow `[data-theme="dark"]` or `.dark` ancestors first and the OS color scheme second. Pin `"light"` or `"dark"`, and override colors, borders, or radii with `--pbauth-*` CSS custom properties:

![Dark mode AuthCard with white inverted hero button and dark-theme icons for GitHub, Apple, and ChatGPT beside colored icons](assets/screenshots/card-sign-in-dark.webp)

Google, Microsoft, and Hugging Face keep their brand colors in both themes, while GitHub (`#181717`), Apple (`#000000`), and ChatGPT (`#0D0D0D`) swap to `#ffffff` ink automatically in dark mode.

## Run the playground locally

Start the Vite dev server inside `web/` to test all 6 locales, dark mode, OTP states, and OAuth consent screens interactively:

```bash
cd web
npm install
npm run dev
```
