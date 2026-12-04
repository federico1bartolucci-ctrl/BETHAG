import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uploadTemporaryStorageFiles } from "../src/lib/temporaryStorageUpload.mjs";

const files = [{ name: "first.pdf" }, { name: "second.pdf" }];
const uploaded = [];
const removed = [];
await assert.rejects(
  uploadTemporaryStorageFiles(files, {
    createRecord: file => ({ name: file.name, path: "workspace/" + file.name }),
    uploadFile: async file => {
      if (file.name === "second.pdf") throw new Error("simulated second upload failure");
      uploaded.push(file.name);
    },
    removeFile: async path => { removed.push(path); },
  }),
  error => error.message === "simulated second upload failure" && error.cleanupWarnings === undefined,
);
assert.deepEqual(uploaded, ["first.pdf"]);
assert.deepEqual(removed, ["workspace/first.pdf"], "every successful earlier upload must be rolled back");

const rollbackFailure = await uploadTemporaryStorageFiles(files, {
  createRecord: file => ({ name: file.name, path: "workspace/" + file.name }),
  uploadFile: async file => {
    if (file.name === "second.pdf") throw new Error("second upload failed");
  },
  removeFile: async () => { const error = new Error("Storage unavailable"); error.status = 403; throw error; },
}).then(() => null, error => error);
assert.ok(rollbackFailure);
assert.equal(rollbackFailure.cause.message, "second upload failed");
assert.equal(rollbackFailure.cleanupWarnings.length, 1);
assert.equal(rollbackFailure.cleanupWarnings[0].path, "workspace/first.pdf");

const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.equal((backend.match(/uploadTemporaryStorageFiles\(/g) || []).length, 2, "both temporary upload entry points must use rollback helper");
assert.ok(backend.includes("removeFile: deleteWorkspaceStoredFile"));
assert.ok(packageJson.scripts.test.includes("test-temporary-storage-upload-rollback.mjs"));
console.log("Temporary AI Storage partial-upload rollback regression: PASS");
