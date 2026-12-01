# Portal registration: scope RLS-visible unassigned requests to the active workspace

Date: 2026-12-01

## Reproduced defect

The RLS policy for unassigned portal_registration_requests rows grants visibility when the request's normalized condominium_name matches an active condominium in any workspace the authenticated user can manage. The policy does not know which workspace the dashboard currently has selected.

The keyset loader queried all RLS-visible rows with workspace_id IS NULL and appended them to the selected workspace's assigned requests without a second, current-workspace filter. Therefore an administrator managing workspaces A and B could see a request whose condominium name exists only in B while viewing A.

This is not covered by PR #398: #398 scopes the snapshot to the selected workspace, but the loader can still put rows from another managed workspace into that snapshot. It is also not covered by #151/#677 keyset pagination.

## Correction

- Load active condominium IDs/names for the selected workspace using the same immutable-ID keyset pagination helper.
- Normalize names with trim + lowercase, matching the RLS policy's lower(trim(...)) comparison.
- Filter RLS-visible unassigned requests to names present in the selected workspace's active condominiums.
- Preserve same-name ambiguity intentionally: if the same condominium name exists in A and B, the unassigned request remains visible in both matching workspaces for manual resolution.
- Fail closed if the selected workspace's condominium-name query errors or returns malformed data; never fall back to the broader RLS-visible set.
- Keep assigned requests scoped by workspace_id = workspaceId.

## Runtime regression

Extended scripts/test-portal-registration-request-pagination.mjs, already registered once in npm test.

The mocked RLS result contains requests visible to an administrator of multiple workspaces. Tests verify:
- a B-only request is not shown while A is selected;
- an A request with whitespace/case differences is matched;
- a same-name request remains visible in both workspaces for manual resolution;
- archived condominium names do not expose old requests;
- unmatched names remain hidden;
- the active-condominium query is workspace-scoped and keyset-paginated;
- errors or malformed data in the condominium scope query fail closed.

All tests use local mocks; no live Supabase, QA, Production or Storage calls.

## Safety

- Isolated draft branch stacked on PR #677 exact head 07e714d448ee97b94950475e50c6fc6399203178.
- No SQL or migration changes.
- No QA/Production access or writes.
- No merge, deploy, reset or manual workflow dispatch.


## Additional audit finding — concurrent workspace reassignment

The assigned and unassigned request lists are fetched as separate PostgREST queries in parallel. Each query has its own database snapshot. If an unassigned request is assigned to the selected workspace while those requests are in flight, the assigned query can observe the row after the update while the unassigned query observes it before the update. Each keyset scan correctly rejects duplicate IDs within its own pages, but the previous final concatenation did not deduplicate across the two result sets. The same registration request could therefore appear twice in the administrator's list.

### Correction

- Merge both result sets by immutable request ID.
- Prefer the assigned row for the selected workspace when the two snapshots disagree.
- Preserve the existing active-condominium name filter for unassigned requests.

### Runtime regression

The existing test-portal-registration-request-pagination.mjs now supplies the same request ID in the assigned and unassigned snapshots, reproducing the reassignment race. It asserts exactly one visible row and that the selected-workspace assigned representation wins. The test remains registered exactly once in npm test.

### Remaining consistency boundary

This client-side deduplication prevents duplicate display. It does not create a transactionally consistent snapshot across the independent queries; a reassignment that occurs between both snapshots can still make a row absent from both result sets until the next refresh. Eliminating that omission requires a single server-side query/RPC snapshot and is not claimed by this correction.
