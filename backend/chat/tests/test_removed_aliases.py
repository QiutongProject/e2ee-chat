from __future__ import annotations

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

User = get_user_model()


@override_settings(ALLOWED_HOSTS=["testserver", "localhost", "127.0.0.1"])
class RemovedProfilePatchTests(TestCase):
    def test_patch_profile_returns_405(self):
        user = User.objects.create_user(
            username="removed_patch_user",
            password="Xk9#mP2vLq7!",
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")

        response = client.patch(
            "/api/profile/",
            {"public_key": ""},
            format="json",
        )

        self.assertEqual(response.status_code, 405)
        self.assertEqual(
            User.objects.get(pk=user.pk).profile.public_key,
            "",
        )
