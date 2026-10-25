import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink } from "react-router-dom";

import { fetchFriends, type Friend } from "../api/friends";
import { subscribeFriendAdded } from "../events/friendAdded";
import { AddFriendBar } from "./AddFriendBar";

export function FriendList() {
  const [friends, setFriends] = useState<Friend[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [friendNotice, setFriendNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const loadFriends = useCallback(async (): Promise<void> => {
    try {
      const data = await fetchFriends();
      if (mountedRef.current) {
        setFriends(data);
        setError(null);
      }
    } catch (caught) {
      if (mountedRef.current) {
        setError(
          caught instanceof Error ? caught.message : "好友列表加载失败。",
        );
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadFriends();
    return () => {
      mountedRef.current = false;
    };
  }, [loadFriends]);

  // 对方添加我时现在会收到 friend.added 推送；focus/visibilitychange 仅作为
  // 断线、错过推送或旧后端的兜底，手动刷新按钮继续保留。
  useEffect(() => {
    const refreshOnFocus = (): void => {
      void loadFriends();
    };
    const refreshOnVisible = (): void => {
      if (document.visibilityState === "visible") {
        void loadFriends();
      }
    };

    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnVisible);
    return () => {
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnVisible);
    };
  }, [loadFriends]);

  // friend.added 只触发刷新和一次提示；好友状态仍以 GET 结果为准。
  useEffect(() => {
    return subscribeFriendAdded((friend) => {
      setFriendNotice(`${friend.username} 已将你添加为好友`);
      void loadFriends();
    });
  }, [loadFriends]);

  // 提示自动消失；用户也可以点关闭按钮提前收起。
  useEffect(() => {
    if (friendNotice === null) {
      return;
    }
    const timer = window.setTimeout(() => setFriendNotice(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [friendNotice]);

  return (
    <section className="sidebar-section">
      <div className="sidebar-title-row">
        <h2 className="sidebar-title">好友</h2>
        {/* 仍然保留手动刷新，覆盖断线或错过推送的情况。 */}
        <button
          className="secondary-button refresh-friends-button"
          type="button"
          onClick={() => {
            void loadFriends();
          }}
          aria-label="刷新好友列表"
        >
          刷新
        </button>
      </div>

      {friendNotice !== null && (
        <div className="friend-added-notice" role="status">
          <span>{friendNotice}</span>
          <button
            className="notice-close"
            type="button"
            aria-label="关闭提示"
            onClick={() => setFriendNotice(null)}
          >
            ×
          </button>
        </div>
      )}

      <AddFriendBar
        onAdded={() => {
          void loadFriends();
        }}
      />

      {loading && <p className="muted">加载中…</p>}
      {error !== null && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {!loading && error === null && friends.length === 0 && (
        <p className="muted">还没有好友。</p>
      )}

      <ul className="nav-list">
        {friends.map((friend) => (
          <li key={friend.user.id}>
            <NavLink
              to={`/chat/dm/${friend.user.id}`}
              className={({ isActive }) =>
                isActive ? "nav-item active" : "nav-item"
              }
            >
              <span className="nav-label">{friend.user.username}</span>
              <span className="nav-meta">私聊</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
