# Collaborator invitation — preserve shared profile identity across workspaces

Date: 2026-11-29

## Finding

The active collaborator invitation handler is authorized by an administrator membership in one workspace, but it also updates the global public.profiles row for the invited Auth user after creating the workspace membership.

The baseline schema defines profiles.id as the Auth-user primary key and has no workspace_id column. In contrast, workspace_members is keyed by (workspace_id, user_id). A profile is therefore shared across workspaces while a membership is workspace-scoped.

When an existing resident from workspace A is invited as a collaborator in workspace B, the handler's service-role UPDATE overwrites the shared profile's full_name, role and active fields using values supplied by workspace B's administrator. That mutation is outside the caller's workspace boundary and can change the identity metadata observed by workspace A.

This is distinct from PRs #691–#694, which validate legacy IDs, prevent resident/council role promotion within the target workspace, and guard the workspace/user membership write. Those protections do not scope the subsequent global profile UPDATE.

## Reproduction

1. Create an existing Auth profile for Alice with full_name = 'Alice Resident' and role = 'resident'.
2. Link Alice to workspace A as a resident.
3. An administrator of workspace B invites the same Auth email as a collaborator, supplying full_name = 'Alice Collaborator B'.
4. The old handler finds the existing global profile, creates the workspace-B membership, then executes UPDATE profiles SET full_name, email, role, active WHERE id = targetUserId.
5. The shared profile changes to the workspace-B-supplied name and collaborator role, despite the caller having authority only over workspace B.

The PGlite regression executes the old UPDATE and confirms the shared profile is overwritten.

## Correction

- Keep the existing profile lookup.
- Insert a profile only when the Auth identity has no profile row (new invite).
- Never update an existing global profile from a workspace-scoped collaborator invitation.
- Continue to create/update only the target workspace_members row for the authorized workspace.
- Leave existing Auth/profile identity metadata to the user-controlled profile workflow.

This also prevents an invitation from reactivating a globally inactive profile as a side effect.

## Regression

Added scripts/test-collaborator-invite-profile-workspace-isolation.mjs, registered exactly once in npm test.

Coverage:
- reproduces the old cross-workspace global-profile mutation;
- verifies an existing resident profile and workspace-A membership remain unchanged after a workspace-B collaborator membership is created;
- verifies the target workspace-B membership receives collaborator role and requested permissions;
- verifies a new Auth identity still receives its initial profile row;
- checks the active Edge Function has no existing-profile UPDATE path and only reads profiles or inserts a missing profile.

## Dependency

Draft stacked on PR #694 exact head 9ae1650b5fc45bb6002db1ba28a6aea2354d55c4. The dependency's exact-head Build and PostgreSQL bootstrap workflow #46287964376 completed successfully.

## Safety

- Isolated branch only.
- No schema or migration changes.
- No QA or Production database/Storage access or writes.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Exact-head automatic CI is required before this finding can be closed.
- Final authenticated QA APP-01..APP-15 remains a separate release gate.
