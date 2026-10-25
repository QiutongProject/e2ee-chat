import type { DecryptedMessage, MessagePayload } from "../types";

/**
 * The sender cannot decrypt its own DM (the ciphertext is encrypted to the
 * peer only).  Both history and live handling use this exact predicate so the
 * lightweight test covers the production decision.
 */
export function isOwnDmMessage(
  frame: MessagePayload,
  currentUserId: number | null,
): boolean {
  return (
    frame.room_type === "dm" &&
    currentUserId !== null &&
    frame.sender_id === currentUserId
  );
}

/**
 * Build the in-place placeholder for a group message whose epoch key is not
 * cached.  `placeholder` is a UI-only marker; no key material is included.
 */
export function missingKeyPlaceholder(
  frame: MessagePayload,
  epoch: number,
): DecryptedMessage {
  return {
    id: frame.id,
    senderId: frame.sender_id,
    roomType: frame.room_type,
    roomId: frame.room_id,
    epoch: frame.epoch,
    createdAt: frame.created_at,
    text: "",
    placeholder: "missing-key",
    decryptError: `无法解密：缺少 epoch ${epoch} 的群组密钥`,
    missingKeyEpoch: epoch,
  };
}
