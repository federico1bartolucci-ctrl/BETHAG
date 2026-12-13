import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeSupabaseS3Endpoint } from "./storage-restore-target-safety.mjs";

const valid = "https://prodref.supabase.co/storage/v1/s3";
assert.equal(
  normalizeSupabaseS3Endpoint(valid, "SUPABASE_S3_ENDPOINT"),
  valid,
);
console.log("PASS runtime: canonical Supabase S3 source endpoint is accepted.");

function previousSafeEndpoint(value, label) {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error(label + " must use HTTPS");
  return url.toString().replace(/\/$/, "");
}

const attackerEndpoint = "https://attacker.example/storage/v1/s3";
const previouslyAccepted = previousSafeEndpoint(attackerEndpoint, "SUPABASE_S3_ENDPOINT");
assert.ok(previouslyAccepted.endsWith("/storage/v1/s3"));
assert.equal(new URL(previouslyAccepted).hostname, "attacker.example");
console.log("PASS runtime: reproduces the previous HTTPS-only guard accepting an attacker-controlled source host.");

for (const invalidEndpoint of [
  "http://prodref.supabase.co/storage/v1/s3",
  "https://attacker.example/storage/v1/s3",
  "https://user:secret@prodref.supabase.co/storage/v1/s3",
  "https://prodref.supabase.co:8443/storage/v1/s3",
  "https://prodref.supabase.co/storage/v1/s3?token=unexpected",
  "https://prodref.supabase.co/storage/v1/s3#fragment",
  "https://prodref.supabase.co/storage/v1/s3/",
  "https://prodref.supabase.co.evil.example/storage/v1/s3",
  "https://evil.example/storage/v1/s3",
  "https://prodref.supabase.co/other",
  " https://prodref.supabase.co/storage/v1/s3",
]) {
  assert.throws(
    () => normalizeSupabaseS3Endpoint(invalidEndpoint, "SUPABASE_S3_ENDPOINT"),
    /must be|SUPABASE_S3_ENDPOINT/,
  );
}
console.log("PASS runtime: source endpoint rejects non-Supabase hosts, credentials, non-canonical paths, ports, query, fragment and malformed URLs.");

const backup = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const helper = await readFile("scripts/storage-restore-target-safety.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.ok(backup.includes('import { normalizeSupabaseS3Endpoint } from "./storage-restore-target-safety.mjs";'));
assert.match(backup, /normalizeSupabaseS3Endpoint\(\s*required\("SUPABASE_S3_ENDPOINT"\)/);
assert.doesNotMatch(backup, /function safeEndpoint\(/);
assert.match(helper, /export function normalizeSupabaseS3Endpoint\(/);

const validationCall = backup.indexOf("normalizeSupabaseS3Endpoint(");
const cloudflareLookup = backup.indexOf("await assertBucketLock(");
const s3ClientConstruction = backup.indexOf("new S3Client({");
assert.ok(validationCall > 0 && validationCall < cloudflareLookup,
  "Supabase source endpoint validation must precede Cloudflare network access");
assert.ok(validationCall < s3ClientConstruction,
  "Supabase source endpoint validation must precede S3 client construction");
assert.equal(
  packageJson.scripts.test.split("test-storage-backup-source-endpoint-safety.mjs").length - 1,
  1,
  "source endpoint regression must be registered exactly once in npm test",
);
console.log("PASS runtime: backup validates the canonical Supabase source endpoint before Cloudflare/S3 access and registers the regression once in npm test.");
