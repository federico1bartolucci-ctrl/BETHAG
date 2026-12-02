# Consumption CSV physical-row diagnostics

## Finding

The parser discarded blank records before assigning validation row numbers. It also collapsed quoted multiline fields into one logical record. The importer then used the compacted array index plus two, so errors could point to a different physical line than the one the operator must correct.

## Reproduction

A CSV with a header on line 1, a blank line on line 2, a quoted multiline record starting on line 3, a blank line on line 5, and an invalid unit on line 6 was reported as line 4 by the previous index-based calculation.

## Correction

- Track each logical record's physical starting line while parsing.
- Count newline characters inside quoted fields.
- Preserve blank physical lines without emitting empty records.
- Return data-record physical line numbers alongside parsed rows.
- Use those numbers for both column-count and field-validation diagnostics.
- Preserve whitespace accepted after a closing quoted field.

## Runtime regression

The existing `scripts/test-consumption-csv-parser.mjs` now covers blank lines, quoted multiline records, CRLF input, physical row 6 diagnostics, column-count errors on physical row 3, and whitespace after a closing quote. The existing `npm test` registration remains exactly once.

## Scope

- Isolated branch from current main `2f5a69e11c9ce346542a2a75d195ab294e62e11f`.
- No schema or migration changes.
- No QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.
- Exact-head Build/npm test and PostgreSQL bootstrap required before closure.
