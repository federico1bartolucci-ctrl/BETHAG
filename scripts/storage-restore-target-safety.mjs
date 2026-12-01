const S3_PATH = "/storage/v1/s3";
const VALID_SUPABASE_BUCKET_NAME = /^[A-Za-z0-9_!.*'() &$=@;:+,?-]*$/;

function isValidSupabaseBucketName(value) {
  // Keep this aligned with Supabase Storage's current isValidBucketName:
  // https://github.com/supabase/storage/blob/226fd753d9d7a3f81e840e649678f3a4080eafcb/src/storage/limits.ts
  return typeof value === "string" && value.length > 0 && value.length < 101 &&
    value === value.trim() && VALID_SUPABASE_BUCKET_NAME.test(value);
}

function parseSupabaseS3Endpoint(value, label) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new TypeError(label + " must be a non-empty, trimmed Supabase S3 endpoint");
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(label + " must be a valid URL");
  }

  const labels = url.hostname.split(".");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      url.port || url.pathname !== S3_PATH ||
      labels.length !== 3 || !labels[0] || labels[1] !== "supabase" || labels[2] !== "co") {
    throw new Error(label + " must be an exact HTTPS <project-ref>.supabase.co/storage/v1/s3 endpoint without credentials, port, query or fragment");
  }
  return url;
}

export function normalizeSupabaseS3Endpoint(value, label = "SUPABASE_S3_ENDPOINT") {
  return parseSupabaseS3Endpoint(value, label).origin + S3_PATH;
}

export function assertSafeRestoreTarget({
  sourceEndpoint,
  qaEndpoint,
  recoveryEndpoint,
  targetBucket,
  sourceBucket,
  originalBucket = "bethag-documents",
}) {
  const source = parseSupabaseS3Endpoint(sourceEndpoint, "SUPABASE_S3_ENDPOINT");
  const qa = parseSupabaseS3Endpoint(qaEndpoint, "SUPABASE_QA_S3_ENDPOINT");
  const recovery = parseSupabaseS3Endpoint(recoveryEndpoint, "SUPABASE_RESTORE_S3_ENDPOINT");

  if (source.origin === qa.origin) {
    throw new Error("Production source and QA Supabase endpoints must be distinct; refusing to run without an independent QA exclusion");
  }
  if (recovery.origin === source.origin) {
    throw new Error("Recovery endpoint must not match the Production source project");
  }
  if (recovery.origin === qa.origin) {
    throw new Error("Recovery endpoint must not match the QA project");
  }

  if (!isValidSupabaseBucketName(targetBucket) ||
      typeof sourceBucket !== "string" || !sourceBucket.trim() ||
      typeof originalBucket !== "string" || !originalBucket.trim()) {
    throw new TypeError("Restore target and source bucket names must be non-empty valid names");
  }
  if (targetBucket === sourceBucket) {
    throw new Error("Restore target must not be the R2 backup bucket");
  }
  if (targetBucket === originalBucket) {
    throw new Error("Restore target must not be the original Supabase Storage bucket");
  }

  return { recoveryEndpoint: recovery.origin + S3_PATH };
}
