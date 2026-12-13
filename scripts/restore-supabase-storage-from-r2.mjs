import {
  S3Client, GetObjectCommand, ListObjectsV2Command, PutObjectCommand
} from "@aws-sdk/client-s3";
import {
  inspectExistingRestoreTarget,
  restoreMissingObjects,
  assertRestoreTargetComplete,
  readBodyDigest,
} from "./storage-restore-target-inventory.mjs";
import { readStagedRestoreObjects, stageVerifiedRestoreObjects } from "./storage-restore-staging.mjs";
import { createRestoreManifestStore } from "./storage-restore-manifest-store.mjs";

const SOURCE_PREFIX = "backups/snapshots/";
const OBJECT_PREFIX = "backups/objects/";
let stage = "initialization";

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error("Missing required environment variable: " + name);
  return value.trim();
}

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function endpoint(value, label) {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error(label + " must use HTTPS");
  return url.toString().replace(/\/$/, "");
}

async function readManifest(client, bucket, key) {
  stage = "R2 manifest streaming read and disk-backed validation";
  const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return createRestoreManifestStore({ body: response.Body, metadata: response.Metadata });
}
async function main() {
  const apply = hasFlag("--apply");
  if (hasFlag("--dry-run") && apply) throw new Error("Choose either --dry-run or --apply, not both");
  if (!apply && !hasFlag("--dry-run")) {
    throw new Error("Safe default is dry-run; pass --dry-run explicitly to validate or --apply for a guarded restore");
  }

  const manifestKey = arg("--manifest-key");
  const targetBucket = arg("--target-bucket");
  if (!manifestKey || !manifestKey.startsWith(SOURCE_PREFIX) || !manifestKey.endsWith(".json")) {
    throw new Error("--manifest-key must identify a JSON snapshot under " + SOURCE_PREFIX);
  }
  if (!targetBucket) throw new Error("--target-bucket is required");
  const sourceBucket = required("R2_BUCKET");
  if (targetBucket === sourceBucket) throw new Error("Restore target must not be the R2 backup bucket");
  if (apply && process.env.RESTORE_CONFIRM_TARGET !== targetBucket) {
    throw new Error("For --apply, set RESTORE_CONFIRM_TARGET to exactly the target bucket name");
  }
  const accountId = required("R2_ACCOUNT_ID");
  const r2AccessKey = required("R2_ACCESS_KEY_ID");
  const r2Secret = required("R2_SECRET_ACCESS_KEY");
  const cloudflareToken = required("CLOUDFLARE_R2_READ_TOKEN");
  let recoveryEndpoint;
  if (apply) {
    const sourceSupabaseEndpoint = endpoint(required("SUPABASE_S3_ENDPOINT"), "SUPABASE_S3_ENDPOINT");
    recoveryEndpoint = endpoint(required("SUPABASE_RESTORE_S3_ENDPOINT"), "SUPABASE_RESTORE_S3_ENDPOINT");
    if (!sourceSupabaseEndpoint.endsWith("/storage/v1/s3") ||
        !recoveryEndpoint.endsWith("/storage/v1/s3")) {
      throw new Error("Supabase S3 endpoints must end exactly with /storage/v1/s3");
    }
    if (new URL(sourceSupabaseEndpoint).host === new URL(recoveryEndpoint).host) {
      throw new Error("Recovery endpoint must belong to a separate Supabase project; Production/QA restore is forbidden");
    }
    if (targetBucket === (process.env.SUPABASE_STORAGE_BUCKET || "bethag-documents")) {
      throw new Error("Restore target must not be the original Supabase Storage bucket");
    }
  }

  stage = "R2 bucket jurisdiction lookup";
  const metadataUrl = "https://api.cloudflare.com/client/v4/accounts/" +
    encodeURIComponent(accountId) + "/r2/buckets/" + encodeURIComponent(sourceBucket);
  const metadataResponse = await fetch(metadataUrl, {
    headers: { Authorization: "Bearer " + cloudflareToken, Accept: "application/json" }
  });
  const metadata = await metadataResponse.json().catch(() => null);
  if (!metadataResponse.ok || metadata?.success !== true || !metadata.result?.jurisdiction) {
    throw new Error("Unable to verify R2 bucket jurisdiction; refusing to guess endpoint");
  }
  const jurisdiction = metadata.result.jurisdiction;
  const r2 = new S3Client({
    endpoint: "https://" + accountId + (jurisdiction === "default" ? "" : "." + jurisdiction) + ".r2.cloudflarestorage.com",
    region: "auto",
    credentials: { accessKeyId: r2AccessKey, secretAccessKey: r2Secret }
  });
  const supabase = apply ? new S3Client({
    endpoint: recoveryEndpoint,
    region: required("SUPABASE_RESTORE_S3_REGION"),
    forcePathStyle: true,
    credentials: {
      accessKeyId: required("SUPABASE_RESTORE_S3_ACCESS_KEY_ID"),
      secretAccessKey: required("SUPABASE_RESTORE_S3_SECRET_ACCESS_KEY")
    }
  }) : undefined;

  let manifestStore;
  try {
    manifestStore = await readManifest(r2, sourceBucket, manifestKey);
    stage = "R2 source blob integrity verification and private disk staging";
    const staged = await stageVerifiedRestoreObjects({
      client: r2, bucket: sourceBucket, GetObjectCommand, manifestStore,
    });
    let output;
    try {
      let restoreStats = { written: 0, resumed: 0, targetWasEmpty: null };
      if (apply) {
        stage = "Supabase restore target inventory and partial-restore verification";
        const { existingKeys, existingCount } = await inspectExistingRestoreTarget({
          client: supabase, bucket: targetBucket, ListObjectsV2Command, GetObjectCommand,
          manifestStore, readBodyDigest,
        });
        const targetWasEmpty = existingCount === 0;

        stage = "Supabase missing object restore writes and read-after-write verification";
        const writeStats = await restoreMissingObjects({
          client: supabase, bucket: targetBucket,
          verifiedObjects: readStagedRestoreObjects(manifestStore), existingKeys,
          PutObjectCommand, GetObjectCommand, readBodyDigest,
        });

        stage = "Supabase restore completion inventory verification";
        await assertRestoreTargetComplete({
          client: supabase, bucket: targetBucket, ListObjectsV2Command, GetObjectCommand,
          readBodyDigest, manifestStore,
        });
        restoreStats = { ...writeStats, targetWasEmpty };
      }

      output = {
        status: apply ? "RESTORE_VERIFIED" : "DRY_RUN_PASS",
        snapshot_id: manifestStore.snapshotId,
        manifest_key: manifestKey,
        source_object_count: manifestStore.objectCount,
        blobs_integrity_verified: staged.objectCount,
        target_bucket: targetBucket,
        writes_performed: apply ? restoreStats.written : 0,
        objects_resumed: apply ? restoreStats.resumed : 0,
        target_objects_verified: apply ? manifestStore.objectCount : 0,
        target_preflight: apply
          ? (restoreStats.targetWasEmpty ? "EMPTY_TARGET_VERIFIED" : "MATCHING_PARTIAL_RESTORE_VERIFIED")
          : "NOT_RUN_DRY_RUN",
        target_was_empty: apply ? restoreStats.targetWasEmpty : null
      };
    } finally {
      await staged.cleanup();
    }
    console.log(JSON.stringify(output, null, 2));
  } finally {
    try { await manifestStore?.close(); }
    finally {
      try { r2.destroy(); }
      finally { supabase?.destroy(); }
    }
  }

}

main().catch((error) => {
  console.error("BETHAG Storage restore failed at [" + stage + "]:", error?.message || String(error));
  process.exitCode = 1;
});
