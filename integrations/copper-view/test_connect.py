"""Tests for connect.py (the copper-view browser viewer). Stdlib + the box's packages:

    python3 -m unittest integrations/copper-view/test_connect.py

A fake Xvnc on a unix socket checks the VncAuth response; the proxy must log a
ticketed viewer in with security type None, pass an unticketed one straight through,
and refuse wrong Origins, bad tickets and bad tokens. Checked live against TigerVNC
Xvnc on devbox-tchild on 2026-12-07 as well (ServerInit received).
"""

from __future__ import annotations

import base64
import json
import os
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from argparse import Namespace

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import connect  # noqa: E402

PASSWORD = b"s3cretPw"
HOST = "devbox-test"


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def fake_xvnc(path: str) -> None:
    """Accept connections forever; RFB 3.8 with VncAuth, then a tiny ServerInit."""
    srv = socket.socket(socket.AF_UNIX)
    srv.bind(path)
    srv.listen()

    def one(c: socket.socket) -> None:
        def rd(n: int) -> bytes:
            out = b""
            while len(out) < n:
                chunk = c.recv(n - len(out))
                if not chunk:
                    raise ConnectionError
                out += chunk
            return out

        try:
            c.sendall(b"RFB 003.008\n")
            rd(12)
            c.sendall(b"\x01\x02")
            rd(1)
            challenge = os.urandom(16)
            c.sendall(challenge)
            ok = rd(16) == connect.vnc_response(PASSWORD, challenge)
            if not ok:
                c.sendall(b"\0\0\0\x01" + struct.pack(">I", 3) + b"bad")
                return
            c.sendall(b"\0\0\0\0")
            rd(1)  # ClientInit
            name = b"fake"
            c.sendall(struct.pack(">HH", 640, 480) + b"\0" * 16 + struct.pack(">I", len(name)) + name)
            time.sleep(0.2)
        except ConnectionError:
            pass
        finally:
            c.close()

    while True:
        conn, _ = srv.accept()
        threading.Thread(target=one, args=(conn,), daemon=True).start()


class VncAuthVector(unittest.TestCase):
    def test_matches_novnc(self) -> None:
        # Computed with noVNC's own DES (core/des.js, RFB.genDES), not with connect.py.
        challenge = bytes(i * 17 % 256 for i in range(16))
        self.assertEqual(connect.vnc_response(PASSWORD, challenge).hex(), "37b5c59bf60f19c9c9a6dc03010e473d")


class WS:
    """Minimal masked WebSocket client (binary frames)."""

    def __init__(self, port: int, path: str, origin: str) -> None:
        self.s = socket.create_connection(("127.0.0.1", port), timeout=5)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall(
            (
                f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                f"Sec-WebSocket-Protocol: binary\r\nOrigin: {origin}\r\n\r\n"
            ).encode()
        )
        resp = b""
        while b"\r\n\r\n" not in resp:
            ch = self.s.recv(1)
            if not ch:
                break
            resp += ch
        self.status = resp.split(b"\r\n")[0].decode()
        self.buf = b""

    def send(self, data: bytes) -> None:
        mask = os.urandom(4)
        self.s.sendall(
            bytes([0x82, 0x80 | len(data)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        )

    def _raw(self, n: int) -> bytes:
        out = b""
        while len(out) < n:
            ch = self.s.recv(n - len(out))
            if not ch:
                raise ConnectionError("closed")
            out += ch
        return out

    def read(self, n: int) -> bytes:
        while len(self.buf) < n:
            b0, b1 = self._raw(2)
            ln = b1 & 0x7F
            if ln == 126:
                ln = struct.unpack(">H", self._raw(2))[0]
            data = self._raw(ln)
            if b0 & 0x0F == 8:
                raise ConnectionError(f"ws close {data!r}")
            self.buf += data
        out, self.buf = self.buf[:n], self.buf[n:]
        return out


class ConnectTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.mkdtemp()
        sock = os.path.join(cls.tmp, "rfb.sock")
        threading.Thread(target=fake_xvnc, args=(sock,), daemon=True).start()
        for _ in range(50):
            if os.path.exists(sock):
                break
            time.sleep(0.02)
        pw = os.path.join(cls.tmp, "vncpasswd.txt")
        with open(pw, "wb") as f:
            f.write(PASSWORD + b"\n")
        cls.key = Ed25519PrivateKey.generate()
        pub = cls.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        keyfile = os.path.join(cls.tmp, "app-key.pub")
        with open(keyfile, "w") as f:
            f.write(f"ed25519 {base64.b64encode(pub).decode()}\n")
        cls.port = 0
        args = Namespace(unix_target=sock, password_file=pw, origins="http://origin.test:6080",
                         key_file=keyfile, key_url="", hostname=HOST, no_connect=False, box_id="box-1")  # fmt: skip
        cls.srv = connect.Server(("127.0.0.1", 0), args)
        cls.port = cls.srv.server_address[1]
        cls.origin = "http://origin.test:6080"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.srv.shutdown()

    def token(
        self, host: str = HOST, ttl: int = 120, key: Ed25519PrivateKey | None = None, aud: str = "box-1"
    ) -> str:
        p = {"h": host, "aud": aud, "exp": int(time.time()) + ttl,
             "n": os.urandom(12).hex()}  # fmt: skip
        body = "dvs1." + b64u(json.dumps(p).encode())
        return body + "." + b64u((key or self.key).sign(body.encode()))

    def post(self, path: str, body: dict, origin: str | None = None, bearer: str = "") -> tuple[int, dict]:
        headers = {"Content-Type": "application/json", "Origin": origin or self.origin}
        if bearer:
            headers["Authorization"] = f"Bearer {bearer}"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}",
                                     data=json.dumps(body).encode(), headers=headers)  # fmt: skip
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def ticket(self) -> str:
        code, body = self.post("/session", {"token": self.token()})
        self.assertEqual(code, 200, body)
        return body["ticket"]

    def test_token_rules(self) -> None:
        tok = self.token()
        self.assertEqual(self.post("/session", {"token": tok})[0], 200)
        self.assertIn("already used", self.post("/session", {"token": tok})[1]["error"])
        # The box id decides, not the hostname (hostnames can collide across owners).
        self.assertEqual(self.post("/session", {"token": self.token("devbox-x")})[0], 200)
        self.assertIn("another box", self.post("/session", {"token": self.token(aud="box-2")})[1]["error"])
        self.assertIn("expired", self.post("/session", {"token": self.token(ttl=-5)})[1]["error"])
        self.assertIn("too long", self.post("/session", {"token": self.token(ttl=3600)})[1]["error"])
        self.assertIn("malformed", self.post("/session", {"token": tok[:-1]})[1]["error"])
        forged = self.token(key=Ed25519PrivateKey.generate())
        self.assertIn("signature", self.post("/session", {"token": forged})[1]["error"])
        self.assertEqual(self.post("/session", {"token": self.token()}, origin="http://evil")[0], 403)

    def test_ticket_check_and_password(self) -> None:
        t = self.ticket()
        self.assertEqual(self.post("/session", {"ticket": t})[0], 200)
        self.assertEqual(self.post("/session", {"ticket": "nope"})[0], 401)
        self.assertEqual(self.post("/password", {}, bearer="nope")[0], 401)
        self.assertEqual(self.post("/password", {}, origin="http://evil", bearer=t)[0], 403)
        code, body = self.post("/password", {}, bearer=t)
        self.assertEqual((code, body["password"]), (200, PASSWORD.decode()))

    def test_ticketed_viewer_is_logged_in_for_you(self) -> None:
        ws = WS(self.port, f"/websockify?ticket={self.ticket()}", self.origin)
        self.assertIn(" 101 ", ws.status)
        self.assertEqual(ws.read(12), b"RFB 003.008\n")
        ws.send(b"RFB 003.008\n")
        self.assertEqual(ws.read(2), b"\x01\x01")  # only security type None
        ws.send(b"\x01")
        self.assertEqual(ws.read(4), b"\0\0\0\0")
        ws.send(b"\x01")
        init = ws.read(24)
        self.assertEqual(struct.unpack(">HH", init[:4]), (640, 480))
        self.assertEqual(ws.read(4), b"fake")

    def test_untickted_viewer_gets_the_password_prompt(self) -> None:
        ws = WS(self.port, "/websockify", self.origin)
        self.assertEqual(ws.read(12), b"RFB 003.008\n")
        ws.send(b"RFB 003.008\n")
        self.assertEqual(ws.read(2), b"\x01\x02")  # VncAuth straight from Xvnc

    def test_refusals(self) -> None:
        self.assertIn("403", WS(self.port, "/websockify", "http://evil.example").status)
        self.assertIn("403", WS(self.port, "/websockify?ticket=bogus", self.origin).status)

    def test_nonces_survive_a_restart(self) -> None:
        tok = self.token()
        self.assertEqual(self.post("/session", {"token": tok})[0], 200)
        t = self.srv.tokens
        again = connect.Tokens(t.key_file, "", HOST, t.used_file, "box-1")
        self.assertIn("already used", again.redeem(tok)[1])

    def test_connect_off_refuses_tokens(self) -> None:
        self.srv.no_connect = True
        try:
            self.assertEqual(self.post("/session", {"token": self.token()})[0], 403)
        finally:
            self.srv.no_connect = False

    def test_hostname_binding_without_a_box_id(self) -> None:
        t = connect.Tokens(self.srv.tokens.key_file, "", HOST)
        self.assertIsNotNone(t.redeem(self.token())[0])
        self.assertIn("another box", t.redeem(self.token("devbox-x"))[1])

    def test_pages(self) -> None:
        for path in ("/connect", "/connect.js"):
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}") as r:
                self.assertEqual(r.status, 200)
                self.assertIn("default-src 'self'", r.headers["Content-Security-Policy"])
                self.assertEqual(r.headers["Referrer-Policy"], "no-referrer")


if __name__ == "__main__":
    unittest.main()
