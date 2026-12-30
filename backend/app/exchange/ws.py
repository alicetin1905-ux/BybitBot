"""Self-healing Bybit V5 WebSocket streams."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import random
import time
from collections.abc import Awaitable, Callable

import websockets

from app.config import DEMO_WS_HOST, PUBLIC_WS_HOST, Settings, check_endpoint

log = logging.getLogger("bybit.ws")
Handler = Callable[[dict], None]
TOPICS_PER_CONN = 180


class Stream:
    """One connection with a mutable topic set."""

    def __init__(self, url: str, on_message: Handler, on_connect: Callable[[], Awaitable[None]] | None = None,
                 auth: Callable[[], list] | None = None, name: str = "public"):
        self.url, self.on_message, self.on_connect, self.auth, self.name = url, on_message, on_connect, auth, name
        self.topics: set[str] = set()
        self.ws = None
        self.connected = False
        self.last_msg = 0.0
        self.reconnects = -1
        self.error = ""

    async def _send(self, op: str, args: list) -> None:
        for i in range(0, len(args), 100):
            await self.ws.send(json.dumps({"op": op, "args": args[i:i + 100]}))

    async def set_topics(self, topics: set[str]) -> None:
        add, rem = topics - self.topics, self.topics - topics
        self.topics = set(topics)
        if self.connected:
            try:
                if rem:
                    await self._send("unsubscribe", sorted(rem))
                if add:
                    await self._send("subscribe", sorted(add))
            except websockets.ConnectionClosed:
                pass  # the run loop resubscribes the full set

    async def resubscribe(self, topic: str) -> None:
        if self.connected and topic in self.topics:
            await self._send("unsubscribe", [topic])
            await self._send("subscribe", [topic])

    async def _ping(self) -> None:
        while True:
            await asyncio.sleep(18)
            await self.ws.send('{"op":"ping"}')
            if time.time() - self.last_msg > 45:
                await self.ws.close()

    async def run(self) -> None:
        delay = 1.0
        while True:
            ping = None
            try:
                async with websockets.connect(self.url, ping_interval=None, max_size=2 ** 23, open_timeout=15) as ws:
                    self.ws, self.last_msg = ws, time.time()
                    if self.auth:
                        await ws.send(json.dumps({"op": "auth", "args": self.auth()}))
                        r = json.loads(await asyncio.wait_for(ws.recv(), 10))
                        if not r.get("success"):
                            raise ConnectionError(f"auth rejected: {r.get('ret_msg')}")
                    self.connected, self.error = True, ""
                    self.reconnects += 1
                    if self.topics:
                        await self._send("subscribe", sorted(self.topics))
                    ping = asyncio.create_task(self._ping())
                    if self.on_connect:
                        await self.on_connect()
                    delay = 1.0
                    async for raw in ws:
                        self.last_msg = time.time()
                        msg = json.loads(raw)
                        if "topic" in msg:
                            try:
                                self.on_message(msg)
                            except Exception:
                                log.exception("handler failed for %s", msg.get("topic"))
                        elif msg.get("success") is False:
                            log.warning("%s stream: %s", self.name, msg.get("ret_msg"))
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self.error = f"{type(e).__name__}: {e}"[:200]
            finally:
                self.connected = False
                if ping:
                    ping.cancel()
            log.info("%s stream down (%s), retrying in %.0fs", self.name, self.error or "closed", delay)
            await asyncio.sleep(delay + random.random())
            delay = min(delay * 2, 60)


class PublicStreams:
    """Spreads topics over as many connections as needed; `focus` topics get their own connection."""

    def __init__(self, s: Settings, on_message: Handler, on_reconnect: Callable[[], Awaitable[None]]):
        check_endpoint(s.bybit_public_ws_url, {PUBLIC_WS_HOST}, "wss", s.allow_local_simulator)
        self.url, self.on_message, self.on_reconnect = s.bybit_public_ws_url, on_message, on_reconnect
        self.bulk: list[Stream] = []
        self.focus = Stream(self.url, on_message, name="focus")
        self.tasks: list[asyncio.Task] = []

    def _start(self, st: Stream) -> None:
        self.tasks.append(asyncio.create_task(st.run(), name=f"ws-{st.name}"))

    async def set_bulk(self, topics: list[str]) -> None:
        # Keep existing assignments stable so a universe change does not cause resubscription churn.
        want = set(topics)
        have: set[str] = set()
        for st in self.bulk:
            keep = st.topics & want
            have |= keep
            free = TOPICS_PER_CONN - len(keep)
            add = set(sorted(want - have - set().union(*(o.topics for o in self.bulk)))[:free])
            have |= add
            await st.set_topics(keep | add)
        rest = sorted(want - have)
        for i in range(0, len(rest), TOPICS_PER_CONN):
            st = Stream(self.url, self.on_message, self.on_reconnect, name=f"bulk{len(self.bulk)}")
            st.topics = set(rest[i:i + TOPICS_PER_CONN])
            self.bulk.append(st)
            self._start(st)

    async def set_focus(self, topics: set[str]) -> None:
        if not any(t.get_name() == "ws-focus" for t in self.tasks):
            self._start(self.focus)
        await self.focus.set_topics(topics)

    @property
    def connected(self) -> bool:
        return bool(self.bulk) and all(s.connected for s in self.bulk)

    @property
    def last_msg(self) -> float:
        return min((s.last_msg for s in self.bulk), default=0)

    def status(self) -> list[dict]:
        return [{"name": s.name, "connected": s.connected, "topics": len(s.topics), "reconnects": max(s.reconnects, 0),
                 "age_s": round(time.time() - s.last_msg, 1) if s.last_msg else None, "error": s.error}
                for s in [*self.bulk, self.focus]]

    async def close(self) -> None:
        for t in self.tasks:
            t.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


def private_stream(s: Settings, on_message: Handler, now_ms: Callable[[], int]) -> Stream:
    check_endpoint(s.bybit_private_ws_url, {DEMO_WS_HOST}, "wss", s.allow_local_simulator)

    def auth() -> list:
        exp = now_ms() + 10_000
        sig = hmac.new(s.bybit_api_secret.get_secret_value().encode(), f"GET/realtime{exp}".encode(), hashlib.sha256)
        return [s.bybit_api_key.get_secret_value(), exp, sig.hexdigest()]

    st = Stream(s.bybit_private_ws_url, on_message, auth=auth, name="private")
    st.topics = {"order.linear", "execution.linear", "position.linear"}
    return st
