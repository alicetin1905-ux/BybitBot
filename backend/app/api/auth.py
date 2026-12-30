"""Signed, HttpOnly session cookie. Two roles: operator (controls) and viewer (read only)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from starlette.requests import HTTPConnection

from app.config import Settings

COOKIE = "cc_session"
CLIENT_HEADER = "command-center"
MAX_FAILS, FAIL_WINDOW = 5, 900


class Auth:
    def __init__(self, s: Settings):
        self.s = s
        # Without a configured secret, sessions simply do not survive a restart.
        self.key = (s.session_secret.get_secret_value() or secrets.token_hex(32)).encode()
        self.fails: dict[str, deque[float]] = defaultdict(deque)
        if not s.session_secret.get_secret_value():
            logging.getLogger("auth").warning("SESSION_SECRET is not set: every restart signs all users out")
        self.revoked: dict[str, float] = {}

    def _sig(self, body: str) -> str:
        return hmac.new(self.key, body.encode(), hashlib.sha256).hexdigest()

    def issue(self, user: str, role: str) -> str:
        d = {"u": user, "r": role, "e": int(time.time() + self.s.session_hours * 3600), "j": secrets.token_hex(8)}
        body = base64.urlsafe_b64encode(json.dumps(d).encode()).decode()
        return f"{body}.{self._sig(body)}"

    def read(self, token: str | None) -> dict | None:
        if not token or token.count(".") != 1:
            return None
        body, sig = token.split(".")
        if not hmac.compare_digest(sig.encode(), self._sig(body).encode()):
            return None
        d = json.loads(base64.urlsafe_b64decode(body))
        return d if d["e"] > time.time() and d["j"] not in self.revoked else None

    def revoke(self, token: str | None) -> None:
        d = self.read(token)
        if d:
            now = time.time()
            self.revoked = {k: e for k, e in self.revoked.items() if e > now} | {d["j"]: d["e"]}

    def login(self, user: str, password: str, ip: str) -> tuple[str, str]:
        now = time.time()
        f = self.fails[ip]
        while f and now - f[0] > FAIL_WINDOW:
            f.popleft()
        if len(f) >= MAX_FAILS:
            raise HTTPException(429, "too many failed logins, try again later")
        role = None
        for name, pw, r in ((self.s.dashboard_user, self.s.dashboard_password, "operator"),
                            (self.s.viewer_user, self.s.viewer_password, "viewer")):
            want = pw.get_secret_value()
            same = hmac.compare_digest(user.encode(), name.encode()) & hmac.compare_digest(password.encode(), want.encode())
            if want and same:
                role = r
        if role is None:
            f.append(now)
            raise HTTPException(401, "wrong user name or password")
        self.fails.pop(ip, None)
        return self.issue(user, role), role

    def origin_ok(self, c: HTTPConnection) -> bool:
        o = c.headers.get("origin")
        return o is None or o in self.s.allowed_origins or urlparse(o).netloc == c.headers.get("host")


def session(req: Request) -> dict:
    d = req.app.state.auth.read(req.cookies.get(COOKIE))
    if d is None:
        raise HTTPException(401, "login required")
    return d


def operator(req: Request) -> dict:
    """Every state-changing route: operator role, same origin, and a header no cross-site form can send."""
    d = session(req)
    if d["r"] != "operator":
        raise HTTPException(403, "operator role required")
    if not req.app.state.auth.origin_ok(req) or req.headers.get("x-requested-with") != CLIENT_HEADER:
        raise HTTPException(403, "cross-site request refused")
    return d
