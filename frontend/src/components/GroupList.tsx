import { useEffect, useState, type FormEvent } from "react";
import { NavLink, useNavigate } from "react-router-dom";

import { fetchFriends, type Friend } from "../api/friends";
import {
  createGroup,
  fetchGroupDetail,
  fetchGroups,
  toGroupKeyMembers,
  type GroupDetail,
  type GroupSummary,
} from "../api/groups";
import { rotateGroupKey, redistributeGroupKey } from "../api/groupKeys";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RotateTarget {
  group: GroupSummary;
  detail: GroupDetail;
}

export function GroupList() {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);
  const [rotatingId, setRotatingId] = useState<number | null>(null);
  const [redistributingId, setRedistributingId] = useState<number | null>(null);
  const [openingRotateId, setOpeningRotateId] = useState<number | null>(null);
  const [rotateTarget, setRotateTarget] = useState<RotateTarget | null>(null);
  const [rotateSuccess, setRotateSuccess] = useState<string | null>(null);
  const [rotateWarning, setRotateWarning] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async (): Promise<void> => {
      try {
        const [groupData, friendData] = await Promise.all([
          fetchGroups(),
          fetchFriends(),
        ]);
        if (!cancelled) {
          setGroups(groupData);
          setFriends(friendData);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(errorText(caught));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const reloadGroups = async (): Promise<void> => {
    const data = await fetchGroups();
    setGroups(data);
  };

  const toggleMember = (userId: number): void => {
    setSelected((previous) =>
      previous.includes(userId)
        ? previous.filter((id) => id !== userId)
        : [...previous, userId],
    );
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (name.trim() === "" || creating) {
      return;
    }

    setCreating(true);
    setError(null);

    try {
      const group = await createGroup(name.trim(), selected);
      const detail = await fetchGroupDetail(group.id);
      // Initial epoch is 1; distribute it before anyone sends.
      await rotateGroupKey(group.id, toGroupKeyMembers(detail), 1);
      await reloadGroups();
      setName("");
      setSelected([]);
      navigate(`/chat/group/${group.id}`);
    } catch (caught) {
      setError(`创建群组或分发密钥失败：${errorText(caught)}`);
      try {
        await reloadGroups();
      } catch {
        // The original error is already visible.
      }
    } finally {
      setCreating(false);
    }
  };

  const handleOpenRotateConfirm = async (
    group: GroupSummary,
  ): Promise<void> => {
    if (
      rotatingId !== null ||
      redistributingId !== null ||
      openingRotateId !== null ||
      rotateTarget !== null
    ) {
      return;
    }
    setOpeningRotateId(group.id);
    setError(null);
    setRotateSuccess(null);
    setRotateWarning(null);

    try {
      // Snapshot the member list for the modal.  The confirmation content is
      // intentionally based on this point-in-time list.
      const detail = await fetchGroupDetail(group.id);
      setRotateTarget({ group, detail });
    } catch (caught) {
      setError(`读取群组成员失败：${errorText(caught)}`);
    } finally {
      setOpeningRotateId(null);
    }
  };

  const handleConfirmRotate = async (): Promise<void> => {
    if (rotateTarget === null || rotatingId !== null) {
      return;
    }
    const { group, detail } = rotateTarget;
    setRotatingId(group.id);
    setError(null);

    try {
      // Re-fetch immediately before rotating.  The modal list is only a
      // snapshot; a member joining/leaving while it is open must not be
      // silently distributed to an incomplete set.
      const latest = await fetchGroupDetail(group.id);
      const snapshotIds = detail.members
        .map((member) => member.user.id)
        .sort((a, b) => a - b);
      const latestIds = latest.members
        .map((member) => member.user.id)
        .sort((a, b) => a - b);
      if (
        snapshotIds.length !== latestIds.length ||
        snapshotIds.some((id, index) => id !== latestIds[index])
      ) {
        setRotateTarget({ group, detail: latest });
        setRotateWarning("群成员已发生变化，请重新确认");
        return;
      }

      const newEpoch = await rotateGroupKey(
        group.id,
        toGroupKeyMembers(latest),
      );
      setRotateTarget(null);
      setRotateWarning(null);
      setRotateSuccess(
        `密钥已轮换到 epoch ${newEpoch}，请通知成员刷新`,
      );
      await reloadGroups();
    } catch (caught) {
      setError(`轮换群组密钥失败：${errorText(caught)}`);
    } finally {
      setRotatingId(null);
    }
  };

  const handleRedistribute = async (group: GroupSummary): Promise<void> => {
    if (
      rotatingId !== null ||
      redistributingId !== null ||
      openingRotateId !== null ||
      rotateTarget !== null
    ) {
      return;
    }
    setRedistributingId(group.id);
    setError(null);
    setRotateSuccess(null);

    try {
      await redistributeGroupKey(group.id);
      await reloadGroups();
    } catch (caught) {
      // 后端 detail（例如“以下成员尚未上传公钥：X”）原样展示，不加重写。
      setError(errorText(caught));
    } finally {
      setRedistributingId(null);
    }
  };

  return (
    <section className="sidebar-section">
      <h2 className="sidebar-title">群组</h2>

      {loading && <p className="muted">加载中…</p>}
      {error !== null && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {rotateSuccess !== null && (
        <p className="banner-success" role="status">
          {rotateSuccess}
        </p>
      )}

      {!loading && groups.length === 0 && (
        <p className="muted">还没有群组，先创建一个。</p>
      )}

      <ul className="nav-list">
        {groups.map((group) => (
          <li key={group.id}>
            <NavLink
              to={`/chat/group/${group.id}`}
              className={({ isActive }) =>
                isActive ? "nav-item active" : "nav-item"
              }
            >
              <span className="nav-label">{group.name}</span>
              <span className="nav-meta">
                epoch {group.currentEpoch} · {group.memberCount} 人
              </span>
            </NavLink>
            {group.role === "owner" && (
              <div className="group-key-actions">
                <button
                  className="text-button"
                  type="button"
                  title="使用当前 epoch 密钥重新包裹，epoch 不变"
                  onClick={() => void handleRedistribute(group)}
                  disabled={
                    rotatingId !== null ||
                    redistributingId !== null ||
                    openingRotateId !== null ||
                    rotateTarget !== null
                  }
                >
                  {redistributingId === group.id
                    ? "分发中…"
                    : "重新分发当前密钥"}
                </button>
                <button
                  className="text-button"
                  type="button"
                  title="生成新密钥并递增到下一个 epoch（需二次确认）"
                  onClick={() => void handleOpenRotateConfirm(group)}
                  disabled={
                    rotatingId !== null ||
                    redistributingId !== null ||
                    openingRotateId !== null ||
                    rotateTarget !== null
                  }
                >
                  {openingRotateId === group.id
                    ? "准备确认…"
                    : rotatingId === group.id
                      ? "轮换中…"
                      : "轮换群组密钥"}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <form className="group-form" onSubmit={handleCreate}>
        <h3 className="group-form-title">创建群组</h3>
        <input
          className="text-input"
          placeholder="群组名称"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={128}
          disabled={creating}
          required
        />

        {friends.length > 0 && (
          <fieldset className="member-picker">
            <legend>选择成员</legend>
            {friends.map((friend) => (
              <label key={friend.user.id} className="member-option">
                <input
                  type="checkbox"
                  checked={selected.includes(friend.user.id)}
                  onChange={() => toggleMember(friend.user.id)}
                  disabled={creating}
                />
                {friend.user.username}
              </label>
            ))}
          </fieldset>
        )}

        <button
          className="secondary-button"
          type="submit"
          disabled={creating || name.trim() === ""}
        >
          {creating ? "创建并分发密钥…" : "创建群组"}
        </button>
      </form>

      {rotateTarget !== null && (
        <div className="modal-backdrop">
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rotate-dialog-title"
          >
            <h2 id="rotate-dialog-title">确认轮换群组密钥</h2>
            {rotateWarning !== null && (
              <p className="trust-warning" role="alert">
                {rotateWarning}
              </p>
            )}
            <p>
              当前 epoch：{rotateTarget.detail.currentEpoch} →{" "}
              {rotateTarget.detail.currentEpoch + 1}
            </p>
            <p className="modal-members">
              受影响成员：
              {rotateTarget.detail.members
                .map((member) => member.user.username)
                .join("、")}
            </p>
            <p>
              轮换后，所有成员的旧 epoch 密钥立即作废，需要重新拉取新密钥才能继续发送消息
            </p>
            <div className="modal-actions">
              <button
                className="primary-button"
                type="button"
                onClick={() => void handleConfirmRotate()}
                disabled={rotatingId !== null}
              >
                {rotatingId !== null ? "轮换中…" : "确认轮换"}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => {
                  setRotateTarget(null);
                  setRotateWarning(null);
                }}
                disabled={rotatingId !== null}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
