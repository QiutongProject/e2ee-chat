import { useEffect, useRef, useState } from "react";

import type { DecryptedMessage } from "../types";

interface MessageListProps {
  messages: DecryptedMessage[];
  currentUserId: number | null;
  hasMore: boolean;
  loadingHistory: boolean;
  onLoadMore: () => Promise<void>;
  onRetryDecrypt: (messageId: number) => Promise<void>;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MessageList({
  messages,
  currentUserId,
  hasMore,
  loadingHistory,
  onLoadMore,
  onRetryDecrypt,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastIdRef = useRef<number | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (last !== undefined && last.id !== lastIdRef.current) {
      lastIdRef.current = last.id;
      // Only jump to the bottom for a genuinely new newest message, not when
      // an older history page is prepended.
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages]);

  const handleRetry = async (messageId: number): Promise<void> => {
    setRetryingId(messageId);
    try {
      await onRetryDecrypt(messageId);
    } catch {
      // useChat stores the user-visible error; the row keeps its placeholder.
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <div className="message-list">
      {hasMore && (
        <div className="load-more-row">
          <button
            className="text-button"
            type="button"
            onClick={() => void onLoadMore()}
            disabled={loadingHistory}
          >
            {loadingHistory ? "加载中…" : "加载更早消息"}
          </button>
        </div>
      )}

      {loadingHistory && messages.length === 0 && (
        <p className="muted">历史消息加载中…</p>
      )}

      {!loadingHistory && messages.length === 0 && (
        <p className="empty-hint">还没有消息，发一条开始聊天。</p>
      )}

      {messages.map((message) => {
        const isSelf =
          message.placeholder === "sent" ||
          (currentUserId !== null && message.senderId === currentUserId);

        return (
          <div
            className={`message-row ${isSelf ? "self" : "peer"}`}
            key={message.id}
          >
            <div
              className={`bubble${
                message.placeholder === "sent" ? " bubble-sent" : ""
              }${message.decryptError !== undefined ? " bubble-error" : ""}`}
            >
              {message.placeholder === "sent" ? (
                <span className="sent-label">已发送</span>
              ) : message.decryptError !== undefined ? (
                <>
                  <p className="decrypt-error">{message.decryptError}</p>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => void handleRetry(message.id)}
                    disabled={retryingId !== null}
                  >
                    {retryingId === message.id
                      ? "重试中…"
                      : message.missingKeyEpoch !== undefined
                        ? `重新拉取 epoch ${message.missingKeyEpoch} 密钥`
                        : "重试解密"}
                  </button>
                </>
              ) : (
                <span className="message-text">{message.text}</span>
              )}

              <time className="message-meta" dateTime={message.createdAt}>
                {message.placeholder === "sent"
                  ? "等待对端回复"
                  : formatTime(message.createdAt)}
              </time>
            </div>
          </div>
        );
      })}

      <div ref={bottomRef} />
    </div>
  );
}
