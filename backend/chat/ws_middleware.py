"""WebSocket JWT authentication through ``Sec-WebSocket-Protocol``.

The browser opens the socket with::

    new WebSocket(url, ["chat.jwt.v1", "<access-token>"])

Daphne exposes those values as ``scope["subprotocols"]``.  Tokens are NEVER
read from the query string: query strings end up in Nginx access logs,
browser history and CDN logs (OWASP).

This middleware never closes the socket itself.  It records the outcome in
``scope`` and lets the consumer accept (echoing the subprotocol) and then send
a proper WebSocket close code.  Accepting first is essential: closing before
the handshake completes produces an HTTP 403 and the browser never sees the
application close code.
"""
from __future__ import annotations

import logging
from typing import Any
from urllib.parse import parse_qs

import jwt
from channels.db import database_sync_to_async
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.models import AnonymousUser

logger = logging.getLogger(__name__)

WS_SUBPROTOCOL = "chat.jwt.v1"

# RFC 6455 leaves 4000-4999 for application use.
WS_CLOSE_UNAUTHENTICATED = 4001
WS_CLOSE_TOKEN_EXPIRED = 4002
WS_CLOSE_PERMISSION_DENIED = 4003


def extract_subprotocol_token(subprotocols) -> str | None:
    """Return the token immediately following ``chat.jwt.v1``, if any."""
    if not subprotocols:
        return None
    try:
        index = list(subprotocols).index(WS_SUBPROTOCOL)
    except ValueError:
        return None
    if index + 1 >= len(subprotocols):
        return None
    token = str(subprotocols[index + 1]).strip()
    return token or None


def _decode_access_token(token: str) -> dict[str, Any]:
    return jwt.decode(
        token,
        settings.SIMPLE_JWT["SIGNING_KEY"],
        algorithms=[settings.SIMPLE_JWT["ALGORITHM"]],
        options={"require": ["exp", "user_id", "token_type"]},
    )


@database_sync_to_async
def _get_active_user(user_id):
    User = get_user_model()
    try:
        return User.objects.get(pk=user_id, is_active=True)
    except (User.DoesNotExist, TypeError, ValueError):
        return None


class JWTAuthMiddleware:
    """ASGI middleware authenticating the handshake via subprotocol."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        scope = dict(scope)
        scope.setdefault("subprotocols", [])
        scope["user"] = AnonymousUser()
        scope["jwt_payload"] = None
        scope["jwt_exp"] = None
        scope["jwt_error"] = None

        raw_qs = scope.get("query_string") or b""
        if isinstance(raw_qs, str):
            raw_qs = raw_qs.encode("latin-1")
        query = parse_qs(raw_qs.decode("latin-1"))

        if "token" in query or "access_token" in query:
            # Explicitly refuse query-string credentials.  A client that puts
            # the JWT in the URL gets no authentication and no fallback.
            logger.warning(
                "Rejected WebSocket handshake with token in query string: path=%s",
                scope.get("path"),
            )
            scope["jwt_error"] = "query_token_forbidden"
            return await self.inner(scope, receive, send)

        token = extract_subprotocol_token(scope["subprotocols"])
        if not token:
            scope["jwt_error"] = "missing_token"
            return await self.inner(scope, receive, send)

        try:
            payload = _decode_access_token(token)
        except jwt.ExpiredSignatureError:
            scope["jwt_error"] = "expired"
            return await self.inner(scope, receive, send)
        except jwt.InvalidTokenError:
            scope["jwt_error"] = "invalid"
            return await self.inner(scope, receive, send)

        if payload.get("token_type") != "access":
            scope["jwt_error"] = "invalid_token_type"
            return await self.inner(scope, receive, send)

        user = await _get_active_user(payload["user_id"])
        if user is None:
            scope["jwt_error"] = "user_not_found"
            return await self.inner(scope, receive, send)

        scope["user"] = user
        scope["jwt_payload"] = payload
        scope["jwt_exp"] = int(payload["exp"])

        return await self.inner(scope, receive, send)
