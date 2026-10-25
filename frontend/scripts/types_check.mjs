/**
 * Runtime guard check for the actual backend frames.
 * Run with: node --experimental-strip-types scripts/types_check.mjs
 */
import { isServerFrame } from "../src/types.ts";

const frames = [
  {
    type: "chat.message",
    id: 1,
    sender_id: 2,
    room_type: "dm",
    room_id: "dm:1:2",
    ciphertext: "AAAA",
    iv: "AAAAAAAAAAAAAAAA",
    epoch: null,
    created_at: "2026-10-21T06:00:00+00:00",
  },
  {
    type: "chat.ready",
    room_type: "group",
    room_id: "group:1",
    user_id: 1,
    epoch: 1,
    server_time: "2026-10-21T06:00:00+00:00",
  },
  { type: "ready", room_type: "dm", room_id: "dm:1:2", user_id: 1, server_time: "x" },
  { type: "error", code: 4003, detail: "denied" },
  { type: "group.member_removed", payload: { group_id: 1, user_id: 2, by: 1 } },
  {
    type: "group.member_role_changed",
    payload: { group_id: 1, user_id: 2, role: "admin", by: 1 },
  },
  { type: "pong", ts: 1.5 },
];

for (const frame of frames) {
  if (!isServerFrame(frame)) {
    throw new Error(`valid frame rejected: ${JSON.stringify(frame)}`);
  }
}

const invalid = [
  { type: "group.member_added", payload: { group_id: 1 } },
  { type: "chat.message", id: "1" },
  { type: "error", code: 4003 },
  { type: "pong" },
  null,
  "chat.message",
];

for (const frame of invalid) {
  if (isServerFrame(frame)) {
    throw new Error(`invalid frame accepted: ${JSON.stringify(frame)}`);
  }
}

console.log("TYPES CHECK OK", frames.length, "valid /", invalid.length, "invalid");
