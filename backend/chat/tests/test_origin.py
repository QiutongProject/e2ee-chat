from __future__ import annotations

from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.test import SimpleTestCase, override_settings

from config.asgi import application


async def _handshake(headers):
    communicator = WebsocketCommunicator(
        application,
        "/ws/chat/dm/1/",
        headers=headers,
    )
    connected, close_or_subprotocol = await communicator.connect()
    no_frames = await communicator.receive_nothing(timeout=0.1)
    await communicator.disconnect()
    return connected, close_or_subprotocol, no_frames


@override_settings(ALLOWED_HOSTS=["localhost", "127.0.0.1"])
class OriginRejectionTests(SimpleTestCase):
    def test_missing_origin_is_rejected_without_frames(self):
        connected, close_or_subprotocol, no_frames = async_to_sync(_handshake)([])

        self.assertFalse(connected)
        self.assertNotEqual(close_or_subprotocol, 101)
        self.assertNotEqual(close_or_subprotocol, "chat.jwt.v1")
        self.assertTrue(no_frames)

    def test_foreign_origin_is_rejected_without_frames(self):
        connected, close_or_subprotocol, no_frames = async_to_sync(_handshake)(
            [(b"origin", b"http://evil.example")]
        )

        self.assertFalse(connected)
        self.assertNotEqual(close_or_subprotocol, 101)
        self.assertNotEqual(close_or_subprotocol, "chat.jwt.v1")
        self.assertTrue(no_frames)
