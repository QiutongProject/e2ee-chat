/**
 * WebSocket transport.
 *
 * The JWT is passed ONLY as the second `Sec-WebSocket-Protocol` value:
 *
 *     new WebSocket(url, ["chat.jwt.v1", token])
 *
 * It is never appended to the URL.  A missing server echo of
 * `chat.jwt.v1` is treated as a protocol violation.
 */
import {
  isRecord,
  isServerFrame,
  type ClientFrame,
  type ServerFrame,
} from "../types";

export type ServerFrameHandler = (frame: ServerFrame) => void;
export type CloseHandler = (event: CloseEvent) => void;
export type OpenHandler = () => void;
export type ErrorHandler = (error: Error) => void;

export class ChatSocketError extends Error {
  readonly code: number | null;

  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = "ChatSocketError";
    this.code = code;
  }
}

const SUBPROTOCOL = "chat.jwt.v1";
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

interface PendingConnect {
  resolve: () => void;
  reject: (reason: Error) => void;
}

export class ChatSocket {
  private readonly baseUrl: string;
  private readonly getAccessToken: () => Promise<string>;

  private socket: WebSocket | null = null;
  private path: string | null = null;
  private pendingConnect: PendingConnect | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private manuallyClosed = false;

  private readonly messageHandlers = new Set<ServerFrameHandler>();
  private readonly closeHandlers = new Set<CloseHandler>();
  private readonly openHandlers = new Set<OpenHandler>();
  private readonly errorHandlers = new Set<ErrorHandler>();

  constructor(baseUrl: string, getAccessToken: () => Promise<string>) {
    this.baseUrl = baseUrl;
    this.getAccessToken = getAccessToken;
  }

  /**
   * Open the socket for a room path, e.g. "/ws/chat/dm/7/".
   * Resolves on the first successful open; rejects if the first attempt
   * fails.  Subsequent reconnects are handled internally.
   */
  async connect(path: string): Promise<void> {
    this.detachSocket();
    this.path = path;
    this.manuallyClosed = false;
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();

    return new Promise<void>((resolve, reject) => {
      this.pendingConnect = { resolve, reject };
      void this.openSocket();
    });
  }

  send(payload: ClientFrame): void {
    const socket = this.socket;
    if (socket === null || socket.readyState !== WebSocket.OPEN) {
      throw new ChatSocketError("WebSocket 尚未连接，无法发送消息。");
    }
    socket.send(JSON.stringify(payload));
  }

  onMessage(handler: ServerFrameHandler): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  onClose(handler: CloseHandler): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  onOpen(handler: OpenHandler): () => void {
    this.openHandlers.add(handler);
    return () => {
      this.openHandlers.delete(handler);
    };
  }

  /** Fatal errors that happen before a socket exists (auth, URL, protocol). */
  onError(handler: ErrorHandler): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  close(): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    this.rejectPending(new ChatSocketError("连接已被客户端关闭。", 1000));

    const socket = this.socket;
    this.socket = null;
    if (
      socket !== null &&
      (socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING)
    ) {
      socket.close(1000, "client closed");
    }
  }

  private detachSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      ) {
        socket.close(1000, "replaced");
      }
    }
  }

  private async openSocket(): Promise<void> {
    if (this.manuallyClosed || this.path === null) {
      return;
    }
    if (this.socket !== null) {
      return;
    }

    let token: string;
    try {
      token = await this.getAccessToken();
    } catch (error) {
      // Without a token a reconnect cannot succeed; surface it to the hook.
      const reason = this.asError(error);
      this.manuallyClosed = true;
      this.emitError(reason);
      this.rejectPending(reason);
      return;
    }

    if (this.manuallyClosed) {
      return;
    }

    let url: string;
    try {
      url = this.buildUrl(this.path);
    } catch (error) {
      const reason = this.asError(error);
      this.manuallyClosed = true;
      this.emitError(reason);
      this.rejectPending(reason);
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(url, [SUBPROTOCOL, token]);
    } catch (error) {
      const reason = this.asError(error);
      this.manuallyClosed = true;
      this.emitError(reason);
      this.rejectPending(reason);
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (socket.protocol !== SUBPROTOCOL) {
        // Never fall back to an unauthenticated socket.
        const protocolError = new ChatSocketError(
          `服务器未回显子协议 ${SUBPROTOCOL}（实际为 "${socket.protocol}"）。`,
        );
        this.manuallyClosed = true;
        this.emitError(protocolError);
        this.rejectPending(protocolError);
        socket.close(1000, "subprotocol mismatch");
        return;
      }

      this.reconnectAttempt = 0;
      this.resolvePending();
      for (const handler of this.openHandlers) {
        handler();
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      this.handleMessage(event);
    };

    socket.onclose = (event: CloseEvent) => {
      this.handleClose(socket, event);
    };

    socket.onerror = () => {
      // The browser follows every error with a close event; handle it there.
    };
  }

  private handleMessage(event: MessageEvent): void {
    const data: unknown = event.data;
    if (typeof data !== "string") {
      console.warn("[ChatSocket] 忽略非文本 WebSocket 帧。");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      console.warn("[ChatSocket] 忽略无法解析的 JSON 帧。");
      return;
    }

    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      console.warn("[ChatSocket] 忽略缺少 type 的帧。");
      return;
    }

    if (!isServerFrame(parsed)) {
      console.warn(`[ChatSocket] 忽略未知或非法帧类型: ${parsed.type}`);
      return;
    }

    for (const handler of this.messageHandlers) {
      handler(parsed);
    }
  }

  private handleClose(socket: WebSocket, event: CloseEvent): void {
    if (this.socket === socket) {
      this.socket = null;
    }

    const definitive =
      this.manuallyClosed || event.code === 4001 || event.code === 4003;
    if (definitive) {
      this.rejectPending(
        new ChatSocketError(
          `WebSocket 已关闭（code=${event.code}）。`,
          event.code,
        ),
      );
    }

    for (const handler of this.closeHandlers) {
      handler(event);
    }

    if (this.manuallyClosed) {
      return;
    }

    // 4001 = unauthenticated / token expired, 4003 = permission denied.
    // Both require user action, so automatic reconnects are forbidden.
    if (event.code === 4001 || event.code === 4003) {
      this.manuallyClosed = true;
      return;
    }

    // Retryable close: keep the initial connect() promise pending; the next
    // successful open resolves it instead of surfacing a transient error.
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer !== null) {
      return;
    }

    this.reconnectAttempt += 1;
    const exponential = Math.min(
      MAX_BACKOFF_MS,
      INITIAL_BACKOFF_MS * 2 ** (this.reconnectAttempt - 1),
    );
    const jitter = 0.5 + Math.random() * 0.5;
    const delay = Math.round(exponential * jitter);

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.openSocket();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resolvePending(): void {
    const pending = this.pendingConnect;
    this.pendingConnect = null;
    pending?.resolve();
  }

  private rejectPending(error: Error): void {
    const pending = this.pendingConnect;
    this.pendingConnect = null;
    pending?.reject(error);
  }

  private emitError(error: Error): void {
    for (const handler of this.errorHandlers) {
      handler(error);
    }
  }

  private asError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
  }

  private buildUrl(path: string): string {
    const base = this.baseUrl.trim().replace(/\/+$/, "");
    let websocketBase: string;

    if (base.startsWith("ws://") || base.startsWith("wss://")) {
      websocketBase = base;
    } else if (base.startsWith("https://")) {
      websocketBase = `wss://${base.slice("https://".length)}`;
    } else if (base.startsWith("http://")) {
      websocketBase = `ws://${base.slice("http://".length)}`;
    } else {
      throw new ChatSocketError(
        "baseUrl 必须以 http://、https://、ws:// 或 wss:// 开头。",
      );
    }

    const suffix = path.startsWith("/") ? path : `/${path}`;
    return `${websocketBase}${suffix}`;
  }
}
