"""Liquidations for the dashboard. Display only: scoring, AI, risk and orders never read anything from here.

Two different things, never mixed:
- Recorded: liquidations that Bybit reported while the bot was running.
- Estimated: prices where open positions would be liquidated. No exchange publishes these. The estimate follows the hourly change of open
  interest: a rise means new positions at the prices of that hour, spread over assumed leverages. Real leverage, added margin and
  positions from before the window are unknown, so a level is an indication and not a fact.
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime

import numpy as np
from sqlalchemy import select

from app.db import Database, Liquidation, LiquidationCheck
from app.exchange.rest import BybitError, BybitRest, TransportError

log = logging.getLogger("liquidations")

HOUR = 3_600_000
LEVERAGE = {5: 0.15, 10: 0.30, 25: 0.30, 50: 0.15, 100: 0.10}  # assumed share of new positions
MAINTENANCE = 0.005  # assumed maintenance margin
HOURS, COLUMNS = 72, 96  # shown: time and price steps
WINDOW = 200  # hours of history behind the estimate: one request
KEEP_S = HOURS * 3600
TTL = 120.0
MIN_EVENTS, MIN_HOURS = 3, 48  # for a comparison, and for a conclusion
CHECK_MARKETS, CHECK_COLUMNS = 25, 960


@dataclass
class Estimate:
    low: float
    high: float
    grid: np.ndarray  # (hours, columns): USDT that would be liquidated in that price step, as seen at the end of that hour


def estimate(bars: np.ndarray, oi: np.ndarray, price: float, hours: int = HOURS, columns: int = COLUMNS) -> Estimate:
    """`bars`: hourly [start, open, high, low, close, ...]. `oi`: contracts at the start of every bar, then the value now."""
    n = len(bars)
    if n == 0 or len(oi) != n + 1:
        raise ValueError("open interest must have one value more than the bars")
    lev, share = np.array(list(LEVERAGE), dtype=float), np.array(list(LEVERAGE.values()))
    at, qty, long = np.empty(0), np.empty(0), np.empty(0, dtype=bool)
    seen = bars[-hours:]
    reach = float(np.clip(max(seen[:, 2].max() / price - 1, 1 - seen[:, 3].min() / price) * 1.05, 0.12, 0.30))
    edges = np.linspace(price * (1 - reach), price * (1 + reach), columns + 1)
    grid = np.zeros((min(hours, n), columns))
    for i, b in enumerate(bars):
        hit = np.where(long, at >= b[3], at <= b[2])  # the price has been there: those positions are gone
        gone = max(qty[hit & long].sum(), qty[hit & ~long].sum())
        at, qty, long = at[~hit], qty[~hit], long[~hit]
        opened = oi[i + 1] - oi[i] + gone
        if opened > 0:  # every new contract is one long and one short
            entry = np.linspace(b[3], b[2], 5)
            q = (opened / len(entry) * share)[None, :].repeat(len(entry), 0).ravel()
            down = (entry[:, None] * (1 - 1 / lev + MAINTENANCE)).ravel()
            up = (entry[:, None] * (1 + 1 / lev - MAINTENANCE)).ravel()
            at, qty = np.concatenate([at, down, up]), np.concatenate([qty, q, q])
            long = np.concatenate([long, np.ones(len(q), bool), np.zeros(len(q), bool)])
        elif oi[i] > 0:  # closed by choice: nobody knows which ones, so all levels shrink alike
            qty = qty * max(0.0, 1 + opened / oi[i])
        row = i - (n - len(grid))
        if row >= 0:
            grid[row] = np.histogram(at, edges, weights=qty * at)[0]
    # What the last bar opened inside its own range can lie on the wrong side of the price by now.
    mid = (edges[1:] + edges[:-1]) / 2
    for is_long, wrong in ((True, mid >= price), (False, mid <= price)):
        s = long == is_long
        grid[-1][wrong] -= np.histogram(at[s], edges, weights=(qty * at)[s])[0][wrong]
    grid[-1] = np.maximum(grid[-1], 0)
    return Estimate(float(edges[0]), float(edges[-1]), grid)


def clusters(e: Estimate, price: float, count: int = 3, half: int = 2, apart: int = 7) -> dict[str, list[dict]]:
    """The largest separate groups of levels on each side of the price, largest first."""
    v, step = e.grid[-1], (e.high - e.low) / e.grid.shape[1]
    mid = e.low + (np.arange(len(v)) + 0.5) * step
    out = {}
    for side, on in (("LONG", mid < price), ("SHORT", mid > price)):
        left, found = np.where(on, v, 0.0), []
        while len(found) < count and left.max() > 0:
            k = int(np.argmax(np.convolve(left, np.ones(2 * half + 1), "same")))
            s = slice(max(0, k - half), k + half + 1)
            total = float(left[s].sum())
            if total <= 0:
                break
            p = float((left[s] * mid[s]).sum() / total)
            found.append({"price": p, "distance": p / price - 1, "usdt": total})
            left[max(0, k - apart):k + apart + 1] = 0  # the slope of a large group is not a second group
        out[side] = found
    return out


def hit_score(e: Estimate, low: float, high: float, prices: list[float]) -> float | None:
    """Did the reported liquidations fall where the map was full? Only prices the market really visited are compared, because no
    liquidation can happen elsewhere. The result is the average rank of the places that were hit: 0.5 is chance, 1 is perfect."""
    n = e.grid.shape[1]
    step = (e.high - e.low) / n
    v = np.convolve(e.grid[-1], np.ones(5), "same")
    a, b = int(np.clip((low - e.low) / step, 0, n)), int(np.clip((high - e.low) / step + 1, 0, n))
    v = v[a:b]
    if len(v) < 8 or v.max() <= 0 or v.max() == v.min():
        return None
    at = [int((p - e.low) / step) - a for p in prices]
    got = [float((v < v[k]).mean() + (v == v[k]).mean() / 2) for k in at if 0 <= k < len(v)]
    return float(np.mean(got)) if len(got) >= MIN_EVENTS else None


def judge(checks: list[tuple[int, float]]) -> dict:
    """`checks`: (hour, score). Markets move together, so an hour counts as one observation and not every market in it."""
    by: dict[int, list[float]] = {}
    for h, s in checks:
        by.setdefault(h, []).append(s)
    if len(by) < 2:
        return {"verdict": "early", "hours": len(by), "enough": MIN_HOURS, "score": None, "low": None, "high": None}
    x = np.array([np.mean(v) for v in by.values()])
    m, se = float(x.mean()), float(x.std(ddof=1) / np.sqrt(len(x)))
    low, high = m - 1.96 * se, m + 1.96 * se
    verdict = "early" if len(x) < MIN_HOURS else "better" if low > 0.5 else "worse" if high < 0.5 else "chance"
    return {"verdict": verdict, "hours": len(x), "enough": MIN_HOURS, "score": m, "low": low, "high": high}


class Liquidations:
    def __init__(self, db: Database, rest: BybitRest):
        self.db, self.rest = db, rest  # its own client: a failure here must not count as a trading API error
        self.events: dict[str, deque[tuple[float, str, float, float]]] = {}  # symbol -> (time, side of the position, price, USDT)
        self.fresh: list[Liquidation] = []
        self.cache: dict[str, tuple[float, dict]] = {}
        self.busy: dict[str, asyncio.Lock] = {}
        self.since = time.time()
        self.checked: dict = judge([])

    # ---- recorded ----------------------------------------------------------------------------------------------
    def _add(self, sym: str, ts: float, side: str, price: float, usdt: float) -> None:
        self.events.setdefault(sym, deque(maxlen=5000)).append((ts, side, price, usdt))

    def on_message(self, msg: dict) -> None:
        if not msg["topic"].startswith("allLiquidation."):
            return
        for x in msg["data"]:
            ts, side, price = x["T"] / 1000, "LONG" if x["S"] == "Buy" else "SHORT", float(x["p"])  # Bybit: Buy = a long was liquidated
            usdt = float(x["v"]) * price
            self._add(x["s"], ts, side, price, usdt)
            if len(self.fresh) < 20_000:
                self.fresh.append(Liquidation(ts=datetime.fromtimestamp(ts, UTC), symbol=x["s"], side=side, price=price, usdt=usdt))

    async def load(self) -> None:
        q = (select(Liquidation.symbol, Liquidation.ts, Liquidation.side, Liquidation.price, Liquidation.usdt)
             .where(Liquidation.ts > datetime.fromtimestamp(time.time() - KEEP_S, UTC)).order_by(Liquidation.ts))
        async with self.db.session() as s:
            async for sym, ts, side, price, usdt in await s.stream(q, execution_options={"yield_per": 2000}):  # can be many: never all at once
                self._add(sym, ts.replace(tzinfo=ts.tzinfo or UTC).timestamp(), side, price, usdt)

    async def flush(self) -> None:
        rows, self.fresh = self.fresh, []
        if rows:
            async with self.db.session() as s:
                s.add_all(rows)
                await s.commit()

    async def run(self) -> None:
        """Never raises: this must not look like an engine problem."""
        try:
            await self.load()
        except Exception:
            log.exception("recorded liquidations could not be read")
        done = 0
        while True:
            await asyncio.sleep(30)
            try:
                await self.flush()
            except Exception:
                log.exception("liquidations could not be stored")
            hour = int((time.time() - 180) * 1000) // HOUR * HOUR - HOUR  # the last full one, once its data is out
            if hour != done:
                done = hour
                try:
                    await self.check(hour)
                except Exception:
                    log.exception("the liquidation map could not be checked")

    # ---- is the estimate any good? -----------------------------------------------------------------------------
    async def check(self, hour: int) -> None:
        """Compares every new full hour up to `hour` with the map as it was when that hour began."""
        last = (await self.db.get_config("liquidation_check") or {}).get("hour", 0)
        first = max(last + HOUR, hour - (HOURS - 2) * HOUR)
        todo: dict[str, dict[tuple[int, str], list[float]]] = {}
        for sym, ev in self.events.items():
            for ts, side, price, _ in list(ev):
                h = int(ts * 1000) // HOUR * HOUR
                if first <= h <= hour:
                    # Bybit reports the bankruptcy price. The liquidation itself starts one maintenance margin earlier.
                    todo.setdefault(sym, {}).setdefault((h, side), []).append(price * (1 + MAINTENANCE * (1 if side == "LONG" else -1)))
        size = {s: sum(len(p) for p in c.values() if len(p) >= MIN_EVENTS) for s, c in todo.items()}
        for sym in sorted((s for s in size if size[s]), key=lambda s: -size[s])[:CHECK_MARKETS]:
            try:
                bars, oi = await self._history(sym, 0)
            except (BybitError, TransportError, ValueError, KeyError, TypeError) as e:
                log.info("no check for %s: %s", sym, e)
                continue
            rows = await asyncio.to_thread(self._compare, sym, bars, oi, todo[sym])
            if rows:
                async with self.db.session() as s:
                    s.add_all(rows)
                    await s.commit()
        await self.db.set_config("liquidation_check", {"hour": hour})
        async with self.db.session() as s:
            got = (await s.execute(select(LiquidationCheck.ts, LiquidationCheck.score))).all()
        self.checked = judge([(int(ts.replace(tzinfo=ts.tzinfo or UTC).timestamp() * 1000), v) for ts, v in got])

    @staticmethod
    def _compare(sym: str, bars: np.ndarray, oi: np.ndarray, cells: dict[tuple[int, str], list[float]]) -> list[LiquidationCheck]:
        out, at = [], {int(b[0]): i for i, b in enumerate(bars)}
        maps: dict[int, Estimate] = {}
        for (h, side), prices in cells.items():
            k = at.get(h, 0)
            if len(prices) < MIN_EVENTS or k < 24:
                continue
            if h not in maps:
                maps[h] = estimate(bars[:k], oi[:k + 1], float(bars[k - 1, 4]), hours=1, columns=CHECK_COLUMNS)
            start = float(bars[k, 1])
            score = hit_score(maps[h], float(bars[k, 3]) if side == "LONG" else start, start if side == "LONG" else float(bars[k, 2]), prices)
            if score is not None:
                out.append(LiquidationCheck(ts=datetime.fromtimestamp(h / 1000, UTC), symbol=sym, side=side, events=len(prices), score=score))
        return out

    # ---- view --------------------------------------------------------------------------------------------------
    async def _history(self, sym: str, oi_now: float) -> tuple[np.ndarray, np.ndarray]:
        raw = await self.rest.klines(sym, "60", WINDOW)
        got = await self.rest.get("/v5/market/open-interest", category="linear", symbol=sym, intervalTime="1h", limit=WINDOW)
        oi = {int(x["timestamp"]): float(x["openInterest"]) for x in got.get("list", []) if float(x.get("openInterest") or 0) > 0}
        bars = np.array([[float(x) for x in k[:5]] for k in raw]).reshape(-1, 5)
        if len(bars) and oi_now:
            oi.setdefault(int(bars[-1, 0]), oi_now)  # the value of the running hour is published a little later
        n = len(bars)  # the longest unbroken end of the history
        while n and int(bars[n - 1, 0]) in oi and (n == len(bars) or bars[n, 0] - bars[n - 1, 0] == HOUR):
            n -= 1
        bars = bars[n:]
        at = [oi[int(b[0])] for b in bars]
        return bars, np.array([*at, oi_now or (at[-1] if at else 0)])

    async def view(self, sym: str, price: float, oi_now: float) -> dict:
        async with self.busy.setdefault(sym, asyncio.Lock()):
            hit = self.cache.get(sym)
            if hit is None or time.time() - hit[0] > TTL:
                hit = (time.time(), await self._build(sym, price, oi_now))
                self.cache = {k: v for k, v in self.cache.items() if time.time() - v[0] < 600} | {sym: hit}
        return hit[1] | self._recorded(sym, hit[1])

    async def _build(self, sym: str, price: float, oi_now: float) -> dict:
        base = {"symbol": sym, "ts": time.time(), "price": price, "assumed": {"leverage": LEVERAGE, "maintenance": MAINTENANCE}}
        why, bars = "", np.empty((0, 5))
        try:
            bars, oi = await self._history(sym, oi_now)
            if len(bars) < 24:
                why = "Bybit has less than a day of open interest for this market"
        except (BybitError, TransportError, ValueError, KeyError, TypeError) as e:
            log.info("no estimate for %s: %s", sym, e)
            why = "Open interest could not be loaded from Bybit"
        if why:
            return base | {"problem": why, "low": price * 0.88, "high": price * 1.12, "hours": [], "grid": [], "path": [], "history_h": 0,
                           "clusters": {"LONG": [], "SHORT": []}}
        e = estimate(bars, oi, price)
        shown = bars[-len(e.grid):]
        return base | {"problem": "", "low": e.low, "high": e.high, "hours": [int(x) for x in shown[:, 0]], "path": shown[:, 4].tolist(),
                       "grid": np.round(e.grid).astype(int).tolist(), "history_h": len(bars), "clusters": clusters(e, price)}

    def _recorded(self, sym: str, v: dict) -> dict:
        now, cells, day = time.time(), {}, {"LONG": 0.0, "SHORT": 0.0, "count": 0, "largest": None}
        step = (v["high"] - v["low"]) / COLUMNS
        for ts, side, price, usdt in self.events.get(sym, ()):
            age = now - ts
            if age > KEEP_S:
                continue
            if age <= 86_400:
                day[side] += usdt
                day["count"] += 1
                if day["largest"] is None or usdt > day["largest"]["usdt"]:
                    day["largest"] = {"side": side, "price": price, "usdt": usdt, "ts": ts}
            c = int((price - v["low"]) / step)
            if 0 <= c < COLUMNS:
                k = (int(ts * 1000) // HOUR * HOUR, c, side)
                cells[k] = cells.get(k, 0.0) + usdt
        return {"recorded": [{"hour": h, "column": c, "side": s, "usdt": round(u)} for (h, c, s), u in cells.items()], "day": day,
                "recording_since": self.since, "check": self.checked}
