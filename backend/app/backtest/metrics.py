"""Performance statistics, all after costs."""
from __future__ import annotations

from collections import defaultdict

import numpy as np


def _group(trades: list[dict], key: str) -> dict:
    g = defaultdict(list)
    for t in trades:
        g[str(t[key])].append(t)
    out = {}
    for k, v in sorted(g.items()):
        pnl = np.array([t["net_pnl"] for t in v])
        loss = -pnl[pnl < 0].sum()
        out[k] = {"trades": len(v), "net_pnl": round(float(pnl.sum()), 2), "win_rate": round(float((pnl > 0).mean()), 4),
                  "avg_r": round(float(np.mean([t["r"] for t in v])), 4),
                  "profit_factor": round(float(pnl[pnl > 0].sum() / loss), 3) if loss > 0 else None}
    return out


def summarise(trades: list[dict], equity: list[tuple[int, float]] | None, start: float) -> dict:
    """trades need: net_pnl, r, fees, funding, symbol, side, strategy, regime. equity: (ms, value)."""
    out: dict = {"trades": len(trades), "start_equity": start}
    if trades:
        pnl = np.array([t["net_pnl"] for t in trades])
        r = np.array([t["r"] for t in trades])
        win, loss = pnl[pnl > 0], pnl[pnl < 0]
        streak = best = 0
        for p in pnl:
            streak = streak + 1 if p < 0 else 0
            best = max(best, streak)
        n = len(r)
        se = float(r.std(ddof=1) / np.sqrt(n)) if n > 1 else None
        out |= {
            "net_pnl": round(float(pnl.sum()), 2), "win_rate": round(float((pnl > 0).mean()), 4),
            "profit_factor": round(float(win.sum() / -loss.sum()), 3) if len(loss) else None,
            "expectancy": round(float(pnl.mean()), 4), "avg_win": round(float(win.mean()), 2) if len(win) else 0,
            "avg_loss": round(float(loss.mean()), 2) if len(loss) else 0, "avg_r": round(float(r.mean()), 4),
            # A 95% interval that includes zero means: no demonstrated edge.
            "avg_r_ci95": [round(float(r.mean() - 1.96 * se), 4), round(float(r.mean() + 1.96 * se), 4)] if se and n >= 20 else None,
            "max_consecutive_losses": best, "fees": round(float(sum(t["fees"] for t in trades)), 2),
            "funding": round(float(sum(t["funding"] for t in trades)), 2)}
        for k in ("symbol", "side", "strategy", "regime", "exit_reason"):
            if k in trades[0]:
                out[f"by_{k}"] = _group(trades, k)
    if equity and len(equity) > 1:
        e = np.array([v for _, v in equity])
        peak = np.maximum.accumulate(np.r_[start, e])[1:]
        out["max_drawdown"] = round(float((1 - e / peak).max()), 4)
        out["return"] = round(float(e[-1] / start - 1), 4)
        day = np.array([t // 86_400_000 for t, _ in equity])
        last = np.flatnonzero(np.r_[day[1:] != day[:-1], True])
        d = np.diff(np.r_[start, e[last]]) / np.r_[start, e[last][:-1]]
        if len(d) >= 30 and d.std() > 0:  # too short a sample makes these ratios meaningless
            out["sharpe"] = round(float(d.mean() / d.std() * np.sqrt(365)), 3)
            dn = np.sqrt((np.minimum(d, 0) ** 2).mean())
            out["sortino"] = round(float(d.mean() / dn * np.sqrt(365)), 3) if dn > 0 else None
    return out
