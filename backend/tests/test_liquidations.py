"""Liquidation view: the estimate against cases worked out by hand, the recorder, and that nothing leaks into trading."""
import time

import httpx
import numpy as np
import pytest

from app.config import Settings
from app.db import Database
from app.exchange.rest import BybitRest
from app.market.liquidations import COLUMNS, HOUR, LEVERAGE, MAINTENANCE, Liquidations, clusters, estimate
from tests.test_system import until, world  # noqa: F401


def flat(n, p=100.0):
    return np.array([[i * HOUR, p, p, p, p] for i in range(n)], dtype=float)


def test_new_open_interest_becomes_levels_at_the_assumed_leverages():
    e = estimate(flat(30, 100.07), np.array([1000.0] * 30 + [1100.0]), 100)  # not 100: a level on a column edge could go either way
    step, v = (e.high - e.low) / COLUMNS, e.grid[-1]
    want = {}
    for lev, share in LEVERAGE.items():
        for p in (100.07 * (1 - 1 / lev + MAINTENANCE), 100.07 * (1 + 1 / lev - MAINTENANCE)):
            if e.low <= p <= e.high:
                k = int((p - e.low) / step)
                want[k] = want.get(k, 0) + 100 * share * p
    assert {int(i): float(v[i]) for i in np.flatnonzero(v)} == pytest.approx(want)
    assert not e.grid[:-1].any()  # nothing was opened before


def test_levels_vanish_when_the_price_gets_there_and_shrink_when_positions_close():
    b = flat(30)
    oi = np.array([1000.0] * 10 + [1100.0] * 21)
    before = estimate(b, oi, 100).grid[-1]
    b[20, 3] = 91.0  # takes out the 25x, 50x and 100x longs; the 10x ones are at 90.5
    oi2 = oi.copy()
    oi2[21:] -= 55  # exactly those positions
    after = estimate(b, oi2, 100)
    same = estimate(b[:20], oi2[:21], 100)
    mid = after.low + (np.arange(COLUMNS) + .5) * (after.high - after.low) / COLUMNS
    assert after.grid[-1][(mid > 91) & (mid < 100)].sum() == 0 and same.grid[-1][mid > 101].sum() > 0
    assert after.grid[-1][mid > 101].sum() == pytest.approx(same.grid[-1][mid > 101].sum())  # shorts are untouched
    oi3 = oi.copy()
    oi3[25:] = 550.0  # half of everything closed by choice
    assert estimate(flat(30), oi3, 100).grid[-1].sum() == pytest.approx(before.sum() / 2)


def test_longs_lie_below_and_shorts_above_and_clusters_do_not_overlap():
    rng = np.random.default_rng(3)
    c = 100 * np.exp(np.cumsum(rng.normal(0, .006, 200)))
    b = np.stack([np.arange(200) * HOUR, c, c * 1.004, c * .996, c], 1)
    e = estimate(b, 1e6 * (1 + np.cumsum(rng.normal(0, .01, 201))), c[-1])
    x = clusters(e, c[-1])
    assert e.grid.shape == (72, COLUMNS) and (e.grid >= 0).all() and np.isfinite(e.grid).all()
    assert len(x["LONG"]) == len(x["SHORT"]) == 3
    assert all(q["distance"] < 0 for q in x["LONG"]) and all(q["distance"] > 0 for q in x["SHORT"])
    for side in x.values():
        assert [q["usdt"] for q in side] == sorted((q["usdt"] for q in side), reverse=True)
        assert sum(q["usdt"] for q in side) <= e.grid[-1].sum() * 1.0001
    assert clusters(estimate(flat(30), np.full(31, 5.0), 100), 100) == {"LONG": [], "SHORT": []}
    with pytest.raises(ValueError):
        estimate(flat(3), np.ones(3), 100)


def message(sym, side, price, qty, ts=None):
    return {"topic": f"allLiquidation.{sym}", "data": [{"T": int((ts or time.time()) * 1000), "s": sym, "S": side, "v": str(qty), "p": str(price)}]}


async def test_recorder_survives_a_restart_and_a_missing_history(tmp_path):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/l.db")
    await db.create_all()

    def broken(q):
        return httpx.Response(500)
    rest = BybitRest(Settings(_env_file=None), httpx.MockTransport(broken))
    x = Liquidations(db, rest)
    x.on_message(message("AUSDT", "Buy", 95, 10))
    x.on_message(message("AUSDT", "Sell", 104, 1, time.time() - 2 * 86_400))  # older than a day, still on the map
    x.on_message({"topic": "kline.1.AUSDT", "data": [{}]})
    await x.flush()
    y = Liquidations(db, rest)
    await y.load()
    v = await y.view("AUSDT", 100, 0)
    assert v["problem"] and v["grid"] == [] and len(v["recorded"]) == 2  # without an estimate the facts are still shown
    assert v["day"]["LONG"] == pytest.approx(950) and v["day"]["SHORT"] == 0 and v["day"]["count"] == 1 and v["day"]["largest"]["side"] == "LONG"
    await rest.close()
    await db.close()


async def test_route_and_that_trading_never_sees_it(world):  # noqa: F811
    async with world() as w:
        assert (await w.c.get("/market/BTCUSDT/liquidations")).status_code == 401
        await w.login()
        e = w.e
        await until(lambda: e.liq_view.events, what="a reported liquidation")
        v = (await w.c.get("/market/BTCUSDT/liquidations")).json()
        assert not v["problem"] and len(v["grid"]) == len(v["hours"]) == len(v["path"]) == 72 and len(v["grid"][0]) == COLUMNS
        assert v["clusters"]["LONG"] and v["clusters"]["SHORT"] and v["low"] < v["price"] < v["high"]
        assert (await w.c.get("/market/NOPEUSDT/liquidations")).status_code == 404
        assert not e.liqs and not any("allLiquidation" in t for t in e.public.focus.topics)  # the input of the AI is separate
        assert all(not any("allLiquidation" in t for t in s.topics) for s in e.public.bulk)
        await e.liq_view.rest.http.aclose()  # its source fails, trading goes on
        e.liq_view.rest.http = httpx.AsyncClient(base_url="http://x", transport=httpx.MockTransport(lambda q: httpx.Response(500)))
        v = (await w.c.get("/market/ETHUSDT/liquidations")).json()
        assert v["problem"] and v["grid"] == [] and e.liq_view.rest.errors
        assert not e.rest.errors and not e.kill.active and "liquidations" not in e.task_errors  # no safety stop, no engine fault
