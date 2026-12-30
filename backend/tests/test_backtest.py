import numpy as np
import pytest

from app.backtest.archive import fill_flat, parse_mt4, parse_ticks
from app.backtest.engine import Backtest, BtConfig, Pos, prepare
from app.backtest.metrics import summarise
from app.execution.exits import ExitState, stop_after_targets
from app.quant.strategies import Signal
from tests.helpers import walk

M15 = 900_000


@pytest.fixture(scope="module")
def prep():
    return prepare({f"S{i}USDT": walk(5000, seed=i) for i in range(4)} | {"BTCUSDT": walk(5000, seed=9)})


def bt(prep, make_settings, **kw):
    return Backtest(prep, make_settings(), BtConfig(**({"min_score": 0, "min_turnover": 0} | kw)))


def test_accounting_identity(prep, make_settings):
    b = bt(prep, make_settings)
    m = b.run()
    assert m["trades"] > 30 and not b.pos
    assert b.cash == pytest.approx(2000 + sum(t["net_pnl"] for t in b.trades))
    for t in b.trades:
        s = 1 if t["side"] == "LONG" else -1
        assert t["gross_pnl"] == pytest.approx((t["exit"] - t["entry"]) * s * t["qty"], abs=1e-6)
        assert t["net_pnl"] == pytest.approx(t["gross_pnl"] - t["fees"] - t["funding"]) and t["fees"] > 0
        assert t["closed"] > t["opened"]


def test_entry_is_after_decision_bar(prep, make_settings):
    b = bt(prep, make_settings)
    b.run()
    for t in b.trades:
        assert any(sym == t["symbol"] and sig.strategy == t["strategy"] for sym, _, sig in prep.signals[t["opened"] - M15])


def test_deterministic_and_costs_hurt(prep, make_settings):
    a, b = bt(prep, make_settings).run(), bt(prep, make_settings).run()
    assert a == b
    t = Backtest(prep, make_settings(), BtConfig(min_score=0, min_turnover=0, slippage=.003))
    t.run()
    fees = sum(x["net_pnl"] for x in t.trades) / max(len(t.trades), 1)
    assert fees < a["expectancy"] + 5


def test_random_walk_has_no_edge(make_settings):
    """Sanity check for hidden lookahead: on noise the average R must not be positive."""
    p = prepare({f"S{i}USDT": walk(8000, seed=100 + i, regime=False) for i in range(6)})
    b = Backtest(p, make_settings(), BtConfig(min_score=0, min_turnover=0))
    m = b.run()
    assert m["trades"] > 80 and m["avg_r"] < 0.05


class OneBar:
    """Drive a single position through hand-made bars."""

    def __init__(self, prep, make_settings, side="LONG"):
        self.b = bt(prep, make_settings)
        self.f = self.b.p.frames["S0USDT"]
        s = 1 if side == "LONG" else -1
        sig = Signal("trend", side, 100, 100 - 2 * s, "market", "x", 1, [])
        self.p = Pos("S0USDT", sig, ExitState(side, 100, sig.stop, sig.stop), 10, 10, 200, 20,
                     [100 + s * 2 * r for r in (1.5, 2.5, 3.5)], 80, 0)
        self.b.pos["S0USDT"] = self.p

    def bar(self, o, h, lo, c, i=3000):
        f = self.f
        old = [x[i] for x in (f.b.o, f.b.h, f.b.l, f.b.c)]
        f.b.o[i], f.b.h[i], f.b.l[i], f.b.c[i] = o, h, lo, c
        try:
            self.b.step_position(self.p, M15 * 33, i)
        finally:
            f.b.o[i], f.b.h[i], f.b.l[i], f.b.c[i] = old
        return self.b.trades


def test_stop_first_when_both_touched(prep, make_settings):
    t = OneBar(prep, make_settings).bar(100, 110, 97, 105)
    assert t[0]["exit_reason"] == "stop" and t[0]["net_pnl"] < -20


def test_gap_through_stop_fills_at_open(prep, make_settings):
    t = OneBar(prep, make_settings).bar(95, 96, 94, 95)
    assert t[0]["exit"] == pytest.approx(95 * .9995)


def test_targets_must_be_traded_through_and_move_stop(prep, make_settings):
    x = OneBar(prep, make_settings)
    x.bar(100, 103, 99.5, 102.5)
    assert x.p.st.tp_done == 0  # touched exactly, not through
    x.bar(102.5, 103.2, 102, 103)
    assert x.p.st.tp_done == 1 and x.p.open == pytest.approx(6) and x.p.st.stop > 100
    x.bar(103, 105.5, 102.9, 105.2)
    assert x.p.st.tp_done == 2 and x.p.st.stop >= 102
    t = x.bar(105.2, 107.5, 105, 107)
    assert t[0]["exit_reason"] == "target 3" and t[0]["tp_done"] == 3


def test_short_mirrors_long(prep, make_settings):
    x = OneBar(prep, make_settings, "SHORT")
    x.bar(100, 100.5, 96.9, 97)
    assert x.p.st.tp_done == 1 and x.p.st.stop < 100
    assert x.bar(97, 102.5, 96.9, 102)[0]["exit_reason"] == "breakeven stop"


def test_stop_never_loosens(make_settings):
    ex = make_settings().exits
    st = ExitState("LONG", 100, 98, 104, tp_done=1)
    assert stop_after_targets(st, ex, .001) == 104
    st = ExitState("SHORT", 100, 102, 96, tp_done=2)
    assert stop_after_targets(st, ex, .001) == 96


def test_metrics_known_values():
    tr = [{"net_pnl": p, "r": p / 10, "fees": 1, "funding": 0, "symbol": "A", "side": "LONG", "strategy": "x",
           "regime": "y"} for p in (20, -10, -10, 30, -10)]
    m = summarise(tr, [(0, 110), (86_400_000, 99), (2 * 86_400_000, 120)], 100)
    assert m["win_rate"] == .4 and m["profit_factor"] == 1.667 and m["net_pnl"] == 20 and m["avg_r"] == .4
    assert m["max_consecutive_losses"] == 2 and m["max_drawdown"] == .1 and "sharpe" not in m
    assert m["avg_r_ci95"] is None  # five trades are too few for a normal interval
    many = summarise([t | {"r": r} for t, r in zip(tr * 8, [1.0, -1.0] * 20, strict=True)], None, 100)
    half = 1.96 * (40 / 39) ** .5 / 40 ** .5
    assert many["avg_r_ci95"] == pytest.approx([-half, half], abs=1e-4)
    assert summarise([], None, 100)["trades"] == 0


def test_archive_parsers():
    a = parse_mt4(b"2024.11.01 00:00,10,12,9,11,5\n2024.11.01 00:15,11,11,11,11,2\n")
    assert a[0, 0] == 1_730_419_200_000 - 3 * 3_600_000 and a.shape == (2, 7) and a[0, 6] == pytest.approx(5 * 32 / 3)
    raw = "timestamp,symbol,side,size,price\n1730419201.5,X,Buy,2,10\n1730419200.1,X,Buy,1,9\n1730422000,X,Sell,1,12\n"
    b = parse_ticks(raw.encode())
    assert b.shape == (4, 7) and b[0].tolist()[1:] == [9, 10, 9, 10, 3, 29]
    assert b[1].tolist()[1:] == [10, 10, 10, 10, 0, 0]
    assert np.all(np.diff(fill_flat(b, M15)[:, 0]) == M15)
