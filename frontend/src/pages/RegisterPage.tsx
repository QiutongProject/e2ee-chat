import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { ApiError, hasSession, register, setAuth } from "../api/auth";

export function RegisterPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 已登录用户不需要再看注册页，直接进入主界面。
  if (hasSession()) {
    return <Navigate to="/chat" replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (username.trim() === "" || password === "" || confirm === "") {
      setError("请填写用户名、密码和确认密码");
      return;
    }
    if (password !== confirm) {
      setError("两次密码不一致");
      return;
    }
    if (password.length < 8) {
      setError("密码至少 8 位");
      return;
    }

    setSubmitting(true);
    try {
      const session = await register(username.trim(), password);
      setAuth(session);
      // 注册成功后进入主界面；ChatLayout 挂载时会初始化 ECDH 身份并上传公钥。
      navigate("/chat", { replace: true });
    } catch (caught) {
      setError(caught instanceof ApiError ? (caught.detail ?? "注册失败") : "注册失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={handleSubmit} noValidate>
        <h1>创建账号</h1>
        <p className="login-subtitle">注册后自动进入聊天并生成加密身份</p>

        {/* 显式 htmlFor/id 关联，确保屏幕阅读器能把标签读给对应输入框。 */}
        <label className="field" htmlFor="register-username">
          <span>用户名</span>
          <input
            id="register-username"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            disabled={submitting}
            required
          />
        </label>

        <label className="field" htmlFor="register-password">
          <span>密码</span>
          <input
            id="register-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={submitting}
            required
          />
        </label>

        <label className="field" htmlFor="register-confirm">
          <span>确认密码</span>
          <input
            id="register-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            disabled={submitting}
            required
          />
        </label>

        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <button className="primary-button" type="submit" disabled={submitting}>
          {submitting ? "注册中…" : "注册"}
        </button>

        <p className="auth-switch">
          已有账号？<Link to="/login">去登录</Link>
        </p>
      </form>
    </main>
  );
}
