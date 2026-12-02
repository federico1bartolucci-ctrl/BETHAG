import assert from "node:assert/strict";
import { parseBethagAmount } from "../src/lib/parseBethagAmount.mjs";
const cases=[
 ["1.234,56",1234.56],
 ["1,234.56",1234.56],
 ["1234,56",1234.56],
 ["1.234",1234],
 ["12,5",12.5],
 ["12.50",12.5],
 ["not valid",0],
 [null,0],
 [1234.5,1234.5],
];
for(const [input,expected] of cases) assert.equal(parseBethagAmount(input,0),expected,"millesimi "+String(input));
assert.equal(parseBethagAmount("1.234,56", Number.NaN), 1234.56, "Italian grouped row and total amounts must parse without losing the thousands separator");
assert.equal(parseBethagAmount("1,234.56", Number.NaN), 1234.56, "US grouped row and total amounts must parse");
assert.equal(Number.isNaN(parseBethagAmount("malformed", Number.NaN)), true, "malformed non-empty amounts must remain distinguishable from a real zero");
const source=await (await import("node:fs/promises")).readFile("src/main.tsx","utf8");
assert.match(source,/const millesimi = parseBethagAmount\(row\.millesimi, 0\)/,"AI allocation rows must use shared locale parser for millesimi");
assert.match(source,/const rawExpenseAmount = \[extracted\.expenseAmount, extracted\.amount, extracted\.totalAmount\]/,"AI intake must recognize the supported total amount fields");
assert.match(source,/parseBethagAmount\(rawExpenseAmount, Number\.NaN\)/,"AI intake total must be parsed strictly and not silently converted to null");
assert.match(source,/numericValidationErrors/,"malformed non-empty AI row amounts must be reported for review");
const accounting = await (await import("node:fs/promises")).readFile("src/AccountingPage.tsx","utf8");
const buildStart = accounting.indexOf("function buildAIAllocationProposal()");
const buildEnd = accounting.indexOf("async function saveAllocationIntake()",buildStart);
assert.ok(buildStart >= 0 && buildEnd > buildStart,"AI proposal builder boundaries");
const builder = accounting.slice(buildStart,buildEnd);
assert.match(accounting,/import \{ parseBethagAmount \} from "\.\/lib\/parseBethagAmount\.mjs"/,"Accounting must use the shared locale parser");
assert.match(builder,/parseBethagAmount\(rawExpenseAmount === undefined \? expense\.amount : rawExpenseAmount, Number\.NaN\)/,"Accounting must parse extracted totals strictly");
assert.match(builder,/sourceRows\.some\(\(row:any\) => !Number\.isFinite\(row\.millesimi\)/,"malformed row amounts/millesimi must be rejected before proportional calculation");
assert.match(builder,/rawExtractedTotalMillesimi === undefined[\s\S]*parseBethagAmount\(rawExtractedTotalMillesimi, Number\.NaN\)/,"grouped extracted total millesimi must use the shared locale parser");
assert.match(builder,/rawAmount === undefined \? 0 : parseBethagAmount\(rawAmount, Number\.NaN\)/,"missing row amounts retain proportional fallback while malformed non-empty values are rejected");
console.log("PASS: AI allocation millesimi locale parsing.");
