# 1 December 2026 — Enforce the R2 restore S3 request deadline

## Reproduction

The restore request-handler options configured a 30-minute `requestTimeout` and 30-minute `socketTimeout`, but did not set `throwOnRequestTimeout: true`.

In the AWS SDK for JavaScript v3 Node HTTP handler, an exceeded `requestTimeout` emits a warning by default; it only throws a timeout error when `throwOnRequestTimeout` is enabled. The socket timeout covers an idle connection, not a request that continues to deliver data before each idle cutoff. Consequently, the existing configuration did not enforce the advertised 30-minute request/response deadline.

The restore validation workflow also pinned `@aws-sdk/client-s3@3.800.0`, below the SDK release that introduced `throwOnRequestTimeout` support.

## Correction

- Set `throwOnRequestTimeout: true` in the shared restore S3 request-handler options.
- Align the restore validation workflow's isolated SDK pin to `@aws-sdk/client-s3@3.1178.0`, matching the backup workflow and exceeding the v3.910.0 minimum that supports hard request-timeout throwing.
- Keep the 10-second connection timeout and 30-minute socket-inactivity timeout.
- Keep the request timeout and socket timeout distinct: the former is a hard request/response deadline; the latter bounds idle socket time.
- Do not claim a whole-restore deadline; each S3 request has its own deadline.

## Runtime regression

Extended `scripts/test-storage-restore-s3-request-timeouts.mjs`, already registered exactly once in `npm test`.

The test now verifies:
- both R2 and recovery Supabase S3 clients use the shared options;
- `throwOnRequestTimeout` is exactly `true`;
- the request and socket timeouts remain 30 minutes;
- each client receives a fresh options object;
- the restore workflow pins an SDK version at least v3.910.0;
- restore and backup workflows use the same exact SDK version;
- the regression remains registered exactly once.

## Dependency and safety

- Draft stacked directly on PR #755 exact head `ab2db1b393972ca103b8f54a8902c11e6c434de1`.
- The only workflow-file change is the restore dry-run workflow's isolated SDK version pin; no workflow was dispatched.
- No R2/Supabase API calls or object writes.
- No QA/Production access or writes.
- No SQL or migration changes.
- No secrets or repository settings changes.
- No merge, deploy, reset or manual workflow dispatch.

## CI gate

The PR remains open and Draft until Build/npm test and PostgreSQL bootstrap pass on its exact final head. The real non-empty isolated R2-to-Supabase restore remains a separate pending gate.


## Workflow safety correction — 13 December 2026

The restore integrity workflow is configured for manual `workflow_dispatch` only. The previous push-to-main trigger was removed so a code merge cannot automatically initiate real R2 reads. The workflow remains dry-run-only and was not dispatched during this work.
