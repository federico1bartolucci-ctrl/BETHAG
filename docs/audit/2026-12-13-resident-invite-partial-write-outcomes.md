# Resident invitation partial-write and shared-profile isolation audit — 2026-11-28

## Finding: partial writes

The resident invitation Edge Function links a condominium member to an Auth user before persisting the profile and `portal_access` row. If a later operation fails, the request may already have caused externally visible side effects. A generic error response did not distinguish confirmed writes from operations not attempted or writes whose commit outcome was uncertain.

## Finding: shared global profile mutation

The endpoint previously UPSERTed the global `profiles` row by Auth user ID. Inviting an existing Auth identity from another workspace could overwrite the person's global name/e-mail or reactivate a profile deliberately disabled elsewhere.

## Correction

- Track invitation, member-link, profile and portal-access outcomes independently.
- Distinguish confirmed, unknown, not-applied, rejected, existing-account and not-attempted states.
- Return `RESIDENT_INVITE_PARTIAL_FAILURE` and the failure stage whenever reconciliation is required, preserving the backward-compatible `invitationSent` field.
- Read and preserve existing global profiles without UPDATE or UPSERT.
- Insert a profile only when the Auth identity has no profile.
- Recover a concurrent primary-key conflict (`23505`) by re-reading and preserving the winning row.
- Treat a missing returned row representation after insert as unconfirmed; never retry blindly.
- Keep workspace-scoped `portal_access` writes separate from the global profile.
- Do not delete Auth users or perform unsafe compensating writes when outcomes may be uncertain.

## Regression

`scripts/test-resident-invite-partial-write-state.mjs` covers side-effect state classification, stale snapshots, partial-write reporting, global-profile overwrite reproduction, inactive-profile preservation, new profile creation, concurrent insert recovery and missing insert representation. It is registered exactly once in the full `npm test` chain. The positive owner/tenant invitation mock returns the inserted profile ID in line with the PostgREST response contract.

## Integration and safety

Reconstructed directly on current `main`. No schema or migration changes. No QA/Production access or writes. No Storage/R2 calls. No deployment, reset or manual workflow dispatch.