# Temporary Supabase Storage cleanup after AI document analysis

Date: 2026-11-27

## Finding

The workspace and condominium AI upload helpers used `finally` to delete temporary Supabase Storage objects, but each deletion failure was swallowed with `.catch(() => undefined)`. A successful AI response could therefore leave private source documents in the Storage bucket with no visible warning. The analysis-only condominium flow uses this temporary upload path.

## Correction

- Centralize temporary-object cleanup in `src/lib/temporaryStorageCleanup.mjs`.
- De-duplicate paths and remove them concurrently.
- Retry transient/unknown failures once; do not retry definitive 4xx failures.
- Treat Storage 404 as already absent in `deleteWorkspaceStoredFile`.
- Preserve the Storage HTTP status on cleanup errors so retry classification is possible.
- Keep a successful AI draft and attach `cleanupWarnings` when a temporary object remains.
- Surface those warnings in the condominium AI flow and persist them in the intake warnings.
- If AI analysis itself fails and cleanup also fails, preserve the analysis error while including the exact paths and cleanup failures in the surfaced message.

Both `analyzeWorkspaceDocumentsWithAI` and `analyzeCondominiumDocumentsWithAI` use the same cleanup helper.

## Regression coverage

`scripts/test-temporary-storage-cleanup.mjs` covers successful cleanup, duplicate paths, retry after transient errors, no retry for permanent 4xx, exhausted retries, preservation of successful AI output, and reporting of cleanup failures when analysis succeeds or fails. It also verifies both AI wrappers and the user-facing intake warning. The test is registered in `npm test`.

## Safety

Only application code, tests and audit documentation are changed. No QA/Production database or Storage object is accessed or modified. No migrations, deploy, merge or reset.


## Upload rollback and confirmed deletion — 13 December 2026

### Additional failure modes addressed

A multi-file upload could leave earlier objects in Storage when a later upload failed. The currently attempted upload could also have committed even when its HTTP response was lost. A successful response with null data, or a removal response that did not identify the requested path, could previously be mistaken for success.

### Correction

- Route both workspace and condominium document uploads through `uploadTemporaryStorageFiles`.
- On failure, roll back every confirmed upload plus the currently attempted unique path.
- Treat an upload as confirmed only when the returned path exactly matches the requested path.
- Treat a deletion as confirmed only when Storage returns an array containing the exact requested path; 404 means already absent.
- Surface rollback failures with the exact residual paths; do not silently swallow them.
- Preserve the analysis result but expose cleanup warnings when temporary-file removal remains unconfirmed.

### Retry-After preservation

Supabase Storage SDK errors discard the original `Response.headers`. The fetch bridge captures `Retry-After` for DELETE requests in the BETHAG documents bucket, keyed by path, with bounded queue size and TTL. The delete wrapper consumes that metadata and passes it to the bounded cleanup retry policy. The retry helper never retries earlier than the server's instruction and stops when the delay exceeds the interactive cleanup budget.

### Runtime regressions

- `test-temporary-storage-upload-rollback.mjs`: lost upload response, partial upload rollback, null-success rejection, and explicit removal confirmation.
- `test-storage-sdk-retry-after-bridge.mjs`: real Supabase Storage SDK error conversion drops headers; the bridge restores the 500 ms Retry-After and retries exactly once.
- `test-temporary-storage-cleanup.mjs` and `test-temporary-storage-cleanup-concurrency.mjs`: bounded cleanup, warnings, retry classification and server-directed delay.

### Integration state

The complete temporary Storage chain is consolidated in the existing PR #786 candidate, based directly on current `main`. Exact-head CI remains required before closing the parent PRs. No real QA/Production Storage objects were read, uploaded, removed or modified.


## Current-main reconstruction

This audit point was reconstructed on current `main` after the Storage backup inventory integration. Exact-head CI is pending; no live Storage operation was performed.
