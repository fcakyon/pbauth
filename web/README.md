# <img src="https://pbauth.akyonlabs.com/docs/assets/pbauth.svg" width="32" height="32" align="absmiddle" alt=""> pocketbase-auth

React sign-in, One-Time Password (OTP), account linking, and OAuth 2.1 consent components for [PocketBase](https://pocketbase.io) apps backed by the [pbauth Go plugin](https://github.com/fcakyon/pbauth).

[![AuthCard in light and dark themes beside LinkedAccounts](https://pbauth.akyonlabs.com/docs/assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

[Try the live playground](https://pbauth.akyonlabs.com/demo/) · [Read the UI docs](https://pbauth.akyonlabs.com/docs/ui/)

## Install and render

Install `pocketbase-auth` beside `pocketbase`, import the stylesheet once, and pass one client instance to the components.

```bash
npm install pocketbase-auth pocketbase
```

The snippet below creates one client and renders `AuthCard` on sign-in and `LinkedAccounts` in settings:

```tsx
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pocketbase-auth";

const client = createPBAuthClient(new PocketBase(window.location.origin));

export function SignInPage() {
  const done = () => location.assign("/");
  return <AuthCard client={client} onAuthenticated={done} />;
}

export function AccountSettingsPage() {
  return <LinkedAccounts client={client} />;
}
```

Render `AuthCard` on the URL the provider returns to so it finishes the same-tab redirect, or wrap it in `AuthPage` with `AuthFeaturePanel` for a split-screen route. See [where the sign-in returns](https://pbauth.akyonlabs.com/docs/ui/#where-the-sign-in-returns) for dialog setups and custom forms.

## Package entry points

Import only the subpaths your application renders so unused locales and OAuth screens stay out of your bundle:

| Import path                  | Contents                                                                                                    | Docs                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `pocketbase-auth`            | `AuthCard`, `AuthPage`, `AuthFeaturePanel`, `LinkedAccounts`, `SocialSignIn`, `PBAuthProvider`, `en` locale | [React UI](https://pbauth.akyonlabs.com/docs/ui/)                                         |
| `pocketbase-auth/locales/*`  | Tree-shakeable packs for `en`, `tr`, `ar` RTL, `es`, `fr`, and `de`                                         | [Localization and RTL](https://pbauth.akyonlabs.com/docs/ui/#localize-and-mirror-for-rtl) |
| `pocketbase-auth/device`     | `signInWithDevice`, the device sign-in for native apps and CLIs. Needs neither React nor PocketBase        | [Device sign-in](https://pbauth.akyonlabs.com/docs/oauth/#sign-in-from-a-cli-or-headless-device) |
| `pocketbase-auth/oauth`      | `OAuthConsentCard`, `ConnectedApps`, `MCPSetupCard`, `createPBOAuthClient`                                  | [OAuth 2.1 and MCP UI](https://pbauth.akyonlabs.com/docs/oauth/#react-components)         |
| `pocketbase-auth/pbauth.css` | Shared light, dark, OTP, and Right-to-Left (RTL) styles                                                     | [Theming](https://pbauth.akyonlabs.com/docs/ui/#theme-the-components)                     |

## Localize with tree-shakeable packs

Wrap your tree in `PBAuthProvider` with any built-in pack or partial message override. Missing keys fall back to English:

```tsx
import { AuthCard, PBAuthProvider } from "pocketbase-auth";
import ar from "pocketbase-auth/locales/ar";

export function ArabicSignIn() {
  return (
    <PBAuthProvider locale={ar} messages={{ signInTitle: "تسجيل الدخول" }}>
      <AuthCard client={client} onAuthenticated={() => location.assign("/")} />
    </PBAuthProvider>
  );
}
```

See [localize and mirror for RTL](https://pbauth.akyonlabs.com/docs/ui/#localize-and-mirror-for-rtl) for `registerLocale`, PocketBase validation error mapping, and `en`/`tr`/`ar`/`es`/`fr`/`de` pack imports.

## Add OAuth 2.1 consent and MCP setup

Apps exposing a PocketBase OAuth 2.1 or Model Context Protocol (MCP) server can render consent, active grant revocation, and client onboarding cards from `pocketbase-auth/oauth`:

```tsx
import { ConnectedApps, MCPSetupCard } from "pocketbase-auth/oauth";
import { OAuthConsentCard, createPBOAuthClient } from "pocketbase-auth/oauth";

const oauth = createPBOAuthClient(pb);

export const AuthorizePage = () => <OAuthConsentCard client={oauth} />;

export const IntegrationsPage = () => (
  <>
    <MCPSetupCard mcpUrl="https://api.your_app.example/mcp" serverName="Acme" />
    <ConnectedApps client={oauth} hideWhenEmpty />
  </>
);
```

`OAuthConsentCard` supports `renderSignIn` to swap out the default inline `AuthCard`, `appIcon` or `brand` to pair your app with the client’s logo, and `showScopeCodes` to list raw scope names. `ConnectedApps` supports `hideWhenEmpty` and `onGrantsLoaded`, and `MCPSetupCard` supports `title`, `onCopy`, and `chatgptPluginUrl` for a server listed in the ChatGPT plugin directory.

See [run an OAuth 2.1 and MCP server](https://pbauth.akyonlabs.com/docs/oauth/) for Go server setup, CIMD verified-host checks, and client copy callbacks.
