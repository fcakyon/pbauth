# <img src="https://pbauth.akyonlabs.com/docs/assets/pbauth.svg" width="32" height="32" align="absmiddle" alt=""> pbauth

React sign-in and account components for [PocketBase](https://pocketbase.io) apps. Visitors sign in with Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT or email, and they can link more than one login to the same account.

[![Sign-in card in light and dark themes, beside the linked accounts list](https://pbauth.akyonlabs.com/docs/assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

The components talk to the [pbauth Go plugin](https://github.com/fcakyon/pbauth) running inside your PocketBase server. [Try the playground](https://pbauth.akyonlabs.com/demo/) · [Read the docs](https://pbauth.akyonlabs.com/docs/ui/)

```bash
npm install pocketbase-auth pocketbase
```

```tsx
import PocketBase from "pocketbase"
import "pocketbase-auth/pbauth.css"
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pocketbase-auth"

const pb = new PocketBase(window.location.origin)
const client = createPBAuthClient(pb)

export function SignInPage() {
  return <AuthCard client={client} onAuthenticated={() => location.assign("/")} />
}

export function AccountSettingsPage() {
  return <LinkedAccounts client={client} />
}
```

`AuthCard` finishes the sign-in when the provider sends the visitor back, so render it on the page they return to. [Where the sign-in returns](https://pbauth.akyonlabs.com/docs/ui/#where-the-sign-in-returns) covers dialogs and custom sign-in UI.
