---
version: alpha
name: pbauth
description: Neutral sign-in components, docs images and brand assets for PocketBase apps that use pbauth.
---

# pbauth design rules

These rules cover the React components (`web/`), provider logos (`web/src/logos/`), docs images (`docs/assets/`), the docs site (`site/`) and the social preview cards (`og-image.png`, `og/*.png`). Read them before you change any of those.

## Overview

The sign-in card stays neutral so it fits inside any PocketBase app without clashing with that app's brand. It uses system fonts, official provider logos and one set of `--pbauth-*` color tokens for light and dark mode. pbauth's own brand mark appears on the README, the docs site and the social cards, never inside the components.

- **Brandless card**: `<AuthCard />` shows no logo or company name unless the host app passes `brand`.
- **Brand mark**: a white keyhole on a blue gradient tile, `#3b82f6` at the top left to `#4338ca` at the bottom right, with corner radius 16 on a 64 grid. The master file is `docs/assets/pbauth.svg`. `site/build-site.mjs` draws the same shapes for the site header, favicon and app icons, and every OG card embeds it as the `key` symbol. The tile reads on light and dark backgrounds, so it has no dark variant.
- **Voice**: technical and checkable. Quote measured numbers (37.2 MiB for one idle app) and real protocol behavior, and say which figures are estimates.

## Colors

Light mode uses white surfaces, gray borders and `#111827` ink. Dark mode uses `#0b0e12` for the page, `#13161b` for cards and `#f4f4f5` for ink. Link blue (`#2563eb` light, `#7cb4ff` dark) doubles as the highlight color in docs charts.

```yaml
colors:
  primary: "#111827"
  on-primary: "#ffffff"
  surface: "#ffffff"
  on-surface: "#111827"
  subtle: "#f8fafc"
  hover: "#f3f4f6"
  muted: "#4b5563"
  link: "#2563eb"
  error: "#b91c1c"
  error-surface: "#fef2f2"
  success: "#047857"
  success-surface: "#ecfdf5"
  dark:
    primary: "#f4f4f5"
    on-primary: "#0b0e12"
    surface: "#0b0e12"
    card: "#13161b"
    on-surface: "#f4f4f5"
    subtle: "#0f1216"
    hover: "#1b1f25"
    muted: "#a1a1aa"
    link: "#7cb4ff"
    error: "#fca5a5"
    error-surface: "#450a0a"
    success: "#6ee7b7"
    success-surface: "#064e3b"
```

- **CSS custom properties** (`web/src/pbauth.css`): `--pbauth-surface`, `--pbauth-card`, `--pbauth-field`, `--pbauth-subtle`, `--pbauth-hover`, `--pbauth-ink`, `--pbauth-muted` (`#6b7280` light, `#a1a1aa` dark), `--pbauth-border` (`#e5e7eb`, `#24282b`), `--pbauth-border-strong` (`#d1d5db`, `#3a3f44`), `--pbauth-primary`, `--pbauth-primary-hover`, `--pbauth-primary-ink`, `--pbauth-link`, `--pbauth-focus`, `--pbauth-error`, `--pbauth-error-bg`, `--pbauth-success`, `--pbauth-success-bg`, `--pbauth-badge`, `--pbauth-tint` (`10%` light, `14%` dark), `--pbauth-control` (`38px` fine pointers, `44px` coarse pointers) and `--pbauth-page-min-height` (`100dvh` default).
- **Theme precedence** (`data-pbauth-theme`): with `data-pbauth-theme="auto"` inside a `.light` or `[data-theme="light"]` ancestor, the light selectors win over `@media (prefers-color-scheme: dark)`. An embedded light app keeps a light card on a dark OS.
- **SVG theming**: docs images (`auth-flow.svg`, `ui-preview.svg`, `ram-comparison.svg`, `feature-matrix.svg`, `providers.svg`, `linking-flow.svg`) carry a `@media (prefers-color-scheme: dark)` style block. `site/build-site.mjs` also scopes it to `:root[data-theme="dark"]` and `:root:not([data-theme="light"])`, so the theme switch in the site header recolors every image at once.
- **Open Graph (OG) cards**: the 1200 × 630 PNGs use a fixed dark palette (`#0b0e12` and `#13161b` backgrounds, `#f4f4f5` text, white or `#13161b` component cards) so they read in light and dark social feeds.

## Typography

The component library (`pocketbase-auth`) loads no web fonts and uses system sans and mono stacks so host apps download no extra font files. The docs and landing site (`pbauth.akyonlabs.com`) pair `Inter` with `JetBrains Mono` while falling back to the system stack. The landing stage sets `--pbauth-font` to `Inter` so embedded previews share the page typeface.

```yaml
typography:
  headline-lg:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.025em
  headline-md:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 20px
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: -0.02em
  body-lg:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  body-md:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.45
  body-sm:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
  label-sm:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.35
  mono-sm:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
```

- **No iOS zoom on focus**: text inputs in `.pbauth-input` stay at 16 px (`body-lg`).
- **One-line buttons**: button labels use `white-space: nowrap` at 14 px and weight 500, or 13 px on compact row actions.

## Layout

Components sit in a 400 px centered card, or inside an optional `<AuthPage />` split wrapper with an `<AuthFeaturePanel />` aside and page-level legal copy. Buttons, fields, provider tiles and password toggles follow `--pbauth-control` (`38 px` on fine pointers and `44 px` under `@media (pointer: coarse)`, with 16 px input text on every pointer).

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
```

- **Card**: `max-inline-size: 400px`, 28 px top padding, 24 px horizontal padding, a 14 px gap inside the card body, and a 5% cobalt-tinted footer band for the sign-in/sign-up switch and standalone legal copy.
- **Compact single-row provider grids** (1 to 6 providers): 1 provider renders a full-width labeled button. 2 to 6 providers sit in one horizontal row on desktop (2 and 3 keep short brand labels and drop to icon-only at 329 px or less for 3, while 4 to 6 render icon-only tiles). Narrow cards wrap 6 to 3 × 2 at 339 px or less, 4 to 2 × 2 at 280 px or less, and 5 to 3 + 2 at 300 px or less (top three span 2 columns, bottom two span 3).
- **Docs site & landing page**: 1140 px max width, a sticky 60 px header with CSS-driven theme icons, asymmetric split hero + stable live component stage built with Tailwind CSS v4 (`devDependencies` only so `pocketbase-auth` stays dependency-free, keeping all stage panels mounted to prevent tab-switch jumps), the highlighted-column 9-row feature matrix matching `feature-matrix.svg`, the unified cost comparison card matching `ram-comparison.svg` (showing 1-app RAM, 5-app RAM, and service counts together with direct bar-end labels), horizontal scroll inside wide tables and SVG figures, and zero page-level overflow down to 320 px.

## Elevation & Depth

Cards use a 1 px border (`#e5e7eb` light, `#24282b` dark) and a soft shadow: `0 1px 2px rgb(16 24 40 / 0.04), 0 12px 32px -12px rgb(16 24 40 / 0.14)` in light mode and `0 16px 40px -16px rgb(0 0 0 / 0.6)` in dark mode. Don't nest a bordered card inside another card.

- The sticky header on `pbauth.akyonlabs.com` uses an 88% opaque background with `saturate(1.4) blur(10px)` and a 1 px bottom border.

## Shapes

Cards use a 14 px radius, inner controls 8 px and badges a full pill, so a card reads as a separate layer from its buttons. The brand mark tile rounds its corners by a quarter of its width (16 on a 64 grid).

```yaml
rounded:
  sm: 4px
  md: 8px
  lg: 14px
  pill: 999px
```

- Host apps override the inner radius with `--pbauth-radius` (8 px default) and the card radius with `--pbauth-card-radius` (14 px default).

## Motion & Micro-interaction

State changes animate in 150 ms, and the loading spinner turns once every 700 ms.

| Token          | Duration | Delay | Timing function |
| -------------- | -------- | ----- | --------------- |
| `state-change` | `150ms`  | `0ms` | `ease`          |
| `spinner`      | `700ms`  | `0ms` | `linear`        |

- Focus rings are a 2 px `--pbauth-focus` outline with a 2 px offset, inset by 4 px inside `.pbauth-password__toggle`. Text inputs add a 3 px translucent halo.
- **Landing motion**: landing page transitions use explicit color, border, and bar-width transitions only, with no ambient pulse loops or staggered mount animations, and disable under `@media (prefers-reduced-motion: reduce)`.

## Voice & Content Strategy

UI copy says what happened and what the user can do next. Keep protocol terms (OAuth, PKCE, JWT) out of anything a signed-out visitor reads.

### Component copy

- **Remembered account button**: promoted solid primary button (`[Provider logo] Continue as {email}`) with a corner `Last used` pill and a centered `Use another account` link below (or `Sign in with another account` when collapsed). Full-color provider logos (`google`, `microsoft`, `huggingface`) sit inside a 22 px circular white pill with 3 px padding so they keep contrast on dark or colored `--pbauth-primary` backgrounds, while monochrome marks switch to the opposite theme variant. Email sign-in uses an identifier-first `Continue` step before revealing the password field in place, and a remembered email login opens on step 2 with an editable email input tagged with the corner `Last used` pill.
- **Linked accounts**: shows connected accounts directly with a single compact `+` button in the card header that toggles an inline single-row provider picker (1 to 6 tiles using the `.pbauth-social` grid rules). When no accounts are linked and providers are available, the picker opens automatically. Press Escape to close it and return focus to `+`. Show `Not available` when `max_per_provider` is `0` and keep a neutral badge on the last remaining sign-in unless password unlink is allowed. A `409` conflict opens a merge prompt that survives the same-tab redirect through `pbauth.pendingMerge`.
- **Markdown docs**: no semicolons and no em dashes.

### README first screen

Visitors decide from the README's first screen whether pbauth is worth a closer look, so that screen shows the product before it explains anything:

1. A centered header: the 80 px brand mark, the title, then two short paragraphs: what visitors can do, and the two parts pbauth ships as.
2. `ui-preview.svg`, linked to the playground at `/demo/`, then `feature-matrix.svg` under "What pbauth adds to PocketBase".
3. The quick start, then one short paragraph each for React and self-hosting, each linking to its docs page.
4. Long tables (environment variables, config options, test setup) go in `docs/` or the agent skill, not the README.

Link a third-party product the first time it's mentioned (PocketBase to `pocketbase.io`, Better Auth to `better-auth.com`, Supabase to `supabase.com`), because plenty of readers won't know them. GitHub drops links inside an SVG shown as a README image, so put the links in the text next to the image.

### Memory comparison chart

`docs/assets/ram-comparison.svg` and the landing stack comparison chart compare PocketBase with pbauth, Better Auth and Supabase on idle RAM for 1 app, idle RAM for 5 apps and the services each one runs:

- **One block per metric**: the metric name, then the gain in link blue under it (`40–80× less than Supabase`), then one bar per stack.
- **Own linear scale per metric**: the 6 px pbauth bar beside the full-width Supabase bar is the point. A log scale makes them look close.
- **Brand cobalt + official logos**: pbauth uses brand cobalt blue (`#2563eb` / `#3b82f6` / `#7cb4ff`), never green. Each row embeds official logos (`PBAuthMark` + PocketBase, Better Auth, and `#3FCF8E` Supabase).
- **Bars**: pbauth in cobalt blue, Better Auth in slate gray, Supabase in dark gray. A range draws its low end solid and the rest at 35% opacity. Counts (services to run) draw one 28 px block per service.
- **Footnote**: name the row that was measured and the rows that are estimates.

### Feature matrix

`docs/assets/feature-matrix.svg` lists what pbauth adds to PocketBase, in the style of the comparison in `fcakyon/browser-network-cli`. The pbauth column sits on a light blue band with the keyhole mark, and PocketBase uses its Simple Icons logo. A check means supported, a gray dash means missing, and short words (`Popup`, `Manual`, `DIY`) name the alternative. Every row must be checkable in PocketBase's source or docs, so the matrix compares only pbauth with PocketBase alone.

### Docs screenshots

Docs pages show the real components, not mockups. `docs/assets/screenshots/*.webp` are element screenshots of the playground at 2× scale and light theme, opened through its URL parameters (`?preview=sign-in&providers=6&remembered=inline&theme=light&frame=mobile`). Card and social grid captures use `frame=mobile` and cap at 340 px wide on the site, while full-page split captures (`page-*.webp`) use the desktop viewport and fill the article width. Put several card shots in one table row so GitHub also shrinks them, and give each one alt text that says what the screen shows.

### Social share previews (OG cards)

- Render 1200 × 630 PNGs under 150 KB with `rsvg-convert`. Lead with real UI and official provider logos, not paragraphs of text.
- **Home** (`/og-image.png`): the left column has the keyhole mark, the title at 68 px or larger and the subtitle at 32 px or larger. The right side shows a zoomed `<AuthCard />` with the remembered Google button, 6-provider row, and Email form.
- **Per-page cards** (`/og/{providers,linking,ui,oauth,benchmarks,demo}.png`): provider logos flowing to PocketBase (`providers`), a `<LinkedAccounts />` screen with keyhole mark (`linking`), overlapping light and dark `<AuthCard />` cards with `OTP, RTL and dark mode` (`ui`), OAuth consent for Claude (`oauth`), cobalt-blue memory bars paired with official PocketBase, Better Auth, and Supabase marks (`benchmarks`), and the `<AuthCard />` playground (`demo`).
- **Phone check**: look at every OG PNG scaled to 360 px wide. Keep text at 26 px or more on the SVG canvas, don't wrap the whole image in a bordered card, and leave out URL and license footers.

## Components

Every color pair below passes WCAG AA contrast (4.5:1) in light and dark mode. The pairs cover `<AuthCard />`, `<SocialSignIn />`, `<LinkedAccounts />` and the docs site cards.

```yaml
components:
  button-primary-light:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: "38px (44px coarse)"
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: "38px (44px coarse)"
  button-secondary-light:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: "38px (44px coarse)"
  button-secondary-dark:
    backgroundColor: "{colors.dark.card}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: "38px (44px coarse)"
  button-hover-light:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: "38px (44px coarse)"
  button-hover-dark:
    backgroundColor: "{colors.dark.hover}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: "38px (44px coarse)"
  badge-subtle-light:
    backgroundColor: "{colors.subtle}"
    textColor: "{colors.muted}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.pill}"
    padding: "{spacing.xs}"
  badge-subtle-dark:
    backgroundColor: "{colors.dark.subtle}"
    textColor: "{colors.dark.muted}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.pill}"
    padding: "{spacing.xs}"
  inline-link-light:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.link}"
    typography: "{typography.body-sm}"
  inline-link-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.link}"
    typography: "{typography.body-sm}"
  alert-error-light:
    backgroundColor: "{colors.error-surface}"
    textColor: "{colors.error}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
  alert-error-dark:
    backgroundColor: "{colors.dark.error-surface}"
    textColor: "{colors.dark.error}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
  alert-success-light:
    backgroundColor: "{colors.success-surface}"
    textColor: "{colors.success}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
  alert-success-dark:
    backgroundColor: "{colors.dark.success-surface}"
    textColor: "{colors.dark.success}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
```

### Provider logos

- Official SVG logos live in `web/src/logos/` (`google`, `microsoft`, `github`, `apple`, `huggingface`, `chatgpt`) and render at 18 × 18 px inside `.pbauth-logo` (16 × 16 px inside the 22 px hero circular white pill with 3 px padding). The monochrome marks (`github`, `apple`, `chatgpt`) ship both colors, `.pbauth-logo__light` and `.pbauth-logo__dark` show the one that matches the theme, and full-color marks add `.pbauth-logo--color` for the hero backing pill.

### OTP slots

- Email OTP verification and reset inputs use 6 discrete `3 + 3` slots overlaid on a single native `one-time-code` `<input>` with quiet inline resend and back links.

### AI client logos and OAuth consent

- `<ClientLogo />` draws official AI client marks from the same folder: `claude` (Simple Icons, `#D97757`, also for Claude Code), `chatgpt`, `codex` (Lobe Icons), `grok-build` (the Cursor mark from Simple Icons, which Grok Build kept), `vscode` (Microsoft brand file), `antigravity` (Lobe Icons color mark) and `alcode` (fcakyon/alcode, one navy tile for both themes). Codex and Grok Build ship light and dark files. Color files with gradients prefix their SVG ids (`pbauth-vscode-*`, `pbauth-antigravity-*`) so several inline copies never collide. `generic.svg` is a neutral 2 × 2 app grid drawn in `currentColor` for unverified clients.
- **Brand marks follow verification**: a client gets a brand logo only from a verified client ID host or a predefined connector ID, never from its self-declared name.
- **Consent header**: a 44 px client logo tile, a dashed hairline connector with transfer arrows, then the host app's `appIcon` tile or `brand`. The title reads `Connect {client}`, and a 14 px success-colored check sits before a verified host in muted text, with no pill.
- **Flat permission list**: a muted sentence-case intro (`{client} will be able to`), then rows split by hairlines only, each with a 15 px muted check, a 14 px weight 500 title and a 13 px muted description. Raw scope codes stay in Technical details.
- **No redundant redirect line**: loopback callbacks and redirects to a host of the verified client's vendor (claude.ai and claude.com, or chatgpt.com and openai.com with their subdomains) stay in Technical details. Only an unverified client or a remote host of another vendor shows `Returns to {host}`.
- **Quiet account row and details**: `Signed in as {email}` with a muted `Switch account` text button, and a centered `Technical details` disclosure with a rotating chevron under Allow and Cancel.
- **Inverted surfaces**: logos inside a primary button sit on a 22 px white chip, and the active client tab uses an ink border on the subtle surface instead of the primary fill, so mono marks stay visible whatever primary color a host app sets.

### Cookies, caching and the redirect ticket

- **State cookie scoped to the callback**: `__pbauth_oauth_state` uses `Path=/api/oauth2-redirect`, `HttpOnly`, `SameSite=Lax`, `Max-Age=600` and `Secure` over HTTPS, so other requests never send it.
- **Cache headers**: `Cache-Control: no-store` on `/oauth/{provider}/start` and `/oauth/exchange`, `Cache-Control: private, no-store` with `Vary: Authorization` on `/accounts*`, and `Cache-Control: public, max-age=60, stale-while-revalidate=300` on `/methods`.
- **Single-use ticket**: the client exchanges `pbauth_ticket` once through `POST /api/auth/oauth/exchange` even when React StrictMode runs the effect twice, removes only the five redirect keys from the URL and shares one in-flight `getMethods()` call.

### Auth emails

- **Layout**: a 560 px column on the page color, a brand row (an optional 28 px logo on its own 1 px bordered surface tile, then the app name at 17 px weight 600), and one 14 px rounded card with a 22 px heading, one 15 px line, the code or one button and a 13 px muted note that merges the expiry with the did-not-ask line. No accent bars.
- **Code block**: 30 px weight 600 system mono, 6 px letter spacing, `dir="ltr"`, on the page color with a 1 px border and an 8 px radius. Buttons use the accent with accent ink and an 8 px radius.
- **Tokens** (`EmailColors`, overridden per app with `EmailAuthConfig.Theme`): light page `#f8fafc`, surface `#ffffff`, border `#e5e7eb`, ink `#111827`, muted `#6b7280`, accent `#111827`, accent ink `#ffffff`. Dark page `#0b0e12`, surface `#13161b`, border `#24282b`, ink `#f4f4f5`, muted `#a1a1aa`, accent `#f4f4f5`, accent ink `#0b0e12`. Light colors render inline, and dark colors apply only inside the `prefers-color-scheme: dark` block under a `light only` color-scheme meta.

## Do's and Don'ts

- **Do** keep `<AuthCard />` brandless unless the host app passes `brand`.
- **Do** use the keyhole mark for pbauth's own README, site, icons and OG cards.
- **Do** redirect in the same tab (`flow: "redirect"`) with PKCE `S256` by default, so mobile Safari and installed web apps never hit a popup blocker.
- **Do** show real sign-in and linking UI with official provider logos in OG cards.
- **Don't** leave orphan rows in 1 to 6 provider grids, or send `prompt=select_account` together with `login_hint`.
- **Don't** put URL or license footers, tiny badges or nested dark cards inside OG images.
- **Don't** scope OAuth state cookies to `/` when `/api/oauth2-redirect` is the only reader.
- **Don't** use a dense comparison table where a chart shows the answer.
- **Don't** put a code in an email subject or inbox preview, or link an email to PocketBase’s `/_/` dashboard.
