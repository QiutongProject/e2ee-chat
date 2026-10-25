import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  computePublicKeyFingerprint,
  deriveShortCode,
  formatFingerprint,
} from "../../src/crypto/ecdh.ts";

const raw = new Uint8Array(65);
raw[0] = 0x04;
for (let index = 1; index < raw.length; index += 1) {
  raw[index] = index % 256;
}

const fingerprint = await computePublicKeyFingerprint(raw);
const expected = createHash("sha256").update(raw).digest("base64");

assert.equal(fingerprint, expected);
assert.equal(Buffer.from(fingerprint, "base64").length, 32);
assert.equal(fingerprint.length, 44);

const formatted = formatFingerprint(fingerprint);
assert.equal(formatted.replace(/ /g, ""), fingerprint.toUpperCase());
assert.equal(formatted.split(" ").length, 11);
assert.ok(formatted.split(" ").every((group) => group.length === 4));

const otherFingerprint = createHash("sha256")
  .update("other-public-key")
  .digest("base64");
const ordered = [fingerprint, otherFingerprint].sort();
const shortDigest = createHash("sha256")
  .update(ordered[0] + ordered[1])
  .digest();
const shortValue =
  ((shortDigest[0] << 16) | (shortDigest[1] << 8) | shortDigest[2]) %
  1_000_000;
const expectedShortCode = shortValue.toString().padStart(6, "0");
assert.equal(
  await deriveShortCode(fingerprint, otherFingerprint),
  expectedShortCode,
);
assert.match(expectedShortCode, /^\d{6}$/);

console.log("PUBLIC KEY FINGERPRINT / SHORT CODE CHECK OK");
