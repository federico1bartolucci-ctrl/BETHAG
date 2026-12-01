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
3. Downloads each source object, computes SHA-256, and checks the downloaded byte count against the source listing.
4. Stores content-addressed blobs under `backups/objects/<sha256>/<generation>`. A recent copy is reused; a new generation is uploaded after 25 days so objects referenced by retained snapshots are renewed before the 30-day retention window expires. After either reuse or upload, the script reads the blob body back from R2 and recomputes its SHA-256 and byte length; matching user metadata and `Content-Length` alone are not accepted as proof of byte integrity.
5. Writes a timestamped JSON manifest under `backups/snapshots/`, preserving original object keys, sizes, hashes, timestamps, content headers and user metadata.
6. Reads the manifest back from R2 and compares the bytes to verify the write.

Every source, destination and source-consistency inventory uses the shared `scripts/storage-backup-list-all.mjs` paginator with an explicit 1,000-object page size. A truncated response without a valid continuation token, a missing or repeated/cyclic token, malformed page metadata or contents, or duplicate object keys aborts the run. A partial listing is never accepted as a complete snapshot. The workflow's reviewed-code path filter includes this helper, so helper-only changes trigger the backup validation workflow after integration.

No source object is deleted or changed. The script does not call any delete API.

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

## Operational status

- Repository implementation: restore-resume candidate reconstructed on current main with the folder-marker preflight from PR #511; merge only after exact-head CI passes.
- Repository implementation: fail-closed pagination candidate reconstructed on current `main`; exact-head CI is required before integration.
- The successful 26 November empty snapshot was produced by the pre-pagination main version. No backup was executed from this candidate.
- Cloudflare bucket `bethag-storage-backups`: created, private, EU jurisdiction.
- Bucket Lock and lifecycle: configured and read by the Cloudflare preflight; exact rules are checked at every run.
- GitHub Environment `storage-backup-production`: configured with nine required secrets. Verify that `STORAGE_BACKUP_ENABLED=true` is configured as a repository-level Actions variable, not only as an Environment variable, before relying on scheduled backups.
- First successful backup: 26 November 2026; manifest write/read verification passed. `source_object_count=0`, `blobs_uploaded=0`, `blobs_reused=0` because the source bucket was empty.
- Guarded restore utility: dry-run default, source-blob SHA-256/size verification streamed to private temporary files, disk-capacity preflight, all-source verification before target writes, one-at-a-time streamed uploads, empty-target first apply, verified same-manifest resume, read-after-write checks, exact final key inventory, final re-read of every target object's SHA-256/size and preserved metadata, temporary-file cleanup, and explicit confirmation gate for writes. Resume preflight and final completion both compare preserved object metadata (`Content-Type`, `Cache-Control`, `Content-Disposition`, `Content-Encoding`, `Content-Language`, `Expires`, and user metadata); a mismatch aborts without overwriting the target.
- Restore dry-run: supported using only existing R2 backup credentials; it verifies manifest and blob integrity without contacting Supabase.
- Non-empty isolated restore drill: NOT RUN; requires a separately provisioned recovery project and four dedicated `SUPABASE_RESTORE_S3_*` secrets.
- Production and QA data/configuration: unchanged.


## Restore manifest memory audit — 30 November 2026

The restore utility now requires Node 24 and streams the selected manifest through SHA-256 verification into a temporary SQLite index. It keeps only one JSON entry and the current network chunk in memory while validating; manifest entries, staged paths and existing target-key state remain disk-backed. The index and staged files are removed on success or failure. A manifest exceeding the 4 GiB single-object safety ceiling or an individual entry exceeding the 1 MiB parser ceiling is rejected before target writes. A non-empty isolated recovery drill is still required; CI fixtures do not prove R2/Supabase interoperability or a real restore.


## Restore manifest metadata preflight — 30 November 2026

Every manifest entry is now validated before source blobs are staged or recovery-target writes begin. Optional HTTP metadata fields must be strings or null; expires must be a canonical ISO-8601 UTC timestamp or null; user metadata values must be strings and keys must be unique case-insensitively. This prevents malformed metadata from reaching a PutObject and failing only during read-after-write verification after earlier objects have already been restored.

The runtime regression proves malformed user metadata, duplicate case-insensitive keys, invalid content headers and invalid expiry values fail during manifest parsing, before any source blob read or target write. Exact-head CI is recorded in the corresponding audit PR. A real non-empty isolated recovery drill remains pending.


## Restore metadata HTTP-header preflight — 1 December 2026

Before any source staging or target write, the restore manifest parser validates every value that will be serialized as an HTTP header. Optional Content-Type, Cache-Control, Content-Disposition, Content-Encoding and Content-Language values are checked with Node's HTTP header-value validator. User metadata keys are checked as valid `x-amz-meta-*` header names and values are checked for invalid header characters. Empty-string `expires` values are rejected; the backup writer emits `null` when Expires is absent and otherwise emits canonical ISO-8601 UTC.

This prevents a malformed header in a later manifest entry from failing only when its PutObject is serialized, after earlier objects have already been restored. Runtime tests cover invalid names, CR/LF/NUL header values, all five optional HTTP metadata fields and empty Expires. A real non-empty isolated recovery drill remains pending.

## Cloudflare R2 endpoint validation

The backup and restore utilities accept only a 32-character hexadecimal Cloudflare account ID and the documented R2 jurisdiction values: `default`, `eu`, `us`, `fedramp`, or `fedramp-high`. The S3 endpoint is built by the shared `scripts/storage-r2-endpoint.mjs` helper; do not construct it by concatenating an API response into a hostname. Unknown jurisdiction values fail closed before an R2 S3 client is created.

The Supabase source endpoint used by the backup is validated by the same canonical parser used by the restore-target guard. It must be an exact HTTPS `<project-ref>.supabase.co/storage/v1/s3` URL without user-info, a non-default port, query, fragment, or additional path. This validation runs before Cloudflare metadata lookup and before any S3 client is constructed; arbitrary HTTPS hosts are rejected.


## Restore target bucket-name validation — 1 December 2026

Before any R2 staging or recovery-target access, the restore guard validates the destination bucket name against the current Supabase Storage server validator. The accepted set is 1–100 characters using the server's VALID_BUCKET_NAME character class; leading/trailing whitespace remains rejected by the restore operator guard. Do not substitute AWS's general-purpose bucket-name rules: Supabase Storage intentionally permits a different character set and length.

Reference implementation: https://github.com/supabase/storage/blob/226fd753d9d7a3f81e840e649678f3a4080eafcb/src/storage/limits.ts

The runtime regression reproduces the previous acceptance of unsupported names such as bethag#restore, rejects invalid characters and names over 100 characters, and confirms compatibility with valid Supabase names including one-character, uppercase, underscore and internal-space examples. Validation occurs before Cloudflare lookup, S3 client construction, source staging or target writes.


## Duplicate JSON property rejection — 1 December 2026

The streaming restore parser now rejects duplicate JSON object property names inside each manifest entry before calling JSON.parse. JavaScript's native parser otherwise keeps only the last occurrence, making an entry with two metadata.origin properties appear to contain one property after parsing. The pre-scan compares decoded property names, so escaped-equivalent names such as origin and its Unicode-escaped spelling are also rejected. The scan is bounded to the existing 1 MiB per-entry limit and a maximum nesting depth of 64; the manifest's top-level duplicate-property check remains unchanged.

Runtime coverage includes duplicate entry fields, exact duplicate nested metadata fields and escaped-equivalent nested metadata fields. The existing scripts/test-storage-restore-manifest-store.mjs test is already registered exactly once in npm test; no duplicate script registration was added. A real non-empty isolated R2-to-Supabase restore remains pending.


## Streaming JSON nesting bound — 1 December 2026

The manifest delimiter-isolation pass now enforces the same 64-level nested-container limit as the duplicate-property structural scan. The limit is checked before pushing each nested delimiter onto the scanner stack, so an attacker-controlled entry cannot make the isolation pass allocate a stack proportional to its full (up to 1 MiB) nesting depth before the later validator rejects it. Runtime coverage uses 100,000 nested arrays inside an entry smaller than the existing 1 MiB limit and verifies rejection during delimiter scanning. The manifest format and existing duplicate-property checks are unchanged.


## R2 restore source-size enforcement — 1 December 2026

The restore staging pipeline now compares a source response's declared ContentLength with the manifest size before consuming its body when the header is present. It also enforces the manifest-declared size incrementally in the streaming meter, before forwarding an over-limit chunk to the private staging file. This prevents a corrupt or hostile R2 object from consuming disk far beyond the capacity preflight calculated from the manifest.

Runtime coverage supplies an eight-byte manifest entry followed by an additional 1 MiB source chunk and verifies that no more than the expected eight bytes reach disk before rejection and cleanup. A second case verifies that a mismatched ContentLength is rejected before the response body is consumed. The existing staging test remains registered exactly once in npm test. No real R2, Supabase, QA or Production calls are made by these regressions.



## R2 restore target verification byte ceiling — 1 December 2026

Existing-target preflight, read-after-write verification and final target inventory verification now compare any available S3 ContentLength with the manifest entry before consuming the response body. Their streaming SHA-256 reader also enforces the manifest-declared byte ceiling incrementally, so a target object that is larger than the selected snapshot is rejected as soon as the next chunk would exceed the expected size. This applies even when the response omits ContentLength.

The bound prevents an unexpectedly large or corrupted target object from being fully downloaded and hashed before the restore discovers that its size cannot match the selected manifest. The same reader remains streaming and does not buffer the complete object in memory.

Runtime coverage checks early ContentLength rejection, early termination of oversized streams, read-after-write verification, final inventory verification and invalid byte limits. The test uses local fake S3 clients and streams only; it does not contact R2, Supabase, QA or Production. A real non-empty isolated R2-to-Supabase restore remains a separate pending gate.
