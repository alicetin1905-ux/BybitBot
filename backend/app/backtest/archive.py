"""Real historical Bybit data from the public archive (public.bybit.com) or, where reachable, the REST API.

Cached as one .npy file per symbol: columns start_ms, open, high, low, close, volume, turnover (15m bars, UTC)."""
from __future__ import annotations

import asyncio
import gzip
import io
import logging
import re
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import numpy as np
import pandas as pd

from app.market.candles import TF_MS, parse_klines

log = logging.getLogger("archive")
BASE = "https://public.bybit.com"


MT4_OFFSET_MS = 3 * 3_600_000  # archive klines are stamped UTC+3 all year (verified against tick data)


def parse_mt4(raw: bytes) -> np.ndarray:
    """`2024.11.01 00:15,open,high,low,close,volume` - no turnover column; approximated by volume x typical price."""
    df = pd.read_csv(io.BytesIO(raw), header=None, names=["t", "o", "h", "l", "c", "v"])
    t = pd.to_datetime(df.t, format="%Y.%m.%d %H:%M", utc=True).astype("datetime64[ms, UTC]").astype("int64")
    q = df.v * (df.h + df.l + df.c) / 3
    return np.column_stack([t - MT4_OFFSET_MS, df.o, df.h, df.l, df.c, df.v, q]).astype(float)


def parse_ticks(raw: bytes, tf: str = "15") -> np.ndarray:
    df = pd.read_csv(io.BytesIO(raw), usecols=["timestamp", "size", "price"])
    df = df.sort_values("timestamp", kind="stable")
    ms = TF_MS[tf]
    b = (df.timestamp * 1000 // ms).astype("int64") * ms
    q = df["size"] * df.price
    g = df.price.groupby(b)
    out = np.column_stack([g.first().index, g.first(), g.max(), g.min(), g.last(), df["size"].groupby(b).sum(),
                           q.groupby(b).sum()]).astype(float)
    return fill_flat(out, ms)


def fill_flat(rows: np.ndarray, ms: int) -> np.ndarray:
    """Bybit klines repeat the last close with zero volume when nothing trades; do the same."""
    if len(rows) < 2:
        return rows
    t = np.arange(rows[0, 0], rows[-1, 0] + ms, ms)
    out = np.zeros((len(t), 7))
    pos = ((rows[:, 0] - rows[0, 0]) / ms).astype(int)
    src = np.full(len(t), -1)
    src[pos] = np.arange(len(rows))
    last = np.maximum.accumulate(src)
    have = src >= 0
    out[:, 0] = t
    out[have, 1:] = rows[src[have], 1:]
    out[~have, 1:5] = rows[last[~have], 4][:, None]
    return out


class ArchiveBlocked(Exception):
    pass


async def _get(c: httpx.AsyncClient, url: str) -> bytes | None:
    """Polite download: spaced requests, and a long pause when the archive's rate protection answers 403."""
    for i in range(4):
        await asyncio.sleep(0.5)
        try:
            r = await c.get(url)
        except httpx.HTTPError:
            await asyncio.sleep(2 ** i)
            continue
        if r.status_code == 404:
            return None
        if r.status_code == 200:
            return r.content
        await asyncio.sleep(90 * (i + 1) if r.status_code in (403, 429) else 2 ** i)
    raise ArchiveBlocked(url)


async def symbols_mt4(c: httpx.AsyncClient) -> list[str]:
    return re.findall(r'href="([A-Z0-9]+USDT)/', (await _get(c, f"{BASE}/kline_for_metatrader4/") or b"").decode())


async def fetch_mt4(c, sem, sym: str, years: list[int]) -> np.ndarray:
    parts = []
    for y in years:
        idx = await _get(c, f"{BASE}/kline_for_metatrader4/{sym}/{y}/")
        for f in re.findall(rf'href="({sym}_15_[^"]+\.gz)"', (idx or b"").decode()):
            async with sem:
                raw = await _get(c, f"{BASE}/kline_for_metatrader4/{sym}/{y}/{f}")
            if raw:
                parts.append(parse_mt4(gzip.decompress(raw)))
    return _join(parts)


async def fetch_ticks(c, sem, sym: str, start: date, end: date) -> np.ndarray:
    async def day(d: date):
        async with sem:
            raw = await _get(c, f"{BASE}/trading/{sym}/{sym}{d.isoformat()}.csv.gz")
            return await asyncio.to_thread(lambda: parse_ticks(gzip.decompress(raw))) if raw else None
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    return _join([p for p in await asyncio.gather(*(day(d) for d in days)) if p is not None])


def _join(parts: list[np.ndarray]) -> np.ndarray:
    if not parts:
        return np.empty((0, 7))
    a = np.vstack(parts)
    _, i = np.unique(a[:, 0], return_index=True)
    return fill_flat(a[i], TF_MS["15"])


async def fetch_rest(rest, sym: str, start_ms: int, end_ms: int, tf: str = "15") -> np.ndarray:
    parts, cur = [], start_ms
    while cur < end_ms:
        rows = parse_klines(await rest.klines(sym, tf, 1000, start=cur, end=end_ms), tf, rest.now_ms())
        if not len(rows):
            break
        parts.append(rows)
        cur = int(rows[-1, 0]) + TF_MS[tf]
    return _join(parts)


async def download(out: Path, kind: str, symbols: list[str], start: date, end: date, parallel: int = 2) -> None:
    out.mkdir(parents=True, exist_ok=True)  # noqa: ASYNC240 - one local call before any concurrency
    sem = asyncio.Semaphore(parallel)
    async with httpx.AsyncClient(timeout=180) as c:
        syms = symbols or await symbols_mt4(c)

        async def one(sym: str):
            f = out / f"{sym}.npy"
            if f.exists():
                return
            if kind == "mt4":
                a = await fetch_mt4(c, sem, sym, list(range(start.year, end.year + 1)))
            else:
                a = await fetch_ticks(c, sem, sym, start, end)
            if len(a):
                np.save(f, a)
            log.info("%s: %d bars", sym, len(a))
        await asyncio.gather(*(one(s) for s in syms))


def load(folder: Path, symbols: list[str] | None = None, start: date | None = None,
         end: date | None = None) -> dict[str, np.ndarray]:
    def ms(d: date) -> float:
        return datetime(d.year, d.month, d.day, tzinfo=UTC).timestamp() * 1000
    out = {}
    for f in sorted(folder.glob("*.npy")):
        if symbols and f.stem not in symbols:
            continue
        a = np.load(f)
        if start:
            a = a[a[:, 0] >= ms(start)]
        if end:
            a = a[a[:, 0] < ms(end)]
        if len(a):
            out[f.stem] = a
    return out
