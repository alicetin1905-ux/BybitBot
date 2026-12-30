import numpy as np

from app.market.candles import TF_MS

T0 = 1_699_920_000_000 // TF_MS["D"] * TF_MS["D"]


def walk(n=6000, seed=0, tf="15", vol=.004, drift=0.0, regime=True, base=100.0, t0=T0,
         liquid=False):
    """Random walk with volatility clusters and drifting phases; synthetic, for tests only."""
    r = np.random.default_rng(seed)
    v = vol * np.exp(np.cumsum(r.normal(0, .05, n)) * .2)
    d = np.repeat(r.normal(0, vol * .15, n // 150 + 1), 150)[:n] if regime else 0
    c = base * np.exp(np.cumsum(r.normal(0, 1, n) * v + d + drift))
    o = np.r_[base, c[:-1]]
    w = c * v
    h, lo = np.maximum(o, c) + w * r.exponential(.5, n), np.minimum(o, c) - w * r.exponential(.5, n)
    vol_ = r.lognormal(5, .5, n) * (1 + 60 * abs(c / o - 1))
    if liquid:
        vol_ *= r.uniform(3e5, 5e6) / vol_.mean() / base
    return np.column_stack([t0 + np.arange(n) * TF_MS[tf], o, h, lo, c, vol_, vol_ * c])
