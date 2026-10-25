"""Single source of truth for chat authorisation.

DRF views and Channels consumers MUST call these functions instead of
re-implementing friendship/membership checks.  Every WebSocket message is
re-checked here; a successful handshake never grants permanent access.
"""
from __future__ import annotations

from .models import Friendship, GroupMember


def _is_authenticated(user) -> bool:
    return bool(user is not None and getattr(user, "is_authenticated", False))


def dm_room_id(user_a_id: int, user_b_id: int) -> str:
    """Canonical, order-independent room key for a direct conversation."""
    low, high = sorted((int(user_a_id), int(user_b_id)))
    return f"dm:{low}:{high}"


def group_room_id(group_id: int) -> str:
    return f"group:{int(group_id)}"


def are_friends(user_a, user_b) -> bool:
    if not _is_authenticated(user_a) or not _is_authenticated(user_b):
        return False
    if user_a.pk == user_b.pk:
        return False
    low, high = sorted((user_a.pk, user_b.pk))
    return Friendship.objects.filter(user_a_id=low, user_b_id=high).exists()


def can_send_dm(user_a, user_b) -> bool:
    """True only when both users exist, are distinct, and are friends."""
    return are_friends(user_a, user_b)


def can_send_group(user, group_id) -> bool:
    """True only while the user has a live GroupMember row (removal deletes it)."""
    if not _is_authenticated(user) or group_id is None:
        return False
    return GroupMember.objects.filter(group_id=group_id, user_id=user.pk).exists()


def group_role(user, group_id):
    if not _is_authenticated(user) or group_id is None:
        return None
    return (
        GroupMember.objects.filter(group_id=group_id, user_id=user.pk)
        .values_list("role", flat=True)
        .first()
    )


def can_manage_group(user, group_id) -> bool:
    """Owner or admin.  Used for member removal / role changes."""
    return group_role(user, group_id) in (
        GroupMember.Role.OWNER,
        GroupMember.Role.ADMIN,
    )
