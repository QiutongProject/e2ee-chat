/**
 * Wire protocol shared with the Django backend.
 *
 * Canonical outbound frame is `chat.send`; the old client → server
 * `chat.message` alias was removed in round 4.  Server → client broadcasts are
 * always `chat.message` and are unrelated to that removed alias.
 *
 * `chat.ready` is the backend's ready frame; plain `ready` is accepted for
 * compatibility with the original frontend contract.
 */

export type RoomType = "dm" | "group";

export type ChatStatus = "connecting" | "open" | "closed" | "error";

/** Common encrypted payload shape for live frames and history rows. */
export interface MessagePayload {
  id: number;
  sender_id: number;
  room_type: RoomType;
  room_id: string;
  ciphertext: string;
  iv: string;
  epoch: number | null;
  created_at: string;
}

export interface ChatMessageFrame extends MessagePayload {
  type: "chat.message";
}

/** REST history row: same payload without the WebSocket `type` field. */
export type HistoryMessage = MessagePayload;

export interface ReadyFrame {
  type: "ready" | "chat.ready";
  room_type: RoomType;
  room_id: string;
  user_id: number;
  epoch?: number | null;
  server_time: string;
}

export interface ErrorFrame {
  type: "error";
  code: number | string;
  detail: string;
}

export interface GroupMemberRemovedFrame {
  type: "group.member_removed";
  payload: {
    group_id: number;
    user_id: number;
    by: number;
  };
}

export interface GroupMemberRoleChangedFrame {
  type: "group.member_role_changed";
  payload: {
    group_id: number;
    user_id: number;
    role: "admin" | "member";
    by: number;
  };
}

/** Minimal notification; the authoritative list is still GET /api/friends/. */
export interface FriendAddedFrame {
  type: "friend.added";
  friend: {
    id: number;
    username: string;
  };
}

export interface PongFrame {
  type: "pong";
  ts: number;
}

export type ServerFrame =
  | ChatMessageFrame
  | ReadyFrame
  | ErrorFrame
  | GroupMemberRemovedFrame
  | GroupMemberRoleChangedFrame
  | FriendAddedFrame
  | PongFrame;

export interface ChatSendFrame {
  type: "chat.send";
  ciphertext: string;
  iv: string;
  /** Required for group messages; omitted for DMs. */
  epoch?: number;
}

export interface PingFrame {
  type: "ping";
}

export interface GroupMemberRemoveFrame {
  type: "group.member.remove";
  user_id: number;
}

export interface GroupMemberRoleFrame {
  type: "group.member.role";
  user_id: number;
  role: "admin" | "member";
}

export type ClientFrame =
  | ChatSendFrame
  | PingFrame
  | GroupMemberRemoveFrame
  | GroupMemberRoleFrame;

/**
 * A successfully decrypted message.  It contains the plaintext plus routing
 * metadata only; no key material and no ciphertext is ever stored here.
 */
export interface DecryptedMessage {
  id: number;
  senderId: number;
  roomType: RoomType;
  roomId: string;
  epoch: number | null;
  createdAt: string;
  text: string;
  /** Local placeholder marker; never contains decrypted key material. */
  placeholder?: "sent" | "missing-key";
  /** Human-readable reason this row could not be decrypted. */
  decryptError?: string;
  /** Set when the failure is a missing group epoch key. */
  missingKeyEpoch?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRoomType(value: unknown): value is RoomType {
  return value === "dm" || value === "group";
}

function hasString(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === "string";
}

function hasNumber(value: Record<string, unknown>, key: string): boolean {
  return isFiniteNumber(value[key]);
}

function isGroupEventPayload(
  value: unknown,
  type: "group.member_removed" | "group.member_role_changed",
): boolean {
  if (!isRecord(value)) return false;
  if (value.type !== type || !isRecord(value.payload)) return false;
  const payload = value.payload;
  if (!hasNumber(payload, "group_id") || !hasNumber(payload, "user_id")) {
    return false;
  }
  if (type === "group.member_removed") {
    return hasNumber(payload, "by");
  }
  return (
    (payload.role === "admin" || payload.role === "member") &&
    hasNumber(payload, "by")
  );
}

export function isMessagePayload(value: unknown): value is MessagePayload {
  if (!isRecord(value)) {
    return false;
  }
  return (
    hasNumber(value, "id") &&
    hasNumber(value, "sender_id") &&
    isRoomType(value.room_type) &&
    hasString(value, "room_id") &&
    hasString(value, "ciphertext") &&
    hasString(value, "iv") &&
    (value.epoch === null || isFiniteNumber(value.epoch)) &&
    hasString(value, "created_at")
  );
}

function isChatMessageFrame(value: Record<string, unknown>): boolean {
  return value.type === "chat.message" && isMessagePayload(value);
}

function isReadyFrame(value: Record<string, unknown>): boolean {
  return (
    (value.type === "ready" || value.type === "chat.ready") &&
    isRoomType(value.room_type) &&
    hasString(value, "room_id") &&
    hasNumber(value, "user_id") &&
    hasString(value, "server_time") &&
    (value.epoch === undefined ||
      value.epoch === null ||
      isFiniteNumber(value.epoch))
  );
}

function isErrorFrame(value: Record<string, unknown>): boolean {
  return (
    value.type === "error" &&
    (typeof value.code === "string" || isFiniteNumber(value.code)) &&
    hasString(value, "detail")
  );
}

function isPongFrame(value: Record<string, unknown>): boolean {
  return value.type === "pong" && hasNumber(value, "ts");
}

function isFriendAddedFrame(value: Record<string, unknown>): boolean {
  return (
    value.type === "friend.added" &&
    isRecord(value.friend) &&
    hasNumber(value.friend, "id") &&
    hasString(value.friend, "username")
  );
}

export function isServerFrame(value: unknown): value is ServerFrame {
  if (!isRecord(value) || typeof value.type !== "string") {
    return false;
  }

  switch (value.type) {
    case "chat.message":
      return isChatMessageFrame(value);
    case "ready":
    case "chat.ready":
      return isReadyFrame(value);
    case "error":
      return isErrorFrame(value);
    case "group.member_removed":
      return isGroupEventPayload(value, "group.member_removed");
    case "group.member_role_changed":
      return isGroupEventPayload(value, "group.member_role_changed");
    case "friend.added":
      return isFriendAddedFrame(value);
    case "pong":
      return isPongFrame(value);
    default:
      return false;
  }
}
