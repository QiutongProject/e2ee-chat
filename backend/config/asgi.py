"""ASGI entry point for Daphne.

Run with::

    daphne -b 127.0.0.1 -p 8000 config.asgi:application

Nginx reverse proxy (REQUIRED)
------------------------------
WebSocket authentication uses the ``Sec-WebSocket-Protocol`` header, i.e. the
browser sends ``["chat.jwt.v1", "<jwt>"]``.  The header must survive the proxy
hop or every connection is treated as anonymous; there is no fallback.

    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      close;
    }

    server {
        listen 443 ssl;
        server_name chat.example.com;

        location /ws/ {
            proxy_pass http://127.0.0.1:8000;
            proxy_http_version 1.1;

            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection $connection_upgrade;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;

            # *** REQUIRED ***
            # Without this line scope["subprotocols"] is empty in Daphne and
            # every WebSocket handshake is rejected as unauthenticated (4001).
            proxy_set_header Sec-WebSocket-Protocol $http_sec_websocket_protocol;

            proxy_read_timeout 3600s;
            proxy_send_timeout 3600s;
            proxy_buffering off;
        }

        location /api/ {
            proxy_pass http://127.0.0.1:8000;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
        }
    }

Also make sure the proxy does not strip client-supplied subprotocols.  Nginx
forwards them only with the explicit header above; ``proxy_pass`` alone does
not preserve websocket subprotocol negotiation.
"""
import os

from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

# Initialise Django (app registry, settings, model imports) BEFORE importing
# consumers or URL routers that touch models.
django_asgi_application = get_asgi_application()

from channels.routing import ProtocolTypeRouter, URLRouter  # noqa: E402
from channels.security.websocket import AllowedHostsOriginValidator  # noqa: E402

from chat.routing import websocket_urlpatterns  # noqa: E402
from chat.ws_middleware import JWTAuthMiddleware  # noqa: E402

application = ProtocolTypeRouter(
    {
        "http": django_asgi_application,
        # AllowedHostsOriginValidator checks the handshake Origin host against
        # settings.ALLOWED_HOSTS (validated to be an explicit list, no "*").
        "websocket": AllowedHostsOriginValidator(
            JWTAuthMiddleware(URLRouter(websocket_urlpatterns))
        ),
    }
)
