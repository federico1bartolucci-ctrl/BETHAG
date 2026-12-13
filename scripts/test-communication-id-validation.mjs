import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCommunicationLegacyId } from "../supabase/functions/_shared/communication-legacy-id.mjs";

assert.equal(Number(true), 1);
assert.equal(Number(["1"]), 1);
assert.equal(Number("1e3"), 1000);
assert.equal(Number("1.0"), 1);

const valid = [
  [1, 1],
  [1.0, 1],
  ["1", 1],
  [" 001 ", 1],
  ["9007199254740991", Number.MAX_SAFE_INTEGER],
];
for (const [input, expected] of valid) assert.equal(parseCommunicationLegacyId(input), expected);

const invalid = [
  undefined, null, true, false, [], ["1"], {}, "", "   ", "0", 0, -1, "-1",
  1.5, "1.5", "1.0", "1e3", "+1", "1abc", Number.NaN, Number.POSITIVE_INFINITY,
  Number.MAX_SAFE_INTEGER + 1, "9007199254740992",
];
for (const input of invalid) {
  assert.equal(parseCommunicationLegacyId(input), null, `Expected rejection for ${String(input)}`);
}

const source = await readFile("supabase/functions/bethag-send-email/index.ts", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const parsePosition = source.indexOf("parseCommunicationLegacyId(payload.communicationId)");
const bodyParsePosition = source.indexOf("parseCommunicationRequestBody(await req.text())");
const lookupPosition = source.indexOf('.from("communications")');
const preparePosition = source.indexOf('rpc("prepare_communication_recipients"');
const providerPosition = source.indexOf('fetch("https://api.resend.com/emails"');
assert.ok(bodyParsePosition >= 0, "active email Edge Function must validate JSON body shape");
assert.ok(parsePosition > bodyParsePosition, "identifier validation must follow JSON-object validation");
assert.ok(lookupPosition > parsePosition, "communication lookup must follow strict ID validation");
assert.ok(preparePosition > parsePosition, "recipient preparation must follow strict ID validation");
assert.ok(providerPosition > parsePosition, "provider delivery must follow strict ID validation");
assert.ok(!source.includes("Number(payload.communicationId)"), "coercive communication ID parsing must be removed");
assert.ok(source.includes('typeof payload.workspaceId === "string"'), "workspace ID must be a string");
assert.equal(packageJson.scripts.test.split("scripts/test-communication-id-validation.mjs").length - 1, 1,
  "communication ID regression must be registered exactly once in npm test");
console.log("Communication legacy-ID strict input runtime regression: PASS");
