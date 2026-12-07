#!/usr/bin/python3
"""copper-view viewer: noVNC plus one-click Connect, on the box's tailnet IP only.

Replaces a bare `websockify --web /usr/share/novnc ...` and keeps everything it did:
it serves noVNC, accepts WebSockets only from its own page (Origin allowlist) and
proxies them to Xvnc's mode-600 unix socket.

What it adds is Connect. The devboxes app (https://devboxes.apps.exowatt.com) signs a
short-lived token for its owner's own box and opens `/connect#t=<token>`. This server
checks the token against the app's Ed25519 public key (pinned in --key-file, fetched
from --key-url), its hostname binding, its expiry and that it is used once, and gives
the page a session ticket. A WebSocket that carries a valid ticket gets security type
None from this proxy, which answers Xvnc's VncAuth itself from --password-file. The
password never leaves the box (except `POST /password`, below) and nobody types it.

A WebSocket without a ticket is passed straight through, so `vnc.html` with the
password still works; a bad ticket is refused. `POST /password` (ticket + Origin) returns the
VNC password for the page's "Copy VNC password" button (macOS Screen Sharing needs it once).

Never logs a token, ticket or password. Stdlib + Ubuntu's websockify and
python3-cryptography. Recipe: docs/copper-view.md.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.request
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers import Cipher, modes

try:  # cryptography >= 43 moved DES out of the main namespace
    from cryptography.hazmat.decrepit.ciphers.algorithms import TripleDES
except ImportError:  # pragma: no cover - Ubuntu 24.04 ships 41
    from cryptography.hazmat.primitives.ciphers.algorithms import TripleDES

from websockify.websocketproxy import ProxyRequestHandler

TOKEN_PREFIX = "dvs1"
TOKEN_MAX_TTL_S = 600
TICKET_TTL_S = 12 * 3600
KEY_REFETCH_S = 60
MAX_BODY = 8192
HTTP_TIMEOUT_S = 20
REDACT = re.compile(r"(ticket=)[^&\s'\"]+")
PAGES = {"/": "connect.html", "/connect": "connect.html", "/connect.js": "connect.js"}


def b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def vnc_response(password: bytes, challenge: bytes) -> bytes:
    """VncAuth: DES-encrypt the 16-byte challenge with the password (8 bytes, padded),
    each key byte bit-reversed (RFB 6.2.2). 3DES with K|K|K is single DES."""
    key = bytes(int(f"{b:08b}"[::-1], 2) for b in password[:8].ljust(8, b"\0"))
    enc = Cipher(TripleDES(key * 3), modes.ECB()).encryptor()
    return enc.update(challenge) + enc.finalize()


class Tokens:
    """Connect tokens (from the app) and session tickets (handed to the page)."""

    def __init__(
        self, key_file: str, key_url: str, hostname: str, used_file: str = "", box_id: str = ""
    ) -> None:
        self.key_file, self.key_url, self.hostname = key_file, key_url, hostname
        self.box_id = box_id  # the instance tag devbox:id; "" = unknown, check the hostname
        self.lock = threading.Lock()
        self.fetch_lock = threading.Lock()
        # Consumed nonces survive a restart (a token stays single use until it expires).
        self.used_file = used_file
        self.used: dict[str, float] = self._load_used()  # token nonce -> exp
        self.tickets: dict[str, float] = {}  # ticket -> expiry
        self.fetched_at = 0.0

    def _load_used(self) -> dict[str, float]:
        try:
            with open(self.used_file) as f:
                return {str(n): float(e) for n, e in json.load(f).items()}
        except (OSError, ValueError, AttributeError):
            return {}

    def _save_used(self) -> None:
        if not self.used_file:
            return
        tmp = self.used_file + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(self.used, f)
        os.replace(tmp, self.used_file)

    def _key(self, refetch: bool = False) -> Ed25519PublicKey | None:
        if refetch or not os.path.exists(self.key_file):
            self._fetch_key()
        try:
            with open(self.key_file) as f:
                kind, b64 = f.read().split()
            if kind != "ed25519":
                return None
            return Ed25519PublicKey.from_public_bytes(base64.b64decode(b64))
        except (OSError, ValueError):
            return None

    def _fetch_key(self) -> None:
        # One fetch at a time; a request that waited rereads the key the fetch installed.
        with self.fetch_lock:
            self._fetch_key_locked()

    def _fetch_key_locked(self) -> None:
        if not self.key_url or time.time() - self.fetched_at < KEY_REFETCH_S:
            return
        self.fetched_at = time.time()
        try:
            with urllib.request.urlopen(self.key_url, timeout=5) as r:
                line = r.read(512).decode().strip()
            kind, b64 = line.split()
            Ed25519PublicKey.from_public_bytes(base64.b64decode(b64))  # validate
            if kind != "ed25519":
                return
        except Exception as exc:  # noqa: BLE001 - keep the pinned key
            log(f"public key fetch failed: {type(exc).__name__}")
            return
        tmp = self.key_file + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(line + "\n")
        os.replace(tmp, self.key_file)
        log("public key updated from the app")

    def redeem(self, token: str) -> tuple[str | None, str]:
        """Token -> (ticket, "") or (None, reason)."""
        parts = token.split(".")
        if len(parts) != 3 or parts[0] != TOKEN_PREFIX:
            return None, "malformed token"
        try:
            signed, sig = f"{parts[0]}.{parts[1]}".encode(), b64url_decode(parts[2])
        except ValueError:
            return None, "malformed token"
        ok = False
        for refetch in (False, True):
            key = self._key(refetch)
            if key is None:
                continue
            try:
                key.verify(sig, signed)
                ok = True
                break
            except InvalidSignature:
                continue
        if not ok:
            return None, "token signature does not verify"
        try:
            p = json.loads(b64url_decode(parts[1]))
            host, exp, nonce = str(p["h"]), float(p["exp"]), str(p["n"])
            aud = str(p.get("aud") or "")
        except (ValueError, KeyError, TypeError, AttributeError):
            return None, "malformed token"
        now = time.time()
        if (aud != self.box_id) if self.box_id else (host != self.hostname):
            return None, "token is for another box"
        if exp < now:
            return None, "token expired; click Connect again"
        if exp > now + TOKEN_MAX_TTL_S:
            return None, "token lives too long"
        with self.lock:
            self.used = {n: e for n, e in self.used.items() if e >= now}
            self.tickets = {t: e for t, e in self.tickets.items() if e >= now}
            if nonce in self.used:
                return None, "token already used; click Connect again"
            self.used[nonce] = exp
            try:
                self._save_used()
            except OSError as exc:
                del self.used[nonce]  # not recorded, so not spent: the link can be retried
                log(f"could not record a used token: {exc}")
                return None, "the box couldn't record the token (disk full?); try again"
            ticket = secrets.token_urlsafe(24)
            self.tickets[ticket] = now + TICKET_TTL_S
        return ticket, ""

    def valid_ticket(self, ticket: str) -> bool:
        with self.lock:
            exp = self.tickets.get(ticket)
            return exp is not None and exp >= time.time()


def imds_box_id() -> str:
    """This instance's ``devbox:id`` tag (devboxes boxes), or "" anywhere else."""
    base = "http://169.254.169.254/latest/"
    try:
        req = urllib.request.Request(base + "api/token", method="PUT",
                                     headers={"X-aws-ec2-metadata-token-ttl-seconds": "60"})  # fmt: skip
        tok = urllib.request.urlopen(req, timeout=2).read().decode()
        req = urllib.request.Request(base + "meta-data/tags/instance/devbox:id",
                                     headers={"X-aws-ec2-metadata-token": tok})  # fmt: skip
        return urllib.request.urlopen(req, timeout=2).read().decode().strip()
    except Exception:  # noqa: BLE001 - not an EC2 devbox, or tags not exposed
        return ""


def log(msg: str) -> None:
    print("copper-view-connect: " + REDACT.sub(r"\1…", msg), file=sys.stderr, flush=True)


class Handler(ProxyRequestHandler):
    server: Server

    # ------------------------------------------------------------------ logging
    def log_message(self, format: str, *args: object) -> None:
        log(f"{self.client_address[0]} {format % args}")

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        pass  # the request line can carry a ticket

    # ------------------------------------------------------------------ helpers
    def _origin_ok(self) -> bool:
        return self.headers.get("Origin", "") in self.server.origins

    def _json(self, code: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            return {}
        try:
            v = json.loads(self.rfile.read(n))
        except ValueError:
            return {}
        return v if isinstance(v, dict) else {}

    def _bearer(self) -> str:
        auth = self.headers.get("Authorization", "")
        return auth[7:].strip() if auth.startswith("Bearer ") else ""

    def setup(self) -> None:
        super().setup()
        # A stalled HTTP request can't hold a thread forever; cleared for VNC sessions.
        self.connection.settimeout(HTTP_TIMEOUT_S)

    def end_headers(self) -> None:
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    # ------------------------------------------------------------------ HTTP
    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path in self.server.pages:
            ctype, data = self.server.pages[path]
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; "
                "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
            )
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if not self._origin_ok():
            self._json(403, {"error": "wrong origin"})
            return
        if path == "/session" and self.server.no_connect:
            self._json(403, {"error": "one-click Connect is off on this box (COPPER_VIEW_APP=)"})
            return
        if path == "/session":
            body = self._body()
            if "ticket" in body:  # the page checking its ticket before a reconnect
                ok = self.server.tokens.valid_ticket(str(body["ticket"]))
                self._json(200 if ok else 401, {} if ok else {"error": "session expired"})
                return
            token = str(body.get("token") or "")
            ticket, why = self.server.tokens.redeem(token)
            if ticket is None:
                log(f"connect refused: {why}")
                self._json(401, {"error": why})
                return
            log("connect: token accepted")
            self._json(200, {"ticket": ticket, "expires_in": TICKET_TTL_S})
            return
        if path == "/password":
            if not self.server.tokens.valid_ticket(self._bearer()):
                self._json(401, {"error": "session expired; click Connect again"})
                return
            try:
                with open(self.server.password_file) as f:
                    pw = f.read().strip()[:8]
            except OSError:
                self._json(500, {"error": "no VNC password on the box"})
                return
            self._json(200, {"password": pw})
            return
        self._json(404, {"error": "not found"})

    # ------------------------------------------------------------------ WebSocket
    def handle_upgrade(self) -> None:
        if not self._origin_ok():
            log(f"websocket refused: origin {self.headers.get('Origin', '')!r}")
            self.send_error(403, "Invalid Origin")
            return
        ticket = parse_qs(urlsplit(self.path).query).get("ticket", [""])[0]
        if ticket and not self.server.tokens.valid_ticket(ticket):
            self.send_error(403, "Session expired")
            return
        self.inject = bool(ticket)
        self.connection.settimeout(None)  # an open screen can sit idle for hours
        super().handle_upgrade()

    def validate_connection(self) -> None:
        pass  # Origin and ticket are checked in handle_upgrade

    def auth_connection(self) -> None:
        pass

    def new_websocket_client(self) -> None:
        tsock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            tsock.connect(self.server.unix_target)
        except OSError as exc:
            log(f"Xvnc socket: {exc}")
            raise self.CClose(1011, "Failed to connect to downstream server") from exc
        try:
            if self.inject:
                rest = self._login(tsock)
                if rest:
                    tsock.sendall(rest)
            self.do_proxy(tsock)
        finally:
            try:
                tsock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            tsock.close()

    def _login(self, tsock: socket.socket) -> bytes:
        """RFB 3.8 handshake: offer the browser security type None, answer Xvnc's
        VncAuth ourselves. Returns client bytes read past the handshake."""
        cbuf = b""

        def t_read(n: int) -> bytes:
            out = b""
            while len(out) < n:
                chunk = tsock.recv(n - len(out))
                if not chunk:
                    raise self.CClose(1011, "VNC server closed")
                out += chunk
            return out

        def c_read(n: int) -> bytes:
            nonlocal cbuf
            while len(cbuf) < n:
                msg = self.request.recvmsg()
                if msg is None:
                    raise self.CClose(1000, "client closed")
                cbuf += msg
            out, cbuf = cbuf[:n], cbuf[n:]
            return out

        def c_send(data: bytes) -> None:
            self.request.sendmsg(data)

        version = t_read(12)
        if not version.startswith(b"RFB 003."):
            raise self.CClose(1011, "not a VNC server")
        c_send(b"RFB 003.008\n")
        if c_read(12) != b"RFB 003.008\n":
            raise self.CClose(1002, "viewer must speak RFB 3.8")
        tsock.sendall(b"RFB 003.008\n")
        n = t_read(1)[0]
        types = t_read(n) if n else b""
        if 2 not in types:
            raise self.CClose(1011, "VNC server does not offer VncAuth")
        c_send(b"\x01\x01")  # one security type: None
        if c_read(1) != b"\x01":
            raise self.CClose(1002, "viewer did not pick None")
        tsock.sendall(b"\x02")
        try:
            with open(self.server.password_file, "rb") as f:
                pw = f.read().strip()
        except OSError as exc:
            raise self.CClose(1011, "no VNC password on the box") from exc
        tsock.sendall(vnc_response(pw, t_read(16)))
        result = t_read(4)
        if result != b"\0\0\0\0":
            reason = t_read(int.from_bytes(t_read(4), "big"))
            log("Xvnc refused the stored password")
            c_send(b"\0\0\0\x01" + len(reason).to_bytes(4, "big") + reason)
            raise self.CClose(1011, "VNC login failed")
        c_send(b"\0\0\0\0")
        log("viewer logged in (Connect)")
        return cbuf


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Attributes the websockify request handler reads.
    only_upgrade = False
    verbose = False
    record = ""
    run_once = False
    handler_id = 0
    file_only = True
    traffic = False
    web_auth = False
    host_token = False
    heartbeat = None
    wrap_cmd = None
    ssl_target = None
    target_host = None
    target_port = None
    token_plugin = None
    auth_plugin = None

    def __init__(self, addr: tuple[str, int], args: argparse.Namespace) -> None:
        self.unix_target = args.unix_target
        self.password_file = args.password_file
        self.origins = set(args.origins.split())
        self.no_connect = args.no_connect
        used = os.path.join(os.path.dirname(os.path.abspath(args.key_file)), "connect-used.json")
        box_id = args.box_id if args.box_id is not None else imds_box_id()
        self.tokens = Tokens(args.key_file, args.key_url, args.hostname or socket.gethostname(), used, box_id)
        here = os.path.dirname(os.path.abspath(__file__))
        self.pages = {}
        for url, name in PAGES.items():
            ctype = "text/javascript" if name.endswith(".js") else "text/html; charset=utf-8"
            with open(os.path.join(here, name), "rb") as f:
                self.pages[url] = (ctype, f.read())
        super().__init__(addr, Handler)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("listen", help="IP:PORT (the tailnet IP, never 0.0.0.0)")
    ap.add_argument("--web", default="/usr/share/novnc")
    ap.add_argument("--unix-target", required=True)
    ap.add_argument("--origins", required=True, help="space-separated allowed Origins")
    ap.add_argument("--password-file", required=True)
    ap.add_argument("--key-file", required=True)
    ap.add_argument("--key-url", default="")
    ap.add_argument("--hostname", default="", help="(tests) the box's hostname")
    ap.add_argument("--box-id", default=None, help="(tests) devbox:id; default: read from IMDS")
    ap.add_argument("--no-connect", action="store_true", help="password prompt only")
    args = ap.parse_args()
    host, _, port = args.listen.rpartition(":")
    if host in ("", "0.0.0.0", "::", "*"):
        sys.exit("copper-view-connect: refusing to listen on all interfaces")
    os.chdir(args.web)
    srv = Server((host, int(port)), args)
    if not args.no_connect:
        srv.tokens._key()  # fetch + pin the app key at start when missing
    log(f"listening on {host}:{port}; tokens bound to " + (f"box {srv.tokens.box_id}" if srv.tokens.box_id else f"hostname {srv.tokens.hostname}"))
    srv.serve_forever()


if __name__ == "__main__":
    main()
