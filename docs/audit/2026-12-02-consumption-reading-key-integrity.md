# Consumption reading key integrity and CSV diagnostics

Date: 2026-12-02

## Dependency and branch order

This draft is stacked on PR #687 exact head `868e727a1f8879e24e380013fc2584e07f4f8f7c`, which itself depends on the active amount-parser chain #671 -> #672 -> #673 -> #687. It must be integrated only after that chain. The earlier main-based #775 draft is superseded by this stacked candidate after exact-head certification.

## Finding 1 — nullable consumption-reading upsert key

The active Accounting importer sends optional `period_start` and `period_end` as SQL NULL. The frozen baseline uses a conventional unique index over the eight-column PostgREST conflict key. PostgreSQL's default NULLS DISTINCT behavior permits repeated logical readings to insert duplicate rows.

The forward-only candidate replaces the index with the same eight-column key using `NULLS NOT DISTINCT`. The new index is created before the old index is dropped. If existing rows collide under the new semantics, the DDL block fails atomically and preserves the old index and all rows. No automatic data deletion or merge is performed.

## Finding 2 — duplicate logical keys inside one CSV batch

Two valid CSV rows with the same eight-column key can cause SQLSTATE 21000 in a multi-row ON CONFLICT DO UPDATE, or duplicate rows when nullable keys are still governed by the old index. The CSV preflight now rejects duplicate keys before any database write and keeps the existing all-or-nothing import contract.

## Finding 3 — incorrect physical CSV line numbers

The parser skipped blank records and compacted multiline quoted records, while validation reported `index + 2`. After a blank line or quoted field spanning multiple physical lines, the displayed row number could point to a different line than the operator's source file.

The parser now tracks each non-empty record's physical starting line, including quoted multiline fields, and uses that number for column-count and semantic validation errors.

## Finding 4 — delimiter detection after leading blank lines

`parseRecords` already skips blank records, but delimiter detection previously stopped at the first physical line. A file beginning with one or more blank/whitespace-only lines therefore failed with “separator not recognized” before the parser could reach its valid header. Delimiter detection now starts at the first non-whitespace character, while record parsing retains the original source so physical row numbers remain unchanged. The CSV runtime regression reproduces the previous rejection and verifies successful parsing/import with leading blank lines.

## Runtime regressions

- `scripts/test-consumption-reading-null-unique-key.mjs`: baseline duplicate reproduction, exact proposed migration, NULLS NOT DISTINCT upsert, catalog assertion, and safe rollback when pre-existing duplicates block the index.
- `scripts/test-consumption-csv-parser.mjs`: retains the #671–#687 mixed-locale, grouping and currency tests; adds duplicate logical-key preflight and physical line-number cases with blank and multiline records.

Both tests are registered exactly once in `npm test`.

## Safety

- Isolated branch based on #687 head `868e727a1f8879e24e380013fc2584e07f4f8f7c`.
- Proposed migration remains outside the frozen canonical migration history.
- No QA/Production access or writes; no live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.
- Before any real application, pre-existing duplicate NULL-key readings require manual review; the migration intentionally refuses to delete or merge them.
