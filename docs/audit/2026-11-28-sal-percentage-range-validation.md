# SAL percentage range validation — 2026-11-28

## Finding

The shared `validateWorkProgressSequence()` helper used `Number(percentage) || 0` and clamped the result into the 0–100 range. This silently converted malformed input (for example, `"abc"`) to 0, negative values to 0, and values above 100 to 100. The active Register handler also clamped the value before calling the shared validator.

The same helper is used by the backend SAL save path, so an invalid direct/backend input could be persisted as a different, apparently valid percentage instead of being rejected. Existing SAL rows with out-of-range percentages were also accepted as neighbours.

## Correction

- Reject non-numeric, non-finite and out-of-range percentages before any SAL persistence.
- Preserve numeric strings for compatibility, but reject blank strings, booleans, null and undefined.
- Validate stored neighbour percentages as finite values in the inclusive 0–100 range.
- Remove silent clamping from the active Register handler and pass the parsed value unchanged to the shared validator.
- Keep 0 and 100 as valid boundary values.

## Runtime regression

Extended `scripts/test-sal-progress-sequence-validation.mjs`, already registered exactly once in the full `npm test` chain.

Coverage includes negative and over-100 values, NaN, infinities, malformed/blank strings, null/undefined/boolean values, valid 0/100 boundaries, numeric-string compatibility, and malformed stored neighbour percentages. Source guards verify that neither the Register nor backend path silently clamps the value before validation.

## Safety

No SQL or migration changes. No QA/Production access or writes. No merge, deploy, reset, or manual workflow dispatch.
