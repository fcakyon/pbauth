<p align="center">
  <img src="docs/assets/pbauth.svg" width="80" height="80" alt="pbauth logo">
</p>

<h1 align="center">pbauth</h1>

<p align="center">Let people sign in to your <a href="https://pocketbase.io">PocketBase</a> app with Google, GitHub, or email.<br>They can link another login and keep the same account.</p>

<p align="center">It comes as a PocketBase plugin written in Go and a React component library for your sign-in and account pages.</p>

[![React sign-in in light and dark themes, alongside linked Google and GitHub accounts](docs/assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

<p align="center"><a href="https://pbauth.akyonlabs.com/demo/">Try the playground</a> · <a href="https://pbauth.akyonlabs.com/docs/providers/">Read the docs</a></p>

## What pbauth adds to PocketBase

![pbauth compared with PocketBase alone: same-tab sign-in instead of a popup, several accounts per provider instead of one, Hugging Face and ChatGPT sign-in, automatic Apple secret renewal, React sign-in and account screens, and 1-click sign-in with the last account](docs/assets/feature-matrix.svg)

`v0.3.0` adds 6-digit email OTP verification and password reset by default (with optional passwordless OTP sign-in and `"link"` fallback mode), built-in UI and email localization (`en`, `tr`, `ar` RTL, `es`, `fr`, `de` plus custom overrides), and account lifecycle hooks (`OnBeforeOAuthCreate`, `OnAccountProof`, `OnAccountConnect`).

## PocketBase plugin

```bash
go get github.com/fcakyon/pbauth
```

Register the migrations and auth routes before you start PocketBase.

```go
app := pocketbase.New()
pbauth.RegisterMigrations()
pbauth.Register(app, pbauth.Config{
	EmailAuth:          pbauth.EmailAuthFromEnv(),
	ExposeMethodsRoute: true,
})
err := app.Start()
if err != nil {
	log.Fatal(err)
}
```

Set credentials for the providers you use and register `<PUBLIC_URL>/api/oauth2-redirect` as their callback. [Provider setup](docs/providers.md#social-providers) · [Configuration options](docs/providers.md#config-options)

## React components

```bash
npm install pocketbase-auth pocketbase
```

Use `AuthCard` on your sign-in page and `LinkedAccounts` in account settings. [Connect the components to PocketBase](docs/ui.md#client-setup).

## OAuth 2.1 server and MCP

Add an OAuth 2.1 authorization server (`github.com/fcakyon/pbauth/oauth`) and React consent, grant management, and MCP onboarding UI (`pocketbase-auth/oauth`) inside the same PocketBase binary.

```go
oauth.RegisterMigrations()
oauthSrv := oauth.Register(app, oauth.Config{
	Auth:         pbCfg,
	ResourcePath: "/mcp",
	Scopes: []oauth.Scope{
		{Name: "notes:read", Title: "Read notes", Default: true},
	},
})
```

Includes Protected Resource Metadata (RFC 9728), SSRF-safe CIMD + DCR, PKCE `S256`, HMAC refresh token rotation, optional SEP-990 ID-JAG (`EnterpriseAuth`), and SEP-2127 server cards. [OAuth 2.1 and MCP guide](docs/oauth.md).

## Self-hosting

pbauth runs inside PocketBase, a single Go binary with its own SQLite database. No Postgres, no Node.js server, no extra containers.

[![Self-hosting cost: idle RAM for 1 app is 37 MiB with pbauth, 130 to 300 MiB with Better Auth and 1.5 to 3 GB with Supabase. For 5 apps it is 186 MiB, 450 to 900 MiB and 7.5 to 15 GB. pbauth runs 1 process, Better Auth needs Node.js and Postgres, Supabase runs 7 or more containers](docs/assets/ram-comparison.svg)](docs/benchmarks.md)

Compared with [Better Auth](https://www.better-auth.com) and [Supabase](https://supabase.com). [How we measured](docs/benchmarks.md).

## Repository

| Location                         | Contents                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Root                             | PocketBase plugin, Go module `github.com/fcakyon/pbauth`, and its tests               |
| [oauth/](oauth/)                 | OAuth 2.1 authorization server, CIMD, DCR, ID-JAG and MCP middleware (`pbauth/oauth`) |
| [web/](web/)                     | React component library, published to npm as `pocketbase-auth`, and the playground    |
| [mockidp/](mockidp/)             | Mock OAuth providers for Go tests                                                     |
| [docs/](docs/) · [site/](site/)  | Guides, design assets and documentation site                                          |
| [skills/pbauth/](skills/pbauth/) | Agent integration skill, install with `npx skills add fcakyon/pbauth`                 |
