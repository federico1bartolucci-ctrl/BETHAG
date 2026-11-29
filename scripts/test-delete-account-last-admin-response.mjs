import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createDeleteAccountFailureResponse,
  createDeleteAccountInternalErrorResponse,
  DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE,
  LAST_ACTIVE_WORKSPACE_ADMIN_MESSAGE,
} from "../supabase/functions/_shared/delete-account-error-response.js";

async function readResponse(response) {
  return { status: response.status, body: await response.json() };
}

test("a confirmed last-admin race returns an actionable HTTP 409", async () => {
  const result = await readResponse(
    createDeleteAccountFailureResponse(
      { message: "Database error deleting user" },
      { lastActiveWorkspaceAdmin: true },
    ),
  );

  assert.equal(result.status, 409);
  assert.equal(result.body.error, LAST_ACTIVE_WORKSPACE_ADMIN_MESSAGE);
});

test("the stable database guard marker also maps to HTTP 409", async () => {
  const result = await readResponse(
    createDeleteAccountFailureResponse({
      message: "Database error deleting user: LAST_ACTIVE_WORKSPACE_ADMIN",
    }),
  );

  assert.equal(result.status, 409);
  assert.equal(result.body.error, LAST_ACTIVE_WORKSPACE_ADMIN_MESSAGE);
});

test("an unrelated Auth deletion failure returns a generic HTTP 500", async () => {
  const internalMessage = "Database error deleting user";
  const result = await readResponse(
    createDeleteAccountFailureResponse(
      { message: internalMessage },
      { lastActiveWorkspaceAdmin: false },
    ),
  );

  assert.equal(result.status, 500);
  assert.equal(result.body.error, DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE);
  assert.doesNotMatch(JSON.stringify(result.body), /Database error deleting user/);
});

test("database schema and provider details are not exposed to the caller", async () => {
  const internalMessage =
    'relation "public.user_security_settings" does not exist; schema cache lookup failed';
  const result = await readResponse(
    createDeleteAccountFailureResponse({ message: internalMessage }),
  );

  assert.equal(result.status, 500);
  assert.equal(result.body.error, DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE);
  assert.doesNotMatch(JSON.stringify(result.body), /user_security_settings|schema cache|relation/);
});

test("internal lookup failures use the same generic HTTP 500 response", async () => {
  const result = await readResponse(createDeleteAccountInternalErrorResponse());

  assert.equal(result.status, 500);
  assert.equal(result.body.error, DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE);
});

test("an empty Auth error keeps a stable generic HTTP 500 fallback", async () => {
  const result = await readResponse(createDeleteAccountFailureResponse(null));

  assert.equal(result.status, 500);
  assert.equal(result.body.error, DELETE_ACCOUNT_INTERNAL_ERROR_MESSAGE);
});

test("delete-account logs internal failures and never returns provider messages", async () => {
  const handler = await readFile(
    "supabase/functions/delete-account/index.ts",
    "utf8",
  );
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));

  const securityStart = handler.indexOf("if (securityError)");
  const personalCodeStart = handler.indexOf("if (security?.personal_code_enabled)", securityStart);
  assert.ok(securityStart >= 0 && personalCodeStart > securityStart);
  const securityBranch = handler.slice(securityStart, personalCodeStart);
  assert.match(securityBranch, /console\.error/);
  assert.match(securityBranch, /createDeleteAccountInternalErrorResponse/);
  assert.doesNotMatch(securityBranch, /securityError\.message/);

  const verifyStart = handler.indexOf("if (verifyError)");
  const validStart = handler.indexOf("if (valid !== true)", verifyStart);
  assert.ok(verifyStart >= 0 && validStart > verifyStart);
  const verifyBranch = handler.slice(verifyStart, validStart);
  assert.match(verifyBranch, /console\.error/);
  assert.match(verifyBranch, /createDeleteAccountInternalErrorResponse/);

  const precheckStart = handler.indexOf("let lastActiveWorkspaceAdmin;");
  const precheckCatch = handler.indexOf("catch (error)", precheckStart);
  const precheckEnd = handler.indexOf("if (lastActiveWorkspaceAdmin)", precheckCatch);
  assert.ok(precheckCatch > precheckStart && precheckEnd > precheckCatch);
  const precheckBranch = handler.slice(precheckCatch, precheckEnd);
  assert.match(precheckBranch, /console\.error/);
  assert.match(precheckBranch, /createDeleteAccountInternalErrorResponse/);
  assert.doesNotMatch(precheckBranch, /error\.message/);

  const failureStart = handler.indexOf("if (deleteError)");
  const successStart = handler.indexOf("return Response.json({ success: true })", failureStart);
  assert.ok(failureStart >= 0 && successStart > failureStart);
  const failureBranch = handler.slice(failureStart, successStart);
  assert.match(failureBranch, /console\.error/);
  assert.match(failureBranch, /createDeleteAccountFailureResponse/);

  assert.equal(
    packageJson.scripts.test.split("test-delete-account-last-admin-response.mjs").length - 1,
    1,
    "the extended runtime regression must remain registered exactly once in npm test",
  );
});

test("delete-account rechecks current admin memberships after Auth deletion fails", async () => {
  const handler = await readFile(
    "supabase/functions/delete-account/index.ts",
    "utf8",
  );
  const failureStart = handler.indexOf("if (deleteError)");
  const successStart = handler.indexOf("return Response.json({ success: true })", failureStart);

  assert.ok(failureStart >= 0, "Auth delete failure branch must exist.");
  assert.ok(successStart > failureStart, "Auth success response must follow the failure branch.");

  const failureBranch = handler.slice(failureStart, successStart);
  assert.match(
    handler,
    /createDeleteAccountFailureResponse/,
    "The Edge Function must use the tested response helper.",
  );
  assert.match(
    failureBranch,
    /hasLastActiveWorkspaceAdmin\(ctx\.supabaseAdmin,\s*userId\)/,
    "The failure branch must re-evaluate the invariant with the service-role SQL snapshot RPC.",
  );
  assert.match(
    handler,
    /hasLastActiveWorkspaceAdmin\(ctx\.supabaseAdmin,\s*userId\)/,
    "The pre-delete and post-failure checks must use the single-statement SQL RPC.",
  );
  assert.doesNotMatch(
    handler,
    /from\(["']workspace_members["']\)/,
    "The Edge Function must not use a paginated client-side workspace membership scan.",
  );
  assert.match(
    failureBranch,
    /lastActiveWorkspaceAdmin/,
    "The verified post-failure state must control the conflict response.",
  );
});
