import { importPublicKeyRaw } from "../crypto/ecdh";
import { isRecord } from "../types";
import { apiJson } from "./http";

export interface PublicUser {
  id: number;
  username: string;
  public_key: string;
}

export interface Friend {
  friendshipId: number;
  user: PublicUser;
  createdAt: string;
}

export interface AddFriendResponse {
  created: boolean;
  friend: {
    id: number;
    username: string;
  };
}

export function parsePublicUser(value: unknown): PublicUser {
  if (
    !isRecord(value) ||
    typeof value.id !== "number" ||
    typeof value.username !== "string" ||
    typeof value.public_key !== "string"
  ) {
    throw new Error("用户数据格式非法。");
  }
  return {
    id: value.id,
    username: value.username,
    public_key: value.public_key,
  };
}

export async function fetchFriends(): Promise<Friend[]> {
  const body = await apiJson<unknown>("/api/friends/");
  if (!Array.isArray(body)) {
    throw new Error("好友列表格式非法。");
  }

  return body.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.friendship_id !== "number" ||
      typeof item.created_at !== "string"
    ) {
      throw new Error("好友列表条目格式非法。");
    }
    return {
      friendshipId: item.friendship_id,
      user: parsePublicUser(item.user),
      createdAt: item.created_at,
    };
  });
}

export async function fetchFriend(peerId: number): Promise<Friend | null> {
  const friends = await fetchFriends();
  return friends.find((friend) => friend.user.id === peerId) ?? null;
}

export async function fetchFriendPublicKey(peerId: number): Promise<CryptoKey> {
  const friend = await fetchFriend(peerId);
  if (friend === null) {
    throw new Error("对方不是你的好友，或好友关系已解除。");
  }
  if (friend.user.public_key.trim() === "") {
    throw new Error("对方尚未上传 ECDH 公钥，无法建立端到端加密会话。");
  }
  return importPublicKeyRaw(friend.user.public_key);
}

export async function addFriend(username: string): Promise<AddFriendResponse> {
  const body = await apiJson<unknown>("/api/chat/friends/add/", {
    method: "POST",
    body: JSON.stringify({ username }),
  });

  if (
    !isRecord(body) ||
    typeof body.created !== "boolean" ||
    !isRecord(body.friend) ||
    typeof body.friend.id !== "number" ||
    typeof body.friend.username !== "string"
  ) {
    throw new Error("添加好友响应格式非法。");
  }

  return {
    created: body.created,
    friend: {
      id: body.friend.id,
      username: body.friend.username,
    },
  };
}
