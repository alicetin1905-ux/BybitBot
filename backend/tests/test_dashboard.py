"""What the dashboard relies on: envelopes, audit events, risk summary, periods, chart data."""
import asyncio
import json
from datetime import timedelta

import httpx
import numpy as np
import pytest
import websockets
from sqlalchemy import select

from app.ai.agents import AiDesk
from app.db import PositionRow, SystemEvent, Trade, utcnow
from app.quant import indicators as ta
from app.risk.engine import OpenRisk, Portfolio, largest_group, risk_state
from tests.test_risk import RC, full_corr, none_corr, op, port
from tests.test_system import FakeProvider, until, world  # noqa: F401


def state(p: Portfolio, kills=(), foreign=(), corr=none_corr):
    return risk_state(p, RC, list(kills), list(foreign), corr)


def test_risk_state_levels():
    assert state(port())["state"] == "SAFE" and state(port())["usage"] == 0
    dl = RC.max_daily_loss
    assert state(port(equity=2000 * (1 - .4 * dl)))["state"] == "SAFE"
    assert state(port(equity=2000 * (1 - .6 * dl)))["state"] == "WARNING"
    assert state(port(equity=2000 * (1 - .9 * dl)))["state"] == "HIGH RISK"
    bare = state(port([OpenRisk("BUSDT", "LONG", 1, 100, None, 10, 100)]))
    assert bare["state"] == "HIGH RISK" and "BUSDT has no stop" in bare["reasons"]
    assert state(port(), foreign=["XUSDT"])["state"] == "HIGH RISK"
    assert state(port(), kills=["emergency"])["state"] == "TRADING HALTED"  # a kill switch always wins
    full = state(port([op(f"S{i}USDT", risk=1) for i in range(RC.max_positions)]))
    assert full["state"] == "WARNING" and "positions capacity is used up" in full["reasons"]


def test_largest_group_counts_only_what_loses_together():
    p = port([op("AUSDT", risk=10), op("BUSDT", risk=15), op("CUSDT", "SHORT", risk=20)])
    assert largest_group(p, full_corr, .7) == pytest.approx(25)  # the short hedges
    assert largest_group(p, none_corr, .7) == pytest.approx(20)
    assert largest_group(p, lambda a, b: None, .7) == pytest.approx(45)  # unknown counts as correlated
    assert largest_group(port(), full_corr, .7) == 0


def test_macd_parts_agree_with_the_histogram_used_by_strategies():
    c = 100 + np.cumsum(np.random.default_rng(1).normal(size=300))
    line, signal = ta.macd(c)
    m = ta.ema(c, 12) - ta.ema(c, 26)  # written out independently
    want = np.full(300, np.nan)
    want[25:] = m[25:] - ta.ema(m[25:], 9)
    assert np.allclose(ta.macd_hist(c), want, equal_nan=True) and np.allclose(line - signal, want, equal_nan=True)
    assert np.isnan(want[:25]).all() and np.isfinite(want[40:]).all()
    assert np.isnan(ta.macd(c[:20])[0]).all()


def kinds(got):
    return [m["event"]["kind"] for m in got if m["type"] == "event"]


async def test_envelope_events_and_audit_trail(world):  # noqa: F811
    async with world() as w:
        e, c = w.e, w.c
        e.ai = AiDesk(w.s, FakeProvider())
        await w.login()
        got = []

        async def listen():
            async with websockets.connect(f"ws://127.0.0.1:{w.ap}/ws", additional_headers={"Cookie": f"cc_session={c.cookies['cc_session']}"}) as s:
                async for m in s:
                    got.append(json.loads(m))
        li = asyncio.create_task(listen())
        await until(lambda: got, what="hello")
        await c.post("/system/start")
        await e.run_scan()
        x = await w.trade()
        assert x.status == "ordered"
        await until(lambda: "order_filled" in kinds(got), what="fill")
        seq = [m["seq"] for m in got]
        assert seq == list(range(seq[0], seq[0] + len(seq))), "no gap and no repetition"
        assert {m["boot"] for m in got} == {e.boot} and all(m["ts"] > 1e9 for m in got)
        ids = [m["event"]["id"] for m in got if m["type"] == "event"]
        assert len(ids) == len(set(ids)) and all(i.startswith(e.boot) for i in ids)
        k = kinds(got)
        chain = ["scan_started", "scan", "ai_started", "ai_decision", "risk_check", "order_submitted", "order_confirmed", "order_filled"]
        assert [k.index(n) for n in chain] == sorted(k.index(n) for n in chain), k
        assert "scan_analysed" in k
        prog = [m for m in got if m["type"] == "progress" and m["symbols"]]
        assert all(set(m["results"]) == set(m["symbols"]) for m in prog)
        assert sorted(s for m in prog for s in m["symbols"]) == sorted(e.watch())  # every market exactly once
        stored = {r.data["event_id"] for r in await e.db.rows(select(SystemEvent)) if "event_id" in r.data}
        fill = next(m["event"]["id"] for m in got if m["type"] == "event" and m["event"]["kind"] == "order_filled")
        assert fill in stored
        d = (await c.get("/positions/ETHUSDT/history")).json()
        assert d["ai"]["decision"] == "LONG" and len(d["ai"]["reports"]) == 6 and d["fills"] and d["orders"]
        p = (await c.get("/positions")).json()[0]
        assert "break-even" in p["management"]
        assert (await c.get("/positions/BTCUSDT/history")).status_code == 404
        li.cancel()


async def test_security_events_hold_no_credentials(world):  # noqa: F811
    async with world() as w:
        await w.c.post("/auth/login", json={"username": "typed-password-by-mistake", "password": "wrong-one"})
        await w.login()
        await w.c.post("/system/pause")
        await w.c.post("/system/pause", headers={"X-Requested-With": ""})
        ev = [r for r in await w.e.db.rows(select(SystemEvent).order_by(SystemEvent.id)) if r.kind == "security"]
        m = [r.message for r in ev]
        assert m[0] == "failed login" and "operator signed in" in m and "operator requested /system/pause" in m
        assert any(x.startswith("refused /system/pause") for x in m)
        blob = json.dumps([[r.message, r.data] for r in ev])
        assert "typed-password" not in blob and "wrong-one" not in blob
        assert (await httpx.AsyncClient(base_url=w.c.base_url).get("/account/history")).status_code == 401


async def test_performance_period_and_history(world):  # noqa: F811
    async with world() as w:
        e = w.e
        await w.login()
        now = utcnow()
        for i, (age, pnl) in enumerate([(1, 30.), (2, -10.), (10, -20.), (40, 50.)]):
            t = now - timedelta(days=age)
            r = await e.db.add(PositionRow(symbol="ETHUSDT", mode="demo", state="CLOSED", side="LONG", strategy="trend", strategy_version="1", regime="x",
                                           entry_link_id=f"t{i}", planned_qty=1, planned_entry=1, initial_stop=1, stop=1, leverage=1, initial_risk=20,
                                           score=70, plan={}))
            await e.db.add(Trade(position_id=r.id, mode="demo", symbol="ETHUSDT", side="LONG", strategy="trend", regime="x", entry=1, exit=1, qty=1,
                                 leverage=1, margin=1, initial_risk=20, fees=1, funding=0, slippage_bps=0, gross_pnl=pnl, net_pnl=pnl, r_multiple=pnl / 20,
                                 result="", exit_reason="stop", score=70, opened_at=t, closed_at=t, data={}))

        async def perf(d):
            return (await w.c.get(f"/performance?days={d}")).json()
        p = await perf(7)
        assert p["metrics"]["trades"] == 2 and p["metrics"]["net_pnl"] == 20 and p["metrics"]["win_rate"] == .5
        assert p["previous"]["trades"] == 1 and p["previous"]["net_pnl"] == -20
        assert len(p["pnl"]["day"]) == 2 and sum(x["pnl"] for x in p["pnl"]["day"]) == 20
        assert (await perf(0))["metrics"]["trades"] == 4 and (await perf(0))["previous"] is None
        assert (await perf(0))["metrics"].get("sharpe") is None  # far below 30 days of equity
        await e.persist_job()
        h = (await w.c.get("/account/history?hours=1")).json()["points"]
        assert h[-1]["equity"] == pytest.approx(e.acct.equity) and h[-1]["gross_x"] == 0
        a = (await w.c.get("/account/summary")).json()
        assert a["daily_open"] == pytest.approx(a["daily_pnl"] - a["daily_realised"])
        assert a["total_pnl"] == pytest.approx(a["equity"] - a["starting_balance"])


async def test_status_lists_and_chart(world):  # noqa: F811
    async with world() as w:
        await w.login()
        s = (await w.c.get("/system/status")).json()
        assert s["execution"]["state"] == "operational" and s["risk"]["state"] == "SAFE" and s["simulator"] is True
        await w.trade()
        li = (await w.c.get("/system/status")).json()["lists"]
        assert li["long"] == 1 and li["short"] == 0 and li["top"] == ["ETHUSDT"]
        t = w.e.tickers["ETHUSDT"]
        assert w.e.market_row("ETHUSDT")["oi"] is None  # the simulator sends none, and nothing is invented
        t.oi, t.last = 100., 5.
        assert w.e.market_row("ETHUSDT")["oi"] == 500
        d = (await w.c.get("/market/ETHUSDT/candles?tf=3&limit=200")).json()
        ind = d["indicators"]
        assert set(ind) == {"ema20", "ema50", "vwap", "atr", "rsi", "macd", "macd_signal", "macd_hist"}
        assert all(len(x) == len(d["candles"]) for x in ind.values()) and 0 <= ind["rsi"][-1] <= 100
        assert ind["macd_hist"][-1] == pytest.approx(ind["macd"][-1] - ind["macd_signal"][-1])
        end = int(d["candles"][100][0])  # the chart of a closed trade ends at that trade
        old = (await w.c.get(f"/market/ETHUSDT/candles?tf=3&limit=50&end={end}")).json()
        assert old["candles"][-1][0] <= end and len(old["candles"]) == 50


async def test_halt_and_unblock_events(world):  # noqa: F811
    async with world() as w:
        await w.e.kill.trip("volatility", "test")
        await w.e.kill.trip("slippage", "test")
        n = [x["kind"] for x in w.e.events]
        assert n.count("trading_halted") == 1 and w.e.risk_state()["state"] == "TRADING HALTED"
        await w.e.kill.clear("volatility", manual=True)
        assert "trading_unblocked" not in [x["kind"] for x in w.e.events]
        await w.e.kill.clear("slippage", manual=True)
        assert "trading_unblocked" in [x["kind"] for x in w.e.events]
