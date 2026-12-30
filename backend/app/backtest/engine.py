"""Event-driven portfolio backtest using the live feature, scoring, risk and exit code.

Execution assumptions (deliberately pessimistic):
- decisions on bar close, market entries at the next open plus slippage; limit entries only fill if price trades
  THROUGH the limit during the next bar
- stop and target inside the same bar: the stop is assumed to have come first
- gaps fill at the open, not at the stop price
- taker fee on stops, market entries and discretionary exits; maker fee on targets (which must be traded through)
- funding: the assumed rate is charged against BOTH sides every 8 hours
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal

import numpy as np

from app.backtest.metrics import summarise
from app.config import Settings
from app.execution.exits import ExitState, on_bar, stop_after_targets
from app.market.candles import TF_MS, resample
from app.market.universe import Spec
from app.quant.correlation import rank01
from app.quant.features import HTF, Frame
from app.quant.scoring import Context, score
from app.quant.strategies import LIBRARY, Signal
from app.risk.engine import Candidate, Costs, OpenRisk, Portfolio, economics, evaluate

FUNDING_MS = 8 * 3_600_000


@dataclass
class BtConfig:
    strategies: list[str] = field(default_factory=lambda: list(LIBRARY))
    min_score: float = 70  # the live threshold without AI
    slippage: float = 0.0005
    funding_rate: float = 0.0001
    min_turnover: float = 5_000_000
    drawdown_halt: bool = False  # research runs report the drawdown instead of stopping at it


def generic_spec(symbol: str, price: float) -> Spec:
    tick = Decimal(1).scaleb(int(np.floor(np.log10(price))) - 4)
    step = Decimal(1).scaleb(-int(np.floor(np.log10(price))) - 1)
    return Spec(symbol, symbol[:-4], "Trading", tick, step, step, Decimal(10 ** 12), Decimal(10 ** 12), Decimal(5), 25, 1,
                0, 0, False, False, 480, "LinearPerpetual", "USDT", "USDT")


@dataclass
class Prepared:
    frames: dict[str, Frame]
    signals: dict[int, list[tuple[str, int, Signal]]]  # bar start -> signals decided at that bar's close
    turnover: dict[str, np.ndarray]
    t0: int
    t1: int
    ms: int


def prepare(data: dict[str, np.ndarray], tf: str = "15", src: str = "15") -> Prepared:
    """data: `src`-timeframe rows per symbol, resampled to the base timeframe `tf`."""
    frames, turn, ev = {}, {}, defaultdict(list)
    ms = TF_MS[tf]
    for sym, rows in data.items():
        base = rows if tf == src else resample(rows, src, tf)
        if len(base) < 1200:
            continue
        f = Frame(tf, base, *(resample(rows, src, h) for h in HTF[tf]))
        frames[sym] = f
        n = 86_400_000 // ms
        cs = np.r_[0, np.cumsum(f.b.q)]
        turn[sym] = np.r_[np.full(n - 1, np.nan), cs[n:] - cs[:-n]]
        for st in LIBRARY.values():
            for s in (1, -1):
                for i in np.flatnonzero(st.mask(f, s)):
                    sig = st.signal(f, int(i), s)
                    if sig:
                        ev[int(f.b.t[i])].append((sym, int(i), sig))
    if not frames:
        raise ValueError("no symbol has enough history")
    return Prepared(frames, dict(ev), turn, int(min(f.b.t[0] for f in frames.values())),
                    int(max(f.b.t[-1] for f in frames.values())), ms)


@dataclass
class Pos:
    symbol: str
    sig: Signal
    st: ExitState
    qty: float
    open: float
    margin: float
    risk: float
    tps: list[float]
    score: float
    opened: int
    fees: float = 0
    funding: float = 0
    gross: float = 0
    exit_notional: float = 0


class Backtest:
    def __init__(self, p: Prepared, s: Settings, cfg: BtConfig, start: int | None = None, end: int | None = None):
        self.p, self.s, self.cfg = p, s, cfg
        self.start, self.end = max(start or p.t0, p.t0), min(end or p.t1, p.t1)
        self.cash = s.risk.starting_balance
        self.pos: dict[str, Pos] = {}
        self.trades: list[dict] = []
        self.equity: list[tuple[int, float]] = []
        self.rejections: dict[str, int] = defaultdict(int)
        self.halt_at: int | None = None
        self.costs = Costs(s.taker_fee, s.maker_fee, cfg.slippage, cfg.funding_rate)

    def idx(self, sym: str, t: int) -> int | None:
        f = self.p.frames[sym]
        i = (t - int(f.b.t[0])) // self.p.ms
        return int(i) if 0 <= i < f.n else None

    def corr(self, t: int):
        def fn(a: str, b: str) -> float | None:
            fa, fb = self.p.frames[a], self.p.frames[b]
            ia, ib = self.idx(a, t), self.idx(b, t)
            if ia is None or ib is None:
                return None
            k = 3_600_000 // self.p.ms  # hourly returns over the last 7 days
            if min(ia, ib) < 169 * k:
                return None
            x = np.diff(np.log(fa.b.c[ia - 168 * k:ia + 1:k]))
            y = np.diff(np.log(fb.b.c[ib - 168 * k:ib + 1:k]))
            if x.std() == 0 or y.std() == 0:
                return None
            return float(np.corrcoef(x, y)[0, 1])
        return fn

    def mark(self, t: int, at: str = "c") -> float:
        eq = self.cash
        for p in self.pos.values():
            i = self.idx(p.symbol, t)
            if i is not None:
                eq += (getattr(self.p.frames[p.symbol].b, at)[i] - p.st.entry) * p.st.s * p.open
        return float(eq)

    def reduce(self, p: Pos, qty: float, price: float, fee: float, t: int, reason: str) -> None:
        qty = min(qty, p.open)
        g, f = (price - p.st.entry) * p.st.s * qty, price * qty * fee
        p.gross += g
        p.fees += f
        p.exit_notional += price * qty
        p.open -= qty
        self.cash += g - f
        if p.open <= 1e-12 * p.qty:
            net = p.gross - p.fees - p.funding
            self.trades.append({
                "symbol": p.symbol, "side": p.st.side, "strategy": p.sig.strategy, "regime": p.sig.regime,
                "entry": p.st.entry, "exit": p.exit_notional / p.qty, "qty": p.qty, "fees": p.fees, "funding": p.funding,
                "gross_pnl": p.gross, "net_pnl": net, "r": net / p.risk, "score": p.score, "opened": p.opened,
                "closed": t + self.p.ms, "bars": p.st.bars, "exit_reason": reason, "tp_done": p.st.tp_done})
            self.pos.pop(p.symbol, None)

    def step_position(self, p: Pos, t: int, i: int) -> None:
        f, s, sl = self.p.frames[p.symbol], p.st.s, self.cfg.slippage
        o, h, lo, c = (float(x[i]) for x in (f.b.o, f.b.h, f.b.l, f.b.c))
        adverse, fav = (lo, h) if s > 0 else (h, lo)
        if t % FUNDING_MS == 0 and t > p.opened:
            pay = self.cfg.funding_rate * o * p.open
            p.funding += pay
            self.cash -= pay
        p.st.bars += 1

        def stop_out():
            px = (min(o, p.st.stop) if s > 0 else max(o, p.st.stop)) * (1 - s * sl)
            why = ("stop", "breakeven stop", "locked stop")[min(p.st.tp_done, 2)]
            self.reduce(p, p.open, px, self.s.taker_fee, t, why)
        if (adverse - p.st.stop) * s <= 0:
            return stop_out()
        ex = self.s.exits
        while p.st.tp_done < 3 and (fav - p.tps[p.st.tp_done]) * s > 0:
            k = p.st.tp_done
            p.st.tp_done += 1
            self.reduce(p, p.open if k == 2 else p.qty * ex.tp_share[k], p.tps[k], self.s.maker_fee, t, f"target {k + 1}")
            if p.symbol not in self.pos:
                return None
            p.st.stop = stop_after_targets(p.st, ex, 2 * self.s.taker_fee + sl)
        if (c - p.st.stop) * s <= 0:  # the moved stop was crossed later in the same bar
            self.reduce(p, p.open, p.st.stop * (1 - s * sl), self.s.taker_fee, t, "breakeven stop")
            return None
        p.st.stop, why = on_bar(p.st, f, i, ex)
        if why:
            self.reduce(p, p.open, c * (1 - s * sl), self.s.taker_fee, t, why)
        return None

    def portfolio(self, t: int, day_start: float, peak: float) -> Portfolio:
        eq = self.mark(t)
        ps = [OpenRisk(p.symbol, p.st.side, p.open, p.st.entry, p.st.stop, p.margin * p.open / p.qty,
                       float(self.p.frames[p.symbol].b.c[i])) for p in self.pos.values()
              if (i := self.idx(p.symbol, t)) is not None]
        return Portfolio(eq, eq - sum(x.margin for x in ps), day_start, max(peak, eq), ps)

    def run(self) -> dict:
        s, ex, ms = self.s, self.s.exits, self.p.ms
        rc = s.risk if self.cfg.drawdown_halt else s.risk.model_copy(update={"max_drawdown": 0.999999})
        pending: list[tuple] = []
        day, day_start, peak = -1, self.cash, self.cash
        btc = self.p.frames.get("BTCUSDT")
        for t in range(self.start, self.end + 1, ms):
            if t // 86_400_000 != day:
                day, day_start = t // 86_400_000, self.mark(t, "o") if self.pos else self.cash
            for sym, sig, dec, sc in pending:
                i = self.idx(sym, t)
                if i is None or sym in self.pos:
                    continue
                b, sd = self.p.frames[sym].b, 1 if sig.side == "LONG" else -1
                o, r = float(b.o[i]), abs(sig.entry - sig.stop)
                if sig.order == "limit":
                    if (sig.entry - (b.l[i] if sd > 0 else b.h[i])) * sd <= 0:
                        self.rejections["limit not filled"] += 1
                        continue
                    px, fee = sig.entry, s.maker_fee
                else:
                    if abs(o - sig.entry) > s.max_entry_drift_r * r:
                        self.rejections["entry drifted"] += 1
                        continue
                    px, fee = o * (1 + sd * self.cfg.slippage), s.taker_fee
                q = float(dec.qty)
                tps = [px + sd * abs(px - sig.stop) * x for x in ex.tp_r]
                p = Pos(sym, sig, ExitState(sig.side, px, sig.stop, sig.stop), q, q, q * px / dec.leverage,
                        abs(px - sig.stop) * q, tps, sc, t, fees=px * q * fee)
                self.cash -= p.fees
                self.pos[sym] = p
            pending = []
            for p in list(self.pos.values()):
                i = self.idx(p.symbol, t)
                if i is None:  # data ended (delisted): close at the last known price
                    f = self.p.frames[p.symbol]
                    self.reduce(p, p.open, float(f.b.c[-1]) * (1 - p.st.s * self.cfg.slippage), s.taker_fee, t, "delisted")
                else:
                    self.step_position(p, t, i)
            eq = self.mark(t)
            peak = max(peak, eq)
            if self.halt_at is None and eq <= peak * (1 - s.risk.max_drawdown):
                self.halt_at = t
            if (t + ms) % 3_600_000 == 0:
                self.equity.append((t + ms, eq))
            evs = [e for e in self.p.signals.get(t, []) if e[2].strategy in self.cfg.strategies]
            if evs:
                pending = self.decide(t, evs, rc, day_start, peak, btc)
        for p in list(self.pos.values()):
            f = self.p.frames[p.symbol]
            i = self.idx(p.symbol, self.end)
            self.reduce(p, p.open, float(f.b.c[i if i is not None else -1]), s.taker_fee, self.end, "end of data")
        self.equity.append((self.end + ms, self.cash))
        m = summarise(self.trades, self.equity, s.risk.starting_balance)
        m |= {"rejections": dict(self.rejections), "drawdown_limit_hit": self.halt_at}
        return m

    def decide(self, t, evs, rc, day_start, peak, btc) -> list[tuple]:
        rets = {}
        for sym, f in self.p.frames.items():
            i = self.idx(sym, t)
            if i is not None:
                rets[sym] = float(f.ret_24h[i])
        rank = rank01(rets)
        corr = self.corr(t)
        cand = []
        for sym, i, sig in evs:
            to = float(self.p.turnover[sym][i])
            if not to >= self.cfg.min_turnover:
                self.rejections["low turnover"] += 1
                continue
            c = Candidate(sym, sig.side, sig.entry, sig.stop, generic_spec(sym, sig.entry), sig.order == "limit", to)
            _, rr, bps = economics(c, self.s.exits, self.costs)
            bt = None
            if btc is not None and (bi := self.idx("BTCUSDT", t)) is not None:
                bt = int(btc.trend[bi])
            ctx = Context(rank.get(sym), corr(sym, "BTCUSDT") if bt is not None else None, bt, to)
            sc, _ = score(self.p.frames[sym], i, sig, ctx, bps, rr)
            if sc < self.cfg.min_score:
                self.rejections["score"] += 1
                continue
            cand.append((sc, c, sig))
        cand.sort(key=lambda x: -x[0])
        port, out, seen = self.portfolio(t, day_start, peak), [], set()
        for sc, c, sig in cand:
            if c.symbol in seen:
                continue
            d = evaluate(c, port, rc, self.s.exits, self.costs, corr)
            if not d.approved:
                self.rejections[d.reasons[0].split(" (")[0]] += 1
                continue
            seen.add(c.symbol)
            out.append((c.symbol, sig, d, sc))
            port.positions.append(OpenRisk(c.symbol, c.side, float(d.qty), c.entry, c.stop, d.margin, c.entry))
            port.available -= d.margin
        return out


