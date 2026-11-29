# Resident invitation partial-write outcome audit — 2026-11-28

## Finding

The resident invitation Edge Function linked the condominium member to an Auth user before persisting the profile and portal-access row. A later profile or portal-access error entered a generic catch response that omitted which earlier writes had already succeeded or whose outcome was uncertain.

This made a failed request indistinguishable from a request with no side effects and gave the operator no reliable reconciliation state.

## Correction

- Track invitation, member-link, profile and portal-access outcomes independently.
- Distinguish confirmed writes, writes with an uncertain outcome, rejected/not-applied operations and operations not attempted.
- Return `RESIDENT_INVITE_PARTIAL_FAILURE` whenever a side effect may have occurred, while preserving the existing `invitationSent` boolean for current callers.
- Include the failure stage and per-operation outcome in both the generic error response and the stale-snapshot response.
- Do not delete Auth users or attempt unsafe compensating writes; global identities may be shared and network errors can leave commit outcomes uncertain.

## Runtime regression

`scripts/test-resident-invite-partial-write-state.mjs` executes the production outcome helper and verifies the Edge Function wiring and `npm test` registration.

## Scope and safety

No schema or migration changes. No QA/Production access or writes. No merge, deploy, reset or manual workflow dispatch.

The existing PR #136 addresses the separate post-portal Auth metadata update warning. This branch records `portal_access_persisted` as its last confirmed stage and leaves that metadata-update block unchanged to keep the two patches independently mergeable. This audit covers earlier member/profile/portal persistence stages and does not replace PR #136.

## Additional finding — shared global profile isolation

The same workspace-scoped invitation endpoint previously UPSERTed `profiles` by Auth user ID. Because `profiles` is global rather than workspace-scoped, inviting an existing Auth identity from a second workspace could overwrite the person's global name and e-mail and reactivate a profile that had deliberately been disabled.

### Correction

- Read an existing profile by Auth user ID and preserve it without UPDATE or UPSERT.
- Insert a profile only when the Auth identity has no profile.
- On a concurrent primary-key conflict (`23505`), re-read the winning row and preserve its values.
- Treat an insert whose returned representation has no confirmed ID as an uncertain outcome; do not retry blindly.
- Keep the workspace-scoped `portal_access` upsert separate from the global profile.
- Leave collaborator invitation isolation to the separate PR #715; this section covers the resident invitation endpoint.

### Runtime coverage

The existing `scripts/test-resident-invite-partial-write-state.mjs`, registered once in `npm test`, imports the production helper and uses PGlite to verify:

- reproduction of cross-workspace profile overwrite/reactivation;
- preservation of an existing inactive profile;
- initial profile creation for a new Auth identity;
- concurrent profile creation and primary-key re-read after `23505`;
- fail-closed handling when an insert commits but returns no row representation.

The positive Edge Function integration mock returns the inserted profile ID, matching PostgREST's `.insert(...).select("id").maybeSingle()` contract. The separate missing-representation regression continues to verify the uncertain-outcome path.
