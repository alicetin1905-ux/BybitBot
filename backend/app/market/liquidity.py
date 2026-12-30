"""Order-book state and contextual liquidity measures. Visible size can be spoofed: context only."""
from __future__ import annotations

import time
from collections import deque


class Book:
    def __init__(self, symbol: str):
        self.symbol = symbol
        self.bids: dict[float, float] = {}
        self.asks: dict[float, float] = {}
        self.ts = 0.0
        self.u = 0
        self.valid = False
        self.walls: dict[tuple[str, float], float] = {}
        self.pulled: deque[dict] = deque(maxlen=20)

    def apply(self, kind: str, d: dict) -> bool:
        """Apply a snapshot or delta. Returns False when the book must be resubscribed."""
        u = int(d.get("u", 0))
        if kind == "snapshot" or u == 1:
            self.bids = {float(p): float(q) for p, q in d["b"]}
            self.asks = {float(p): float(q) for p, q in d["a"]}
            self.valid = True
        else:
            if not self.valid:
                return False
            if self.u and u > self.u + 1:
                self.valid = False
                return False
            for side, key in ((self.bids, "b"), (self.asks, "a")):
                for p, q in d.get(key, []):
                    p, q = float(p), float(q)
                    if q == 0:
                        side.pop(p, None)
                    else:
                        side[p] = q
        self.u, self.ts = u, time.time()
        if self.bids and self.asks and max(self.bids) >= min(self.asks):
            self.valid = False
        return self.valid

    def metrics(self, max_age: float = 15) -> dict | None:
        """None when no trustworthy book is available. Nothing is estimated."""
        if not self.valid or time.time() - self.ts > max_age or not self.bids or not self.asks:
            return None
        bb, ba = max(self.bids), min(self.asks)
        mid = (bb + ba) / 2
        out: dict = {"bid": bb, "ask": ba, "mid": mid, "spread_bps": (ba - bb) / mid * 1e4}
        near_b = [(p, q * p) for p, q in self.bids.items() if p >= mid * 0.995]
        near_a = [(p, q * p) for p, q in self.asks.items() if p <= mid * 1.005]
        b, a = sum(n for _, n in near_b), sum(n for _, n in near_a)
        out |= {"bid_depth": b, "ask_depth": a, "imbalance": (b - a) / (b + a) if b + a else 0.0}
        walls = {}
        for side, lv in (("bid", near_b), ("ask", near_a)):
            if len(lv) < 5:
                continue
            avg = sum(n for _, n in lv) / len(lv)
            for p, n in lv:
                if n > 5 * avg:
                    walls[(side, p)] = n
        for (side, p), n in self.walls.items():
            # Gone while price never reached it: likely pulled rather than traded.
            if (side, p) not in walls and ((side == "bid" and p < bb) or (side == "ask" and p > ba)):
                self.pulled.append({"side": side, "price": p, "notional": n, "ts": time.time()})
        self.walls = walls
        out["walls"] = [{"side": k[0], "price": k[1], "notional": n} for k, n in walls.items()]
        out["pulled_5m"] = sum(1 for x in self.pulled if time.time() - x["ts"] < 300)
        return out

    def slippage_bps(self, side: str, qty: float) -> float | None:
        """Expected cost versus mid of a market order, or None if visible depth is insufficient."""
        m = self.metrics()
        if not m or qty <= 0:
            return None
        lv = sorted(self.asks.items()) if side == "LONG" else sorted(self.bids.items(), reverse=True)
        left, cost = qty, 0.0
        for p, q in lv:
            take = min(left, q)
            cost += take * p
            left -= take
            if left <= 1e-12:
                return abs(cost / qty - m["mid"]) / m["mid"] * 1e4
        return None
