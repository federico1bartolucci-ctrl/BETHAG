# Condominium Storage deletion snapshot fence — 2026-12-01

## Finding

The keyset scan in PR #761 still used multiple PostgREST requests before the delete RPC. Keyset pagination prevents offset drift, but it does not create a repeatable-read snapshot. A document could be inserted after the last page and before the delete RPC acquired its condominium lock. The database cascade would then remove the row while its new Storage path was absent from the cleanup list.

## Correction

The proposed forward migration `20261201190000_atomic_condominium_delete_storage_snapshot.sql` adds `public.delete_condominium_with_storage_paths`.

The RPC authorizes the operation, checks the optional personal security code, locks the condominium row, locks all existing document rows, validates structured/legacy Storage pointers, collects and deduplicates all paths, validates workspace ownership/path segments, invokes the existing canonical `private.delete_condominium` in the same transaction, and returns `{ databaseDeleted: true, storagePaths: [...] }`.

The parent row lock conflicts with the FK key-share lock used by a concurrent document insert:
- insert commits first: deletion waits and includes the new path;
- deletion locks first: insert waits and then fails its FK after the parent is deleted.

Document row locks make concurrent path updates commit before the snapshot or wait until the row is deleted.

The application no longer scans document pages outside the deletion transaction. It uses the returned snapshot for existing batched Storage removal and preserves partial-cleanup reporting.

## Regression coverage

- `npm test`: snapshot parser, malformed payload handling, and production wiring are covered by the existing Storage deletion runtime regression.
- PostgreSQL 17 isolated database: valid/legacy path collection, deduplication, malformed/conflicting/out-of-workspace rejection, delete-first/insert-first races, update-first race, and RPC ACL checks.
- Migration remains under `supabase/rebuild/proposed-forward-migrations/`, outside the canonical migration ledger.
- The PostgreSQL regression uses a dedicated disposable local database and drops it in `finally`.

## Safety

No QA/Production access or writes, no R2/Storage calls, no canonical migration changes, no merge, deploy, reset, or manual workflow dispatch.


## Durable outbox follow-up — 2026-12-01

The previously documented lost-RPC-response gap is addressed in the descendant change documented in `2026-12-01-condominium-storage-cleanup-outbox.md`. The deletion transaction now commits a normalized private cleanup job/items alongside the condominium deletion; bounded claim/ack RPCs recover it after a lost response. The new exact-head PostgreSQL and runtime tests are required before treating this follow-up as certified. The original snapshot-fence CI remains evidence only for its own SHA.
