import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getOrCreateSalPaymentRequestId, isValidSalCalendarDate } from "../src/lib/salPaymentRequestKey.mjs";

const valid = ["2024-02-29", "2026-02-28", "2026-04-30", "2000-02-29"];
const invalid = ["2026-02-31", "2026-04-31", "2025-02-29", "1900-02-29", "2026-13-01", "2026-00-10", "2026-01-00", "2026-2-01", "2026-01-1", "2026-01-01T00:00:00Z", "0000-02-29", null, 20260101];
for (const value of valid) assert.equal(isValidSalCalendarDate(value), true, String(value));
for (const value of invalid) assert.equal(isValidSalCalendarDate(value), false, String(value));

const storage = {
  values: new Map(),
  getItem(key) { return this.values.get(key) ?? null; },
  setItem(key, value) { this.values.set(key, String(value)); },
  removeItem(key) { this.values.delete(key); },
};
const scope = {
  storage, workspaceId: "11111111-1111-4111-8111-111111111111",
  actorId: "22222222-2222-4222-8222-222222222222",
  condominiumId: "33333333-3333-4333-8333-333333333333",
  workId: "44444444-4444-4444-8444-444444444444",
  progressId: "55555555-5555-4555-8555-555555555555",
  amount: 125.50, createId: () => "66666666-6666-4666-8666-666666666666",
};
for (const entryDate of invalid.slice(0, 10)) {
  assert.throws(
    () => getOrCreateSalPaymentRequestId({ ...scope, entryDate }),
    error => error.code === "SAL_PAYMENT_REQUEST_ARGUMENTS_INVALID",
  );
}
assert.equal(storage.values.size, 0, "invalid calendar dates must be rejected before creating a pending idempotency token");
const requestId = getOrCreateSalPaymentRequestId({ ...scope, entryDate: "2024-02-29" });
assert.equal(requestId, scope.createId());
assert.equal(storage.values.size, 1);

const source = await readFile(new URL("../src/lib/salPaymentRequestKey.mjs", import.meta.url), "utf8");
assert.match(source, /if\s*\(!isValidSalCalendarDate\(entryDate\)\)/, "fingerprint validation must call the real calendar validator");
console.log("PASS SAL payment real-calendar-date regression: impossible dates rejected before token creation; leap-year and month-end dates accepted.");
