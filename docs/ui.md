# React UI components

The `web/` workspace provides React components (`<AuthCard />`, `<LinkedAccounts />`, `<SocialSignIn />`, `<ProviderLogo />`) and a PocketBase client adapter (`createPBAuthClient`).

## Client setup

`createPBAuthClient(pb, options)` connects the React components to your PocketBase instance and `pbauth` routes. Same-tab redirect (`flow: "redirect"`) and remembered 1-click last login (`rememberKey: "pbauth.lastLogin"`) are enabled by default:

```ts
import PocketBase from "pocketbase"
import { createPBAuthClient } from "pbauth"

const pb = new PocketBase(window.location.origin)
const client = createPBAuthClient(pb, {
  collection: "users",
  routePrefix: "/api/auth",
  proofHeader: "X-PBAuth-Account-Proof",
  flow: "redirect",
})
```

If a backend does not mount `GET <routePrefix>/methods`, `createPBAuthClient` falls back to PocketBase's native `/api/collections/{collection}/auth-methods`. Pass `flow: "popup"` only when you specifically need a popup flow.

## Remembered 1-click last login and brandless card header

- After any verified social or email login, `pbauth` saves non-secret `{ email, provider }` in `localStorage` under `rememberKey` and preserves it across sign-out.
- When the saved provider is still enabled, `<AuthCard />` shows a 44px 1-click button (`[Logo] email [Last used]`) that forwards `login_hint` in the same tab.
- Generic provider buttons omit `login_hint` and pass `prompt=select_account` so users can choose or add another account easily.
- `<AuthCard />` keeps `brand` optional and omits it by default so the header stays compact without an extra product badge above the heading.

## AuthCard

`<AuthCard />` handles remembered sign-in, social sign-in, email/password login, signup, email verification (`verifyToken`), password reset (`resetToken`), and same-tab callback completion (`client.completeRedirect()`) when it mounts on the page the provider returns to. See [Where the sign-in returns](#where-the-sign-in-returns).

| Prop                                     | Type                                 | Default                           | Notes                                                                      |
| ---------------------------------------- | ------------------------------------ | --------------------------------- | -------------------------------------------------------------------------- |
| `client`                                 | `PBAuthClient`                       | required                          | Client from `createPBAuthClient` or custom implementation                  |
| `onAuthenticated`                        | `(record: RecordModel) => void`      | required                          | Called after social login, redirect completion, or password login          |
| `methods`                                | `PublicMethods`                      | fetched via `client.getMethods()` | Optional preloaded methods                                                 |
| `theme`                                  | `"light" \| "dark" \| "auto"`        | `"auto"`                          | Theme mode                                                                 |
| `layout`                                 | `"icons" \| "labels"`                | `"icons"` for 2+ providers        | Count-aware responsive tiles or full labeled buttons                       |
| `rememberedStyle`                        | `"inline" \| "collapsed" \| "off"`   | `"inline"`                        | Show 1-click last login inline above providers, collapsed alone, or hidden |
| `returnTo`                               | `string`                             | current path and query            | Relative return destination for same-tab OAuth redirects                   |
| `initialPhase`                           | `"sign-in" \| "sign-up" \| "forgot"` | `"sign-in"`                       | Starting screen when no URL token is given                                 |
| `verifyToken`                            | `string`                             | `undefined`                       | Confirms verification token immediately when present                       |
| `resetToken`                             | `string`                             | `undefined`                       | Opens new-password form when present                                       |
| `minPasswordLength`                      | `number`                             | `8`                               | Minimum password length validation hint                                    |
| `brand`, `title`, `description`, `legal` | `ReactNode` / `string`               | `"Sign in"`                       | Optional header and footer slots (`brand` omitted by default)              |

## Where the sign-in returns

A same-tab sign-in leaves the page and comes back to `returnTo` (the current path and query by default) with a one-time `#pbauth_ticket` or `?auth_error`. Whatever calls `client.completeRedirect()` first on that page consumes the result and strips it from the address bar, and later calls that read the cleaned address get `{ kind: "none" }`.

- **One owner per return path.** If nothing on the return page calls it, the user comes back signed out with no message. A sign-in dialog that starts closed on page load can't finish its own redirect.
- `<AuthCard />` handles `login` and `error` results and ignores `connect`. `<LinkedAccounts />` handles `connect` and `error` and ignores `login`. Don't mount both on one return path.
- A callback whose server transaction is gone (older than 10 minutes, or a reused callback link) can't know its return path and lands on `/?auth_error=expired`.

Pick the pattern that fits the UI you already have.

### Header link to a sign-in page

Recommended when the sign-in UI can be a page. The public page stays a plain page with a link, and `<AuthCard />` owns every return because `/signin?next=...` is its own `returnTo`:

```tsx
// The server checks return_to but not your `next`, so check it before navigating.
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

Use your router's replace navigation in place of `location.replace`. A cancelled or failed sign-in comes back to `/signin?next=...&auth_error=...`, where the card shows the reason above the same options and the `next` query survives. If `/` doesn't render the card, forward the expired case there: `/?auth_error=...` replaces itself with `/signin?auth_error=...`.

### App-level owner for a dialog or custom gated UI

When sign-in must stay in a dialog on the page, the page itself owns the return. Keep the first promise in a ref. StrictMode replays the effect after the URL has been cleaned.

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

- On `login` the client has already saved the session and the remembered login, so `onLogin` only updates the UI or navigates.
- On `error`, open the dialog with `result.message` in a `role="alert"` above `<AuthCard />`. The card mounted afterwards gets `none`, so it can't show the message itself.
- Render `<AuthCard />` only while the dialog is open. A card kept mounted inside a hidden dialog runs its effect first, consumes the result and shows the error where nobody sees it.
- A custom UI without `<AuthCard />` keeps the same choices: `client.readRememberedLogin()` gives the saved account, `signInWithProvider(provider, { emailHint })` continues as it, and no hint opens the provider's account chooser.
- Mount the owner while each login return route is showing, including `/` for expired requests. Keep it mounted until login settles and let `<LinkedAccounts />` own its separate connect return route.
- The dialog owns focus: move it into the dialog when it opens, close on Escape, and return focus to the **Sign in** button.

## Responsive 1 to 6 provider templates

`SocialSignIn` uses CSS container queries and `data-count="1..6"` so cards never wrap into an awkward single-button orphan row on narrow phones (320-390px):

- `1` provider: single full-width `"Continue with <Provider>"` button
- `2` providers: 2-column row
- `3` providers: 3-column row
- `4` providers: 4-column row (`2x2` below 280px card width)
- `5` providers: 5-column row (`3 + 2` balanced rows below 300px card width)
- `6` providers: balanced `3x2` grid

## LinkedAccounts

`<LinkedAccounts />` completes pending `mode=connect` redirects on mount, lists connected `_externalAuths` rows, lets the user connect more accounts (including multiple identities per provider when allowed), and disables unlinking on the final remaining identity.

## Theming and logos

Import `"pbauth/pbauth.css"` once in your app entry. Theme mode `"auto"` follows `[data-theme="light" | "dark"]`, `.light` / `.dark` ancestor classes, or `prefers-color-scheme`. Provider SVGs are inlined from `web/src/logos/` with light and dark variants for monochrome marks (`github`, `apple`, `chatgpt`) and full-color marks for `google`, `microsoft`, and `huggingface`.

## Running the interactive demo

```bash
cd web
npm install
npm run dev
```

Or open the hosted interactive playground at [pbauth.akyonlabs.com/demo/](https://pbauth.akyonlabs.com/demo/).
