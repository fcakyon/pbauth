---
version: alpha
name: pbauth
description: Compact, neutral, brandless-by-default authentication components and docs system for PocketBase Go and React apps.
---

# pbauth design rules

Shared visual and structural rules for `pbauth` React components (`web/`), official provider marks (`web/src/logos/`), docs diagrams (`docs/assets/`), static site (`site/`), and social previews (`og-image.png`, `og/*.png`).

## Overview

`pbauth` pairs a neutral, brandless-by-default sign-in card with high-contrast system typography and official provider marks so host PocketBase apps adopt it without fighting competing branding. Light and dark surfaces switch cleanly through `--pbauth-*` tokens, same-tab PKCE `S256` redirects replace fragile popups, and social previews highlight actual UI and logos instead of micro-text cards.

- **Brandless default:** `<AuthCard />` renders no logo or company name unless the caller passes `brand`.
- **Site & package voice:** Technical, direct, verifiable. State measured footprints (`37.16 MiB` single binary) and real protocol behaviors with zero marketing fluff.

## Colors

Light surfaces use crisp white over neutral borders with `#111827` primary ink. Dark surfaces use deep slate (`#0b0e12` base, `#13161b` card) with `#f4f4f5` ink and accessible semantic tones.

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

- **CSS custom properties (`web/src/pbauth.css`, `site/site.css`):** Expose `--pbauth-surface`, `--pbauth-card`, `--pbauth-field`, `--pbauth-subtle`, `--pbauth-hover`, `--pbauth-ink`, `--pbauth-muted` (`#6b7280` light / `#a1a1aa` dark), `--pbauth-border` (`#e5e7eb` / `#24282b`), `--pbauth-border-strong` (`#d1d5db` / `#3a3f44`), `--pbauth-primary`, `--pbauth-primary-hover`, `--pbauth-primary-ink`, `--pbauth-link`, `--pbauth-focus`, `--pbauth-error`, `--pbauth-error-bg`, `--pbauth-success`, `--pbauth-success-bg`, and `--pbauth-badge`.
- **Theme precedence (`data-pbauth-theme`):** Light selectors outrank `@media (prefers-color-scheme: dark)` when `data-pbauth-theme="auto"` sits inside a `.light` or `[data-theme="light"]` ancestor, guaranteeing an embedded light app keeps a light card on a dark OS.
- **Inline SVG theming:** Docs diagrams (`auth-flow.svg`, `ui-preview.svg`, `ram-comparison.svg`) ship a `@media (prefers-color-scheme: dark)` style block, which `site/build-site.mjs` also scopes to `:root[data-theme="dark"]` and `:root:not([data-theme="light"])` so the site header switch updates every diagram live.
- **Social OG canvas:** Static `1200 x 630` Open Graph PNGs use a crisp fixed dark palette (`#0b0e12` / `#13161b` with bright `#f4f4f5` text and authentic `#ffffff` or `#13161b` component cards) so previews stay legible in both light and dark social feeds.

## Typography

Use zero external font downloads inside the reusable component library (`web/`) so host apps load zero extra font bytes unless desired, while using native system sans and mono stacks cleanly.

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
    fontWeight: 600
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

- **Prevent iOS auto-zoom:** Keep text input controls at `16px` (`body-lg`) inside `.pbauth-input`.
- **Single-line actions:** Button labels keep `white-space: nowrap`, `14px` medium (`500`) or `13px` on compact row actions.

## Layout

Components sit comfortably inside a `400px` centered card with a minimum `44px` interactive height on every button, field, provider tile and password reveal toggle.

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
```

- **Card container:** `max-inline-size: 400px`, `padding: 28px 24px 24px`, `gap: 20px` between header, social/form sections and footer.
- **Balanced provider grids (`1..6`, zero orphan rows):** Container queries (`@container` on `.pbauth-social`) adapt tile layouts cleanly across widths: `2` uses `repeat(2, 1fr)`, `3` and `6` use `repeat(3, 1fr)`, `4` steps down from 4-up to `2 x 2` at `<= 280px`, and `5` steps down from 5-up to `3 + 2` (2-span top three + 3-span bottom two) at `<= 300px`.
- **Docs site layout:** `max-inline-size: 1140px` wrapper with sticky `60px` header, horizontal scroll safety on wide SVG figures, and zero horizontal overflow down to `390px`.

## Elevation & Depth

Cards rely on clear `1px` structural hairlines (`#e5e7eb` light, `#24282b` dark) and quiet ambient lift (`0 1px 2px rgb(16 24 40 / 0.04), 0 12px 32px -12px rgb(16 24 40 / 0.14)` in light, `0 16px 40px -16px rgb(0 0 0 / 0.6)` in dark) without inner frame-within-frame clutter.

- Sticky navigation on `pbauth.akyonlabs.com` uses translucent background (`88%`) with `saturate(1.4) blur(10px)` and a `1px` bottom border.

## Shapes

Sharp, friendly geometric radii keep cards (`14px`) visually distinct from inner controls (`8px`) and status badges (`999px`).

```yaml
rounded:
  sm: 4px
  md: 8px
  lg: 14px
  pill: 999px
```

- Override inner radius with `--pbauth-radius` (`8px` default) and outer card radius with `--pbauth-card-radius` (`14px` default).

## Motion & Micro-interaction

Fast, deterministic `150ms` transitions respond cleanly to pointer and keyboard focus changes, with a crisp `700ms` rotation for loading spinners.

| Token | Duration | Delay | Timing function |
| --- | --- | --- | --- |
| `state-change` | `150ms` | `0ms` | `ease` |
| `spinner` | `700ms` | `0ms` | `linear` |

- Focus rings render an unmistakable `2px` `--pbauth-focus` outline (`2px` offset, or `-4px` inset inside `.pbauth-password__toggle`). Text inputs add a `3px` translucent focus halo.

## Voice & Content Strategy

Write concise, honest UI copy that names real capabilities, errors and recovery steps without jargon.

### Component copy

- **Remembered 1-click button:** Show `[Provider logo] <email truncated with ellipsis> [Last used]` plus a quiet `Use another account` toggle link so users recognize their saved identity immediately.
- **Availability and guards:** Display `Not available` when `max_per_provider` is `0`, keep a neutral guard message on the final remaining identity unless password unlink is allowed, and offer a clear cross-account merge prompt (`409` conflict recovery across same-tab redirects via `pbauth.pendingMerge`).
- **Docs Markdown discipline:** Keep all `.md` documentation crisp and readable without semicolons or em-dashes.

### Social share previews (OG cards)

- Render crisp `1200 x 630` PNG previews (`< 150 KB` via `rsvg-convert`) led by **actual UI and official provider logos** rather than dense explanatory prose.
- **Home (`/og-image.png`):** Left column shows the `pbauth` key mark, large display title (`>= 68px`) and crisp subtitle (`>= 32px`). Right side centers an authentic, zoomed-in `<AuthCard />` sign-in card with 1-click Google row, real `3 x 2` provider marks and email input.
- **Per-page previews (`/og/{providers,linking,ui,benchmarks,demo}.png`):** Show large provider marks flowing to PocketBase (`providers`), an authentic `<LinkedAccounts />` screen (`linking`), overlapping light and dark `<AuthCard />` cards (`ui`), bold 3-bar memory bars (`benchmarks`), and the interactive `<AuthCard />` playground (`demo`).
- **Phone-feed legibility check:** Inspect every OG PNG scaled to ~`360px` phone width. Avoid micro-text below ~`26px` SVG canvas size, avoid decorative inner card-border wrappers around the whole image, and omit redundant URL or license footers.

## Components

Light and dark semantic states across `<AuthCard />`, `<SocialSignIn />`, `<LinkedAccounts />` and docs cards map to the following component tokens, all verified above WCAG AA `4.5:1`.

```yaml
components:
  button-primary-light:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 44px
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 44px
  button-secondary-light:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 44px
  button-secondary-dark:
    backgroundColor: "{colors.dark.card}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 44px
  button-hover-light:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 44px
  button-hover-dark:
    backgroundColor: "{colors.dark.hover}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 44px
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

- Official vector logos live in `web/src/logos/` (`google`, `microsoft`, `github`, `apple`, `huggingface`, `chatgpt`) at `18 x 18 px` inside `.pbauth-logo`. Monochrome marks (`github`, `apple`, `chatgpt`) switch automatically via `.pbauth-logo__light` and `.pbauth-logo__dark`.

### Cookie, cache and protocol discipline

- **Callback-scoped state cookie:** Scope `__pbauth_oauth_state` strictly to `Path=/api/oauth2-redirect` (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS, `Max-Age=600`) so normal page and API traffic carries zero OAuth state cookie bytes.
- **Explicit cache directives:** Emit `Cache-Control: no-store` on `/oauth/{provider}/start` and `/oauth/exchange`, `Cache-Control: private, no-store` + `Vary: Authorization` on `/accounts*`, and `Cache-Control: public, max-age=60, stale-while-revalidate=300` on `/methods`.
- **Single-use ticket & StrictMode deduplication:** Exchange `pbauth_ticket` once via `POST /api/auth/oauth/exchange`, strip only the five redirect keys from the URL without rewriting unrelated query/hash params, and coalesce concurrent client `getMethods()` calls.

## Do's and Don'ts

- **Do** keep `<AuthCard />` brandless unless `brand` is explicitly passed by the host app.
- **Do** navigate the same tab (`flow: "redirect"`) with PKCE `S256` by default so mobile Safari/PWA flows never hit popup blockers.
- **Do** show real login/linking UI and real official provider logos cleanly in social share cards (`og-image.png`, `og/*.png`).
- **Don't** render orphan rows in `1..6` provider grids or send `prompt=select_account` alongside `login_hint`.
- **Don't** put URL/license footers, small unreadable badges or dark card-in-card slop inside Open Graph social images.
- **Don't** scope OAuth transaction cookies to `/` when `/api/oauth2-redirect` is the sole consumer.
