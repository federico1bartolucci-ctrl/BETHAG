# AI document processing total deadline — 2026-12-13

## Audit finding

The AI provider helper bounded each OpenAI upload and analysis request independently to 60 seconds, and temporary-file cleanup had its own bounded retries. However, both AI Edge Functions accepted up to 20 documents and uploaded them sequentially. Per-request timeouts did not bound cumulative batch duration. Supabase Auth, database and Storage requests also needed to share one processing budget.

## Correction

- Add a 110-second wall-clock processing deadline shared by each AI Edge Function request.
- Start the deadline before Supabase Auth, membership, plan, Storage and provider operations.
- Supply deadline-aware fetch to the Supabase client so Auth/DB/Storage requests share the same deadline.
- Keep AbortSignal active after fetch headers arrive, bounding response-body consumption as well as connection setup.
- Apply the same deadline-aware fetch to OpenAI uploads and analysis, retaining the 60-second per-provider-request cap.
- Give each provider request the lesser of 60 seconds and the remaining batch budget.
- Return a stable HTTP 504 `AI_PROCESSING_DEADLINE_EXCEEDED` response when the shared budget expires.
- Keep temporary OpenAI file cleanup outside the processing deadline, with its independent bounded per-attempt deadlines.

The incoming HTTP request-body read is not separately deadline-wrapped by this change; that residual path is explicitly reserved for the follow-up audit.

## Regression coverage

`scripts/test-ai-processing-total-deadline.mjs` covers no deadline before start, response-body abort after headers, rejection of new requests after expiry, caller AbortSignal propagation, a simulated 20-file sequential upload batch, both Edge Function integrations and exactly-once test registration. All network behavior is simulated.

Static guards were updated to recognize the deadline-aware provider fetch wrapper without removing or reordering authorization and plan checks.

## Integration status

PR #735 has been merged into `main` as `8fb89c4ff7e19acd427342ab04e5928e1c85c841`. This follow-up is reconstructed directly on that current main commit and contains only the shared processing deadline, both handler integrations, regression coverage, compatible static guards and this audit record.

The branch now targets current `main` directly. Exact-head CI is pending on this updated base. Authenticated Final QA APP-01..APP-15 is not certified by this change.

## Safety

- No database schema or migration changes.
- No QA or Production access/writes.
- No external Supabase or OpenAI API requests.
- No deployment, reset or manual workflow dispatch.