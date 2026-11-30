# Storage backup S3 client cleanup on failure

Date: 2026-11-30

## Finding

The backup entry point created the Supabase source and Cloudflare R2 destination `S3Client` instances, but called `destroy()` only at the successful end of `main()`. Any failure after client construction—such as an R2 listing error, lifecycle preflight failure, source read error, upload error, integrity mismatch, source-consistency failure, or manifest verification error—bypassed both destroy calls.

This left the SDK request handlers and their sockets/agents without explicit cleanup on error paths. The workflow would report the original failure, but the script did not guarantee prompt release of both client resources.

## Reproduction

The runtime regression exercises the lifecycle manager with fake clients:

- Successful backup callback: destination and source clients are destroyed exactly once.
- Backup callback throws: both clients are still destroyed and the original error is preserved.
- Destination-client construction throws: the already-created source client is destroyed.
- Both destroy methods throw during a primary operation failure: both cleanup attempts run, and the original operation error remains the thrown error with cleanup failures attached.
- Cleanup throws after a successful operation: both clients are attempted and the run rejects with an `AggregateError`.

The previous script's direct end-of-success `source.destroy()` / `destination.destroy()` calls are also asserted absent, and the lifecycle wrapper's source/destination factories and operation callback are asserted wired into the backup entry point.

## Correction

- Add `withStorageBackupClientLifecycle()` to own the source and destination clients.
- Create the destination client inside the managed scope, so a constructor failure still releases the already-created source client.
- Run the complete listing, lifecycle checks, object processing, source recheck and manifest verification inside the managed callback.
- Destroy destination then source from `finally`, attempting both even if one cleanup throws.
- Preserve the primary backup error; attach cleanup errors when possible. If the backup succeeds but cleanup fails, fail the run with an `AggregateError`.
- Register the runtime regression exactly once in `npm test`.
- Document the lifecycle guarantee in `docs/STORAGE_BACKUP_R2.md`.

## Scope and safety

- Isolated branch from current `main` SHA `43cce7a09de8e9cc535f2fdb82b9bc12dbebe064`.
- No R2 API calls or object writes.
- No Supabase QA/Production access or writes.
- No SQL or migration changes.
- No workflow definition or dispatch changes.
- No main modification, merge, deploy or reset.
