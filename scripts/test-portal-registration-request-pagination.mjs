import assert from "node:assert/strict";
import { loadPortalRegistrationRequests } from "../src/lib/portalRegistrationRequestPagination.ts";

const workspaceA = "20000000-0000-4000-8000-000000000001";
const workspaceB = "20000000-0000-4000-8000-000000000002";

function uuid(prefix, number) {
  return prefix + "-0000-4000-8000-" + String(number).padStart(12, "0");
}

function request(id, workspace_id, condominium_name, status = "pending", created_at = "2026-12-01T09:00:00.000Z") {
  return { id, workspace_id, condominium_name, status, created_at, email: id + "@example.invalid", full_name: id };
}

const bulk = Array.from({ length: 1001 }, (_, index) =>
  request(uuid("60000000", index + 1), workspaceA, "Condominio A")
);
const allRows = [
  request(uuid("50000000", 1), workspaceA, "Condominio A", "pending", "2026-12-01T10:00:00.000Z"),
  request(uuid("50000000", 2), workspaceB, "Condominio B"),
  request(uuid("50000000", 3), null, "Condominio A", "pending", "2026-12-01T11:00:00.000Z"),
  request(uuid("50000000", 4), null, "Condominio B"),
  request(uuid("50000000", 5), null, "Shared", "email_mismatch", "2026-12-01T12:00:00.000Z"),
  request(uuid("50000000", 6), null, "Archived"),
  request(uuid("50000000", 7), workspaceA, "Condominio A", "approved"),
  ...bulk,
];

const activeNames = new Map([
  [workspaceA, new Set(["condominio a", "shared"])],
  [workspaceB, new Set(["condominio b", "shared"])],
]);

function makeClient({ failAfterCursor = undefined, malformed = false, override = null, unauthorizedWorkspace = null } = {}) {
  const calls = [];
  return {
    calls,
    from() {
      throw new Error("Portal registration listing must use one scoped RPC, not separate table queries.");
    },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name !== "list_portal_registration_requests") {
        return { data: null, error: new Error("Unexpected RPC: " + name) };
      }
      if (args.p_workspace_id === unauthorizedWorkspace) {
        return { data: null, error: new Error("FORBIDDEN") };
      }
      if (failAfterCursor !== undefined && args.p_after_id === failAfterCursor) {
        return { data: null, error: new Error("page failed") };
      }
      if (malformed) return { data: null, error: null };
      if (override) return override(args);

      const names = activeNames.get(args.p_workspace_id) || new Set();
      const visible = allRows
        .filter((row) => row.status === "pending" || row.status === "email_mismatch")
        .filter((row) =>
          row.workspace_id === args.p_workspace_id ||
          (row.workspace_id === null &&
            typeof row.condominium_name === "string" &&
            names.has(row.condominium_name.trim().toLowerCase()))
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const after = args.p_after_id;
      const page = visible
        .filter((row) => after === null || row.id > after)
        .slice(0, args.p_page_size);
      return { data: page, error: null };
    },
  };
}

const clientA = makeClient();
const rowsA = await loadPortalRegistrationRequests(clientA, workspaceA);
assert.equal(rowsA.length, 1004, "workspace A must receive its assigned, matching unassigned and 1,001 bulk requests");
assert.ok(rowsA.every((row) => row.workspace_id === workspaceA || row.workspace_id === null));
assert.ok(!rowsA.some((row) => row.id === uuid("50000000", 2) || row.id === uuid("50000000", 4)));
assert.ok(!rowsA.some((row) => row.id === uuid("50000000", 6) || row.id === uuid("50000000", 7)));
assert.equal(rowsA.filter((row) => row.id === uuid("50000000", 5)).length, 1);
assert.deepEqual(clientA.calls.map((call) => call.name), [
  "list_portal_registration_requests",
  "list_portal_registration_requests",
]);
assert.equal(clientA.calls[0].args.p_workspace_id, workspaceA);
assert.equal(clientA.calls[0].args.p_after_id, null);
assert.equal(clientA.calls[0].args.p_page_size, 1000);
assert.equal(clientA.calls[1].args.p_after_id, uuid("60000000", 997),
  "the second request must continue after the last UUID in the first bounded page");
assert.equal(rowsA[0].id, uuid("50000000", 5), "the merged result remains newest first");

const clientB = makeClient();
const rowsB = await loadPortalRegistrationRequests(clientB, workspaceB);
assert.deepEqual(rowsB.map((row) => row.id).sort(), [
  uuid("50000000", 2),
  uuid("50000000", 4),
  uuid("50000000", 5),
].sort(), "an identical condominium name remains manually resolvable in each matching workspace");

const forbidden = makeClient({ unauthorizedWorkspace: workspaceB });
await assert.rejects(loadPortalRegistrationRequests(forbidden, workspaceB), /FORBIDDEN/);

const failedPage = makeClient({ failAfterCursor: uuid("60000000", 997) });
await assert.rejects(loadPortalRegistrationRequests(failedPage, workspaceA), /page failed/);

const malformed = makeClient({ malformed: true });
await assert.rejects(loadPortalRegistrationRequests(malformed, workspaceA), /Pagina richieste portale non valida/);

const crossWorkspace = makeClient({
  override: () => ({ data: [request(uuid("70000000", 1), workspaceB, "Condominio B")], error: null }),
});
await assert.rejects(loadPortalRegistrationRequests(crossWorkspace, workspaceA), /altro workspace/);

const duplicate = makeClient({
  override: (args) => ({
    data: args.p_after_id === null
      ? Array.from({ length: 1000 }, (_, index) => request(uuid("60000000", index + 1), workspaceA, "Condominio A"))
      : [request(uuid("60000000", 1000), workspaceA, "Condominio A")],
    error: null,
  }),
});
await assert.rejects(loadPortalRegistrationRequests(duplicate, workspaceA), /non avanza|duplicato/);

const invalidStatus = makeClient({
  override: () => ({ data: [request(uuid("70000000", 2), workspaceA, "Condominio A", "approved")], error: null }),
});
await assert.rejects(loadPortalRegistrationRequests(invalidStatus, workspaceA), /stato gestibile/);

const blankUnassigned = makeClient({
  override: () => ({ data: [request(uuid("70000000", 3), null, "   ")], error: null }),
});
await assert.rejects(loadPortalRegistrationRequests(blankUnassigned, workspaceA), /priva del condominio/);

const invalidWorkspace = makeClient();
await assert.rejects(loadPortalRegistrationRequests(invalidWorkspace, "not-a-uuid"), /UUID non valido/);
assert.equal(invalidWorkspace.calls.length, 0, "invalid workspace IDs must be rejected before the RPC");

console.log("Portal-registration single-snapshot RPC pagination, workspace-scope and fail-closed regressions: PASS");
