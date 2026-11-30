# AI client-disconnect cancellation propagation

Date: 2026-11-30

## Reproduced defect

The AI Edge Functions passed the incoming `req.signal` to the request-body reader and to the final signed-object GET. However, the shared `createAiProcessingDeadline(fetch)` did not retain the incoming request signal.

Supabase Auth, PostgREST, Storage `.info()`, and `.createSignedUrl()` calls use the Supabase client's global fetch. Those SDK calls do not supply an operation-specific `init.signal`, so a caller disconnect after body parsing could leave authentication, membership, plan, metadata, or signed-URL requests running until the 110-second processing deadline.

The signed-object GET alone was cancellable; the preceding Storage metadata and signing calls were not.

## Correction

- Extend `createAiProcessingDeadline` to accept the legacy numeric duration or an options object containing `maxDurationMs` and the original request `signal`.
- Compose the request signal, any operation-specific signal, and the shared deadline signal for every fetch.
- Preserve the original request signal before the deadline starts and reject immediately if the caller is already disconnected.
- Pass `req.signal` when constructing the deadline in both `bethag-ai-document` and `bethag-ai-condominium`, before creating the Supabase client.
- Keep temporary OpenAI file cleanup on its independent bounded fetch so cleanup attempts can still run after the caller disconnects.

This covers Supabase Auth, membership/plan queries, Storage metadata lookup, signed URL creation, signed-object streaming, and OpenAI upload/analysis requests. The existing per-request and total processing deadlines remain unchanged.

## Runtime regressions

Extended the existing scripts already registered in `npm test`:

- `scripts/test-ai-processing-total-deadline.mjs`: a simulated Supabase SDK fetch with no `init.signal` is aborted by the original request signal; an already-aborted request starts no network call.
- `scripts/test-ai-document-storage-size-preflight.mjs`: caller disconnect during Storage `.info()` cancels metadata transport before signed URL creation; disconnect during `.createSignedUrl()` cancels signing before object GET.
- Both Edge Functions must pass `req.signal` into the deadline before constructing the Supabase client.

All transports are deterministic local fixtures. No Supabase, OpenAI, QA, Production or R2 endpoint is contacted.

## Scope and safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No external API calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Draft follow-up stacked on PR #738 exact base head `b3558d8aae672c0f10de9f30bdbfa31b4a6b1f2a`.
- Integrate only after the AI chain through #738 has been reviewed and consolidated in dependency order.

Authenticated Final QA remains a separate release gate.
