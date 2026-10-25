import { useCallback, useEffect, useRef, useState } from "react";

import { getAccessToken, getCurrentUserId } from "../api/auth";
import { fetchFriendPublicKey } from "../api/friends";
import { fetchGroupDetail } from "../api/groups";
import { ensureGroupKey } from "../api/groupKeys";
import { ensureIdentity } from "../api/identity";
import { fetchDmHistory, fetchGroupHistory } from "../api/messages";
import { emitFriendAdded } from "../events/friendAdded";
import {
  decryptFromPeer,
  decryptGroupMessage,
  encryptForPeer,
  encryptGroupMessage,
  getCachedGroupKey,
} from "../crypto/ecdh";
import { isOwnDmMessage, missingKeyPlaceholder } from "../chat/messageLogic";
import type { StoredIdentity } from "../crypto/storage";
import type {
  ChatMessageFrame,
  ChatStatus,
  DecryptedMessage,
  MessagePayload,
  ServerFrame,
} from "../types";
import { ChatSocket } from "../ws/client";

const WS_BASE_URL =
  (import.meta.env.VITE_WS_BASE_URL ?? "").trim() || window.location.origin;

export interface UseChatOptions {
  peerId?: number;
  groupId?: number;
  /**
   * Optional hard send gate.  Returns false while a first-trust or group
   * member-fingerprint confirmation is outstanding.  This is checked inside
   * useChat as well as by the disabled composer, so a UI bypass cannot send.
   */
  canSend?: () => boolean;
}

export interface UseChatResult {
  messages: DecryptedMessage[];
  status: ChatStatus;
  /** Last WebSocket close code, for the 4001 login-expired hint. */
  closeCode: number | null;
  /** Last network / API / decryption error, always user-visible. */
  error: string | null;
  sendMessage: (plaintext: string) => Promise<void>;
  loadMore: () => Promise<void>;
  hasMore: boolean;
  loadingHistory: boolean;
  /** Re-fetch the missing epoch envelope and retry one failed message. */
  retryDecrypt: (messageId: number) => Promise<void>;
  /** Re-fetch the current epoch envelope (group rooms only). */
  refreshGroupKey: () => Promise<void>;
}

class MissingGroupKeyError extends Error {
  readonly epoch: number;

  constructor(epoch: number) {
    super(`无法解密：缺少 epoch ${epoch} 的群组密钥`);
    this.name = "MissingGroupKeyError";
    this.epoch = epoch;
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function compareMessages(a: DecryptedMessage, b: DecryptedMessage): number {
  const aTime = Date.parse(a.createdAt);
  const bTime = Date.parse(b.createdAt);
  const left = Number.isNaN(aTime) ? 0 : aTime;
  const right = Number.isNaN(bTime) ? 0 : bTime;
  if (left !== right) {
    return left - right;
  }
  return a.id - b.id;
}

/** Merge by message id (never by sender/time) and keep chronological order. */
function mergeMessages(
  current: DecryptedMessage[],
  incoming: DecryptedMessage[],
): DecryptedMessage[] {
  const byId = new Map<number, DecryptedMessage>();
  for (const message of current) {
    byId.set(message.id, message);
  }
  for (const message of incoming) {
    byId.set(message.id, message);
  }
  return [...byId.values()].sort(compareMessages);
}

function toDecrypted(
  frame: MessagePayload,
  text: string,
): DecryptedMessage {
  return {
    id: frame.id,
    senderId: frame.sender_id,
    roomType: frame.room_type,
    roomId: frame.room_id,
    epoch: frame.epoch,
    createdAt: frame.created_at,
    text,
  };
}

export function useChat(options: UseChatOptions): UseChatResult {
  const { peerId, groupId } = options;
  const canSendRef = useRef<(() => boolean) | undefined>(options.canSend);
  canSendRef.current = options.canSend;

  if ((peerId === undefined) === (groupId === undefined)) {
    throw new Error("useChat 必须且只能传入 peerId 或 groupId 之一。");
  }

  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus>("connecting");
  const [closeCode, setCloseCode] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const identityRef = useRef<StoredIdentity | null>(null);
  const peerKeyRef = useRef<CryptoKey | null>(null);
  const currentUserIdRef = useRef<number | null>(null);
  const roomIdRef = useRef<string | null>(null);
  const socketRef = useRef<ChatSocket | null>(null);
  const failedFramesRef = useRef<Map<number, MessagePayload>>(new Map());
  const nextCursorRef = useRef<number | null>(null);
  const loadingHistoryRef = useRef(false);
  const localIdRef = useRef(-1);
  const fatalRef = useRef(false);

  const loadMoreRef = useRef<() => Promise<void>>(async () => undefined);
  const retryDecryptRef = useRef<(messageId: number) => Promise<void>>(
    async () => undefined,
  );
  const refreshGroupKeyRef = useRef<() => Promise<void>>(
    async () => undefined,
  );

  useEffect(() => {
    let cancelled = false;

    setMessages([]);
    setStatus("connecting");
    setCloseCode(null);
    setError(null);
    setHasMore(false);
    setLoadingHistory(false);
    peerKeyRef.current = null;
    roomIdRef.current = null;    failedFramesRef.current.clear();
    nextCursorRef.current = null;
    loadingHistoryRef.current = false;
    localIdRef.current = -1;
    fatalRef.current = false;

    const decryptFrame = async (frame: MessagePayload): Promise<string> => {
      const identity = identityRef.current;
      if (identity === null) {
        throw new Error("身份密钥尚未加载，无法解密消息。");
      }

      if (frame.room_type === "dm") {
        const peerKey = peerKeyRef.current;
        if (peerKey === null) {
          throw new Error("缺少对方公钥，无法解密消息。");
        }
        return decryptFromPeer(
          frame.ciphertext,
          frame.iv,
          identity.privateKey,
          peerKey,
        );
      }

      if (groupId === undefined) {
        throw new Error("群聊 ID 缺失，无法选择群组密钥。");
      }
      if (frame.epoch === null) {
        throw new Error("群消息缺少 epoch，无法选择群组密钥。");
      }
      const groupKey = getCachedGroupKey(groupId, frame.epoch);
      if (groupKey === null) {
        throw new MissingGroupKeyError(frame.epoch);
      }
      return decryptGroupMessage(frame.ciphertext, frame.iv, groupKey);
    };

    const buildFailedMessage = (
      frame: MessagePayload,
      caught: unknown,
    ): DecryptedMessage => {
      failedFramesRef.current.set(frame.id, frame);
      if (caught instanceof MissingGroupKeyError) {
        // Same pure helper is covered by the round-4 Node test.
        return missingKeyPlaceholder(frame, caught.epoch);
      }
      const message = toDecrypted(frame, "");
      message.decryptError = `无法解密此消息：${toErrorMessage(caught)}`;
      return message;
    };

    const handleLiveMessage = async (
      frame: ChatMessageFrame,
    ): Promise<void> => {
      if (isOwnDmMessage(frame, currentUserIdRef.current)) {
        // The sender cannot decrypt its own DM copy by design.
        return;
      }

      try {
        const text = await decryptFrame(frame);
        if (cancelled) {
          return;
        }
        setMessages((previous) =>
          mergeMessages(previous, [toDecrypted(frame, text)]),
        );
      } catch (caught) {
        if (cancelled) {
          return;
        }
        setMessages((previous) =>
          mergeMessages(previous, [buildFailedMessage(frame, caught)]),
        );
      }
    };

    const loadHistory = async (cursor: number | null): Promise<void> => {
      if (loadingHistoryRef.current) {
        return;
      }
      loadingHistoryRef.current = true;
      if (!cancelled) {
        setLoadingHistory(true);
      }

      try {
        if (groupId === undefined && peerId === undefined) {
          throw new Error("会话参数缺失。");
        }
        let page;
        if (peerId !== undefined) {
          page = await fetchDmHistory(peerId, cursor);
        } else {
          if (groupId === undefined) {
            throw new Error("群聊 ID 缺失。");
          }
          page = await fetchGroupHistory(groupId, cursor);
        }

        const decrypted: DecryptedMessage[] = [];
        for (const frame of page.results) {
          if (cancelled) {
            return;
          }
          if (isOwnDmMessage(frame, currentUserIdRef.current)) {
            // Same rule as live messages: sender cannot decrypt own DM.
            continue;
          }
          try {
            const text = await decryptFrame(frame);
            decrypted.push(toDecrypted(frame, text));
          } catch (caught) {
            decrypted.push(buildFailedMessage(frame, caught));
          }
        }

        if (cancelled) {
          return;
        }
        setMessages((previous) => mergeMessages(previous, decrypted));
        nextCursorRef.current = page.next;
        setHasMore(page.next !== null);
      } catch (caught) {
        if (!cancelled) {
          setError(`历史消息加载失败：${toErrorMessage(caught)}`);
        }
      } finally {
        loadingHistoryRef.current = false;
        if (!cancelled) {
          setLoadingHistory(false);
        }
      }
    };

    loadMoreRef.current = async (): Promise<void> => {
      if (nextCursorRef.current === null || loadingHistoryRef.current) {
        return;
      }
      await loadHistory(nextCursorRef.current);
    };

    retryDecryptRef.current = async (messageId: number): Promise<void> => {
      const frame = failedFramesRef.current.get(messageId);
      if (frame === undefined) {
        return;
      }

      try {
        if (frame.room_type === "group" && frame.epoch !== null) {
          if (groupId === undefined) {
            throw new Error("群聊 ID 缺失。");
          }
          // Manual refetch is the only path that pulls a new envelope.
          await ensureGroupKey(groupId, frame.epoch);
        }
        const text = await decryptFrame(frame);
        failedFramesRef.current.delete(messageId);
        if (cancelled) {
          return;
        }
        setMessages((previous) =>
          previous.map((message) =>
            message.id === messageId
              ? {
                  ...message,
                  text,
                  placeholder: undefined,
                  decryptError: undefined,
                  missingKeyEpoch: undefined,
                }
              : message,
          ),
        );
        setError(null);
      } catch (caught) {
        if (!cancelled) {
          setError(toErrorMessage(caught));
          setMessages((previous) =>
            previous.map((message) =>
              message.id === messageId
                ? {
                    ...message,
                    decryptError: toErrorMessage(caught),
                  }
                : message,
            ),
          );
        }
      }
    };

    refreshGroupKeyRef.current = async (): Promise<void> => {
      if (groupId === undefined) {
        return;
      }
      try {
        await ensureGroupKey(groupId);
        if (!cancelled) {
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(toErrorMessage(caught));
        }
        throw caught;
      }
    };

    const handleFrame = async (frame: ServerFrame): Promise<void> => {
      if (cancelled) {
        return;
      }

      switch (frame.type) {
        case "ready":
        case "chat.ready":
          currentUserIdRef.current = frame.user_id;
          roomIdRef.current = frame.room_id;
          if (typeof frame.epoch === "number") {
            if (groupId !== undefined) {
              void ensureGroupKey(groupId, frame.epoch).catch((caught) => {
                if (!cancelled) {
                  setError(toErrorMessage(caught));
                }
              });
            }
          }
          return;

        case "chat.message":
          await handleLiveMessage(frame);
          return;

        case "error":
          setError(frame.detail);
          return;

        case "friend.added":
          // The authoritative friend list still comes from REST; this only
          // triggers FriendList.loadFriends() and the sidebar notice.
          emitFriendAdded(frame.friend);
          return;

        case "group.member_removed":
        case "group.member_role_changed":
        case "pong":
          return;

        default:
          return;
      }
    };

    const run = async (): Promise<void> => {
      try {
        const identity = await ensureIdentity();
        if (cancelled) {
          return;
        }
        identityRef.current = identity;
        currentUserIdRef.current = getCurrentUserId();

        if (peerId !== undefined) {
          const peerKey = await fetchFriendPublicKey(peerId);
          if (cancelled) {
            return;
          }
          peerKeyRef.current = peerKey;
        } else if (groupId !== undefined) {
          try {
            await ensureGroupKey(groupId);
          } catch (caught) {
            if (!cancelled) {
              setError(toErrorMessage(caught));
            }
          }
        }

        if (cancelled) {
          return;
        }

        const socket = new ChatSocket(WS_BASE_URL, getAccessToken);
        socketRef.current = socket;

        socket.onOpen(() => {
          if (!cancelled) {
            setCloseCode(null);
            setStatus("open");
          }
        });

        socket.onError((caught) => {
          if (!cancelled) {
            fatalRef.current = true;
            setError(toErrorMessage(caught));
            setStatus("error");
          }
        });

        socket.onClose((event) => {
          if (cancelled) {
            return;
          }
          setCloseCode(event.code);
          if (fatalRef.current) {
            return;
          }
          if (event.code === 4001) {
            fatalRef.current = true;
            setError("登录已过期，请重新登录。");
            setStatus("closed");
            return;
          }
          if (event.code === 4003) {
            fatalRef.current = true;
            setError("没有访问该会话的权限。");
            setStatus("closed");
            return;
          }
          setStatus("connecting");
        });

        socket.onMessage((frame) => {
          void handleFrame(frame);
        });

        const path =
          peerId !== undefined
            ? `/ws/chat/dm/${peerId}/`
            : `/ws/chat/group/${groupId}/`;

        // History and live messages merge by id, so they can load in parallel.
        void loadHistory(null);
        await socket.connect(path);
        if (!cancelled) {
          setStatus("open");
        }
      } catch (caught) {
        if (!cancelled) {
          setError(toErrorMessage(caught));
          // A 4001/4003 close already set the terminal "closed" status above.
          if (!fatalRef.current) {
            setStatus("error");
          }
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
      identityRef.current = null;
      peerKeyRef.current = null;
      currentUserIdRef.current = null;
      roomIdRef.current = null;
      failedFramesRef.current.clear();
      loadMoreRef.current = async () => undefined;
      retryDecryptRef.current = async () => undefined;
      refreshGroupKeyRef.current = async () => undefined;
    };
  }, [peerId, groupId]);

  const sendMessage = useCallback(
    async (plaintext: string): Promise<void> => {
      if (canSendRef.current !== undefined && !canSendRef.current()) {
        // Hard guard used by first-trust and group-member fingerprint checks.
        throw new Error("请先完成安全码确认，再发送消息。");
      }
      if (plaintext.length === 0) {
        throw new Error("消息不能为空。");
      }

      const socket = socketRef.current;
      if (socket === null) {
        throw new Error("WebSocket 尚未连接。");
      }
      const identity = identityRef.current;
      if (identity === null) {
        throw new Error("身份密钥尚未加载。");
      }

      try {
        if (peerId !== undefined) {
          const peerKey = peerKeyRef.current;
          if (peerKey === null) {
            throw new Error("对方公钥尚未加载。");
          }
          const encrypted = await encryptForPeer(
            plaintext,
            identity.privateKey,
            peerKey,
          );
          socket.send({
            type: "chat.send",
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
          });

          // Honest UI placeholder: the sender cannot decrypt this DM.
          const me = currentUserIdRef.current ?? 0;
          const roomId =
            roomIdRef.current ??
            `dm:${Math.min(me, peerId)}:${Math.max(me, peerId)}`;
          const placeholder: DecryptedMessage = {
            id: localIdRef.current--,
            senderId: me,
            roomType: "dm",
            roomId,
            epoch: null,
            createdAt: new Date().toISOString(),
            text: "",
            placeholder: "sent",
          };
          setMessages((previous) => mergeMessages(previous, [placeholder]));
          return;
        }

        if (groupId === undefined) {
          throw new Error("群聊 ID 缺失。");
        }

        // Epoch check: never encrypt with a key that is not the backend's
        // current epoch.
        const detail = await fetchGroupDetail(groupId);
        const groupKey = getCachedGroupKey(groupId, detail.currentEpoch);
        if (groupKey === null) {
          throw new Error("群组密钥已更新，请刷新。");
        }

        const encrypted = await encryptGroupMessage(plaintext, groupKey);
        socket.send({
          type: "chat.send",
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          epoch: detail.currentEpoch,
        });
      } catch (caught) {
        setError(toErrorMessage(caught));
        throw caught;
      }
    },
    [peerId, groupId],
  );

  const loadMore = useCallback((): Promise<void> => {
    return loadMoreRef.current();
  }, []);

  const retryDecrypt = useCallback((messageId: number): Promise<void> => {
    return retryDecryptRef.current(messageId);
  }, []);

  const refreshGroupKey = useCallback((): Promise<void> => {
    return refreshGroupKeyRef.current();
  }, []);

  return {
    messages,
    status,
    closeCode,
    error,
    sendMessage,
    loadMore,
    hasMore,
    loadingHistory,
    retryDecrypt,
    refreshGroupKey,
  };
}
