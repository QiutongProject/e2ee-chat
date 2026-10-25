from __future__ import annotations

import base64
import binascii

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer

from .models import (
    FriendRequest,
    Group,
    GroupKeyEnvelope,
    GroupMember,
    Message,
    Profile,
)
from .models import validate_public_key as validate_public_key_format

User = get_user_model()


class UserBriefSerializer(serializers.ModelSerializer):
    public_key = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ("id", "username", "public_key")

    def get_public_key(self, obj) -> str:
        try:
            return obj.profile.public_key
        except Profile.DoesNotExist:  # pragma: no cover - signal always creates it
            return ""


# 注意：用户名唯一性由 RegisterView 负责（预检 + IntegrityError 兜底），
# 本序列化器单独使用时不做唯一性校验；若在其它入口复用，必须自行补充检查。
class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    password = serializers.CharField(
        write_only=True, min_length=8, trim_whitespace=False
    )
    public_key = serializers.CharField(
        required=False, allow_blank=True, max_length=256
    )

    def validate_public_key(self, value: str) -> str:
        if value:
            try:
                validate_public_key_format(value)
            except DjangoValidationError as exc:
                raise serializers.ValidationError(exc.messages) from exc
        return value

    def validate(self, attrs):
        candidate = User(username=attrs["username"])
        try:
            validate_password(attrs["password"], user=candidate)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"password": exc.messages}) from exc
        return attrs

    def create(self, validated_data):
        public_key = validated_data.pop("public_key", "")
        user = User(username=validated_data["username"], is_active=True)
        user.set_password(validated_data["password"])
        user.save()
        if public_key:
            profile, _ = Profile.objects.get_or_create(user_id=user.pk)
            profile.public_key = public_key
            profile.save(update_fields=["public_key", "updated_at"])
        return user


class LoginSerializer(TokenObtainPairSerializer):
    def validate(self, attrs):
        data = super().validate(attrs)
        data["user"] = UserBriefSerializer(self.user).data
        return data


class ProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = Profile
        fields = ("public_key", "updated_at")
        read_only_fields = ("updated_at",)

    def validate_public_key(self, value: str) -> str:
        if not value:
            raise serializers.ValidationError("public_key 不能为空。")
        try:
            validate_public_key_format(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages) from exc
        return value


class FriendRequestSerializer(serializers.ModelSerializer):
    from_user = UserBriefSerializer(read_only=True)
    to_user = UserBriefSerializer(read_only=True)

    class Meta:
        model = FriendRequest
        fields = ("id", "from_user", "to_user", "status", "created_at", "updated_at")


class CreateFriendRequestSerializer(serializers.Serializer):
    to_user_id = serializers.IntegerField(min_value=1)


class GroupMemberSerializer(serializers.ModelSerializer):
    user = UserBriefSerializer(read_only=True)

    class Meta:
        model = GroupMember
        fields = ("user", "role", "joined_at")


class GroupSerializer(serializers.ModelSerializer):
    owner_id = serializers.IntegerField(read_only=True)
    member_count = serializers.IntegerField(read_only=True)
    role = serializers.SerializerMethodField()

    class Meta:
        model = Group
        fields = (
            "id",
            "name",
            "owner_id",
            "current_epoch",
            "role",
            "member_count",
            "created_at",
        )

    def get_role(self, obj):
        roles = self.context.get("roles") or {}
        return roles.get(obj.pk)


class GroupDetailSerializer(GroupSerializer):
    members = GroupMemberSerializer(source="memberships", many=True, read_only=True)

    class Meta(GroupSerializer.Meta):
        fields = GroupSerializer.Meta.fields + ("members",)


class CreateGroupSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=128)
    member_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        required=False,
        default=list,
        max_length=200,
    )

    def validate_member_ids(self, value):
        # Preserve order while removing duplicates.
        return list(dict.fromkeys(value))


class GroupMemberActionSerializer(serializers.Serializer):
    user_id = serializers.IntegerField(min_value=1)


class GroupRoleSerializer(serializers.Serializer):
    role = serializers.ChoiceField(
        choices=[GroupMember.Role.ADMIN.value, GroupMember.Role.MEMBER.value]
    )


class GroupKeyEnvelopeSerializer(serializers.ModelSerializer):
    # Read-only response field retained for the existing frontend.  The
    # removed alias is a request-input concern; GroupKeyEnvelopeInputSerializer
    # accepts only user_id.
    member_id = serializers.IntegerField(read_only=True)

    class Meta:
        model = GroupKeyEnvelope
        fields = ("epoch", "member_id", "wrapped_key", "created_at")


class GroupKeyEnvelopeInputSerializer(serializers.Serializer):
    # Only the canonical request field is accepted.  A request containing the
    # removed member_id alias is rejected by GroupKeysView with a precise 400
    # before DRF would silently ignore the unknown field.
    user_id = serializers.IntegerField(min_value=1)
    wrapped_key = serializers.CharField(max_length=4096)

    def validate_wrapped_key(self, value: str) -> str:
        try:
            base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise serializers.ValidationError("wrapped_key 必须是 Base64。") from exc
        return value


class GroupKeysUploadSerializer(serializers.Serializer):
    epoch = serializers.IntegerField(min_value=1)
    envelopes = GroupKeyEnvelopeInputSerializer(many=True, allow_empty=False)
    # Optional explicit marker distinguishes "redistribute current epoch"
    # from the existing initial-distribution/rotation calls, which must keep
    # their old behavior.  Omitted/false preserves backward compatibility.
    redistribute = serializers.BooleanField(required=False, default=False)

    def validate_envelopes(self, value):
        ids = [item["user_id"] for item in value]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError("同一个 user_id 只能出现一次。")
        return value


class MessageSerializer(serializers.ModelSerializer):
    sender_id = serializers.IntegerField(read_only=True)
    ciphertext = serializers.SerializerMethodField()

    class Meta:
        model = Message
        fields = (
            "id",
            "sender_id",
            "room_type",
            "room_id",
            "ciphertext",
            "iv",
            "epoch",
            "created_at",
        )

    def get_ciphertext(self, obj) -> str:
        return base64.b64encode(bytes(obj.ciphertext)).decode("ascii")


class MessageQuerySerializer(serializers.Serializer):
    before = serializers.IntegerField(min_value=1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=100, required=False, default=50)
