# Collaborator invitation — block resident/council role promotion

Date: 2026-11-28

## Finding

The canonical `workspace_members.role` constraint permits `admin`, `collaborator`, `resident` and `council`. The resident portal approval function creates active `workspace_members` rows with role `resident`.

The active collaborator invitation handler looked up an existing row by `workspace_id + legacy_id`, but rejected only `admin`. For an existing `resident` or `council` row it reused the linked Auth user, then upserted the same `(workspace_id,user_id)` row with role `collaborator` and the requested collaborator permissions. The profile was also updated to `collaborator`.

This silently promoted a resident/council identity and replaced its workspace membership role and permissions during an invitation flow.

## Reproduction

The runtime regression reproduces the previous upsert against an isolated PGlite table using the canonical allowed role set. A resident membership with an existing legacy ID is overwritten as a collaborator and receives collaborator permissions.

## Correction

- Permit reuse only when the existing workspace membership role is already `collaborator`.
- Preserve the existing stable admin rejection code.
- Return HTTP 409 with `COLLABORATOR_INVITE_ROLE_CONFLICT` for resident, council and any unexpected non-collaborator role.
- Perform the role check immediately after the existing membership lookup and before Auth invitation, profile changes or membership upsert.
- Keep new memberships and existing collaborator updates supported.
- Keep the existing strict positive-safe-integer legacy-ID validation from PR #691.

## Regression

Extended `scripts/test-collaborator-invite-admin-downgrade-guard.mjs` with:
- an isolated PGlite reproduction of the resident-to-collaborator promotion;
- admin/resident/council/unknown role rejection;
- existing collaborator and no-existing-row acceptance;
- source-wiring checks proving the guard runs before Auth invitation and membership upsert;
- an assertion that the regression remains registered exactly once in `npm test`.

## Dependency and safety

Stacked on PR #691 exact head `d742df35b3a8fc11ac91900d7a20ca722f22b8fb`.

No schema or migration changes. No QA/Production access or writes. No merge, deploy, reset or manual workflow dispatch.
