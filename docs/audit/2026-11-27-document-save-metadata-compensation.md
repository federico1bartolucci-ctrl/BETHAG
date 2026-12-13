# Document save: verify metadata persistence and compensate Storage

Date: 2026-12-13

## Finding

The Documenti form uploaded a selected file to Supabase Storage, then updated only React state. The generic background synchronization persisted the `documents` row later, after a debounce. A failed metadata write could leave the form appearing successful while the document disappeared after refresh and an uploaded object remained unreferenced. Replacing a document could also leave the previous object behind.

## Correction

- Persist the document row explicitly before updating in-memory state.
- Serialize the explicit write through the existing backend synchronization queue.
- Read the row back and verify workspace/legacy identity, condominium, title, category, publication status, Storage path and JSON payload.
- If the write response is lost but read-back confirms the exact row, treat it as committed.
- If read-back fails or is inconsistent, classify persistence as uncertain and retain the new object; deleting it could break a row that may already reference it.
- On definitive metadata failure, remove the newly uploaded object. If compensation fails, report its exact path.
- After confirmed replacement, remove the previous object; report cleanup failure as a warning without undoing the committed row.
- Update the background-sync snapshot after explicit persistence to avoid replaying the same write.

The upload path uses the current `uploadTemporaryStorageFiles()` / `deleteWorkspaceStoredFile()` implementation already present on `main`; the superseded `documentStorageUpload.js` path is not reintroduced.

## Regression

`scripts/test-document-save-storage-compensation.mjs` covers confirmed read-back, lost response after commit, definitive rejection, uncertain persistence, new-file compensation, retention under uncertainty, old-file cleanup ordering, cleanup warnings and wiring from the Documenti form to the explicit backend save.

## Integration and safety

This work is reconstructed directly on current `main` after PR #692. No schema or migration changes. No QA/Production access or writes, no live Storage/R2 operations, no deployment or reset.
