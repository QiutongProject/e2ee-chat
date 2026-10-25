import { useCallback, useEffect, useRef, useState } from "react";

import {
  fetchDemoReady,
  type DemoReadyResponse,
} from "../api/demo";

export function DemoStatus() {
  const [data, setData] = useState<DemoReadyResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);
    try {
      const value = await fetchDemoReady();
      if (requestId !== requestIdRef.current) {
        return;
      }
      setData(value);
      setError(null);
    } catch (caught) {
      if (requestId !== requestIdRef.current) {
        return;
      }
      setError(
        caught instanceof Error ? caught.message : "演示状态加载失败。",
      );
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    // ChatLayout starts uploading the current identity's public key in
    // parallel with this mount.  Re-check once after that settles so the
    // indicator does not flash a false "not ready" on first login.
    const timer = window.setTimeout(() => {
      void load();
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [load]);

  const handleToggle = (): void => {
    // Refresh when opening so the indicator reflects recent key/friend/group
    // changes instead of only the state from initial mount.
    if (!open) {
      void load();
    }
    setOpen(!open);
  };

  const statusClass =
    data === null
      ? error !== null
        ? "not-ready"
        : "unknown"
      : data.ready
        ? "ready"
        : "not-ready";
  const statusText =
    data === null
      ? loading
        ? "检查中…"
        : "未就绪"
      : data.ready
        ? "就绪"
        : "未就绪";

  return (
    <section className="demo-status" aria-label="演示就绪状态">
      <button
        className={`demo-status-toggle ${statusClass}`}
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        aria-controls="demo-status-details"
      >
        <span className="demo-status-dot" aria-hidden="true" />
        演示状态：{statusText}
      </button>

      {open && (
        <div id="demo-status-details" className="demo-status-details">
          {loading && <p className="demo-status-muted">正在检查…</p>}
          {error !== null && (
            <p className="demo-status-error" role="alert">
              {error}
            </p>
          )}

          {data !== null && (
            <>
              <h3 className="demo-status-heading">用户</h3>
              <table className="demo-status-table">
                <thead>
                  <tr>
                    <th>用户</th>
                    <th>公钥长度</th>
                    <th>好友</th>
                    <th>群组</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((user) => (
                    <tr key={user.username}>
                      <td>{user.username}</td>
                      <td>{user.publicKeyLen}</td>
                      <td>{user.friendCount}</td>
                      <td>{user.groupCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 className="demo-status-heading">群组缺失成员</h3>
              {data.groups.length === 0 ? (
                <p className="demo-status-muted">没有群组。</p>
              ) : (
                <ul className="demo-status-groups">
                  {data.groups.map((group) => (
                    <li key={group.id}>
                      <span>{group.name}</span>
                      <span
                        className={
                          group.missingMembers.length > 0
                            ? "demo-status-missing"
                            : "demo-status-ok"
                        }
                      >
                        {group.missingMembers.length > 0
                          ? group.missingMembers.join(", ")
                          : "无缺失"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
