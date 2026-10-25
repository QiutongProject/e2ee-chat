"""In-process WebSocket smoke test (Channels communicator + Redis layer).

Run from backend/:  python scripts/smoke_ws.py

Covers: subprotocol echo, 4001 anonymous, query-token rejection, DM send,
message-level permission checks, group epoch, group role denial, forced close
after member removal, and the pre-expiry watchdog.
"""
from __future__ import annotations

import asyncio
import base64
import os
import sys
import time
from datetime import timedelta
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE_DIR))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django  # noqa: E402

django.setup()

from channels.testing import WebsocketCommunicator  # noqa: E402
from asgiref.sync import sync_to_async  # noqa: E402
from django.contrib.auth import get_user_model  # noqa: E402
from rest_framework_simplejwt.tokens import AccessToken  # noqa: E402

from chat.models import Friendship, Group, GroupMember  # noqa: E402
from chat.notifications import close_user_websockets  # noqa: E402
from config.asgi import application  # noqa: E402

User = get_user_model()
PREFIX = f"smoke_ws_{int(time.time())}"
PASSWORD = "Xk9#mP2vLq7!"

CIPHERTEXT = base64.b64encode(b"opaque-ciphertext-payload").decode()
IV = base64.b64encode(b"0123456789ab").decode()


def setup_data():
    alice = User.objects.create_user(username=f"{PREFIX}_a", password=PASSWORD)
    bob = User.objects.create_user(username=f"{PREFIX}_b", password=PASSWORD)
    carol = User.objects.create_user(username=f"{PREFIX}_c", password=PASSWORD)

    low, high = sorted((alice.pk, bob.pk))
    Friendship.objects.create(user_a_id=low, user_b_id=high)

    group = Group.objects.create(name="ws smoke group", owner=alice)
    GroupMember.objects.create(
        group=group, user=alice, role=GroupMember.Role.OWNER
    )
    GroupMember.objects.create(
        group=group, user=bob, role=GroupMember.Role.MEMBER
    )
    GroupMember.objects.create(
        group=group, user=carol, role=GroupMember.Role.MEMBER
    )
    return alice, bob, carol, group


async def open_socket(path: str, token: str | None = None, *, subprotocols=None):
    if subprotocols is None:
        subprotocols = ["chat.jwt.v1", token] if token else []
    communicator = WebsocketCommunicator(
        application,
        path,
        headers=[(b"origin", b"http://localhost")],
        subprotocols=subprotocols,
    )
    connected, negotiated = await communicator.connect(timeout=10)
    return communicator, connected, negotiated


async def expect_close(communicator, expected_code: int, timeout: float = 5):
    while True:
        event = await communicator.receive_output(timeout=timeout)
        if event["type"] == "websocket.close":
            assert event["code"] == expected_code, event
            return
        # Ignore any application frames that race with the close.


async def safe_disconnect(communicator):
    try:
        await communicator.disconnect()
    except Exception:
        pass


async def run(ctx) -> None:
    alice, bob, carol, group = ctx
    token_a = str(AccessToken.for_user(alice))
    token_b = str(AccessToken.for_user(bob))
    token_c = str(AccessToken.for_user(carol))

    # 1. Anonymous handshake: accept then close 4001.
    comm, connected, negotiated = await open_socket(f"/ws/chat/dm/{bob.pk}/")
    assert connected, "handshake should complete before the close frame"
    assert negotiated is None
    await expect_close(comm, 4001)
    await safe_disconnect(comm)
    print("PASS anonymous handshake -> close 4001")

    # 2. Token in query string is refused even if a valid subprotocol is sent.
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/dm/{bob.pk}/?token={token_a}", token_a
    )
    assert connected and negotiated == "chat.jwt.v1"
    await expect_close(comm, 4001)
    await safe_disconnect(comm)
    print("PASS query-string token rejected -> close 4001")

    # 2b. Expired access token at handshake -> 4002.
    expired = AccessToken.for_user(alice)
    expired.set_exp(lifetime=timedelta(seconds=-5))
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/dm/{bob.pk}/", str(expired)
    )
    assert connected and negotiated == "chat.jwt.v1"
    await expect_close(comm, 4002)
    await safe_disconnect(comm)
    print("PASS expired token at handshake -> close 4002")

    # 3. Authenticated DM, subprotocol echoed, message persisted and broadcast.
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/dm/{bob.pk}/", token_a
    )
    assert connected and negotiated == "chat.jwt.v1", negotiated
    ready = await comm.receive_json_from(timeout=5)
    assert ready["type"] == "chat.ready" and ready["room_id"] == (
        f"dm:{min(alice.pk, bob.pk)}:{max(alice.pk, bob.pk)}"
    ), ready
    await comm.send_json_to(
        {"type": "chat.send", "ciphertext": CIPHERTEXT, "iv": IV}
    )
    frame = await comm.receive_json_from(timeout=5)
    assert frame["type"] == "chat.message", frame
    assert frame["sender_id"] == alice.pk and frame["ciphertext"] == CIPHERTEXT
    assert frame["epoch"] is None and frame["room_type"] == "dm"
    await safe_disconnect(comm)
    print("PASS DM subprotocol echo + encrypted message round-trip")

    # 4. Non-friend cannot join the DM room.
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/dm/{alice.pk}/", token_c
    )
    assert connected and negotiated == "chat.jwt.v1"
    await expect_close(comm, 4003)
    await safe_disconnect(comm)
    print("PASS non-friend DM join denied -> close 4003")

    # 5. Group message with the current epoch.
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/group/{group.pk}/", token_a
    )
    assert connected and negotiated == "chat.jwt.v1"
    ready = await comm.receive_json_from(timeout=5)
    assert ready["type"] == "chat.ready" and ready["epoch"] == 1, ready
    await comm.send_json_to(
        {"type": "chat.send", "ciphertext": CIPHERTEXT, "iv": IV, "epoch": 1}
    )
    frame = await comm.receive_json_from(timeout=5)
    assert frame["type"] == "chat.message" and frame["room_type"] == "group"
    assert frame["epoch"] == 1
    print("PASS canonical chat.send group message with epoch=1")

    # 5b. The removed client alias must be rejected with an error frame,
    # without closing the socket or falling back to chat.send.
    await comm.send_json_to(
        {"type": "chat.message", "ciphertext": CIPHERTEXT, "iv": IV, "epoch": 1}
    )
    legacy = await comm.receive_json_from(timeout=5)
    assert legacy["type"] == "error" and legacy["code"] == "unsupported_type", legacy
    await comm.send_json_to({"type": "ping"})
    pong = await comm.receive_json_from(timeout=5)
    assert pong["type"] == "pong", pong
    print("PASS removed client alias chat.message -> error frame, socket stays open")

    await safe_disconnect(comm)

    # 6. Plain member cannot remove anyone: error frame + close 4003.
    comm, connected, _ = await open_socket(
        f"/ws/chat/group/{group.pk}/", token_b
    )
    await comm.receive_json_from(timeout=5)  # ready
    await comm.send_json_to({"type": "group.member.remove", "user_id": carol.pk})
    error = await comm.receive_json_from(timeout=5)
    assert error["type"] == "error" and error["code"] == 4003, error
    await expect_close(comm, 4003)
    await safe_disconnect(comm)
    print("PASS member role check -> error + close 4003")

    # 7. Owner removes Carol; Carol's live socket is force-closed.
    carol_comm, connected, _ = await open_socket(
        f"/ws/chat/group/{group.pk}/", token_c
    )
    await carol_comm.receive_json_from(timeout=5)  # ready

    owner_comm, connected, _ = await open_socket(
        f"/ws/chat/group/{group.pk}/", token_a
    )
    await owner_comm.receive_json_from(timeout=5)  # ready
    await owner_comm.send_json_to(
        {"type": "group.member.remove", "user_id": carol.pk}
    )
    event = await owner_comm.receive_json_from(timeout=5)
    assert event["type"] == "group.member_removed", event
    await expect_close(carol_comm, 4003)
    await safe_disconnect(carol_comm)
    await safe_disconnect(owner_comm)
    print("PASS owner removal broadcasts and closes removed member")

    # 8. Removed member can no longer join the group room.
    comm, connected, _ = await open_socket(
        f"/ws/chat/group/{group.pk}/", token_c
    )
    assert connected
    await expect_close(comm, 4003)
    await safe_disconnect(comm)
    print("PASS removed member group join denied -> close 4003")

    # 9. Logout broadcast closes every socket of that user.
    comm, connected, _ = await open_socket(f"/ws/chat/dm/{bob.pk}/", token_a)
    await comm.receive_json_from(timeout=5)  # ready
    await sync_to_async(close_user_websockets)(alice.pk)
    await expect_close(comm, 4001)
    await safe_disconnect(comm)
    print("PASS logout broadcast -> close 4001")

    # 10. Watchdog closes the socket 5 seconds before token expiry.
    short = AccessToken.for_user(bob)
    short.set_exp(lifetime=timedelta(seconds=8))
    comm, connected, negotiated = await open_socket(
        f"/ws/chat/dm/{alice.pk}/", str(short)
    )
    assert connected
    await comm.receive_json_from(timeout=5)  # ready
    started = time.monotonic()
    await expect_close(comm, 4001, timeout=10)
    elapsed = time.monotonic() - started
    assert elapsed < 8, elapsed
    await safe_disconnect(comm)
    print(f"PASS expiry watchdog closed before exp (after {elapsed:.1f}s)")


def main() -> None:
    ctx = setup_data()
    try:
        asyncio.run(run(ctx))
        print("\nWS SMOKE OK")
    finally:
        User.objects.filter(username__startswith=PREFIX).delete()
        print("cleanup: removed test users")


if __name__ == "__main__":
    main()
