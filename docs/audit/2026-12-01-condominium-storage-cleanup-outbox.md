# Durable condominium Storage cleanup outbox — 2026-12-01

## Finding

The atomic deletion RPC in the preceding snapshot-fence change committed the condominium deletion and returned the Storage paths in its response. If PostgreSQL committed but the HTTP response was lost, the database rows were gone and the client had no durable copy of the cleanup manifest. A subsequent refresh could not reconstruct the paths.

## Correction

The proposed forward migration `20261201200000_durable_condominium_storage_cleanup_outbox.sql` adds two private tables:

- `private.condominium_storage_cleanup_jobs`: workspace-scoped job metadata, bounded lease, attempts and completion state.
- `private.condominium_storage_cleanup_items`: one durable row per validated Storage path.

The replacement `public.delete_condominium_with_storage_paths` inserts the job and all path items in the same PostgreSQL transaction as the existing condominium deletion. It returns only the job ID and path count, not the entire manifest. The outbox is independent of the deleted condominium and document rows.

The authenticated recovery RPCs:

- `claim_condominium_storage_cleanup` claims one bounded batch (maximum 1,000 paths) with `FOR UPDATE SKIP LOCKED` and a five-minute lease.
- `acknowledge_condominium_storage_cleanup` accepts only paths in the current lease, removes confirmed items, releases the lease for partial failures, and completes the job only when no items remain.
- expired leases are reclaimable; stale lease tokens cannot acknowledge a newer claim.
- private tables have no direct grants to API roles; only the SECURITY DEFINER RPCs are exposed to authorized workspace managers.

The client uses the outbox immediately after a successful delete and performs a bounded retry during workspace hydration. If a DELETE response is lost after Storage has committed, the worker checks `storage.info(path)`; a 404 confirms the object is already absent. If the Storage DELETE succeeded but its acknowledgement response is lost, the database has already recorded the removed items and the next claim excludes them.

Error persistence is restricted to fixed error codes; raw provider/network messages and credentials are not stored.

## Runtime regressions

The existing `scripts/test-condominium-storage-delete-outcome.mjs`, already registered in `npm test`, now covers:

- committed delete with lost RPC response and later outbox recovery;
- partial batch acknowledgement and retry of only remaining paths;
- ambiguous Storage DELETE response followed by `info()` 404 confirmation;
- lost acknowledgement response without duplicate deletion;
- active lease and pending status;
- malformed job/claim/ack payloads and production wiring.

The existing PostgreSQL fence script applies both proposed migrations to a separate disposable PostgreSQL 17 database and verifies durable job/item creation, lost-response recovery, lease expiry/reclaim, stale-token rejection, partial acknowledgement, private-table ACLs, and the original insert/update/delete interleavings.

## Recovery boundary

Recovery is automatic when the administrator next opens or refreshes the workspace. It is bounded to one batch during hydration and up to five batches immediately after a successful delete. If the workspace is never opened again, or all authorized administrators lose access, the pending job remains durable but requires a later authorized session or an explicitly designed server-side worker. No cron, Edge Function, QA or Production environment is activated by this change.

## Safety

- Proposed forward migration only; canonical migration ledger remains frozen.
- Isolated PR branch and disposable loopback PostgreSQL test database only.
- No QA/Production access or writes; no R2/Storage calls in this audit.
- No merge, deploy, reset or manual workflow dispatch.


## Follow-up hardening from exact-head review

- Item rows now carry the current `claimed_lease_token`; acknowledgement is restricted to the exact batch claimed under that lease. A caller cannot acknowledge a different still-pending path from the same job.
- Workspace permission checks use `IS DISTINCT FROM true` so a NULL permission result fails closed.
- The client drain continues through multiple bounded batches for a targeted cleanup job instead of stopping after the first successful partial batch.
- PostgreSQL tests verify that an unclaimed path cannot be acknowledged and that a reclaimed lease cannot use the stale token.


## Current integration record

The complete change set was reconstructed on current `main` in PR #761 at commit `e1f7dba7a3986af94910c31f735bd0fc25988de2`. Exact-head CI is required before merge; no live QA/Production or Storage operations are part of this verification.
