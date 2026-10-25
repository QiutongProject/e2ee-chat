from __future__ import annotations

import base64

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from chat.models import Friendship, Group, GroupMember, GroupKeyEnvelope, Message

User = get_user_model()

PUBLIC_KEY = base64.b64encode(b"\x04" + b"\x11" * 64).decode()
WRAPPED_KEY = base64.b64encode(b"wrapped-group-key").decode()
IV = base64.b64encode(b"0123456789ab").decode()


def make_user(username: str):
    user = User.objects.create_user(username=username, password="Xk9#mP2vLq7!")
    user.profile.public_key = PUBLIC_KEY
    user.profile.save(update_fields=["public_key", "updated_at"])
    return user


def client_for(user) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


@override_settings(ALLOWED_HOSTS=["testserver", "localhost", "127.0.0.1"])
class GroupKeyAccessTests(TestCase):
    def setUp(self):
        self.owner = make_user("owner_keys")
        self.member = make_user("member_keys")
        self.outsider = make_user("outsider_keys")
        self.group = Group.objects.create(name="keys group", owner=self.owner)
        GroupMember.objects.create(
            group=self.group, user=self.owner, role=GroupMember.Role.OWNER
        )
        GroupMember.objects.create(
            group=self.group, user=self.member, role=GroupMember.Role.MEMBER
        )

    def test_non_member_cannot_fetch_group_envelopes_403(self):
        response = client_for(self.outsider).get(
            f"/api/groups/{self.group.pk}/keys/?epoch=1"
        )

        self.assertEqual(response.status_code, 403)
        self.assertNotEqual(response.status_code, 200)

    def test_unknown_epoch_returns_empty_list_200(self):
        # README states the chosen contract: unknown/out-of-range epochs are
        # HTTP 200 with [] (not 404).
        response = client_for(self.member).get(
            f"/api/groups/{self.group.pk}/keys/?epoch=999"
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_member_id_request_alias_is_rejected_400(self):
        response = client_for(self.owner).post(
            f"/api/groups/{self.group.pk}/keys/",
            {
                "epoch": 1,
                "envelopes": [
                    {"member_id": self.owner.pk, "wrapped_key": WRAPPED_KEY}
                ],
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json(),
            {"detail": "member_id 已移除，请使用 user_id"},
        )

    def test_join_does_not_auto_rotate_manual_rotation_increments_epoch(self):
        newcomer = make_user("newcomer_keys")
        owner_client = client_for(self.owner)

        added = owner_client.post(
            f"/api/groups/{self.group.pk}/members/",
            {"user_id": newcomer.pk},
            format="json",
        )
        self.assertEqual(added.status_code, 201)

        self.group.refresh_from_db()
        # Adding a member must not silently rotate; a stale epoch is the
        # expected state until the owner explicitly rotates.
        self.assertEqual(self.group.current_epoch, 1)

        envelopes = [
            {"user_id": user.pk, "wrapped_key": WRAPPED_KEY}
            for user in (self.owner, self.member, newcomer)
        ]
        rotated = owner_client.post(
            f"/api/groups/{self.group.pk}/keys/",
            {"epoch": 2, "envelopes": envelopes},
            format="json",
        )

        self.assertEqual(rotated.status_code, 201)
        self.assertEqual(rotated.json(), {"epoch": 2, "count": 3})
        self.group.refresh_from_db()
        self.assertEqual(self.group.current_epoch, 2)
        self.assertEqual(
            GroupKeyEnvelope.objects.filter(
                group=self.group, epoch=2
            ).count(),
            3,
        )


@override_settings(ALLOWED_HOSTS=["testserver", "localhost", "127.0.0.1"])
class HistoryCursorTests(TestCase):
    def test_next_is_message_id_and_before_has_no_overlap_or_gap(self):
        alice = make_user("cursor_alice")
        bob = make_user("cursor_bob")
        low, high = sorted((alice.pk, bob.pk))
        Friendship.objects.create(user_a_id=low, user_b_id=high)
        room_id = f"dm:{low}:{high}"

        created_ids = []
        for index in range(5):
            message = Message.objects.create(
                sender=alice,
                room_type=Message.RoomType.DM,
                room_id=room_id,
                ciphertext=f"cipher-{index}".encode(),
                iv=IV,
                epoch=None,
            )
            created_ids.append(message.pk)

        client = client_for(alice)
        path = f"/api/messages/dm/{bob.pk}/?limit=2"

        first = client.get(path)
        self.assertEqual(first.status_code, 200)
        first_body = first.json()
        first_ids = [row["id"] for row in first_body["results"]]
        self.assertEqual(first_ids, created_ids[-2:])
        self.assertIsInstance(first_body["next"], int)
        self.assertEqual(first_body["next"], first_ids[0])
        self.assertTrue(first_body["has_more"])

        second = client.get(f"{path}&before={first_body['next']}")
        second_body = second.json()
        second_ids = [row["id"] for row in second_body["results"]]
        self.assertEqual(second_ids, created_ids[1:3])
        self.assertEqual(second_body["next"], second_ids[0])
        self.assertTrue(second_body["has_more"])

        third = client.get(f"{path}&before={second_body['next']}")
        third_body = third.json()
        third_ids = [row["id"] for row in third_body["results"]]
        self.assertEqual(third_ids, created_ids[:1])
        self.assertIsNone(third_body["next"])
        self.assertFalse(third_body["has_more"])

        combined = third_ids + second_ids + first_ids
        self.assertEqual(combined, created_ids)
        self.assertEqual(len(combined), len(set(combined)))
