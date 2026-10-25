import { useState, type FormEvent } from "react";

import { ApiError } from "../api/auth";
import { addFriend } from "../api/friends";

interface AddFriendBarProps {
  /** Called after a successful add (created or already friends). */
  onAdded: () => void;
}

interface Feedback {
  kind: "success" | "error";
  text: string;
}

export function AddFriendBar({ onAdded }: AddFriendBarProps) {
  const [username, setUsername] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = username.trim();
    if (name === "") {
      setFeedback({ kind: "error", text: "请输入用户名" });
      return;
    }
    if (submitting) {
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      const result = await addFriend(name);
      setUsername("");
      setFeedback({
        kind: "success",
        text: result.created
          ? `已添加 ${result.friend.username}`
          : `${result.friend.username} 已是好友`,
      });
      onAdded();
    } catch (caught) {
      // 优先展示后端精确的 detail，其次使用 ApiError 的解析消息；
      // 非 ApiError（网络/解析异常）统一用中文兜底，避免显示英文异常。
      const text =
        caught instanceof ApiError
          ? (caught.detail ?? caught.message)
          : "添加好友失败";
      setFeedback({ kind: "error", text });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="add-friend" onSubmit={handleSubmit}>
      <div className="add-friend-row">
        <input
          className="text-input"
          placeholder="输入用户名添加好友"
          aria-label="要添加的用户名"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          maxLength={150}
          disabled={submitting}
        />
        <button
          className="secondary-button"
          type="submit"
          disabled={submitting || username.trim() === ""}
        >
          {submitting ? "添加中…" : "添加"}
        </button>
      </div>

      {feedback !== null && (
        <p
          className={
            feedback.kind === "error" ? "inline-error" : "add-friend-success"
          }
          role={feedback.kind === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
    </form>
  );
}
