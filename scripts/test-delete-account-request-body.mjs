import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDeleteAccountRequestBody } from "../supabase/functions/_shared/delete-account-request-body.js";

let jsonCalls = 0;
const requestFor = (value) => ({
  async json() {
    jsonCalls += 1;
    if (value instanceof Error) throw value;
    return value;
  },
});

for (const [label, value] of [
  ["null", null],
  ["array", []],
  ["string", "ELIMINA"],
  ["number", 1],
  ["boolean", true],
]) {
  const parsed = await parseDeleteAccountRequestBody(requestFor(value));
  assert.deepEqual(parsed, { ok: false, reason: "invalid-shape" }, label + " JSON root must be rejected");
}

const invalidJson = await parseDeleteAccountRequestBody(requestFor(new SyntaxError("Unexpected token")));
assert.deepEqual(invalidJson, { ok: false, reason: "invalid-json" });

const valid = await parseDeleteAccountRequestBody(requestFor({
  confirmation: "ELIMINA",
  securityCode: " 1234 ",
}));
assert.equal(valid.ok, true);
assert.deepEqual(valid.body, { confirmation: "ELIMINA", securityCode: " 1234 " });
assert.equal(jsonCalls, 7, "the request body must be read exactly once per parse attempt");

const handler = await readFile("supabase/functions/delete-account/index.ts", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.match(handler, /parseDeleteAccountRequestBody\(req\)/, "delete-account handler must use the shared body parser");
const parserIndex = handler.indexOf("parseDeleteAccountRequestBody(req)");
const invalidResponseIndex = handler.indexOf("if (parsedBody.ok === false)");
const confirmationIndex = handler.indexOf("body.confirmation");
const securityReadIndex = handler.indexOf('.from("user_security_settings")');
const deleteIndex = handler.indexOf("auth.admin.deleteUser");
assert.ok(parserIndex >= 0 && invalidResponseIndex > parserIndex, "invalid JSON roots must be rejected immediately after parsing");
assert.ok(confirmationIndex > invalidResponseIndex, "confirmation validation must follow body-shape validation");
assert.ok(securityReadIndex > confirmationIndex, "security settings must not be queried for malformed bodies");
assert.ok(deleteIndex > securityReadIndex, "account deletion must remain after all request validation");
assert.ok(packageJson.scripts.test.includes("test-delete-account-request-body.mjs"), "regression must be included in npm test");
assert.equal(packageJson.scripts.test.split("test-delete-account-request-body.mjs").length - 1, 1, "regression must be registered exactly once");

console.log("PASS delete-account request-body regression: malformed JSON and non-object JSON roots are rejected before security lookup or account deletion.");
