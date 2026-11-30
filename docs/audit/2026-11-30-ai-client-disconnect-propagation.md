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

Extended two scripts already registered exactly once in `npm test`:

- `scripts/test-ai-processing-total-deadline.mjs`: a simulated Supabase SDK fetch with no `init.signal` is aborted by the original request signal; an already-aborted request starts no network call.
- `scripts/test-ai-document-storage-size-preflight.mjs`: caller disconnect during Storage `.info()` cancels metadata transport before signed URL creation; disconnect during `.createSignedUrl()` cancels signing before object GET.
- Both Edge Functions must pass `req.signal` into the deadline before constructing the Supabase client.

Verified runtime markers on the final CI head:

- `PASS runtime: client disconnect cancels Storage metadata lookup before signed URL creation.`
- `PASS runtime: client disconnect cancels Storage signed-URL creation before object download.`
- `PASS runtime: caller disconnect aborts Supabase SDK fetches even when the SDK supplies no init.signal.`

All transports are deterministic local fixtures. No Supabase, OpenAI, QA, Production or R2 endpoint is contacted.

## Exact-head CI

Final certified head: `5b766fd7c6f1cf52a3bcff3e78c52e87559f5f59`.

Workflow [#46480209442](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46480209442): **SUCCESS**.

- Build job [#142065627863](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46480209442/job/142065627863): **PASS**.
- Deno type-check of all Supabase Edge Functions: PASS.
- Full `npm test`: PASS, including the three caller-disconnect runtime markers above.
- Dependency audit, migration history, baseline verification and security parity: PASS.
- Vite production build: PASS.
- Isolated public-login browser smoke: PASS.
- PostgreSQL 17 bootstrap [#142065627323](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46480209442/job/142065627323): **PASS**.
- Clean-install migrations, canonical migration runner, ACL/RLS, transactional rollback, concurrent last-admin deletion, concurrent payments, bcrypt lockout, and Resend aggregate concurrency: PASS.

### Failed intermediate attempt

The first PR run [#46480049781](https://github.com/federico1bartolucci-ctrl/BETHAG/actions/runs/46480049781) on head `9dba7d5152109ceb689f62017f7bdebe42e6231e` failed at Deno type-check: TypeScript inferred the second parameter as `number` from the default value and rejected the new options object. The function received an explicit JSDoc union type for the legacy numeric duration and `{ maxDurationMs, signal }`. A new commit was created and the complete workflow rerun on the final head above. The intermediate failure is not counted as a PASS.

## Dependency and safety

- Draft follow-up stacked on PR #738 exact base head `b3558d8aae672c0f10de9f30bdbfa31b4a6b1f2a`.
- No schema or migration changes.
- No QA or Production access/writes.
- No external API calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.
- Temporary OpenAI file cleanup remains on its independent bounded fetch so cleanup can still run after the caller disconnects.
- Integrate only after the AI chain through #738 has been reviewed and consolidated in dependency order.

Separate Baseline Safety workflow: **SKIPPED**. Baseline and security checks are PASS within the Build job. Final authenticated QA APP-01..APP-15 remains **SKIPPED** and is a separate release gate.
