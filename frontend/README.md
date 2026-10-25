# Chat frontend (React 18 + TypeScript + Vite)

This round implements the chat UI on top of the data layer: login, friend and
group lists, DM/group rooms, encrypted history, and group epoch-key
distribution.

## Files

| File | Purpose |
| --- | --- |
| `src/crypto/ecdh.ts` | ECDH P-256, HKDF-SHA256, AES-GCM, group key wrap/unwrap, epoch-key cache, public-key fingerprint |
| `src/crypto/storage.ts` | IndexedDB (`chat-e2ee` / store `keys` / key `identity`) |
| `src/ws/client.ts` | `ChatSocket`: subprotocol JWT, close-code handling, backoff |
| `src/hooks/useChat.ts` | History + live messages, decryption, send, retries, status |
| `src/api/auth.ts` | `fetch` login/refresh/authorized requests, in-memory tokens |
| `src/api/identity.ts` | Shared first-login identity bootstrap |
| `src/api/groupKeys.ts` | `rotateGroupKey` / `ensureGroupKey` HTTP + crypto orchestration |
| `src/api/messages.ts` | DM/group history with `next` cursor |
| `src/api/groups.ts`, `friends.ts` | REST directory reads |
| `src/pages/*`, `src/components/*` | Router pages and chat UI |
| `src/types.ts` | Wire frames, decrypted message shape, runtime type guards |

## Install / type-check / build

Node 20+ and pnpm 11+ are required (`pnpm-workspace.yaml` pins the Windows-safe
hoisted linker and approves esbuild's platform-binary build script).

```bash
pnpm install
pnpm typecheck
pnpm test:round4
pnpm test:round5
pnpm build
pnpm test:e2e
pnpm test:docker
```

`test:e2e` uses Playwright (`@playwright/test`) with a dynamic `baseURL`
(`E2E_BASE_URL`, default `https://localhost`) and `ignoreHTTPSErrors: true`.
It requires Nginx, Daphne, PostgreSQL and Redis; when a dependency is
unavailable the tests are marked skipped with the missing service in the
message. The local config uses the installed Chromium-based Edge channel; set
`PLAYWRIGHT_CHANNEL=chromium` after installing Playwright's Chromium in another
environment. Tests use explicit Playwright waits, never `page.waitForTimeout`.

`test:docker` starts `docker-compose.test.yml` from the repository root, sets
`E2E_BASE_URL=http://localhost:8000` (no Nginx in the fixture), runs Playwright,
and always executes `docker compose ... down -v`. The Docker web service is a
`python:3.12-slim` container with PostgreSQL 15 and Redis 7 sidecars. In this
HTTP-only mode the CSP/WSS test skips with a clear message; the other four tests
still run. Docker must be installed and its daemon running.

`test:round4` runs lightweight Node assertions for the rotation-epoch decision,
DM self-skip predicate and missing-epoch placeholder. `test:round5` checks the
full SHA-256 public-key fingerprint and its 4-character grouping. Both import
TypeScript directly and therefore need the repository's Node 24 runtime (Node's
built-in type stripping); no test framework is installed.

`pnpm build` emits `dist/` (`index.html`, hashed JS and CSS).
`pnpm preview` can serve `dist/` after building.

Production Nginx must serve the SPA with a history fallback and proxy the API
and WebSocket:

```nginx
server {
    # Frontend and API/WS are same-origin in production.
    location / {
        root /srv/chat-frontend/dist;
        try_files $uri /index.html;
        add_header Content-Security-Policy "default-src 'self'; connect-src 'self' wss:; script-src 'self'; style-src 'self' 'unsafe-inline';" always;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        add_header Content-Security-Policy "default-src 'self'; connect-src 'self' wss:; script-src 'self'; style-src 'self' 'unsafe-inline';" always;
    }
    location /ws/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Sec-WebSocket-Protocol $http_sec_websocket_protocol;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
```

The three WebSocket settings are mandatory: Nginx's default 60-second
read/send timeout would cut long-lived sockets, and buffering must stay off for
the upgraded stream. **`connect-src` 必须包含 `wss:`，否则 WebSocket 在 HTTPS
页面下会被 CSP 拦截。** The CSP uses neither `unsafe-eval` nor
`connect-src *`.

`add_header` 在 Nginx 的 location 块中是“覆盖”语义，不是“合并”。如果
`/ws/` 或 `/api/` 块里也写了 `add_header`，它会覆盖 `/` 块里的 CSP，导致
API/WS 响应缺少 CSP。若需要在多个 location 中同时设置 CSP，必须在每个
location 中重复声明，或使用 `include` 片段复用。WebSocket 握手响应本身不需要
CSP，但 API 响应需要，请确认 `/api/` 块没有遗漏。本配置在 `/` 和 `/api/`
各声明一次 CSP；`/ws/` 没有 `add_header`（握手不需要 CSP）。

## UI

Routes:

| Route | Page |
| --- | --- |
| `/login` | username/password login (tokens stay in memory) |
| `/chat` | friend/group sidebar + empty state |
| `/chat/dm/:peerId` | encrypted DM room |
| `/chat/group/:groupId` | encrypted group room |

`ChatLayout` shows the friend list, group list and the current user's public
key fingerprint. `GroupList` creates groups and, for the owner, exposes
separate “重新分发当前密钥” and “轮换群组密钥” actions; rotation always opens a
normal CSS modal showing the current/next epoch and affected members, and only
“确认轮换” invokes `rotateGroupKey`. `DMChat` shows a “安全码” panel with **both**
the current user's and the peer's full SHA-256 fingerprints plus the
out-of-band comparison instruction; it never decides “一致/不一致”. A first DM
is blocked by a trust overlay until the user confirms the peer fingerprint;
the same panel reappears with a warning if the peer public key changes.
`GroupChat` lists every member's username and full fingerprint and shows a
“群成员指纹待确认” banner with individual/all confirmation entries; sending is
blocked while any peer is unconfirmed, while receiving and history remain
available. `MessageList` renders only decrypted `text` through React text
nodes — never `dangerouslySetInnerHTML`. `ConnectionStatus` displays the
`useChat` status verbatim and maps close code 4001 to “登录已过期”.

No UI library, state library, socket.io, axios or third-party crypto is used;
plain CSS lives in `src/styles.css`.

## Configuration

Copy `.env.example` to `.env` when needed:

```dotenv
VITE_API_BASE_URL=
VITE_WS_BASE_URL=
```

Both empty means "same origin".  In development Vite proxies `/api` and `/ws`
to `http://127.0.0.1:8000`; in production Nginx serves both from one origin.
The WS JWT is never placed in a URL.

If your Vite/proxy version drops `Sec-WebSocket-Protocol` on the `/ws` proxy
(handshake closes with 4001), bypass the proxy in development:

```dotenv
VITE_WS_BASE_URL=ws://127.0.0.1:8000
```

The browser will still send `Origin: http://localhost:5173`, which is allowed
because `localhost` is in the backend `ALLOWED_HOSTS`.

## Identity lifecycle

1. On first use (`ChatLayout`, `useChat` or group-key distribution), the shared
   `ensureIdentity` helper looks up the identity in IndexedDB.
2. If missing, it generates an ECDH P-256 pair, persists the **non-extractable**
   private CryptoKey, then `PUT /api/chat/me/public-key/` with the Base64 raw
   65-byte public key.
3. If present, it is reused; the key pair is never regenerated on login.
4. The private key is never put in React state, storage APIs other than
   IndexedDB, or a network request.
5. Public-key upload uses the canonical `PUT /api/chat/me/public-key/`.
   `PATCH /api/profile/` has been removed.

Web Crypto applies one `extractable` flag to both halves of `generateKey()`;
the module therefore generates an extractable pair, exports the public key,
re-imports the private key as `extractable: false`, and discards the original.
The persisted private key is non-extractable.

## Trust store

- Database `chat-e2ee-trust`, object store **`trusted-peers`**.
- Key: `peerUserId`; value: `{ fingerprint: string, trustedAt: string }`.
- Only the full formatted fingerprint is stored; the peer public key is never
  written to this store.
- A first DM is blocked until the user checks the 6-digit short code derived
  from both canonical Base64 fingerprints and enters the peer's spoken code.
  “确认验证” only succeeds on an exact match; there is no confirm-without-code
  path. A changed peer fingerprint invalidates the old record and forces
  re-confirmation. Records are never updated silently.
- Group member and DM trust share the same records. Group confirmation uses the
  same pairwise short-code check; “逐个确认” verifies the next entered code and
  “全部确认” requires every entered code to match. Group sending is blocked
  while any peer is unconfirmed; receiving and history remain available.
- No trust data is stored in localStorage or sessionStorage.

## Protocol notes

Canonical names: **`chat.send`** for client → server encrypted messages and
**`PUT /api/chat/me/public-key/`** for public-key upload. 已移除，仅接受
chat.send 和 PUT /api/chat/me/public-key/。 The old client frame
`chat.message` and `PATCH /api/profile/` are no longer accepted.

* Outbound message: `{"type":"chat.send","ciphertext","iv"[,"epoch"]}`.
  The server's broadcast is always `chat.message`; that server → client frame
  is unrelated to the removed client alias.
* Ready frame: the backend sends `chat.ready`; the client also accepts `ready`
  for compatibility.
* DM ciphertext is encrypted to the peer only.  The sender's own broadcast is
  skipped; the UI renders a local “已发送” placeholder instead of pretending
  to decrypt it.
* Group messages use the cached epoch key (see below).

## Group key distribution

> 添加成员后，群主必须手动点击“轮换密钥”，系统不会自动轮换；每次点击都会递增 epoch，所有成员的旧 epoch 密钥立即作废。

(The page's rotate button is labelled “轮换群组密钥”; it is never triggered by
member add/remove or by opening the group.)

- **Create**: `GroupList` calls `POST /api/groups/`, then
  `rotateGroupKey(groupId, members, 1)` for the initial epoch.
- **Redistribute current epoch**: the owner clicks “重新分发当前密钥”. This
  re-wraps the **existing** current-epoch key for every member and POSTs with
  `redistribute: true`; the epoch does not change. Use it for repair/backfill.
- **Rotate manually**: the owner clicks “轮换群组密钥”. A CSS modal shows
  `当前 epoch：N → N+1`, all current member usernames, and the old-key warning;
  only “确认轮换” calls `rotateGroupKey`. Immediately before rotating, the
  member list is re-fetched; if it differs from the modal snapshot, rotation is
  aborted with “群成员已发生变化，请重新确认” and the modal is refreshed.
  `rotateGroupKey` generates a new key and distributes `current_epoch + 1` when
  the current epoch already has the owner's envelope; otherwise it initialises
  the current epoch. Every click invalidates the old epoch for all members.
- `rotateGroupKey` generates an extractable AES-GCM-256 key, wraps the raw key
  for every member (owner included) with HKDF info `chat-group-key-v1`, POSTs
  `{"epoch": N, "envelopes": [{"user_id": ..., "wrapped_key": ...}]}`, and only
  then calls `cacheGroupKey(groupId, epoch, key)`.
- **Join / reload**: `ensureGroupKey(groupId, epoch?)` fetches the member's own
  envelope, unwraps it with the member private key and the owner's public key,
  and caches the result.
- **Send guard**: before every group send, `useChat` fetches
  `GET /api/groups/{id}/` and requires a cached key for its `current_epoch`.
  If the epoch advanced, it throws “群组密钥已更新，请刷新。” and sends nothing.
- Group keys exist only in the `crypto/ecdh.ts` epoch cache; they never enter
  React state, Redux/Zustand, or localStorage/sessionStorage.  Logout clears
  the cache while keeping the IndexedDB identity.

## History

- DM and group history come from `GET /api/messages/...`; the backend returns
  a `next` cursor which is passed back as `?before=<next>` by `loadMore()`.
  When `next === null`, `loadMore()` must stop issuing requests; an infinite
  pagination loop is not allowed. **`next === null` 时 `loadMore` 必须停止发请求，不允许无限循环。**
- Rows are decrypted by `useChat` (never in `MessageList`), deduplicated by
  message `id`, and merged with live frames in `created_at` order.
- DM rows sent by the current user are skipped by the same “sender cannot
  decrypt own DM” rule.
- A row that cannot be decrypted becomes a placeholder in place; a missing
  group epoch shows “无法解密：缺少 epoch N 的群组密钥” plus a retry button that
  calls `ensureGroupKey` and re-decrypts that row.

## Security invariants

* JWT only in `Sec-WebSocket-Protocol` (`["chat.jwt.v1", token]`).
* No `?token=` anywhere.
* ECDH secret always goes through HKDF before AES-GCM.
* `4001` / `4003` never trigger automatic reconnects (4002 does, after a token
  refresh).
* The UI uses only the canonical `chat.send` and
  `PUT /api/chat/me/public-key/`; the removed aliases are not referenced.
* Safety codes are full 32-byte SHA-256 digests computed in the browser and
  formatted only (four-character groups, uppercase); they are never truncated
  or fetched from the backend.
* Trusted fingerprints live only in IndexedDB `chat-e2ee-trust` /
  `trusted-peers`; no public key or trust record is written to
  localStorage/sessionStorage.
* First-trust and group-member confirmation are enforced both by the disabled
  composer and by `useChat`'s hard send gate.
* Six-digit short codes are derived locally from sorted canonical fingerprints
  and are required; there is no “confirm without code” path.
* Rotation confirmation uses a project CSS modal, never `window.confirm` or
  `window.alert`.
* Playwright Docker mode uses a relative compose path (`../docker-compose.test.yml`)
  and never hardcodes an absolute path.
* No `dangerouslySetInnerHTML`, UI component library, state library, socket.io,
  axios or third-party crypto library.
* Decrypted messages are plain strings in `DecryptedMessage.text`; no key
  material or ciphertext is kept in React state.
