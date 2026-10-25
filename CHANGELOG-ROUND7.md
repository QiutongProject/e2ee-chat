# CHANGELOG — Round 7

## 变更清单

### 1. 短码带外验证（P0）

- `frontend/src/crypto/ecdh.ts`
  - Added `deriveShortCode(fingerprintA, fingerprintB): Promise<string>`.
  - Sorts the two canonical Base64 fingerprints lexicographically, concatenates
    them, hashes UTF-8 bytes with `crypto.subtle.digest("SHA-256", ...)`, takes
    the first three digest bytes as an integer, reduces modulo 1,000,000 and
    zero-pads to six digits.
- `frontend/src/pages/DMChat.tsx`
  - Stores the canonical (unformatted) Base64 fingerprints alongside the
    formatted display values.
  - Computes the six-digit short code from the two canonical fingerprints.
  - First-trust panel now shows the short code, a 6-digit numeric input and
    “确认验证”.
  - The old “confirm without code” button was removed. A wrong code shows
    “短码不匹配，请重新核对”, keeps the panel open and keeps the composer
    disabled. Only an exact match writes `trusted-peers`.
  - Changed-key warning and re-confirmation remain.
- `frontend/src/pages/GroupChat.tsx`
  - Uses pairwise short codes for each group member (the “双方互验” option).
  - Each unconfirmed member row shows the member's short code, a 6-digit input
    and a per-member confirm button.
  - “逐个确认” verifies the next member's entered code; “全部确认” requires
    every member's entered code to match before writing any trust record.
  - Missing keys and changed fingerprints remain unconfirmable/changed.
  - Sending remains blocked until all codes are verified; receiving/history
    remain available.
- `frontend/src/hooks/useChat.ts`
  - Existing hard `canSend` gate remains; there is no bypass path.
- `frontend/src/styles.css`
  - Short-code display and numeric input styles for DM and group panels.
- `frontend/tests/round5/fingerprint_check.mjs`
  - Added independent Node SHA-256 short-code vector check.

### 2. Playwright 容器化夹具（P1）

- `docker-compose.test.yml` (root)
  - `db`: `postgres:15-alpine`, `chat_test`/`chat_user`/`chat_test_pass`,
    host port `5433:5432`.
  - `redis`: `redis:7-alpine`, host port `6380:6379`.
  - `web`: `python:3.12-slim`, mounts `./backend`, depends on healthy db/redis,
    runs `pip install -r requirements.txt && python manage.py migrate &&
    python manage.py runserver 0.0.0.0:8000`, host port `8000:8000`.
- `frontend/e2e/global-setup.ts`
  - When `E2E_USE_DOCKER=1`, runs
    `docker compose -f ../docker-compose.test.yml up -d` with `cwd` computed
    from the setup file (no hardcoded absolute path), waits 5 seconds, then
    polls web:8000 and reports nginx:443 presence.
- `frontend/scripts/test-docker.mjs`
  - `pnpm test:docker` starts compose, sets
    `E2E_BASE_URL=http://localhost:8000`, runs Playwright, and always executes
    `docker compose ... down -v` in `finally`.
- `frontend/playwright.config.ts`
  - `globalSetup` wired.
  - `baseURL` is `E2E_BASE_URL ?? "https://localhost"`.
  - `ignoreHTTPSErrors: true` and headless Chromium project remain.
- `frontend/e2e/helpers.ts`
  - Local mode checks Nginx 443, Daphne 8000, PostgreSQL 5432, Redis 6379.
  - Docker mode checks web 8000 and the selected base URL; compose sidecars are
    internal.
  - Dynamic `BASE_URL` used for second browser contexts.
- `frontend/e2e/security.spec.ts`
  - Skips CSP/WSS when `E2E_BASE_URL` is HTTP (Docker mode has no Nginx).
- `frontend/e2e/trust.spec.ts`, `group.spec.ts`, `helpers.ts`
  - Updated for short-code entry instead of the old direct confirm button.
- `frontend/package.json`
  - Added `test:docker`.

### 3. 群组轮换成员一致性（P2）

- `frontend/src/components/GroupList.tsx`
  - On “确认轮换”, re-fetches `GET /api/groups/{id}/` immediately before
    `rotateGroupKey`.
  - Compares sorted member-ID snapshots.
  - On mismatch: aborts rotation, updates the modal's member list and shows
    “群成员已发生变化，请重新确认”; no trust/key mutation.
  - On match: uses the fresh member list for the rotation.
  - Cancel clears the modal/warning.

### 4. `member_id` 请求别名

- Already removed in Round 6; current `GroupKeyEnvelopeInputSerializer` accepts
  only `user_id`; requests containing `member_id` get 400
  `{"detail":"member_id 已移除，请使用 user_id"}`.

### 5. `.env.example`

Not confirmed. DSH credential-fence access to `backend/.env.example` is still
denied; see “阻塞项” for the exact patch and grep commands.

## 验收步骤

1. Build: `cd frontend && pnpm build`.
2. Local HTTPS/WSS run:
   - Start PostgreSQL, Redis, Daphne on 8000.
   - Configure real Nginx at `https://localhost` with the README snippet,
     self-signed cert, CSP and the three WebSocket settings.
   - Run `pnpm test:e2e`; all five tests must pass.
3. Docker run:
   - Ensure Docker daemon is running.
   - Run `pnpm test:docker`.
   - The fixture starts PostgreSQL/Redis/web, runs Playwright with
     `http://localhost:8000`, and tears down with `down -v`.
   - Without Nginx, the CSP/WSS test must be skipped explicitly; the other four
     tests run.
4. Short-code checks:
   - First DM shows both fingerprints and the 6-digit code.
   - Wrong code shows “短码不匹配，请重新核对”; correct code enables the
     composer.
   - Group member rows require their respective codes for “逐个确认” and
     “全部确认”.
5. Rotation consistency:
   - Open the modal, then add/remove a group member through another client.
   - Confirm rotation: it must abort with “群成员已发生变化，请重新确认” and
     refresh the member list.
   - Reconfirm after the list is stable; epoch increments once.
6. `.env.example` verification:
   - `grep -n "CHANGE_ME_32_PLUS_RANDOM_CHARS" backend/.env.example`
   - `grep -n "Furry" backend/.env.example` (only the negative-example comment).

## 实测结果

### Local real Nginx HTTPS/WSS

```text
pnpm test:e2e
Running 5 tests using 1 worker
ok 1 auth.spec.ts:26:1 › login and identity persistence (3.3s)
ok 2 dm.spec.ts:30:1 › DM encrypted round-trip and sender placeholder (5.1s)
ok 3 group.spec.ts:30:1 › group key rotation requires confirmation and increments epoch (8.6s)
ok 4 security.spec.ts:31:1 › HTTPS secure context, WSS URL and no CSP violations (4.7s)
ok 5 trust.spec.ts:29:1 › first-trust confirmation blocks and then enables the composer (6.2s)
5 passed (29.1s)
```

- Playwright `@playwright/test 1.64.1`
- Browser: Chromium-based Edge **155.0.4283.62**
- Nginx: **1.31.8**, HTTPS + WSS, self-signed **CN=localhost**
- Trust test covers wrong-code rejection then correct-code success; input was
  disabled before confirmation and enabled after.
- Local group rotation test covers modal cancel/confirm and member refresh/send.
- Security test confirms `window.isSecureContext === true`, `crypto.subtle`,
  `wss://localhost/...`, “已连接”, and no CSP/mixed-content console errors.

### Docker fixture

- `docker compose -f docker-compose.test.yml config` parses successfully.
- **Docker daemon is not running in this environment**:
  `docker info` fails with
  `failed to connect ... npipe:////./pipe/dockerDesktopLinuxEngine`.
  The Windows service `com.docker.service` is stopped and could not be started
  from this non-elevated session. Therefore `pnpm test:docker` could not be
  executed here; this is recorded as a runtime limitation, not a claim of
  success.
- The fixture is wired to skip CSP/WSS in HTTP-only Docker mode.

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
PUBLIC KEY FINGERPRINT / SHORT CODE CHECK OK
ROUND5 FRONTEND TESTS OK

tsc --noEmit
exit code 0

pnpm build
✓ 65 modules transformed.
dist/assets/index-C7Gus3zC.css  14.63 kB
dist/assets/index-ZIvhEpuf.js  223.64 kB │ gzip: 71.86 kB
```

## 已知残余风险

1. **Short-code verification still depends on user honesty.**
   - Current mitigation: the panel blocks sending, requires an exact 6-digit
     match, shows the full fingerprints, and re-prompts on key changes.
   - Complete solution: an independent out-of-band channel or hardware-backed
     attestation. A user can still read the code from the screen to an attacker
     or click through without genuine comparison.

2. **Playwright Docker mode depends on the host Docker daemon; without Nginx it
   cannot validate CSP or WSS.**
   - Current mitigation: `test:docker` runs the stack and tears it down; the
     HTTP-only mode skips the CSP/WSS test explicitly; local Nginx mode covers
     HTTPS/WSS.
   - Complete solution: CI container orchestration with a TLS Nginx sidecar and
     a guaranteed daemon, so both modes run the full five tests.

3. **Rotation member consistency is checked once, immediately before rotation.**
   - Current mitigation: re-fetch/compare immediately before `rotateGroupKey`
     and abort/refresh the modal on a mismatch.
   - Complete solution: server-side epoch/member-version compare-and-swap or a
     transaction that rejects a rotation if membership changed after the
     snapshot. A member leaving in the small window after the check can still
     receive a stale distribution.

4. **The Docker runtime was not executable here.**
   - Current mitigation: compose file and Playwright global setup were
     syntax-validated with `docker compose config`; local Nginx Playwright suite
     passed all five tests.
   - Complete solution: run `pnpm test:docker` on a host with a running Docker
     daemon/WSL2 backend and a cold-cache-compatible network.

## 阻塞项

**`.env.example` 未确认，需要人工替换。** DSH credential fence still denies
reads/writes to `backend/.env.example`; the required greps could not be run.
Do not treat this item as applied.

Required top comments:

```diff
+ # 数据库密码至少 32 位随机字符，禁止使用可读单词
+ # 生成命令：python -c "import secrets; print(secrets.token_urlsafe(32))"
+ # 负面示例：不要使用 Furry 这类可读单词
```

Required password placeholder:

```diff
- DATABASE_URL=postgres://chat_user:Furry@127.0.0.1:5432/chatdb
+ DATABASE_URL=postgres://chat_user:CHANGE_ME_32_PLUS_RANDOM_CHARS@127.0.0.1:5432/chatdb
```

Manual checks:

```powershell
grep -n "CHANGE_ME_32_PLUS_RANDOM_CHARS" backend/.env.example
grep -n "Furry" backend/.env.example
# Furry must only appear on the negative-example comment line.
```
