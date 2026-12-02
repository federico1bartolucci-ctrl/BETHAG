# AI Allocation Millesimi Locale Parsing — 2026-11-23

## Finding
AI allocation intake parsed unit millesimi by replacing only the first comma with a decimal point. Italian grouped values such as `1.234,56` became invalid numeric strings and were silently converted to zero, corrupting the allocation proposal.

## Fix
- Reuse the locale-aware `parseBethagAmount` helper from PR #171.
- Parse each AI row's `millesimi` with fallback 0, preserving the existing invalid-value fallback.
- Add regression cases for Italian/US formatting, decimal values, grouped thousands, numeric inputs and invalid/missing inputs.
- Wire regression to `npm test`.

## Verification
GitHub source/test/package checks are pending final static re-fetch. Runtime tests/build/CI not run at creation. No QA/Production changes.


## Follow-up audit finding — AI allocation monetary amounts (2 December 2026)

### Defect

The locale-aware parser had been applied to row `amount` on the AI intake path, but the total `expenseAmount` and the later Accounting proposal builder still used JavaScript `Number()`. An Italian grouped value such as `1.234,56` therefore became `NaN`; the intake fallback stored `null`, while the Accounting builder could not construct a valid proposal. A malformed non-empty row amount was also silently converted to zero.

### Correction

- Parse the intake total using the shared `parseBethagAmount(value, Number.NaN)` fallback so invalid/missing values remain distinguishable from a real zero.
- Accept `expenseAmount`, `amount` and `totalAmount` extraction fields.
- Preserve truly absent row amounts as zero for the existing proportional calculation, but record malformed non-empty row amounts in `validation_errors`.
- Use the same locale parser in `AccountingPage.buildAIAllocationProposal()` for extracted totals, row amounts and row millesimi.
- Reject an invalid/non-positive total before building the proposal.

### Regression

The existing `scripts/test-ai-allocation-millesimi-locale-parser.mjs`, already registered once in `npm test`, now reproduces the previous `NaN -> null/0` path, verifies Italian/US grouped amounts, checks malformed values remain distinguishable, and asserts both AI intake and Accounting wiring.

The new code remains stacked on PR #366 / protected base #171. Exact-head Build/npm test and PostgreSQL bootstrap are required before closure.
