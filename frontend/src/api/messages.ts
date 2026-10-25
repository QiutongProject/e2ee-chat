import { isMessagePayload, isRecord, type HistoryMessage } from "../types";
import { apiJson } from "./http";

export interface HistoryPage {
  results: HistoryMessage[];
  /** Cursor for the next (older) page; pass it back as `before`. */
  next: number | null;
}

function parsePage(body: unknown): HistoryPage {
  if (!isRecord(body) || !Array.isArray(body.results)) {
    throw new Error("历史消息格式非法。");
  }

  const results: HistoryMessage[] = body.results.map((item) => {
    if (!isMessagePayload(item)) {
      throw new Error("历史消息条目格式非法。");
    }
    return item;
  });

  const next =
    typeof body.next === "number" && Number.isFinite(body.next)
      ? body.next
      : null;

  return { results, next };
}

export async function fetchDmHistory(
  peerId: number,
  before: number | null = null,
): Promise<HistoryPage> {
  const query = before === null ? "" : `?before=${before}`;
  const body = await apiJson<unknown>(`/api/messages/dm/${peerId}/${query}`);
  return parsePage(body);
}

export async function fetchGroupHistory(
  groupId: number,
  before: number | null = null,
): Promise<HistoryPage> {
  const query = before === null ? "" : `?before=${before}`;
  const body = await apiJson<unknown>(`/api/messages/group/${groupId}/${query}`);
  return parsePage(body);
}
