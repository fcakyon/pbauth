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

`<AuthCard />` handles remembered sign-in, social sign-in, email/password login, signup, email verification (`verifyToken`), password reset (`resetToken`), and same-tab callback completion on mount (`client.completeRedirect()`).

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
