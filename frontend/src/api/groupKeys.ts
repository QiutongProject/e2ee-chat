/**
 * Group epoch-key distribution (P0).
 *
 * The server never sees a group key: it stores only per-member Base64
 * envelopes.  Group keys live exclusively in the in-memory cache in
 * crypto/ecdh.ts; this module performs the HTTP and orchestration steps.
 */
import {
  cacheGroupKey,
  generateGroupKey,
  getCachedGroupKey,
  importPublicKeyRaw,
  unwrapGroupKey,
  wrapGroupKeyForMember,
} from "../crypto/ecdh";
import { isRecord } from "../types";
import { getCurrentUserId } from "./auth";
import {
  fetchGroupDetail,
  toGroupKeyMembers,
  type GroupDetail,
  type GroupKeyMember,
} from "./groups";
import { chooseRotationEpoch } from "./groupEpoch";
import { apiJson } from "./http";
import { ensureIdentity } from "./identity";

interface EnvelopeResponse {
  epoch: number;
  memberId: number;
  wrappedKey: string;
  createdAt: string;
}

function parseEnvelope(value: unknown): EnvelopeResponse {
  if (
    !isRecord(value) ||
    typeof value.epoch !== "number" ||
    typeof value.member_id !== "number" ||
    typeof value.wrapped_key !== "string" ||
    typeof value.created_at !== "string"
  ) {
    throw new Error("群组密钥信封格式非法。");
  }
  return {
    epoch: value.epoch,
    memberId: value.member_id,
    wrappedKey: value.wrapped_key,
    createdAt: value.created_at,
  };
}

async function fetchOwnEnvelopes(
  groupId: number,
  epoch: number,
): Promise<EnvelopeResponse[]> {
  const body = await apiJson<unknown>(
    `/api/groups/${groupId}/keys/?epoch=${epoch}`,
  );
  if (!Array.isArray(body)) {
    throw new Error("群组密钥信封列表格式非法。");
  }
  return body.map(parseEnvelope);
}

function dedupeMembers(
  detail: GroupDetail,
  members: GroupKeyMember[],
): GroupKeyMember[] {
  const byId = new Map<number, GroupKeyMember>();
  for (const member of members) {
    byId.set(member.userId, member);
  }

  if (!byId.has(detail.ownerId)) {
    const owner = detail.members.find(
      (member) => member.user.id === detail.ownerId,
    );
    if (owner === undefined) {
      throw new Error("群主不在成员列表中，无法分发群组密钥。");
    }
    byId.set(detail.ownerId, {
      userId: owner.user.id,
      username: owner.user.username,
      publicKey: owner.user.public_key,
    });
  }
  return [...byId.values()];
}

/** The owner may not have re-read their own profile yet; use the local key. */
function effectiveMemberPublicKey(
  member: GroupKeyMember,
  ownerId: number,
  ownerPublicKey: string,
): string {
  const raw = member.publicKey.trim();
  if (raw === "" && member.userId === ownerId) {
    return ownerPublicKey.trim();
  }
  return raw;
}

/**
 * Generate a new epoch key, wrap it for every member (owner included),
 * upload all envelopes, and cache the key.
 *
 * - Initial group creation: call with an explicit epoch 1.
 * - Rotation after membership changes: omit epoch; the function checks
 *   whether the current epoch already has an envelope and uses
 *   current_epoch + 1 when it does.
 *
 * Returns the epoch that was distributed.
 */
export async function rotateGroupKey(
  groupId: number,
  members?: GroupKeyMember[],
  epoch?: number,
): Promise<number> {
  const detail = await fetchGroupDetail(groupId);
  const identity = await ensureIdentity();
  const memberList = dedupeMembers(
    detail,
    members ?? toGroupKeyMembers(detail),
  );

  let targetEpoch: number;
  if (epoch !== undefined) {
    targetEpoch = epoch;
  } else {
    const existing = await fetchOwnEnvelopes(groupId, detail.currentEpoch);
    targetEpoch = chooseRotationEpoch(
      detail.currentEpoch,
      existing.length > 0,
    );
  }

  if (
    targetEpoch !== detail.currentEpoch &&
    targetEpoch !== detail.currentEpoch + 1
  ) {
    throw new Error(
      `epoch ${targetEpoch} 非法：只能是当前 epoch（${detail.currentEpoch}）或下一个 epoch。`,
    );
  }

  const groupKey = await generateGroupKey();

  const envelopes = await Promise.all(
    memberList.map(async (member) => {
      let publicKeyBase64 = member.publicKey.trim();
      if (publicKeyBase64 === "" && member.userId === detail.ownerId) {
        // The owner may not have re-read their own profile yet.
        publicKeyBase64 = identity.publicKeyRaw;
      }
      if (publicKeyBase64 === "") {
        throw new Error(
          `成员 ${member.username || member.userId} 尚未上传公钥，无法分发群组密钥。`,
        );
      }
      const memberPublicKey = await importPublicKeyRaw(publicKeyBase64);
      const wrappedKey = await wrapGroupKeyForMember(
        groupKey,
        identity.privateKey,
        memberPublicKey,
      );
      return { user_id: member.userId, wrapped_key: wrappedKey };
    }),
  );

  await apiJson<unknown>(`/api/groups/${groupId}/keys/`, {
    method: "POST",
    body: JSON.stringify({ epoch: targetEpoch, envelopes }),
  });

  cacheGroupKey(groupId, targetEpoch, groupKey);
  return targetEpoch;
}

/**
 * Re-wrap the EXISTING current-epoch key for every member.
 *
 * Purpose: repair missing envelopes or add a member without changing epoch.
 * This deliberately does NOT call generateGroupKey(): a new key at the same
 * epoch would make messages already encrypted for that epoch undecryptable.
 * It uploads to POST /api/groups/{id}/keys/ with epoch == current_epoch, so
 * the backend leaves Group.current_epoch unchanged.
 */
export async function redistributeGroupKey(groupId: number): Promise<number> {
  const detail = await fetchGroupDetail(groupId);
  const identity = await ensureIdentity();
  const memberList = dedupeMembers(detail, toGroupKeyMembers(detail));

  const missing = memberList
    .filter(
      (member) =>
        effectiveMemberPublicKey(
          member,
          detail.ownerId,
          identity.publicKeyRaw,
        ) === "",
    )
    .map((member) => member.username || `#${member.userId}`)
    .sort();

  if (missing.length > 0) {
    // Same wording as the backend's current-epoch validation so the UI shows
    // one consistent message whether the check runs locally or server-side.
    throw new Error(`以下成员尚未上传公钥：${missing.join(", ")}`);
  }

  // Fetch/unwrap the existing key if it is not already cached; never generate.
  const groupKey = await ensureGroupKey(groupId, detail.currentEpoch);

  const envelopes = await Promise.all(
    memberList.map(async (member) => {
      const publicKeyBase64 = effectiveMemberPublicKey(
        member,
        detail.ownerId,
        identity.publicKeyRaw,
      );
      const memberPublicKey = await importPublicKeyRaw(publicKeyBase64);
      const wrappedKey = await wrapGroupKeyForMember(
        groupKey,
        identity.privateKey,
        memberPublicKey,
      );
      return { user_id: member.userId, wrapped_key: wrappedKey };
    }),
  );

  await apiJson<unknown>(`/api/groups/${groupId}/keys/`, {
    method: "POST",
    body: JSON.stringify({
      epoch: detail.currentEpoch,
      envelopes,
      // Explicitly marks this as a redistribution so the backend checks all
      // member public keys; initial distribution/rotation keep old behavior.
      redistribute: true,
    }),
  });

  cacheGroupKey(groupId, detail.currentEpoch, groupKey);
  return detail.currentEpoch;
}

/**
 * Fetch this member's envelope for `epoch` (default: current epoch), unwrap
 * it with the member's private key and the owner's public key, then cache it.
 */
export async function ensureGroupKey(
  groupId: number,
  epoch?: number,
): Promise<CryptoKey> {
  if (epoch !== undefined) {
    const cached = getCachedGroupKey(groupId, epoch);
    if (cached !== null) {
      return cached;
    }
  }

  const identity = await ensureIdentity();
  const detail = await fetchGroupDetail(groupId);
  const targetEpoch = epoch ?? detail.currentEpoch;

  const cached = getCachedGroupKey(groupId, targetEpoch);
  if (cached !== null) {
    return cached;
  }

  const envelopes = await fetchOwnEnvelopes(groupId, targetEpoch);
  const envelope =
    envelopes.find((item) => item.epoch === targetEpoch) ?? envelopes[0];
  if (envelope === undefined) {
    throw new Error(
      `尚未收到群组 ${groupId} 的 epoch ${targetEpoch} 密钥信封，无法解密。`,
    );
  }

  const owner = detail.members.find(
    (member) => member.user.id === detail.ownerId,
  );
  if (owner === undefined) {
    throw new Error("群组成员列表缺少群主，无法获取群主公钥。");
  }

  let ownerPublicKey = owner.user.public_key.trim();
  if (ownerPublicKey === "" && detail.ownerId === getCurrentUserId()) {
    ownerPublicKey = identity.publicKeyRaw;
  }
  if (ownerPublicKey === "") {
    throw new Error("群主尚未上传公钥，无法解包群组密钥。");
  }

  const ownerKey = await importPublicKeyRaw(ownerPublicKey);
  const groupKey = await unwrapGroupKey(
    envelope.wrappedKey,
    identity.privateKey,
    ownerKey,
  );

  cacheGroupKey(groupId, targetEpoch, groupKey);
  return groupKey;
}

/** Re-fetch the current epoch envelope (used by the UI "刷新密钥" button). */
export async function refreshGroupKey(groupId: number): Promise<CryptoKey> {
  return ensureGroupKey(groupId);
}
