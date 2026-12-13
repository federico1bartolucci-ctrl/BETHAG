# Work deletion guard: fail closed on null successful reads

## Finding

The paginated deletion guard treated both `data: null` and `data: undefined` without a Supabase error as an empty page. A malformed successful response could therefore be interpreted as proof that no linked documents or progress rows existed, allowing a destructive work deletion to continue without a complete dependency inventory.

## Correction

The loader now requires every successful page to return an array. A legitimate empty query remains valid as `[]`; null or undefined data fails closed before deletion can proceed.

## Regression

The existing `scripts/test-work-deletion-guard-pagination.mjs` now injects a successful null-data response and asserts that the loader rejects it after exactly one query. It also confirms that a real zero-row query returning an empty array remains accepted. The existing 1,001-row pagination, cross-workspace, invoice guard and later-page failure cases remain intact.

The regression was already registered once in `npm test`; no duplicate registration was added.

## Safety

No schema/migration changes, QA or Production access/writes, deployment, reset or manual workflow dispatch.