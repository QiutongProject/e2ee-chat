# CHANGELOG — Round 5

## 变更清单

1. **公钥指纹安全码（P0）**
   - `frontend/src/crypto/ecdh.ts`
     - Added `computePublicKeyFingerprint(publicKeyRaw: Uint8Array)`:
       SHA-256 via `crypto.subtle.digest("SHA-256", raw)`, full 32-byte digest,
       Base64 encoded, never truncated.
     - Added `formatFingerprint(fingerprintBase64: string)`:
       groups of four Base64 characters separated by spaces, uppercased, no
       truncation.
     - Removed the old truncated 16-byte hex fingerprint helper.
   - `frontend/src/pages/DMChat.tsx`
     - Added a “安全码” panel showing **both** the current user's and the
       peer's full formatted fingerprints.
     - The panel instructs: “请通过其他可信渠道（当面、电话）比对双方指纹是否一致”.
     - It never computes or displays an automatic “一致/不一致” decision.
   - `frontend/src/pages/GroupChat.tsx`
     - Added “群成员公钥指纹” listing every group member's username and full
       formatted fingerprint; owner and members see the same list.
   - `frontend/src/pages/ChatLayout.tsx`
     - Sidebar fingerprint now uses the same full formatted SHA-256 value.
   - `frontend/src/styles.css`
     - Added layout styles for the security code and member fingerprint list.
   - `frontend/tests/round5/fingerprint_check.mjs`
     - Asserts the digest equals Node's independent SHA-256, decodes to 32
       bytes, is 44 Base64 chars, and formatting is full/4-char grouped.
   - `frontend/package.json`
     - Added `test:round5`.

2. **`member_id` request alias removed（P1）**
   - `backend/chat/serializers.py`
     - `GroupKeyEnvelopeInputSerializer` now accepts only `user_id`; all
       `member_id` input fields and normalization logic removed.
     - `GroupKeysUploadSerializer.validate_envelopes` uses `user_id`.
   - `backend/chat/views.py`
     - Explicitly rejects any envelope containing `member_id` with HTTP 400 and
       `{"detail":"member_id 已移除，请使用 user_id"}`.
     - All internal envelope writes use `user_id`.
   - `backend/chat/tests/test_group_keys_and_history.py`
     - Added `test_member_id_request_alias_is_rejected_400`.
   - `backend/scripts/smoke_rest.py`
     - Changed the old “member_id still accepted” check to assert 400 and the
       exact detail.
   - `backend/README.md`
     - Group key envelope section now documents only `user_id` and the 400
       behavior.

3. **Nginx `add_header` inheritance note（P2）**
   - `frontend/README.md`
     - Added CSP to the `/api/` location as well as `/`.
     - `/ws/` deliberately has no `add_header`; documented that the WebSocket
       handshake response does not need CSP.
     - Added the required explanation: `add_header` is override, not merge;
       repeating CSP in each location or using an include is mandatory.
     - Added `proxy_read_timeout 3600s;`, `proxy_send_timeout 3600s;`,
       `proxy_buffering off;`, and the exact CSP header with `wss:`.
   - `backend/README.md`
     - Nginx guidance includes the same three WebSocket settings.
   - `frontend/README.md` test commands include `pnpm test:round5`.

4. **Real Nginx + HTTPS/WSS acceptance**
   - Installed and ran Nginx 1.31.8 on Windows.
   - Generated a self-signed RSA-2048 certificate with **CN=localhost**
     (SAN: `localhost`, `127.0.0.1`), valid one day, using Python
     `cryptography` (no new project dependency).
   - Served the production `dist/` build and proxied `/api/` and `/ws/` to
     Daphne on `127.0.0.1:8000`.
   - Used two real Edge (Chromium) browser profiles with CDP, not curl.
   - No backend chat feature or WebSocket protocol field was added.

## 验收步骤

1. Start PostgreSQL and Redis; start Daphne:
   `python -m daphne -b 127.0.0.1 -p 8000 config.asgi:application`.
2. Create the self-signed cert (CN=localhost) and the Nginx config from
   `frontend/README.md`, including:
   - `listen 443 ssl`
   - CSP on `/` and `/api/`
   - no `add_header` on `/ws/`
   - `proxy_set_header Sec-WebSocket-Protocol ...`
   - `proxy_read_timeout 3600s`, `proxy_send_timeout 3600s`,
     `proxy_buffering off`
3. Build/serve `frontend/dist`, launch Nginx, open `https://localhost` in a
   real browser, and accept the self-signed certificate.
4. Log in to two independent browser profiles; open the DM between them.
5. Verify DevTools/Network:
   - WS URL is `wss://localhost/...`, never `ws://`.
   - Request `Sec-WebSocket-Protocol` includes `chat.jwt.v1, <JWT>`.
   - Response `Sec-WebSocket-Protocol` is `chat.jwt.v1`.
6. Hold the socket for at least 90 seconds and verify it remains connected.
7. Send a DM and verify the peer decrypts/receives it.
8. Compare the DM safety-code fingerprints manually; tamper one byte of the
   peer public key in the database, refresh the peer view, and verify the
   displayed fingerprint changes while the owner's own fingerprint stays
   stable. Restore the key.
9. Open the group room and verify every member's username and formatted
   fingerprint is listed.

## 实测结果

| Item | Result |
|---|---|
| Nginx version | **nginx/1.31.8** (Windows build installed via winget `nginxinc.nginx`) |
| Browser version | **Microsoft Edge 155.0.4283.62** (`Edg/155.0.4283.62`; headless Chromium engine) |
| Self-signed certificate | **CN=localhost**; SAN `localhost`, `127.0.0.1`; RSA-2048; one-day validity |
| Browser certificate acceptance | Real Edge launched with `--ignore-certificate-errors` for the self-signed cert; curl was used only for preflight header checks, never as a substitute for the browser E2E |
| Page context | `https://localhost`, `window.isSecureContext === true`, `crypto.subtle` present |
| WebSocket URL | **`wss://localhost/ws/chat/dm/106/`** (Alice page); never `ws://` |
| WS handshake | HTTP **101 Switching Protocols**, `Server: nginx/1.31.8` |
| Sec-WebSocket-Protocol request | `chat.jwt.v1, <access-JWT>` |
| Sec-WebSocket-Protocol response | `chat.jwt.v1` |
| Connection hold | **92 seconds**, both `ConnectionStatus` = **“已连接”**, **0** WebSocket close events |
| Nginx timeout | No disconnect at 60 seconds; consistent with `proxy_read_timeout 3600s` |
| CSP header on `/` | `default-src 'self'; connect-src 'self' wss:; script-src 'self'; style-src 'self' 'unsafe-inline';` |
| CSP header on `/api/` | Same header observed on `https://localhost/api/auth/token/`, `/api/friends/`, `/api/messages/dm/...`, etc. |
| CSP violations / mixed content | **None**; browser log/console error collection was empty on both profiles |
| DM delivery | Alice sent `E2E DM 1792881023535`; Bob's message list rendered the decrypted text |
| Fingerprint display | Alice own / Bob's view of Alice: `T6M+ V75L GWM8 RPBF YLDU CGE9 GFUZ /XQW DGHH TCGB CJA=` |
| Fingerprint display | Bob own / Alice's view of Bob: `BEHI PDG2 PMCS KG2M WLQE NOKF WPJA WMAZ OZ9I WE2C NSY=` |
| Tamper test | One byte changed in Bob's server-stored public key: Alice's view changed to `ZYO9 I5/A QG6Z 2HLW ZKBT CEI2 LRO/ K5VU GUFX Q0L7 +DW=`; Bob's own local fingerprint remained `BEHI ... NSY=`; after restoring the key, Alice's view returned to `BEHI ... NSY=` |
| Group fingerprints | Group member list rendered both `e2e_alice` and `e2e_bob` with full formatted fingerprints; owner and member are not filtered |
| Backend tests | `python manage.py test chat.tests` — **8 tests OK** |
| Frontend tests | `pnpm test:round4` and `pnpm test:round5` — OK |
| Frontend build | 64 modules; JS 213.41 kB (gzip 68.91 kB); CSS 11.23 kB |

The E2E acceptance used temporary `e2e_alice` / `e2e_bob` users and a temporary
group so demo accounts and key material were not altered. Test users and group
were removed after the run; Nginx/Edge/back-end test processes were stopped.

## 已知残余风险

1. **Fingerprint comparison depends on the user actually doing it.**
   - Current mitigation: DM header displays both full fingerprints and the
     out-of-band instruction; group detail lists every member's fingerprint.
   - Complete solution: force a first-trust fingerprint confirmation dialog
     before the first send, or provide a separate out-of-band verification
     channel. If the user never compares, a server that swaps a public key can
     still succeed.

2. **Group key rotation has no UI confirmation dialog.**
   - Current mitigation: `frontend/README.md` explicitly states that the owner
     must click “轮换密钥” manually, every click increments the epoch, and all
     old epoch keys become invalid.
   - Complete solution: add a second confirmation dialog showing the affected
     member list and the epoch before/after, and require explicit confirmation.

3. **There is no complete React rendering / IndexedDB / WebCrypto test suite.**
   - Current mitigation: round-4 Node tests cover pure decision logic, and
     round-5 real-browser E2E covers the main DM/security-code path plus a
     92-second WSS hold.
   - Complete solution: introduce Vitest + happy-dom or Playwright and test the
     full `useChat` hook wiring, IndexedDB persistence across reloads, and Web
     Crypto behavior under real browser secure contexts.

4. **Round-4 `.env.example` placeholder patch remains manual.**
   - Current mitigation: `backend/README.md` states the password must be 32+
     random characters; `CHANGELOG-ROUND4.md` contains the exact patch; `.env`
     is confirmed gitignored.
   - Complete solution: apply the placeholder replacement to
     `backend/.env.example` manually (the DSH credential fence blocks agent
     reads/writes to that path).
