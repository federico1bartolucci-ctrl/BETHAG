import assert from "node:assert/strict";
import {
  parseTaxObligationAmount,
  taxObligationAmountInputValue,
} from "../src/lib/taxObligationAmount.mjs";

assert.equal(taxObligationAmountInputValue(null), "");
assert.equal(taxObligationAmountInputValue(undefined), "");
assert.equal(taxObligationAmountInputValue(0), "0");
assert.equal(taxObligationAmountInputValue(12.34), "12.34");

assert.equal(parseTaxObligationAmount(""), null);
assert.equal(parseTaxObligationAmount(" "), null);
assert.equal(parseTaxObligationAmount("   "), null);
assert.equal(parseTaxObligationAmount("\t\n"), null);
assert.equal(parseTaxObligationAmount(null), null);
assert.equal(parseTaxObligationAmount(undefined), null);
assert.equal(parseTaxObligationAmount("0"), 0);
assert.equal(parseTaxObligationAmount("12.34"), 12.34);
assert.ok(Number.isNaN(parseTaxObligationAmount("not-a-number")));

console.log("Tax obligation blank amount runtime regression passed.");
