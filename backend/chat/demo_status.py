"""Read-only demo readiness aggregation.

Shared by the ``check_demo_ready`` management command and the authenticated
``GET /api/chat/demo/ready/`` endpoint.  Only aggregate lengths/counts are
returned; public key material and private keys never leave the browser.
"""
from __future__ import annotations

from django.contrib.auth import get_user_model
from django.db.models import Count

from .models import Group, Profile

User = get_user_model()


def _public_key_len(user) -> int:
    try:
        return len(user.profile.public_key.strip())
    except Profile.DoesNotExist:  # pragma: no cover - signal always creates it
        return 0


def build_demo_status() -> dict:
    users = (
        User.objects.filter(is_active=True)
        .select_related("profile")
        .annotate(
            friend_count=Count("friendships_a", distinct=True)
            + Count("friendships_b", distinct=True),
            group_count=Count("group_memberships", distinct=True),
        )
        .order_by("username")
    )

    user_rows = [
        {
            "username": user.username,
            "public_key_len": _public_key_len(user),
            "friend_count": user.friend_count,
            "group_count": user.group_count,
        }
        for user in users
    ]

    groups = (
        Group.objects.prefetch_related("memberships__user__profile")
        .order_by("id")
    )
    group_rows = []
    for group in groups:
        missing_members = sorted(
            membership.user.username
            for membership in group.memberships.all()
            if _public_key_len(membership.user) == 0
        )
        group_rows.append(
            {
                "id": group.pk,
                "name": group.name,
                "missing_members": missing_members,
            }
        )

    # An empty database is not a usable demo; otherwise every active user
    # needs a public key and every group member needs one for key distribution.
    ready = (
        bool(user_rows)
        and all(user["public_key_len"] > 0 for user in user_rows)
        and all(not group["missing_members"] for group in group_rows)
    )

    return {
        "ready": ready,
        "users": user_rows,
        "groups": group_rows,
    }
