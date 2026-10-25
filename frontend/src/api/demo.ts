import { isRecord } from "../types";
import { apiJson } from "./http";

export interface DemoUserStatus {
  username: string;
  publicKeyLen: number;
  friendCount: number;
  groupCount: number;
}

export interface DemoGroupStatus {
  id: number;
  name: string;
  missingMembers: string[];
}

export interface DemoReadyResponse {
  ready: boolean;
  users: DemoUserStatus[];
  groups: DemoGroupStatus[];
}

export async function fetchDemoReady(): Promise<DemoReadyResponse> {
  const body = await apiJson<unknown>("/api/chat/demo/ready/");
  if (
    !isRecord(body) ||
    typeof body.ready !== "boolean" ||
    !Array.isArray(body.users) ||
    !Array.isArray(body.groups)
  ) {
    throw new Error("演示状态数据格式非法。");
  }

  const users = body.users.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.username !== "string" ||
      typeof item.public_key_len !== "number" ||
      typeof item.friend_count !== "number" ||
      typeof item.group_count !== "number"
    ) {
      throw new Error("演示用户状态格式非法。");
    }
    return {
      username: item.username,
      publicKeyLen: item.public_key_len,
      friendCount: item.friend_count,
      groupCount: item.group_count,
    };
  });

  const groups = body.groups.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "number" ||
      typeof item.name !== "string" ||
      !Array.isArray(item.missing_members) ||
      !item.missing_members.every(
        (member): member is string => typeof member === "string",
      )
    ) {
      throw new Error("演示群组状态格式非法。");
    }
    return {
      id: item.id,
      name: item.name,
      missingMembers: item.missing_members,
    };
  });

  return { ready: body.ready, users, groups };
}
