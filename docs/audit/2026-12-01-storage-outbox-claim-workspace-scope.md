# Storage cleanup claim workspace-boundary validation — 2026-12-01

## Finding

The durable Storage cleanup client parsed the claim returned by
`claim_condominium_storage_cleanup` but validated only that each path was a
non-empty string. It did not bind the returned paths to the workspace passed to
the drain operation.

The enqueue RPC validates paths before persisting them. That protects the
normal database path, but the client still trusted the claim response without
re-checking the same tenant boundary. A malformed or corrupted outbox row or
claim response could therefore cause a cleanup started for workspace A to pass
a workspace B path to the Storage delete API.

## Reproduction

The runtime regression supplies a valid-looking claim envelope with one path
from another workspace, plus prefix-lookalike, dot-segment and backslash
variants. Before this correction, the claim parser accepted these non-empty
strings and the drain proceeded to the Storage removal callback.

## Correction

- Require the active workspace ID when parsing a claimed batch.
- Trim and normalize every path before validating it.
- Reuse the existing workspace-prefix and unsafe-segment predicate.
- Reject out-of-workspace, prefix-lookalike, dot-segment and backslash paths
  before invoking Storage.
- Reject duplicates after normalization, avoiding a later duplicate-path
  acknowledgement failure.

The SQL outbox validation and lease/acknowledgement protocol are unchanged.

## Runtime regression

The existing `scripts/test-condominium-storage-delete-outcome.mjs` is already
part of `npm test`. Four out-of-scope/unsafe path cases and one duplicate-
after-normalization case assert that the job remains pending with
`outbox_claim_failed` and that the Storage removal callback is never invoked.

## Scope and safety

- Reconstructed directly on current `main` in PR #762 after PR #761 was merged.
- Only the client claim parser, its existing runtime test, and this audit note
  are changed.
- No SQL or canonical migration changes.
- No QA/Production, R2, live Storage, Supabase data, or secrets are accessed or
  modified.
- No deploy, reset, or manual workflow dispatch.
- Exact-head Build/PostgreSQL CI remains the certification gate.
