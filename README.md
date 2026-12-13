<p align="center">
  <img src="docs/assets/pbauth.svg" width="80" height="80" alt="pbauth logo">
</p>

<h1 align="center">pbauth</h1>

<p align="center">Sign-in, 6-digit email verification, and account linking for <a href="https://pocketbase.io">PocketBase</a> apps.<br>Add social login, localized interfaces, and an OAuth 2.1 authorization server in one Go binary.</p>

<p align="center">pbauth ships as a PocketBase Go plugin and a modular React component library.</p>

[![AuthCard in light and dark themes beside LinkedAccounts](docs/assets/ui-preview.svg)](https://pbauth.akyonlabs.com/demo/)

<p align="center"><a href="https://pbauth.akyonlabs.com/demo/">Try the live playground</a> · <a href="https://pbauth.akyonlabs.com/docs/providers/">Read the docs</a></p>

## What pbauth adds to PocketBase

pbauth extends PocketBase with same-tab OAuth2, One-Time Password (OTP) email flows, Right-to-Left (RTL) localization, and proof-verified account linking.

![pbauth compared with PocketBase alone across 9 features including 6-digit OTP verify and reset, RTL localization, and an OAuth 2.1 and MCP server](docs/assets/feature-matrix.svg)

| Capability              | Default behavior                                                                                                                        | Guide                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 6-digit email OTP       | Verify signups and reset passwords with codes in emails themed to your brand (`"link"` fallback and passwordless OTP sign-in supported) | [Email and OTP](docs/providers.md#email-and-otp)                      |
| Built-in localization   | Tree-shakeable UI and email packs for `en`, `tr`, `ar` (RTL), `es`, `fr`, and `de` with partial overrides                               | [Localize and mirror for RTL](docs/ui.md#localize-and-mirror-for-rtl) |
| Account lifecycle hooks | Customize OAuth record creation, proof claims, and transactional account connections                                                    | [Configure the Go plugin](docs/providers.md#configure-the-go-plugin)  |

## PocketBase plugin

Install the Go module and register its migrations and routes before starting PocketBase.

```bash
go get github.com/fcakyon/pbauth
```

Call `pbauth.RegisterMigrations()` and `pbauth.Register()` inside `main` to load providers and email settings from environment variables:

```go
app := pocketbase.New()
pbauth.RegisterMigrations()
pbauth.Register(app, pbauth.Config{
	EmailAuth:          pbauth.EmailAuthFromEnv(),
	ExposeMethodsRoute: true,
})
if err := app.Start(); err != nil {
	log.Fatal(err)
}
```

Register `https://your_app.example/api/oauth2-redirect` as the callback URL in each provider app. Read [set up sign-in providers](docs/providers.md) for provider credentials, and [link several sign-ins to one account](docs/linking.md) for proof-verified linking and account merging.

## React components

Install the frontend package next to the PocketBase JavaScript SDK and import its stylesheet once.

```bash
npm install pocketbase-auth pocketbase
```

Render `AuthCard` (or the split-screen `AuthPage`) on your sign-in route and `LinkedAccounts` inside account settings. Read [set up React components](docs/ui.md) for OTP screens, return-page patterns, dark mode tokens, and RTL localization.

## OAuth 2.1 server and MCP

Add a built-in OAuth 2.1 authorization server for Model Context Protocol (MCP) clients and external apps inside the same PocketBase process.

```go
oauth.RegisterMigrations()
oauth.Register(app, oauth.Config{
	Auth:         pbCfg,
	ResourcePath: "/mcp",
	Scopes: []oauth.Scope{
		{Name: "notes:read", Title: "Read notes", Default: true},
	},
})
```

The server includes Protected Resource Metadata (RFC 9728), Client ID Metadata Documents (CIMD), Dynamic Client Registration (DCR), Proof Key for Code Exchange (PKCE) `S256`, rotating refresh tokens, optional SEP-990 ID-JAG (`EnterpriseAuth`), and SEP-2127 server cards. Read [run an OAuth 2.1 and MCP server](docs/oauth.md) for server setup and the `pocketbase-auth/oauth` UI.

## Self-hosting

pbauth runs inside a single PocketBase Go executable backed by embedded SQLite, removing Node.js runtimes, external Postgres servers, and Docker orchestration.

[![Measured idle RAM on Linux: 37.2 MiB for 1 app and 185.6 MiB for 5 apps with pbauth, compared with Better Auth and self-hosted Supabase](docs/assets/ram-comparison.svg)](docs/benchmarks.md)

Compare measurements against [Better Auth](https://better-auth.com) and [Supabase](https://supabase.com) in [idle memory for self-hosted auth](docs/benchmarks.md).

## Repository layout

Explore each directory in the repository depending on your stack:

| Location                          | Contents                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| Root                              | Go plugin module `github.com/fcakyon/pbauth` and test suite                                 |
| [oauth/](oauth/)                  | OAuth 2.1 server, CIMD, DCR, ID-JAG, and MCP middleware (`pbauth/oauth`)                    |
| [web/](web/)                      | React component library published as `pocketbase-auth` and playground                       |
| [mockidp/](mockidp/)              | In-process mock OAuth2 and OIDC identity providers for Go tests                             |
| [docs/](docs/) and [site/](site/) | Guides, captured screenshots, SVG figures, and static site generator                        |
| [skills/pbauth/](skills/pbauth/)  | Coding agent skill and zero-credential OAuth audit script (`npx skills add fcakyon/pbauth`) |
