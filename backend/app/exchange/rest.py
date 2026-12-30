"""Minimal async Bybit V5 client. Every request passes the demo host guard."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import time
from collections import deque
from typing import Any
from urllib.parse import urlencode

import httpx

from app.config import DEMO_REST_HOST, Settings, check_endpoint

log = logging.getLogger("bybit.rest")

OK_CODES = {0}
NOT_MODIFIED = {110043, 110025, 34040, 110026}  # leverage / mode / trading-stop already as requested
RATE_LIMITED = {10006, 10018}
RETRYABLE = {10000, 10016, 10019}


class BybitError(Exception):
    def __init__(self, code: int, msg: str, path: str = ""):
        super().__init__(f"{path} retCode={code} {msg}")
        self.code, self.msg, self.path = code, msg, path


class TransportError(Exception):
    """No usable answer. For writes the outcome is UNKNOWN and must be reconciled, never blindly retried."""


class GeoBlockedError(TransportError):
    pass


class RateLimiter:
    """Evenly paced limiter."""

    def __init__(self, rps: float):
        self.interval = 1 / rps
        self.next = 0.0
        self.penalty_until = 0.0

    async def wait(self) -> None:
        now = time.monotonic()
        at = max(now, self.next, self.penalty_until)
        self.next = at + self.interval
        if at > now:
            await asyncio.sleep(at - now)

    def penalise(self, seconds: float) -> None:
        self.penalty_until = max(self.penalty_until, time.monotonic() + seconds)


class BybitRest:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.s = settings
        self._guard()
        self.http = httpx.AsyncClient(base_url=settings.bybit_rest_url, timeout=httpx.Timeout(10, connect=6),
                                      limits=httpx.Limits(max_connections=30), transport=transport,
                                      follow_redirects=False)
        self.market = RateLimiter(settings.rest_rps)
        self.private = RateLimiter(8)
        self.errors: deque[float] = deque(maxlen=500)
        self.last_ok = 0.0
        self.time_offset_ms = 0.0
        self.latency_ms = 0.0

    def _guard(self) -> None:
        check_endpoint(self.s.bybit_rest_url, {DEMO_REST_HOST}, "https", self.s.allow_local_simulator)

    def now_ms(self) -> int:
        return int(time.time() * 1000 + self.time_offset_ms)

    def error_count(self, window_s: float) -> int:
        cut = time.monotonic() - window_s
        return sum(1 for t in self.errors if t >= cut)

    def _sign(self, payload: str, ts: str) -> dict[str, str]:
        key, secret = self.s.bybit_api_key.get_secret_value(), self.s.bybit_api_secret.get_secret_value()
        if not key or not secret:
            raise BybitError(-1, "no API credentials configured")
        raw = f"{ts}{key}{self.s.recv_window}{payload}"
        return {"X-BAPI-API-KEY": key, "X-BAPI-TIMESTAMP": ts, "X-BAPI-RECV-WINDOW": str(self.s.recv_window),
                "X-BAPI-SIGN": hmac.new(secret.encode(), raw.encode(), hashlib.sha256).hexdigest()}

    async def _once(self, method: str, path: str, params: dict[str, Any], auth: bool) -> dict:
        self._guard()
        await (self.private if auth else self.market).wait()
        params = {k: v for k, v in params.items() if v is not None}
        ts = str(self.now_ms())
        t0 = time.perf_counter()
        try:
            if method == "GET":
                q = urlencode(params)
                r = await self.http.get(f"{path}?{q}" if q else path, headers=self._sign(q, ts) if auth else {})
            else:
                body = json.dumps(params, separators=(",", ":"))
                r = await self.http.post(path, content=body,
                                         headers={"Content-Type": "application/json"} | self._sign(body, ts))
        except httpx.HTTPError as e:
            self.errors.append(time.monotonic())
            raise TransportError(f"{method} {path}: {type(e).__name__}") from e
        self.latency_ms = (time.perf_counter() - t0) * 1000
        if r.status_code != 200:
            self.errors.append(time.monotonic())
            if r.status_code == 403:
                if "block access from your country" in r.text:
                    raise GeoBlockedError("Bybit blocks API access from this server's country")
                self.market.penalise(600)  # documented IP ban: stop for 10 minutes
                self.private.penalise(600)
            raise TransportError(f"{method} {path}: HTTP {r.status_code}")
        try:
            data = r.json()
        except ValueError as e:
            self.errors.append(time.monotonic())
            raise TransportError(f"{method} {path}: invalid JSON") from e
        code = data.get("retCode", -1)
        if code in OK_CODES or code in NOT_MODIFIED:
            self.last_ok = time.time()
            return data
        if code in RATE_LIMITED:
            (self.private if auth else self.market).penalise(1.0)
        raise BybitError(code, str(data.get("retMsg", "")), path)

    async def get(self, path: str, auth: bool = False, **params) -> dict:
        for attempt in range(4):
            try:
                return (await self._once("GET", path, params, auth)).get("result") or {}
            except GeoBlockedError:
                raise
            except TransportError:
                if attempt == 3:
                    raise
            except BybitError as e:
                if e.code == 10002 and attempt < 3:  # clock skew
                    await self.sync_time()
                elif e.code not in RATE_LIMITED | RETRYABLE or attempt == 3:
                    self.errors.append(time.monotonic())
                    raise
            await asyncio.sleep(0.4 * 2 ** attempt)
        raise TransportError(path)

    async def post(self, path: str, **params) -> dict:
        """Writes are sent once. Only an explicit rate-limit rejection (never executed) is retried."""
        for attempt in range(3):
            try:
                return (await self._once("POST", path, params, True)).get("result") or {}
            except BybitError as e:
                if e.code not in RATE_LIMITED or attempt == 2:
                    raise
                await asyncio.sleep(1 + attempt)
        raise TransportError(path)

    async def sync_time(self) -> None:
        t0 = time.time()
        data = await self._once("GET", "/v5/market/time", {}, False)
        t1 = time.time()
        server = int(data["result"]["timeNano"]) / 1e6
        self.time_offset_ms = server - (t0 + t1) / 2 * 1000

    # ---- market data -------------------------------------------------------------------------------
    async def instruments(self) -> list[dict]:
        out, cursor, seen = [], None, set()
        while True:
            r = await self.get("/v5/market/instruments-info", category="linear", limit=1000, cursor=cursor)
            out += r.get("list", [])
            cursor = r.get("nextPageCursor") or None
            if not cursor or cursor in seen:
                return out
            seen.add(cursor)

    async def tickers(self) -> list[dict]:
        return (await self.get("/v5/market/tickers", category="linear")).get("list", [])

    async def klines(self, symbol: str, tf: str, limit: int = 200, start: int | None = None,
                     end: int | None = None) -> list[list[str]]:
        """Oldest first: [start, open, high, low, close, volume, turnover]."""
        r = await self.get("/v5/market/kline", category="linear", symbol=symbol, interval=tf, limit=limit,
                           start=start, end=end)
        return list(reversed(r.get("list", [])))

    async def orderbook(self, symbol: str, limit: int = 50) -> dict:
        return await self.get("/v5/market/orderbook", category="linear", symbol=symbol, limit=limit)

    async def recent_trades(self, symbol: str, limit: int = 60) -> list[dict]:
        return (await self.get("/v5/market/recent-trade", category="linear", symbol=symbol, limit=limit)).get("list", [])

    async def close(self) -> None:
        await self.http.aclose()
