"""Live check against a running Daphne server on 127.0.0.1:8000.

Uses a tiny stdlib WebSocket client so no extra dependency is required.
Verifies: HTTP auth gate, real 101 upgrade, Sec-WebSocket-Protocol echo,
anonymous close 4001, authenticated group message round-trip.
"""
from __future__ import annotations

import base64
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE_DIR))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django  # noqa: E402

django.setup()

from django.contrib.auth import get_user_model  # noqa: E402
from rest_framework_simplejwt.tokens import AccessToken  # noqa: E402

from chat.models import Group, GroupMember  # noqa: E402

User = get_user_model()
PREFIX = f"live_{int(time.time())}"
HOST, PORT = "127.0.0.1", 8000


class RawWebSocket:
    def __init__(self, path: str, token: str | None = None):
        self.sock = socket.create_connection((HOST, PORT), timeout=5)
        self.buffer = b""
        key = base64.b64encode(os.urandom(16)).decode()
        protocols = "chat.jwt.v1" + (f", {token}" if token else "")
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {HOST}:{PORT}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Sec-WebSocket-Protocol: {protocols}\r\n"
            "Origin: http://localhost\r\n"
            "\r\n"
        )
        self.sock.sendall(request.encode("latin-1"))
        raw = self._read_until(b"\r\n\r\n").decode("latin-1")
        lines = raw.split("\r\n")
        self.status = int(lines[0].split()[1])
        self.headers = {}
        for line in lines[1:]:
            if ":" in line:
                name, value = line.split(":", 1)
                self.headers[name.strip().lower()] = value.strip()

    def _read_until(self, marker: bytes) -> bytes:
        while marker not in self.buffer:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("connection closed during handshake")
            self.buffer += chunk
        head, self.buffer = self.buffer.split(marker, 1)
        return head

    def _recv_exact(self, size: int) -> bytes:
        while len(self.buffer) < size:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("connection closed")
            self.buffer += chunk
        data, self.buffer = self.buffer[:size], self.buffer[size:]
        return data

    def recv_frame(self):
        first, second = self._recv_exact(2)
        opcode = first & 0x0F
        masked = bool(second & 0x80)
        length = second & 0x7F
        if length == 126:
            length = int.from_bytes(self._recv_exact(2), "big")
        elif length == 127:
            length = int.from_bytes(self._recv_exact(8), "big")
        mask = self._recv_exact(4) if masked else None
        payload = self._recv_exact(length)
        if mask:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        return opcode, payload

    def send_frame(self, opcode: int, payload: bytes) -> None:
        length = len(payload)
        header = bytes([0x80 | opcode])
        if length < 126:
            header += bytes([0x80 | length])
        elif length < 65536:
            header += bytes([0x80 | 126]) + length.to_bytes(2, "big")
        else:
            header += bytes([0x80 | 127]) + length.to_bytes(8, "big")
        mask = os.urandom(4)
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def send_json(self, payload: dict) -> None:
        self.send_frame(0x1, json.dumps(payload).encode())

    def recv_json(self, timeout: float = 5) -> dict:
        self.sock.settimeout(timeout)
        while True:
            opcode, payload = self.recv_frame()
            if opcode == 0x1:
                return json.loads(payload)
            if opcode == 0x8:
                raise ConnectionError(f"closed: {int.from_bytes(payload[:2], 'big')}")
            if opcode == 0x9:
                self.send_frame(0xA, payload)

    def recv_close(self, timeout: float = 5) -> int:
        self.sock.settimeout(timeout)
        while True:
            opcode, payload = self.recv_frame()
            if opcode == 0x8:
                return int.from_bytes(payload[:2], "big")

    def send_close(self, code: int = 1000) -> None:
        self.send_frame(0x8, code.to_bytes(2, "big"))

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


def http_status(url: str) -> int:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as exc:
        return exc.code


def main() -> None:
    user = User.objects.create_user(username=f"{PREFIX}_u", password="Xk9#mP2vLq7!")
    group = Group.objects.create(name="live group", owner=user)
    GroupMember.objects.create(group=group, user=user, role=GroupMember.Role.OWNER)
    token = str(AccessToken.for_user(user))
    ciphertext = base64.b64encode(b"live-ciphertext").decode()
    iv = base64.b64encode(b"0123456789ab").decode()

    try:
        status = http_status(f"http://{HOST}:{PORT}/api/friends/")
        assert status == 401, status
        print("PASS live HTTP requires authentication (401)")

        ws = RawWebSocket(f"/ws/chat/group/{group.pk}/", token)
        assert ws.status == 101, ws.status
        assert ws.headers.get("sec-websocket-protocol") == "chat.jwt.v1", ws.headers
        print("PASS real 101 upgrade + Sec-WebSocket-Protocol echo")

        ready = ws.recv_json()
        assert ready["type"] == "chat.ready" and ready["epoch"] == 1, ready
        ws.send_json(
            {"type": "chat.send", "ciphertext": ciphertext, "iv": iv, "epoch": 1}
        )
        frame = ws.recv_json()
        assert frame["type"] == "chat.message", frame
        assert frame["sender_id"] == user.pk and frame["ciphertext"] == ciphertext
        print("PASS live encrypted message round-trip")
        ws.send_close(1000)
        ws.close()

        anonymous = RawWebSocket(f"/ws/chat/group/{group.pk}/", None)
        assert anonymous.status == 101
        assert anonymous.headers.get("sec-websocket-protocol") == "chat.jwt.v1"
        code = anonymous.recv_close()
        assert code == 4001, code
        print("PASS live anonymous close code 4001")
        anonymous.close()

        print("\nLIVE CHECK OK")
    finally:
        User.objects.filter(username__startswith=PREFIX).delete()
        print("cleanup: removed live test user")


if __name__ == "__main__":
    main()
