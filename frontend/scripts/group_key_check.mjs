/**
 * End-to-end P0 check against a running backend:
 * register two users, create a group, wrap epoch 1 for both, upload with the
 * canonical `user_id` field, fetch as the member, unwrap and decrypt.
 *
 * Run with: node --experimental-strip-types scripts/group_key_check.mjs
 */
import {
  decryptGroupMessage,
  encryptGroupMessage,
  generateGroupKey,
  generateIdentity,
  importPublicKeyRaw,
  unwrapGroupKey,
  wrapGroupKeyForMember,
} from "../src/crypto/ecdh.ts";

const BASE = "http://127.0.0.1:8000";
const PREFIX = `gk_check_${Date.now()}`;
const PASSWORD = "Xk9#mP2vLq7!";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function api(path, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text === "" ? null : JSON.parse(text);
  } catch {
    data = text;
  }
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  }
  return data;
}

const alice = await generateIdentity();
const bob = await generateIdentity();

const aliceAuth = await api("/api/auth/register/", {
  method: "POST",
  body: {
    username: `${PREFIX}_a`,
    password: PASSWORD,
    public_key: alice.publicKeyRaw,
  },
});
const bobAuth = await api("/api/auth/register/", {
  method: "POST",
  body: {
    username: `${PREFIX}_b`,
    password: PASSWORD,
    public_key: bob.publicKeyRaw,
  },
});

const request = await api("/api/friends/requests/", {
  method: "POST",
  token: aliceAuth.access,
  body: { to_user_id: bobAuth.user.id },
});
await api(`/api/friends/requests/${request.id}/accept/`, {
  method: "POST",
  token: bobAuth.access,
  body: {},
});

const group = await api("/api/groups/", {
  method: "POST",
  token: aliceAuth.access,
  body: { name: "group-key integration", member_ids: [bobAuth.user.id] },
});
const detail = await api(`/api/groups/${group.id}/`, {
  token: aliceAuth.access,
});
assert(detail.current_epoch === 1, "new group must start at epoch 1");
assert(detail.members.length === 2, "group must contain owner + Bob");

const groupKey = await generateGroupKey();
const aliceEnvelope = await wrapGroupKeyForMember(
  groupKey,
  alice.privateKey,
  alice.publicKey,
);
const bobPublicKey = await importPublicKeyRaw(bob.publicKeyRaw);
const bobEnvelope = await wrapGroupKeyForMember(
  groupKey,
  alice.privateKey,
  bobPublicKey,
);

await api(`/api/groups/${group.id}/keys/`, {
  method: "POST",
  token: aliceAuth.access,
  body: {
    epoch: 1,
    envelopes: [
      { user_id: aliceAuth.user.id, wrapped_key: aliceEnvelope },
      { user_id: bobAuth.user.id, wrapped_key: bobEnvelope },
    ],
  },
});

const bobEnvelopes = await api(`/api/groups/${group.id}/keys/?epoch=1`, {
  token: bobAuth.access,
});
assert(bobEnvelopes.length === 1, "Bob must see exactly one envelope");
assert(
  bobEnvelopes[0].member_id === bobAuth.user.id,
  "Bob must receive only his envelope",
);

const bobKey = await unwrapGroupKey(
  bobEnvelopes[0].wrapped_key,
  bob.privateKey,
  alice.publicKey,
);

const encrypted = await encryptGroupMessage("hello group", groupKey);
const plaintext = await decryptGroupMessage(
  encrypted.ciphertext,
  encrypted.iv,
  bobKey,
);
assert(plaintext === "hello group", `group decryption failed: ${plaintext}`);

const ownerEnvelopes = await api(`/api/groups/${group.id}/keys/?epoch=1`, {
  token: aliceAuth.access,
});
const ownerKey = await unwrapGroupKey(
  ownerEnvelopes[0].wrapped_key,
  alice.privateKey,
  alice.publicKey,
);
const ownerPlain = await decryptGroupMessage(
  encrypted.ciphertext,
  encrypted.iv,
  ownerKey,
);
assert(ownerPlain === "hello group", "owner must unwrap own envelope");

console.log("GROUP KEY CHECK OK", {
  prefix: PREFIX,
  groupId: group.id,
  epoch: detail.current_epoch,
  members: detail.members.length,
});
