"""Follows every signal on paper, also those that were not traded, to learn whether passing was right.

This only measures. No decision, score, size or order reads anything from here. The outcome comes from the backtest code, so entries, costs,
targets and stops follow the same rules as the studies. The proposed entry and stop are used, not changes the AI made to them.
"""
from __future__ import annotations

import asyncio
import logging
import time
from types import SimpleNamespace

import numpy as np
from sqlalchemy import select

from app.backtest.engine import Backtest, BtConfig, Prepared
from app.config import Settings
from app.db import AiAnalysis, Database, OpportunityScore, ShadowTrade, StrategySignal
from app.market.candles import TF_MS, CandleStore
from app.quant.features import HTF, Frame
from app.quant.strategies import LIBRARY, Signal

log = logging.getLogger("shadow")

EVERY_S = 300
WARM = 60  # bars needed before a signal for the exit rules
ENOUGH = 30  # finished signals before a conclusion is given


class One(Backtest):
    """The backtest with exactly one signal and none of its filters."""
    def decide(self, t, evs, *_):
        return [(sym, sig, SimpleNamespace(qty=1.0, leverage=1.0), 0.0) for sym, _i, sig in evs]


def follow(s: Settings, f: Frame, x: ShadowTrade) -> dict:
    """New values for `x` from the closed bars in `f`; empty while it is still open."""
    ms, i = TF_MS[x.tf], (x.bar - int(f.b.t[0])) // TF_MS[x.tf]
    if i < WARM:
        return {"state": "NO_DATA"}
    if i >= f.n - 1:
        return {}
    st = LIBRARY.get(x.strategy)
    order = s.entry_order if s.entry_order != "auto" else st.order if st else "market"
    g = Signal(x.strategy, x.side, x.entry, x.stop, order, "", 0, [])
    p = Prepared({x.symbol: f}, {x.bar: [(x.symbol, int(i), g)]}, {}, int(f.b.t[0]), int(f.b.t[-1]), ms)
    b = One(p, s, BtConfig(strategies=[x.strategy]), x.bar, x.bar + (s.exits.max_hold_bars + 2) * ms)
    b.run()
    if not b.trades:
        return {"state": "NO_FILL", "closed": x.bar + 2 * ms, "reason": next(iter(b.rejections), "")}
    t = b.trades[0]
    return {} if t["exit_reason"] == "end of data" else {"state": "CLOSED", "r": float(t["r"]), "closed": int(t["closed"]), "reason": t["exit_reason"]}


def group(x: ShadowTrade, s: Settings) -> str:
    if x.ai_decision:
        return "ai_yes" if x.ai_decision == x.side and (x.ai_confidence or 0) >= s.min_ai_confidence else "ai_no"
    return "low_score" if x.score is not None and x.score < s.min_score else "other"


def figures(rows: list[ShadowTrade]) -> dict:
    """A signal that repeats while the earlier one still runs in the same market counts once: the bot could not have traded it twice."""
    until: dict[str, float] = {}
    r, n = [], {"open": 0, "repeats": 0, "no_fill": 0}
    for x in sorted(rows, key=lambda x: x.bar):
        if x.state == "NO_DATA":
            continue
        if x.bar < until.get(x.symbol, 0):
            n["repeats"] += 1
            continue
        if x.state == "NO_FILL":
            n["no_fill"] += 1
            continue
        until[x.symbol] = x.closed if x.closed is not None else float("inf")
        if x.state == "OPEN":
            n["open"] += 1
        else:
            r.append(x.r)
    if not r:
        return n | {"done": 0}
    a = np.array(r)
    se = float(a.std(ddof=1) / np.sqrt(len(a))) if len(a) > 1 else None
    m = float(a.mean())
    return n | {"done": len(a), "wins": int((a > 0).sum()), "total_r": float(a.sum()), "avg_r": m,
                "low": None if se is None else m - 1.96 * se, "high": None if se is None else m + 1.96 * se}


def conclusion(no: dict) -> str:
    """Was passing right? Only stated when chance is an unlikely explanation."""
    if no["done"] < ENOUGH:
        return "early"
    return "right" if no["high"] < 0 else "wrong" if no["low"] > 0 else "unclear"


class Shadow:
    def __init__(self, s: Settings, db: Database, store: CandleStore, now_ms):
        self.s, self.db, self.store, self.now_ms = s, db, store, now_ms
        self.ms = TF_MS[s.base_tf]

    async def collect(self) -> int:
        """One row for each market, strategy, side and bar. A scan can store the same signal again after a restart."""
        now, tf = self.now_ms(), self.s.base_tf
        since = now - (self.s.history_bars - WARM) * self.ms
        sig = await self.db.rows(select(StrategySignal).where(StrategySignal.bar >= since, StrategySignal.bar <= now - 1.25 * self.ms)
                                 .order_by(StrategySignal.id))
        have = {(x.symbol, x.strategy, x.side, x.bar) for x in await self.db.rows(select(ShadowTrade).where(ShadowTrade.tf == tf, ShadowTrade.bar >= since))}
        new: dict[tuple, list[StrategySignal]] = {}
        for x in sig:
            k = (x.symbol, x.strategy, x.side, x.bar)
            if k not in have and x.bar % self.ms == 0:
                new.setdefault(k, []).append(x)
        ids = [x.id for v in new.values() for x in v]
        ai: dict[int, AiAnalysis] = {}
        sc: dict[int, float] = {}
        for i in range(0, len(ids), 500):
            part = ids[i:i + 500]
            ai |= {x.signal_id: x for x in await self.db.rows(select(AiAnalysis).where(AiAnalysis.signal_id.in_(part), AiAnalysis.status == "ok"))}
            sc |= {x.signal_id: x.score for x in await self.db.rows(select(OpportunityScore).where(OpportunityScore.signal_id.in_(part)))}
        out = []
        for k, v in new.items():
            x = next((y for y in v if y.status == "ordered"), None) or next((y for y in v if y.id in ai), v[0])
            a = next((ai[y.id] for y in (x, *v) if y.id in ai), None)
            out.append(ShadowTrade(ts=x.ts, symbol=k[0], strategy=k[1], side=k[2], tf=tf, bar=k[3], entry=x.entry, stop=x.stop, score=sc.get(x.id),
                                   status=x.status, ai_decision=a.decision if a else "", ai_confidence=a.confidence if a else None))
        if out:
            async with self.db.session() as s:
                s.add_all(out)
                await s.commit()
        return len(out)

    async def update(self) -> None:
        by: dict[str, list[ShadowTrade]] = {}
        for x in await self.db.rows(select(ShadowTrade).where(ShadowTrade.state == "OPEN", ShadowTrade.tf == self.s.base_tf)):
            by.setdefault(x.symbol, []).append(x)
        for sym, xs in by.items():
            rows = [self.store.get(sym, tf).rows.copy() for tf in (self.s.base_tf, *HTF[self.s.base_tf])]
            if min(len(r) for r in rows) < 2:  # not followed any more by the scanner
                old = self.now_ms() - self.s.history_bars * self.ms
                got = [(x, {"state": "NO_DATA"}) for x in xs if x.bar < old]
            else:
                got = await asyncio.to_thread(self._follow, rows, xs)
            for x, d in got:
                if d:
                    for k, v in d.items():
                        setattr(x, k, v)
                    await self.db.save(x)

    def _follow(self, rows: list[np.ndarray], xs: list[ShadowTrade]) -> list[tuple[ShadowTrade, dict]]:
        f = Frame(self.s.base_tf, *rows)
        return [(x, follow(self.s, f, x)) for x in xs]

    async def run(self) -> None:
        """Never raises: a problem here must not look like an engine problem."""
        while True:
            try:
                await self.collect()
                await self.update()
            except Exception:
                log.exception("signals could not be followed")
            await asyncio.sleep(EVERY_S)

    async def view(self) -> dict:
        rows = await self.db.rows(select(ShadowTrade).where(ShadowTrade.tf == self.s.base_tf).order_by(ShadowTrade.bar.desc(), ShadowTrade.id.desc()))
        g: dict[str, list[ShadowTrade]] = {k: [] for k in ("ai_yes", "ai_no", "low_score", "other")}
        for x in rows:
            g[group(x, self.s)].append(x)
        fig = {k: figures(v) for k, v in g.items()}
        return {"groups": fig, "conclusion": conclusion(fig["ai_no"]), "enough": ENOUGH, "min_score": self.s.min_score, "ts": time.time(),
                "since": min((x.bar for x in rows), default=None),
                "recent": [{"symbol": x.symbol, "side": x.side, "strategy": x.strategy, "bar": x.bar, "score": x.score, "status": x.status,
                            "ai": x.ai_decision or None, "confidence": x.ai_confidence, "group": group(x, self.s), "state": x.state, "r": x.r,
                            "closed": x.closed, "reason": x.reason} for x in rows if x.ai_decision][:60]}
