# Idle memory for self-hosted auth

![Self-hosting cost: idle RAM for 1 app is 37 MiB with pbauth, 130 to 300 MiB with Better Auth and 1.5 to 3 GB with Supabase. For 5 apps it is 186 MiB, 450 to 900 MiB and 7.5 to 15 GB. pbauth runs 1 process, Better Auth needs Node.js and Postgres, Supabase runs 7 or more containers](assets/ram-comparison.svg)

Only [PocketBase](https://pocketbase.io) with pbauth was measured. [Better Auth](https://www.better-auth.com) and [Supabase](https://supabase.com) figures are typical self-hosted footprints. For five apps, PocketBase uses five SQLite databases, Better Auth shares one Postgres instance, and Supabase runs five separate stacks.

## How we measured PocketBase

The Linux x86_64 build used Go 1.27, PocketBase v0.40.6 and embedded SQLite. The stripped binary was 24.23 MiB on disk.

- **One app**: After a request to `/api/auth/methods`, Linux reported 37.16 MiB of resident memory in `/proc/<pid>/status`. After all six OAuth probes, it reported 37.79 MiB.
- **Five apps**: We started five processes with separate data directories and summed their resident memory. Each used 36.45 to 37.79 MiB, for a total of 185.55 MiB.
