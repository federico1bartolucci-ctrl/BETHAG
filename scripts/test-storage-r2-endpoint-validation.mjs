import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  buildCloudflareR2Endpoint,
  normalizeCloudflareR2AccountId,
  normalizeCloudflareR2Jurisdiction,
} from "./storage-r2-endpoint.mjs";

const accountId = "023e105f4ecef8ad9ca31a8372d0c353";
assert.equal(normalizeCloudflareR2AccountId(accountId), accountId);
assert.equal(normalizeCloudflareR2AccountId(accountId.toUpperCase()), accountId);

const jurisdictions = ["default", "eu", "us", "fedramp", "fedramp-high"];
for (const jurisdiction of jurisdictions) {
  assert.equal(normalizeCloudflareR2Jurisdiction(jurisdiction), jurisdiction);
  const expectedHost = accountId +
    (jurisdiction === "default" ? "" : "." + jurisdiction) +
    ".r2.cloudflarestorage.com";
  assert.equal(buildCloudflareR2Endpoint(accountId, jurisdiction), "https://" + expectedHost);
}
console.log("PASS runtime: all documented Cloudflare R2 jurisdictions build canonical HTTPS endpoints.");

for (const invalidAccountId of [
  "",
  " ",
  accountId + " ",
  accountId.slice(1),
  accountId + "0",
  "g".repeat(32),
  "a".repeat(31) + "#",
  accountId + "@attacker.example",
  accountId + "#attacker.example",
]) {
  assert.throws(() => normalizeCloudflareR2AccountId(invalidAccountId), /32 hexadecimal characters/);
}
console.log("PASS runtime: malformed, whitespace-padded and URL-delimiter R2 account IDs fail closed.");

for (const invalidJurisdiction of [
  undefined,
  null,
  "",
  "DEFAULT",
  "apac",
  "eeur",
  "eu ",
  "eu.r2.cloudflarestorage.com",
  "@attacker.example#",
  "fedramp-high#@attacker.example",
]) {
  assert.throws(() => normalizeCloudflareR2Jurisdiction(invalidJurisdiction), /unsupported R2 jurisdiction/);
}

// Reproduce the previous host-injection bug. The old concatenation allowed a
// malformed API value to turn the account ID into URL user-info and select an
// attacker-controlled hostname before the fixed Cloudflare suffix.
const maliciousJurisdiction = "@attacker.example#";
const previousEndpoint = "https://" + accountId + "." + maliciousJurisdiction + ".r2.cloudflarestorage.com";
assert.equal(new URL(previousEndpoint).hostname, "attacker.example");
assert.throws(
  () => buildCloudflareR2Endpoint(accountId, maliciousJurisdiction),
  /unsupported R2 jurisdiction/,
);
console.log("PASS runtime: the previous jurisdiction concatenation can select an attacker host; the validated builder rejects it.");

for (const [label, value] of [
  ["backup account ID", "normalizeCloudflareR2AccountId(required(\"R2_ACCOUNT_ID\"))"],
  ["restore account ID", "normalizeCloudflareR2AccountId(required(\"R2_ACCOUNT_ID\"))"],
]) {
  assert.ok(value.includes("normalizeCloudflareR2AccountId"));
}

const backup = await readFile("scripts/backup-supabase-storage-to-r2.mjs", "utf8");
const restore = await readFile("scripts/restore-supabase-storage-from-r2.mjs", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));

for (const [label, script, metadataLookup] of [
  ["backup", backup, "await assertBucketLock("],
  ["restore", restore, "await fetch(metadataUrl"],
]) {
  assert.match(script, /from "\.\/storage-r2-endpoint\.mjs"/, label + " must import the shared endpoint validator");
  assert.match(script, /normalizeCloudflareR2AccountId\(required\("R2_ACCOUNT_ID"\)\)/,
    label + " must validate the account ID before control-plane access");
  assert.match(script, /normalizeCloudflareR2Jurisdiction\(/,
    label + " must validate the jurisdiction returned by Cloudflare");
  assert.match(script, /buildCloudflareR2Endpoint\(accountId, jurisdiction\)/,
    label + " must use the canonical endpoint builder");
  assert.doesNotMatch(script, /endpoint:\s*"https:\/\/"\s*\+\s*accountId/,
    label + " must not concatenate untrusted account/jurisdiction data into an endpoint");
  assert.ok(script.indexOf("normalizeCloudflareR2AccountId(required(\"R2_ACCOUNT_ID\"))") <
    script.indexOf(metadataLookup), label + " must validate the account ID before the Cloudflare request");
}
assert.equal(
  packageJson.scripts.test.split("test-storage-r2-endpoint-validation.mjs").length - 1,
  1,
  "the shared R2 endpoint regression must be registered exactly once in npm test",
);
console.log("PASS runtime: backup and restore both validate Cloudflare identifiers before network access and use the shared endpoint builder.");
