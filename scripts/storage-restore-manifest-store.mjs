import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDecoder } from "node:util";
import { validateHeaderName, validateHeaderValue } from "node:http";

const MANIFEST_FORMAT = "bethag-storage-backup/v1";
const MANIFEST_METADATA_FORMAT = "bethag-storage-backup-v1";
const DEFAULT_MAX_MANIFEST_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_JSON_NESTED_DEPTH = 64;
const PARSER_CHUNK_BYTES = 16 * 1024;
const OBJECT_PREFIX = "backups/objects/";
// Keep in sync with Supabase Storage src/storage/limits.ts isValidKey().
const VALID_SUPABASE_STORAGE_OBJECT_KEY = /^[A-Za-z0-9_/!.*'() &$=@;:+,?-]*$/;

export function isValidSupabaseStorageObjectKey(key) {
  if (typeof key !== "string" || key.length === 0 ||
      !VALID_SUPABASE_STORAGE_OBJECT_KEY.test(key) || key.startsWith("/") ||
      key.endsWith("/") || key.includes("\\") || /[\u0000-\u001f\u007f]/.test(key)) {
    return false;
  }
  return key.split("/").every((segment) =>
    segment.length > 0 && segment !== "." && segment !== ".."
  );
}

function isJsonWhitespace(char) {
  return char === " " || char === "\t" || char === "\r" || char === "\n";
}
function scanStringEnd(buffer, start, final) {
  let escaped = false;
  for (let index = start + 1; index < buffer.length; index += 1) {
    const char = buffer[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === "\"") return index + 1;
  }
  if (final) throw new Error("Manifest contains an unterminated JSON string");
  return null;
}
function scanValueEnd(buffer, start, final, maxNestedDepth = MAX_JSON_NESTED_DEPTH) {
  const first = buffer[start];
  if (first === "\"") return scanStringEnd(buffer, start, final);
  if (first === "{" || first === "[") {
    const stack = [first === "{" ? "}" : "]"];
    let inString = false;
    let escaped = false;
    for (let index = start + 1; index < buffer.length; index += 1) {
      const char = buffer[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") { inString = true; continue; }
      if (char === "{" || char === "[") {
        // Bound delimiter-stack growth while isolating the entry, before the
        // later structural scan can reject excessive nesting.
        if (stack.length > maxNestedDepth) {
          throw new Error("Manifest value exceeds the maximum JSON nesting depth during streaming scan");
        }
        stack.push(char === "{" ? "}" : "]");
      }
      else if (char === "}" || char === "]") {
        if (stack.pop() !== char) throw new Error("Manifest contains mismatched JSON delimiters");
        if (stack.length === 0) return index + 1;
      }
    }
    if (final) throw new Error("Manifest contains an incomplete JSON value");
    return null;
  }
  for (let index = start; index < buffer.length; index += 1) {
    const char = buffer[index];
    if (char === "," || char === "]" || char === "}" || isJsonWhitespace(char)) return index;
  }
  return final ? buffer.length : null;
}


function assertNoDuplicateJsonObjectKeys(jsonText) {
  let position = 0;
  const maxDepth = MAX_JSON_NESTED_DEPTH;

  function skipWhitespace() {
    while (position < jsonText.length && isJsonWhitespace(jsonText[position])) position += 1;
  }

  function parseString() {
    const end = scanStringEnd(jsonText, position, true);
    const value = JSON.parse(jsonText.slice(position, end));
    position = end;
    return value;
  }

  function parseValue(depth) {
    if (depth > maxDepth) {
      throw new Error("Manifest object entry exceeds the maximum JSON nesting depth");
    }
    skipWhitespace();
    const char = jsonText[position];
    if (char === "{") return parseObject(depth);
    if (char === "[") return parseArray(depth);
    if (char === '"') {
      parseString();
      return;
    }

    const start = position;
    while (position < jsonText.length) {
      const current = jsonText[position];
      if (current === "," || current === "]" || current === "}" || isJsonWhitespace(current)) break;
      position += 1;
    }
    if (position === start) {
      throw new Error("Manifest object entry contains an invalid JSON value");
    }
  }

  function parseObject(depth) {
    position += 1;
    skipWhitespace();
    if (jsonText[position] === "}") {
      position += 1;
      return;
    }

    const keys = new Set();
    while (true) {
      skipWhitespace();
      if (jsonText[position] !== '"') {
        throw new Error("Manifest object entry contains an invalid JSON object key");
      }
      const key = parseString();
      if (keys.has(key)) {
        throw new Error("Manifest object entry contains a duplicate JSON object property");
      }
      keys.add(key);
      skipWhitespace();
      if (jsonText[position] !== ":") {
        throw new Error("Manifest object entry contains an invalid JSON object separator");
      }
      position += 1;
      parseValue(depth + 1);
      skipWhitespace();
      if (jsonText[position] === ",") {
        position += 1;
        continue;
      }
      if (jsonText[position] === "}") {
        position += 1;
        return;
      }
      throw new Error("Manifest object entry contains an invalid JSON object terminator");
    }
  }

  function parseArray(depth) {
    position += 1;
    skipWhitespace();
    if (jsonText[position] === "]") {
      position += 1;
      return;
    }
    while (true) {
      parseValue(depth + 1);
      skipWhitespace();
      if (jsonText[position] === ",") {
        position += 1;
        continue;
      }
      if (jsonText[position] === "]") {
        position += 1;
        return;
      }
      throw new Error("Manifest object entry contains an invalid JSON array terminator");
    }
  }

  parseValue(0);
  skipWhitespace();
  if (position !== jsonText.length) {
    throw new Error("Manifest object entry contains trailing JSON data");
  }
}

class ManifestStreamParser {
  constructor({ addObject, maxEntryBytes }) {
    this.addObject = addObject;
    this.maxEntryBytes = maxEntryBytes;
    this.buffer = "";
    this.position = 0;
    this.state = "start";
    this.currentKey = null;
    this.fields = {};
    this.seenTopLevelKeys = new Set();
    this.objectsSeen = false;
    this.objectCount = 0;
    this.finished = false;
    this.maxBufferedBytes = 0;
  }
  push(text, final = false) {
    if (this.finished) throw new Error("Manifest parser is already finalized");
    this.buffer += text;
    this.process(final);
    const bufferedBytes = Buffer.byteLength(this.buffer.slice(this.position), "utf8");
    this.maxBufferedBytes = Math.max(this.maxBufferedBytes, bufferedBytes);
    this.compact();
    if (bufferedBytes > this.maxEntryBytes + 64 * 1024) {
      throw new Error("Manifest contains an object entry larger than the configured streaming limit");
    }
    if (final) {
      if (this.state !== "done") throw new Error("Manifest is incomplete or structurally invalid");
      this.finished = true;
    }
  }
  skipWhitespace() {
    while (this.position < this.buffer.length && isJsonWhitespace(this.buffer[this.position])) this.position += 1;
  }
  compact() {
    if (this.position > 0) {
      this.buffer = this.buffer.slice(this.position);
      this.position = 0;
    }
  }
  process(final) {
    while (true) {
      this.skipWhitespace();
      const char = this.buffer[this.position];
      if (this.state === "start") {
        if (char === undefined) return;
        if (char !== "{") throw new Error("Manifest root must be a JSON object");
        this.position += 1;
        this.state = "top-key-or-end";
        continue;
      }
      if (this.state === "top-key-or-end" || this.state === "top-key-required") {
        if (char === undefined) return;
        if (this.state === "top-key-or-end" && char === "}") {
          this.position += 1;
          this.state = "done";
          continue;
        }
        if (char !== "\"") throw new Error("Manifest contains an invalid top-level property");
        const end = scanStringEnd(this.buffer, this.position, final);
        if (end === null) return;
        const key = JSON.parse(this.buffer.slice(this.position, end));
        const allowed = ["format","snapshot_id","created_at","source_bucket","object_count","objects"];
        if (!allowed.includes(key)) throw new Error("Manifest contains an unsupported top-level property");
        if (this.seenTopLevelKeys.has(key)) throw new Error("Manifest contains a duplicate top-level property");
        this.seenTopLevelKeys.add(key);
        this.currentKey = key;
        this.position = end;
        this.state = "colon";
        continue;
      }
      if (this.state === "colon") {
        if (char === undefined) return;
        if (char !== ":") throw new Error("Manifest top-level property is missing a colon");
        this.position += 1;
        this.state = this.currentKey === "objects" ? "objects-array-start" : "top-value";
        continue;
      }
      if (this.state === "top-value") {
        if (char === undefined) return;
        const end = scanValueEnd(this.buffer, this.position, final);
        if (end === null) return;
        const value = JSON.parse(this.buffer.slice(this.position, end));
        if (this.currentKey === "format" && typeof value !== "string") throw new Error("Manifest format must be a string");
        if (this.currentKey === "snapshot_id" && typeof value !== "string") throw new Error("Manifest snapshot ID must be a string");
        if ((this.currentKey === "created_at" || this.currentKey === "source_bucket") &&
            value !== null && typeof value !== "string") throw new Error("Manifest metadata fields must be strings");
        if (this.currentKey === "object_count" && (!Number.isSafeInteger(value) || value < 0)) {
          throw new Error("Manifest object_count must be a non-negative safe integer");
        }
        this.fields[this.currentKey] = value;
        this.position = end;
        this.state = "after-top-value";
        continue;
      }
      if (this.state === "objects-array-start") {
        if (char === undefined) return;
        if (char !== "[") throw new Error("Manifest objects must be a JSON array");
        this.position += 1;
        this.objectsSeen = true;
        this.state = "array-first-or-end";
        continue;
      }
      if (this.state === "array-first-or-end" || this.state === "array-value-required") {
        if (char === undefined) return;
        if (this.state === "array-first-or-end" && char === "]") {
          this.position += 1;
          this.state = "after-top-value";
          continue;
        }
        if (char !== "{") throw new Error("Manifest object entries must be JSON objects");
        const end = scanValueEnd(this.buffer, this.position, final);
        if (end === null) return;
        const entryText = this.buffer.slice(this.position, end);
        if (Buffer.byteLength(entryText, "utf8") > this.maxEntryBytes) {
          throw new Error("Manifest object entry exceeds the configured streaming limit");
        }
        assertNoDuplicateJsonObjectKeys(entryText);
        this.addObject(JSON.parse(entryText), this.objectCount);
        this.objectCount += 1;
        this.position = end;
        this.state = "array-after-value";
        continue;
      }
      if (this.state === "array-after-value") {
        if (char === undefined) return;
        if (char === ",") { this.position += 1; this.state = "array-value-required"; continue; }
        if (char === "]") { this.position += 1; this.state = "after-top-value"; continue; }
        throw new Error("Manifest objects array has an invalid separator");
      }
      if (this.state === "after-top-value") {
        if (char === undefined) return;
        if (char === ",") { this.position += 1; this.state = "top-key-required"; continue; }
        if (char === "}") { this.position += 1; this.state = "done"; continue; }
        throw new Error("Manifest top-level object has an invalid separator");
      }
      if (this.state === "done") {
        if (char !== undefined) throw new Error("Manifest contains trailing data after the JSON object");
        return;
      }
      throw new Error("Manifest parser entered an invalid state");
    }
  }
  finish() {
    if (!this.finished || this.state !== "done") throw new Error("Manifest is incomplete or structurally invalid");
    if (this.fields.format !== MANIFEST_FORMAT ||
        typeof this.fields.snapshot_id !== "string" || !this.fields.snapshot_id.trim() ||
        !Number.isSafeInteger(this.fields.object_count) || !this.objectsSeen) {
      throw new Error("Unsupported or structurally invalid BETHAG Storage manifest");
    }
    return this.fields;
  }
}

function validateManifestEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
      !isValidSupabaseStorageObjectKey(entry.key) ||
      typeof entry.blob_key !== "string" || !entry.blob_key.startsWith(OBJECT_PREFIX) ||
      !/^[a-f0-9]{64}\/[A-Za-z0-9T._-]+$/.test(entry.blob_key.slice(OBJECT_PREFIX.length)) ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) || entry.size < 0 ||
      entry.blob_key.slice(OBJECT_PREFIX.length).split("/")[0] !== entry.sha256) {
    throw new Error("Manifest contains an invalid or unsafe object entry");
  }
  const optionalHeaderFields = [
    ["content_type", "Content-Type"],
    ["cache_control", "Cache-Control"],
    ["content_disposition", "Content-Disposition"],
    ["content_encoding", "Content-Encoding"],
    ["content_language", "Content-Language"],
  ];
  for (const [field, headerName] of optionalHeaderFields) {
    const value = entry[field];
    if (value !== undefined && value !== null && typeof value !== "string") {
      throw new Error("Manifest field " + field + " must be a string or null");
    }
    if (typeof value === "string") {
      try {
        validateHeaderValue(headerName, value);
      } catch {
        throw new Error("Manifest field " + field + " contains an invalid HTTP header value");
      }
    }
  }

  if (entry.expires !== undefined && entry.expires !== null) {
    const canonicalIsoTimestamp = typeof entry.expires === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.expires) &&
      Number.isFinite(Date.parse(entry.expires)) &&
      new Date(entry.expires).toISOString() === entry.expires;
    if (!canonicalIsoTimestamp) {
      throw new Error("Manifest field expires must be a canonical ISO-8601 UTC timestamp or null");
    }
  }

  if (entry.metadata !== undefined && entry.metadata !== null) {
    if (typeof entry.metadata !== "object" || Array.isArray(entry.metadata)) {
      throw new Error("Manifest contains invalid user metadata");
    }
    const normalizedMetadataKeys = new Set();
    for (const [key, value] of Object.entries(entry.metadata)) {
      if (!key.trim() || typeof value !== "string") {
        throw new Error("Manifest contains an invalid user metadata entry");
      }
      const headerName = "x-amz-meta-" + key;
      try {
        validateHeaderName(headerName);
        validateHeaderValue(headerName, value);
      } catch {
        throw new Error("Manifest contains an invalid user metadata HTTP header");
      }
      const normalizedKey = key.toLowerCase();
      if (normalizedMetadataKeys.has(normalizedKey)) {
        throw new Error("Manifest contains duplicate case-insensitive user metadata keys");
      }
      normalizedMetadataKeys.add(normalizedKey);
    }
  }
}
function toReadableBody(body) {
  if (body && typeof body[Symbol.asyncIterator] === "function") return body;
  if (body && typeof body.transformToWebStream === "function") return body.transformToWebStream();
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return (async function* () { yield body; })();
  throw new Error("R2 manifest response did not contain a streaming body");
}

export async function createRestoreManifestStore({
  body, metadata, tempRoot = tmpdir(),
  maxManifestBytes = DEFAULT_MAX_MANIFEST_BYTES,
  maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
}) {
  const expectedSha256 = metadata?.sha256;
  if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error("Manifest is missing a valid SHA-256 metadata digest; refusing restore");
  }
  if (metadata?.format !== undefined && metadata.format !== MANIFEST_METADATA_FORMAT) {
    throw new Error("Manifest metadata format mismatch");
  }
  if (typeof tempRoot !== "string" || !tempRoot.trim() ||
      !Number.isSafeInteger(maxManifestBytes) || maxManifestBytes < 1 ||
      !Number.isSafeInteger(maxEntryBytes) || maxEntryBytes < 1) {
    throw new TypeError("Restore manifest store limits and temporary directory are invalid");
  }

  const directory = await mkdtemp(join(tempRoot, "bethag-r2-manifest-"));
  let database;
  let committed = false;
  let objectCount = 0;
  let totalBytes = 0;
  try {
    database = new DatabaseSync(join(directory, "restore-manifest.sqlite"));
    database.exec("PRAGMA foreign_keys=ON");
    database.exec("PRAGMA journal_mode=OFF");
    database.exec("PRAGMA synchronous=OFF");
    database.exec("PRAGMA temp_store=FILE");
    database.exec("PRAGMA cache_size=-8192");
    database.exec("PRAGMA mmap_size=0");
    database.exec("CREATE TABLE manifest_objects (ordinal INTEGER PRIMARY KEY, object_key TEXT NOT NULL UNIQUE, entry_json TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL)");
    database.exec("CREATE INDEX manifest_objects_hash ON manifest_objects(sha256)");
    database.exec("CREATE TABLE staged_paths (ordinal INTEGER PRIMARY KEY REFERENCES manifest_objects(ordinal) ON DELETE CASCADE, path TEXT NOT NULL)");
    database.exec("CREATE TABLE existing_target_keys (object_key TEXT PRIMARY KEY) WITHOUT ROWID");
    database.exec("BEGIN IMMEDIATE");
    const insertObject = database.prepare("INSERT INTO manifest_objects(ordinal, object_key, entry_json, size, sha256) VALUES (?, ?, ?, ?, ?)");
    const parser = new ManifestStreamParser({
      maxEntryBytes,
      addObject(entry, ordinal) {
        validateManifestEntry(entry);
        const serialized = JSON.stringify(entry);
        if (typeof serialized !== "string") throw new Error("Manifest entry is not serializable");
        totalBytes += entry.size;
        if (!Number.isSafeInteger(totalBytes)) throw new Error("Manifest total object size exceeds the safe integer range");
        try {
          insertObject.run(ordinal, entry.key, serialized, entry.size, entry.sha256);
        } catch (error) {
          if (String(error?.message || error).includes("UNIQUE constraint failed")) {
            throw new Error("Manifest contains duplicate source object keys");
          }
          throw error;
        }
        objectCount += 1;
      },
    });

    const hash = createHash("sha256");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let manifestBytes = 0;
    for await (const chunk of toReadableBody(body)) {
      let bytes;
      if (Buffer.isBuffer(chunk)) bytes = chunk;
      else if (ArrayBuffer.isView(chunk)) bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      else if (chunk instanceof ArrayBuffer) bytes = Buffer.from(chunk);
      else throw new TypeError("R2 manifest stream emitted a non-byte chunk");
      for (let offset = 0; offset < bytes.length; offset += PARSER_CHUNK_BYTES) {
        const part = bytes.subarray(offset, Math.min(offset + PARSER_CHUNK_BYTES, bytes.length));
        manifestBytes += part.length;
        if (!Number.isSafeInteger(manifestBytes) || manifestBytes > maxManifestBytes) {
          throw new Error("R2 manifest exceeds the configured streaming size limit");
        }
        hash.update(part);
        parser.push(decoder.decode(part, { stream: true }));
      }
    }
    parser.push(decoder.decode(), true);
    const fields = parser.finish();
    if (fields.object_count !== objectCount) throw new Error("Manifest object_count does not match the disk-backed entry index");
    const actualSha256 = hash.digest("hex");
    if (actualSha256 !== expectedSha256) throw new Error("Manifest SHA-256 metadata mismatch");
    database.exec("COMMIT");
    committed = true;

    const selectAll = database.prepare("SELECT ordinal, entry_json FROM manifest_objects ORDER BY ordinal");
    const selectByKey = database.prepare("SELECT entry_json FROM manifest_objects WHERE object_key = ?");
    const selectStaged = database.prepare("SELECT m.ordinal, m.entry_json, s.path AS staged_path FROM staged_paths s JOIN manifest_objects m ON m.ordinal = s.ordinal ORDER BY s.ordinal");
    const insertStaged = database.prepare("INSERT INTO staged_paths(ordinal, path) VALUES (?, ?) ON CONFLICT(ordinal) DO UPDATE SET path = excluded.path");
    const insertExisting = database.prepare("INSERT OR IGNORE INTO existing_target_keys(object_key) VALUES (?)");
    const hasExisting = database.prepare("SELECT 1 AS found FROM existing_target_keys WHERE object_key = ?");
    const countExisting = database.prepare("SELECT COUNT(*) AS count FROM existing_target_keys");
    const clearExisting = database.prepare("DELETE FROM existing_target_keys");
    let closed = false;
    function assertOpen() { if (closed) throw new Error("Restore manifest store is closed"); }
    return {
      format: fields.format, snapshotId: fields.snapshot_id,
      createdAt: fields.created_at ?? null, sourceBucket: fields.source_bucket ?? null,
      metadataSha256: actualSha256, manifestBytes, maxBufferedBytes: parser.maxBufferedBytes,
      get objectCount() { return objectCount; },
      get totalBytes() { return totalBytes; },
      get existingTargetCount() { assertOpen(); return Number(countExisting.get().count); },
      getObjectByKey(key) {
        assertOpen();
        const row = selectByKey.get(key);
        return row ? JSON.parse(row.entry_json) : null;
      },
      async *iterateObjects() {
        assertOpen();
        const iterator = selectAll.iterate();
        try { for (const row of iterator) yield { ordinal: Number(row.ordinal), item: JSON.parse(row.entry_json) }; }
        finally { iterator.return?.(); }
      },
      async *iterateStagedObjects() {
        assertOpen();
        const iterator = selectStaged.iterate();
        try {
          for (const row of iterator) {
            if (typeof row.staged_path !== "string" || !row.staged_path) throw new Error("Restore manifest staged-object index is malformed");
            yield { ordinal: Number(row.ordinal), item: JSON.parse(row.entry_json), path: row.staged_path };
          }
        } finally { iterator.return?.(); }
      },
      setStagedPath(ordinal, path) {
        assertOpen();
        if (!Number.isSafeInteger(ordinal) || ordinal < 0 || typeof path !== "string" || !path) throw new TypeError("Restore staged-object path is invalid");
        const result = insertStaged.run(ordinal, path);
        if (Number(result.changes) !== 1) throw new Error("Restore staged-object index entry was not stored");
      },
      clearExistingTargetKeys() { assertOpen(); clearExisting.run(); },
      hasExistingTargetKey(key) { assertOpen(); return Boolean(hasExisting.get(key)); },
      markExistingTargetKey(key) {
        assertOpen();
        if (typeof key !== "string" || !key) throw new TypeError("Existing restore target key is invalid");
        insertExisting.run(key);
      },
      async close() {
        if (closed) return;
        closed = true;
        try { database.close(); }
        finally { await rm(directory, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    try { if (database && !committed) database.exec("ROLLBACK"); } catch { /* preserve original error */ }
    try { database?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
    throw error;
  }
}
