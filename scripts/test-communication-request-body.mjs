import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCommunicationRequestBody } from "../supabase/functions/_shared/communication-request-body.mjs";

const valid = parseCommunicationRequestBody(JSON.stringify({
  communicationId: 12,
  workspaceId: "workspace-1",
}));
assert.deepEqual(valid, {
  ok: true,
  value: { communicationId: 12, workspaceId: "workspace-1" },
});

const invalidBodies = [
  "",
  " ",
  "{",
  "{\"communicationId\":",
  "not-json",
  "undefined",
  "null",
  "[]",
  "[{\"communicationId\":12}]",
  "\"12\"",
  "12",
  "true",
  "false",
];
for (const body of invalidBodies) {
  assert.deepEqual(
    parseCommunicationRequestBody(body),
    { ok: false },
    "Malformed or non-object JSON must be rejected: " + JSON.stringify(body),
  );
}

const source = await readFile(
  new URL("../supabase/functions/bethag-send-email/index.ts", import.meta.url),
  "utf8",
);
const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const bodyParsePosition = source.indexOf("parseCommunicationRequestBody(await req.text())");
const malformedBodyResponsePosition = source.indexOf('if (!parsedBody.ok) return json({ error: "Corpo JSON non valido." }, 400)');
const idValidationPosition = source.indexOf("parseCommunicationLegacyId(payload.communicationId)");
const communicationLookupPosition = source.indexOf('.from("communications")');
const recipientPreparationPosition = source.indexOf('rpc("prepare_communication_recipients"');
const providerDeliveryPosition = source.indexOf('fetch("https://api.resend.com/emails"');

assert.ok(bodyParsePosition >= 0, "active email Edge Function must parse request text through the tested helper");
assert.ok(malformedBodyResponsePosition > bodyParsePosition, "invalid JSON must return HTTP 400 immediately after parsing");
assert.ok(idValidationPosition > malformedBodyResponsePosition, "identifier validation must follow JSON-object validation");
assert.ok(communicationLookupPosition > idValidationPosition, "communication lookup must follow request validation");
assert.ok(recipientPreparationPosition > idValidationPosition, "recipient preparation must follow request validation");
assert.ok(providerDeliveryPosition > idValidationPosition, "provider delivery must follow request validation");
assert.ok(!source.includes("await req.json()"), "the active handler must not bypass the tested malformed-body guard");
assert.equal(
  packageJson.scripts.test.split("scripts/test-communication-request-body.mjs").length - 1,
  1,
  "malformed request-body regression must be registered exactly once in npm test",
);

console.log("Communication malformed JSON request-body runtime regression: PASS");
