# Chat backend (Django 6.1 + DRF + Channels 4 + Redis + PostgreSQL)

## Run

```powershell
cd backend
python manage.py migrate
python -m daphne -b 127.0.0.1 -p 8000 config.asgi:application
```

`daphne` serves both HTTP (`/api/`, `/admin/`) and WebSocket (`/ws/`).

## Configuration

`backend/.env` is loaded by Django settings and is gitignored. `.env.example`
must contain only placeholders: the database password must be at least 32
random characters and must never be a readable word. Do not commit the real
`.env` or copy its password into documentation.

## WebSocket contract

Handshake (browser):

```js
new WebSocket("ws://127.0.0.1:8000/ws/chat/dm/2/", ["chat.jwt.v1", accessToken]);
```

* The token is the **second** subprotocol value. It is never accepted from the
  query string.
* The server always echoes `chat.jwt.v1` before closing, so the browser sees
  the application close code instead of a failed handshake.
* Close codes: `4001` unauthenticated / token expired while connected,
  `4002` expired token at handshake, `4003` permission denied.
* The server closes the socket 5 seconds before the access token `exp`.
* Browsers always send an `Origin` header.  Channels 4.3's
  `AllowedHostsOriginValidator` rejects handshakes without one, so every
  frontend host you use must be listed in `DJANGO_ALLOWED_HOSTS` (for example
  `localhost` when the frontend runs on `http://localhost:5173`).

Rooms: `ws/chat/dm/<peer_id>/` and `ws/chat/group/<group_id>/`.
Message `room_id` is canonical: `dm:<low_user_id>:<high_user_id>` or
`group:<group_id>`, independent of who opens the conversation.

Client → server message types (canonical):

| type | payload | notes |
| --- | --- | --- |
| `chat.send` | `ciphertext` (Base64), `iv` (Base64), `epoch` (group only) | **canonical**; re-authorised on every message |
| `group.member.remove` | `user_id` | owner/admin only |
| `group.member.role` | `user_id`, `role` (`admin`/`member`) | owner/admin only |
| `ping` | – | replies `pong` |

Server → client message types: `chat.ready`, `chat.message`, `friend.added`,
`group.member_added`, `group.member_removed`, `group.member_role_changed`,
`error`, `pong`.

The server's `chat.message` **broadcast** is canonical and is unrelated to the
removed client → server alias.

`chat.message` broadcasts have the shape:

```json
{
  "type": "chat.message",
  "id": 1,
  "sender_id": 3,
  "room_type": "dm",
  "room_id": "dm:2:3",
  "ciphertext": "base64...",
  "iv": "base64...",
  "epoch": null,
  "created_at": "2026-10-21T06:00:00+00:00"
}
```

## REST API

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register/` | create user (+ optional `public_key`) |
| POST | `/api/auth/token/` | login, returns access/refresh |
| POST | `/api/auth/token/refresh/` | rotate refresh token |
| POST | `/api/auth/logout/` | blacklist refresh (optional body) + close all sockets |
| GET | `/api/profile/` | read profile |
| PUT | `/api/chat/me/public-key/` | **canonical** public-key upload |
| GET/POST | `/api/friends/requests/` | list/create friend requests |
| POST | `/api/friends/requests/{id}/accept/` | accept |
| POST | `/api/friends/requests/{id}/reject/` | reject |
| GET | `/api/friends/` | friend list with public keys |
| GET/POST | `/api/groups/` | list/create groups |
| GET | `/api/groups/{id}/` | members + roles + public keys |
| POST | `/api/groups/{id}/members/` | add member (owner/admin) |
| PATCH/DELETE | `/api/groups/{id}/members/{user_id}/` | change role / remove |
| GET/POST | `/api/groups/{id}/keys/` | fetch own envelopes / upload new epoch |
| GET | `/api/messages/dm/{peer_id}/` | DM history (friends only) |
| GET | `/api/messages/group/{group_id}/` | group history (members only) |

### Group key envelopes

`POST /api/groups/{id}/keys/` takes one epoch at a time:

```json
{
  "epoch": 1,
  "envelopes": [
    {"user_id": 3, "wrapped_key": "<base64>"},
    {"user_id": 4, "wrapped_key": "<base64>"}
  ]
}
```

`user_id` is the only accepted request field for an envelope. The removed
`member_id` request alias is rejected with HTTP 400 and the detail
`member_id 已移除，请使用 user_id`.

`GET /api/groups/{id}/keys/?epoch=N` returns only the requesting user's own
envelopes. For a non-existent/out-of-range epoch (including future epochs), it
returns **HTTP 200 with an empty list `[]`**; it does not return 404.

### History pagination

`GET /api/messages/dm/{peer_id}/` and
`GET /api/messages/group/{group_id}/` return:

```json
{
  "room_id": "dm:2:3",
  "results": [],
  "has_more": true,
  "next": 41
}
```

`next` is the cursor for the next (older) page; pass it back as
`?before=<next>`. When `next` is `null` the history is exhausted. `limit` is
optional (1–100, default 50).

## Removed aliases

已移除，仅接受 chat.send 和 PUT /api/chat/me/public-key/。

The client frame `chat.message` and `PATCH /api/profile/` were removed in
round 4.

## Zero-knowledge guarantees

`Message` stores only `sender`, `room_type`, `room_id`, `ciphertext`, `iv`,
`epoch`, `created_at`. There is no plaintext column. Group keys are stored only
as per-member `GroupKeyEnvelope` blobs.

DM `room_id` is the canonical string `dm:<low>:<high>`, independent of who
opens the conversation or who sent a message. In the sender's history, their
own DM rows cannot be decrypted (a protocol constraint), so the UI shows a
placeholder; in the receiver's history those rows decrypt normally.

## Nginx

The `location /ws/` block in `config/asgi.py` includes the required:

```nginx
location /ws/ {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Sec-WebSocket-Protocol $http_sec_websocket_protocol;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
```

Without the `Sec-WebSocket-Protocol` line Nginx drops the header and every
WebSocket handshake reaches Daphne with empty `scope["subprotocols"]` — all
clients are treated as anonymous, with no fallback. The long read/send
timeouts prevent the default 60-second idle timeout from cutting long-lived
WebSocket connections; `proxy_buffering off` keeps the upgrade stream unbuffered.

## Smoke tests

With PostgreSQL and Redis running:

```powershell
python manage.py test chat.tests  # Django unit tests (needs CREATEDB test DB)
python scripts/smoke_rest.py    # REST: auth, friends, groups, keys, history, logout
python scripts/smoke_ws.py      # WS: subprotocol, close codes, message auth, expiry
python scripts/live_check.py    # requires Daphne on 127.0.0.1:8000
```
