# Invoice supplier/work-reference normalization

Date: 30 November 2026

## Finding

The active `confirmCondominiumInvoice()` normalization expressions used an over-escaped Unicode character class:

`/[\\\\u0300-\\\\u036f]/g`

That class does not represent the Unicode combining-mark range. It also matches ASCII digits 0 through 6. As a result, distinct supplier names such as `3M` and `6M` both normalized to `m`; `A2A` and `A6A` both normalized to `aa`.

Because invoice supplier matching uses the normalized name for exact matching when no VAT number is available, the first supplier could be selected for a different supplier. The same faulty normalization was used for AI work-reference matching.

This finding is separate from PR #265: that PR rejects multiple VAT/name candidates, but its current branch retains the same over-escaped normalization expression, and the exact-name branch can still collapse distinct digit-bearing names before ambiguity detection.

## Correction

- Extract a shared `normalizeInvoiceMatchText()` helper.
- Remove only Unicode combining marks with the correctly escaped range.
- Preserve all ASCII digits in supplier names and work references.
- Use the same helper in supplier matching and AI work-reference matching.

## Runtime regression

Added `scripts/test-invoice-match-normalization.mjs` and registered it exactly once in `npm test`.

The test executes the production helper and verifies:
- accented names normalize consistently;
- `3M` remains distinct from `6M`;
- `A2A` remains distinct from `A6A`;
- year and lot digits remain intact;
- both production call sites use the shared helper.

## Safety

- Isolated branch: `audit/invoice-match-normalization-preserve-digits-20261130`.
- Base: current main `fbf408147342f9e692373dc1313c8ffe9124f888`.
- No schema or migration changes.
- No QA/Production access or writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.

## Follow-up finding — duplicate exact normalized supplier names

A review of the extracted matcher found a second ambiguity gap: the exact-name path used `rows.find()`. When two supplier records had the same normalized name, the matcher selected the first row and never reached the partial-name ambiguity guard.

Reproduction on the PR head:

- Supplier A: `Acme Srl`, no VAT.
- Supplier B: `Ácme Srl`, no VAT.
- Invoice supplier name: `ACME SRL`, no VAT.

Both supplier names normalize to `acme srl`, but the old matcher returned Supplier A instead of requiring manual selection. The same unsafe selection occurred when a supplied VAT matched neither exact-name candidate.

Correction:

- Collect every exact normalized-name candidate.
- Reject more than one exact candidate unless the VAT lookup has already identified exactly one supplier.
- Preserve the single exact-name VAT-conflict guard and the existing partial-name behavior.

Runtime regression additions:

- Duplicate exact normalized names without VAT are rejected.
- Duplicate exact names with no matching supplied VAT are rejected.
- A unique VAT match still safely disambiguates otherwise identical normalized names.
