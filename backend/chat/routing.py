from django.urls import path

from .consumers import DMChatConsumer, GroupChatConsumer

websocket_urlpatterns = [
    path("ws/chat/dm/<int:peer_id>/", DMChatConsumer.as_asgi()),
    path("ws/chat/group/<int:group_id>/", GroupChatConsumer.as_asgi()),
]
