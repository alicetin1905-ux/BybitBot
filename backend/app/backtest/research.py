"""In/out-of-sample, walk-forward and sensitivity studies. Selection only ever sees training data."""
from __future__ import annotations

import multiprocessing as mp
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, date, datetime

import numpy as np

from app.backtest.engine import Backtest, BtConfig, Prepared
from app.backtest.metrics import summarise
from app.config import Settings

DAY = 86_400_000
GRID = [(sc, st) for sc in (60, 65, 70) for st in (
    ("trend", "breakout", "pullback", "momentum", "reversal"), ("trend", "momentum"), ("trend", "breakout", "momentum"),
    ("breakout", "momentum"))]

_P: Prepared | None = None
_S: Settings | None = None


def ms(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=UTC).timestamp() * 1000)


def _job(a: tuple) -> tuple[dict, list[dict], list]:
    start, end, cfg, over = a
    s = _S.model_copy(update=over.get("settings", {}))
    if "exits" in over:
        s = s.model_copy(update={"exits": s.exits.model_copy(update=over["exits"])})
    b = Backtest(_P, s, BtConfig(**cfg), start, end)
    return b.run(), b.trades, b.equity


def run_jobs(p: Prepared, s: Settings, jobs: list[tuple], workers: int = 4) -> list:
    global _P, _S
    _P, _S = p, s
    if workers <= 1:
        return [_job(j) for j in jobs]
    with ProcessPoolExecutor(workers, mp_context=mp.get_context("fork")) as ex:  # fork shares `p` without pickling
        return list(ex.map(_job, jobs))


def select(results: list[dict]) -> int:
    """Highest t-statistic of R on the training window, so lucky small samples do not win."""
    def key(m: dict) -> float:
        ci = m.get("avg_r_ci95")
        if m["trades"] < 40 or not ci:
            return -np.inf
        se = (ci[1] - ci[0]) / 3.92
        return m["avg_r"] / se if se > 0 else -np.inf
    return int(np.argmax([key(m) for m in results]))


def walk_forward(p: Prepared, s: Settings, start: int, end: int, train_d: int = 270, test_d: int = 90,
                 workers: int = 4) -> dict:
    folds, t = [], start
    while t + (train_d + test_d) * DAY <= end:
        folds.append((t, t + train_d * DAY, t + (train_d + test_d) * DAY))
        t += test_d * DAY
    jobs = [(a, b - p.ms, {"min_score": sc, "strategies": list(st)}, {}) for a, b, _ in folds for sc, st in GRID]
    res = run_jobs(p, s, jobs, workers)
    picks, tests = [], []
    for k, (_, b, c) in enumerate(folds):
        chunk = [r[0] for r in res[k * len(GRID):(k + 1) * len(GRID)]]
        j = select(chunk)
        picks.append((j, chunk[j]))
        tests.append((b, c - p.ms, {"min_score": GRID[j][0], "strategies": list(GRID[j][1])}, {}))
    out_t = run_jobs(p, s, tests, workers)
    trades = [t for r in out_t for t in r[1]]
    table = [{"test_start": b, "test_end": c, "min_score": GRID[j][0], "strategies": list(GRID[j][1]),
              "train_avg_r": m.get("avg_r"), "test_avg_r": o[0].get("avg_r"), "test_trades": o[0]["trades"],
              "test_return": o[0].get("return")}
             for (_, b, c), (j, m), o in zip(folds, picks, out_t, strict=True)]
    # Chain the folds' equity curves so that drawdown spans fold boundaries.
    eq, base = [], s.risk.starting_balance
    for r in out_t:
        eq += [(ts, v / s.risk.starting_balance * base) for ts, v in r[2]]
        base = eq[-1][1]
    return {"folds": table, "out_of_sample": summarise(trades, eq, s.risk.starting_balance)}


def sensitivity(p: Prepared, s: Settings, start: int, end: int, base: dict, workers: int = 4) -> list[dict]:
    var: list[tuple[str, dict, dict]] = [("base", {}, {})]
    var += [(f"slippage {x * 1e4:.0f} bps", {"slippage": x}, {}) for x in (0.0, .001, .002)]
    var += [(f"min score {x}", {"min_score": x}, {}) for x in (55, 60, 65, 75)]
    var += [("targets x0.7", {}, {"exits": {"tp_r": (1.05, 1.75, 2.45)}}), ("targets x1.5", {}, {"exits": {"tp_r": (2.25, 3.75, 5.25)}}),
            ("no breakeven move", {}, {"exits": {"breakeven_after_tp1": False}}),
            ("no discretionary exits", {}, {"exits": {"structure_exit": False, "momentum_exit": False}})]
    res = run_jobs(p, s, [(start, end, base | c, o) for _, c, o in var], workers)
    return [{"variant": n} | {k: r[0].get(k) for k in ("trades", "avg_r", "avg_r_ci95", "profit_factor", "return", "max_drawdown")}
            for (n, _, _), r in zip(var, res, strict=True)]
