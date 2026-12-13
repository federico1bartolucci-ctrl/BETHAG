function normalizedETag(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError("Source object ETag must be a non-empty string when supplied");
  }
  return value.trim();
}

function normalizedDate(value, label, key) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError(label + " is invalid for source object " + JSON.stringify(key));
  }
  return date;
}

function sourceChangedError(key, detail) {
  const error = new Error(
    "Source object changed between listing, digest and upload reads for " +
    JSON.stringify(key) + (detail ? ": " + detail : ""),
  );
  error.code = "STORAGE_SOURCE_OBJECT_CHANGED_DURING_BACKUP";
  return error;
}

/**
 * Pin a source GetObject request to the version observed by ListObjectsV2 or
 * the first digest read. Prefer the S3 entity tag and include VersionId when
 * available; reject LastModified-only identity because it is not sufficiently strong.
 */
export function createConditionalSourceGetObjectInput(bucket, key, expected) {
  if (typeof bucket !== "string" || bucket.trim().length === 0) {
    throw new TypeError("Conditional source read requires a non-empty bucket");
  }
  if (typeof key !== "string" || key.length === 0) {
    throw new TypeError("Conditional source read requires a non-empty object key");
  }
  if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
    throw new TypeError("Conditional source read requires expected object metadata");
  }

  const input = { Bucket: bucket, Key: key };
  const versionId = expected.VersionId;
  if (versionId !== null && versionId !== undefined) {
    if (typeof versionId !== "string" || versionId.length === 0) {
      throw new TypeError("Source object VersionId must be a non-empty string when supplied");
    }
    input.VersionId = versionId;
  }

  const etag = normalizedETag(expected.ETag);
  if (etag) {
    input.IfMatch = etag;
  } else if (!versionId) {
    // LastModified is not a strong identity validator: a same-second replacement
    // could satisfy If-Unmodified-Since and still poison a content-addressed key.
    throw new TypeError("Conditional source read requires an ETag or VersionId validator");
  }
  return input;
}

/**
 * Verify that a GetObject response still represents the listed/digested source
 * object before its bytes can be uploaded under a content-addressed SHA-256 key.
 */
export function assertSourceObjectReadMatches(expected, actual, key) {
  if (!expected || typeof expected !== "object" || Array.isArray(expected) ||
      !actual || typeof actual !== "object" || Array.isArray(actual)) {
    throw new TypeError("Source object read consistency requires metadata objects");
  }

  const expectedETag = normalizedETag(expected.ETag);
  const actualETag = normalizedETag(actual.ETag);
  const expectedVersionId = expected.VersionId;
  if (!expectedETag && (expectedVersionId === null || expectedVersionId === undefined)) {
    throw new TypeError("Source object read consistency requires an ETag or VersionId validator");
  }
  if (expectedETag && actualETag !== expectedETag) {
    throw sourceChangedError(key, "ETag changed");
  }

  if (expectedVersionId !== null && expectedVersionId !== undefined &&
      actual.VersionId !== expectedVersionId) {
    throw sourceChangedError(key, "VersionId changed");
  }

  const expectedLastModified = normalizedDate(expected.LastModified, "Expected LastModified", key);
  const actualLastModified = normalizedDate(actual.LastModified, "Actual LastModified", key);
  if (expectedLastModified && actualLastModified &&
      expectedLastModified.getTime() !== actualLastModified.getTime()) {
    throw sourceChangedError(key, "LastModified changed");
  }

  const expectedLengthValue = expected.ContentLength ?? expected.Size;
  const actualLengthValue = actual.ContentLength ?? actual.Size;
  if (expectedLengthValue !== null && expectedLengthValue !== undefined) {
    const expectedLength = Number(expectedLengthValue);
    const actualLength = Number(actualLengthValue);
    if (!Number.isSafeInteger(expectedLength) || expectedLength < 0 ||
        !Number.isSafeInteger(actualLength) || actualLength < 0 ||
        actualLength !== expectedLength) {
      throw sourceChangedError(key, "ContentLength changed or was omitted");
    }
  }

  return true;
}
