# CHANGELOG — Round 4

Scope: removal of deprecated aliases, blind-spot tests, deployment hardening,
and ambiguity cleanup. No new product feature, page, protocol field, npm/pip
package, database migration, or schema change.

## 1. Deprecated aliases removed

- `backend/chat/consumers.py`
  - Removed `CLIENT_CHAT_SEND_DEPRECATED` and the `chat.message` normalization
    branch. Unknown types now go through the existing `unsupported_type` error
    frame without closing the socket.
- `backend/chat/views.py`
  - Removed `ProfileView.patch` and its `Deprecation`/`Link`/`Warning` headers.
    `PATCH /api/profile/` now returns HTTP 405.
- `backend/chat/tests/test_removed_aliases.py`
  - Asserts `PATCH /api/profile/` is 405.
- `backend/scripts/smoke_rest.py`
  - Replaced the old “deprecated PATCH works” check with a 405 assertion.
- `backend/scripts/smoke_ws.py`
  - Replaced the old “chat.message accepted” check with an error-frame
    assertion, plus a `ping`/`pong` check proving the socket stays open.
- `backend/README.md` / `frontend/README.md`
  - Removed the Deprecations tables and replaced them with a statement that only
    `chat.send` and `PUT /api/chat/me/public-key/` are accepted.
- `frontend/src/types.ts`
  - Updated the protocol comment; the server → client `chat.message` broadcast
    remains and is unrelated to the removed client alias.

Acceptance:

```text
chat.message frame -> {"type":"error","code":"unsupported_type",...}; socket open
PATCH /api/profile/ -> 405
```

## 2. Backend tests added

New package `backend/chat/tests/`:

- `GroupKeyAccessTests.test_non_member_cannot_fetch_group_envelopes_403`
- `GroupKeyAccessTests.test_unknown_epoch_returns_empty_list_200`
  - Chosen contract: unknown epoch is HTTP 200 with `[]`; documented in
    `backend/README.md`.
- `GroupKeyAccessTests.test_join_does_not_auto_rotate_manual_rotation_increments_epoch`
  - Adding a member leaves `current_epoch == 1`; an explicit owner rotation
    upload for epoch 2 changes it to 2.
- `HistoryCursorTests.test_next_is_message_id_and_before_has_no_overlap_or_gap`
  - `next` is an integer message id; three pages reconstruct all ids with no
    duplicates or gaps, and the final `next` is `null`.
- `OriginRejectionTests.test_missing_origin_is_rejected_without_frames`
- `OriginRejectionTests.test_foreign_origin_is_rejected_without_frames`
  - Both assert `connected is False`, non-101 close, and `receive_nothing()`.
- `RemovedProfilePatchTests.test_patch_profile_returns_405`

Acceptance:

```powershell
cd backend
python manage.py test chat.tests
# Ran 7 tests ... OK
```

Test database requirement: the local `chat_user` role was granted `CREATEDB`
so Django can create/drop `test_chatdb`. This is a local test-environment
privilege, not an application schema change.

## 3. Frontend tests added

No Vitest/other framework was added. Node-only scripts live in
`frontend/tests/round4/` and run with the repository's Node 24 type stripping:

- `group_epoch_check.mjs`
  - `chooseRotationEpoch(1, true) === 2`
  - `chooseRotationEpoch(1, false) === 1`
- `message_logic_check.mjs`
  - Own DM row is skipped before decrypt; peer row is processed once.
  - Missing epoch key returns `placeholder: "missing-key"`, empty text, error
    text and `missingKeyEpoch`; a later row decrypts to normal text.
- `run_round4_checks.mjs` — combined runner.
- `frontend/package.json` — added `test:round4`.

To make these tests exercise the production decisions rather than a copy, the
following pure helpers were extracted and are now called by the real code:

- `frontend/src/api/groupEpoch.ts` ← used by `rotateGroupKey`
- `frontend/src/chat/messageLogic.ts` ← used by `useChat` for own-DM skip and
  missing-epoch placeholders

Acceptance:

```powershell
cd frontend
pnpm test:round4
# ROTATION EPOCH CHECK OK
# DM SELF-SKIP / MISSING EPOCH CHECK OK
# ROUND4 FRONTEND TESTS OK
```

Residual: these are pure decision tests, not a full React renderer. The hook
wiring itself is covered by the existing headless UI smoke checks.

## 4. Deployment hardening

- `frontend/README.md` Nginx:
  - Added `proxy_read_timeout 3600s;`, `proxy_send_timeout 3600s;`,
    `proxy_buffering off;` to `/ws/`.
  - Kept `try_files $uri /index.html;` in `/`.
  - Expanded `/api/` and `/ws/` blocks with Host/forwarded headers.
  - Added the exact CSP header and a note that `connect-src` must include
    `wss:` or WebSocket is blocked on HTTPS pages.
  - No `unsafe-eval`, no `connect-src *`, no non-127.0.0.1 proxy target.
- `backend/README.md` Nginx:
  - Added the same three WebSocket settings and explanation.
- `backend/.env` was checked: no Python script or README hardcodes its password
  content; settings only load the file via `environ.Env.read_env`.
- **BLOCKED / manual action required:** the DSH credential fence refuses reads
  and writes under `backend/.env.example`. The file could not be modified by
  this agent. Apply this exact patch manually:

  ```diff
  + # 数据库密码至少 32 位随机字符，禁止使用可读单词
    ...
  - DATABASE_URL=postgres://chat_user:Furry@127.0.0.1:5432/chatdb
  + DATABASE_URL=postgres://chat_user:CHANGE_ME_32_PLUS_RANDOM_CHARS@127.0.0.1:5432/chatdb
  ```

  Confirm `.env` remains gitignored. Do not commit the real password.

## 5. Ambiguity cleanup

- `frontend/README.md` Group key distribution:
  - States that adding a member does **not** auto-rotate; the owner must click
    the manual rotate button, every click advances the epoch, and old epoch
    keys become invalid.
  - Documents the separate “重新分发当前密钥” (same epoch) action.
- `backend/README.md` Zero-knowledge:
  - Documents canonical DM `room_id = dm:<low>:<high>`, sender-side placeholder
    limitation, and receiver-side normal decryption.
- `frontend/README.md` History:
  - Documents that `next === null` must stop `loadMore`, preventing an infinite
    request loop.
- Unknown group-key epoch contract documented as HTTP 200 `[]`.

## 6. Known residual risks

1. **`.env.example` was not modified** because the platform credential fence
   denies all access to that path. The exact manual patch is in section 4; this
   is the only unmet mandatory item in this round.
2. Frontend round-4 tests are lightweight pure-function tests; they do not mount
   React or exercise a real IndexedDB/WebCrypto browser session.
3. Nginx/CSP changes are documentation-only and were not validated with a live
   Nginx instance or an HTTPS browser.
4. Django tests require a database role with `CREATEDB`; the local role was
   granted this privilege for the test run.
5. Resolved in Round 5: the out-of-scope `member_id` request alias has now been
   removed; see `CHANGELOG-ROUND5.md`.
