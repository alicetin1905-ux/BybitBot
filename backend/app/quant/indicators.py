"""Causal indicators: element i depends only on elements <= i. NaN until enough history exists."""
from __future__ import annotations

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view


def ema(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    a, v = 2 / (n + 1), float(x[:n].mean())
    out[n - 1] = v
    for i, xi in enumerate(x[n:].tolist(), n):
        v += a * (xi - v)
        out[i] = v
    return out


def wilder(x: np.ndarray, n: int, start: int = 0) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) < start + n:
        return out
    v = float(x[start:start + n].mean())
    out[start + n - 1] = v
    for i, xi in enumerate(x[start + n:].tolist(), start + n):
        v += (xi - v) / n
        out[i] = v
    return out


def _roll(x: np.ndarray, n: int, fn) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) >= n:
        out[n - 1:] = fn(sliding_window_view(x, n), axis=1)
    return out


def sma(x, n): return _roll(x, n, np.mean)
def std(x, n): return _roll(x, n, np.std)
def rmax(x, n): return _roll(x, n, np.max)
def rmin(x, n): return _roll(x, n, np.min)


def shift(x: np.ndarray, k: int = 1) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) > k:
        out[k:] = x[:-k]
    return out


def rank_pct(x: np.ndarray, n: int) -> np.ndarray:
    """Share of the last n values that are <= the current one."""
    out = np.full(len(x), np.nan)
    if len(x) >= n:
        w = sliding_window_view(x, n)
        r = (w <= w[:, -1:]).mean(axis=1)
        out[n - 1:] = np.where(np.isnan(w).any(axis=1), np.nan, r)
    return out


def rsi(c: np.ndarray, n: int = 14) -> np.ndarray:
    d = np.diff(c, prepend=c[:1])
    up, dn = wilder(np.maximum(d, 0), n, 1), wilder(np.maximum(-d, 0), n, 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        r = 100 - 100 / (1 + up / dn)
    return np.where(dn == 0, np.where(up == 0, 50.0, 100.0), r) if len(c) > n else np.full(len(c), np.nan)


def true_range(h, lo, c):
    pc = np.r_[c[:1], c[:-1]]
    return np.maximum(h - lo, np.maximum(abs(h - pc), abs(lo - pc)))


def atr(h, lo, c, n=14): return wilder(true_range(h, lo, c), n)


def adx(h, lo, c, n: int = 14) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    up, dn = np.diff(h, prepend=h[:1]), -np.diff(lo, prepend=lo[:1])
    pdm, ndm = np.where((up > dn) & (up > 0), up, 0.0), np.where((dn > up) & (dn > 0), dn, 0.0)
    tr = wilder(true_range(h, lo, c), n, 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        pdi, ndi = 100 * wilder(pdm, n, 1) / tr, 100 * wilder(ndm, n, 1) / tr
        dx = np.nan_to_num(100 * abs(pdi - ndi) / (pdi + ndi))
    return wilder(dx, n, n), pdi, ndi


def macd(c, fast=12, slow=26, sig=9) -> tuple[np.ndarray, np.ndarray]:
    """(line, signal). Empty until there are enough bars for both."""
    m, line, signal = ema(c, fast) - ema(c, slow), np.full(len(c), np.nan), np.full(len(c), np.nan)
    if len(c) > slow + sig:
        line[slow - 1:], signal[slow - 1:] = m[slow - 1:], ema(m[slow - 1:], sig)
    return line, signal


def macd_hist(c, fast=12, slow=26, sig=9):
    line, signal = macd(c, fast, slow, sig)
    return line - signal


def session_vwap(t, h, lo, c, v) -> np.ndarray:
    """VWAP anchored at 00:00 UTC."""
    day = (t // 86_400_000).astype(np.int64)
    tp = (h + lo + c) / 3
    pv, cv = np.cumsum(tp * v), np.cumsum(v)
    first = np.r_[True, day[1:] != day[:-1]]
    idx = np.maximum.accumulate(np.where(first, np.arange(len(t)), 0))
    bpv, bcv = np.r_[0, pv][idx], np.r_[0, cv][idx]
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(cv - bcv > 0, (pv - bpv) / (cv - bcv), tp)


def prev_day_levels(t, h, lo) -> tuple[np.ndarray, np.ndarray]:
    day = (t // 86_400_000).astype(np.int64)
    ph, pl = np.full(len(t), np.nan), np.full(len(t), np.nan)
    starts = np.flatnonzero(np.r_[True, day[1:] != day[:-1]])
    ends = np.r_[starts[1:], len(t)]
    for k in range(1, len(starts)):
        a, b = starts[k - 1], ends[k - 1]
        if k == 1 and t[a] % 86_400_000:
            continue  # first day is incomplete
        ph[starts[k]:ends[k]], pl[starts[k]:ends[k]] = h[a:b].max(), lo[a:b].min()
    return ph, pl


def ffill(x: np.ndarray) -> np.ndarray:
    idx = np.maximum.accumulate(np.where(~np.isnan(x), np.arange(len(x)), 0))
    return x[idx]


def swings(h: np.ndarray, lo: np.ndarray, k: int = 3):
    """Fractal pivots, reported only k bars later, when they are confirmed.

    Returns (last_high, previous_high, last_low, previous_low), each known at bar i."""
    n = len(h)
    res = []
    for x, fn in ((h, np.max), (lo, np.min)):
        last = np.full(n, np.nan)
        prev = np.full(n, np.nan)
        if n > 2 * k:
            w = sliding_window_view(x, 2 * k + 1)
            piv = np.flatnonzero(w[:, k] == fn(w, axis=1)) + k
            keep = piv[np.r_[True, np.diff(piv) > 1]] if len(piv) else piv
            vals = x[keep]
            last[keep + k] = vals
            prev[(keep + k)[1:]] = vals[:-1]
        res += [ffill(last), ffill(prev)]
    return tuple(res)


def last_true_age(m: np.ndarray) -> np.ndarray:
    """Bars since m was last true (large when never)."""
    i = np.arange(len(m))
    last = np.maximum.accumulate(np.where(m, i, -10_000))
    return i - last
