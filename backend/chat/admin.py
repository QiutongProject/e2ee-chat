from django.contrib import admin

from .models import (
    FriendRequest,
    Friendship,
    Group,
    GroupKeyEnvelope,
    GroupMember,
    Message,
    Profile,
)


@admin.register(Profile)
class ProfileAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "updated_at")
    search_fields = ("user__username",)


@admin.register(FriendRequest)
class FriendRequestAdmin(admin.ModelAdmin):
    list_display = ("id", "from_user", "to_user", "status", "created_at")
    list_filter = ("status",)
    search_fields = ("from_user__username", "to_user__username")


@admin.register(Friendship)
class FriendshipAdmin(admin.ModelAdmin):
    list_display = ("id", "user_a", "user_b", "created_at")
    search_fields = ("user_a__username", "user_b__username")


@admin.register(Group)
class GroupAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "owner", "current_epoch", "created_at")
    search_fields = ("name", "owner__username")


@admin.register(GroupMember)
class GroupMemberAdmin(admin.ModelAdmin):
    list_display = ("id", "group", "user", "role", "joined_at")
    list_filter = ("role",)
    search_fields = ("group__name", "user__username")


@admin.register(GroupKeyEnvelope)
class GroupKeyEnvelopeAdmin(admin.ModelAdmin):
    list_display = ("id", "group", "epoch", "member", "created_at")
    list_filter = ("epoch",)
    search_fields = ("group__name", "member__username")


@admin.register(Message)
class MessageAdmin(admin.ModelAdmin):
    list_display = ("id", "sender", "room_type", "room_id", "epoch", "created_at")
    list_filter = ("room_type",)
    search_fields = ("room_id", "sender__username")
    readonly_fields = ("ciphertext", "iv", "created_at")
