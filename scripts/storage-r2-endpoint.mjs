const CLOUDFLARE_R2_JURISDICTIONS = new Set([
  "default",
  "eu",
  "us",
  "fedramp",
  "fedramp-high",
]);

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/i;

export function normalizeCloudflareR2AccountId(value) {
  if (typeof value !== "string" || value !== value.trim() || !ACCOUNT_ID_PATTERN.test(value)) {
    throw new TypeError("R2_ACCOUNT_ID must be exactly 32 hexadecimal characters");
  }
  return value.toLowerCase();
}

export function normalizeCloudflareR2Jurisdiction(value) {
  if (typeof value !== "string" || !CLOUDFLARE_R2_JURISDICTIONS.has(value)) {
    throw new TypeError("Cloudflare returned an unsupported R2 jurisdiction");
  }
  return value;
}

/**
 * Construct the only permitted R2 S3 endpoint form from validated Cloudflare
 * identifiers. Never concatenate an untrusted jurisdiction into a URL host.
 */
export function buildCloudflareR2Endpoint(accountId, jurisdiction) {
  const normalizedAccountId = normalizeCloudflareR2AccountId(accountId);
  const normalizedJurisdiction = normalizeCloudflareR2Jurisdiction(jurisdiction);
  const hostname = normalizedAccountId +
    (normalizedJurisdiction === "default" ? "" : "." + normalizedJurisdiction) +
    ".r2.cloudflarestorage.com";
  const endpoint = new URL("https://" + hostname);

  if (endpoint.protocol !== "https:" || endpoint.hostname !== hostname ||
      endpoint.username || endpoint.password || endpoint.port ||
      endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
    throw new Error("Constructed Cloudflare R2 endpoint is not canonical");
  }
  return endpoint.origin;
}
