import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { getCurrentUser } from "../api/auth";
import { fetchFriend, type Friend } from "../api/friends";
import { ensureIdentity } from "../api/identity";
import { ConnectionStatus } from "../components/ConnectionStatus";
import { MessageInput } from "../components/MessageInput";
import { MessageList } from "../components/MessageList";
import {
  base64ToBytes,
  computePublicKeyFingerprint,
  deriveShortCode,
  formatFingerprint,
} from "../crypto/ecdh";
import { useChat } from "../hooks/useChat";
import { getTrustedPeer, setTrustedPeer } from "../trust/trustStore";

type DmTrustState =
  | "checking"
  | "trusted"
  | "untrusted"
  | "changed"
  | "missing-key";

export function DMChat() {
  const { peerId: rawPeerId } = useParams<{ peerId: string }>();
  const peerId = rawPeerId === undefined ? Number.NaN : Number(rawPeerId);

  if (!Number.isInteger(peerId) || peerId <= 0) {
    return (
      <section className="empty-state">
        <h1>无效的会话</h1>
        <p>请从好友列表重新选择聊天对象。</p>
      </section>
    );
  }

  return <DMChatRoom peerId={peerId} />;
}

function DMChatRoom({ peerId }: { peerId: number }) {
  const currentUser = getCurrentUser();
  const currentUserId = currentUser?.id ?? null;
  const [trustState, setTrustState] = useState<DmTrustState>("checking");
  const trustStateRef = useRef<DmTrustState>("checking");
  useEffect(() => {
    trustStateRef.current = trustState;
  }, [trustState]);

  const [friend, setFriend] = useState<Friend | null>(null);
  const [friendError, setFriendError] = useState<string | null>(null);
  const [myFingerprint, setMyFingerprint] = useState<string | null>(null);
  const [peerFingerprint, setPeerFingerprint] = useState<string | null>(null);
  const [shortCode, setShortCode] = useState<string | null>(null);
  const [shortCodeError, setShortCodeError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [fingerprintError, setFingerprintError] = useState<string | null>(
    null,
  );
  const [trustError, setTrustError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  const chat = useChat({
    peerId,
    canSend: () => trustStateRef.current === "trusted",
  });

  useEffect(() => {
    let cancelled = false;
    setFriend(null);
    setFriendError(null);
    setMyFingerprint(null);
    setPeerFingerprint(null);
    setShortCode(null);
    setShortCodeError(null);
    setCodeInput("");
    setCodeError(null);
    setFingerprintError(null);
    setTrustError(null);
    setDeclined(false);
    trustStateRef.current = "checking";
    setTrustState("checking");

    const load = async (): Promise<void> => {
      try {
        const value = await fetchFriend(peerId);
        if (!cancelled) {
          setFriend(value);
          setFriendError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setFriendError(
            caught instanceof Error ? caught.message : "好友信息加载失败。",
          );
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [peerId]);

  useEffect(() => {
    if (friend === null) {
      return;
    }
    let cancelled = false;
    setMyFingerprint(null);
    setPeerFingerprint(null);
    setShortCode(null);
    setShortCodeError(null);
    setCodeInput("");
    setCodeError(null);
    setFingerprintError(null);

    const loadFingerprints = async (): Promise<void> => {
      try {
        const identity = await ensureIdentity();
        const mineBase64 = await computePublicKeyFingerprint(
          base64ToBytes(identity.publicKeyRaw),
        );
        const mine = formatFingerprint(mineBase64);
        const peerRaw = friend.user.public_key.trim();
        let peerBase64: string | null = null;
        let peer: string | null = null;
        let code: string | null = null;
        if (peerRaw !== "") {
          peerBase64 = await computePublicKeyFingerprint(
            base64ToBytes(peerRaw),
          );
          peer = formatFingerprint(peerBase64);
          code = await deriveShortCode(mineBase64, peerBase64);
        }
        if (!cancelled) {
          setMyFingerprint(mine);
          setPeerFingerprint(peer);
          setShortCode(code);
          setShortCodeError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setFingerprintError(
            caught instanceof Error ? caught.message : "安全码计算失败。",
          );
          setShortCodeError(
            caught instanceof Error ? caught.message : "短码计算失败。",
          );
        }
      }
    };

    void loadFingerprints();
    return () => {
      cancelled = true;
    };
  }, [friend]);

  useEffect(() => {
    if (friend === null) {
      return;
    }
    if (peerFingerprint === null) {
      // There is nothing a user can compare until the peer uploads a key.
      if (friend.user.public_key.trim() === "") {
        trustStateRef.current = "missing-key";
        setTrustState("missing-key");
      }
      return;
    }

    let cancelled = false;
    const checkTrust = async (): Promise<void> => {
      try {
        const record = await getTrustedPeer(peerId);
        if (cancelled) {
          return;
        }
        if (record === null) {
          trustStateRef.current = "untrusted";
          setTrustState("untrusted");
        } else if (record.fingerprint !== peerFingerprint) {
          // Never silently overwrite an existing trust record.
          trustStateRef.current = "changed";
          setTrustState("changed");
        } else {
          trustStateRef.current = "trusted";
          setTrustState("trusted");
        }
      } catch (caught) {
        if (!cancelled) {
          setTrustError(
            caught instanceof Error
              ? caught.message
              : "安全码信任记录读取失败。",
          );
          trustStateRef.current = "untrusted";
          setTrustState("untrusted");
        }
      }
    };

    void checkTrust();
    return () => {
      cancelled = true;
    };
  }, [friend, peerFingerprint, peerId]);

  const confirmTrust = async (): Promise<void> => {
    if (peerFingerprint === null || shortCode === null) {
      setCodeError("短码尚未准备好，请稍后重试。");
      return;
    }
    if (codeInput.trim() !== shortCode) {
      setCodeError("短码不匹配，请重新核对");
      return;
    }
    setCodeError(null);
    setTrustError(null);
    try {
      await setTrustedPeer(peerId, peerFingerprint);
      trustStateRef.current = "trusted";
      setTrustState("trusted");
      setDeclined(false);
    } catch (caught) {
      setTrustError(
        caught instanceof Error ? caught.message : "安全码信任记录保存失败。",
      );
    }
  };

  const visibleError = chat.error ?? friendError;

  return (
    <section className="chat-room">
      <header className="chat-header">
        <div>
          <h1>{friend?.user.username ?? `用户 #${peerId}`}</h1>
          <p className="chat-subtitle">端到端加密私聊</p>
        </div>
        <ConnectionStatus status={chat.status} closeCode={chat.closeCode} />
      </header>

      {friend !== null && (
        <section className="security-code" aria-label="安全码">
          <div className="security-code-heading">
            <h2>安全码</h2>
            <p className="security-code-hint">
              请通过其他可信渠道（当面、电话）比对双方指纹是否一致
            </p>
          </div>
          <dl className="fingerprint-pairs">
            <div>
              <dt>我（{currentUser?.username ?? "当前用户"}）</dt>
              <dd>
                <code>{myFingerprint ?? "计算中…"}</code>
              </dd>
            </div>
            <div>
              <dt>{friend.user.username}</dt>
              <dd>
                <code>
                  {peerFingerprint ??
                    (friend.user.public_key.trim() === ""
                      ? "对方尚未上传公钥"
                      : "计算中…")}
                </code>
              </dd>
            </div>
          </dl>
          {fingerprintError !== null && (
            <p className="inline-error" role="alert">
              {fingerprintError}
            </p>
          )}
        </section>
      )}

      {visibleError !== null && (
        <p className="banner banner-error" role="alert">
          {visibleError}
        </p>
      )}

      <div className="message-area">
        <MessageList
          messages={chat.messages}
          currentUserId={currentUserId}
          hasMore={chat.hasMore}
          loadingHistory={chat.loadingHistory}
          onLoadMore={chat.loadMore}
          onRetryDecrypt={chat.retryDecrypt}
        />

        {trustState !== "trusted" && (
          <div
            className="trust-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="安全码确认"
          >
            <div className="trust-panel">
              <h2>
                {trustState === "changed"
                  ? "对端公钥已变化"
                  : trustState === "missing-key"
                    ? "对端公钥缺失"
                    : "首次信任确认"}
              </h2>
              {trustState === "changed" && (
                <p className="trust-warning" role="alert">
                  对端公钥已变化，可能是设备更换或中间人攻击
                </p>
              )}
              <p className="security-code-hint">
                请通过电话/当面核对双方短码是否一致。确认后请输入对方念出的短码：
              </p>
              <dl className="fingerprint-pairs">
                <div>
                  <dt>我（{currentUser?.username ?? "当前用户"}）</dt>
                  <dd>
                    <code>{myFingerprint ?? "计算中…"}</code>
                  </dd>
                </div>
                <div>
                  <dt>{friend?.user.username ?? "对端"}</dt>
                  <dd>
                    <code>
                      {peerFingerprint ??
                        (trustState === "missing-key"
                          ? "对方尚未上传公钥"
                          : "计算中…")}
                    </code>
                  </dd>
                </div>
              </dl>
              <div className="trust-short-code">
                <span>双方短码</span>
                <strong className="trust-short-code-value">
                  {shortCode ?? "------"}
                </strong>
              </div>
              {shortCodeError !== null && (
                <p className="inline-error" role="alert">
                  {shortCodeError}
                </p>
              )}
              <label className="trust-code-label" htmlFor="dm-trust-code">
                对方念出的短码
                <input
                  id="dm-trust-code"
                  className="trust-code-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  pattern="[0-9]{6}"
                  placeholder="6 位数字"
                  value={codeInput}
                  onChange={(event) => {
                    setCodeInput(
                      event.target.value.replace(/\D+/g, "").slice(0, 6),
                    );
                    setCodeError(null);
                  }}
                  disabled={shortCode === null || trustState === "checking"}
                />
              </label>
              {codeError !== null && (
                <p className="inline-error" role="alert">
                  {codeError}
                </p>
              )}
              {trustState === "checking" && (
                <p className="trust-note">正在读取安全码信任记录…</p>
              )}
              {trustState === "missing-key" && (
                <p className="trust-note">
                  对端尚未上传公钥，无法完成带外比对，消息发送保持禁用。
                </p>
              )}
              {trustError !== null && (
                <p className="inline-error" role="alert">
                  {trustError}
                </p>
              )}
              {declined && (
                <p className="trust-note" role="status">
                  已暂不确认：消息发送保持禁用。
                </p>
              )}
              <div className="trust-actions">
                <button
                  className="primary-button"
                  type="button"
                  onClick={() => void confirmTrust()}
                  disabled={
                    shortCode === null ||
                    trustState === "checking" ||
                    peerFingerprint === null
                  }
                >
                  确认验证
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => setDeclined(true)}
                >
                  暂不确认
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <MessageInput
        onSend={chat.sendMessage}
        disabled={chat.status !== "open" || trustState !== "trusted"}
      />
    </section>
  );
}
