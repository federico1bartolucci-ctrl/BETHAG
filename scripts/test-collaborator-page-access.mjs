import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canCollaboratorAccessPage } from "../src/lib/collaboratorPageAccess.mjs";
const modulePermissions = ["condomini", "documenti", "scadenze", "assemblee", "fornitori", "attivita", "comunicazioni", "ai", "portale"];
for (const permission of modulePermissions) {
  assert.equal(canCollaboratorAccessPage(permission, [permission]), true, `${permission} should allow its page`);
  assert.equal(canCollaboratorAccessPage(permission, []), false, `${permission} should deny without permission`);
}
assert.equal(canCollaboratorAccessPage("lavori", ["attivita"]), true);
assert.equal(canCollaboratorAccessPage("lavori", ["fornitori"]), false);
for (const page of ["archivio", "contabilita", "registro", "abbonamento", "amministratore", "collaboratori"]) {
  assert.equal(canCollaboratorAccessPage(page, modulePermissions), false, `${page} is administrator-only`);
}
for (const page of ["homepage", "impostazioni", "aiuto"]) assert.equal(canCollaboratorAccessPage(page, []), true);
assert.equal(canCollaboratorAccessPage("new-unmapped-page", modulePermissions), false);
assert.equal(canCollaboratorAccessPage("documenti", null), false);
const app = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
assert.match(app, /import \{ canCollaboratorAccessPage \} from "\.\/lib\/collaboratorPageAccess\.mjs";/);
assert.match(app, /const hasRolePermission = canCollaboratorAccessPage\(target,\s*collaboratorPermissions\);/);
assert.match(app, /page === "registro" && isAdministrator && \(/);
assert.match(app, /\{isAdministrator && \(\s*<NavButton\s+active=\{page === "registro"\}/s);
assert.match(app, /if \(authHydrated && sessionRole && page === "registro" && !isAdministrator\)/);
console.log("Collaborator page-access regression: PASS");
