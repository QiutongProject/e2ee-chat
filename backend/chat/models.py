"""Zero-knowledge chat data model.

The server is intentionally unable to read message contents:

* ``Message`` has no plaintext/subject/preview field.  The only payload is an
  opaque ``ciphertext`` blob plus a Base64 ``iv``.
* Group keys are stored as per-member wrapped envelopes (``GroupKeyEnvelope``)
  and are never unwrapped server-side.
* The profile only holds a public key.

All constraints below are enforced at the database level as well as in the
service layer so that a bug in one code path cannot corrupt the other.
"""
from __future__ import annotations

import base64
import binascii

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import F, Q

PUBLIC_KEY_LENGTH = 65
PUBLIC_KEY_PREFIX = b"\x04"


def validate_public_key(value: str) -> None:
    """Validate a Base64 raw uncompressed ECDH P-256 public key (65 bytes)."""
    if not value:
        return
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValidationError("public_key must be valid Base64.") from exc
    if len(raw) != PUBLIC_KEY_LENGTH:
        raise ValidationError("public_key must decode to exactly 65 bytes.")
    if not raw.startswith(PUBLIC_KEY_PREFIX):
        raise ValidationError(
            "public_key must be an uncompressed P-256 point (0x04 prefix)."
        )


def validate_base64(value: str) -> None:
    """Validate that a text field contains Base64 without decoding limits."""
    if not value:
        return
    try:
        base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValidationError("Value must be valid Base64.") from exc


class Profile(models.Model):
    """Per-user public material.  The private key never reaches the server."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="profile",
    )
    public_key = models.TextField(
        blank=True,
        default="",
        validators=[validate_public_key],
        help_text="Base64 of the raw 65-byte uncompressed ECDH P-256 public key.",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "profile"
        verbose_name_plural = "profiles"

    def __str__(self) -> str:
        return f"Profile(user_id={self.user_id})"


class FriendRequest(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        ACCEPTED = "accepted", "Accepted"
        REJECTED = "rejected", "Rejected"

    from_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="sent_friend_requests",
    )
    to_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="received_friend_requests",
    )
    status = models.CharField(
        max_length=16, choices=Status.choices, default=Status.PENDING
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=~Q(from_user=F("to_user")),
                name="friend_request_no_self",
            ),
            # At most one *pending* request for a directed pair.  The reverse
            # direction is rejected in the service layer with a clear message.
            models.UniqueConstraint(
                fields=["from_user", "to_user"],
                condition=Q(status="pending"),
                name="uniq_pending_friend_request",
            ),
        ]
        indexes = [
            models.Index(fields=["to_user", "status"], name="friend_req_to_status_idx"),
            models.Index(
                fields=["from_user", "status"], name="friend_req_from_status_idx"
            ),
        ]
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"FriendRequest({self.from_user_id}->{self.to_user_id}, {self.status})"


class Friendship(models.Model):
    """Undirected friendship stored once with a canonical (user_a < user_b) row."""

    user_a = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="friendships_a",
    )
    user_b = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="friendships_b",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(user_a__lt=F("user_b")),
                name="friendship_user_order",
            ),
            models.UniqueConstraint(
                fields=["user_a", "user_b"], name="uniq_friendship_pair"
            ),
        ]
        indexes = [
            models.Index(fields=["user_b", "user_a"], name="friendship_b_a_idx"),
        ]

    def __str__(self) -> str:
        return f"Friendship({self.user_a_id},{self.user_b_id})"

    @classmethod
    def between(cls, user_a, user_b):
        low, high = sorted((user_a.pk, user_b.pk))
        return cls.objects.filter(user_a_id=low, user_b_id=high).first()


class Group(models.Model):
    name = models.CharField(max_length=128)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="owned_groups",
    )
    current_epoch = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(current_epoch__gte=1), name="group_epoch_positive"
            ),
        ]
        indexes = [models.Index(fields=["owner"], name="group_owner_idx")]
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"Group({self.pk}, {self.name!r})"


class GroupMember(models.Model):
    class Role(models.TextChoices):
        OWNER = "owner", "Owner"
        ADMIN = "admin", "Admin"
        MEMBER = "member", "Member"

    group = models.ForeignKey(
        Group, on_delete=models.CASCADE, related_name="memberships"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="group_memberships",
    )
    role = models.CharField(max_length=16, choices=Role.choices, default=Role.MEMBER)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["group", "user"], name="uniq_group_member"
            ),
        ]
        indexes = [
            models.Index(fields=["group", "role"], name="group_member_role_idx"),
            models.Index(fields=["user", "group"], name="group_member_user_idx"),
        ]
        ordering = ["joined_at"]

    def __str__(self) -> str:
        return f"GroupMember(group={self.group_id}, user={self.user_id}, {self.role})"


class GroupKeyEnvelope(models.Model):
    """A group epoch key wrapped for one member (opaque Base64 to the server)."""

    group = models.ForeignKey(
        Group, on_delete=models.CASCADE, related_name="key_envelopes"
    )
    epoch = models.PositiveIntegerField()
    member = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="key_envelopes",
    )
    wrapped_key = models.TextField(
        validators=[validate_base64],
        help_text="Base64 of the epoch key encrypted to the member's public key.",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["group", "epoch", "member"],
                name="uniq_gke_group_epoch_member",
            ),
        ]
        indexes = [
            models.Index(fields=["member", "group"], name="gke_member_group_idx"),
            models.Index(fields=["group", "epoch"], name="gke_group_epoch_idx"),
        ]
        ordering = ["-epoch"]

    def __str__(self) -> str:
        return f"GroupKeyEnvelope(group={self.group_id}, epoch={self.epoch}, member={self.member_id})"


class Message(models.Model):
    """An opaque, end-to-end encrypted message.

    There is deliberately no plaintext column here.  The server only knows
    who sent it, which room it belongs to, and when it arrived.
    """

    class RoomType(models.TextChoices):
        DM = "dm", "Direct message"
        GROUP = "group", "Group message"

    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="messages",
    )
    room_type = models.CharField(max_length=8, choices=RoomType.choices)
    # Canonical room key: "dm:<low_id>:<high_id>" or "group:<group_id>".
    room_id = models.CharField(max_length=64)
    ciphertext = models.BinaryField()
    iv = models.CharField(max_length=64)
    epoch = models.PositiveIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(room_type="dm", epoch__isnull=True)
                    | Q(room_type="group", epoch__isnull=False)
                ),
                name="message_epoch_room_type",
            ),
            models.CheckConstraint(
                condition=~Q(room_id=""), name="message_room_id_not_empty"
            ),
            models.CheckConstraint(condition=~Q(iv=""), name="message_iv_not_empty"),
        ]
        indexes = [
            models.Index(
                fields=["room_type", "room_id", "-created_at"],
                name="msg_room_created_idx",
            ),
            models.Index(fields=["sender", "-created_at"], name="msg_sender_created_idx"),
        ]
        ordering = ["-created_at", "-id"]

    def __str__(self) -> str:
        return f"Message({self.pk}, {self.room_type}:{self.room_id}, sender={self.sender_id})"
