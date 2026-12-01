# 1 December 2026 — Bound R2 restore source bytes by manifest size

## Reproduction

The disk-backed restore staging path preflights available temporary disk using the total size recorded in the manifest. However, the streaming meter previously rejected a source blob only after the entire response had been written to a private staging file and its final byte count compared with the manifest.

A corrupt or compromised R2 object could therefore declare a small manifest size but stream substantially more data. The staging disk check would reserve only the smaller manifest total, while the pipeline could write the oversized body before detecting the mismatch. The existing corruption test used a seven-byte payload against a one-MiB manifest entry and did not verify early termination or the amount written to disk.

## Correction

- Reject a present, malformed or mismatched S3 ContentLength before consuming the response body.
- Enforce size <= item.size inside the streaming transform, before forwarding each chunk to the staging file.
- Retain the final exact size and SHA-256 checks after the stream completes.
- Preserve sequential staging, private file permissions, cleanup retries and the no-target-write-before-all-staging invariant.

## Runtime regression

Extended scripts/test-storage-restore-staging.mjs, already registered exactly once in npm test.

- An eight-byte manifest entry receives an eight-byte valid prefix followed by an additional one-MiB chunk. The test inspects the staging file during cleanup and asserts that no more than eight bytes were written.
- A mismatched ContentLength is rejected before the response body iterator is consumed.
- Both failure paths assert that the temporary staging directory is removed.

## Safety

- Isolated branch based on PR #751 exact head ee2721737601f5f75eb01319fc3bd7d06320dcb0.
- No R2/Supabase API calls or object writes.
- No QA/Production access.
- No SQL or migration changes.
- No secrets or repository settings changes.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required.
- A real non-empty isolated R2-to-Supabase restore remains pending.