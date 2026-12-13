import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024 * 1024;

async function finishWriteStream(stream) {
  const finished = once(stream, "finish");
  stream.end();
  await finished;
}

/**
 * Disk-backed state for a large Storage backup. Existing R2 blobs are indexed
 * in SQLite and manifest entries are spooled as JSONL. The JS heap therefore
 * does not grow with the number of source or destination objects.
 *
 * Requires Node 24 (the repository's CI and Storage backup workflow runtime).
 */
export async function createBackupDiskState() {
  const directory = await mkdtemp(join(tmpdir(), "bethag-storage-backup-"));
  const databasePath = join(directory, "backup-index.sqlite");
  const manifestEntriesPath = join(directory, "manifest-entries.jsonl");
  const manifestPath = join(directory, "snapshot-manifest.json");
  let database;
  let insertBlob;
  let findRecentBlob;
  let manifestEntries;
  try {
    database = new DatabaseSync(databasePath);
    database.exec("PRAGMA journal_mode=OFF");
    database.exec("PRAGMA synchronous=OFF");
    database.exec("PRAGMA temp_store=FILE");
    database.exec("PRAGMA cache_size=-8192");
    database.exec("PRAGMA mmap_size=0");
    database.exec(`
      CREATE TABLE existing_blobs (
        hash TEXT NOT NULL,
        object_key TEXT NOT NULL,
        last_modified_ms INTEGER NOT NULL,
        PRIMARY KEY (hash, object_key)
      ) WITHOUT ROWID
    `);
    database.exec("CREATE INDEX existing_blobs_recent ON existing_blobs(hash, last_modified_ms DESC)");

    insertBlob = database.prepare(
      "INSERT INTO existing_blobs(hash, object_key, last_modified_ms) VALUES (?, ?, ?)",
    );
    findRecentBlob = database.prepare(
      "SELECT object_key, last_modified_ms FROM existing_blobs " +
      "WHERE hash = ? AND last_modified_ms > ? ORDER BY last_modified_ms DESC LIMIT 1",
    );

    manifestEntries = createWriteStream(manifestEntriesPath, { flags: "wx" });
    await once(manifestEntries, "open");
  } catch (error) {
    manifestEntries?.destroy();
    try {
      database?.close();
    } catch {
      // Preserve the initialization error while removing the temporary workspace.
    }
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  let manifestEntriesFinished = false;
  let manifestCount = 0;
  let indexBuilding = true;
  let indexTransactionStarted = false;
  let closed = false;

  async function finishManifestEntries() {
    if (manifestEntriesFinished) return;
    await finishWriteStream(manifestEntries);
    manifestEntriesFinished = true;
  }

  return {
    addExistingBlob(hash, objectKey, lastModifiedMs) {
      if (closed) throw new Error("Storage backup disk state is closed");
      if (!/^[a-f0-9]{64}$/.test(hash) || typeof objectKey !== "string" || !objectKey) {
        throw new TypeError("Existing Storage blob index entry is malformed");
      }
      if (!Number.isSafeInteger(lastModifiedMs)) {
        throw new TypeError("Existing Storage blob index requires a valid LastModified timestamp");
      }
      insertBlob.run(hash, objectKey, lastModifiedMs);
    },

    finishExistingBlobIndex() {
      if (closed) throw new Error("Storage backup disk state is closed");
      if (indexBuilding) {
        if (!indexTransactionStarted) {
          throw new Error("Existing Storage blob index transaction was not started");
        }
        database.exec("COMMIT");
        indexTransactionStarted = false;
        indexBuilding = false;
      }
    },

    beginExistingBlobIndex() {
      if (closed || !indexBuilding || indexTransactionStarted) {
        throw new Error("Existing Storage blob index cannot be restarted");
      }
      database.exec("BEGIN IMMEDIATE");
      indexTransactionStarted = true;
    },

    findRecentBlob(hash, now, refreshMs) {
      if (closed) throw new Error("Storage backup disk state is closed");
      if (indexBuilding) throw new Error("Existing Storage blob index must be finalized before lookup");
      const cutoff = now - refreshMs;
      const row = findRecentBlob.get(hash, cutoff);
      return row
        ? { Key: row.object_key, LastModified: new Date(Number(row.last_modified_ms)) }
        : null;
    },

    async appendManifestEntry(entry) {
      if (closed || manifestEntriesFinished) throw new Error("Storage backup manifest spool is not writable");
      const line = JSON.stringify(entry);
      if (typeof line !== "string") throw new TypeError("Storage backup manifest entry is not serializable");
      if (!manifestEntries.write(line + "\n")) await once(manifestEntries, "drain");
      manifestCount += 1;
    },

    get manifestCount() {
      return manifestCount;
    },

    async writeManifest({ snapshotId, createdAt, sourceBucket }) {
      if (closed) throw new Error("Storage backup disk state is closed");
      await finishManifestEntries();

      const output = createWriteStream(manifestPath, { flags: "wx" });
      await once(output, "open");
      const hash = createHash("sha256");
      let size = 0;

      async function write(chunk) {
        const bytes = Buffer.from(chunk);
        if (size + bytes.length > MAX_MANIFEST_BYTES) {
          throw new Error("Storage backup manifest exceeds the 4 GiB single-PUT safety limit; no snapshot manifest was uploaded");
        }
        hash.update(bytes);
        size += bytes.length;
        if (!output.write(bytes)) await once(output, "drain");
      }

      try {
        const prefix = "{\"format\":\"bethag-storage-backup/v1\"," +
          "\"snapshot_id\":" + JSON.stringify(snapshotId) + "," +
          "\"created_at\":" + JSON.stringify(createdAt) + "," +
          "\"source_bucket\":" + JSON.stringify(sourceBucket) + "," +
          "\"object_count\":" + manifestCount + ",\"objects\":[";
        await write(prefix);

        const lines = createInterface({
          input: createReadStream(manifestEntriesPath),
          crlfDelay: Infinity,
        });
        let first = true;
        for await (const line of lines) {
          if (!line) throw new Error("Storage backup manifest spool contains an empty entry");
          await write((first ? "" : ",") + line);
          first = false;
        }
        await write("]}\n");
        await finishWriteStream(output);
        await rm(manifestEntriesPath, { force: true });
        return { path: manifestPath, size, sha256: hash.digest("hex"), objectCount: manifestCount };
      } catch (error) {
        output.destroy();
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        await finishManifestEntries();
      } finally {
        try {
          if (indexTransactionStarted) {
            database.exec("ROLLBACK");
            indexTransactionStarted = false;
          }
        } finally {
          try {
            database.close();
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        }
      }
    },
  };
}
