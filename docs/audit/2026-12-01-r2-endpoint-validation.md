# Validate Cloudflare R2 endpoint construction

Date: 2026-12-01

## Finding

Both the Storage backup and restore scripts constructed the S3 endpoint by concatenating the Cloudflare account ID and the jurisdiction returned by the Cloudflare API:

`https://${accountId}.${jurisdiction}.r2.cloudflarestorage.com`

The only validation was a truthiness check on `jurisdiction`. The value was therefore treated as trusted URL-host text.

A deterministic reproduction with jurisdiction `@attacker.example#` produced an endpoint whose parsed hostname was `attacker.example`: the account ID became URL user-info and the fixed Cloudflare suffix became a fragment. An AWS S3 client configured with that endpoint could send its R2 Authorization header to the attacker-selected host.

The Cloudflare API documents the jurisdiction enum as `default`, `eu`, `us`, `fedramp`, or `fedramp-high`; location labels such as `apac` and `eeur` are not jurisdiction values.

## Correction

- Require `R2_ACCOUNT_ID` to be exactly 32 hexadecimal characters and normalize it to lowercase.
- Accept only the five documented Cloudflare R2 jurisdiction values.
- Build the endpoint through one shared helper and verify its canonical HTTPS host.
- Apply the same helper to both the backup and restore entry points.
- Validate the account ID before the Cloudflare control-plane request and validate jurisdiction before using it in request headers or constructing an S3 client.

## Runtime regression

Added `scripts/test-storage-r2-endpoint-validation.mjs`, registered exactly once in `npm test`.

Coverage includes:
- all five supported jurisdiction values;
- malformed, whitespace-padded and URL-delimiter account IDs;
- unsupported jurisdiction values and location labels;
- reproduction of the previous URL-host injection using `@attacker.example#`;
- wiring assertions for both backup and restore;
- validation order before Cloudflare requests and S3 client construction.

All tests are deterministic and network-free.

## Scope and safety

- Draft stacked on PR #746 exact head `cbeea0241da7d384f0c059d8c96aa830b345cd6f`.
- Shared endpoint helper used by backup and restore.
- No SQL or migration changes.
- No Cloudflare, R2, Supabase, QA or Production API calls.
- No secrets or repository settings changed.
- No main changes, merge, deploy, reset or manual workflow dispatch.
- Exact-head Build and PostgreSQL CI required before closure.
