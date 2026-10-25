/**
 * JWT acquisition / refresh with fetch.
 *
 * Access and refresh tokens live in module memory only.  They are never
 * written to localStorage/sessionStorage and never placed in a URL.
 */
import { isRecord } from "../types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

const EXPIRY_LEEWAY_MS = 30_000;

export interface AuthUser {
  id: number;
  username: string;
  public_key: string;
}

export interface TokenPair {
  access: string;
  refresh: string;
  user?: AuthUser;
}

/** Minimal in-memory auth session accepted by setAuth(). */
export interface AuthSession {
  access: string;
  refresh: string;
  user: AuthUser;
}

export type RegisterResponse = AuthSession;

interface TokenRefreshResponse {
  access: string;
  refresh?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string | null;

  constructor(status: number, message: string, detail: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let accessExpiresAt = 0;
let refreshInFlight: Promise<string> | null = null;
let currentUser: AuthUser | null = null;

function buildUrl(path: string): string {
  if (API_BASE === "") {
    return path;
  }
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  const encoded = parts[1];
  if (encoded === undefined || encoded === "") {
    throw new ApiError(401, "无效的 access token。");
  }

  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    Math.ceil(normalized.length / 4) * 4,
    "=",
  );

  let json: string;
  try {
    json = atob(padded);
  } catch {
    throw new ApiError(401, "无法解析 access token。");
  }

  const bytes = new Uint8Array(json.length);
  for (let index = 0; index < json.length; index += 1) {
    bytes[index] = json.charCodeAt(index);
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApiError(401, "access token payload 不是合法 JSON。");
  }

  if (!isRecord(decoded)) {
    throw new ApiError(401, "access token payload 非法。");
  }
  return decoded;
}

function applyTokens(access: string, refresh?: string): void {
  const payload = decodeJwtPayload(access);
  const exp = payload.exp;
  accessToken = access;
  accessExpiresAt = typeof exp === "number" ? exp * 1000 : 0;
  if (refresh !== undefined) {
    refreshToken = refresh;
  }
}

/** Store a login/registration session in the in-memory auth state. */
export function setAuth(session: AuthSession): void {
  applyTokens(session.access, session.refresh);
  currentUser = session.user;
}

export function clearTokens(): void {
  accessToken = null;
  refreshToken = null;
  accessExpiresAt = 0;
  refreshInFlight = null;
  currentUser = null;
}

export function hasSession(): boolean {
  return accessToken !== null || refreshToken !== null;
}

export function getCurrentUser(): AuthUser | null {
  return currentUser;
}

export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  let message = response.statusText || `HTTP ${response.status}`;
  let detail: string | null = null;
  try {
    const body: unknown = await response.json();
    if (isRecord(body)) {
      if (typeof body.detail === "string") {
        message = body.detail;
        detail = body.detail;
      } else {
        message = JSON.stringify(body);
      }
    }
  } catch {
    // Keep the status text when the body is not JSON.
  }
  return new ApiError(response.status, message, detail);
}

const toApiError = apiErrorFromResponse;

async function fetchJson<T>(path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(buildUrl(path), { ...init, headers });
  if (!response.ok) {
    throw await toApiError(response);
  }
  const body: unknown = await response.json();
  return body as T;
}

export async function login(
  username: string,
  password: string,
): Promise<AuthUser> {
  // Never mix tokens from a previous account with a new login attempt.
  clearTokens();

  const data = await fetchJson<TokenPair>("/api/auth/token/", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });

  if (typeof data.access !== "string" || typeof data.refresh !== "string") {
    throw new ApiError(500, "登录响应缺少 access/refresh。");
  }
  if (data.user === undefined) {
    throw new ApiError(500, "登录响应缺少 user。");
  }

  setAuth({
    access: data.access,
    refresh: data.refresh,
    user: data.user,
  });
  return data.user;
}

/** Register a new account.  The caller decides when to call setAuth(). */
export async function register(
  username: string,
  password: string,
): Promise<RegisterResponse> {
  const data = await fetchJson<RegisterResponse>("/api/auth/register/", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });

  if (
    typeof data.access !== "string" ||
    typeof data.refresh !== "string" ||
    data.user === undefined ||
    typeof data.user.id !== "number" ||
    typeof data.user.username !== "string"
  ) {
    throw new ApiError(500, "注册响应格式非法。");
  }
  return data;
}

export async function refreshAccessToken(): Promise<string> {
  if (refreshToken === null) {
    throw new ApiError(401, "登录状态已失效，请重新登录。");
  }
  if (refreshInFlight !== null) {
    return refreshInFlight;
  }

  const currentRefresh = refreshToken;
  const request = (async (): Promise<string> => {
    const data = await fetchJson<TokenRefreshResponse>(
      "/api/auth/token/refresh/",
      {
        method: "POST",
        body: JSON.stringify({ refresh: currentRefresh }),
      },
    );
    if (typeof data.access !== "string") {
      throw new ApiError(500, "刷新响应缺少 access。");
    }
    applyTokens(
      data.access,
      typeof data.refresh === "string" ? data.refresh : undefined,
    );
    return data.access;
  })();

  refreshInFlight = request;
  try {
    return await request;
  } catch (error) {
    clearTokens();
    throw error;
  } finally {
    refreshInFlight = null;
  }
}

/**
 * Returns a valid access token, refreshing it when it is within 30 seconds
 * of expiry.  ChatSocket calls this before every (re)connect.
 */
export async function getAccessToken(): Promise<string> {
  if (
    accessToken !== null &&
    accessExpiresAt > 0 &&
    Date.now() < accessExpiresAt - EXPIRY_LEEWAY_MS
  ) {
    return accessToken;
  }
  return refreshAccessToken();
}

export async function authorizedFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const send = async (bearer: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${bearer}`);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return fetch(buildUrl(path), { ...init, headers });
  };

  const token = await getAccessToken();
  let response = await send(token);

  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    response = await send(refreshed);
  }
  return response;
}

/** PUT the Base64 raw P-256 public key (65 bytes) to the backend. */
export async function uploadPublicKey(publicKey: string): Promise<void> {
  const response = await authorizedFetch("/api/chat/me/public-key/", {
    method: "PUT",
    body: JSON.stringify({ public_key: publicKey }),
  });
  if (!response.ok) {
    throw await toApiError(response);
  }
}

/** Best-effort server logout; local tokens are always cleared. */
export async function logout(): Promise<void> {
  try {
    if (accessToken !== null) {
      const token = await getAccessToken();
      const headers = new Headers({
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      });
      await fetch(buildUrl("/api/auth/logout/"), {
        method: "POST",
        headers,
        body: JSON.stringify(refreshToken !== null ? { refresh: refreshToken } : {}),
      });
    }
  } catch {
    // Logout must not keep the user signed in locally.
  } finally {
    clearTokens();
  }
}

/** Decoded (unverified) `user_id` claim, used only to skip own DM echoes. */
export function getCurrentUserId(): number | null {
  if (accessToken === null) {
    return null;
  }
  try {
    const payload = decodeJwtPayload(accessToken);
    const value = payload.user_id;
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  } catch {
    return null;
  }
}
