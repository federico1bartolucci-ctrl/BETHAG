import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createDeleteAccountInternalErrorResponse,
  DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE,
} from "../supabase/functions/_shared/delete-account-error-response.js";

const source = await readFile("supabase/functions/delete-account/index.ts", "utf8");
const verifyStart = source.indexOf("if (verifyError)");
const invalidCodeStart = source.indexOf("if (valid !== true)", verifyStart);
assert.ok(verifyStart >= 0 && invalidCodeStart > verifyStart,
  "security-code RPC error branch must precede invalid-code handling");
const verifyBranch = source.slice(verifyStart, invalidCodeStart);
assert.match(verifyBranch, /console\.error/, "verification details must remain in server-side logs");
assert.match(verifyBranch, /createDeleteAccountInternalErrorResponse/,
  "verification failures must use the shared generic HTTP 500 response");
assert.doesNotMatch(verifyBranch, /verifyError\.message/,
  "provider details must not be returned to the caller");

const response = createDeleteAccountInternalErrorResponse();
assert.equal(response.status, 500);
assert.deepEqual(await response.json(), { error: DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE });

assert.match(source, /if \(valid !== true\)[\s\S]*?status: 403|Response\.json\(\{ error: "Codice personale di sicurezza non valido\." \}, \{ status: 403 \}\)/,
  "incorrect security codes return forbidden");
console.log("Delete-account security code RPC generic-error checks passed.");
