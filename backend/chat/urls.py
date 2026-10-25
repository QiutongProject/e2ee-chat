from django.urls import path
from rest_framework_simplejwt.views import TokenRefreshView

from .views import (
    DMHistoryView,
    DemoReadyView,
    FriendListView,
    FriendRequestActionView,
    FriendRequestListCreateView,
    GroupDetailView,
    GroupHistoryView,
    GroupKeysView,
    GroupListCreateView,
    GroupMemberView,
    LoginView,
    LogoutView,
    ProfileView,
    PublicKeyView,
    RegisterView,
    add_friend,
)

urlpatterns = [
    path("auth/register/", RegisterView.as_view(), name="register"),
    path("auth/token/", LoginView.as_view(), name="token-obtain-pair"),
    path("auth/token/refresh/", TokenRefreshView.as_view(), name="token-refresh"),
    path("auth/logout/", LogoutView.as_view(), name="logout"),
    path("profile/", ProfileView.as_view(), name="profile"),
    path("chat/me/public-key/", PublicKeyView.as_view(), name="public-key"),
    path("chat/demo/ready/", DemoReadyView.as_view(), name="demo-ready"),
    path("chat/friends/add/", add_friend, name="add-friend"),
    path("friends/", FriendListView.as_view(), name="friend-list"),
    path(
        "friends/requests/",
        FriendRequestListCreateView.as_view(),
        name="friend-request-list",
    ),
    path(
        "friends/requests/<int:pk>/<str:action>/",
        FriendRequestActionView.as_view(),
        name="friend-request-action",
    ),
    path("groups/", GroupListCreateView.as_view(), name="group-list"),
    path("groups/<int:pk>/", GroupDetailView.as_view(), name="group-detail"),
    path("groups/<int:pk>/members/", GroupMemberView.as_view(), name="group-members"),
    path(
        "groups/<int:pk>/members/<int:user_id>/",
        GroupMemberView.as_view(),
        name="group-member-detail",
    ),
    path("groups/<int:pk>/keys/", GroupKeysView.as_view(), name="group-keys"),
    path("messages/dm/<int:peer_id>/", DMHistoryView.as_view(), name="dm-history"),
    path(
        "messages/group/<int:group_id>/",
        GroupHistoryView.as_view(),
        name="group-history",
    ),
]
