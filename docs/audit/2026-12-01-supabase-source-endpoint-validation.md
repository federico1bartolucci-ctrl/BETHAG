# 1 December 2026 — Supabase Storage source endpoint validation

## Audit finding

The R2 backup script used a generic `safeEndpoint()` helper that required HTTPS but accepted any hostname. A value such as `https://attacker.example/storage/v1/s3` passed the HTTPS check and the later suffix check. The backup then configured its authenticated S3 client with that endpoint and the Supabase Storage access key/secret.

The restore path already had a stricter canonical Supabase endpoint parser, but the backup path did not reuse it. This created inconsistent trust boundaries and allowed a malformed or compromised endpoint setting to direct authenticated Storage requests to a non-Supabase host.

## Reproduction

The previous guard:

- accepted `https://attacker.example/storage/v1/s3`;
- accepted its `/storage/v1/s3` suffix;
- returned the attacker-controlled hostname unchanged.

The runtime regression preserves this reproduction and verifies that the shared parser rejects the same input.

## Correction

- Export `normalizeSupabaseS3Endpoint()` from `scripts/storage-restore-target-safety.mjs`.
- Reuse the restore path's canonical HTTPS `<project-ref>.supabase.co/storage/v1/s3` parser in the backup script.
- Reject user-info, ports, query strings, fragments, non-canonical paths and non-Supabase hosts.
- Remove the backup-only HTTPS/suffix validator.
- Validate the source endpoint before Cloudflare control-plane requests and before constructing any S3 client.

## Runtime regression

Added `scripts/test-storage-backup-source-endpoint-safety.mjs` and registered it exactly once in `npm test`.

Coverage includes the previous attacker-host acceptance, a valid canonical Supabase endpoint, malformed/non-Supabase endpoints, user-info, port, query, fragment, path mismatch, and production wiring order.

The test uses URL parsing and local fixtures only. It makes no Supabase, Cloudflare or R2 calls.

## Dependency and safety

- Draft stacked on PR #747 exact head `eae3d4f334c4809b54d83cdfac76253ad2356b04`.
- PR #734 also modifies the backup entry point for control-plane deadlines. Reconcile both changes on one candidate tree before integration; preserve the endpoint guard and the timeout protections.
- No SQL or migration changes.
- No QA/Production API calls or writes.
- No Cloudflare/R2 calls or object writes.
- No secrets or repository settings changed.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required before closure.
- Real non-empty isolated restore remains a separate pending gate.
