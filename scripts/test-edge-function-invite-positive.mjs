import assert from "node:assert/strict";

const originalFetch = globalThis.fetch;
const originalServe = Deno.serve;
let handler;
let memberRole = "Proprietario";
let portalPayload;
let invitedEmail;
let memberUpdateRows = [{ id: "member-uuid" }];
let membershipLookupCount = 0;

Deno.env.set("SUPABASE_URL", "https://mock.supabase.test");
Deno.env.set("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_mock");
Deno.env.set("SUPABASE_SECRET_KEY", "sb_secret_mock");

globalThis.fetch = async (input, init = {}) => {
  // Supabase's custom fetch receives a standards-compliant Request after the
  // modern secret-key Authorization header is removed.
  const request = new Request(input, init);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const requestBody = await request.clone().text();
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.pathname === "/auth/v1/user" && method === "GET") return json({ id: "qa-admin-id", email: "admin@example.test", role: "authenticated" });
  if (url.pathname === "/auth/v1/invite" && method === "POST") {
    const body = JSON.parse(requestBody || "{}"); invitedEmail = body.email;
    return json({ id: "11111111-1111-4111-8111-111111111111", email: body.email, app_metadata: {}, user_metadata: {} });
  }
  if (url.pathname.startsWith("/auth/v1/admin/users/") && method === "PUT") return json({ id: url.pathname.split("/").pop() });
  if (url.pathname === "/rest/v1/workspace_members" && method === "GET") { membershipLookupCount++; return json({ workspace_id: "workspace-test", role: "admin", active: true }); }
  if (url.pathname === "/rest/v1/condominiums" && method === "GET") return json({ id: "condo-uuid", workspace_id: "workspace-test", legacy_id: 77, name: "Condominio test" });
  if (url.pathname === "/rest/v1/condominium_members" && method === "GET") return json({ id: "member-uuid", condominium_id: "condo-uuid", user_id: null, name: "Mario Rossi", email: "mario@example.test", role: "resident", active: true, permissions: [], data: { apartment: "12", role: memberRole }, legacy_id: 12, unit_id: "unit-uuid" });
  if (url.pathname === "/rest/v1/profiles" && method === "GET") return json({ role: "resident" });
  if (url.pathname === "/rest/v1/profiles" && method === "POST") { const body = JSON.parse(requestBody || "{}"); return json({ id: body.id }, 201); }
  if (url.pathname === "/rest/v1/condominium_members" && method === "PATCH") return json(memberUpdateRows, 200);
  if (url.pathname === "/rest/v1/portal_access" && method === "POST") {
    portalPayload = JSON.parse(requestBody || "null");
    return json({}, 201);
  }
  throw new Error("Unexpected mocked Supabase request: " + method + " " + url.pathname + url.search);
};

(Deno).serve = ((callback) => { handler = callback; return { finished: Promise.resolve() }; });
try {
  await import("../supabase/functions/bethag-invite-resident/index.ts?positive-invite-test");
} finally {
  Deno.serve = originalServe;
}
assert.equal(typeof handler, "function", "Edge Function handler was not captured");

async function runScenario(role, expectedPermissions) {
  memberRole = role;
  memberUpdateRows = [{ id: "member-uuid" }];
  portalPayload = undefined;
  invitedEmail = undefined;
  const response = await handler(new Request("https://mock.supabase.test/functions/v1/bethag-invite-resident", {
    method: "POST",
    headers: { Authorization: "Bearer mock-user-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "workspace-test", condominiumId: 77, legacyId: 12 }),
  }));
  const body = await response.json();
  assert.equal(response.status, 200, role + " invite should succeed: " + JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(body.invited, true);
  assert.equal(invitedEmail, "mario@example.test");
  assert.deepEqual(portalPayload.permissions, expectedPermissions, role + " portal permissions mismatch");
  assert.equal(portalPayload.role, "resident");
  assert.equal(portalPayload.workspace_id, "workspace-test");
}

async function runInvalidIdScenario(overrides, label) {
  memberRole = "Proprietario";
  memberUpdateRows = [{ id: "member-uuid" }];
  membershipLookupCount = 0;
  portalPayload = undefined;
  invitedEmail = undefined;
  const response = await handler(new Request("https://mock.supabase.test/functions/v1/bethag-invite-resident", {
    method: "POST",
    headers: { Authorization: "Bearer mock-user-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "workspace-test", condominiumId: 77, legacyId: 12, ...overrides }),
  }));
  const body = await response.json();
  assert.equal(response.status, 400, label + " must be rejected as invalid input: " + JSON.stringify(body));
  assert.equal(membershipLookupCount, 0, label + " must be rejected before workspace membership lookup");
  assert.equal(invitedEmail, undefined, label + " must not send an Auth invitation");
  assert.equal(portalPayload, undefined, label + " must not create portal access");
}

async function runMissingMemberScenario() {
  memberRole = "Proprietario";
  memberUpdateRows = [];
  portalPayload = undefined;
  invitedEmail = undefined;
  const response = await handler(new Request("https://mock.supabase.test/functions/v1/bethag-invite-resident", {
    method: "POST",
    headers: { Authorization: "Bearer mock-user-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "workspace-test", condominiumId: 77, legacyId: 12 }),
  }));
  const body = await response.json();
  assert.equal(response.status, 409, "a zero-row member link must not produce a successful portal invitation: " + JSON.stringify(body));
  assert.equal(body.invitationSent, true, "the response must disclose that Auth invitation had already been sent");
  assert.match(body.error, /L'invito e-mail potrebbe essere già stato inviato/);
  assert.match(body.error, /Nessun accesso al portale è stato creato/i);
  assert.equal(invitedEmail, "mario@example.test", "the test must exercise the race after Auth invitation");
  assert.equal(portalPayload, undefined, "zero-row member linking must stop before portal_access upsert");
  memberUpdateRows = [{ id: "member-uuid" }];
}

async function runRejectedScenario(role) {
  memberRole = role;
  memberUpdateRows = [{ id: "member-uuid" }];
  portalPayload = undefined;
  invitedEmail = undefined;
  const response = await handler(new Request("https://mock.supabase.test/functions/v1/bethag-invite-resident", {
    method: "POST",
    headers: { Authorization: "Bearer mock-user-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "workspace-test", condominiumId: 77, legacyId: 12 }),
  }));
  const body = await response.json();
  assert.equal(response.status, 409, "Unknown qualification must fail closed: " + JSON.stringify(body));
  assert.equal(invitedEmail, undefined, "Unknown qualification must not create/invite an Auth user");
  assert.equal(portalPayload, undefined, "Unknown qualification must not create portal access");
}

try {
  await runScenario("Proprietario", ["documenti", "verbali", "regolamento", "pagamenti_ordinari", "pagamenti_straordinari", "assemblee", "comunicazioni"]);
  console.log("PASS: positive owner invitation and portal permissions");
  await runScenario("Inquilino", ["pagamenti_ordinari", "comunicazioni", "regolamento"]);
  console.log("PASS: positive tenant invitation and restricted portal permissions");
  await runRejectedScenario("resident");
  console.log("PASS: unknown qualification rejected before invitation and portal writes");
  await runMissingMemberScenario();
  console.log("PASS: zero-row resident link fails closed before portal access upsert");
  await runInvalidIdScenario({ legacyId: 12.5 }, "fractional member ID");
  await runInvalidIdScenario({ legacyId: true }, "boolean member ID");
  await runInvalidIdScenario({ condominiumId: "1e2" }, "scientific-notation condominium ID");
  await runInvalidIdScenario({ condominiumId: 9007199254740992 }, "unsafe condominium ID");
  console.log("PASS: malformed, fractional, coerced and unsafe resident invitation IDs rejected before database lookup");
} finally {
  globalThis.fetch = originalFetch;
}
console.log("PASS: invite flow tested with mocked Auth/DB; no real emails or project writes.");
