"""Strategy library. Masks are vectorised and symmetric: s=+1 long, s=-1 short."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.quant import indicators as ta
from app.quant.features import LABEL, REGIMES, Frame, R

VERSION = "1.0.0"
LONG, SHORT = "LONG", "SHORT"


@dataclass
class Signal:
    strategy: str
    side: str
    entry: float
    stop: float
    order: str  # preferred entry order type
    regime: str
    quality: float  # 0..1 entry quality, strategy specific
    reasons: list[str]

    @property
    def risk_pct(self) -> float:
        return abs(self.entry - self.stop) / self.entry


def trend_regime(s: int, weak: bool = True) -> set[int]:
    w = "bullish" if s > 0 else "bearish"
    return {R[f"Strong {w} trend"]} | ({R[f"Weak {w} trend"]} if weak else set())


def lo_hi(f: Frame, s: int):
    """(adverse extreme, favourable extreme) of each bar for side s."""
    return (f.b.l, f.b.h) if s > 0 else (f.b.h, f.b.l)


class Strategy:
    name = ""
    order = "market"
    params: dict = {}
    description = ""

    def regimes(self, s: int) -> set[int]:
        raise NotImplementedError

    def raw(self, f: Frame, s: int) -> np.ndarray:
        raise NotImplementedError

    def stop(self, f: Frame, i: int, s: int) -> float:
        raise NotImplementedError

    def quality(self, f: Frame, i: int, s: int) -> float:
        raise NotImplementedError

    def reasons(self, f: Frame, i: int, s: int) -> list[str]:
        return []

    def mask(self, f: Frame, s: int) -> np.ndarray:
        """Raw condition, only in suitable regimes, only on the first bar of a condition."""
        with np.errstate(invalid="ignore"):
            m = self.raw(f, s) & f.ready & np.isin(f.regime, list(self.regimes(s)))
        return m & ~np.r_[False, m[:-1]]

    def signal(self, f: Frame, i: int, s: int) -> Signal | None:
        i = i % f.n
        entry, atr = float(f.b.c[i]), float(f.b.atr[i])
        stop = self.stop(f, i, s)
        dist = (entry - stop) * s
        dist = min(max(dist, 1.0 * atr), 3.0 * atr)  # neither inside noise nor absurdly wide
        if not np.isfinite(dist) or dist <= 0 or entry - s * dist <= 0:
            return None
        return Signal(self.name, LONG if s > 0 else SHORT, entry, entry - s * dist, self.order,
                      REGIMES[int(f.regime[i])], float(np.clip(self.quality(f, i, s), 0, 1)), self.reasons(f, i, s))


class Trend(Strategy):
    name, order = "trend", "market"
    params = {"max_extension_atr": 1.5, "min_adx": 18}
    description = "Continuation in an aligned higher-timeframe trend after price reclaims the 20 EMA"

    def regimes(self, s): return trend_regime(s)

    def raw(self, f, s):
        b = f.b
        reclaim = (s * (b.c - b.ema20) > 0) & (s * (ta.shift(b.c) - ta.shift(b.ema20)) <= 0)
        prior = ta.shift(b.h if s > 0 else b.l)
        return (reclaim & (s * (b.c - prior) > 0) & (s * (b.ema20 - b.ema50) > 0) & (s * (b.ema50 - b.ema200) > 0)
                & (f.h4_dir == s) & (f.structure != -s) & (b.adx > self.params["min_adx"])
                & (s * (b.c - f.vwap) > 0) & (s * (b.c - b.ema20) < self.params["max_extension_atr"] * b.atr))

    def stop(self, f, i, s):
        adverse = lo_hi(f, s)[0]
        w = adverse[max(0, i - 9):i + 1]
        return float((w.min() if s > 0 else w.max()) - s * 0.25 * f.b.atr[i])

    def quality(self, f, i, s):
        return .4 * (f.structure[i] == s) + .3 * min(f.h1_adx[i] / 35, 1) + .3 * min(f.vol_ratio[i] / 1.5, 1)

    def reasons(self, f, i, s):
        return [f"{LABEL[f.htf[0]]} and {LABEL[f.htf[1]]} trend aligned", "reclaimed EMA20 and broke the prior bar",
                f"{LABEL[f.htf[0]]} ADX {f.h1_adx[i]:.0f}"]


class Breakout(Strategy):
    name, order = "breakout", "market"
    params = {"min_volume": 1.6, "min_body": 0.55, "max_extension_atr": 1.0, "max_squeeze_age": 24}
    description = "Close through a consolidation or previous-day extreme on expanding volume, without chasing"

    def regimes(self, s):
        return {R["Breakout environment"], R["Volatility expansion"]} | trend_regime(s)

    def level(self, f, s): return f.don_h if s > 0 else f.don_l

    def raw(self, f, s):
        b, p, lv = f.b, self.params, self.level(f, s)
        day = f.pdh if s > 0 else f.pdl
        fresh = s * (ta.shift(b.c) - lv) <= 0
        near_day = abs(lv - day) < b.atr  # range extreme coincides with the daily extreme
        setup = (f.squeeze_age <= p["max_squeeze_age"]) | near_day
        return ((s * (b.c - lv) > 0) & fresh & setup & (f.vol_ratio > p["min_volume"]) & (s * f.body > p["min_body"])
                & (s * (b.c - lv) < p["max_extension_atr"] * b.atr) & (f.h4_dir != -s) & (f.range_atr < 3))

    def stop(self, f, i, s):
        return float(self.level(f, s)[i] - s * 1.0 * f.b.atr[i])

    def quality(self, f, i, s):
        ext = s * (f.b.c[i] - self.level(f, s)[i]) / f.b.atr[i]
        return .4 * min(f.vol_ratio[i] / 3, 1) + .3 * abs(f.body[i]) + .3 * (1 - min(ext, 1))

    def reasons(self, f, i, s):
        return [f"closed through the 20-bar range at {self.level(f, s)[i]:.6g}", f"volume {f.vol_ratio[i]:.1f}x average",
                f"{int(f.squeeze_age[i])} bars since compression"]


class Pullback(Strategy):
    name, order = "pullback", "limit"
    params = {"min_depth_atr": 1.2, "rsi_reset": 48}
    description = "Retest of EMA50 or VWAP inside a trend with momentum recovering"

    def regimes(self, s): return trend_regime(s)

    def raw(self, f, s):
        b = f.b
        adverse, fav = lo_hi(f, s)
        ext = ta.rmin(s * adverse, 4)  # deepest point of the last 4 bars, in side-adjusted terms
        touched = (ext <= s * b.ema50 + .25 * b.atr) | (ext <= s * f.vwap + .1 * b.atr)
        held = ext > s * b.ema200
        depth = ta.rmax(s * fav, 20) - ext > self.params["min_depth_atr"] * b.atr
        rs = 50 + s * (b.rsi - 50)
        reset = ta.rmin(rs, 5) < self.params["rsi_reset"]
        turning = (rs > ta.shift(rs)) & (s * (f.macd - ta.shift(f.macd)) > 0) & (s * f.body > .3)
        return (touched & held & depth & reset & turning & (s * (b.c - b.ema50) > 0) & (s * (b.ema50 - b.ema200) > 0)
                & (f.h4_dir == s) & (s * (b.c - b.ema20) < b.atr))

    def stop(self, f, i, s):
        adverse = lo_hi(f, s)[0]
        w = adverse[max(0, i - 5):i + 1]
        return float((w.min() if s > 0 else w.max()) - s * 0.3 * f.b.atr[i])

    def quality(self, f, i, s):
        return (.35 * min(f.h1_adx[i] / 35, 1) + .35 * (f.structure[i] == s)
                + .3 * float(f.vol_ratio[i] > f.vol_ratio[max(i - 1, 0)]))

    def reasons(self, f, i, s):
        return ["pullback into EMA50/VWAP held above EMA200" if s > 0 else "bounce into EMA50/VWAP held below EMA200",
                f"RSI turning at {f.b.rsi[i]:.0f}", "MACD histogram recovering"]


class Momentum(Strategy):
    name, order = "momentum", "market"
    params = {"min_volume": 2.0, "min_roc_atr": 2.0, "max_roc_atr": 6.0, "rsi_max": 78}
    description = "Accelerating move with volume, before exhaustion readings"

    def regimes(self, s):
        return trend_regime(s) | {R["Volatility expansion"], R["Breakout environment"]}

    def raw(self, f, s):
        b, p = f.b, self.params
        rs = 50 + s * (b.rsi - 50)
        roc = s * f.roc_atr
        accel = s * (f.macd - ta.shift(f.macd)) > 0
        wick = f.up_wick if s > 0 else f.dn_wick
        return ((f.vol_ratio > p["min_volume"]) & (roc > p["min_roc_atr"]) & (roc < p["max_roc_atr"]) & (rs > 58)
                & (rs < p["rsi_max"]) & accel & (s * f.body > .6) & (wick < .25) & (f.h1_dir == s)
                & (s * (b.c - b.ema20) < 2.5 * b.atr) & (s * f.ret_24h > 0))

    def stop(self, f, i, s):
        return float(f.b.c[i] - s * 1.6 * f.b.atr[i])

    def quality(self, f, i, s):
        rs = 50 + s * (f.b.rsi[i] - 50)
        return .4 * min(f.vol_ratio[i] / 4, 1) + .3 * abs(f.body[i]) + .3 * (1 - max(rs - 65, 0) / 15)

    def reasons(self, f, i, s):
        return [f"volume {f.vol_ratio[i]:.1f}x average", f"{f.roc_atr[i]:+.1f} ATR in 10 bars", f"RSI {f.b.rsi[i]:.0f}"]


class Reversal(Strategy):
    name, order = "reversal", "market"
    params = {"min_volume": 1.6, "min_wick": 0.4, "rsi": 35}
    description = "Failed break of a swing or daily extreme with divergence, volume and confirmation"

    def regimes(self, s):
        # Never against a strong trend.
        return {R[n] for n in ("Sideways", "High volatility", "Volatility expansion", "Reversal environment",
                               "Low volatility")} | trend_regime(s)

    def raw(self, f, s):
        b, p = f.b, self.params
        adverse, _ = lo_hi(f, s)
        rs = 50 + s * (b.rsi - 50)
        swing, day = (b.sl, f.pdl) if s > 0 else (b.sh, f.pdh)
        wick = f.dn_wick if s > 0 else f.up_wick

        def swept(level): return (s * (adverse - level) < 0) & (s * (b.c - level) > 0)
        sweep = (swept(ta.shift(swing)) | swept(day)) & (wick > p["min_wick"]) & (f.vol_ratio > p["min_volume"])
        oversold = ta.rmin(rs, 4) < p["rsi"]
        diverging = rs > ta.shift(ta.rmin(rs, 20)) + 3
        # Confirmation: the bar after the sweep closes beyond the sweep bar's close, in our direction.
        prev = ta.shift((sweep & oversold & diverging).astype(float)) == 1
        return prev & (s * (b.c - ta.shift(b.c)) > 0) & (s * f.body > .3) & (f.h4_dir != -s)

    def stop(self, f, i, s):
        adverse = lo_hi(f, s)[0]
        w = adverse[max(0, i - 2):i + 1]
        return float((w.min() if s > 0 else w.max()) - s * 0.3 * f.b.atr[i])

    def quality(self, f, i, s):
        wick = (f.dn_wick if s > 0 else f.up_wick)[max(i - 1, 0)]
        return .5 * wick + .5 * min(f.vol_ratio[max(i - 1, 0)] / 3, 1)

    def reasons(self, f, i, s):
        return ["swept a prior extreme and closed back inside", "RSI divergence", "next bar confirmed"]


LIBRARY: dict[str, Strategy] = {s.name: s for s in (Trend(), Breakout(), Pullback(), Momentum(), Reversal())}


def scan(f: Frame, enabled: list[str], i: int = -1) -> list[Signal]:
    """Signals at bar i. Opposite-side signals on the same bar cancel each other: no trade."""
    out = []
    for name in enabled:
        st = LIBRARY[name]
        for s in (1, -1):
            if st.mask(f, s)[i]:
                sig = st.signal(f, i, s)
                if sig:
                    out.append(sig)
    return [] if len({x.side for x in out}) > 1 else out
