# Account linking and nOAuth defense

`pbauth` replaces PocketBase's silent email-based OAuth2 auto-linking with explicit proof-verified linking and supports connecting multiple identities from the same provider to one user.

## Schema changes

Default PocketBase puts a unique index `idx_externalAuths_record_provider` on `(collectionRef, recordRef, provider)`, allowing at most one Google or Microsoft login per user. `ApplyExternalAuthsSchema` (and the migration in `RegisterMigrations`) makes that index non-unique while preserving global uniqueness on `(collectionRef, provider, providerId)`. It also adds an `email` field to `_externalAuths` and backfills emails for existing single-link users.

## Why silent email matching is blocked

Accepting any OAuth2 login that shares an email address with an existing user invites pre-hijacking (known as nOAuth on multi-tenant identity providers). When an unlinked provider identity arrives during `POST /api/collections/{collection}/auth-with-oauth2`:

1. `CreateData` is cleared before PocketBase touches the database.
2. Microsoft uses `idTokenEmailClaim: "any_verified"` so unverified claims (`xms_edov: false`) yield an empty email and fail.
3. If the user record matched by email already has one or more `_externalAuths` rows, login fails with HTTP `400`.
4. If the user record matched by email has zero `_externalAuths` rows, login still fails with HTTP `400` unless `AllowExistingUnlinkedEmailMatch: true` is set.
5. For new users, `AllowEmail` runs before any `users` or `_externalAuths` row is inserted.

## Proof-based linking flow

To connect another social account to the currently signed-in user:

1. Frontend starts same-tab OAuth (`GET /api/auth/oauth/{provider}/start?mode=connect&return_to=/settings`) or opens an opt-in popup (`flow: "popup"`) with `X-PBAuth-Account-Proof: 1`.
2. In same-tab mode, the callback issues a single-use `#pbauth_ticket` with `pbauth_mode=connect`, and `POST /api/auth/oauth/exchange` exchanges it with the proof header enabled so `pbauth` returns `meta: { proof, owner, email, provider }` without switching the caller's session. The `proof` token is a 5-minute HS256 JWT signed with `user.TokenKey() + ProofSecretSuffix`.
3. Frontend sends `POST /api/auth/accounts/connect` with `{ proof }` while authenticated as the current user.
4. `pbauth` verifies the proof JWT, checks `MaxPerProvider` (if configured, including explicit `0` to block a provider), attaches the `_externalAuths` row with its provider `email`, and returns `{ accounts, record, token }`.

## Conflict handling and OnMerge

If the proved social identity already belongs to a different user (`owner != "" && owner != current.Id`):

- When `Config.OnMerge` is `nil`, `POST /api/auth/accounts/connect` returns `409 Conflict`.
- When `Config.OnMerge` is set, the client supplies `merge: true` and a `currentProof` JWT obtained by proving one of the signed-in account's own existing links. Inside a single database transaction, `pbauth` validates both proofs, invokes `OnMerge(tx, current, other)`, reassigns the identity to the returned canonical user, and saves the link.

## Unlinking and last-identity guard

Both `DELETE /api/auth/accounts/{id}` and PocketBase's built-in `DELETE /api/collections/_externalAuths/records/{id}` run in a transaction:

- Deleting a link owned by someone else returns `404`.
- Deleting the user's final remaining link returns `400` (`"Keep at least one sign-in account connected."`) unless `AllowUnlinkLastWhenPasswordSet: true` is set and the user has password auth enabled with a verified email and password hash.
