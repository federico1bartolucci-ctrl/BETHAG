import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeOptionalOwnershipShare } from "../src/lib/memberTransferOwnershipShare.mjs";

const backend = await readFile(new URL("../src/lib/bethagBackend.ts", import.meta.url), "utf8");
const panel = await readFile(new URL("../src/MemberTransferPanel.tsx", import.meta.url), "utf8");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

// Reproduce the old coercion: Number(null) and Number("") silently become 0.
// That false zero prevents the intended nullish fallback to the member's stored share.
const legacyNormalize = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
assert.equal(legacyNormalize(null), 0);
assert.equal(legacyNormalize(""), 0);

assert.equal(normalizeOptionalOwnershipShare(null), null);
assert.equal(normalizeOptionalOwnershipShare(undefined), null);
assert.equal(normalizeOptionalOwnershipShare(""), null);
assert.equal(normalizeOptionalOwnershipShare("   "), null);
assert.equal(normalizeOptionalOwnershipShare(false), null);
assert.equal(normalizeOptionalOwnershipShare(true), null);
assert.equal(normalizeOptionalOwnershipShare(Number.NaN), null);
assert.equal(normalizeOptionalOwnershipShare(Number.POSITIVE_INFINITY), null);

// An unspecified incoming-transfer share must fall back to the member's
// persisted ownership share, while an explicit numeric zero must stay zero.
const resolveShare = (incoming, stored) => normalizeOptionalOwnershipShare(incoming) ?? stored ?? null;
assert.equal(resolveShare(null, 50), 50);
assert.equal(resolveShare("", 50), 50);
assert.equal(resolveShare("  ", 50), 50);
assert.equal(resolveShare(undefined, 50), 50);
assert.equal(resolveShare(0, 50), 0);
assert.equal(resolveShare("0", 50), 0);
assert.equal(resolveShare(25, 50), 25);
assert.equal(resolveShare("25", 50), 25);
assert.equal(resolveShare(null, null), null);

assert.match(backend, /import \{ normalizeOptionalOwnershipShare \} from "\.\/memberTransferOwnershipShare\.mjs";/);
assert.match(backend, /ownershipShare: normalizeOptionalOwnershipShare\(incoming\.ownership_share\)/);
assert.match(backend, /ownershipShare: normalizeOptionalOwnershipShare\(transferData\.incoming_share\)/);
assert.match(backend, /ownershipShare: identity\?\.ownershipShare \?\? memberData\.ownership_share \?\? memberData\.ownershipShare/);
assert.match(panel, /const shareRaw = d\.ownership_share \?\? d\.ownershipShare/);
assert.ok(packageJson.scripts.test.includes("test-member-transfer-null-ownership-share.mjs"));

console.log("PASS member-transfer null ownership-share fallback regression.");
