"""Confirmed-candle store. In-progress candles never enter a series, so signals cannot see them."""
from __future__ import annotations

from collections.abc import Iterable

import numpy as np

MIN = 60_000
TF_MS = {"1": MIN, "3": 3 * MIN, "5": 5 * MIN, "15": 15 * MIN, "30": 30 * MIN, "60": 60 * MIN, "240": 240 * MIN,
         "D": 1440 * MIN}
COLS = ("t", "o", "h", "l", "c", "v", "q")  # q = turnover in USDT


class BadCandle(ValueError):
    pass


def check_row(r: np.ndarray, tf_ms: int) -> None:
    t, o, h, lo, c, v, q = r
    if not np.all(np.isfinite(r)) or min(o, h, lo, c) <= 0 or v < 0 or q < 0:
        raise BadCandle(f"invalid values {r.tolist()}")
    if h < max(o, c, lo) or lo > min(o, c):
        raise BadCandle(f"inconsistent OHLC {r.tolist()}")
    if int(t) % tf_ms:
        raise BadCandle(f"misaligned start {int(t)}")


class Series:
    """Fixed-capacity, contiguous, ascending candle buffer."""

    def __init__(self, tf: str, cap: int):
        self.tf, self.ms, self.cap = tf, TF_MS[tf], cap
        self.buf = np.empty((cap * 2, 7))
        self.lo = self.hi = 0

    def __len__(self) -> int:
        return self.hi - self.lo

    @property
    def rows(self) -> np.ndarray:
        return self.buf[self.lo:self.hi]

    @property
    def last_start(self) -> int:
        return int(self.buf[self.hi - 1, 0]) if len(self) else 0

    @property
    def last_close_time(self) -> int:
        return self.last_start + self.ms if len(self) else 0

    def append(self, row: np.ndarray) -> bool:
        """Append the next candle. Returns False (without changes) when it would create a gap."""
        check_row(row, self.ms)
        t = int(row[0])
        if len(self):
            if t == self.last_start:
                self.buf[self.hi - 1] = row
                return True
            if t < self.last_start:
                return True  # already known
            if t != self.last_start + self.ms:
                return False
        if self.hi == len(self.buf):
            keep = self.rows[-(self.cap - 1):].copy()
            self.buf[:len(keep)] = keep
            self.lo, self.hi = 0, len(keep)
        self.buf[self.hi] = row
        self.hi += 1
        if len(self) > self.cap:
            self.lo += 1
        return True

    def merge(self, rows: np.ndarray) -> None:
        """Merge confirmed rows; keeps the newest contiguous run."""
        if not len(rows):
            return
        for r in rows:
            check_row(r, self.ms)
        both = {int(r[0]): r for r in self.rows}
        both |= {int(r[0]): r for r in rows}
        out = np.array([both[k] for k in sorted(both)])
        breaks = np.flatnonzero(np.diff(out[:, 0]) != self.ms)
        if len(breaks):
            out = out[breaks[-1] + 1:]
        out = out[-self.cap:]
        self.buf[:len(out)] = out
        self.lo, self.hi = 0, len(out)


def parse_klines(raw: Iterable[Iterable], tf: str, now_ms: int) -> np.ndarray:
    """Exchange klines -> array, dropping any candle that has not closed yet."""
    rows = np.array([[float(x) for x in r] for r in raw], dtype=float).reshape(-1, 7)
    return rows[rows[:, 0] + TF_MS[tf] <= now_ms]


def aggregate(rows: np.ndarray) -> np.ndarray:
    return np.array([rows[0, 0], rows[0, 1], rows[:, 2].max(), rows[:, 3].min(), rows[-1, 4], rows[:, 5].sum(),
                     rows[:, 6].sum()])


def resample(rows: np.ndarray, src: str, dst: str) -> np.ndarray:
    """Vectorised resample; only complete buckets are returned."""
    n = TF_MS[dst] // TF_MS[src]
    if not len(rows):
        return rows
    b = (rows[:, 0] // TF_MS[dst]).astype(np.int64)
    starts = np.flatnonzero(np.r_[True, b[1:] != b[:-1]])
    counts = np.diff(np.r_[starts, len(rows)])
    out = np.column_stack([
        b[starts] * TF_MS[dst], rows[starts, 1], np.maximum.reduceat(rows[:, 2], starts),
        np.minimum.reduceat(rows[:, 3], starts), rows[starts + counts - 1, 4],
        np.add.reduceat(rows[:, 5], starts), np.add.reduceat(rows[:, 6], starts)])
    return out[counts == n]


class CandleStore:
    def __init__(self, tfs: tuple[str, ...], bars: int):
        self.tfs, self.bars = tfs, bars
        self.series: dict[tuple[str, str], Series] = {}
        self.live: dict[str, np.ndarray] = {}
        self.repair: set[tuple[str, str]] = set()
        self.rejected = 0

    def get(self, symbol: str, tf: str) -> Series:
        k = (symbol, tf)
        if k not in self.series:
            self.series[k] = Series(tf, 300 if tf == "1" else self.bars)
        return self.series[k]

    def load(self, symbol: str, tf: str, rows: np.ndarray) -> None:
        self.get(symbol, tf).merge(rows)
        self.repair.discard((symbol, tf))

    def on_minute(self, symbol: str, row: np.ndarray, confirmed: bool) -> list[str]:
        """Feed a 1m update. Returns the higher timeframes that closed with it."""
        try:
            check_row(row, MIN)
        except BadCandle:
            self.rejected += 1
            return []
        if not confirmed:
            self.live[symbol] = row
            return []
        base = self.get(symbol, "1")
        if not base.append(row):
            self.repair.add((symbol, "1"))
            base.lo = base.hi = 0  # restart the contiguous run; the gap itself is filled by REST
            base.append(row)
        closed = []
        end = int(row[0]) + MIN
        for tf in self.tfs:
            if end % TF_MS[tf]:
                continue
            closed.append(tf)
            n = TF_MS[tf] // MIN
            part = base.rows[-n:]
            ser = self.get(symbol, tf)
            complete = len(part) == n and int(part[0, 0]) == end - TF_MS[tf]
            if not complete or not len(ser) or not ser.append(aggregate(part)):
                self.repair.add((symbol, tf))
        return closed

    def problem(self, symbol: str, now_ms: int, need: dict[str, int]) -> str | None:
        """Reason why this symbol's data must not be used for signals, or None."""
        for tf, n in need.items():
            if (symbol, tf) in self.repair:
                return f"gap in {tf} candles"
            ser = self.series.get((symbol, tf))
            if ser is None or len(ser) < n:
                return f"insufficient {tf} history ({len(ser) if ser else 0}/{n})"
            if now_ms - ser.last_close_time >= ser.ms + 20_000:
                return f"stale {tf} candles"
        return None

    def drop(self, symbol: str) -> None:
        for k in [k for k in self.series if k[0] == symbol]:
            del self.series[k]
        self.live.pop(symbol, None)
        self.repair = {k for k in self.repair if k[0] != symbol}
