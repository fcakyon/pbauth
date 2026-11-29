# Footprint benchmarks: 1 vs 5 self-hosted apps

`pbauth` compiles directly into your PocketBase Go binary with embedded SQLite instead of running a separate database server, auth daemon, API gateway, or Node runtime per app.

![1 app vs 5 isolated self-hosted apps memory comparison](assets/ram-comparison.svg)

## Measured Linux footprint (`pbauth` + PocketBase)

Measured on Linux x86_64 using a compiled, stripped Go binary (`go build -ldflags="-s -w"`, Go 1.27, PocketBase v0.40.6, embedded SQLite):

| Metric                                    | Measured value                    | How it was measured                                                                      |
| ----------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------- |
| Stripped static binary                    | `24.23 MiB`                       | `ls -l` on compiled `pbauth-bench` binary                                                |
| **1 self-hosted app (warmed idle)**       | **`37.16 MiB`**                   | Linux `/proc/<pid>/status` `VmRSS` after `GET /api/auth/methods`                         |
| **1 self-hosted app (post OAuth probes)** | **`37.79 MiB`** (`37.79 MiB` HWM) | `VmRSS` / `VmHWM` after running all 6 `check-oauth.mjs` HTTP probes                      |
| **5 concurrent isolated apps (total)**    | **`185.55 MiB`**                  | Sum of `VmRSS` across 5 separate processes + 5 SQLite dirs (`36.45` to `37.79 MiB` each) |

## Comparison: 1 app vs 5 isolated self-hosted apps

When self-hosting multiple small tools or SaaS products on one VPS, per-app baseline RAM determines how many apps fit before Postgres, Docker Compose, or Node processes fill memory:

| Stack                      | Runtime and dependencies                                           | 1 self-hosted app                        | 5 isolated self-hosted apps                             | Operational notes                                                   |
| -------------------------- | ------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------- |
| **PocketBase + `pbauth`**  | 1 Go binary + embedded SQLite                                      | **`37.16 MiB` RSS** (measured)           | **`185.55 MiB` RSS total** (measured)                   | Zero extra containers, fits easily on a 512 MB or 1 GB VPS          |
| **Better Auth**            | Node.js app process + PostgreSQL (or SQLite)                       | `130-300 MiB` (`80-150 MiB` with SQLite) | `450-900 MiB` shared Postgres (`0.7-1.5 GB` isolated)   | Requires maintaining app server + DB migrations per Node app        |
| **Supabase (self-hosted)** | Postgres + GoTrue + Kong + PostgREST + Studio + Realtime + Storage | `1.5-3 GB` idle stack (`4 GB` docs min)  | `7.5-15+ GB` isolated stacks (or forced schema sharing) | Supabase self-hosting docs recommend at least 4 GB RAM per instance |

> [!NOTE]
> Centralized SSO identity providers (**Keycloak** / **Authentik**) invert this trade-off: they run one shared stack (~`512 MiB` to `1.5 GB` with Postgres/Redis) serving central OIDC logins for multiple downstream apps. `pbauth` is built for the per-app self-hosted PocketBase model where every app owns its own `users` table, `_externalAuths`, and zero-ops SQLite file in ~`37 MiB`.

## What stays inside the binary

- 6 OAuth2 providers (Google, Microsoft, GitHub, Apple `.p8` JWT signer, Hugging Face, ChatGPT)
- Same-tab PKCE `S256` start, callback, and ticket exchange endpoints
- PocketBase password sign-in, signup verification, password reset, email change, and rate limits
- Proof-verified multi-account connect, `409` / `OnMerge`, and transactional last-identity delete protection
