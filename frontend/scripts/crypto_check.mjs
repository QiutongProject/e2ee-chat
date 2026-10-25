/**
 * Node-side sanity check for the Web Crypto primitives (no DOM/IndexedDB).
 * Run with: node --experimental-strip-types scripts/crypto_check.mjs
 */
import {
  bytesToBase64,
  base64ToBytes,
  decryptFromPeer,
  decryptGroupMessage,
  encryptForPeer,
  encryptGroupMessage,
  generateGroupKey,
  generateIdentity,
  unwrapGroupKey,
  wrapGroupKeyForMember,
} from "../src/crypto/ecdh.ts";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const alice = await generateIdentity();
const bob = await generateIdentity();

assert(alice.privateKey.extractable === false, "Alice private key must be non-extractable");
assert(bob.privateKey.extractable === false, "Bob private key must be non-extractable");
assert(alice.publicKey.extractable === true, "Alice public key must be extractable");

const aliceRaw = base64ToBytes(alice.publicKeyRaw);
const bobRaw = base64ToBytes(bob.publicKeyRaw);
assert(aliceRaw.length === 65 && aliceRaw[0] === 0x04, "Alice raw public key must be 65 bytes with 0x04");
assert(bobRaw.length === 65 && bobRaw[0] === 0x04, "Bob raw public key must be 65 bytes with 0x04");

const dm = await encryptForPeer("hello bob", alice.privateKey, bob.publicKey);
const dmPlain = await decryptFromPeer(dm.ciphertext, dm.iv, bob.privateKey, alice.publicKey);
assert(dmPlain === "hello bob", `DM round-trip failed: ${dmPlain}`);
assert(base64ToBytes(dm.iv).length === 12, "IV must be 12 bytes");

const groupKey = await generateGroupKey();
const wrapped = await wrapGroupKeyForMember(groupKey, alice.privateKey, bob.publicKey);
const unwrapped = await unwrapGroupKey(wrapped, bob.privateKey, alice.publicKey);

const groupMessage = await encryptGroupMessage("group secret", groupKey);
const groupPlain = await decryptGroupMessage(groupMessage.ciphertext, groupMessage.iv, unwrapped);
assert(groupPlain === "group secret", `Group round-trip failed: ${groupPlain}`);

const tampered = groupMessage.ciphertext.slice(0, -2) + (groupMessage.ciphertext.endsWith("A=") ? "B=" : "A=");
let tamperRejected = false;
try {
  await decryptGroupMessage(tampered, groupMessage.iv, unwrapped);
} catch {
  tamperRejected = true;
}
assert(tamperRejected, "AES-GCM must reject tampered ciphertext");

console.log("CRYPTO CHECK OK");
console.log("public key bytes:", aliceRaw.length, "| iv bytes:", base64ToBytes(dm.iv).length);
console.log("sample ciphertext length:", bytesToBase64(base64ToBytes(dm.ciphertext)).length);
