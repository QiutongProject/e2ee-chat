"""Cross-process WebSocket notifications (logout, group membership)."""
from __future__ import annotations

import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer

from .permissions import group_room_id
from .rooms import room_group_name, user_group_name
from .ws_middleware import WS_CLOSE_UNAUTHENTICATED

logger = logging.getLogger(__name__)


def _group_send(group: str, message: dict) -> None:
    layer = get_channel_layer()
    if layer is None:  # pragma: no cover - misconfiguration
        logger.error("No channel layer configured; cannot send %s", message["type"])
        return
    try:
        async_to_sync(layer.group_send)(group, message)
    except Exception:  # pragma: no cover - Redis outage must not break REST
        logger.exception("Channel-layer group_send failed for %s", group)


def close_user_websockets(user_id: int, code: int = WS_CLOSE_UNAUTHENTICATED) -> None:
    """Close every active WebSocket owned by ``user_id`` (logout)."""
    _group_send(user_group_name(user_id), {"type": "force.logout", "code": code})


def notify_friend_added(user_id: int, friend_id: int, username: str) -> None:
    """Push the new friendship only to the target's live sockets.

    The per-user registry already exists as ``user.<id>``: ChatConsumer joins
    it on connect and discards it on disconnect.  Because it lives in the
    Redis channel layer, it also works across processes; a process-local
    ``dict`` would lose pushes in a multi-worker deployment.  An offline target
    has no members in the group, so group_send is a silent no-op: nothing is
    persisted, retried or queued.
    """
    _group_send(
        user_group_name(user_id),
        {
            "type": "friend.added",
            "friend": {"id": friend_id, "username": username},
        },
    )


def notify_group_removed(user_id: int, group_id: int) -> None:
    """Tell a removed member's sockets to close their group connection."""
    _group_send(
        user_group_name(user_id),
        {"type": "group.removed", "group_id": group_id},
    )


def broadcast_group_event(group_id: int, event: str, payload: dict) -> None:
    """Fan out a membership change to everyone currently in the group room."""
    _group_send(
        room_group_name("group", group_room_id(group_id)),
        {"type": "group.event", "event": event, "payload": payload},
    )
