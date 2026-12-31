"""Coin logos for the dashboard. Display only: nothing here is read by scoring, risk or orders, and a failure is harmless.

Bybit has no public logo source. CoinGecko lists which project each Bybit contract belongs to, so a logo is looked up by project and
never by ticker: many projects share a ticker. Requests carry no account data. The pictures stay on this machine.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlparse

import httpx

log = logging.getLogger("logos")

API = "https://api.coingecko.com/api/v3"
IMAGE_HOSTS = {"coin-images.coingecko.com", "assets.coingecko.com"}
MAX_BYTES = 100_000
LIST_TTL = 86_400
PAUSE = 3.0  # between API calls: the free limit is low
MAGIC = {b"\x89PNG\r\n\x1a\n": "image/png", b"\xff\xd8\xff": "image/jpeg", b"GIF8": "image/gif"}


def image_type(b: bytes) -> str | None:
    """From the content, not from what the server says. SVG is refused: it can hold scripts."""
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp"
    return next((t for m, t in MAGIC.items() if b.startswith(m)), None)


def small(url: str) -> str | None:
    u = urlparse(url)
    return url.replace("/large/", "/small/") if u.scheme == "https" and u.netloc in IMAGE_HOSTS else None


class Logos:
    def __init__(self, folder: str, symbols: Callable[[], list[str]], transport: httpx.AsyncBaseTransport | None = None, pause: float = PAUSE):
        self.dir, self.symbols, self.transport, self.pause = Path(folder), symbols, transport, pause
        self.urls: dict[str, str] = {}  # symbol -> picture
        self.listed = 0.0
        self.data: dict[str, str] = {}  # symbol -> data URL
        self.failed: set[str] = set()  # not tried again before the next list
        self.complete = False
        self.etag = '"0"'
        self._load()

    # ---- disk: a cache, so every problem is ignored ------------------------------------------------------------
    def _load(self) -> None:
        try:
            x = json.loads((self.dir / "index.json").read_text())
            self.urls = {str(k): str(v) for k, v in x["urls"].items() if small(str(v))}
            self.listed = float(x["listed"])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass

    def _file(self, url: str) -> Path:
        return self.dir / hashlib.sha256(url.encode()).hexdigest()[:32]

    def _save(self, path: Path, b: bytes) -> None:
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(b)
            tmp.replace(path)
        except OSError:  # for example a read-only container: the pictures then live in memory
            pass

    def _cached(self, url: str) -> bytes | None:
        try:
            return self._file(url).read_bytes()
        except OSError:
            return None

    # ---- network -----------------------------------------------------------------------------------------------
    async def _get(self, c: httpx.AsyncClient, path: str, **params) -> dict | list:
        for last in (False, False, False, True):
            r = await c.get(API + path, params=params)
            if r.status_code != 429 or last:
                break
            asked = r.headers.get("retry-after", "")
            await asyncio.sleep(self.pause * 20 if not asked.isdigit() else min(int(asked) + 1, 300))
        r.raise_for_status()
        return r.json()

    async def _list(self, c: httpx.AsyncClient) -> None:
        d = await self._get(c, "/derivatives/exchanges/bybit", include_tickers="all")
        coin = {t["symbol"]: t["coin_id"] for t in d["tickers"] if t.get("target") == "USDT" and t.get("coin_id")}
        ids, image = sorted(set(coin.values())), {}
        for i in range(0, len(ids), 200):
            await asyncio.sleep(self.pause)
            rows = await self._get(c, "/coins/markets", vs_currency="usd", per_page=250, ids=",".join(ids[i:i + 200]))
            image.update({x["id"]: small(x.get("image") or "") for x in rows})
        found = {s: image[i] for s, i in coin.items() if image.get(i)}
        if not found:
            raise ValueError("the list is empty")
        self.urls, self.listed, self.failed = found, time.time(), set()
        self._save(self.dir / "index.json", json.dumps({"listed": self.listed, "urls": found}).encode())

    async def _picture(self, c: httpx.AsyncClient, symbol: str, url: str, gate: asyncio.Semaphore) -> None:
        b = self._cached(url)
        if b is None:
            async with gate:
                try:
                    async with c.stream("GET", url) as r:
                        r.raise_for_status()
                        b = b""
                        async for part in r.aiter_bytes():
                            b += part
                            if len(b) > MAX_BYTES:
                                break
                except httpx.HTTPError:
                    self.failed.add(symbol)
                    return
            if len(b) <= MAX_BYTES and image_type(b):
                self._save(self._file(url), b)
        t = image_type(b)
        if t is None or len(b) > MAX_BYTES:
            self.failed.add(symbol)
            return
        self.data[symbol] = f"data:{t};base64,{base64.b64encode(b).decode()}"

    async def refresh(self) -> None:
        async with httpx.AsyncClient(timeout=20, transport=self.transport, follow_redirects=False) as c:
            try:
                if time.time() - self.listed > LIST_TTL:
                    await self._list(c)
            finally:  # an old list is still good for the pictures
                gate = asyncio.Semaphore(6)
                todo = [s for s in self.symbols() if s in self.urls and s not in self.data and s not in self.failed]
                await asyncio.gather(*(self._picture(c, s, self.urls[s], gate) for s in todo))
                self.complete = self.listed > 0
                self.etag = f'"{hashlib.sha256(json.dumps([self.complete, self.data], sort_keys=True).encode()).hexdigest()[:20]}"'

    async def run(self) -> None:
        delay = 60
        while True:
            try:
                await self.refresh()
                delay, wait = 60, 600  # new markets get their logo within ten minutes
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as e:
                log.info("coin logos not updated, next try in %ds: %s", delay, f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__)
                wait, delay = delay, min(delay * 2, 3600)
            await asyncio.sleep(wait)
