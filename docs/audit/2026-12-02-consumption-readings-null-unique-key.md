# Consumption readings: nullable upsert-key integrity

Date: 2026-12-02

## Finding and baseline reproduction

`AccountingPage.saveConsumptionReading()` sends optional `period_start` and `period_end` as SQL NULL when the form fields are empty. It uses this exact PostgREST conflict target:

`workspace_id,condominium_id,fiscal_year_id,unit_id,service_type,meter_code,period_start,period_end`

The frozen baseline defines `condominium_consumption_readings_unique_idx` as a conventional PostgreSQL unique index over those eight columns. PostgreSQL's default unique-index semantics treat NULL values as distinct. Therefore, repeated upserts with the same logical reading and a NULL period boundary do not conflict and insert duplicate rows.

The PGlite regression executes the baseline index and the same `INSERT ... ON CONFLICT` key. Two identical logical readings with both period bounds NULL produce two rows on the baseline.

This is separate from:
- #541, which paginates Accounting consumption-reading hydration;
- #551, which prevents cross-fiscal-year consumption allocation;
- #566/#569, which validate CSV parsing and all-or-nothing imports.

## Correction

The forward-only candidate replaces the unique index with the same eight-column key using `NULLS NOT DISTINCT`. The replacement index is created before the old index is dropped, then renamed to preserve the established index name.

If existing rows contain duplicate logical keys involving NULL values, the replacement index build fails before the old index is removed. No rows are automatically deleted, merged, or rewritten; those cases require explicit data review.

PostgreSQL 15+ supports `NULLS NOT DISTINCT`; the project CI uses PostgreSQL 17.

## Runtime regression

`scripts/test-consumption-reading-null-unique-key.mjs` is registered exactly once in `npm test`. It:
- reproduces the baseline duplicate using the actual baseline index definition;
- applies the exact proposed migration in PGlite;
- verifies retries update the same row for NULL/NULL, NULL/date, date/NULL and NULL fiscal-year keys;
- verifies a fully specified key continues to upsert;
- verifies the resulting index catalog flag is `indnullsnotdistinct = true`;
- verifies pre-existing duplicate NULL keys block the migration while preserving the original index and every row;
- checks the AccountingPage conflict target and NULL payload mapping.

## Scope and safety

- Isolated branch: `audit/consumption-reading-null-unique-key-20261202`.
- Based directly on current main `2f5a69e11c9ce346542a2a75d195ab294e62e11f`.
- Migration remains in `supabase/rebuild/proposed-forward-migrations/`; the frozen canonical migration chain is unchanged.
- No QA/Production access or writes; no live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.
- Exact-head Build/npm test, PostgreSQL bootstrap and Baseline Safety are required before closure.
- Any pre-existing duplicate logical readings must be reviewed manually before this migration can be applied to a real environment.


## Follow-up audit — duplicate logical keys inside one CSV batch (2 December 2026)

### Reproduction

The active Accounting importer sends every prepared CSV row in one PostgREST `upsert` using the eight-column consumption-reading conflict key.

Two valid CSV rows can carry the same logical key while containing different readings. PostgreSQL rejects a multi-row `INSERT ... ON CONFLICT DO UPDATE` that would affect the same target row twice (SQLSTATE `21000`). Before this preflight, the entire import failed at the database with a low-level cardinality error.

For rows whose period bounds are both NULL, the current ordinary unique index permits duplicate rows. The proposed #775 `NULLS NOT DISTINCT` index instead makes those duplicate batch keys fail with the same cardinality error. Therefore duplicate detection must be independent of the current index semantics and run before the batch write.

### Correction

- Detect duplicate keys in `prepareConsumptionCsvImport()` using the exact payload key: workspace, condominium, fiscal year, unit, service type, meter code, period start and period end.
- Preserve database key semantics: trimmed service/meter values remain case-sensitive; NULL period bounds are treated as the same logical key.
- Report both CSV record numbers.
- Keep the existing all-or-nothing contract: any duplicate returns an empty `rows` array, so `AccountingPage.importConsumptionCsv()` does not call PostgREST.

### Runtime regression

Extended the existing `scripts/test-consumption-csv-parser.mjs`, already registered exactly once in `npm test`.

The PGlite regression proves:
- duplicate non-NULL keys reproduce SQLSTATE 21000 on the baseline unique index;
- duplicate NULL-period keys silently create two rows under the baseline NULLS DISTINCT index;
- duplicate NULL-period keys reproduce SQLSTATE 21000 under the proposed NULLS NOT DISTINCT index;
- the corrected CSV preflight rejects both cases before any database write;
- different service, meter or period keys remain importable;
- the complete CSV batch is rejected rather than partially imported.

### Scope

- Same isolated Draft branch as #775; no duplicate PR created.
- No canonical migration history changes beyond the already proposed #775 migration.
- No QA/Production access or writes; no live Supabase, Storage or R2 calls.
- No secrets or environment changes.
- No merge, deploy, reset or manual workflow dispatch.
- The new exact-head CI must complete before this follow-up is considered certified.


### CI fixture correction

The first exact-head CI attempt on `624c27abd45d1224452ebc19ed92e6451a94b6ef` failed in the new regression fixture before reaching the PGlite upsert reproduction: each NULL-period test row had one extra CSV delimiter (11 fields supplied for a 10-column header). This was a test-data construction error, not a production-code or database failure.

The fixture was corrected to encode exactly two empty period columns. The test continues to assert SQLSTATE `21000` for duplicate batches. The corrected source is committed on a new SHA; all CI results must be rechecked on that exact head.
