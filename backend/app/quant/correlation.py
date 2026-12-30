"""Return correlations, clusters and relative strength from confirmed candles."""
from __future__ import annotations

import numpy as np


class Correlation:
    def __init__(self):
        self.symbols: list[str] = []
        self.idx: dict[str, int] = {}
        self.m = np.empty((0, 0))

    def update(self, closes: dict[str, np.ndarray], n: int = 168) -> None:
        """closes: 1H close arrays that all end at the same candle."""
        ok = {k: v[-(n + 1):] for k, v in closes.items() if len(v) > n}
        self.symbols = sorted(ok)
        self.idx = {s: i for i, s in enumerate(self.symbols)}
        if len(ok) < 2:
            self.m = np.eye(len(ok))
            return
        r = np.diff(np.log(np.array([ok[s] for s in self.symbols])), axis=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            self.m = np.nan_to_num(np.corrcoef(r))
        np.fill_diagonal(self.m, 1)

    def get(self, a: str, b: str) -> float | None:
        if a == b:
            return 1.0
        i, j = self.idx.get(a), self.idx.get(b)
        return None if i is None or j is None else float(self.m[i, j])

    def clusters(self, threshold: float = 0.75) -> dict[str, int]:
        """Greedy leader clustering: a cluster is everything correlated above threshold with its leader."""
        if not self.symbols:
            return {}
        left = set(range(len(self.symbols)))
        out: dict[str, int] = {}
        cid = 0
        while left:
            idx = np.array(sorted(left))
            sub = self.m[np.ix_(idx, idx)] >= threshold
            lead = int(np.argmax(sub.sum(axis=1)))
            members = idx[sub[lead]]
            if len(members) < 2:
                for k in left:
                    out[self.symbols[k]] = -1  # not strongly correlated with anything
                break
            for k in members:
                out[self.symbols[k]] = cid
            left -= set(members.tolist())
            cid += 1
        return out


def rank01(values: dict[str, float]) -> dict[str, float]:
    keys = [k for k, v in values.items() if v is not None and np.isfinite(v)]
    if len(keys) < 2:
        return {k: .5 for k in keys}
    order = np.argsort(np.argsort([values[k] for k in keys]))
    return {k: float(o) / (len(keys) - 1) for k, o in zip(keys, order, strict=True)}
