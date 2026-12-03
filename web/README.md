# <img src="https://pbauth.akyonlabs.com/docs/assets/pbauth.svg" width="32" height="32" align="absmiddle" alt=""> pbauth

React sign-in and account components for [PocketBase](https://pocketbase.io) apps. Visitors sign in with Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT or email, and they can link more than one login to the same account.

[![Sign-in card in light and dark themes, beside the linked accounts list](https://pbauth.akyonlabs.com/docs/assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

The components talk to the [pbauth Go plugin](https://github.com/fcakyon/pbauth) running inside your PocketBase server. [Try the playground](https://pbauth.akyonlabs.com/demo/) · [Read the docs](https://pbauth.akyonlabs.com/docs/ui/)

```bash
npm install pocketbase-auth pocketbase
```

```tsx
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pocketbase-auth";

const pb = new PocketBase(window.location.origin);
const client = createPBAuthClient(pb);

export function SignInPage() {
  return <AuthCard client={client} onAuthenticated={() => location.assign("/")} />;
}

export function AccountSettingsPage() {
  return <LinkedAccounts client={client} />;
}
```

`AuthCard` finishes the sign-in when the provider sends the visitor back, so render it on the page they return to. [Where the sign-in returns](https://pbauth.akyonlabs.com/docs/ui/#where-the-sign-in-returns) covers dialogs and custom sign-in UI.

## Email OTP and localization

`AuthCard` defaults to 6-digit email OTP verification and password reset (`"otp"` mode), keeps `?verify=` and `?reset=` link tokens working, and optionally renders passwordless OTP sign-in when `methods.otp_login` is enabled.

Built-in English (`en`) ships in the main entry. Import non-English packs (`tr`, `ar` with `dir="rtl"`, `es`, `fr`, `de`) tree-shakeably when needed:

```tsx
import "pocketbase-auth/pbauth.css";
import { AuthCard, PBAuthProvider, registerLocale } from "pocketbase-auth";
import tr from "pocketbase-auth/locales/tr";
import ar from "pocketbase-auth/locales/ar";

registerLocale(tr);

export function App() {
  return (
    <PBAuthProvider locale={ar} messages={{ signInTitle: "تسجيل الدخول" }}>
      <AuthCard client={client} onAuthenticated={() => location.assign("/")} />
    </PBAuthProvider>
  );
}
```

## OAuth 2.1 and MCP components (`pocketbase-auth/oauth`)

Import `"pocketbase-auth/oauth"` and `"pocketbase-auth/pbauth.css"` for authorization consent, grant management, and MCP client onboarding. Login-only apps importing `"pocketbase-auth"` do not bundle this subpath.

```tsx
import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { ConnectedApps, MCPSetupCard, OAuthConsentCard, createPBOAuthClient } from "pocketbase-auth/oauth";

const pb = new PocketBase(window.location.origin);
const oauthClient = createPBOAuthClient(pb);

export function AuthorizePage() {
  return <OAuthConsentCard client={oauthClient} appName="Acme" />;
}

export function SettingsIntegrationsPage() {
  return (
    <>
      <MCPSetupCard
        mcpUrl="https://api.example.com/mcp"
        serverName="Acme"
        docsHref="/docs/mcp/"
        onCopy={(key, client) => console.log(key, client)}
      />
      <ConnectedApps client={oauthClient} hideWhenEmpty onGrantsLoaded={(grants) => console.log(grants.length)} />
    </>
  );
}
```

`OAuthConsentCard` supports `renderSignIn` to swap out the default inline `AuthCard`, `appIcon` or `brand` to pair your app with the client's logo, and `showScopeCodes` to list raw scope names, `ConnectedApps` supports `hideWhenEmpty` and `onGrantsLoaded`, and `MCPSetupCard` supports `onCopy`, `docsHref`, and `docsLabel`.
