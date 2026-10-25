import { isRecord } from "../types";
import { parsePublicUser, type PublicUser } from "./friends";
import { apiJson } from "./http";

export type GroupRole = "owner" | "admin" | "member";

export interface GroupSummary {
  id: number;
  name: string;
  ownerId: number;
  currentEpoch: number;
  role: GroupRole;
  memberCount: number;
  createdAt: string;
}

export interface GroupMemberInfo {
  user: PublicUser;
  role: GroupRole;
  joinedAt: string;
}

export interface GroupDetail extends GroupSummary {
  members: GroupMemberInfo[];
}

/** Minimal member shape needed to wrap a group epoch key. */
export interface GroupKeyMember {
  userId: number;
  username: string;
  publicKey: string;
}

function parseRole(value: unknown): GroupRole {
  if (value === "owner" || value === "admin" || value === "member") {
    return value;
  }
  throw new Error("群组角色数据非法。");
}

function parseSummary(value: unknown): GroupSummary {
  if (
    !isRecord(value) ||
    typeof value.id !== "number" ||
    typeof value.name !== "string" ||
    typeof value.owner_id !== "number" ||
    typeof value.current_epoch !== "number" ||
    typeof value.member_count !== "number" ||
    typeof value.created_at !== "string"
  ) {
    throw new Error("群组数据格式非法。");
  }
  return {
    id: value.id,
    name: value.name,
    ownerId: value.owner_id,
    currentEpoch: value.current_epoch,
    role: parseRole(value.role),
    memberCount: value.member_count,
    createdAt: value.created_at,
  };
}

export async function fetchGroups(): Promise<GroupSummary[]> {
  const body = await apiJson<unknown>("/api/groups/");
  if (!Array.isArray(body)) {
    throw new Error("群组列表格式非法。");
  }
  return body.map(parseSummary);
}

export async function fetchGroupDetail(groupId: number): Promise<GroupDetail> {
  const body = await apiJson<unknown>(`/api/groups/${groupId}/`);
  const summary = parseSummary(body);
  if (!isRecord(body) || !Array.isArray(body.members)) {
    throw new Error("群组详情格式非法。");
  }

  const members: GroupMemberInfo[] = body.members.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.joined_at !== "string" ||
      !isRecord(item.user)
    ) {
      throw new Error("群组成员数据格式非法。");
    }
    return {
      user: parsePublicUser(item.user),
      role: parseRole(item.role),
      joinedAt: item.joined_at,
    };
  });

  return { ...summary, members };
}

export async function createGroup(
  name: string,
  memberIds: number[],
): Promise<GroupSummary> {
  const body = await apiJson<unknown>("/api/groups/", {
    method: "POST",
    body: JSON.stringify({ name, member_ids: memberIds }),
  });
  return parseSummary(body);
}

export function toGroupKeyMembers(detail: GroupDetail): GroupKeyMember[] {
  return detail.members.map((member) => ({
    userId: member.user.id,
    username: member.user.username,
    publicKey: member.user.public_key,
  }));
}
