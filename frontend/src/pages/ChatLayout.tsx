import { useEffect, useState } from "react";
import { Outlet, useNavigate } from "react-router-dom";

import { getCurrentUser, logout } from "../api/auth";
import { ensureIdentity } from "../api/identity";
import {
  base64ToBytes,
  clearGroupKeyCache,
  computePublicKeyFingerprint,
  formatFingerprint,
} from "../crypto/ecdh";
import { DemoStatus } from "../components/DemoStatus";
import { FriendList } from "../components/FriendList";
import { GroupList } from "../components/GroupList";

export function ChatLayout() {
  const navigate = useNavigate();
  const user = getCurrentUser();
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const loadFingerprint = async (): Promise<void> => {
      try {
        const identity = await ensureIdentity();
        const value = formatFingerprint(
          await computePublicKeyFingerprint(
            base64ToBytes(identity.publicKeyRaw),
          ),
        );
        if (!cancelled) {
          setFingerprint(value);
        }
      } catch (caught) {
        if (!cancelled) {
          setIdentityError(
            caught instanceof Error ? caught.message : "身份密钥加载失败。",
          );
        }
      }
    };

    void loadFingerprint();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      // Keep the IndexedDB identity (needed to decrypt history later) but
      // never keep group epoch keys in memory across a logout.
      clearGroupKeyCache();
      navigate("/login", { replace: true });
    }
  };

  return (
    <div className="chat-layout">
      <aside className="sidebar">
        <header className="sidebar-header">
          <div className="identity">
            <strong>{user?.username ?? "我"}</strong>
            <span className="fingerprint" title={fingerprint ?? undefined}>
              {fingerprint ?? "公钥指纹加载中…"}
            </span>
          </div>
          <button
            className="secondary-button"
            type="button"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
          >
            {loggingOut ? "退出中…" : "退出"}
          </button>
        </header>

        {identityError !== null && (
          <p className="inline-error" role="alert">
            {identityError}
          </p>
        )}

        <FriendList />
        <GroupList />
        <DemoStatus />
      </aside>

      <main className="chat-main">
        <Outlet />
      </main>
    </div>
  );
}
