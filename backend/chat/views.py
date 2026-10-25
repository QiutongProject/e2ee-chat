from __future__ import annotations

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView

from .demo_status import build_demo_status
from .models import (
    FriendRequest,
    Friendship,
    Group,
    GroupKeyEnvelope,
    GroupMember,
    Message,
    Profile,
)
from .notifications import (
    broadcast_group_event,
    close_user_websockets,
    notify_friend_added,
    notify_group_removed,
)
from .permissions import (
    can_manage_group,
    can_send_dm,
    can_send_group,
    dm_room_id,
    group_role,
    group_room_id,
)
from .serializers import (
    CreateFriendRequestSerializer,
    CreateGroupSerializer,
    FriendRequestSerializer,
    GroupDetailSerializer,
    GroupKeyEnvelopeSerializer,
    GroupKeysUploadSerializer,
    GroupMemberActionSerializer,
    GroupMemberSerializer,
    GroupRoleSerializer,
    GroupSerializer,
    LoginSerializer,
    MessageQuerySerializer,
    MessageSerializer,
    ProfileSerializer,
    RegisterSerializer,
    UserBriefSerializer,
)

User = get_user_model()


class RegisterView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        raw_username = request.data.get("username")
        if isinstance(raw_username, str) and raw_username.strip():
            if User.objects.filter(username=raw_username.strip()).exists():
                return Response(
                    {"detail": "用户名已存在"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            with transaction.atomic():
                user = serializer.save()
        # 仅把 username 唯一约束冲突映射为“用户名已存在”；其它完整性错误
        # （例如未来新增的唯一约束）必须继续抛出，避免误报并吞掉真实故障。
        except IntegrityError as exc:
            error_text = str(exc).lower()
            if "username" in error_text or "auth_user_username" in error_text:
                return Response(
                    {"detail": "用户名已存在"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            raise
        refresh = RefreshToken.for_user(user)
        return Response(
            {
                "access": str(refresh.access_token),
                "refresh": str(refresh),
                "user": UserBriefSerializer(user).data,
            },
            status=status.HTTP_201_CREATED,
        )


class LoginView(TokenObtainPairView):
    serializer_class = LoginSerializer


class DemoReadyView(APIView):
    """Read-only aggregate used by the sidebar readiness indicator."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        # No public key content is returned; the aggregation lives in a
        # shared module so the management command and API cannot drift.
        return Response(build_demo_status())


class LogoutView(APIView):
    """Blacklist the refresh token (when supplied) and close every socket."""

    permission_classes = [IsAuthenticated]

    def post(self, request):
        raw_refresh = request.data.get("refresh")
        if raw_refresh:
            try:
                token = RefreshToken(raw_refresh)
            except TokenError as exc:
                raise ValidationError({"refresh": "refresh 无效或已过期。"}) from exc

            if str(token.get("user_id")) != str(request.user.pk):
                raise ValidationError({"refresh": "refresh 不属于当前用户。"})

            try:
                token.blacklist()
            except AttributeError:  # pragma: no cover - blacklist app missing
                pass

        # Logout must terminate live sockets even if the client only sent an
        # access token; the refresh token is optional.
        close_user_websockets(request.user.pk)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProfileView(APIView):
    def get(self, request):
        profile, _ = Profile.objects.get_or_create(user=request.user)
        return Response(ProfileSerializer(profile).data)


class PublicKeyView(APIView):
    """PUT /api/chat/me/public-key/ — canonical public key upload."""

    def put(self, request):
        profile, _ = Profile.objects.get_or_create(user=request.user)
        serializer = ProfileSerializer(profile, data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class FriendRequestListCreateView(APIView):
    def get(self, request):
        direction = request.query_params.get("direction", "incoming")
        queryset = FriendRequest.objects.select_related(
            "from_user__profile", "to_user__profile"
        )
        if direction == "incoming":
            queryset = queryset.filter(to_user=request.user)
        elif direction == "outgoing":
            queryset = queryset.filter(from_user=request.user)
        else:
            raise ValidationError({"direction": "必须是 incoming 或 outgoing。"})

        status_filter = request.query_params.get("status")
        if status_filter:
            if status_filter not in FriendRequest.Status.values:
                raise ValidationError({"status": "未知状态。"})
            queryset = queryset.filter(status=status_filter)

        serializer = FriendRequestSerializer(queryset.order_by("-created_at")[:200], many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = CreateFriendRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target = get_object_or_404(
            User, pk=serializer.validated_data["to_user_id"], is_active=True
        )

        if target.pk == request.user.pk:
            raise ValidationError({"to_user_id": "不能添加自己。"})
        if Friendship.between(request.user, target):
            raise ValidationError({"to_user_id": "你们已经是好友。"})
        if FriendRequest.objects.filter(
            from_user=request.user, to_user=target, status=FriendRequest.Status.PENDING
        ).exists():
            raise ValidationError({"to_user_id": "已发送过好友请求。"})
        if FriendRequest.objects.filter(
            from_user=target, to_user=request.user, status=FriendRequest.Status.PENDING
        ).exists():
            raise ValidationError({"to_user_id": "对方已向你发送请求，请直接接受。"})

        friend_request = FriendRequest.objects.create(
            from_user=request.user, to_user=target
        )
        return Response(
            FriendRequestSerializer(friend_request).data,
            status=status.HTTP_201_CREATED,
        )


class FriendRequestActionView(APIView):
    def post(self, request, pk: int, action: str):
        if action not in ("accept", "reject"):
            raise ValidationError({"action": "必须是 accept 或 reject。"})

        with transaction.atomic():
            friend_request = get_object_or_404(
                FriendRequest.objects.select_for_update(), pk=pk
            )
            if friend_request.to_user_id != request.user.pk:
                raise PermissionDenied("只有接收方可以处理该请求。")
            if friend_request.status != FriendRequest.Status.PENDING:
                raise ValidationError({"detail": "该请求已被处理。"})

            if action == "accept":
                low, high = sorted(
                    (friend_request.from_user_id, friend_request.to_user_id)
                )
                Friendship.objects.get_or_create(user_a_id=low, user_b_id=high)
                friend_request.status = FriendRequest.Status.ACCEPTED
                friend_request.save(update_fields=["status", "updated_at"])
                # Any other pending request between the same pair is moot now.
                FriendRequest.objects.filter(
                    Q(from_user_id=low, to_user_id=high)
                    | Q(from_user_id=high, to_user_id=low),
                    status=FriendRequest.Status.PENDING,
                ).exclude(pk=friend_request.pk).update(
                    status=FriendRequest.Status.REJECTED
                )
            else:
                friend_request.status = FriendRequest.Status.REJECTED
                friend_request.save(update_fields=["status", "updated_at"])

        return Response(FriendRequestSerializer(friend_request).data)


class FriendListView(APIView):
    def get(self, request):
        friendships = (
            Friendship.objects.filter(
                Q(user_a=request.user) | Q(user_b=request.user)
            )
            .select_related("user_a__profile", "user_b__profile")
            .order_by("-created_at")
        )
        data = []
        for friendship in friendships:
            other = (
                friendship.user_b
                if friendship.user_a_id == request.user.pk
                else friendship.user_a
            )
            data.append(
                {
                    "friendship_id": friendship.pk,
                    "user": UserBriefSerializer(other).data,
                    "created_at": friendship.created_at,
                }
            )
        return Response(data)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def add_friend(request):
    """Idempotently add a user as a friend (demo flow, no confirmation)."""
    raw_username = request.data.get("username")
    if not isinstance(raw_username, str) or not raw_username.strip():
        return Response(
            {"detail": "用户名不能为空"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    username = raw_username.strip()
    if username == request.user.username:
        return Response(
            {"detail": "不能添加自己为好友"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    target = User.objects.filter(username=username, is_active=True).first()
    if target is None:
        return Response(
            {"detail": "用户不存在"},
            status=status.HTTP_404_NOT_FOUND,
        )

    # 防御性兜底：username 比较已覆盖常规情况；此处按 pk 再确认，
    # 防止未来用户名规范化（大小写/trim）变化导致漏判。
    if target.pk == request.user.pk:
        return Response(
            {"detail": "不能添加自己为好友"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    low, high = sorted((request.user.pk, target.pk))
    created = False
    try:
        with transaction.atomic():
            _, created = Friendship.objects.get_or_create(
                user_a_id=low,
                user_b_id=high,
            )
    except IntegrityError:
        # 预期路径：并发请求已先插入同一 (user_a, user_b) 对，接口幂等返回 created=False。
        # 若 Friendship 未来新增其它唯一约束，此处可能误报为“已是好友”，
        # 演示可接受；正式环境应按约束名区分处理。
        created = False

    if created:
        # Only a newly created edge is announced; idempotent retries must not
        # spam the target.  Offline targets are a silent no-op in the group.
        notify_friend_added(
            target.pk,
            request.user.pk,
            request.user.username,
        )

    return Response(
        {
            "created": created,
            "friend": {"id": target.pk, "username": target.username},
        },
        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
    )


class GroupListCreateView(APIView):
    def get(self, request):
        memberships = GroupMember.objects.filter(user=request.user).values_list(
            "group_id", "role"
        )
        roles = dict(memberships)
        groups = (
            Group.objects.filter(pk__in=list(roles))
            .select_related("owner")
            .annotate(member_count=Count("memberships"))
            .order_by("-created_at")
        )
        serializer = GroupSerializer(groups, many=True, context={"roles": roles})
        return Response(serializer.data)

    def post(self, request):
        serializer = CreateGroupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        member_ids = serializer.validated_data.get("member_ids") or []
        members = list(
            User.objects.filter(pk__in=member_ids, is_active=True).exclude(
                pk=request.user.pk
            )
        )

        with transaction.atomic():
            group = Group.objects.create(
                name=serializer.validated_data["name"], owner=request.user
            )
            GroupMember.objects.create(
                group=group, user=request.user, role=GroupMember.Role.OWNER
            )
            GroupMember.objects.bulk_create(
                [
                    GroupMember(
                        group=group, user=member, role=GroupMember.Role.MEMBER
                    )
                    for member in members
                ],
                ignore_conflicts=True,
            )

        group = (
            Group.objects.select_related("owner")
            .annotate(member_count=Count("memberships"))
            .get(pk=group.pk)
        )
        payload = GroupSerializer(
            group, context={"roles": {group.pk: GroupMember.Role.OWNER}}
        ).data
        return Response(payload, status=status.HTTP_201_CREATED)


class GroupDetailView(APIView):
    def get(self, request, pk: int):
        if not can_send_group(request.user, pk):
            raise PermissionDenied("你不是该群组成员。")

        group = get_object_or_404(
            Group.objects.select_related("owner")
            .prefetch_related("memberships__user__profile")
            .annotate(member_count=Count("memberships")),
            pk=pk,
        )
        serializer = GroupDetailSerializer(
            group, context={"roles": {pk: group_role(request.user, pk)}}
        )
        return Response(serializer.data)


class GroupMemberView(APIView):
    def post(self, request, pk: int):
        if not can_manage_group(request.user, pk):
            raise PermissionDenied("只有群主或管理员可以添加成员。")
        serializer = GroupMemberActionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target = get_object_or_404(
            User, pk=serializer.validated_data["user_id"], is_active=True
        )
        group = get_object_or_404(Group, pk=pk)

        if GroupMember.objects.filter(group=group, user=target).exists():
            raise ValidationError({"user_id": "该用户已在群组中。"})

        membership = GroupMember.objects.create(
            group=group, user=target, role=GroupMember.Role.MEMBER
        )
        broadcast_group_event(
            pk, "group.member_added", {"group_id": pk, "user_id": target.pk, "by": request.user.pk}
        )
        return Response(
            GroupMemberSerializer(membership).data, status=status.HTTP_201_CREATED
        )

    def patch(self, request, pk: int, user_id: int):
        if not can_manage_group(request.user, pk):
            raise PermissionDenied("只有群主或管理员可以修改成员角色。")
        serializer = GroupRoleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        membership = get_object_or_404(GroupMember, group_id=pk, user_id=user_id)
        if membership.role == GroupMember.Role.OWNER:
            raise ValidationError({"detail": "不能修改群主角色。"})

        new_role = serializer.validated_data["role"]
        if membership.role != new_role:
            membership.role = new_role
            membership.save(update_fields=["role"])
            broadcast_group_event(
                pk,
                "group.member_role_changed",
                {"group_id": pk, "user_id": user_id, "role": new_role, "by": request.user.pk},
            )
        return Response(GroupMemberSerializer(membership).data)

    def delete(self, request, pk: int, user_id: int):
        if not can_manage_group(request.user, pk):
            raise PermissionDenied("只有群主或管理员可以移除成员。")

        membership = get_object_or_404(GroupMember, group_id=pk, user_id=user_id)
        if membership.role == GroupMember.Role.OWNER:
            raise ValidationError({"detail": "不能移除群主。"})
        if (
            group_role(request.user, pk) == GroupMember.Role.ADMIN
            and membership.role == GroupMember.Role.ADMIN
        ):
            raise PermissionDenied("管理员不能移除其他管理员。")

        membership.delete()
        GroupKeyEnvelope.objects.filter(group_id=pk, member_id=user_id).delete()
        notify_group_removed(user_id, pk)
        broadcast_group_event(
            pk, "group.member_removed", {"group_id": pk, "user_id": user_id, "by": request.user.pk}
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


def _public_key_is_ready(user) -> bool:
    """Treat a missing Profile like an empty public key (defensive)."""
    try:
        return bool(user.profile.public_key.strip())
    except Profile.DoesNotExist:  # pragma: no cover - signal always creates it
        return False


class GroupKeysView(APIView):
    def get(self, request, pk: int):
        if not can_send_group(request.user, pk):
            raise PermissionDenied("你不是该群组成员。")
        queryset = GroupKeyEnvelope.objects.filter(
            group_id=pk, member=request.user
        ).order_by("-epoch")
        epoch_raw = request.query_params.get("epoch")
        if epoch_raw is not None:
            try:
                epoch = int(epoch_raw)
            except (TypeError, ValueError) as exc:
                raise ValidationError({"epoch": "必须是整数。"}) from exc
            queryset = queryset.filter(epoch=epoch)
        return Response(GroupKeyEnvelopeSerializer(queryset, many=True).data)

    def post(self, request, pk: int):
        if not can_manage_group(request.user, pk):
            raise PermissionDenied("只有群主或管理员可以上传群密钥。")
        # DRF ignores unknown fields, so explicitly reject the removed request
        # alias instead of silently accepting a request that the client thinks
        # used member_id.
        raw_envelopes = request.data.get("envelopes")
        if isinstance(raw_envelopes, list) and any(
            isinstance(item, dict) and "member_id" in item
            for item in raw_envelopes
        ):
            return Response(
                {"detail": "member_id 已移除，请使用 user_id"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        serializer = GroupKeysUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        epoch = serializer.validated_data["epoch"]
        envelopes = serializer.validated_data["envelopes"]
        redistribute = serializer.validated_data.get("redistribute", False)

        with transaction.atomic():
            group = get_object_or_404(Group.objects.select_for_update(), pk=pk)
            if epoch not in (group.current_epoch, group.current_epoch + 1):
                raise ValidationError(
                    {"epoch": "epoch 必须是当前 epoch 或下一个 epoch。"}
                )
            if redistribute and epoch != group.current_epoch:
                raise ValidationError(
                    {"redistribute": "重新分发只能使用当前 epoch。"}
                )

            member_ids = set(
                GroupMember.objects.filter(group=group).values_list(
                    "user_id", flat=True
                )
            )
            unknown = [
                envelope["user_id"]
                for envelope in envelopes
                if envelope["user_id"] not in member_ids
            ]
            if unknown:
                raise ValidationError(
                    {"envelopes": f"以下用户不在群组中: {sorted(unknown)}"}
                )

            # 仅“重新分发当前 epoch”要求所有成员公钥就绪；初始分发与轮换
            # 保持原有行为，避免破坏既有调用方。显式 marker 比“epoch 等于
            # 当前值”更准确：初始分发同样是当前 epoch。
            if redistribute and epoch == group.current_epoch:
                missing = sorted(
                    membership.user.username
                    for membership in GroupMember.objects.filter(
                        group=group
                    ).select_related("user__profile")
                    if not _public_key_is_ready(membership.user)
                )
                if missing:
                    return Response(
                        {
                            "detail": (
                                "以下成员尚未上传公钥："
                                + ", ".join(missing)
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

            for envelope in envelopes:
                GroupKeyEnvelope.objects.update_or_create(
                    group=group,
                    epoch=epoch,
                    member_id=envelope["user_id"],
                    defaults={"wrapped_key": envelope["wrapped_key"]},
                )

            if epoch > group.current_epoch:
                group.current_epoch = epoch
                group.save(update_fields=["current_epoch", "updated_at"])

        return Response(
            {"epoch": epoch, "count": len(envelopes)},
            status=status.HTTP_201_CREATED,
        )


def _message_page(queryset, request, room_id: str) -> Response:
    serializer = MessageQuerySerializer(data=request.query_params)
    serializer.is_valid(raise_exception=True)
    before = serializer.validated_data.get("before")
    limit = serializer.validated_data.get("limit", 50)

    queryset = queryset.order_by("-id")
    if before:
        queryset = queryset.filter(id__lt=before)
    rows = list(queryset[: limit + 1])
    has_more = len(rows) > limit
    rows = rows[:limit]
    rows.reverse()
    # `next` is the cursor for the next (older) page: pass it back as `before`.
    next_cursor = rows[0].pk if has_more and rows else None

    return Response(
        {
            "room_id": room_id,
            "results": MessageSerializer(rows, many=True).data,
            "has_more": has_more,
            "next": next_cursor,
        }
    )


class DMHistoryView(APIView):
    def get(self, request, peer_id: int):
        peer = get_object_or_404(User, pk=peer_id, is_active=True)
        if peer.pk == request.user.pk:
            raise ValidationError({"detail": "不能和自己建立会话。"})
        if not can_send_dm(request.user, peer):
            raise PermissionDenied("你们不是好友，无法查看会话。")

        room_id = dm_room_id(request.user.pk, peer.pk)
        queryset = Message.objects.filter(
            room_type=Message.RoomType.DM, room_id=room_id
        )
        return _message_page(queryset, request, room_id)


class GroupHistoryView(APIView):
    def get(self, request, group_id: int):
        if not can_send_group(request.user, group_id):
            raise PermissionDenied("你不是该群组成员。")

        room_id = group_room_id(group_id)
        queryset = Message.objects.filter(
            room_type=Message.RoomType.GROUP, room_id=room_id
        )
        return _message_page(queryset, request, room_id)
