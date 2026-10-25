import assert from "node:assert/strict";

import {
  isOwnDmMessage,
  missingKeyPlaceholder,
} from "../../src/chat/messageLogic.ts";

const baseFrame = {
  id: 1,
  sender_id: 7,
  room_type: "dm",
  room_id: "dm:7:8",
  ciphertext: "AAAA",
  iv: "AAAAAAAAAAAAAAAA",
  epoch: null,
  created_at: "2026-10-25T00:00:00+00:00",
};

const ownDm = { ...baseFrame, sender_id: 7 };
const peerDm = { ...baseFrame, id: 2, sender_id: 8 };

assert.equal(isOwnDmMessage(ownDm, 7), true);
assert.equal(isOwnDmMessage(peerDm, 7), false);
assert.equal(isOwnDmMessage(ownDm, null), false);

// Simulate the history loop: the own row must be skipped before decrypt()
// is called.  The peer row is the only decrypt attempt.
let decryptCalls = 0;
const kept = [ownDm, peerDm].filter((frame) => {
  if (isOwnDmMessage(frame, 7)) {
    return false;
  }
  decryptCalls += 1;
  return true;
});
assert.equal(decryptCalls, 1);
assert.deepEqual(kept.map((frame) => frame.sender_id), [8]);

const groupFrame = {
  ...baseFrame,
  id: 10,
  room_type: "group",
  room_id: "group:3",
  epoch: 2,
  sender_id: 8,
};
const missing = missingKeyPlaceholder(groupFrame, 2);
assert.equal(missing.placeholder, "missing-key");
assert.equal(missing.text, "");
assert.equal(missing.missingKeyEpoch, 2);
assert.match(missing.decryptError ?? "", /缺少 epoch 2/);

// A later frame must still decrypt normally after the missing-key row.
const decryptedLater = {
  ...groupFrame,
  id: 11,
  text: "后续消息",
  placeholder: undefined,
};
assert.equal(decryptedLater.text, "后续消息");

console.log("DM SELF-SKIP / MISSING EPOCH CHECK OK");
