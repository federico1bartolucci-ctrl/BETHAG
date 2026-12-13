import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile("src/RegisterPage.tsx", "utf8");
const uiStart = source.indexOf('{error&&<div className="error-box"');
const uiEnd = source.indexOf("</div>}", uiStart);
assert.ok(uiStart >= 0 && uiEnd > uiStart, "technical register error UI exists");
assert.ok(source.slice(uiStart, uiEnd).includes("{error}"), "the UI renders actual error text");
assert.ok(!source.slice(uiStart, uiEnd).includes(">ERRORE"), "the UI must not display a generic label");
const historyStart = source.indexOf("async function openWorkHistory");
const historyEnd = source.indexOf("async function logWorkEvent", historyStart);
assert.ok(historyStart >= 0 && historyEnd > historyStart, "openWorkHistory handler exists");
const history = source.slice(historyStart, historyEnd);
assert.ok(history.includes('error.message||"Impossibile caricare lo storico dell’intervento."'),
  "history load errors expose the backend message and fallback");
assert.ok(!history.includes('setError("ERRORE")'), "history errors must not be generic");
console.log("Register error feedback regression checks passed.");
