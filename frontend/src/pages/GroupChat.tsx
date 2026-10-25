import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { getCurrentUser } from "../api/auth";
import { fetchGroupDetail, type GroupDetail } from "../api/groups";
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

interface MemberFingerprint {
  userId: number;
  username: string;
  fingerprint: string | null;
  fingerprintBase64: string | null;
}

interface PendingTrustMember extends MemberFingerprint {
  changed: boolean;
  shortCode: string | null;
}

export function GroupChat() {
  const { groupId: rawGroupId } = useParams<{ groupId: string }>();
  const groupId = rawGroupId === undefined ? Number.NaN : Number(rawGroupId);

  if (!Number.isInteger(groupId) || groupId <= 0) {
    return (
      <section className="empty-state">
        <h1>无效的群组</h1>
        <p>请从群组列表重新选择。</p>
      </section>
    );
  }

  return <GroupChatRoom groupId={groupId} />;
}

function GroupChatRoom({ groupId }: { groupId: number }) {
  const currentUser = getCurrentUser();
  const currentUserId = currentUser?.id ?? null;
  const [trustReady, setTrustReady] = useState(false);
  const [trustChecked, setTrustChecked] = useState(false);
  const trustReadyRef = useRef(false);
  const [pendingTrust, setPendingTrust] = useState<PendingTrustMember[]>([]);
  const [groupCodeInputs, setGroupCodeInputs] = useState<
    Record<number, string>
  >({});
  const [myFingerprintBase64, setMyFingerprintBase64] = useState<
    string | null
  >(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const chat = useChat({
    groupId,
    canSend: () => trustReadyRef.current,
  });
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [memberFingerprints, setMemberFingerprints] = useState<
    MemberFingerprint[]
  >([]);
  const [fingerprintsLoading, setFingerprintsLoading] = useState(false);
  const [fingerprintError, setFingerprintError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setTrustReady(false);
    trustReadyRef.current = false;
    setTrustChecked(false);
    setPendingTrust([]);
    setTrustError(null);

    const load = async (): Promise<void> => {
      try {
        const value = await fetchGroupDetail(groupId);
        if (!cancelled) {
          setDetail(value);
          setDetailError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setDetailError(
            caught instanceof Error ? caught.message : "群组信息加载失败。",
          );
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [groupId]);

  useEffect(() => {
    let cancelled = false;
    const loadMine = async (): Promise<void> => {
      try {
        const identity = await ensureIdentity();
        const fingerprint = await computePublicKeyFingerprint(
          base64ToBytes(identity.publicKeyRaw),
        );
        if (!cancelled) {
          setMyFingerprintBase64(fingerprint);
        }
      } catch (caught) {
        if (!cancelled) {
          setTrustError(
            caught instanceof Error ? caught.message : "本机短码计算失败。",
          );
        }
      }
    };
    void loadMine();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (detail === null) {
      setMemberFingerprints([]);
      setFingerprintsLoading(false);
      setFingerprintError(null);
      return;
    }

    let cancelled = false;
    setMemberFingerprints(
      detail.members.map((member) => ({
        userId: member.user.id,
        username: member.user.username,
        fingerprint: null,
        fingerprintBase64: null,
      })),
    );
    setFingerprintsLoading(true);
    setFingerprintError(null);

    const loadFingerprints = async (): Promise<void> => {
      try {
        const entries = await Promise.all(
          detail.members.map(async (member) => {
            const raw = member.user.public_key.trim();
            const fingerprintBase64 =
              raw === ""
                ? null
                : await computePublicKeyFingerprint(base64ToBytes(raw));
            return {
              userId: member.user.id,
              username: member.user.username,
              fingerprint:
                fingerprintBase64 === null
                  ? null
                  : formatFingerprint(fingerprintBase64),
              fingerprintBase64,
            };
          }),
        );
        if (!cancelled) {
          setMemberFingerprints(entries);
        }
      } catch (caught) {
        if (!cancelled) {
          setFingerprintError(
            caught instanceof Error ? caught.message : "安全码计算失败。",
          );
        }
      } finally {
        if (!cancelled) {
          setFingerprintsLoading(false);
        }
      }
    };

    void loadFingerprints();
    return () => {
      cancelled = true;
    };
  }, [detail]);

  useEffect(() => {
    if (
      detail === null ||
      fingerprintsLoading ||
      myFingerprintBase64 === null
    ) {
      setTrustChecked(false);
      setTrustReady(false);
      trustReadyRef.current = false;
      setGroupCodeInputs({});
      return;
    }

    let cancelled = false;
    setGroupCodeInputs({});
    const checkTrust = async (): Promise<void> => {
      try {
        const pending: PendingTrustMember[] = [];
        for (const member of memberFingerprints) {
          // Trusting your own local identity is meaningless; only peers need
          // an out-of-band record.
          if (member.userId === currentUserId) {
            continue;
          }
          const shortCode =
            member.fingerprintBase64 === null
              ? null
              : await deriveShortCode(
                  myFingerprintBase64,
                  member.fingerprintBase64,
                );
          if (member.fingerprint === null) {
            pending.push({ ...member, changed: false, shortCode });
            continue;
          }
          const record = await getTrustedPeer(member.userId);
          if (cancelled) {
            return;
          }
          if (record === null) {
            pending.push({ ...member, changed: false, shortCode });
          } else if (record.fingerprint !== member.fingerprint) {
            pending.push({ ...member, changed: true, shortCode });
          }
        }
        if (cancelled) {
          return;
        }
        const ready = pending.length === 0;
        setPendingTrust(pending);
        setTrustReady(ready);
        trustReadyRef.current = ready;
        setTrustChecked(true);
        setTrustError(null);
      } catch (caught) {
        if (!cancelled) {
          setTrustError(
            caught instanceof Error
              ? caught.message
              : "群成员安全码信任记录读取失败。",
          );
          setTrustReady(false);
          trustReadyRef.current = false;
          setTrustChecked(true);
        }
      }
    };

    void checkTrust();
    return () => {
      cancelled = true;
    };
  }, [
    detail,
    memberFingerprints,
    fingerprintsLoading,
    currentUserId,
    myFingerprintBase64,
  ]);

  const confirmGroupMember = async (
    member: PendingTrustMember,
  ): Promise<void> => {
    if (member.fingerprint === null || member.shortCode === null) {
      setTrustError(`成员 ${member.username} 尚未上传公钥，无法确认。`);
      return;
    }
    const entered = (groupCodeInputs[member.userId] ?? "").trim();
    if (entered !== member.shortCode) {
      setTrustError("短码不匹配，请重新核对");
      return;
    }
    try {
      await setTrustedPeer(member.userId, member.fingerprint);
      const next = pendingTrust.filter(
        (item) => item.userId !== member.userId,
      );
      const ready = next.length === 0;
      setPendingTrust(next);
      setGroupCodeInputs((previous) => {
        const copy = { ...previous };
        delete copy[member.userId];
        return copy;
      });
      setTrustReady(ready);
      trustReadyRef.current = ready;
      setTrustError(null);
    } catch (caught) {
      setTrustError(
        caught instanceof Error ? caught.message : "安全码信任记录保存失败。",
      );
    }
  };

  const confirmNextGroupMember = (): void => {
    const next = pendingTrust.find(
      (member) => member.fingerprint !== null && member.shortCode !== null,
    );
    if (next === undefined) {
      setTrustError("没有可确认的成员：仍有成员尚未上传公钥。");
      return;
    }
    void confirmGroupMember(next);
  };

  const confirmAllGroupMembers = async (): Promise<void> => {
    if (pendingTrust.length === 0) {
      return;
    }
    for (const member of pendingTrust) {
      if (member.fingerprint === null || member.shortCode === null) {
        setTrustError(`成员 ${member.username} 尚未上传公钥，无法确认。`);
        return;
      }
      const entered = (groupCodeInputs[member.userId] ?? "").trim();
      if (entered !== member.shortCode) {
        setTrustError("短码不匹配，请重新核对");
        return;
      }
    }

    try {
      await Promise.all(
        pendingTrust.map((member) =>
          setTrustedPeer(member.userId, member.fingerprint as string),
        ),
      );
      setPendingTrust([]);
      setGroupCodeInputs({});
      setTrustReady(true);
      trustReadyRef.current = true;
      setTrustError(null);
    } catch (caught) {
      setTrustError(
        caught instanceof Error ? caught.message : "安全码信任记录保存失败。",
      );
    }
  };

  const handleRefreshKey = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await chat.refreshGroupKey();
      const value = await fetchGroupDetail(groupId);
      setDetail(value);
      setDetailError(null);
    } catch (caught) {
      setDetailError(
        caught instanceof Error ? caught.message : "群组密钥刷新失败。",
      );
    } finally {
      setRefreshing(false);
    }
  };

  const visibleError = chat.error ?? detailError;

  return (
    <section className="chat-room">
      <header className="chat-header">
        <div>
          <h1>{detail?.name ?? `群组 #${groupId}`}</h1>
          <p className="chat-subtitle">
            {detail === null
              ? "端到端加密群聊"
              : `epoch ${detail.currentEpoch} · ${detail.members.length} 人`}
          </p>
        </div>
        <div className="chat-header-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => void handleRefreshKey()}
            disabled={refreshing}
          >
            {refreshing ? "刷新中…" : "刷新群组密钥"}
          </button>
          <ConnectionStatus status={chat.status} closeCode={chat.closeCode} />
        </div>
      </header>

      {detail !== null && trustChecked && !trustReady && (
        <section className="group-trust-banner" aria-label="群成员指纹待确认">
          <h2>群成员指纹待确认</h2>
          <p className="security-code-hint">
            请通过其他可信渠道（当面、电话）比对以下成员的指纹是否一致
          </p>
          <p className="security-code-hint">
            请通过电话/当面核对短码，并输入每位成员念出的 6 位短码
          </p>
          <ul>
            {pendingTrust.map((member) => (
              <li key={member.userId} className="group-trust-member">
                <strong>{member.username}</strong>
                <code>
                  {member.fingerprint ?? "尚未上传公钥"}
                </code>
                {member.changed && (
                  <span className="trust-warning">
                    公钥已变化，请重新确认
                  </span>
                )}
                <span className="group-trust-code">
                  短码：
                  <strong>{member.shortCode ?? "------"}</strong>
                </span>
                <input
                  className="group-trust-code-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  pattern="[0-9]{6}"
                  placeholder="6 位短码"
                  aria-label={`${member.username} 的短码`}
                  value={groupCodeInputs[member.userId] ?? ""}
                  onChange={(event) =>
                    setGroupCodeInputs((previous) => ({
                      ...previous,
                      [member.userId]: event.target.value
                        .replace(/\D+/g, "")
                        .slice(0, 6),
                    }))
                  }
                  disabled={member.shortCode === null}
                />
                <button
                  className="text-button"
                  type="button"
                  onClick={() => void confirmGroupMember(member)}
                  disabled={
                    member.fingerprint === null ||
                    member.shortCode === null
                  }
                >
                  确认
                </button>
              </li>
            ))}
          </ul>
          <div className="group-trust-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={confirmNextGroupMember}
              disabled={
                !pendingTrust.some((member) => member.fingerprint !== null)
              }
            >
              逐个确认
            </button>
            <button
              className="primary-button"
              type="button"
              onClick={() => void confirmAllGroupMembers()}
              disabled={
                !pendingTrust.some((member) => member.fingerprint !== null)
              }
            >
              全部确认
            </button>
          </div>
          {trustError !== null && (
            <p className="inline-error" role="alert">
              {trustError}
            </p>
          )}
        </section>
      )}

      {detail !== null && (
        <section className="member-fingerprints" aria-label="群成员公钥指纹">
          <h2>群成员公钥指纹</h2>
          <ul>
            {memberFingerprints.map((member) => (
              <li key={member.userId}>
                <span className="member-fingerprint-name">
                  {member.username}
                </span>
                <code>
                  {fingerprintsLoading
                    ? "计算中…"
                    : member.fingerprint ?? "尚未上传公钥"}
                </code>
              </li>
            ))}
          </ul>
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

      <MessageList
        messages={chat.messages}
        currentUserId={currentUserId}
        hasMore={chat.hasMore}
        loadingHistory={chat.loadingHistory}
        onLoadMore={chat.loadMore}
        onRetryDecrypt={chat.retryDecrypt}
      />

      <MessageInput
        onSend={chat.sendMessage}
        disabled={chat.status !== "open" || !trustReady}
      />
    </section>
  );
}
