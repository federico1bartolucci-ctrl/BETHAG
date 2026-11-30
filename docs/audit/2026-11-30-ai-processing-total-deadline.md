# AI document processing total deadline — 2026-11-30

## Audit finding

The AI provider helper bounded each OpenAI upload and analysis request independently to 60 seconds, and temporary-file cleanup was bounded separately. However, both AI Edge Functions accepted up to 20 documents and uploaded them sequentially. The per-request timeout did not bound the cumulative duration of a batch: repeated slow uploads could consume many minutes before the analysis request began.

Supabase Storage downloads also used the normal client fetch without a shared processing deadline, so a stalled download was not covered by the OpenAI provider timeout.

## Reproduction

The runtime regression simulates a 20-file sequential upload batch. Each upload is individually below the provider 60-second timeout, but the batch exceeds a short shared test deadline. The old per-request-only policy could continue starting further uploads; the new shared deadline stops the batch and aborts in-flight fetch/body consumption.

## Correction

- Add a 110-second wall-clock processing deadline shared by each AI Edge Function request.
- Start the deadline before Supabase Auth, membership, plan, Storage and provider operations.
- Supply a deadline-aware fetch implementation to the Supabase client, so Auth/DB/Storage requests share the same deadline.
- Keep the AbortSignal active after fetch headers arrive, bounding response-body consumption as well as connection setup.
- Apply the same deadline-aware fetch to OpenAI uploads and analysis, while retaining the existing 60-second per-provider-request cap.
- Return a stable HTTP 504 `AI_PROCESSING_DEADLINE_EXCEEDED` response when the shared budget expires.
- Keep temporary OpenAI file cleanup outside the processing deadline, with the existing bounded per-attempt cleanup deadlines, so uploaded temporary files still receive cleanup attempts.

The 110-second processing cap leaves a bounded cleanup reserve: temporary-file cleanup runs concurrently and retains its two 10-second attempts. The per-request provider helper is given the lesser of its 60-second cap and the remaining batch budget, so a deadline-limited upload/analysis timeout is reported as HTTP 504 rather than misclassified as an ordinary provider timeout. This is an application-level budget; it does not claim that every external service will complete successfully.

## Runtime regression

Added `scripts/test-ai-processing-total-deadline.mjs`, registered exactly once in `npm test`. It covers:

- no deadline before explicit start;
- Supabase-style fetch response-body abort after headers;
- rejection of new requests after the deadline;
- preservation of a caller AbortSignal;
- a simulated 20-file sequential upload batch stopped by one shared wall-clock budget;
- integration of the deadline-aware fetch into both AI Edge Functions;
- exactly-once npm test registration.

All network behavior is simulated. No Supabase, OpenAI, QA or Production requests are made.

## Scope and safety

- Follow-up stacked on PR #735 exact head `c9aed33313a46a53ff6b7d5d4369451ce5c3f5af`.
- No schema or migration changes.
- No QA or Production access/writes.
- No external AI API calls.
- No main modification, merge, deploy, reset or manual workflow dispatch.

## Remaining limitations

- The incoming HTTP request-body read is not separately deadline-wrapped; the shared budget starts when the Supabase client is created, before Auth and data access.
- Temporary-file cleanup remains best-effort and uses its own per-attempt deadline after the main processing budget expires.
- Authenticated Final QA remains a separate release gate.
