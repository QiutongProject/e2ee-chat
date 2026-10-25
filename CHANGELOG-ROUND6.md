# CHANGELOG — Round 6

## 变更清单

### 1. 首次信任强制确认（P0）

- `frontend/src/trust/trustStore.ts` (new)
  - IndexedDB database `chat-e2ee-trust`, object store **`trusted-peers`**.
  - Out-of-line key `peerUserId`; value only
    `{ fingerprint: string, trustedAt: string }`.
  - No public key is stored in this database; no localStorage/sessionStorage.
  - APIs: `getTrustedPeer`, `setTrustedPeer`, `removeTrustedPeer`.
- `frontend/src/pages/DMChat.tsx`
  - Computes both full formatted fingerprints from client-side raw public keys.
  - On first DM, a blocking overlay covers the message list:
    - both fingerprints
    - the out-of-band comparison instruction
    - “我已通过带外渠道确认一致” and “暂不确认”
  - Composer is disabled until confirmed; “暂不确认” keeps the panel and
    disables sending.
  - If the stored fingerprint differs, the overlay returns with
    “对端公钥已变化，可能是设备更换或中间人攻击”; the record is only replaced
    after explicit user confirmation.
  - Refresh/re-login reuses the trust record; the panel does not reappear for
    the same peer fingerprint.
- `frontend/src/pages/GroupChat.tsx`
  - Compares all other group members against `trusted-peers`.
  - Shows “群成员指纹待确认” with member names/fingerprints and both
    “逐个确认” and “全部确认”.
  - Sending is blocked while any member is unconfirmed; receiving and history
    remain available.
  - A changed member fingerprint is marked “公钥已变化，请重新确认”; no silent
    update.
- `frontend/src/hooks/useChat.ts`
  - `UseChatOptions.canSend` is a hard send gate checked inside `sendMessage`,
    not only via the disabled composer. This blocks keyboard/DevTools bypass.
- `frontend/src/styles.css`
  - Trust overlay, trust panel, group banner and modal styles.

### 2. 轮换二次确认（P1）

- `frontend/src/components/GroupList.tsx`
  - “轮换群组密钥” now first fetches a member snapshot and opens a project CSS
    modal (no `window.confirm`/`window.alert`).
  - Modal content:
    - `当前 epoch：N → N+1`
    - `受影响成员：` all current member usernames
    - old-key invalidation warning
    - `确认轮换` / `取消`
  - Only `确认轮换` calls `rotateGroupKey`.
  - Cancel leaves the epoch unchanged.
  - Success shows `密钥已轮换到 epoch N+1，请通知成员刷新`; the group sidebar
    epoch refreshes and `GroupChat` already displays the current epoch.
- `frontend/src/styles.css`
  - `.modal-backdrop`, `.modal-dialog`, member-list and success banner styles.

### 3. Playwright 回归测试（P2）

- `frontend/playwright.config.ts` (new)
  - `testDir: ./e2e`
  - `baseURL: "https://localhost"`
  - `ignoreHTTPSErrors: true`
  - headless Chromium project
  - local Windows host uses the installed Chromium-based Edge channel
    (`channel: "msedge"`); `PLAYWRIGHT_CHANNEL=chromium` can select Playwright's
    bundled Chromium in another environment.
  - No `page.waitForTimeout` is used.
- `frontend/e2e/helpers.ts`
  - TCP checks for Nginx 443, Daphne 8000, PostgreSQL 5432, Redis 6379.
  - If unavailable, `test.skip` with the missing services and a clear message.
  - Seeds `e2e_pw_alice` / `e2e_pw_bob` and their friendship via the real API.
- `frontend/e2e/auth.spec.ts`
  - Login, check IndexedDB identity, reload, check the same `publicKeyRaw` and
    `createdAt` remain.
- `frontend/e2e/trust.spec.ts`
  - First DM panel, disabled composer, explicit confirmation, enabled composer,
    reload/re-login and no panel for the same trusted fingerprint.
- `frontend/e2e/dm.spec.ts`
  - Alice sends `hello-*`; Bob sees it; Alice sees “已发送”, not plaintext.
- `frontend/e2e/group.spec.ts`
  - Create group, confirm member trust, open rotation modal, cancel (epoch 1),
    confirm (epoch 2), refresh key, Bob reloads/logs in, confirms trust and
    sends a group message Alice receives.
- `frontend/e2e/security.spec.ts`
  - `window.isSecureContext === true`, `crypto.subtle` exists, WebSocket URL is
    `wss://localhost/...`, connection status is “已连接”, no CSP/mixed-content
    console violations.
- `frontend/package.json`
  - Added `@playwright/test` dev dependency and `test:e2e`.
- `frontend/README.md`
  - Playwright test instructions, trust-store behavior, trust UI, rotation
    modal, and dependency/skip notes.

### 4. `member_id` 收口（P1）

- `backend/chat/serializers.py`
  - `GroupKeyEnvelopeInputSerializer` accepts only `user_id`.
- `backend/chat/views.py`
  - Rejects any request envelope containing `member_id` with HTTP 400:
    `{"detail":"member_id 已移除，请使用 user_id"}`.
- `backend/chat/tests/test_group_keys_and_history.py`
  - Added the 400 test.
- `backend/scripts/smoke_rest.py`
  - Asserts 400 and the exact detail.
- `backend/README.md`
  - Removed the deprecated alias description.

### 5. `.env.example`

**Not confirmed / not assumed.** The DSH credential fence still denies agent
access to `backend/.env.example`; this agent cannot read or write that path.
It is recorded as a blocking item below with the exact manual diff.

## 验收步骤

1. Start PostgreSQL, Redis, Daphne on `127.0.0.1:8000`.
2. Serve the production frontend through real Nginx with the self-signed
   `localhost` certificate and the `frontend/README.md` configuration.
3. Build the frontend: `pnpm build`.
4. Run `pnpm test:e2e`.
5. Confirm all five independent tests pass under the Chromium project.
6. For missing dependencies, stop any one service and re-run: the suite must
   show skipped tests with a message naming the missing service, not hang/fail.
7. Manually verify `backend/.env.example` with the two grep commands in the
   blocking section below.

## 实测结果

### Playwright

Command:

```text
pnpm test:e2e
Running 5 tests using 1 worker
ok 1 auth.spec.ts:26:1 › login and identity persistence (3.2s)
ok 2 dm.spec.ts:30:1 › DM encrypted round-trip and sender placeholder (5.1s)
ok 3 group.spec.ts:29:1 › group key rotation requires confirmation and increments epoch (9.1s)
ok 4 security.spec.ts:30:1 › HTTPS secure context, WSS URL and no CSP violations (4.6s)
ok 5 trust.spec.ts:29:1 › first-trust confirmation blocks and then enables the composer (6.2s)
5 passed (29.5s)
```

Dependency-skip check: with Nginx stopped, the suite printed
`SKIP: E2E dependencies not ready: Nginx HTTPS (port 443)` and exited 0 with
`1 skipped`; it did not fail or hang.

- Playwright: `@playwright/test 1.64.1`
- Browser: Chromium-based Microsoft Edge **155.0.4283.62**
  (`channel: "msedge"`; the project is named `chromium`)
- Base URL: `https://localhost` (self-signed cert accepted with
  `ignoreHTTPSErrors: true`)
- Nginx: **1.31.8**, HTTPS + WSS
- CSP/WSS test: `window.isSecureContext === true`, `crypto.subtle` present,
  WebSocket URL observed as `wss://localhost/ws/chat/dm/<id>/`, status
  “已连接”, no CSP/mixed-content console entries
- Group test: cancel left epoch 1; confirm reached epoch 2; refreshed Bob sent
  and Alice received
- Trust test: panel visible and composer disabled; after confirmation composer
  enabled; reload/re-login did not show the panel for the same fingerprint
- DM test: Alice’s own message rendered “已发送”; Bob received plaintext

### Other checks

```text
python manage.py check
System check identified no issues (0 silenced).

python manage.py makemigrations --check --dry-run
No changes detected

python manage.py test chat.tests
Ran 8 tests ... OK

pnpm test:round4
ROUND4 FRONTEND TESTS OK

pnpm test:round5
ROUND5 FRONTEND TESTS OK

tsc --noEmit
exit code 0

pnpm build
✓ 65 modules transformed.
dist/assets/index-CMmnZZ1s.css  13.44 kB
dist/assets/index-s54FQz82.js  220.82 kB │ gzip: 71.04 kB
```

## 已知残余风险

1. **首次信任确认仍依赖用户诚实点击。**
   - Current mitigation: a blocking panel shows both full fingerprints,
     disables the composer, forces explicit confirmation, and re-prompts when
     the peer key changes.
   - Complete solution: an out-of-band verification channel or a hardware
     security module/attestation. A user who clicks “confirm” without comparing
     can still be tricked by a MITM.

2. **Playwright tests depend on external services.**
   - Current mitigation: TCP checks for Nginx, Daphne, PostgreSQL and Redis;
     unavailable dependencies produce clearly labeled skipped tests with the
     missing service instead of a hang or failure.
   - Complete solution: containerized test orchestration (Docker Compose or
     equivalent) that starts the entire stack and fails explicitly when it
     cannot.

3. **The rotation modal's affected-member list is a snapshot.**
   - Current mitigation: the modal shows the members captured when the button
     is clicked, and the success message tells the owner to notify members to
     refresh.
   - Complete solution: re-fetch the member list after opening and before
     confirming, compare it with the snapshot, and re-render/block if members
     changed.

4. **Trust records are keyed only by peerUserId.**
   - Current mitigation: the stored full fingerprint is compared on every DM
     and group open; a changed key forces re-confirmation.
   - Complete solution: scope trust records by current account plus peer, and
     provide an explicit “forget trust” UI if multiple accounts share one
     browser profile.

## 阻塞项

**`.env.example` 仍未确认应用，需要人工替换。**

The DSH credential fence denies reads and writes to `backend/.env.example`.
It was not possible to run the required greps or modify the file without
bypassing that fence. Do not treat this item as applied.

Expected top three comment lines:

```diff
+ # 数据库密码至少 32 位随机字符，禁止使用可读单词
+ # 生成命令：python -c "import secrets; print(secrets.token_urlsafe(32))"
+ # 负面示例：不要使用 Furry 这类可读单词
```

Expected password placeholder:

```diff
- DATABASE_URL=postgres://chat_user:Furry@127.0.0.1:5432/chatdb
+ DATABASE_URL=postgres://chat_user:CHANGE_ME_32_PLUS_RANDOM_CHARS@127.0.0.1:5432/chatdb
```

Required manual verification:

```powershell
grep -n "CHANGE_ME_32_PLUS_RANDOM_CHARS" backend/.env.example
grep -n "Furry" backend/.env.example
# "Furry" must only appear on the negative-example comment line.
```
