# Link several sign-ins to one account

A user can attach more than one Google, GitHub or other account to the same PocketBase user, and remove them again. pbauth only links an account when the user proves they own it, never because two emails match.

![Ada is signed in with Google, connects GitHub, the GitHub sign-in returns a proof, and her account ends up with both sign-ins](assets/linking-flow.svg)

## Why email matching is blocked

Stock PocketBase links a social login to any user with the same email. That opens the door to account takeover: an attacker who controls a provider account with your user's email signs in as that user. On Microsoft multi-tenant apps this attack is called nOAuth. pbauth refuses these logins:

| Situation                                            | Result                                                |
| ---------------------------------------------------- | ----------------------------------------------------- |
| Email matches a user who already has linked accounts | `400`, sign in with a linked account instead          |
| Email matches a user with no linked accounts         | `400`, unless `AllowExistingUnlinkedEmailMatch` is on |
| Microsoft email is unverified (`xms_edov: false`)    | Treated as no email, so the login fails               |
| New user                                             | `AllowEmail` runs before any record is written        |

## Linking another account

The signed-in user starts a normal provider sign-in in connect mode. Instead of switching sessions, pbauth returns a short-lived proof that the user owns the new account:

1. `<LinkedAccounts />` sends the user to `/api/auth/oauth/{provider}/start?mode=connect`.
2. After the provider, the exchange returns `{ proof, owner, email, provider }` (plus any non-reserved fields returned by `Config.OnAccountProof`) and keeps the current session. The proof is a 5-minute JWT signed with the user's token key.
3. The client posts `{ proof }` (and optional `extra` JSON) to `/api/auth/accounts/connect`. pbauth checks the proof and `MaxPerProvider`, saves the link with its email, runs `Config.OnAccountConnect` inside the same transaction, and returns the updated account list.

## When the account belongs to someone else

If another user already owns the proved account, `/api/auth/accounts/connect` returns `409 Conflict`. Set `Config.OnMerge` to merge the two users instead. The client then sends `merge: true` plus a second proof for one of the current user's own accounts, and pbauth runs `OnMerge(tx, current, other)` and moves the link in one database transaction.

## Removing an account

`DELETE /api/auth/accounts/{id}` and PocketBase's own `DELETE /api/collections/_externalAuths/records/{id}` follow the same rules:

- Removing another user's link returns `404`.
- Removing the last linked account returns `400` with "Keep at least one sign-in account connected.", so nobody locks themselves out. `AllowUnlinkLastWhenPasswordSet` allows it for users with a verified email and a password.

## Database changes

PocketBase's `idx_externalAuths_record_provider` index allows one account per provider per user. `pbauth.RegisterMigrations` makes that index non-unique, keeps each provider account linked to at most one user, and adds an `email` column to `_externalAuths`. For users who already have exactly one link, the migration fills it in from the user's email.
