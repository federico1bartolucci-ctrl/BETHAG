import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { updateSupplierWithinScope } from "../src/lib/supplierUpdateScope.mjs";

function mockClient({ data = { id: "supplier-1" }, error = null } = {}) {
  const calls = [];
  const query = {
    eq(column, value) { calls.push(["eq", column, value]); return query; },
    select(columns) { calls.push(["select", columns]); return query; },
    maybeSingle() { calls.push(["maybeSingle"]); return Promise.resolve({ data, error }); },
  };
  return {
    calls,
    client: { from(table) { calls.push(["from", table]); return { update(payload) { calls.push(["update", payload]); return query; } }; } },
  };
}

const payload = { workspace_id: "workspace-a", condominium_id: "condominium-a", business_name: "Fornitore aggiornato" };
const common = {
  currentWorkspaceId: "workspace-a", currentCondominiumId: "condominium-a", currentSelectedCondominium: 10,
  originalWorkspaceId: "workspace-a", originalCondominiumId: "condominium-a", originalSelectedCondominium: 10,
  supplierId: "supplier-1", payload,
};

const valid = mockClient();
assert.deepEqual(await updateSupplierWithinScope({ client: valid.client, ...common }), { id: "supplier-1" });
assert.deepEqual(valid.calls, [
  ["from", "condominium_suppliers"], ["update", payload],
  ["eq", "id", "supplier-1"], ["eq", "workspace_id", "workspace-a"],
  ["eq", "condominium_id", "condominium-a"], ["select", "id"], ["maybeSingle"],
]);

for (const changed of [
  { currentSelectedCondominium: 20, currentCondominiumId: "condominium-a" },
  { currentSelectedCondominium: 20, currentCondominiumId: "condominium-b" },
  { currentWorkspaceId: "workspace-b" },
  { payload: { ...payload, condominium_id: "condominium-b" } },
]) {
  const blocked = mockClient();
  await assert.rejects(() => updateSupplierWithinScope({ client: blocked.client, ...common, ...changed }));
  assert.deepEqual(blocked.calls, [], "Stale or cross-scope supplier update must stop before any database query.");
}

const missing = mockClient({ data: null });
await assert.rejects(() => updateSupplierWithinScope({ client: missing.client, ...common }), /nessuna modifica eseguita/);
const wrong = mockClient({ data: { id: "supplier-other" } });
await assert.rejects(() => updateSupplierWithinScope({ client: wrong.client, ...common }), /nessuna modifica eseguita/);
const failed = mockClient({ data: null, error: new Error("RLS denied update") });
await assert.rejects(() => updateSupplierWithinScope({ client: failed.client, ...common }), /RLS denied update/);

const source = await readFile("src/RegisterPage.tsx", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
assert.match(source, /updateSupplierWithinScope/, "Supplier edit must use scoped update helper.");
assert.match(source, /editingSupplierScope/, "Supplier edit must retain original scope.");
assert.ok(source.includes('setEditingSupplierScope({id:x.id,workspaceId,condominiumId:x.condominium_id,selectedCondominium:selected})'), "Opening edit must snapshot original supplier scope.");
assert.ok(packageJson.scripts.test.includes("test-register-supplier-update-scope.mjs"), "Regression must run under npm test.");
console.log("Register supplier workspace/condominium update-scope runtime regression: PASS");
