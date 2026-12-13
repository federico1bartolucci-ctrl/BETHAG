# Consumption reading key integrity and CSV diagnostics

Date: 13 December 2026

## Finding 1 — nullable consumption-reading upsert key

The Accounting importer sends optional `period_start` and `period_end` as SQL NULL. PostgreSQL's conventional unique-index semantics treat NULL values as distinct, so the eight-column PostgREST conflict key can insert duplicate logical readings when either period bound is NULL.

The proposed forward-only migration replaces the existing unique index with the same eight-column key using `NULLS NOT DISTINCT`. The replacement index is created before the old index is dropped. If existing rows collide under the new semantics, the DDL block fails atomically and preserves the old index and all rows. No automatic data deletion or merge is performed.

## Finding 2 — duplicate logical keys inside one CSV batch

Two valid CSV rows with the same eight-column key can cause SQLSTATE 21000 in a multi-row `ON CONFLICT DO UPDATE`, or duplicate rows while nullable keys remain governed by the old index. The CSV preflight now rejects duplicate keys before any database write and preserves the all-or-nothing import contract.

## Finding 3 — incorrect physical CSV line numbers

The parser skipped blank records and compacted multiline quoted records, while validation reported `index + 2`. After a blank line or quoted field spanning multiple physical lines, the displayed row number could point to a different source line.

The parser now tracks each non-empty record's physical starting line, including quoted multiline fields, and uses that number for column-count and semantic validation errors. Delimiter detection also starts at the first non-whitespace character, so leading blank lines no longer prevent recognition of a valid header.

## Existing shared amount parser

The shared `parseBethagAmount` utility already exists in `main` and is used by Accounting forms, but the consumption CSV importer was not yet using it. This change wires the CSV import path to that shared strict parser for mixed Italian/US grouping, malformed repeated separators and embedded-text rejection, while preserving the established interpretation of unambiguous single-separator values.

## Regression coverage

- `scripts/test-consumption-csv-parser.mjs`: preserves current shared amount-parser cases and adds duplicate logical-key preflight, physical line numbers, leading blank lines, quoted multiline fields, and trailing-quote whitespace.
- `scripts/test-consumption-reading-null-unique-key.mjs`: reproduces the baseline duplicate, applies the proposed index migration in PGlite, verifies NULLS NOT DISTINCT upsert, checks the catalog flag, and verifies pre-existing duplicate rows block migration without dropping the original index or deleting data.

Both tests are registered exactly once in `npm test`.

## Integration and safety

This PR's changes are isolated to the consumption CSV importer, its tests and a proposed forward-only index migration. PR #762 was merged separately as `602e7e33a6b87e1acc3f8b8a68f71e26f72d37c2`; it touches different files and is preserved on `main`. The nullable-key migration remains under `supabase/rebuild/proposed-forward-migrations`, outside the frozen canonical migration history, and has not been applied.

No QA/Production access or writes. No live Supabase, Storage or R2 calls. No secrets or environment changes. No deployment, reset or manual workflow dispatch.

Exact reconstructed branch head is updated after the current-main integration. Exact-head Build and Baseline Safety are required before merge; prior stacked-head CI is not transferable.
