import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  collectCondominiumStoragePaths,
  deleteCondominiumWithStorageCleanup,
  parseCondominiumStorageDeletionJob,
  drainCondominiumStorageCleanupOutbox,
} from "../src/lib/condominiumStorageDeletion.mjs";

const uuid = (value) => "00000000-0000-4000-8000-" + BigInt(value).toString(16).padStart(12, "0");

// A malformed/corrupt outbox claim must never let a workspace cleanup delete
// an object belonging to another workspace or an unsafe lookalike path.
{
  const unsafePaths = [
    "workspace-b/private.pdf",
    "workspace-a-evil/condominium/private.pdf",
    "workspace-a/../workspace-b/private.pdf",
    "workspace-a/condominium\\\\private.pdf",
  ];
  for (let index = 0; index < unsafePaths.length; index += 1) {
    const removed = [];
    const result = await drainCondominiumStorageCleanupOutbox({
      workspaceId: "workspace-a",
      cleanupId: uuid(8050 + index),
      maxBatches: 1,
      claimNext: async () => ({
        claimed: true,
        jobId: uuid(8050 + index),
        leaseToken: uuid(8060 + index),
        paths: [unsafePaths[index]],
        remainingCount: 1,
      }),
      removeBatch: async (paths) => {
        removed.push(...paths);
        return { data: paths.map((name) => ({ name })), error: null };
      },
      acknowledgeBatch: async () => ({
        completed: true,
        remainingCount: 0,
        workspacePending: false,
      }),
    });
    assert.equal(result.pending, true, "unsafe claim must remain pending for investigation");
    assert.deepEqual(result.errorCodes, ["outbox_claim_failed"]);
    assert.deepEqual(removed, [], "Storage deletion must not run for an out-of-scope claim");
  }
}

// Normalization must not turn two distinct raw strings into a duplicate
// acknowledgement path after the claim has passed validation.
{
  const removed = [];
  const result = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace-a",
    cleanupId: uuid(8049),
    maxBatches: 1,
    claimNext: async () => ({
      claimed: true,
      jobId: uuid(8049),
      leaseToken: uuid(8059),
      paths: ["workspace-a/condominium/a.pdf", " workspace-a/condominium/a.pdf "],
      remainingCount: 2,
    }),
    removeBatch: async (paths) => {
      removed.push(...paths);
      return { data: paths.map((name) => ({ name })), error: null };
    },
    acknowledgeBatch: async () => ({
      completed: true,
      remainingCount: 0,
      workspacePending: false,
    }),
  });
  assert.equal(result.pending, true);
  assert.deepEqual(result.errorCodes, ["outbox_claim_failed"]);
  assert.deepEqual(removed, []);
}

// A targeted delete must never drain a different cleanup job from the same workspace.
{
  const requestedCleanupId = uuid(8070);
  const returnedCleanupId = uuid(8071);
  const removed = [];
  const acknowledgements = [];
  const result = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    cleanupId: requestedCleanupId,
    maxBatches: 1,
    claimNext: async () => ({
      claimed: true,
      jobId: returnedCleanupId,
      leaseToken: uuid(8072),
      paths: ["workspace/another-condominium/private.pdf"],
      remainingCount: 1,
    }),
    removeBatch: async (paths) => {
      removed.push(...paths);
      return { data: paths.map((name) => ({ name })), error: null };
    },
    acknowledgeBatch: async (input) => {
      acknowledgements.push(input);
      return { completed: true, remainingCount: 0, workspacePending: false };
    },
  });
  assert.equal(result.pending, true, "a claim for another job must remain pending for investigation");
  assert.deepEqual(result.errorCodes, ["outbox_claim_failed"]);
  assert.deepEqual(removed, [], "a mismatched cleanup job must not reach Storage removal");
  assert.deepEqual(acknowledgements, [], "a mismatched cleanup job must not be acknowledged");
}

{
  const cleanupId = uuid(8001);
  assert.deepEqual(parseCondominiumStorageDeletionJob({
    databaseDeleted: true,
    cleanupId,
    storagePathCount: 2,
    cleanupStatus: "pending",
  }), { cleanupId, storagePathCount: 2, cleanupStatus: "pending" });
  assert.throws(
    () => parseCondominiumStorageDeletionJob({
      databaseDeleted: true, cleanupId, storagePathCount: 0, cleanupStatus: "pending",
    }),
    /malformed durable cleanup metadata/,
  );
  assert.throws(
    () => parseCondominiumStorageDeletionJob({
      databaseDeleted: false, cleanupId, storagePathCount: 2, cleanupStatus: "pending",
    }),
    /invalid committed cleanup job/,
  );
}

{
  const jobId = uuid(8101);
  const leaseToken = uuid(8102);
  const acknowledgements = [];
  const result = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    cleanupId: jobId,
    maxBatches: 1,
    claimNext: async () => ({
      claimed: true, jobId, leaseToken,
      paths: ["workspace/a.pdf", "workspace/b.pdf"], remainingCount: 2,
    }),
    removeBatch: async () => ({
      data: [{ name: "workspace/a.pdf" }],
      error: null,
    }),
    inspectPath: async () => ({ data: { name: "workspace/b.pdf" }, error: null }),
    acknowledgeBatch: async (input) => {
      acknowledgements.push(input);
      return { completed: false, remainingCount: 1, workspacePending: true };
    },
  });
  assert.equal(result.pending, true);
  assert.deepEqual(result.failedPaths, ["workspace/b.pdf"]);
  assert.deepEqual(acknowledgements, [{
    jobId, leaseToken, removedPaths: ["workspace/a.pdf"], errorCode: "storage_remove_unconfirmed",
  }]);
}

{
  // The DELETE reached Storage, but its response was lost. A subsequent info()
  // returning 404 proves the object is already absent and allows durable ack.
  const jobId = uuid(8201);
  const leaseToken = uuid(8202);
  let objectExists = true;
  const acknowledgements = [];
  const result = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    cleanupId: jobId,
    maxBatches: 1,
    claimNext: async () => ({
      claimed: true, jobId, leaseToken,
      paths: ["workspace/lost-response.pdf"], remainingCount: 1,
    }),
    removeBatch: async () => {
      objectExists = false;
      throw new Error("network response lost after Storage commit");
    },
    inspectPath: async () => objectExists
      ? { data: { name: "workspace/lost-response.pdf" }, error: null }
      : { data: null, error: { statusCode: 404 } },
    acknowledgeBatch: async (input) => {
      acknowledgements.push(input);
      return { completed: true, remainingCount: 0, workspacePending: false };
    },
  });
  assert.equal(result.pending, false);
  assert.deepEqual(result.failedPaths, []);
  assert.deepEqual(acknowledgements[0].removedPaths, ["workspace/lost-response.pdf"]);
  assert.equal(acknowledgements[0].errorCode, null);
}

{
  // The database acknowledgement commits but its HTTP response is lost.
  // The next hydration sees no pending job and does not delete the path twice.
  const jobId = uuid(8301);
  const leaseToken = uuid(8302);
  let acknowledgementCommitted = false;
  let removeCalls = 0;
  const first = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    cleanupId: jobId,
    maxBatches: 1,
    claimNext: async () => ({
      claimed: true, jobId, leaseToken,
      paths: ["workspace/ack-response-lost.pdf"], remainingCount: 1,
    }),
    removeBatch: async (paths) => {
      removeCalls += 1;
      return { data: paths.map((name) => ({ name })), error: null };
    },
    acknowledgeBatch: async () => {
      acknowledgementCommitted = true;
      throw new Error("ack response lost after commit");
    },
  });
  assert.equal(first.pending, true);
  assert.ok(first.errorCodes.includes("outbox_ack_failed"));
  const second = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    maxBatches: 1,
    claimNext: async () => ({ claimed: false, pending: !acknowledgementCommitted }),
    removeBatch: async () => { removeCalls += 1; return { data: [], error: null }; },
    acknowledgeBatch: async () => ({ completed: true, remainingCount: 0, workspacePending: false }),
  });
  assert.equal(second.pending, false);
  assert.equal(removeCalls, 1);
}

{
  const jobId = uuid(8401);
  const leaseTokens = [uuid(8402), uuid(8403)];
  let claimIndex = 0;
  const removed = [];
  const result = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    cleanupId: jobId,
    maxBatches: 2,
    batchSize: 1,
    claimNext: async () => {
      if (claimIndex === 0) {
        claimIndex += 1;
        return { claimed: true, jobId, leaseToken: leaseTokens[0], paths: ["workspace/batch-a.pdf"], remainingCount: 2 };
      }
      if (claimIndex === 1) {
        claimIndex += 1;
        return { claimed: true, jobId, leaseToken: leaseTokens[1], paths: ["workspace/batch-b.pdf"], remainingCount: 1 };
      }
      return { claimed: false, pending: false };
    },
    removeBatch: async (paths) => {
      removed.push(...paths);
      return { data: paths.map((name) => ({ name })), error: null };
    },
    acknowledgeBatch: async ({ removedPaths }) => ({
      completed: removedPaths[0] === "workspace/batch-b.pdf",
      remainingCount: removedPaths[0] === "workspace/batch-b.pdf" ? 0 : 1,
      workspacePending: removedPaths[0] !== "workspace/batch-b.pdf",
    }),
  });
  assert.equal(result.pending, false);
  assert.equal(result.processedBatches, 2);
  assert.equal(result.completedJobs, 1);
  assert.deepEqual(removed, ["workspace/batch-a.pdf", "workspace/batch-b.pdf"]);
}

{
  const pendingLease = await drainCondominiumStorageCleanupOutbox({
    workspaceId: "workspace",
    maxBatches: 1,
    claimNext: async () => ({ claimed: false, pending: true }),
    removeBatch: async () => ({ data: [], error: null }),
    acknowledgeBatch: async () => ({ completed: true, remainingCount: 0, workspacePending: false }),
  });
  assert.equal(pendingLease.pending, true);
}


// Reproduce the previous false-failure path: the DB RPC commits, Storage fails,
// and the caller's catch incorrectly leaves the deleted condominium visible.
{
  const events = [];
  const ui = { condominiumVisible: true };
  const alerts = [];
  try {
    await (async () => {
      events.push("database-delete");
      const databaseDeleted = true;
      assert.equal(databaseDeleted, true);
      events.push("storage-remove");
      throw new Error("storage permission denied");
    })();
    ui.condominiumVisible = false;
  } catch {
    alerts.push("Il condominio non è stato cancellato dal server.");
  }
  assert.deepEqual(events, ["database-delete", "storage-remove"]);
  assert.equal(ui.condominiumVisible, true);
  assert.match(alerts[0], /non è stato cancellato/);
}
 
// Collect every document path over stable UUID-keyset pages and deduplicate paths.
{
  const id = (value) => uuid(value);
  const rows = Array.from({ length: 1001 }, (_, index) => ({
    id: id(index + 1),
    file_path: "workspace/condo/file-" + index + ".pdf",
  }));
  rows.push(
    { id: id(1002), file_path: " workspace/condo/file-0.pdf " },
    { id: id(1003), file_path: null },
    { id: id(1004), file_path: "" },
  );
  const requests = [];
  const paths = await collectCondominiumStoragePaths(async (cursor, limit) => {
    requests.push({ cursor, limit });
    return rows.filter((row) => cursor === null || row.id > cursor).slice(0, limit);
  });
  assert.deepEqual(requests, [{ cursor: null, limit: 1000 }, { cursor: uuid(1000), limit: 1000 }]);
  assert.equal(paths.length, 1001);
  assert.equal(paths[0], "workspace/condo/file-0.pdf");
  assert.equal(paths.at(-1), "workspace/condo/file-1000.pdf");
}

// Reproduce the offset-pagination race: deleting an earlier row shifts the next
// offset and silently skips a later document before condominium deletion.
{
  const offsetRows = Array.from({ length: 5 }, (_, index) => ({
    id: uuid(index + 1),
    file_path: "workspace/condo/file-" + (index + 1) + ".pdf",
  }));
  const firstOffsetPage = offsetRows.slice(0, 2);
  offsetRows.splice(0, 1);
  const secondOffsetPage = offsetRows.slice(2, 4);
  const oldOffsetPaths = [...firstOffsetPage, ...secondOffsetPage].map((row) => row.file_path);
  assert.deepEqual(oldOffsetPaths, [
    "workspace/condo/file-1.pdf",
    "workspace/condo/file-2.pdf",
    "workspace/condo/file-4.pdf",
    "workspace/condo/file-5.pdf",
  ]);
  assert.equal(oldOffsetPaths.includes("workspace/condo/file-3.pdf"), false,
    "the old offset scan must reproduce the skipped document");

  const keysetRows = Array.from({ length: 5 }, (_, index) => ({
    id: uuid(index + 1),
    file_path: "workspace/condo/file-" + (index + 1) + ".pdf",
  }));
  const keysetPaths = await collectCondominiumStoragePaths(async (cursor, limit) => {
    const page = keysetRows
      .filter((row) => cursor === null || row.id > cursor)
      .slice(0, limit);
    if (cursor === null) keysetRows.splice(0, 1);
    return page;
  }, 2);
  assert.deepEqual(keysetPaths, [
    "workspace/condo/file-1.pdf",
    "workspace/condo/file-2.pdf",
    "workspace/condo/file-3.pdf",
    "workspace/condo/file-4.pdf",
    "workspace/condo/file-5.pdf",
  ], "keyset pagination must not skip later rows when an earlier row is deleted");
}

// Null/malformed successful-looking pages and non-UUID IDs fail closed.
{
  await assert.rejects(
    () => collectCondominiumStoragePaths(async () => null),
    /malformed page/,
  );
  await assert.rejects(
    () => collectCondominiumStoragePaths(async () => [
      { id: "not-a-uuid", file_path: "workspace/condo/a.pdf" },
    ]),
    /valid UUID cursor/,
  );
  assert.deepEqual(await collectCondominiumStoragePaths(async () => []), []);
}

// Duplicate or non-advancing cursors must abort before deletion.
{
  await assert.rejects(
    () => collectCondominiumStoragePaths(async () => [
      { id: uuid(1), file_path: "workspace/condo/a.pdf" },
      { id: uuid(1), file_path: "workspace/condo/b.pdf" },
    ], 2),
    /strict UUID order/,
  );
}

// Legacy document rows can keep the Storage object path only in data.storagePath.
{
  const paths = await collectCondominiumStoragePaths(async () => [
    { id: uuid(1), file_path: null, data: { storagePath: "workspace/condo/legacy.pdf" } },
    { id: uuid(2), file_path: "", data: { storagePath: " workspace/condo/legacy-empty-column.pdf " } },
    { id: uuid(3), file_path: "workspace/condo/current.pdf", data: { storagePath: "workspace/condo/current.pdf" } },
    { id: uuid(4), file_path: null, data: { storagePath: "workspace/condo/current.pdf" } },
    { id: uuid(5), file_path: null, data: {} },
  ]);
  assert.deepEqual(paths, [
    "workspace/condo/legacy.pdf",
    "workspace/condo/legacy-empty-column.pdf",
    "workspace/condo/current.pdf",
  ]);

  const removed = [];
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => {},
    storagePaths: paths,
    removeBatch: async (batch) => {
      removed.push(...batch);
      return { data: batch.map((name) => ({ name })), error: null };
    },
  });
  assert.equal(outcome.storageDeleted, true);
  assert.deepEqual(removed, paths);
}

// Conflicting structured and legacy pointers must abort before either destructive operation.
{
  const events = [];
  await assert.rejects(async () => {
    const paths = await collectCondominiumStoragePaths(async () => [{
      id: uuid(1),
      file_path: "workspace/condo/current.pdf",
      data: { storagePath: "workspace/condo/older.pdf" },
    }]);
    return deleteCondominiumWithStorageCleanup({
      workspaceId: "workspace",
      deleteDatabase: async () => { events.push("database"); },
      storagePaths: paths,
      removeBatch: async () => { events.push("storage"); return { data: [], error: null }; },
    });
  }, /conflicting file_path and data\.storagePath/);
  assert.deepEqual(events, []);
}

// A present but non-string legacy path is not silently discarded.
{
  await assert.rejects(
    () => collectCondominiumStoragePaths(async () => [{
      id: uuid(1),
      file_path: null,
      data: { storagePath: { path: "workspace/condo/file.pdf" } },
    }]),
    /data\.storagePath must be a string/,
  );
}

// A later-page read error must abort before the database RPC can delete anything.
{
  const events = [];
  await assert.rejects(
    () => collectCondominiumStoragePaths(async (cursor) => {
      events.push("page:" + (cursor ?? "start"));
      if (cursor === uuid(1000)) throw new Error("second page unavailable");
      return Array.from({ length: 1000 }, (_, index) => ({
        id: uuid(index + 1),
        file_path: "file-" + (index + 1),
      }));
    }),
    /second page unavailable/,
  );
  assert.deepEqual(events, ["page:start", "page:" + uuid(1000)]);
}

// Database failure must leave Storage untouched.
{
  const events = [];
  await assert.rejects(
    () => deleteCondominiumWithStorageCleanup({
      workspaceId: "workspace",
      deleteDatabase: async () => { events.push("database"); throw new Error("RPC denied"); },
      storagePaths: ["workspace/a.pdf"],
      removeBatch: async () => { events.push("storage"); return { data: [], error: null }; },
    }),
    /RPC denied/,
  );
  assert.deepEqual(events, ["database"]);
}

// Storage cleanup is batched, failures are reported without disguising the committed DB deletion,
// and later batches are still attempted.
{
  const events = [];
  const paths = Array.from({ length: 1001 }, (_, index) => "workspace/file-" + index + ".pdf");
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => { events.push("database"); },
    storagePaths: paths,
    removeBatch: async (batch) => {
      events.push("storage:" + batch.length);
      if (batch[0] === "workspace/file-0.pdf") return { data: null, error: new Error("storage permission denied") };
      return { data: batch.map((name) => ({ name })), error: null };
    },
  });
  assert.equal(events[0], "database");
  assert.deepEqual(events.slice(1), ["storage:1000", "storage:1"]);
  assert.equal(outcome.databaseDeleted, true);
  assert.equal(outcome.storageDeleted, false);
  assert.equal(outcome.failedStoragePaths.length, 1000);
  assert.deepEqual(outcome.storageErrors, [{ message: "storage permission denied" }]);
}

// A malformed successful-looking Storage response is treated as incomplete cleanup.
{
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => {},
    storagePaths: ["workspace/a.pdf"],
    removeBatch: async () => ({ data: null, error: null }),
  });
  assert.equal(outcome.databaseDeleted, true);
  assert.equal(outcome.storageDeleted, false);
  assert.deepEqual(outcome.failedStoragePaths, ["workspace/a.pdf"]);
}

// An empty success-shaped response does not confirm deletion of a requested object.
{
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => {},
    storagePaths: ["workspace/a.pdf"],
    removeBatch: async () => ({ data: [], error: null }),
  });
  assert.equal(outcome.databaseDeleted, true);
  assert.equal(outcome.storageDeleted, false);
  assert.deepEqual(outcome.failedStoragePaths, ["workspace/a.pdf"]);
  assert.match(outcome.storageErrors[0].message, /did not confirm removal/i);
}

// A partial success-shaped response reports only the paths not confirmed by Storage.
{
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => {},
    storagePaths: ["workspace/a.pdf", "workspace/b.pdf", "workspace/c.pdf"],
    removeBatch: async () => ({
      data: [{ name: "workspace/a.pdf" }, { name: "workspace/c.pdf" }],
      error: null,
    }),
  });
  assert.equal(outcome.databaseDeleted, true);
  assert.equal(outcome.storageDeleted, false);
  assert.deepEqual(outcome.failedStoragePaths, ["workspace/b.pdf"]);
}

// A response containing an unrelated object path confirms none of the requested paths.
{
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => {},
    storagePaths: ["workspace/a.pdf", "workspace/b.pdf"],
    removeBatch: async () => ({ data: [{ name: "workspace/other.pdf" }], error: null }),
  });
  assert.equal(outcome.storageDeleted, false);
  assert.deepEqual(outcome.failedStoragePaths, ["workspace/a.pdf", "workspace/b.pdf"]);
}

// Refuse cross-workspace, prefix-lookalike, legacy, and traversal paths before any destructive operation.
{
  const events = [];
  await assert.rejects(
    () => deleteCondominiumWithStorageCleanup({
      workspaceId: "workspace-a",
      deleteDatabase: async () => { events.push("database"); },
      storagePaths: [
        "workspace-a/condominium-a/document.pdf",
        "workspace-b/condominium-b/private.pdf",
        "workspace-a-evil/condominium-a/document.pdf",
        "workspace-a/../workspace-b/private.pdf",
        "workspace-a/condominium-a\\secret.pdf",
        "workspace-a//malformed.pdf",
        "legacy/document.pdf",
      ],
      removeBatch: async (batch) => {
        events.push("storage:" + batch.length);
        return { data: batch.map((name) => ({ name })), error: null };
      },
    }),
    /do not belong to workspace workspace-a/,
  );
  assert.deepEqual(events, [], "unsafe paths must abort before database or Storage deletion");
}

// Empty paths are a successful no-op after the database transaction.
{
  const events = [];
  const outcome = await deleteCondominiumWithStorageCleanup({
    workspaceId: "workspace",
    deleteDatabase: async () => { events.push("database"); },
    storagePaths: [],
    removeBatch: async () => { events.push("storage"); return { data: [], error: null }; },
  });
  assert.deepEqual(events, ["database"]);
  assert.deepEqual(outcome, {
    databaseDeleted: true,
    storageDeleted: true,
    failedStoragePaths: [],
    storageErrors: [],
  });
}

// Verify the production wiring and ensure the UI does not report a total deletion failure
// after the database RPC has committed.
{
  const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
  const deletion = await readFile(new URL("../src/lib/condominiumStorageDeletion.mjs", import.meta.url), "utf8");
  const upload = await readFile(new URL("../src/lib/documentStorageUpload.js", import.meta.url), "utf8");
  const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const deletionMigration = await readFile(new URL("../supabase/rebuild/proposed-forward-migrations/20261201190000_atomic_condominium_delete_storage_snapshot.sql", import.meta.url), "utf8");
  const outboxMigration = await readFile(new URL("../supabase/rebuild/proposed-forward-migrations/20261201200000_durable_condominium_storage_cleanup_outbox.sql", import.meta.url), "utf8");

  const start = backend.indexOf("export async function deleteCondominium(");
  const end = backend.indexOf("export async function deleteCondominiumUnit(", start);
  assert.ok(start >= 0 && end > start, "Backend condominium delete function must exist.");
  const backendBody = backend.slice(start, end);
  assert.ok(backend.includes('import { parseCondominiumStorageDeletionJob, drainCondominiumStorageCleanupOutbox } from "./condominiumStorageDeletion.mjs";'));
  assert.ok(backendBody.includes('rpc("delete_condominium_with_storage_paths"'));
  assert.ok(backendBody.includes("parseCondominiumStorageDeletionJob(data)"));
  assert.ok(backendBody.includes("runCondominiumStorageCleanupRecovery(workspaceId, deletionJob.cleanupId, 5)"));
  assert.ok(backend.includes("runCondominiumStorageCleanupRecovery(workspaceId, null, 1)"),
    "workspace hydration must retry durable cleanup after a lost delete-RPC response");
  assert.equal(backendBody.includes("collectCondominiumStoragePaths"), false,
    "the client must not scan document pages outside the atomic deletion RPC");
  assert.equal(backendBody.includes('.from("documents")'), false,
    "the client must not read document pages outside the atomic deletion RPC");
  assert.equal(backendBody.includes('rpc("delete_condominium"'), false,
    "the Storage-aware path must not use the legacy void deletion RPC");

  assert.match(upload, /export function getUnconfirmedStorageRemovalPaths/);
  assert.match(deletion, /import\s*\{\s*getUnconfirmedStorageRemovalPaths\s*\}\s*from\s*["']\.\/documentStorageUpload\.js["']/);
  assert.match(deletion, /getUnconfirmedStorageRemovalPaths\(result\?\.data,\s*batch\)/);
  assert.match(main, /deletionOutcome\s*=\s*await deleteCondominiumBackend/);
  assert.match(main, /if\s*\(deletionOutcome\s*&&\s*!deletionOutcome\.storageDeleted\)/);
  assert.match(main, /setCondominiums\(\(current\)\s*=>\s*current\.filter/);
  assert.ok(deletionMigration.includes("CREATE OR REPLACE FUNCTION public.delete_condominium_with_storage_paths"));
  assert.ok(deletionMigration.includes("SECURITY DEFINER\nSET search_path TO ''"));
  assert.ok(deletionMigration.includes("FOR UPDATE"));
  assert.ok(deletionMigration.includes("PERFORM private.delete_condominium"));
  assert.ok(deletionMigration.includes("GRANT EXECUTE ON FUNCTION public.delete_condominium_with_storage_paths(uuid, bigint, text)"));
  assert.ok(deletionMigration.includes("TO authenticated"));
  assert.ok(outboxMigration.includes("CREATE TABLE private.condominium_storage_cleanup_jobs"));
  assert.ok(outboxMigration.includes("CREATE TABLE private.condominium_storage_cleanup_items"));
  assert.ok(outboxMigration.includes("CREATE OR REPLACE FUNCTION public.claim_condominium_storage_cleanup"));
  assert.ok(outboxMigration.includes("CREATE OR REPLACE FUNCTION public.acknowledge_condominium_storage_cleanup"));
  assert.ok(outboxMigration.includes("lease_expires_at"));
  assert.ok(outboxMigration.includes("REVOKE ALL ON TABLE"));
  assert.ok(outboxMigration.includes("GRANT EXECUTE ON FUNCTION public.claim_condominium_storage_cleanup(uuid, uuid, integer)\n  TO authenticated"));
  assert.ok(packageJson.scripts.test.includes("test-condominium-storage-delete-outcome.mjs"));
}

console.log("Condominium storage deletion pagination and partial-outcome runtime regression: PASS");
