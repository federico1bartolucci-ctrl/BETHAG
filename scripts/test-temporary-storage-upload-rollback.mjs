import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uploadTemporaryStorageFiles, assertTemporaryStorageRemoval } from "../src/lib/temporaryStorageUpload.mjs";

const files = [{ name: "first.pdf" }, { name: "second.pdf" }];
const uploaded = [];
const removed = [];
const committedBeforeResponseLoss = new Set();
await assert.rejects(
  uploadTemporaryStorageFiles(files, {
    createRecord: file => ({ name: file.name, path: "workspace/" + file.name }),
    uploadFile: async (file, record) => {
      if (file.name === "second.pdf") {
        committedBeforeResponseLoss.add(record.path);
        throw new Error("simulated second upload response loss after commit");
      }
      uploaded.push(file.name);
      return { data: { path: record.path }, error: null };
    },
    removeFile: async path => { removed.push(path); committedBeforeResponseLoss.delete(path); },
  }),
  error => error.message === "simulated second upload response loss after commit" && error.cleanupWarnings === undefined,
);
assert.deepEqual(uploaded, ["first.pdf"]);
assert.deepEqual(removed, ["workspace/first.pdf", "workspace/second.pdf"], "rollback must include earlier uploads and the currently attempted path whose response may have been lost");
assert.equal(committedBeforeResponseLoss.size, 0, "an upload committed before its response was lost must also be removed");

const rollbackFailure = await uploadTemporaryStorageFiles(files, {
  createRecord: file => ({ name: file.name, path: "workspace/" + file.name }),
  uploadFile: async file => {
    if (file.name === "second.pdf") throw new Error("second upload failed");
    return { data: { path: "workspace/" + file.name }, error: null };
  },
  removeFile: async () => { const error = new Error("Storage unavailable"); error.status = 403; throw error; },
}).then(() => null, error => error);
assert.ok(rollbackFailure);
assert.equal(rollbackFailure.cause.message, "second upload failed");
assert.equal(rollbackFailure.cleanupWarnings.length, 2);
assert.deepEqual(rollbackFailure.cleanupWarnings.map(item => item.path), ["workspace/first.pdf", "workspace/second.pdf"]);

const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal((backend.match(/uploadTemporaryStorageFiles\(/g) || []).length, 2, "both temporary upload entry points must use rollback helper");
assert.ok(backend.includes("removeFile: deleteWorkspaceStoredFile"));
assert.ok(backend.includes("assertTemporaryStorageRemoval(response, path)"), "production cleanup must validate the Storage removal response");
assert.ok(packageJson.scripts.test.includes("test-temporary-storage-upload-rollback.mjs"));
console.log("Temporary AI Storage partial-upload rollback regression: PASS");

const nullSuccessRemoved = [];
await assert.rejects(
  uploadTemporaryStorageFiles([{ name: "unconfirmed.pdf" }], {
    createRecord: file => ({ name: file.name, path: "workspace/" + file.name }),
    uploadFile: async () => ({ data: null, error: null }),
    removeFile: async path => { nullSuccessRemoved.push(path); },
  }),
  error => error.message.includes("non ha confermato il percorso caricato"),
);
assert.deepEqual(nullSuccessRemoved, ["workspace/unconfirmed.pdf"], "null data with null error must trigger rollback");
console.log("Temporary AI Storage unconfirmed-success response regression: PASS");

assert.equal(assertTemporaryStorageRemoval({ data: [{ name: "workspace/confirmed.pdf" }], error: null }, "workspace/confirmed.pdf"), true);
assert.throws(
  () => assertTemporaryStorageRemoval({ data: null, error: null }, "workspace/orphan.pdf"),
  /non ha restituito una conferma valida/,
  "null data with null error must not be treated as successful deletion",
);
assert.throws(
  () => assertTemporaryStorageRemoval({ data: [{ name: "workspace/other.pdf" }], error: null }, "workspace/orphan.pdf"),
  /non ha confermato la rimozione/,
  "a partial removal response must identify the requested path as unconfirmed",
);
console.log("Temporary AI Storage removal-confirmation regression: PASS");
