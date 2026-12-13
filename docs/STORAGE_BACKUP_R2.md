# BETHAG Storage backup — Cloudflare R2

Status: **Storage backup workflow completed a successful manifest write/read verification on 26 November 2026. Source bucket inventory was empty (0 objects). Guarded restore utility supports verified resume after an interrupted apply; an isolated non-empty restore drill remains pending.**

## Safety boundary

- Source: Supabase Storage bucket `bethag-documents` in Production, read-only through dedicated Supabase S3 access keys.
- Destination: a dedicated private Cloudflare R2 bucket, preferably created with EU jurisdiction.
- No database writes, migrations, Edge Function deployments, QA changes, or Production application changes are part of this backup.
- The workflow does not create or delete an R2 bucket and does not change bucket configuration.
- No paid service or resource is activated by this repository change. Obtain and review the Cloudflare quote/current pricing before creating the bucket or credentials.
- Do not add secrets to Git. Configure them only as GitHub Environment secrets in `storage-backup-production`.

## Backup design

The scheduled workflow runs every six hours and can also be manually dispatched from `main`. It is serialized and uses a protected GitHub Environment named `storage-backup-production`.

The script:
1. Reads the Supabase bucket through its S3-compatible endpoint.
2. Requires a Cloudflare API read token and verifies an enabled R2 Bucket Lock rule for prefix `backups/` with at least 2,592,000 seconds (30 days) of retention. If this gate is absent, it fails before writing any object.
3. Streams each source object through an incremental SHA-256 and byte counter, then checks the measured byte count against the source listing. The complete object is never materialized in a Buffer.
4. Stores content-addressed blobs under `backups/objects/<sha256>/<generation>`. A recent copy is reused; a new generation is uploaded after 25 days so objects referenced by retained snapshots are renewed before the 30-day retention window expires. For a new blob, the source is fetched again and its second response body is streamed directly to R2 with the byte length verified during the digest pass; both GETs are conditional with `If-Match` (or an explicit `VersionId` when supplied), and the returned ETag, VersionId, LastModified and Content-Length are checked before the second stream can be uploaded. If neither a strong ETag nor a VersionId is available, the backup fails closed; `LastModified` alone is not treated as a strong identity validator. A same-size replacement between the digest and upload reads therefore fails before a content-addressed blob is written. This avoids buffering the full object while retaining a known `Content-Length`. After either reuse or upload, the script streams the blob body back from R2 and recomputes its SHA-256 and byte length; matching user metadata and `Content-Length` alone are not accepted as proof of byte integrity.
5. Writes a timestamped JSON manifest under backups/snapshots/, preserving original object keys, sizes, hashes, timestamps, content headers and user metadata. Manifest entries are spooled to a temporary JSONL file and assembled into a temporary JSON file on runner disk; the final file is streamed to R2 with a measured Content-Length.
6. Reads the manifest back from R2 as a stream and verifies its byte count and SHA-256 without materializing the full manifest in memory.

Every source, destination and source-consistency inventory uses iterateStorageObjects() in scripts/storage-backup-list-all.mjs, yielding one provider page at a time with an explicit 1,000-object page size and a 10,000-page ceiling. It validates optional KeyCount against Contents, rejects oversized pages, and retains only the current page, a bounded continuation-token set and the previous key; duplicate or out-of-order keys, a truncated response without a valid continuation token, repeated/cyclic tokens, or malformed page metadata/contents abort the run. listAllStorageObjects() remains only as an array compatibility wrapper for bounded fixtures; the production backup does not call it. The workflow path filter includes the streaming paginator, disk-state helper and incremental source-signature helper.

The source-object digest pass and R2 blob read-back are streamed in bounded chunks. The existing R2 blob inventory is indexed in a temporary SQLite database with an 8 MiB page cache, and manifest entries are spooled as JSONL; neither inventory nor manifest entries are retained in JavaScript arrays. The final manifest is assembled and uploaded as a disk-backed stream, then read back and SHA-256 verified as a stream. Temporary database and manifest files are removed on success or failure. Source and destination S3 clients are destroyed on success, operation failure and destination-client construction failure, with cleanup errors retained alongside the primary failure. Node 24 is required for the built-in node:sqlite module, matching repository CI and the backup workflow. The single-PUT manifest is fail-closed at 4 GiB; larger manifests require a separately reviewed multipart-manifest implementation. A new blob requires a second source GET after its digest is known, then uploads that stream with the measured Content-Length. This change bounds heap usage but does not add multipart upload support for source blobs; objects beyond the S3-compatible provider's single-PUT limit still require a separate multipart implementation. No source object is deleted or changed. The script does not call any delete API.

## Dependency security and transfer timeouts

The workflow pins `@aws-sdk/client-s3@3.1178.0`. Build CI installs that exact SDK in a temporary isolated package tree, runs `npm audit --json`, and blocks high or critical advisories; the protected backup workflow repeats the same audit before credential validation or Storage access. Both S3 clients use an explicit `NodeHttpHandler` with a 10-second connection timeout and 30-minute request/socket timeouts, so SDK default timeout changes cannot silently truncate large Storage transfers. The isolated audit does not alter the repository lockfile.

## Retention configuration required in Cloudflare

Before the first scheduled run, create the R2 bucket manually and configure:
- Bucket jurisdiction: EU, if available for the account.
- Public access: disabled.
- Bucket Lock rule: prefix `backups/`, type `Age`, at least 2,592,000 seconds.
- Lifecycle rule for `backups/snapshots/`: expire after 31 days.
- Lifecycle rule for `backups/objects/`: expire after 60 days.
- The backup script verifies both lifecycle rules and the Bucket Lock rule through the dedicated Cloudflare read token before uploading; if any gate is missing, it exits without writing a backup.
- The workflow first reads the bucket metadata and obtains the authoritative `jurisdiction` field. It then queries Bucket Lock with that exact jurisdiction header (omitting the header for `default`). Bucket location labels such as `EEUR` are not used as jurisdiction values. The same value selects the S3 endpoint: the standard account endpoint for `default`, or `https://<ACCOUNT_ID>.<jurisdiction>.r2.cloudflarestorage.com` for jurisdiction-scoped buckets (for example, `eu`).
- Abort incomplete multipart uploads after 1 day, if multipart uploads are enabled.

Bucket Lock is a minimum retention guard, not a deletion schedule. Lifecycle expiration is a separate configuration. The longer 60-day blob lifecycle gives manifests up to 30 days to reference a blob and leaves a safety margin. R2's S3-compatible Object Lock API is not supported; this design uses Cloudflare's separate Bucket Lock configuration API and verifies the configured rule before each backup. Confirm Cloudflare's current pricing and feature availability before applying these settings.

## GitHub Environment secrets

Create Environment `storage-backup-production` and add these secrets. Keep the activation switch separate from the protected Environment: add the **repository-level Actions variable** `STORAGE_BACKUP_ENABLED=true` under Settings → Secrets and variables → Actions → Variables only after the bucket, retention/lifecycle rules, credentials, and recurring cost have been reviewed and explicitly approved. Do not store this switch as an Environment variable. The workflow evaluates the repository-level variable in the job condition before the job references `storage-backup-production`; when it is absent or not exactly `true`, the job is skipped before Environment protection rules or approval are entered. The Environment remains responsible for protecting and supplying backup credentials only.

| Secret | Value |
| --- | --- |
| `SUPABASE_S3_ENDPOINT` | `https://<production-project-ref>.supabase.co/storage/v1/s3` |
| `SUPABASE_S3_REGION` | `eu-central-1` (verified from Supabase Production project metadata) |
| `SUPABASE_S3_ACCESS_KEY_ID` | Dedicated Supabase Storage S3 access key |
| `SUPABASE_S3_SECRET_ACCESS_KEY` | Matching Supabase Storage S3 secret |
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_BUCKET` | Dedicated R2 bucket name |
| `R2_ACCESS_KEY_ID` | R2 S3 token access key, scoped to this bucket |
| `R2_SECRET_ACCESS_KEY` | Matching R2 S3 token secret |
| `CLOUDFLARE_R2_READ_TOKEN` | Cloudflare API token with read-only R2 bucket/lock configuration permission |

Do not use Supabase `service_role` or publishable keys. Supabase S3 access keys are privileged Storage credentials: use a dedicated key, keep it only in the protected GitHub Environment, and rotate it if exposed.

## Cost control

Published R2 Standard rates (checked 25 November 2026): $0.015/GB-month; Class A $4.50/million requests; Class B $0.36/million requests; internet egress is free. Monthly Standard free allowance: 10 GB-month, 1 million Class A requests, and 10 million Class B requests. These allowances are account-wide and may already be consumed by other R2 usage. Above the free allowance, each additional GB-month is about $0.015/month (for example, 100 GB total with the full 10 GB allowance unused is about $1.35/month for storage, before request charges). The current Supabase Production and QA inventory contains zero Storage objects, so the initial snapshot is expected to be a small manifest only and likely remain within the free allowance if the Cloudflare account has unused quota. This is not a guaranteed quote: check the Cloudflare account's actual usage and billing before activation. The workflow itself does not create a bucket, enable billing, or purchase a plan. Do not proceed if the expected recurring cost has not been approved.

The current Production and QA inventory query returned zero objects in `bethag-documents`; this means the initial backup is expected to contain an empty manifest, but the workflow must still validate the source and destination when configured.

## Guarded restore utility

`--apply` additionally requires `SUPABASE_QA_S3_ENDPOINT` to identify the actual QA project endpoint. Supply this endpoint value from the protected operator configuration; it is not a QA credential and the restore utility does not contact QA. If the QA endpoint is unavailable or matches the Production endpoint, the apply path refuses to start. Dry-run does not require this value because it never constructs or contacts a Supabase target client.


`scripts/restore-supabase-storage-from-r2.mjs` implements a fail-closed restore flow.

Safety properties:
- Dry-run is the only non-writing mode. The command requires an explicit `--dry-run` or `--apply` choice.
- The manifest must be under `backups/snapshots/`, match `bethag-storage-backup/v1`, and carry a valid lowercase SHA-256 digest in its R2 object metadata. The restore reader streams the manifest body, hashes the exact bytes, parses one object entry at a time, and stores the validated index in a temporary SQLite database; it does not materialize the complete manifest or its object array in JavaScript memory. Manifest keys, duplicate entries, blob-key/hash relationships and object_count are validated before any source blob read. Node 24 is required for the built-in node:sqlite module.
- Manifest entries, staged-file paths, expected target keys and resumed target keys are held in a disk-backed SQLite index with an 8 MiB page cache; source objects and target listings are iterated one at a time. Every referenced blob is streamed from R2 to a private temporary file while SHA-256 and byte length are computed. All source blobs are staged and verified before any target write, preserving the all-source preflight without retaining the entire snapshot's metadata or payloads in JavaScript arrays. Staged files are then uploaded one at a time as streams; the tool checks temporary disk capacity against the manifest's total size. Staging-directory removal uses bounded retries for transient filesystem errors; a failed cleanup is surfaced (and combined with the original staging error when both fail) rather than silently swallowed. The cleanup handle remains retryable until removal actually succeeds, and the command cannot print a successful restore result while staged files remain.
- On the first apply, the target bucket must be empty. If an earlier apply was interrupted, the utility may resume only when every existing target key belongs to the selected manifest and the stored bytes match that manifest entry's size and SHA-256.
- Existing matching objects are skipped; only missing objects are written. Every new write is read back and verified by streaming SHA-256/byte counting and preserved metadata, without materializing the complete target object in memory. A final paginated inventory must match the manifest's key set exactly, then re-read every target object and stream its bytes through SHA-256/byte counting while checking preserved metadata. Resume preflight, read-after-write and final completion therefore use memory bounded by stream chunks rather than by the largest target object. This catches same-key byte or metadata changes that occur after the initial resume preflight or an individual PUT read-after-write check.
- Folder markers and any other unexpected target keys are rejected. Malformed, truncated, repeated-token, duplicate-key, or inconsistent pagination responses fail closed.
- The utility never deletes or overwrites existing objects. A same-key object with mismatched bytes, an unknown key, or a folder marker requires operator investigation and a separately prepared empty recovery bucket.
- After an interrupted apply, rerun the exact same manifest against the same recovery target. Do not switch manifests or run two restores concurrently against one target bucket.
- `--apply` additionally requires `RESTORE_CONFIRM_TARGET` to equal the exact target bucket name.
- The target uses a separate set of `SUPABASE_RESTORE_S3_*` credentials and endpoint. For `--apply`, `SUPABASE_QA_S3_ENDPOINT` is also mandatory as a read-only exclusion guard: the recovery project host must differ from both the Production source endpoint (`SUPABASE_S3_ENDPOINT`) and the QA endpoint. Missing, malformed, or duplicate Production/QA/recovery project identities fail before the Cloudflare lookup or any S3 client is constructed. Endpoint values must be exact HTTPS `<project-ref>.supabase.co/storage/v1/s3` URLs without credentials, ports, query strings or fragments. The QA endpoint is compared locally only; no QA credentials, API calls or writes are used. The original `bethag-documents` bucket is explicitly forbidden.
- The tool does not create buckets, alter policies, restore database rows, or change Production/QA configuration.

Dry-run example (requires only the existing R2 backup secrets; no Supabase recovery project or recovery credentials are contacted):

```sh
node scripts/restore-supabase-storage-from-r2.mjs --dry-run --manifest-key backups/snapshots/<snapshot-id>.json --target-bucket <empty-recovery-bucket>
```

Guarded apply example, only after a separate recovery bucket has been created and reviewed:

```sh
SUPABASE_QA_S3_ENDPOINT=https://<qa-project-ref>.supabase.co/storage/v1/s3 \
SUPABASE_RESTORE_S3_ENDPOINT=https://<recovery-project-ref>.supabase.co/storage/v1/s3 \
RESTORE_CONFIRM_TARGET=<empty-recovery-bucket> node scripts/restore-supabase-storage-from-r2.mjs --apply --manifest-key backups/snapshots/<snapshot-id>.json --target-bucket <empty-recovery-bucket>
```

If an apply fails after writing some objects, do not delete or manually alter the target. First inspect the failure. If the existing target objects are a byte-for-byte subset of the same selected manifest, rerun the exact same command to resume. If any key is unexpected or its bytes differ, the utility refuses to continue.

Never use the original Production project, `bethag-documents`, or shared QA as the target for a restore drill. Configure `SUPABASE_RESTORE_S3_ENDPOINT`, `SUPABASE_RESTORE_S3_REGION`, `SUPABASE_RESTORE_S3_ACCESS_KEY_ID`, and `SUPABASE_RESTORE_S3_SECRET_ACCESS_KEY` only for a separately provisioned recovery project. Recreate or validate bucket metadata and RLS policies separately. A successful dry-run proves manifest structure and blob integrity only. It deliberately does not contact or verify the target bucket; target emptiness is checked only in `--apply` mode immediately before writes. A dry-run does not prove that an upload or application-level recovery has succeeded.

The first successful snapshot on 26 November 2026 contains zero objects because the Production bucket `bethag-documents` was verified empty. Consequently, the current manifest can exercise validation and empty-target preflight only; it cannot demonstrate restoration of real file bytes. A representative non-empty isolated drill remains required before marking Storage disaster recovery fully tested.

Restore request lifecycle hardening — 13 December 2026: the Cloudflare jurisdiction lookup is bounded to 30 seconds; both R2 and optional recovery Supabase S3 clients use a 10-second connection timeout and 30-minute request/socket deadlines. Client destruction is attempted on every exit path, and a successful result is not emitted if cleanup fails. The integrity-validation workflow is manual-only; it does not read R2 automatically on pushes.

## Operational status

- Restore implementation: disk-backed manifest, streaming staging, metadata verification and final target re-verification from PR #743 integrated into `main` on 13 December 2026; exact-head Build, PostgreSQL and baseline-safety checks passed.
- Backup implementation: bounded-memory backup candidate is consolidated in PR #742, directly based on current `main`; endpoint and control-plane deadline hardening is included there and exact-head CI is pending.
- Additional restore hardening (metadata parser, endpoint/target safety, request timeouts and client lifecycle) is consolidated in PR #744, stacked on the backup candidate #742; exact-head CI is pending. A non-empty isolated restore drill is still outstanding.
- The successful 26 November empty snapshot was produced by the pre-pagination main version. No backup was executed from this candidate.
- Cloudflare bucket `bethag-storage-backups`: created, private, EU jurisdiction.
- Bucket Lock and lifecycle: configured and read by the Cloudflare preflight; exact rules are checked at every run.
- GitHub Environment `storage-backup-production`: configured with nine required secrets. Verify that `STORAGE_BACKUP_ENABLED=true` is configured as a repository-level Actions variable, not only as an Environment variable, before relying on scheduled backups.
- First successful backup: 26 November 2026; manifest write/read verification passed. `source_object_count=0`, `blobs_uploaded=0`, `blobs_reused=0` because the source bucket was empty.
- Guarded restore utility: dry-run default, source-blob SHA-256/size verification, empty-target first apply, verified same-manifest resume, read-after-write checks, exact final key inventory, and explicit confirmation gate for writes.
- Restore dry-run: supported using only existing R2 backup credentials; it verifies manifest and blob integrity without contacting Supabase.
- Non-empty isolated restore drill: NOT RUN; requires a separately provisioned recovery project and four dedicated `SUPABASE_RESTORE_S3_*` secrets.
- Production and QA data/configuration: unchanged.


## Backup endpoint and control-plane preflight — 13 December 2026

Before any S3 client is constructed, the backup validates SUPABASE_S3_ENDPOINT as an exact HTTPS Supabase project endpoint ending in /storage/v1/s3. The Cloudflare account ID must be exactly 32 hexadecimal characters; the bucket jurisdiction must be one of the documented allowlisted values and is validated before it is used in the R2 hostname.

Cloudflare bucket metadata, Bucket Lock and lifecycle preflights share a 30-second deadline covering both response headers and body consumption. Non-2xx metadata/lock responses preserve the HTTP status, cancel unread response bodies, and fail closed. No backup object is written until all preflight gates pass.

Runtime coverage includes the canonical source endpoint guard, R2 account/jurisdiction host validation, stalled request/body cancellation, and cleanup of unread non-2xx control-plane response bodies. The checks use injected fetch implementations and do not call Cloudflare or Supabase.


## Restore manifest memory audit — 30 November 2026

The restore utility now requires Node 24 and streams the selected manifest through SHA-256 verification into a temporary SQLite index. It keeps only one JSON entry and the current network chunk in memory while validating; manifest entries, staged paths and existing target-key state remain disk-backed. The index and staged files are removed on success or failure. A manifest exceeding the 4 GiB single-object safety ceiling or an individual entry exceeding the 1 MiB parser ceiling is rejected before target writes. A non-empty isolated recovery drill is still required; CI fixtures do not prove R2/Supabase interoperability or a real restore.
