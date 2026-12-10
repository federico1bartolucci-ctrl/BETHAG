import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isValidISOCalendarDate } from "../src/lib/isoCalendarDate.mjs";

const legacyShapeOnlyGuard = /^\\d{4}-\\d{2}-\\d{2}$/;
assert.equal(legacyShapeOnlyGuard.test("2026-02-31"), true, "old shape-only guard accepted an impossible date");
assert.equal(legacyShapeOnlyGuard.test("2026-04-31"), true, "old shape-only guard accepted an impossible month/day combination");

assert.equal(isValidISOCalendarDate("2026-02-31"), false);
assert.equal(isValidISOCalendarDate("2026-04-31"), false);
assert.equal(isValidISOCalendarDate("2026-02-29"), false);
assert.equal(isValidISOCalendarDate("2024-02-29"), true);
assert.equal(isValidISOCalendarDate("2000-02-29"), true);
assert.equal(isValidISOCalendarDate("1900-02-29"), false);
assert.equal(isValidISOCalendarDate("2026-11-30"), true);
assert.equal(isValidISOCalendarDate("2026-13-01"), false);
assert.equal(isValidISOCalendarDate("2026-00-01"), false);
assert.equal(isValidISOCalendarDate("2026-1-01"), false);
assert.equal(isValidISOCalendarDate(""), false);
assert.equal(isValidISOCalendarDate(null), false);

const source = await readFile(new URL("../src/AccountingPage.tsx", import.meta.url), "utf8");
const start = source.indexOf("async function generateInstallmentsFromAllocation");
assert.ok(start >= 0, "installment schedule handler must exist");
const end = source.indexOf("\n  async function ", start + 10);
const handler = source.slice(start, end > start ? end : undefined);
assert.ok(handler.includes("!isValidISOCalendarDate(d)"), "schedule handler must reject impossible calendar dates before fiscal-year lookup");
assert.ok(!handler.includes("/^\\\\d{4}-\\\\d{2}-\\\\d{2}$/"), "shape-only validation must be removed");

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
assert.ok(packageJson.scripts.test.includes("test-accounting-installment-schedule-real-date.mjs"), "runtime regression must run in npm test");

console.log("Accounting installment schedule real-calendar-date regression: PASS");
