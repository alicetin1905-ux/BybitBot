"""Exit rules as pure functions, shared by live management, paper trading and backtests."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.config import ExitConfig
from app.quant.features import Frame


@dataclass
class ExitState:
    side: str
    entry: float
    initial_stop: float
    stop: float
    tp_done: int = 0
    bars: int = 0

    @property
    def s(self) -> int:
        return 1 if self.side == "LONG" else -1

    @property
    def r(self) -> float:
        return abs(self.entry - self.initial_stop)

    def tighten(self, new: float) -> float:
        """A stop may only ever move in the position's favour."""
        return max(self.stop, new) if self.s > 0 else min(self.stop, new)


def stop_after_targets(st: ExitState, ex: ExitConfig, cost_frac: float) -> float:
    """Stop implied by the number of targets already filled."""
    new = st.stop
    if st.tp_done >= 1 and ex.breakeven_after_tp1:
        new = st.tighten(st.entry * (1 + st.s * cost_frac))
    if st.tp_done >= 2 and ex.lock_r_after_tp2 > 0:
        new = st.tighten(st.entry + st.s * ex.lock_r_after_tp2 * st.r)
    return new


def on_bar(st: ExitState, f: Frame, i: int, ex: ExitConfig) -> tuple[float, str | None]:
    """After a confirmed bar: (new stop, reason to close at market or None)."""
    i = i % f.n
    b, s = f.b, st.s
    c, atr = float(b.c[i]), float(b.atr[i])
    stop = st.stop
    if st.tp_done >= 2 and ex.trail_atr_after_tp2 > 0 and np.isfinite(atr):
        trail = c - s * ex.trail_atr_after_tp2 * atr
        if (c - trail) * s > 0:
            stop = st.tighten(trail)
    if st.bars >= ex.max_hold_bars:
        return stop, "time"
    if ex.structure_exit and st.bars >= 4 and f.structure[i] == -s and f.h1_dir[i] == -s and s * (c - b.ema50[i]) < 0:
        return stop, "structure"
    rs = 50 + s * (b.rsi[i] - 50)
    if ex.momentum_exit and st.tp_done == 0 and st.bars >= 16 and rs < 38 and s * (c - b.ema50[i]) < 0:
        return stop, "momentum"
    return stop, None
