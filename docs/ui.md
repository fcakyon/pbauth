# React components

Drop-in sign-in and account screens for React apps that run the pbauth Go plugin. They work in light and dark mode and fit any width down to 320 px.

| Component            | Use it for                                                                             |
| -------------------- | -------------------------------------------------------------------------------------- |
| `<AuthCard />`       | The sign-in page: social buttons, email login, signup, verification and password reset |
| `<LinkedAccounts />` | Account settings: list, connect and remove linked sign-ins                             |
| `<SocialSignIn />`   | Only the provider buttons, inside your own form                                        |
| `<ProviderLogo />`   | An official provider logo                                                              |

[![AuthCard in light and dark themes, beside LinkedAccounts](assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

[Try them in the playground](https://pbauth.akyonlabs.com/demo/).

## Client setup

Install the package next to the PocketBase SDK, import the stylesheet once and create one client for the whole app:

```bash
npm install pocketbase-auth pocketbase
```

```ts
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { createPBAuthClient } from "pocketbase-auth";

const pb = new PocketBase(window.location.origin);
export const client = createPBAuthClient(pb);
```

The defaults match the Go plugin's defaults. Change an option only if you changed it on the server too:

| Option           | Default                    | Change it when                                             |
| ---------------- | -------------------------- | ---------------------------------------------------------- |
| `collection`     | `"users"`                  | Your auth collection has another name                      |
| `routePrefix`    | `"/api/auth"`              | You set `Config.RoutePrefix`                               |
| `proofHeader`    | `"X-PBAuth-Account-Proof"` | You set `Config.ProofHeaders`                              |
| `flow`           | `"redirect"`               | You need PocketBase's popup flow (`"popup"`)               |
| `storage`        | `localStorage`             | You want another store, or `null` to forget the last login |
| `rememberKey`    | `"pbauth.lastLogin"`       | Several apps share one origin                              |
| `providerScopes` | `PROVIDER_META` defaults   | You want custom OAuth scopes per provider in popup mode    |

The client reads enabled providers from `GET /api/auth/methods`. If the server doesn't expose that route, it falls back to PocketBase's `auth-methods`.

## AuthCard

```tsx
<AuthCard client={client} onAuthenticated={() => location.assign("/")} />
```

The card shows every enabled provider and the email form, and it finishes a social sign-in when it mounts on the page the provider returns to.

| Sign in                                                                                                                          | Sign up                                                                                                        | Forgot password                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| ![Sign in screen with the last-used Google account, six provider tiles and the email form](assets/screenshots/card-sign-in.webp) | ![Sign up screen with provider tiles, email, optional name and password](assets/screenshots/card-sign-up.webp) | ![Forgot password screen asking for the email to send a reset link to](assets/screenshots/card-forgot.webp) |

Every prop except `client` and `onAuthenticated` is optional:

| Prop                                     | Default                | What it does                                                              |
| ---------------------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `theme`                                  | `"auto"`               | `"light"`, `"dark"`, or follow the page                                   |
| `layout`                                 | `"icons"`              | Logo tiles, or `"labels"` for full-width labeled buttons                  |
| `rememberedStyle`                        | `"inline"`             | Where the last-used account appears: `"inline"`, `"collapsed"` or `"off"` |
| `returnTo`                               | current path and query | Page the provider sends the user back to                                  |
| `initialPhase`                           | `"sign-in"`            | First screen: `"sign-in"`, `"sign-up"`, `"forgot"` or `"otp-request"`     |
| `verifyToken`                            | none                   | Confirms an email verification link right away                            |
| `resetToken`                             | none                   | Opens the new password form                                               |
| `minPasswordLength`                      | from `/methods` or `8` | Shortest password the form accepts                                        |
| `methods`                                | fetched                | Preloaded providers, to skip the request                                  |
| `locale`, `dir`, `messages`              | `"en"`, `"ltr"`        | Localization pack/code, text direction (`"ltr"`/`"rtl"`), partial copy    |
| `brand`, `title`, `description`, `legal` | no brand, `"Sign in"`  | Header and footer content                                                 |

### Email OTP verification, reset, and passwordless sign-in

When `methods.verification_mode` and `methods.password_reset_mode` are `"otp"` (the default), `AuthCard` confirms new signups and resets passwords in place using a 6-digit email code (numeric input, `one-time-code` autofill, paste cleanup, and a 30-second resend cooldown). Set `methods.otp_login: true` to also offer passwordless email code sign-in. Setting either mode to `"link"` or passing `verifyToken` / `resetToken` keeps link-based flows active.

### Last-used account

After any successful sign-in, the client saves the email and provider (no tokens) under `rememberKey`, and keeps them after sign-out. Next time the card offers a 44 px button with the provider logo, `ada@gmail.com` and a **Last used** badge, which takes the user straight to that account. The plain provider buttons open the provider's account chooser instead. With `rememberedStyle="collapsed"` the card shows only that button and a link to the other options:

![Sign in card showing only the last-used Google account and a Sign in with another account link](assets/screenshots/card-collapsed.webp)

### Provider layouts

The provider grid adapts to the provider count and the card width, and never leaves a single button alone on a row:

| Providers | Layout                                       | At phone width                                                  |
| --------- | -------------------------------------------- | --------------------------------------------------------------- |
| 1         | One full-width "Continue with Google" button | ![1 provider at phone width](assets/screenshots/social-1.webp)  |
| 2         | One row                                      | ![2 providers at phone width](assets/screenshots/social-2.webp) |
| 3         | One row                                      | ![3 providers at phone width](assets/screenshots/social-3.webp) |
| 4         | One row, 2 × 2 below 280 px                  | ![4 providers at phone width](assets/screenshots/social-4.webp) |
| 5         | One row, 3 + 2 below 300 px                  | ![5 providers at phone width](assets/screenshots/social-5.webp) |
| 6         | 3 × 2 grid                                   | ![6 providers at phone width](assets/screenshots/social-6.webp) |

## Where the sign-in returns

A social sign-in leaves your page and comes back to `returnTo` with a one-time `#pbauth_ticket` or an `?auth_error=`. The first `client.completeRedirect()` call on that page uses the result and removes it from the address bar. Later calls get `{ kind: "none" }`.

> [!IMPORTANT]
> Something must call `completeRedirect()` on the return page, or the user comes back signed out with no message. `<AuthCard />` handles `login` and `error` results, and `<LinkedAccounts />` handles `connect` and `error`. Don't mount both on the same return page.

An expired sign-in (older than 10 minutes, or a reused link) has lost its return path and lands on `/?auth_error=expired`. Pick the pattern that fits your UI.

### Header link to a sign-in page

The simplest setup: the header links to `/signin?next=<current page>`, and `<AuthCard />` on `/signin` owns every return because that page is its own `returnTo`.

```tsx
// The server checks return_to, not your `next`, so check it here.
const safeNext = (value: string | null) => {
    if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
    const url = new URL(value, window.location.origin);
    return url.origin === window.location.origin ? url.href : "/";
};

export function SignInLink() {
    const here = `${window.location.pathname}${window.location.search}`;
    return <a href={`/signin?next=${encodeURIComponent(here)}`}>Sign in</a>;
}

export function SignInPage() {
    const next = safeNext(new URLSearchParams(window.location.search).get("next"));
    return <AuthCard client={client} onAuthenticated={() => window.location.replace(next)} />;
}
```

Use your router's replace navigation instead of `location.replace`. A cancelled sign-in returns to `/signin?next=...&auth_error=...`, where the card shows the reason above the same options. If `/` doesn't render the card, redirect `/?auth_error=...` to `/signin?auth_error=...` so expired sign-ins show their message too.

### Sign-in dialog

When sign-in lives in a dialog, the page owns the return. Keep the first `completeRedirect()` promise in a ref, because React StrictMode runs the effect twice and the second run sees a cleaned URL:

```tsx
export function useSignInReturn(client: PBAuthClient, onLogin: (record: RecordModel) => void) {
    const pending = useRef<Promise<RedirectResult> | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        pending.current ??= client.completeRedirect();
        let live = true;
        void pending.current.then((result) => {
            if (!live) return;
            if (result.kind === "login") onLogin(result.auth.record);
            else if (result.kind === "error") setError(result.message);
        });
        return () => {
            live = false;
        };
    }, []);
    return { error, clearError: () => setError("") };
}
```

- **On `login`**: the session and the last-used account are already saved, so `onLogin` only updates the UI.
- **On `error`**: open the dialog and show `result.message` in a `role="alert"` above `<AuthCard />`.
- **Render the card only while the dialog is open.** A hidden card would use the result first and show the error where nobody sees it.
- **Mount the hook on every page a sign-in can return to**, including `/` for expired sign-ins. Keep `<LinkedAccounts />` on its own return page.
- **Manage focus**: move it into the dialog on open, close on Escape and return it to the **Sign in** button.

For a fully custom UI, `client.readRememberedLogin()` returns the saved account, `signInWithProvider(provider, { emailHint })` continues with it, and calling it without a hint opens the provider's account chooser.

## LinkedAccounts

```tsx
<LinkedAccounts client={client} />
```

![LinkedAccounts listing two connected sign-ins with Unlink buttons, and Connect buttons for the other providers](assets/screenshots/linked.webp)

The list shows every linked sign-in with its email, connects more (several per provider unless `MaxPerProvider` limits it) and removes them. It shows **Connected** instead of **Unlink** on the last one, and finishes connect redirects when it mounts. See [Link several sign-ins to one account](linking.md) for what happens on the server.

## Localization and RTL

`pocketbase-auth` bundles only English (`en`) in the main entry. Built-in packs for Turkish (`tr`), Arabic (`ar`, `dir="rtl"`), Spanish (`es`), French (`fr`), and German (`de`) are exported under `pocketbase-auth/locales/*` (or all together from `pocketbase-auth/locales`) so unused languages are tree-shaken away.

```tsx
import { AuthCard, LinkedAccounts, PBAuthProvider, registerLocale } from "pocketbase-auth";
import ar from "pocketbase-auth/locales/ar";

// Register a custom or partial locale (missing keys fall back to English):
registerLocale({ code: "pt-BR", messages: { signInTitle: "Entrar" } });

export function Settings() {
    return (
        <PBAuthProvider locale={ar}>
            <AuthCard client={client} onAuthenticated={() => {}} />
            <LinkedAccounts client={client} />
        </PBAuthProvider>
    );
}
```

Every component (`AuthCard`, `SocialSignIn`, `LinkedAccounts`, `OAuthConsentCard`, `ConnectedApps`, `MCPSetupCard`) also accepts `locale`, `dir`, and `messages` props directly, and maps PocketBase validation codes (`validation_not_unique`, `validation_min_text_constraint`, `429`, etc.) through the active dictionary.

## Theming

`theme="auto"` follows a `data-theme="light"` or `"dark"` attribute or a `.light` or `.dark` class on any ancestor, then the system setting. Override colors and radii with the `--pbauth-*` CSS variables. Google, Microsoft and Hugging Face logos keep their colors, and the GitHub, Apple and ChatGPT logos switch between black and white with the theme.

## Run the playground locally

```bash
cd web
npm install
npm run dev
```
