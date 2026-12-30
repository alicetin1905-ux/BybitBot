"""Feature frame shared by the live scanner and the backtester."""
from __future__ import annotations

import numpy as np

from app.market.candles import TF_MS
from app.quant import indicators as ta

# Base timeframe -> the two higher timeframes used for context ("h1" and "h4" below, whatever their real length).
HTF = {"5": ("60", "240"), "15": ("60", "240"), "30": ("60", "240"), "60": ("240", "D")}
LABEL = {"5": "5m", "15": "15m", "30": "30m", "60": "1H", "240": "4H", "D": "1D"}


def history_needed(base_tf: str) -> dict[str, int]:
    a, b = HTF[base_tf]
    return {base_tf: 260, a: 210, b: 55}


REGIMES = ["Sideways", "Strong bullish trend", "Weak bullish trend", "Strong bearish trend", "Weak bearish trend",
           "High volatility", "Low volatility", "Volatility expansion", "Volatility compression",
           "Breakout environment", "Reversal environment", "Unstable environment"]
R = {n: i for i, n in enumerate(REGIMES)}


class TF:
    """Indicators of one timeframe."""

    def __init__(self, rows: np.ndarray):
        self.t, self.o, self.h, self.l, self.c, self.v, self.q = rows.T
        h, lo, c = self.h, self.l, self.c
        self.ema20, self.ema50, self.ema200 = ta.ema(c, 20), ta.ema(c, 50), ta.ema(c, 200)
        self.atr = ta.atr(h, lo, c)
        self.adx, self.pdi, self.ndi = ta.adx(h, lo, c)
        self.rsi = ta.rsi(c)
        self.sh, self.psh, self.sl, self.psl = ta.swings(h, lo)

    def trend_dir(self) -> np.ndarray:
        """+1 / -1 / 0 from EMA order and price location."""
        up = (self.ema20 > self.ema50) & (self.c > self.ema50)
        dn = (self.ema20 < self.ema50) & (self.c < self.ema50)
        return up.astype(int) - dn.astype(int)


class Frame:
    """All features at base-bar resolution. Higher timeframes are joined on the last bar that had CLOSED."""

    def __init__(self, base_tf: str, base: np.ndarray, h1: np.ndarray, h4: np.ndarray):
        self.tf = base_tf
        b = self.b = TF(base)
        self.n = len(b.t)
        with np.errstate(divide="ignore", invalid="ignore"):
            o, h, lo, c, v = b.o, b.h, b.l, b.c, b.v
            self.macd = ta.macd_hist(c)
            self.vwap = ta.session_vwap(b.t, h, lo, c, v)
            self.pdh, self.pdl = ta.prev_day_levels(b.t, h, lo)
            self.don_h, self.don_l = ta.shift(ta.rmax(h, 20)), ta.shift(ta.rmin(lo, 20))
            self.vol_ratio = v / ta.shift(ta.sma(v, 20))
            rng = h - lo
            self.body = np.where(rng > 0, (c - o) / rng, 0.0)  # signed
            self.up_wick = np.where(rng > 0, (h - np.maximum(o, c)) / rng, 0.0)
            self.dn_wick = np.where(rng > 0, (np.minimum(o, c) - lo) / rng, 0.0)
            self.range_atr = rng / ta.shift(b.atr)
            self.roc = c / ta.shift(c, 10) - 1
            self.roc_atr = (c - ta.shift(c, 10)) / b.atr
            self.atr_pct = b.atr / c
            self.atr_rank = ta.rank_pct(self.atr_pct, 200)
            mid, sd = ta.sma(c, 20), ta.std(c, 20)
            self.bbw = 4 * sd / mid
            self.bbw_rank = ta.rank_pct(self.bbw, 200)
            self.squeeze_age = ta.last_true_age(self.bbw_rank < 0.2)
            # Higher timeframes
            close_t = b.t + TF_MS[base_tf]
            self.h1, self.h4 = TF(h1), TF(h4)
            self.htf = HTF[base_tf]
            self.i1 = np.searchsorted(h1[:, 0] + TF_MS[self.htf[0]], close_t, side="right") - 1
            self.i4 = np.searchsorted(h4[:, 0] + TF_MS[self.htf[1]], close_t, side="right") - 1
            self.h1_dir, self.h1_adx = self.at1(self.h1.trend_dir()), self.at1(self.h1.adx)
            self.h1_rsi = self.at1(self.h1.rsi)
            self.h4_dir = self.at4(self.h4.trend_dir())
            self.ret_24h = c / ta.shift(c, 86_400_000 // TF_MS[base_tf]) - 1
        self.structure = ((b.sh > b.psh) & (b.sl > b.psl)).astype(int) - ((b.sh < b.psh) & (b.sl < b.psl)).astype(int)
        self.regime, self.vol_state, self.trend = self._regime()
        self.ready = ~(np.isnan(b.ema200) | np.isnan(self.bbw_rank) | np.isnan(self.atr_rank) | np.isnan(self.h1_adx)
                       | np.isnan(self.at1(self.h1.ema200)) | np.isnan(self.at4(self.h4.ema50)) | np.isnan(b.psh)
                       | np.isnan(b.psl) | np.isnan(self.pdh))

    def _at(self, x: np.ndarray, idx: np.ndarray) -> np.ndarray:
        if not len(x):
            return np.full(self.n, np.nan)
        return np.where(idx >= 0, x[np.maximum(idx, 0)].astype(float), np.nan)

    def at1(self, x): return self._at(x, self.i1)
    def at4(self, x): return self._at(x, self.i4)

    def _regime(self):
        """Measured regime per bar, from most to least urgent."""
        b, n = self.b, self.n
        d1, adx1 = np.nan_to_num(self.h1_dir), np.nan_to_num(self.h1_adx)
        e200 = self.at1(self.h1.ema200)
        side200 = np.sign(self.b.c - e200)
        trend = np.where((adx1 >= 18) & (d1 == side200), d1, 0)
        strong = adx1 >= 28
        reg = np.full(n, R["Sideways"])
        vol = np.full(n, 0)  # -2 compression, -1 low, 0 normal, 1 expansion, 2 high
        vol[self.atr_rank < 0.1] = -1
        vol[self.bbw_rank < 0.12] = -2
        growing = self.bbw > 1.25 * ta.shift(self.bbw, 5)
        vol[(self.bbw_rank > 0.75) & growing] = 1
        vol[self.atr_rank > 0.93] = 2
        for code, name in ((-1, "Low volatility"), (-2, "Volatility compression"), (1, "Volatility expansion"),
                           (2, "High volatility")):
            reg[(trend == 0) & (vol == code)] = R[name]
        for s, word in ((1, "bullish"), (-1, "bearish")):
            reg[(trend == s) & strong] = R[f"Strong {word} trend"]
            reg[(trend == s) & ~strong] = R[f"Weak {word} trend"]
        brk = ((b.c > self.don_h) | (b.c < self.don_l)) & (self.vol_ratio > 1.4) & (self.squeeze_age <= 20)
        reg[ta.last_true_age(brk) <= 2] = R["Breakout environment"]
        extreme = ((b.rsi < 24) | (b.rsi > 76)) & (self.vol_ratio > 1.8) & (np.maximum(self.up_wick, self.dn_wick) > .45)
        reg[ta.last_true_age(extreme) <= 3] = R["Reversal environment"]
        shock = ta.last_true_age(self.range_atr > 4.5)
        churn = (self.atr_rank > 0.97) & (trend == 0)
        reg[(shock <= 3) | churn] = R["Unstable environment"]
        return reg, vol, trend.astype(int)

    def snapshot(self, i: int = -1) -> dict:
        """Human/AI-readable values at bar i."""
        i = i % self.n
        b, h1 = self.b, self.h1

        def r(x, d=4):
            x = float(x)
            return None if np.isnan(x) else round(x, d)
        j = max(int(self.i1[i]), 0)
        return {
            "price": float(b.c[i]), "ret_24h_pct": r(self.ret_24h[i] * 100, 2), "atr_pct": r(self.atr_pct[i] * 100, 3),
            "atr_rank": r(self.atr_rank[i], 2), "bb_width_rank": r(self.bbw_rank[i], 2), "rsi": r(b.rsi[i], 1),
            "adx": r(b.adx[i], 1), "macd_hist_atr": r(self.macd[i] / b.atr[i], 3), "roc10_atr": r(self.roc_atr[i], 2),
            "volume_ratio": r(self.vol_ratio[i], 2), "ema20_dist_atr": r((b.c[i] - b.ema20[i]) / b.atr[i], 2),
            "ema50_dist_atr": r((b.c[i] - b.ema50[i]) / b.atr[i], 2), "vwap_dist_atr": r((b.c[i] - self.vwap[i]) / b.atr[i], 2),
            "structure": {1: "HH/HL", -1: "LH/LL", 0: "mixed"}[int(self.structure[i])],
            "swing_high": r(b.sh[i], 10), "swing_low": r(b.sl[i], 10), "prev_day_high": r(self.pdh[i], 10),
            "prev_day_low": r(self.pdl[i], 10), "higher_timeframes": [LABEL[x] for x in self.htf],
            "htf1_trend": int(np.nan_to_num(self.h1_dir[i])),
            "htf1_adx": r(self.h1_adx[i], 1), "htf1_rsi": r(h1.rsi[j], 1), "htf2_trend": int(np.nan_to_num(self.h4_dir[i])),
            "trend": int(self.trend[i]), "regime": REGIMES[int(self.regime[i])],
            "volatility_state": {-2: "compression", -1: "low", 0: "normal", 1: "expansion", 2: "high"}[int(self.vol_state[i])]}
