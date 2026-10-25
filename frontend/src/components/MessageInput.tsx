import { useState, type FormEvent, type KeyboardEvent } from "react";

interface MessageInputProps {
  onSend: (plaintext: string) => Promise<void>;
  disabled: boolean;
}

export function MessageInput({ onSend, disabled }: MessageInputProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (): Promise<void> => {
    if (sending || disabled) {
      return;
    }
    if (text.trim() === "") {
      setError("消息不能为空。");
      return;
    }

    setSending(true);
    setError(null);
    try {
      await onSend(text);
      setText("");
    } catch (caught) {
      // Keep the input content so the user can retry.
      setError(
        caught instanceof Error ? caught.message : "消息发送失败，请重试。",
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void send();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) {
      // Do not send while an IME (e.g. Chinese input) is composing.
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <form className="composer" onSubmit={handleSubmit}>
      {error !== null && (
        <p className="composer-error" role="alert">
          {error}
        </p>
      )}
      <div className="composer-row">
        <textarea
          className="composer-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={disabled ? "连接建立后可发送消息" : "输入消息，Enter 发送"}
          disabled={disabled || sending}
          rows={2}
          maxLength={8000}
        />
        <button
          className="primary-button"
          type="submit"
          disabled={disabled || sending || text.trim() === ""}
        >
          {sending ? "发送中…" : "发送"}
        </button>
      </div>
    </form>
  );
}
