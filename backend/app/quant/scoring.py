"""Opportunity score 0..100. A ranking aid, not a probability of profit."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.quant.features import Frame
from app.quant.strategies import Signal

WEIGHTS = {"trend_alignment": 14, "momentum": 9, "volume_expansion": 8, "relative_strength": 8, "market_structure": 8,
           "liquidity": 6, "spread": 5, "volatility": 6, "entry_quality": 12, "reward_risk": 7, "regime_fit": 7,
           "btc_context": 5, "funding": 3, "execution_cost": 7, "order_book": 3}


@dataclass
class Context:
    """Live-only inputs are None when unavailable; their weight is then redistributed, never guessed."""
    rs_rank: float | None = None  # 0..1 rank of 24h return in the universe
    btc_corr: float | None = None
    btc_trend: int | None = None
    turnover_24h: float | None = None
    spread_bps: float | None = None
    funding: float | None = None
    imbalance: float | None = None


def _c(x: float) -> float:
    return float(np.clip(x, 0, 1))


def score(f: Frame, i: int, sig: Signal, ctx: Context, cost_bps: float, net_rr: float) -> tuple[float, dict]:
    i = i % f.n
    s = 1 if sig.side == "LONG" else -1
    b = f.b
    rs = 50 + s * (b.rsi[i] - 50)
    parts: dict[str, float | None] = {
        "trend_alignment": _c(.5 + .2 * s * f.h1_dir[i] + .2 * s * f.h4_dir[i] + .1 * s * np.sign(b.ema20[i] - b.ema50[i])),
        "momentum": _c(.5 + s * f.roc_atr[i] / 8) * (.5 if rs > 80 else 1),
        "volume_expansion": _c((f.vol_ratio[i] - .5) / 2),
        "market_structure": .5 + .5 * s * int(f.structure[i]),
        "volatility": _c(1 - abs(f.atr_rank[i] - .55) * 1.6),
        "entry_quality": sig.quality,
        "reward_risk": _c((net_rr - 1) / 1.5),
        "regime_fit": 1.0 if "Strong" in sig.regime or "Breakout" in sig.regime else .6,
        "execution_cost": _c(1 - cost_bps / 1e4 / sig.risk_pct / .35),  # round-trip cost as a share of 1R
        "relative_strength": None if ctx.rs_rank is None else (ctx.rs_rank if s > 0 else 1 - ctx.rs_rank),
        "liquidity": None if ctx.turnover_24h is None else _c((np.log10(max(ctx.turnover_24h, 1)) - 6.5) / 2.5),
        "spread": None if ctx.spread_bps is None else _c(1 - ctx.spread_bps / 12),
        "btc_context": None if ctx.btc_corr is None or ctx.btc_trend is None
        else _c(.5 + .5 * s * ctx.btc_trend * ctx.btc_corr),
        "funding": None if ctx.funding is None else _c(.6 - s * ctx.funding / .001),
        "order_book": None if ctx.imbalance is None else _c(.5 + .5 * s * ctx.imbalance)}
    avail = {k: float(v) for k, v in parts.items() if v is not None and np.isfinite(v)}
    total = sum(WEIGHTS[k] for k in avail)
    val = 100 * sum(WEIGHTS[k] * v for k, v in avail.items()) / total
    comp = {k: {"value": None if k not in avail else round(avail[k], 3), "weight": WEIGHTS[k]} for k in WEIGHTS}
    return round(val, 1), comp
