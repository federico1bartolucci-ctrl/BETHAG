/**
 * Stream a complete S3 ListObjectsV2 inventory one page at a time.
 *
 * The provider's lexicographic key ordering lets this generator detect duplicate
 * and out-of-order keys with constant per-object memory. Only the current
 * provider page and continuation-token set are retained.
 */
export async function* iterateStorageObjects(client, bucket, prefix, ListObjectsV2Command) {
  if (!client || typeof client.send !== "function") {
    throw new TypeError("Storage listing requires an S3-compatible client");
  }
  if (typeof bucket !== "string" || bucket.trim().length === 0) {
    throw new TypeError("Storage listing requires a non-empty bucket name");
  }
  if (prefix !== undefined && typeof prefix !== "string") {
    throw new TypeError("Storage listing prefix must be a string when supplied");
  }
  if (typeof ListObjectsV2Command !== "function") {
    throw new TypeError("Storage listing requires the ListObjectsV2 command constructor");
  }

  const seenContinuationTokens = new Set();
  let continuationToken;
  let previousKey;

  while (true) {
    const input = {
      Bucket: bucket,
      MaxKeys: 1000,
      ...(prefix === undefined ? {} : { Prefix: prefix }),
      ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
    };
    const page = await client.send(new ListObjectsV2Command(input));

    if (!page || typeof page !== "object" || Array.isArray(page)) {
      throw new Error("Storage listing returned a malformed ListObjectsV2 page");
    }
    if (typeof page.IsTruncated !== "boolean") {
      throw new Error("Storage listing page omitted the IsTruncated boolean; refusing an incomplete inventory");
    }

    const contents = page.Contents ?? [];
    if (!Array.isArray(contents)) {
      throw new Error("Storage listing page returned malformed Contents");
    }
    for (const item of contents) {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          typeof item.Key !== "string" || item.Key.length === 0) {
        throw new Error("Storage listing page contains an object without a valid key");
      }
      if (previousKey !== undefined) {
        const order = Buffer.compare(Buffer.from(previousKey, "utf8"), Buffer.from(item.Key, "utf8"));
        if (order === 0) {
          throw new Error("Storage listing returned duplicate object key " + JSON.stringify(item.Key));
        }
        if (order > 0) {
          throw new Error("Storage listing keys were not in strictly increasing UTF-8 order");
        }
      }
      previousKey = item.Key;
      yield item;
    }

    if (!page.IsTruncated) return;

    const nextToken = page.NextContinuationToken;
    if (typeof nextToken !== "string" || nextToken.length === 0) {
      throw new Error("Truncated Storage listing omitted NextContinuationToken; refusing a partial inventory");
    }
    if (nextToken === continuationToken || seenContinuationTokens.has(nextToken)) {
      throw new Error("Storage listing repeated a continuation token; refusing a pagination loop");
    }
    seenContinuationTokens.add(nextToken);
    continuationToken = nextToken;
  }
}

/**
 * Compatibility collector for bounded test fixtures and callers that explicitly
 * need an array. The production backup path uses iterateStorageObjects().
 */
export async function listAllStorageObjects(client, bucket, prefix, ListObjectsV2Command) {
  const objects = [];
  for await (const item of iterateStorageObjects(client, bucket, prefix, ListObjectsV2Command)) {
    objects.push(item);
  }
  return objects;
}
