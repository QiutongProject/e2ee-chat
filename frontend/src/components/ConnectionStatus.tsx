import type { ChatStatus } from "../types";

interface ConnectionStatusProps {
  status: ChatStatus;
  closeCode: number | null;
}

const LABELS: Record<ChatStatus, string> = {
  connecting: "连接中…",
  open: "已连接",
  closed: "连接已断开",
  error: "连接异常",
};

export function ConnectionStatus({
  status,
  closeCode,
}: ConnectionStatusProps) {
  let label = LABELS[status];

  if (status !== "open" && closeCode === 4001) {
    label = "登录已过期，请重新登录";
  } else if (status !== "open" && closeCode === 4003) {
    label = "没有访问该会话的权限";
  }

  return (
    <span
      className={`connection-status status-${status}`}
      role="status"
      title={closeCode === null ? undefined : `close code ${closeCode}`}
    >
      <span className="status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
