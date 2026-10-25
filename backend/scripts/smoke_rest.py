"""REST smoke test against the real development database.

Run from backend/:  python scripts/smoke_rest.py
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE_DIR))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django  # noqa: E402

django.setup()

from django.contrib.auth import get_user_model  # noqa: E402
from django.test import Client, override_settings  # noqa: E402

User = get_user_model()
PREFIX = f"smoke_rest_{int(time.time())}"
PASSWORD = "Xk9#mP2vLq7!"


def post_json(client: Client, url: str, payload: dict | None = None):
    return client.post(
        url,
        data=json.dumps(payload or {}),
        content_type="application/json",
    )


def assert_status(response, expected: int, label: str) -> dict:
    if response.status_code != expected:
        raise AssertionError(
            f"{label}: expected HTTP {expected}, got {response.status_code}: {response.content[:400]!r}"
        )
    if response.content:
        try:
            return response.json()
        except ValueError:
            return {}
    return {}


@override_settings(ALLOWED_HOSTS=["testserver", "localhost", "127.0.0.1"])
def main() -> None:
    a_name = f"{PREFIX}_a"
    b_name = f"{PREFIX}_b"
    public_key = base64.b64encode(b"\x04" + b"\x11" * 64).decode()

    registered = []
    try:
        anonymous = Client()
        assert_status(anonymous.get("/api/friends/"), 401, "anonymous blocked")

        alice = Client()
        data = assert_status(
            post_json(
                alice,
                "/api/auth/register/",
                {"username": a_name, "password": PASSWORD, "public_key": public_key},
            ),
            201,
            "register A",
        )
        alice_id = data["user"]["id"]
        alice_access = data["access"]
        registered.append(alice_id)
        print("PASS register A, public_key round-trip:", data["user"]["public_key"] == public_key)

        bob = Client()
        data = assert_status(
            post_json(
                bob,
                "/api/auth/register/",
                {"username": b_name, "password": PASSWORD},
            ),
            201,
            "register B",
        )
        bob_id = data["user"]["id"]
        bob_access = data["access"]
        bob_refresh = data["refresh"]
        registered.append(bob_id)
        print("PASS register B")

        alice_auth = Client(HTTP_AUTHORIZATION=f"Bearer {alice_access}")
        bob_auth = Client(HTTP_AUTHORIZATION=f"Bearer {bob_access}")

        login = assert_status(
            post_json(
                Client(),
                "/api/auth/token/",
                {"username": a_name, "password": PASSWORD},
            ),
            200,
            "login",
        )
        print("PASS login returns user:", login["user"]["id"] == alice_id)

        profile = assert_status(alice_auth.get("/api/profile/"), 200, "profile get")
        print("PASS profile public_key:", profile["public_key"] == public_key)

        patch_response = alice_auth.patch(
            "/api/profile/",
            data=json.dumps({"public_key": profile["public_key"]}),
            content_type="application/json",
        )
        assert_status(patch_response, 405, "removed profile PATCH")
        print("PASS PATCH /api/profile/ removed (405)")

        canonical_response = alice_auth.put(
            "/api/chat/me/public-key/",
            data=json.dumps({"public_key": public_key}),
            content_type="application/json",
        )
        canonical = assert_status(canonical_response, 200, "public key PUT")
        if "Deprecation" in canonical_response.headers:
            raise AssertionError("canonical PUT must not be marked deprecated")
        print("PASS canonical PUT /api/chat/me/public-key/:", canonical["public_key"] == public_key)

        request = assert_status(
            post_json(alice_auth, "/api/friends/requests/", {"to_user_id": bob_id}),
            201,
            "friend request",
        )
        request_id = request["id"]
        print("PASS friend request created:", request["status"] == "pending")

        duplicate = post_json(alice_auth, "/api/friends/requests/", {"to_user_id": bob_id})
        assert_status(duplicate, 400, "duplicate friend request rejected")
        print("PASS duplicate friend request rejected")

        accepted = assert_status(
            post_json(bob_auth, f"/api/friends/requests/{request_id}/accept/"),
            200,
            "friend request accept",
        )
        print("PASS friend request accepted:", accepted["status"] == "accepted")

        friends = assert_status(alice_auth.get("/api/friends/"), 200, "friend list")
        if [item["user"]["id"] for item in friends] != [bob_id]:
            raise AssertionError(f"unexpected friend list: {friends}")
        print("PASS friend list contains B")

        group = assert_status(
            post_json(
                alice_auth,
                "/api/groups/",
                {"name": "smoke group", "member_ids": [bob_id]},
            ),
            201,
            "group create",
        )
        group_id = group["id"]
        print("PASS group created:", group_id, "epoch", group["current_epoch"])

        detail = assert_status(alice_auth.get(f"/api/groups/{group_id}/"), 200, "group detail")
        member_ids = sorted(member["user"]["id"] for member in detail["members"])
        if member_ids != sorted([alice_id, bob_id]):
            raise AssertionError(f"unexpected members: {detail['members']}")
        print("PASS group detail members:", member_ids)

        role_changed = assert_status(
            alice_auth.patch(
                f"/api/groups/{group_id}/members/{bob_id}/",
                data=json.dumps({"role": "admin"}),
                content_type="application/json",
            ),
            200,
            "role change",
        )
        print("PASS role change to admin:", role_changed["role"] == "admin")

        wrapped = base64.b64encode(b"wrapped-epoch-key" * 4).decode()
        keys = assert_status(
            post_json(
                alice_auth,
                f"/api/groups/{group_id}/keys/",
                {
                    "epoch": 1,
                    "envelopes": [
                        {"user_id": alice_id, "wrapped_key": wrapped},
                        {"user_id": bob_id, "wrapped_key": wrapped},
                    ],
                },
            ),
            201,
            "upload keys",
        )
        print("PASS group keys uploaded with canonical user_id:", keys)

        legacy_keys = assert_status(
            post_json(
                alice_auth,
                f"/api/groups/{group_id}/keys/",
                {
                    "epoch": 1,
                    "envelopes": [
                        {"member_id": alice_id, "wrapped_key": wrapped},
                        {"member_id": bob_id, "wrapped_key": wrapped},
                    ],
                },
            ),
            400,
            "upload keys with removed member_id",
        )
        if legacy_keys.get("detail") != "member_id 已移除，请使用 user_id":
            raise AssertionError(f"unexpected member_id error: {legacy_keys}")
        print("PASS member_id request alias removed with precise detail")

        bob_keys = assert_status(
            bob_auth.get(f"/api/groups/{group_id}/keys/?epoch=1"), 200, "fetch own key"
        )
        if len(bob_keys) != 1 or bob_keys[0]["member_id"] != bob_id:
            raise AssertionError(f"unexpected envelope response: {bob_keys}")
        print("PASS member can only fetch own envelope")

        history = assert_status(
            alice_auth.get(f"/api/messages/dm/{bob_id}/"), 200, "dm history"
        )
        if "next" not in history:
            raise AssertionError(f"history response missing next cursor: {history}")
        print("PASS dm history:", history["room_id"], "empty=", not history["results"], "next=", history["next"])

        denied = bob_auth.get(f"/api/messages/group/{group_id}/")
        assert_status(denied, 200, "member can read group history")

        outsider = Client()
        data = assert_status(
            post_json(
                outsider,
                "/api/auth/register/",
                {"username": f"{PREFIX}_c", "password": PASSWORD},
            ),
            201,
            "register C",
        )
        outsider_id = data["user"]["id"]
        registered.append(outsider_id)
        outsider_auth = Client(HTTP_AUTHORIZATION=f"Bearer {data['access']}")
        assert_status(
            outsider_auth.get(f"/api/groups/{group_id}/"),
            403,
            "outsider cannot read group",
        )
        assert_status(
            outsider_auth.get(f"/api/messages/dm/{alice_id}/"),
            403,
            "non-friend cannot read DM",
        )
        print("PASS outsider blocked from group and DM")

        refreshed = assert_status(
            post_json(Client(), "/api/auth/token/refresh/", {"refresh": data["refresh"]}),
            200,
            "refresh token",
        )
        print("PASS refresh token rotation:", "access" in refreshed)

        assert_status(
            alice_auth.delete(f"/api/groups/{group_id}/members/{bob_id}/"),
            204,
            "remove member",
        )
        after = assert_status(
            alice_auth.get(f"/api/groups/{group_id}/"), 200, "group detail after removal"
        )
        if [member["user"]["id"] for member in after["members"]] != [alice_id]:
            raise AssertionError(f"member not removed: {after['members']}")
        print("PASS member removal")

        logout = bob_auth.post(
            "/api/auth/logout/",
            data=json.dumps({"refresh": bob_refresh}),
            content_type="application/json",
        )
        assert_status(logout, 204, "logout")
        blacklisted = post_json(
            Client(), "/api/auth/token/refresh/", {"refresh": bob_refresh}
        )
        assert_status(blacklisted, 401, "blacklisted refresh rejected")
        print("PASS logout blacklists refresh token")

        print("\nREST SMOKE OK")
    finally:
        User.objects.filter(username__startswith=PREFIX).delete()
        print("cleanup: removed test users")


if __name__ == "__main__":
    main()
