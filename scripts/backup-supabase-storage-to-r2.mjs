import { createSourceObjectSignatureAccumulator } from "./storage-backup-source-signature.mjs";
import { createConditionalSourceGetObjectInput, assertSourceObjectReadMatches } from "./storage-backup-source-read-consistency.mjs";
import { readBlobBodyDigest, toStreamingBody, readAndVerifyBlobBody } from "./storage-backup-blob-integrity.mjs";
import { S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { iterateStorageObjects } from "./storage-backup-list-all.mjs";
import { createBackupDiskState } from "./storage-backup-disk-state.mjs";
import { createReadStream } from "node:fs";
import { withStorageBackupClientLifecycle } from "./storage-backup-client-lifecycle.mjs";
import { fetchStorageControlPlaneWithTimeout, consumeSuccessfulControlPlaneJson } from "./storage-control-plane-request.mjs";
import { normalizeSupabaseS3Endpoint } from "./storage-restore-target-safety.mjs";
import { buildCloudflareR2Endpoint, normalizeCloudflareR2AccountId, normalizeCloudflareR2Jurisdiction } from "./storage-r2-endpoint.mjs";

const RETENTION_SECONDS = 30 * 24 * 60 * 60;
const BLOB_REFRESH_SECONDS = 25 * 24 * 60 * 60;
const SOURCE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "bethag-documents";
const DESTINATION_PREFIX = "backups/";
let currentStage = "initialization";
let backupDiskState;

function createS3RequestHandler() {
  // Explicit long timeouts avoid SDK-version default changes truncating large Storage object transfers.
  return new NodeHttpHandler({
    connectionTimeout: 10_000,
    requestTimeout: 30 * 60 * 1000,
    socketTimeout: 30 * 60 * 1000,
  });
}

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error("Missing required environment variable: " + name);
  return value.trim();
}

async function assertBucketLock(accountId, bucketName, token) {
  const baseUrl = "https://api.cloudflare.com/client/v4/accounts/" +
    encodeURIComponent(accountId) + "/r2/buckets/" + encodeURIComponent(bucketName);
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  const bucketResult = await fetchStorageControlPlaneWithTimeout(
    fetch, baseUrl, { headers }, 30_000,
    consumeSuccessfulControlPlaneJson,
  );
  const bucketResponse = bucketResult.response;
  if (!bucketResponse.ok) {
    throw new Error("Cannot read R2 bucket metadata (HTTP " + bucketResponse.status +
      "). Check the Cloudflare API token's R2 read permission and bucket/account identifiers.");
  }
  const bucketPayload = bucketResult.payload;
  if (bucketPayload?.success !== true || !bucketPayload.result?.jurisdiction) {
    throw new Error("Cloudflare did not return the R2 bucket jurisdiction; refusing to guess it.");
  }
  const jurisdiction = bucketPayload.result.jurisdiction;
  const lockHeaders = { ...headers };
  if (jurisdiction !== "default") lockHeaders["cf-r2-jurisdiction"] = jurisdiction;
  const lockResult = await fetchStorageControlPlaneWithTimeout(
    fetch, baseUrl + "/lock", { headers: lockHeaders }, 30_000,
    consumeSuccessfulControlPlaneJson,
  );
  const response = lockResult.response;
  if (!response.ok) {
    throw new Error("Cannot verify R2 Bucket Lock rules for jurisdiction '" + jurisdiction +
      "' (HTTP " + response.status + "). Check the Cloudflare API token's R2 read permission.");
  }
  const payload = lockResult.payload;
  if (payload?.success !== true) throw new Error("Cloudflare did not confirm Bucket Lock configuration");
  const rules = payload.result?.rules || [];
  const protectedRule = rules.some((rule) =>
    rule.enabled === true &&
    (rule.prefix || "") === DESTINATION_PREFIX &&
    rule.condition?.type === "Age" &&
    Number(rule.condition.maxAgeSeconds) >= RETENTION_SECONDS
  );
  if (!protectedRule) {
    throw new Error("R2 retention gate failed: enable an active Bucket Lock rule for prefix '" +
      DESTINATION_PREFIX + "' with at least 30 days (2592000 seconds). No backup was written.");
  }
  return jurisdiction;
}

async function getLifecycleRules(accountId, bucketName, token, jurisdiction) {
  const url = "https://api.cloudflare.com/client/v4/accounts/" +
    encodeURIComponent(accountId) + "/r2/buckets/" + encodeURIComponent(bucketName) + "/lifecycle";
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  if (jurisdiction !== "default") headers["cf-r2-jurisdiction"] = jurisdiction;
  const result = await fetchStorageControlPlaneWithTimeout(
    fetch, url, { headers }, 30_000,
    async (response) => ({ response, payload: await response.json().catch(() => null) }),
  );
  const response = result.response;
  const payload = result.payload;
  if (!response.ok || payload?.success !== true) {
    const apiMessage = payload?.errors?.map((item) => item.message).filter(Boolean).join("; ");
    throw new Error("Cannot read R2 lifecycle rules through Cloudflare API (HTTP " +
      response.status + (apiMessage ? ": " + apiMessage : "") +
      "). Check the Cloudflare token's R2 bucket-configuration read permission.");
  }
  return payload.result?.rules || [];
}


async function main() {
  const sourceEndpoint = normalizeSupabaseS3Endpoint(required("SUPABASE_S3_ENDPOINT"), "SUPABASE_S3_ENDPOINT");
  if (!sourceEndpoint.endsWith("/storage/v1/s3")) {
    throw new Error("SUPABASE_S3_ENDPOINT must end exactly with /storage/v1/s3");
  }
  const sourceRegion = required("SUPABASE_S3_REGION");
  const sourceAccessKey = required("SUPABASE_S3_ACCESS_KEY_ID");
  const sourceSecret = required("SUPABASE_S3_SECRET_ACCESS_KEY");
  const accountId = normalizeCloudflareR2AccountId(required("R2_ACCOUNT_ID"));
  const destinationBucket = required("R2_BUCKET");
  const destinationAccessKey = required("R2_ACCESS_KEY_ID");
  const destinationSecret = required("R2_SECRET_ACCESS_KEY");
  const cloudflareReadToken = required("CLOUDFLARE_R2_READ_TOKEN");

  currentStage = "Cloudflare bucket metadata and Bucket Lock preflight";
  const jurisdiction = normalizeCloudflareR2Jurisdiction(await assertBucketLock(accountId, destinationBucket, cloudflareReadToken));

  const source = new S3Client({
    endpoint: sourceEndpoint, region: sourceRegion, forcePathStyle: true,
    credentials: { accessKeyId: sourceAccessKey, secretAccessKey: sourceSecret },
    requestHandler: createS3RequestHandler(),
  });
  const successSummary = await withStorageBackupClientLifecycle({
    source,
    createDestination: () => new S3Client({
      endpoint: buildCloudflareR2Endpoint(accountId, jurisdiction),
      // Use the AWS SDK's virtual-hosted addressing for R2. Path-style is retained only for Supabase's S3 endpoint.
      region: "auto",
      credentials: { accessKeyId: destinationAccessKey, secretAccessKey: destinationSecret },
      requestHandler: createS3RequestHandler(),
    }),
    run: async ({ source, destination }) => {
  currentStage = "R2 destination bucket access";
  // Bucket-scoped Object Read & Write tokens explicitly allow object listing.
  // Use ListObjectsV2 as the access probe instead of HeadBucket, which is a
  // bucket-level operation and can be rejected by a bucket-scoped token.
  backupDiskState = await createBackupDiskState();
  currentStage = "R2 existing blob inventory indexing";
  backupDiskState.beginExistingBlobIndex();
  for await (const item of iterateStorageObjects(
    destination, destinationBucket, DESTINATION_PREFIX + "objects/", ListObjectsV2Command,
  )) {
    const match = item.Key?.match(/^backups\/objects\/([a-f0-9]{64})\//);
    if (!match || !item.LastModified) continue;
    const lastModifiedMs = item.LastModified instanceof Date
      ? item.LastModified.getTime()
      : new Date(item.LastModified).getTime();
    if (!Number.isSafeInteger(lastModifiedMs)) continue;
    backupDiskState.addExistingBlob(match[1], item.Key, lastModifiedMs);
  }
  backupDiskState.finishExistingBlobIndex();
  currentStage = "R2 lifecycle configuration";
  // Lifecycle is bucket configuration, not object access. Read it with the dedicated
  // Cloudflare configuration token rather than the bucket-scoped S3 object token.
  const lifecycleRules = await getLifecycleRules(accountId, destinationBucket, cloudflareReadToken, jurisdiction);
  const hasSnapshotsExpiry = lifecycleRules.some((rule) =>
    rule.enabled === true &&
    rule.conditions?.prefix === DESTINATION_PREFIX + "snapshots/" &&
    rule.deleteObjectsTransition?.condition?.type === "Age" &&
    Number(rule.deleteObjectsTransition.condition.maxAge) >= 31 * 24 * 60 * 60
  );
  const hasBlobsExpiry = lifecycleRules.some((rule) =>
    rule.enabled === true &&
    rule.conditions?.prefix === DESTINATION_PREFIX + "objects/" &&
    rule.deleteObjectsTransition?.condition?.type === "Age" &&
    Number(rule.deleteObjectsTransition.condition.maxAge) >= 60 * 24 * 60 * 60
  );
  if (!hasSnapshotsExpiry || !hasBlobsExpiry) {
    throw new Error("R2 lifecycle gate failed: require snapshots expiration >=31 days and objects expiration >=60 days. No backup was written.");
  }
  currentStage = "Supabase Storage source listing";
  const snapshotId = new Date().toISOString().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "Z");
  const now = Date.now();
  const sourceSignatureBefore = createSourceObjectSignatureAccumulator();
  let copied = 0;
  let reused = 0;

  for await (const listed of iterateStorageObjects(source, SOURCE_BUCKET, undefined, ListObjectsV2Command)) {
    sourceSignatureBefore.update(listed);
    currentStage = "Supabase object read / R2 blob write and verification";
    if (!listed.Key || listed.Key.endsWith("/")) continue;
    const result = await source.send(new GetObjectCommand(
      createConditionalSourceGetObjectInput(SOURCE_BUCKET, listed.Key, listed),
    ));
    assertSourceObjectReadMatches(listed, result, listed.Key);
    const sourceDigest = await readBlobBodyDigest(result.Body, listed.Key);
    const listedSize = Number(listed.Size);
    if (!Number.isSafeInteger(listedSize) || listedSize < 0 || sourceDigest.size !== listedSize) {
      throw new Error("Source size mismatch for object key " + JSON.stringify(listed.Key));
    }
    const sha256 = sourceDigest.sha256;
    const blobPrefix = DESTINATION_PREFIX + "objects/" + sha256 + "/";
    const recent = backupDiskState.findRecentBlob(
      sha256, now, BLOB_REFRESH_SECONDS * 1000,
    );

    let blobKey;
    if (recent) {
      blobKey = recent.Key;
      const head = await destination.send(new HeadObjectCommand({ Bucket: destinationBucket, Key: blobKey }));
      if (head.Metadata?.sha256 !== sha256 || Number(head.ContentLength) !== sourceDigest.size) {
        throw new Error("Existing R2 blob failed SHA-256/size metadata verification for " + blobKey);
      }
      const stored = await destination.send(new GetObjectCommand({ Bucket: destinationBucket, Key: blobKey }));
      await readAndVerifyBlobBody(stored.Body, sha256, sourceDigest.size, blobKey);
      reused += 1;
    } else {
      blobKey = blobPrefix + snapshotId;
      // The digest pass above consumed its source stream. Fetch a fresh stream for
      // upload so the content-addressed key is known without buffering the object.
      const uploadSource = await source.send(new GetObjectCommand(
        createConditionalSourceGetObjectInput(SOURCE_BUCKET, listed.Key, result),
      ));
      assertSourceObjectReadMatches(result, uploadSource, listed.Key);
      if (uploadSource.ContentLength !== undefined && uploadSource.ContentLength !== null &&
          Number(uploadSource.ContentLength) !== sourceDigest.size) {
        throw new Error("Source size changed between digest and upload for object key " +
          JSON.stringify(listed.Key));
      }
      const uploadBody = toStreamingBody(uploadSource.Body, listed.Key);
      await destination.send(new PutObjectCommand({
        Bucket: destinationBucket, Key: blobKey, Body: uploadBody,
        ContentLength: sourceDigest.size,
        ContentType: uploadSource.ContentType || result.ContentType || "application/octet-stream",
        Metadata: { sha256 }
      }));
      const head = await destination.send(new HeadObjectCommand({ Bucket: destinationBucket, Key: blobKey }));
      if (head.Metadata?.sha256 !== sha256 || Number(head.ContentLength) !== sourceDigest.size) {
        throw new Error("New R2 blob failed SHA-256/size metadata verification for " + blobKey);
      }
      const stored = await destination.send(new GetObjectCommand({ Bucket: destinationBucket, Key: blobKey }));
      await readAndVerifyBlobBody(stored.Body, sha256, sourceDigest.size, blobKey);
      copied += 1;
      backupDiskState.addExistingBlob(sha256, blobKey, Date.now());
    }

    await backupDiskState.appendManifestEntry({
      key: listed.Key,
      blob_key: blobKey,
      size: sourceDigest.size,
      sha256,
      etag: listed.ETag || null,
      last_modified: listed.LastModified?.toISOString?.() || null,
      content_type: result.ContentType || null,
      cache_control: result.CacheControl || null,
      content_disposition: result.ContentDisposition || null,
      content_encoding: result.ContentEncoding || null,
      content_language: result.ContentLanguage || null,
      expires: result.Expires?.toISOString?.() || null,
      metadata: result.Metadata || {}
    });
  }

  if (backupDiskState.manifestCount !== sourceSignatureBefore.count) {
    throw new Error("Storage backup manifest entry count does not match the streamed source inventory");
  }
  currentStage = "Supabase source consistency recheck";
  const sourceSignatureBeforeDigest = sourceSignatureBefore.digest();
  const sourceSignatureAfter = createSourceObjectSignatureAccumulator();
  for await (const item of iterateStorageObjects(source, SOURCE_BUCKET, undefined, ListObjectsV2Command)) {
    sourceSignatureAfter.update(item);
  }
  if (sourceSignatureBeforeDigest !== sourceSignatureAfter.digest()) {
    throw new Error("Source bucket changed (key, size, ETag, or LastModified) during backup; no snapshot manifest was written. Retry on the next scheduled run.");
  }

  currentStage = "R2 snapshot manifest disk assembly";
  const manifest = await backupDiskState.writeManifest({
    snapshotId,
    createdAt: new Date().toISOString(),
    sourceBucket: SOURCE_BUCKET,
  });
  const manifestKey = DESTINATION_PREFIX + "snapshots/" + snapshotId + ".json";
  currentStage = "R2 snapshot manifest write";
  await destination.send(new PutObjectCommand({
    Bucket: destinationBucket, Key: manifestKey, Body: createReadStream(manifest.path),
    ContentLength: manifest.size, ContentType: "application/json",
    Metadata: {
      format: "bethag-storage-backup-v1",
      sha256: manifest.sha256
    }
  }));

  currentStage = "R2 manifest read-after-write verification";
  const verified = await destination.send(new GetObjectCommand({ Bucket: destinationBucket, Key: manifestKey }));
  await readAndVerifyBlobBody(verified.Body, manifest.sha256, manifest.size, manifestKey);

      return {
        status: "PASS",
        snapshot_id: snapshotId,
        source_bucket: SOURCE_BUCKET,
        destination_bucket: destinationBucket,
        manifest_key: manifestKey,
        source_object_count: manifest.objectCount,
        blobs_uploaded: copied,
        blobs_reused: reused,
        manifest_sha256: manifest.sha256,
        retention_lock_seconds: RETENTION_SECONDS
      };
    },
  });
  console.log(JSON.stringify(successSummary, null, 2));
}

main().catch((error) => {
  const metadata = error?.$metadata || {};
  const responseHeaders = error?.$response?.headers || {};
  const safeHeaders = ["cf-ray", "x-amz-request-id", "x-amz-id-2", "server", "date"]
    .map((name) => responseHeaders[name] ? name + "=" + responseHeaders[name] : null).filter(Boolean);
  const cleanupErrors = Array.isArray(error?.storageBackupCleanupErrors)
    ? error.storageBackupCleanupErrors.map((item) => item?.name + ": " + (item?.error?.message || String(item?.error))).join("; ")
    : null;
  const details = [
    error?.name,
    error?.Code || error?.code,
    metadata.httpStatusCode ? "HTTP " + metadata.httpStatusCode : null,
    metadata.requestId ? "requestId=" + metadata.requestId : null,
    metadata.extendedRequestId ? "extendedRequestId=" + metadata.extendedRequestId : null,
    metadata.attempts ? "attempts=" + metadata.attempts : null,
    safeHeaders.join(" "),
    cleanupErrors ? "clientCleanup=" + cleanupErrors : null,
    error?.message || String(error)
  ].filter(Boolean).join(" | ");
  console.error("BETHAG Storage backup failed at [" + currentStage + "]:", details);
  process.exitCode = 1;
}).finally(async () => {
  try {
    await backupDiskState?.close();
  } catch (error) {
    console.error("BETHAG Storage backup temporary disk-state cleanup failed:", error?.message || String(error));
    process.exitCode = 1;
  }
});
