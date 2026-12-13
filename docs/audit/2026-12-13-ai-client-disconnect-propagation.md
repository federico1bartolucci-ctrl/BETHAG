# AI caller-disconnect propagation — 2026-12-13

## Audit finding

The AI Edge Functions passed `req.signal` to the request-body reader and the final signed-object GET, but `createAiProcessingDeadline(fetch)` did not retain the incoming request signal.

Supabase Auth, PostgREST, Storage `.info()` and `.createSignedUrl()` use the Supabase client's global fetch without an operation-specific `init.signal`. A caller disconnect after body parsing could therefore leave authentication, membership, plan, metadata or signed-URL requests running until the 110-second processing deadline.

## Correction

- Extend `createAiProcessingDeadline` to accept either the legacy numeric duration or `{ maxDurationMs, signal }`.
- Compose the incoming request signal, operation-specific signal and shared deadline signal on every fetch.
- Reject immediately if the request was already disconnected.
- Pass `req.signal` into the deadline in both AI Edge Functions before constructing the Supabase client.
- Keep temporary OpenAI cleanup on its independent bounded fetch so cleanup can still run after caller disconnect.

## Regression coverage

- `test-ai-processing-total-deadline.mjs`: SDK-style fetch without `init.signal` is aborted by the original request signal; an already-aborted request starts no network call.
- `test-ai-document-storage-size-preflight.mjs`: disconnect during Storage `.info()` cancels metadata lookup before signing; disconnect during `.createSignedUrl()` cancels signing before object GET.
- Static integration assertions require both Edge Functions to wire `req.signal` before Supabase client construction.
- The stable HTTP 504 processing-deadline response assertion remains in the total-deadline regression.

All tests use deterministic local fetch fixtures. No live Supabase, OpenAI, QA, Production or R2 endpoint is contacted.

## Integration status

PR #738 has been merged into `main` as `9998b29989e03a93dd56ca791405dec76a8c06a8`. This follow-up is reconstructed directly on that current main commit.

The branch now targets current `main` directly. Exact-head CI is pending on this updated base. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No schema or migration changes.
- No QA or Production access/writes.
- No external Supabase or OpenAI API calls.
- No deployment, reset or manual workflow dispatch.