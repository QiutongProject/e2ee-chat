"""WebSocket consumers.

Security model
--------------
* The handshake is authenticated from ``Sec-WebSocket-Protocol`` (see
  ``ws_middleware.py``).  A successful handshake is ONLY a room-join check.
* Every ``chat.send`` re-runs ``can_send_dm`` / ``can_send_group`` before
  persisting.  Every group-management message re-runs ``can_manage_group``.
* Permission failures are never silently dropped: the client receives an
  ``error`` frame and the socket is closed with code 4003.
* The socket is closed 5 seconds before the access token expires (code 4001),
  and logout broadcasts ``force.logout`` to all of the user's sockets.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import logging
import time
from typing import Any

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from django.utils import timezone

from .models import Group, GroupKeyEnvelope, GroupMember, Message
from .permissions import (
    can_send_dm,
    can_send_group,
    dm_room_id,
    group_role,
    group_room_id,
)
from .rooms import room_group_name, user_group_name
from .ws_middleware import (
    WS_CLOSE_PERMISSION_DENIED,
    WS_CLOSE_TOKEN_EXPIRED,
    WS_CLOSE_UNAUTHENTICATED,
    WS_SUBPROTOCOL,
)

logger = logging.getLogger(__name__)
User = get_user_model()

# Canonical client -> server message frame.  The old alias was removed in
# round 4; unknown types receive an error frame and do not fall back.
CLIENT_CHAT_SEND = "chat.send"

MAX_CIPHERTEXT_BYTES = 64 * 1024
MAX_CIPHERTEXT_B64_CHARS = 90_000
MIN_IV_BYTES = 8
MAX_IV_BYTES = 32


class RoomAccessDenied(Exception):
    """Raised when the handshake user may not join the requested room."""


def _decode_ciphertext(value: Any) -> bytes:
    if not isinstance(value, str) or not value:
        raise ValueError("ciphertext must be a non-empty Base64 string")
    if len(value) > MAX_CIPHERTEXT_B64_CHARS:
        raise ValueError("ciphertext is too large")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("ciphertext must be valid Base64") from exc
    if not raw or len(raw) > MAX_CIPHERTEXT_BYTES:
        raise ValueError("ciphertext is too large")
    return raw


def _decode_iv(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 64:
        raise ValueError("iv must be a Base64 string of at most 64 characters")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("iv must be valid Base64") from exc
    if not (MIN_IV_BYTES <= len(raw) <= MAX_IV_BYTES):
        raise ValueError(
            f"iv must decode to between {MIN_IV_BYTES} and {MAX_IV_BYTES} bytes"
        )
    return value


def _positive_int(value: Any, name: str) -> int:
    # bool is a subclass of int, so reject it explicitly.
    if type(value) is not int or value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


class ChatConsumer(AsyncJsonWebsocketConsumer):
    room_type: str = ""
    max_message_bytes = MAX_CIPHERTEXT_BYTES

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.user = None
        self.jwt_exp: int | None = None
        self.room_id: str | None = None
        self.room_group: str | None = None
        self.user_group: str | None = None
        self.current_epoch: int | None = None
        self._expiry_task: asyncio.Task | None = None
        self._joined = False

    # -- lifecycle -------------------------------------------------------
    async def connect(self):
        self.user = self.scope.get("user")
        self.jwt_exp = self.scope.get("jwt_exp")

        # Echo the subprotocol even when authentication fails.  Without this
        # the browser aborts the handshake and never observes our close code.
        await self.accept(subprotocol=self._subprotocol_to_echo())

        if not self.user or not getattr(self.user, "is_authenticated", False):
            code = (
                WS_CLOSE_TOKEN_EXPIRED
                if self.scope.get("jwt_error") == "expired"
                else WS_CLOSE_UNAUTHENTICATED
            )
            await self.close(code=code)
            return

        try:
            await self.resolve_room()
        except RoomAccessDenied:
            await self.close(code=WS_CLOSE_PERMISSION_DENIED)
            return
        except Exception:  # pragma: no cover - database/network failure
            logger.exception("WebSocket room resolution failed")
            await self.close(code=1011)
            return

        self.user_group = user_group_name(self.user.pk)
        self.room_group = room_group_name(self.room_type, self.room_id)
        await self.channel_layer.group_add(self.user_group, self.channel_name)
        await self.channel_layer.group_add(self.room_group, self.channel_name)
        self._joined = True
        self._start_expiry_watchdog()

        ready: dict[str, Any] = {
            "type": "chat.ready",
            "room_type": self.room_type,
            "room_id": self.room_id,
            "user_id": self.user.pk,
            "server_time": timezone.now().isoformat(),
        }
        if self.room_type == Message.RoomType.GROUP:
            ready["epoch"] = self.current_epoch
        await self.send_json(ready)

    async def disconnect(self, code):
        task = self._expiry_task
        self._expiry_task = None
        if task is not None and not task.done():
            task.cancel()
        if self._joined:
            try:
                await self.channel_layer.group_discard(
                    self.room_group, self.channel_name
                )
                await self.channel_layer.group_discard(
                    self.user_group, self.channel_name
                )
            except Exception:  # pragma: no cover - Redis hiccup during teardown
                logger.exception("Failed to discard channel groups")
            self._joined = False

    # -- inbound messages ------------------------------------------------
    async def receive_json(self, content, **kwargs):
        if not self.user or not getattr(self.user, "is_authenticated", False):
            await self.close(code=WS_CLOSE_UNAUTHENTICATED)
            return

        if self.jwt_exp is not None and time.time() >= self.jwt_exp:
            await self.close(code=WS_CLOSE_UNAUTHENTICATED)
            return

        msg_type = content.get("type")
        handler = {
            CLIENT_CHAT_SEND: self.handle_chat_message,
            "group.member.remove": self.handle_member_remove,
            "group.member.role": self.handle_member_role,
            "ping": self.handle_ping,
        }.get(msg_type)

        if handler is None:
            await self.send_json(
                {
                    "type": "error",
                    "code": "unsupported_type",
                    "detail": "Unsupported message type.",
                }
            )
            return

        await handler(content)

    async def handle_ping(self, content):
        await self.send_json({"type": "pong", "ts": time.time()})

    async def handle_chat_message(self, content):
        try:
            ciphertext = _decode_ciphertext(content.get("ciphertext"))
            iv = _decode_iv(content.get("iv"))
            epoch = content.get("epoch")
            if self.room_type == Message.RoomType.DM and epoch is not None:
                raise ValueError("epoch must be omitted for direct messages")
            if self.room_type == Message.RoomType.GROUP:
                epoch = _positive_int(epoch, "epoch")
        except ValueError as exc:
            await self.send_json(
                {"type": "error", "code": "invalid_payload", "detail": str(exc)}
            )
            return

        try:
            payload, error = await self.persist_message(ciphertext, iv, epoch)
        except Exception:  # pragma: no cover - database failure
            logger.exception("Failed to persist WebSocket message")
            await self.send_json(
                {
                    "type": "error",
                    "code": "internal_error",
                    "detail": "消息保存失败，请稍后重试。",
                }
            )
            return
        if error == "denied":
            # Message-level authorisation failed: tell the client and close.
            await self.deny("你没有在该会话发送消息的权限。")
            return
        if error:
            await self.send_json(
                {
                    "type": "error",
                    "code": error,
                    "detail": self.error_detail(error),
                }
            )
            return

        await self.channel_layer.group_send(
            self.room_group, {"type": "chat.broadcast", "payload": payload}
        )

    async def handle_member_remove(self, content):
        if self.room_type != Message.RoomType.GROUP:
            await self.send_json(
                {
                    "type": "error",
                    "code": "unsupported_type",
                    "detail": "Member management is only available in group rooms.",
                }
            )
            return

        try:
            target_id = _positive_int(content.get("user_id"), "user_id")
        except ValueError as exc:
            await self.send_json(
                {"type": "error", "code": "invalid_payload", "detail": str(exc)}
            )
            return

        result = await database_sync_to_async(self._remove_member)(target_id)
        status = result["status"]
        if status == "denied":
            await self.deny("只有群主或管理员可以移除成员。")
            return
        if status == "owner":
            await self.send_json(
                {
                    "type": "error",
                    "code": "cannot_remove_owner",
                    "detail": "群主不能被移除。",
                }
            )
            return
        if status == "not_found":
            await self.send_json(
                {"type": "error", "code": "not_found", "detail": "该用户不在群组中。"}
            )
            return

        payload = {
            "group_id": self.group_id,
            "user_id": target_id,
            "by": self.user.pk,
        }
        await self.channel_layer.group_send(
            self.room_group,
            {"type": "group.event", "event": "group.member_removed", "payload": payload},
        )
        # Close the removed member's sockets for this group immediately.
        await self.channel_layer.group_send(
            user_group_name(target_id),
            {"type": "group.removed", "group_id": self.group_id},
        )

    async def handle_member_role(self, content):
        if self.room_type != Message.RoomType.GROUP:
            await self.send_json(
                {
                    "type": "error",
                    "code": "unsupported_type",
                    "detail": "Role management is only available in group rooms.",
                }
            )
            return

        try:
            target_id = _positive_int(content.get("user_id"), "user_id")
        except ValueError as exc:
            await self.send_json(
                {"type": "error", "code": "invalid_payload", "detail": str(exc)}
            )
            return

        new_role = content.get("role")
        result = await database_sync_to_async(self._change_role)(target_id, new_role)
        status = result["status"]
        if status == "denied":
            await self.deny("只有群主或管理员可以修改成员角色。")
            return
        if status == "owner":
            await self.send_json(
                {"type": "error", "code": "cannot_change_owner", "detail": "不能修改群主角色。"}
            )
            return
        if status == "invalid_role":
            await self.send_json(
                {
                    "type": "error",
                    "code": "invalid_payload",
                    "detail": "role must be 'admin' or 'member'.",
                }
            )
            return
        if status == "not_found":
            await self.send_json(
                {"type": "error", "code": "not_found", "detail": "该用户不在群组中。"}
            )
            return

        payload = {
            "group_id": self.group_id,
            "user_id": target_id,
            "role": new_role,
            "by": self.user.pk,
        }
        await self.channel_layer.group_send(
            self.room_group,
            {"type": "group.event", "event": "group.member_role_changed", "payload": payload},
        )

    # -- channel-layer events -------------------------------------------
    async def chat_broadcast(self, event):
        await self.send_json({"type": "chat.message", **event["payload"]})

    async def group_event(self, event):
        await self.send_json(
            {
                "type": event.get("event", "group.event"),
                "payload": event.get("payload", {}),
            }
        )

    async def friend_added(self, event):
        # Minimal notification only.  FriendList still reloads via REST, so a
        # missed frame cannot leave the client with a locally invented state.
        await self.send_json(
            {
                "type": "friend.added",
                "friend": event["friend"],
            }
        )

    async def group_removed(self, event):
        if getattr(self, "group_id", None) == event.get("group_id"):
            await self.close(code=WS_CLOSE_PERMISSION_DENIED)

    async def force_logout(self, event):
        await self.close(code=event.get("code", WS_CLOSE_UNAUTHENTICATED))

    # -- helpers ---------------------------------------------------------
    def _subprotocol_to_echo(self):
        offered = self.scope.get("subprotocols") or []
        return WS_SUBPROTOCOL if WS_SUBPROTOCOL in offered else None

    def _start_expiry_watchdog(self) -> None:
        if not self.jwt_exp:
            return
        delay = self.jwt_exp - time.time() - 5
        self._expiry_task = asyncio.create_task(self._close_at_expiry(max(delay, 0.0)))

    async def _close_at_expiry(self, delay: float) -> None:
        try:
            if delay > 0:
                await asyncio.sleep(delay)
            await self.close(code=WS_CLOSE_UNAUTHENTICATED)
        except asyncio.CancelledError:
            raise
        except Exception:  # pragma: no cover - defensive
            logger.exception("WebSocket expiry watchdog failed")

    async def deny(self, detail: str, code: int = WS_CLOSE_PERMISSION_DENIED) -> None:
        await self.send_json({"type": "error", "code": code, "detail": detail})
        await self.close(code=code)

    def error_detail(self, code: str) -> str:
        if code == "epoch_mismatch":
            return "消息 epoch 与群组当前 epoch 不一致，请先获取最新密钥。"
        return "消息格式不合法。"

    def _serialize_message(self, message: Message) -> dict[str, Any]:
        return {
            "id": message.pk,
            "sender_id": message.sender_id,
            "room_type": message.room_type,
            "room_id": message.room_id,
            "ciphertext": base64.b64encode(bytes(message.ciphertext)).decode("ascii"),
            "iv": message.iv,
            "epoch": message.epoch,
            "created_at": message.created_at.isoformat(),
        }

    # -- abstract hooks --------------------------------------------------
    async def resolve_room(self) -> None:
        raise NotImplementedError

    async def persist_message(self, ciphertext: bytes, iv: str, epoch):
        raise NotImplementedError


class DMChatConsumer(ChatConsumer):
    room_type = Message.RoomType.DM

    async def resolve_room(self) -> None:
        peer_id = int(self.scope["url_route"]["kwargs"]["peer_id"])
        if peer_id == self.user.pk:
            raise RoomAccessDenied
        allowed = await database_sync_to_async(self._can_access)(peer_id)
        if not allowed:
            raise RoomAccessDenied
        self.peer_id = peer_id
        self.room_id = dm_room_id(self.user.pk, peer_id)

    def _can_access(self, peer_id: int) -> bool:
        peer = User.objects.filter(pk=peer_id, is_active=True).first()
        return peer is not None and can_send_dm(self.user, peer)

    async def persist_message(self, ciphertext: bytes, iv: str, epoch):
        return await database_sync_to_async(self._create_message)(ciphertext, iv)

    def _create_message(self, ciphertext: bytes, iv: str):
        peer = User.objects.filter(pk=self.peer_id, is_active=True).first()
        if peer is None or not can_send_dm(self.user, peer):
            return None, "denied"
        message = Message.objects.create(
            sender=self.user,
            room_type=Message.RoomType.DM,
            room_id=self.room_id,
            ciphertext=ciphertext,
            iv=iv,
            epoch=None,
        )
        return self._serialize_message(message), None


class GroupChatConsumer(ChatConsumer):
    room_type = Message.RoomType.GROUP

    async def resolve_room(self) -> None:
        group_id = int(self.scope["url_route"]["kwargs"]["group_id"])
        group = await database_sync_to_async(self._load_group)(group_id)
        if group is None:
            raise RoomAccessDenied
        self.group_id = group_id
        self.current_epoch = group.current_epoch
        self.room_id = group_room_id(group_id)

    def _load_group(self, group_id: int):
        if not can_send_group(self.user, group_id):
            return None
        return Group.objects.filter(pk=group_id).only("id", "current_epoch").first()

    async def persist_message(self, ciphertext: bytes, iv: str, epoch: int):
        return await database_sync_to_async(self._create_message)(ciphertext, iv, epoch)

    def _create_message(self, ciphertext: bytes, iv: str, epoch: int):
        if not can_send_group(self.user, self.group_id):
            return None, "denied"
        group = Group.objects.filter(pk=self.group_id).only("id", "current_epoch").first()
        if group is None:
            return None, "denied"
        if epoch != group.current_epoch:
            return None, "epoch_mismatch"
        message = Message.objects.create(
            sender=self.user,
            room_type=Message.RoomType.GROUP,
            room_id=self.room_id,
            ciphertext=ciphertext,
            iv=iv,
            epoch=epoch,
        )
        return self._serialize_message(message), None

    def _remove_member(self, target_id: int) -> dict[str, Any]:
        actor_role = group_role(self.user, self.group_id)
        if actor_role not in (GroupMember.Role.OWNER, GroupMember.Role.ADMIN):
            return {"status": "denied"}
        membership = GroupMember.objects.filter(
            group_id=self.group_id, user_id=target_id
        ).first()
        if membership is None:
            return {"status": "not_found"}
        if membership.role == GroupMember.Role.OWNER:
            return {"status": "owner"}
        if actor_role == GroupMember.Role.ADMIN and membership.role == GroupMember.Role.ADMIN:
            return {"status": "denied"}
        membership.delete()
        GroupKeyEnvelope.objects.filter(
            group_id=self.group_id, member_id=target_id
        ).delete()
        return {"status": "ok"}

    def _change_role(self, target_id: int, new_role) -> dict[str, Any]:
        actor_role = group_role(self.user, self.group_id)
        if actor_role not in (GroupMember.Role.OWNER, GroupMember.Role.ADMIN):
            return {"status": "denied"}
        if new_role not in (GroupMember.Role.ADMIN, GroupMember.Role.MEMBER):
            return {"status": "invalid_role"}
        membership = GroupMember.objects.filter(
            group_id=self.group_id, user_id=target_id
        ).first()
        if membership is None:
            return {"status": "not_found"}
        if membership.role == GroupMember.Role.OWNER:
            return {"status": "owner"}
        if membership.role != new_role:
            membership.role = new_role
            membership.save(update_fields=["role"])
        return {"status": "ok"}
