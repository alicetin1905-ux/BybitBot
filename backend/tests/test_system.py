"""End to end: the real engine and API against the V5 simulator over real HTTP and WebSocket connections."""
import asyncio
import json
import socket
import time

import httpx
import numpy as np
import pytest
import uvicorn
import websockets
from sqlalchemy import select

from app.ai.agents import AiDesk
from app.ai.schemas import AnalystReport, FinalDecision, TradeReviewReport
from app.api.server import create_app
from app.db import (
    AiAnalysis,
    Database,
    OrderRow,
    PositionRow,
    StrategySignal,
    SystemEvent,
    Trade,
    TradeReview,
)
from app.engine import Engine
from app.exchange.rest import BybitError, TransportError
from app.market.candles import TF_MS
from app.quant.strategies import Signal
from simulator.server import Market, Sim, create, replay_shift
from simulator.synthetic import walk

H = {"X-Requested-With": "command-center"}


def port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    def __init__(self, app, p):
        self.srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=p, log_config=None, timeout_graceful_shutdown=2))
        self.port = p

    async def __aenter__(self):
        self.task = asyncio.create_task(self.srv.serve())
        while not self.srv.started:
            await asyncio.sleep(.02)
        return self

    async def __aexit__(self, *_):
        self.srv.should_exit = True
        await self.task


async def until(f, t=20.0, what="condition"):
    end = time.time() + t
    while time.time() < end:
        r = f()
        if asyncio.iscoroutine(r):
            r = await r
        if r:
            return r
        await asyncio.sleep(.05)
    raise AssertionError(f"timed out waiting for {what}")


def make_sim(n=8) -> Sim:
    sim = Sim()
    now = sim.now()
    names = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT", "LINKUSDT", "LTCUSDT", "DOTUSDT", *(f"S{k}USDT" for k in range(400))]
    for k, nme in enumerate(names[:n]):
        rows = walk(240 * 96, seed=50 + k, base=100 * (k + 1), liquid=True)
        sim.markets[nme] = Market(nme, rows, replay_shift(int(rows[-1, 0]), 30, now))
    return sim


class FakeProvider:
    """Stands in for the model in tests only."""
    model = "test-double"

    def __init__(self, decision="LONG", fail=False):
        self.decision, self.fail, self.seen = decision, fail, []

    async def complete(self, system, content, schema, effort):
        self.seen.append(content)
        if self.fail:
            from app.ai.provider import AIError
            raise AIError("timeout")
        if schema is AnalystReport:
            return AnalystReport(stance=self.decision, confidence=.8, veto=False, summary="ok", key_points=["x"], risks=[])
        if schema is FinalDecision:
            return FinalDecision(decision=self.decision, confidence=.8, rationale="test", disagreements=[], entry_order="keep", stop_price=None)
        return TradeReviewReport.model_validate({k: _fill(v) for k, v in TradeReviewReport.model_fields.items()})


def _fill(f):
    import typing
    a = f.annotation
    if typing.get_origin(a) is typing.Literal:
        return typing.get_args(a)[0]
    return {str: "ok", bool: True, float: .5, int: 1}.get(a, [] if typing.get_origin(a) is list else None)


class World:
    def __init__(self, make_settings, tmp_path, **kw):
        self.sim, self.sp, self.ap = make_sim(kw.pop("n", 8)), port(), port()
        self.db_url = kw.pop("database_url", f"sqlite+aiosqlite:///{tmp_path}/t.db")
        u = f"127.0.0.1:{self.sp}"
        self.s = make_settings(**({"bybit_api_key": "simkey", "bybit_api_secret": "simsecret", "allow_local_simulator": True,
                                   "bybit_rest_url": f"http://{u}", "bybit_private_ws_url": f"ws://{u}/v5/private",
                                   "bybit_public_ws_url": f"ws://{u}/v5/public/linear", "database_url": self.db_url,
                                   "ticker_interval_s": .5, "viewer_password": "look only please", "rest_rps": 400} | kw))

    async def __aenter__(self):
        db = Database(self.db_url)
        await db.create_all()
        await db.close()
        self.sim_srv = await Server(create(self.sim), self.sp).__aenter__()
        await self.up()
        return self

    async def up(self, wait=True):
        self.e = Engine(self.s)
        self.api = await Server(create_app(self.s, self.e), self.ap).__aenter__()
        self.c = httpx.AsyncClient(base_url=f"http://127.0.0.1:{self.ap}", timeout=60, headers=H)
        if wait:
            await until(lambda: self.e.ready and self.e.progress["finished"], 60 if len(self.sim.markets) > 100 else 20,
                        what=f"engine ready ({self.e.startup_error})")

    async def down(self):
        await self.c.aclose()
        await self.api.__aexit__()

    async def __aexit__(self, *_):
        await self.down()
        await self.sim_srv.__aexit__()

    async def login(self, u="admin", p="correct horse battery"):
        r = await self.c.post("/auth/login", json={"username": u, "password": p})
        assert r.status_code == 200, r.text

    async def trade(self, sym="ETHUSDT", side="LONG", order="market"):
        """Inject a signal at the current quote; ranking, AI, risk, execution and persistence are the real ones."""
        e = self.e
        e.tasks["scan"].cancel()  # the injected signal replaces the scan loop
        f, _ = e._analyse(sym)
        px = e.tickers[sym].last
        g = Signal(strategy="trend", side=side, entry=px, stop=px * (.98 if side == "LONG" else 1.02), quality=.9,
                   regime="Strong Uptrend", reasons=["test"], order=order)
        e._age_ok = lambda x: True
        f.b.t[-1] = e.rest.now_ms() // TF_MS["60"] * TF_MS["60"] - TF_MS["60"]
        e.setups = await e._rank([(sym, g)], {sym: f})
        e.setups[0].score, e.setups[0].status = 90, "valid"
        await e._decide()
        return e.setups[0]


@pytest.fixture
def world(make_settings, tmp_path):
    return lambda **kw: World(make_settings, tmp_path, **kw)


async def test_scan_covers_every_market_with_real_progress(world):
    async with world() as w:
        e = w.e
        assert e.progress["total"] == e.progress["analysed"] == len(e.universe.eligible) == 8
        assert all(e.analysis[x]["regime"] and e.analysis[x]["rs_rank"] is not None for x in e.universe.eligible)
        assert e.report.ok and e.mode == "STOPPED" and not e.entries_enabled
        st = e.status()
        assert st["environment"] == "SIMULATOR" and st["ws"]["connected"]
        await until(lambda: any(t.get("kind") == "scan" for t in e.events), what="scan event")


async def test_authentication_and_roles(world):
    async with world() as w:
        c = w.c
        assert (await c.get("/health")).json() == {"status": "ok", "ready": True, "database": True}
        paths = [(p, m.upper()) for p, ms in w.api.srv.config.app.openapi()["paths"].items() for m in ms
                 if p not in ("/health", "/auth/login", "/auth/logout")]
        assert len(paths) > 25
        for p, m in paths:
            r = await c.request(m, p.replace("{symbol}", "BTCUSDT").replace("{trade_id}", "1").replace("{run_id}", "1"), json={})
            assert r.status_code == 401, (p, r.status_code)
        assert (await c.post("/auth/login", json={"username": "admin", "password": "x"})).status_code == 401
        await w.login("viewer", "look only please")
        assert (await c.get("/system/status")).status_code == 200
        for p, m in paths:
            if m == "POST":
                r = await c.post(p.replace("{symbol}", "BTCUSDT"), json={"confirm": "CLOSE ALL"})
                assert r.status_code == 403, p
        await w.login()
        # Cross-site: header missing, or foreign origin
        r = await c.post("/system/pause", headers={"X-Requested-With": ""})
        assert r.status_code == 403
        assert (await c.post("/system/pause", headers={"Origin": "https://evil.example"})).status_code == 403
        assert (await c.post("/system/pause")).status_code == 200
        tok = c.cookies["cc_session"]
        assert (await c.post("/auth/logout")).status_code == 200
        r = await httpx.AsyncClient(base_url=c.base_url, cookies={"cc_session": tok}).get("/system/status")
        assert r.status_code == 401  # revoked server side
        for _ in range(6):
            r = await c.post("/auth/login", json={"username": "admin", "password": "bad"})
        assert r.status_code == 429


async def test_no_secret_in_any_response(world):
    async with world() as w:
        await w.login()
        blob = ""
        for p in ("/system/status", "/account/summary", "/risk/status", "/strategies", "/ai/agents", "/system/events", "/market/scanner",
                  "/market/BTCUSDT", "/backtests", "/performance", "/market/regime", "/market/universe", "/orders", "/positions", "/trades",
                  "/ai/analyses", "/market/opportunities", "/market/BTCUSDT/candles"):
            r = await w.c.get(p)
            assert r.status_code == 200, (p, r.text)
            blob += r.text
        for s in ("simkey", "simsecret", "correct horse battery", "look only please", "x" * 40):
            assert s not in blob


async def test_full_pipeline_order_fill_target_close_journal(world):
    async with world() as w:
        e, c = w.e, w.c
        e.ai = AiDesk(w.s, FakeProvider())
        await w.login()
        x = await w.trade()
        assert x.status == "not traded" and "stopped" in x.detail and not w.sim.pos  # entries are off until START
        assert (await c.post("/system/start")).json()["mode"] == "RUNNING"
        got = []

        async def listen():
            async with websockets.connect(f"ws://127.0.0.1:{w.ap}/ws", additional_headers={"Cookie": f"cc_session={c.cookies['cc_session']}"}) as s:
                async for m in s:
                    got.append(json.loads(m))
        li = asyncio.create_task(listen())
        await until(lambda: got, what="websocket hello")
        x = await w.trade()
        assert x.status == "ordered", (x.status, x.detail)
        assert "ETHUSDT" in w.sim.pos and e.m.rows["ETHUSDT"].state == "OPEN"
        p = (await c.get("/positions")).json()[0]
        assert p["stop"] == pytest.approx(x.signal.stop, rel=1e-3) and p["targets"] and p["managed"]
        # risk: 1% of 2,000 USDT including costs, never more
        assert 10 < p["risk"] <= 20
        assert (await c.get("/account/summary")).json()["equity"] == pytest.approx(2000, abs=20)  # the 50,000 wallet is not used
        kinds = lambda: [m["event"]["kind"] for m in got if m["type"] == "event"]  # noqa: E731
        await until(lambda: "order_filled" in kinds(), what="fill event")
        assert kinds().index("order_submitted") < kinds().index("order_filled")
        phases = [m["phase"] for m in got if m["type"] == "phase"]
        await until(lambda: "ORDER FILLED" in [m["phase"] for m in got if m["type"] == "phase"], what="filled phase")
        assert phases.index("ANALYZING") < phases.index("ORDER SUBMITTED")
        await until(lambda: e.phase == "POSITION ACTIVE", what="phase")
        # first target, then the breakeven stop
        t1 = p["targets"][0]
        await w.c.post(f"http://127.0.0.1:{w.sp}/sim/price", json={"symbol": "ETHUSDT", "price": t1 * 1.001})
        await until(lambda: e.m.rows["ETHUSDT"].plan["tp_done"] == 1 and e.m.rows["ETHUSDT"].stop > p["entry"] * .999, what="breakeven")
        await w.c.post(f"http://127.0.0.1:{w.sp}/sim/price", json={"symbol": "ETHUSDT", "price": p["entry"] * .995})
        await until(lambda: "ETHUSDT" not in e.m.rows, what="close")
        t = (await c.get("/trades")).json()[0]
        assert t["net_pnl"] > 0 and t["mode"] == "demo"
        await until(lambda: "position_closed" in kinds(), what="close event")

        async def reviewed():
            return len(await e.db.rows(select(TradeReview))) >= 2
        await until(reviewed, what="rule review and AI review")
        d = (await c.get(f"/trades/{t['id']}")).json()
        assert {r["source"] for r in d["reviews"]} == {"rules", "ai"} and len(d["fills"]) >= 3
        assert e.acct.equity == pytest.approx(2000 + t["net_pnl"], abs=.5)
        assert (await c.get("/performance")).json()["metrics"]["trades"] == 1
        assert (await e.db.rows(select(AiAnalysis)))[0].decision == "LONG"
        # only numbers and enums reach the model
        assert "simkey" not in "".join(e.ai.provider.seen)
        li.cancel()


async def test_ai_rejection_failure_and_threshold(world):
    async with world() as w:
        await w.login()
        await w.c.post("/system/start")
        e = w.e
        e.ai = AiDesk(w.s, FakeProvider("SHORT"))
        x = await w.trade(side="LONG")
        assert x.status == "AI rejected" and not w.sim.orders
        # AI outage: only setups above the stricter threshold may trade
        e.ai = AiDesk(w.s, FakeProvider(fail=True))
        w.s.min_score_without_ai = 95
        x = await w.trade(side="LONG")
        assert x.status == "not traded" and "95" in x.detail and not w.sim.orders
        w.s.min_score_without_ai = 70
        x = await w.trade(side="LONG")
        assert x.status == "ordered"


async def test_controls_close_cancel_pause_stop_emergency(world):
    async with world() as w:
        c, e = w.c, w.e
        await w.login()
        await c.post("/system/start")
        for s in ("ETHUSDT", "SOLUSDT"):
            e.corr.get = lambda a, b: 0.0
            assert (await w.trade(s)).status == "ordered"
        assert (await c.post("/positions/close-all", json={"confirm": "yes"})).status_code == 422
        assert (await c.post("/orders/cancel-all", json={"confirm": "CANCEL ALL"})).json()["ok"]
        assert not [o for o in w.sim.orders.values() if o.status == "New"]
        assert all(p.stop for p in w.sim.pos.values()) and len(w.sim.pos) == 2
        assert (await c.post("/system/pause")).json()["mode"] == "PAUSED"
        assert (await w.trade("XRPUSDT")).status == "not traded"
        assert (await c.post("/system/resume", json={})).json()["mode"] == "RUNNING"
        r = await c.post("/system/emergency-stop", json={"confirm": "EMERGENCY STOP"})
        assert r.json()["ok"] and not w.sim.pos and e.mode == "STOPPED" and "emergency" in e.kill.active
        assert (await c.post("/system/start")).status_code == 409
        assert (await c.post("/system/resume", json={"acknowledge": ["emergency"]})).json()["mode"] == "RUNNING"
        assert len(await e.db.rows(select(Trade))) == 2


async def test_backend_restart_recovers_position_and_does_not_auto_trade(world):
    async with world() as w:
        await w.login()
        await w.c.post("/system/start")
        assert (await w.trade()).status == "ordered"
        n = len(w.sim.orders)
        await w.down()
        w.sim.set_price("ETHUSDT", w.sim.quote("ETHUSDT")[0] * 1.001)
        await w.up()
        assert "ETHUSDT" in w.e.m.rows and w.e.m.rows["ETHUSDT"].state == "OPEN"
        assert w.e.mode == "PAUSED" and len(w.sim.orders) == n  # no duplicated targets, operator must resume
        assert w.e.acct.day_start > 0
        await w.login()
        assert (await w.c.post("/positions/close-all", json={"confirm": "CLOSE ALL"})).json()["ok"]
        assert len(await w.e.db.rows(select(Trade))) == 1


async def test_exchange_outage_trips_and_recovers(world):
    async with world() as w:
        await w.login()
        await w.c.post("/system/start")
        assert (await w.trade()).status == "ordered"
        w.s.risk.stale_data_s, w.s.risk.max_api_errors, w.s.risk.api_error_window_s = 2, 3, 5
        w.sim.faults.down = True
        await until(lambda: w.e.kill.blocked, 40, "kill switch")
        assert not w.e.entries_enabled and (await w.c.get("/system/status")).json()["block_reason"].startswith("kill switch")
        w.sim.faults.down = False
        await until(lambda: "ETHUSDT" in w.e.m.rows and not {"api_errors", "stale_data"} & set(w.e.kill.active), 60, "recovery")


async def test_websocket_drop_reconnects_and_backfills(world):
    async with world() as w:
        e = w.e
        st = e.public.bulk[0]
        for ws in list(w.sim.public.values()):
            await ws.close()
        await until(lambda: st.reconnects >= 1 and st.connected, 30, "reconnect")
        # a gap in the minute stream is detected and repaired through REST
        ser = e.store.get("BTCUSDT", "1")
        last = ser.rows[-1].copy()
        last[0] += 5 * 60_000
        e.store.on_minute("BTCUSDT", last, True)
        assert ("BTCUSDT", "1") in e.store.repair
        await e.repair_job()
        assert ("BTCUSDT", "1") not in e.store.repair


async def test_scan_at_midnight_waits_for_the_daily_candle(world):
    """A day is longer than the minutes in memory, so at 00:00 UTC every market lacks its daily candle until it is fetched."""
    async with world() as w:
        e = w.e
        e.tasks["repair"].cancel()  # the slow job must not be what saves the scan

        def midnight():
            for sym in e.watch():
                e.store.get(sym, "D").hi -= 1
                e.store.repair.add((sym, "D"))
        midnight()
        assert {e._analyse(x)[1] for x in e.watch()} == {"gap in D candles"}
        real, calls = e.rest.klines, {}

        async def klines(sym, tf, limit, *a, **k):
            calls[sym, tf] = calls.get((sym, tf), 0) + 1
            if sym == "ADAUSDT":
                raise BybitError(10001, "no candles")
            rows = await real(sym, tf, limit, *a, **k)
            day = e.rest.now_ms() // TF_MS["D"] * TF_MS["D"] - TF_MS["D"]
            return [r for r in rows if int(r[0]) < day] if calls[sym, tf] == 1 else rows  # published a moment later
        e.rest.klines = klines
        done = e.progress["finished"]
        e.bar_event.set()
        await until(lambda: e.progress["finished"] not in (done, None), 30, "the scan")
        assert e.progress["rejected"] == 1 and e.analysis["ADAUSDT"]["status"] == "no data"  # one broken market holds up nobody
        assert calls["ADAUSDT", "D"] == 1 and calls["BTCUSDT", "D"] == 2
        assert all(e.store.get(x, "D").last_close_time == e.rest.now_ms() // TF_MS["D"] * TF_MS["D"] for x in e.watch() if x != "ADAUSDT")
        # an exchange that does not answer delays nothing but the repair
        midnight()

        async def down(*a, **k):
            raise TransportError("down")
        e.rest.klines, done = down, e.progress["finished"]
        e.bar_event.set()
        await until(lambda: e.progress["finished"] not in (done, None), 30, "the scan without candles")
        assert e.progress["rejected"] == len(e.watch()) and "scan" not in e.task_errors


async def test_database_failure_is_visible_and_blocks_start(world):
    async with world() as w:
        await w.login()

        async def bad():
            return False
        w.e.db.ping = bad
        assert (await w.c.get("/health")).status_code == 503
        r = await w.c.post("/system/start")
        assert r.status_code == 409 and "database unavailable" in str(r.json())


async def test_unverified_demo_account_never_trades(world):
    async with world(bybit_api_key="wrong") as w:
        assert not w.e.can_trade
        await w.login()
        r = await w.c.post("/system/start")
        assert r.status_code == 409 and w.e.mode == "STOPPED"
        assert (await w.trade()).status == "not traded" and not w.sim.orders
        assert w.e.progress["analysed"] == 8  # market analysis still works


async def test_startup_retries_while_exchange_is_down(world, monkeypatch):
    w = world()
    w.sim.faults.down = True
    db = Database(w.db_url)
    await db.create_all()
    await db.close()
    w.sim_srv = await Server(create(w.sim), w.sp).__aenter__()
    await w.up(wait=False)
    try:
        await until(lambda: w.e.startup_error, 40, "startup error")
        await w.login()
        assert (await w.c.get("/system/status")).json()["phase"] == "ERROR"
        assert (await w.c.get("/positions")).status_code == 503
        w.sim.faults.down = False
        await until(lambda: w.e.ready, 60, "late start")
    finally:
        await w.__aexit__()


async def test_auto_resume_continues_only_what_was_running(world):
    async with world(trading_mode="paper", bybit_api_key="", bybit_api_secret="", auto_resume=True) as w:
        await w.login()
        assert (await w.c.post("/system/start")).json()["ok"]
        await w.down()
        await w.up()
        assert w.e.mode == "RUNNING"
        await w.login()
        assert (await w.c.post("/system/stop")).json()["ok"]
        await w.down()
        await w.up()
        assert w.e.mode == "STOPPED"


async def test_paper_mode_trades_without_account_and_survives_restart(world):
    async with world(trading_mode="paper", bybit_api_key="", bybit_api_secret="") as w:
        await w.login()
        assert (await w.c.post("/system/start")).json()["ok"]
        assert (await w.trade()).status == "ordered"
        assert not w.sim.orders and not w.sim.pos  # nothing reached the exchange
        await w.down()
        await w.up()
        assert "ETHUSDT" in w.e.m.positions and w.e.m.rows["ETHUSDT"].state == "OPEN"
        await w.login()
        assert (await w.c.post("/positions/close-all", json={"confirm": "CLOSE ALL"})).json()["ok"]
        t = await w.e.db.rows(select(Trade))
        assert t[0].mode == "paper"


async def test_simulator_and_real_history_never_mix(world):
    async with world() as w:
        await w.e.db.set_config("exchange_kind", {"kind": "real"})
        with pytest.raises(RuntimeError, match="separate DATABASE_URL"):
            await w.e._boot()


async def test_daily_loss_blocks_entries_and_drawdown_needs_acknowledgement(world):
    async with world() as w:
        await w.login()
        await w.c.post("/system/start")
        e = w.e
        e.acct.day_start = e.acct.equity / .96
        await e.risk_job()
        assert "daily_loss" in e.kill.active and (await w.trade()).status == "not traded"
        e.acct.day_start = e.acct.equity
        await e.risk_job()
        assert "daily_loss" not in e.kill.active
        e.acct.peak = e.acct.equity / .88
        await e.risk_job()
        assert "drawdown" in e.kill.active
        assert (await w.c.post("/system/resume", json={})).status_code == 409
        assert (await w.c.post("/system/resume", json={"acknowledge": ["drawdown"]})).status_code == 200


async def test_slow_dashboard_cannot_block_the_engine(world):
    async with world() as w:
        q = asyncio.Queue(3)
        w.e.subscribers.add(q)
        for _ in range(10):
            w.e.publish({"type": "x"})
        assert q not in w.e.subscribers


def test_simulator_serves_the_forming_candle_at_any_moment():
    m, now = make_sim(1).markets["BTCUSDT"], Sim().now() // TF_MS["60"] * TF_MS["60"]
    for tf in ("1", "5", "15", "60"):
        for minute in range(0, 60, 1):
            t = now + minute * 60_000 + 30_000
            k = m.klines(tf, t, None, None, 50)
            assert len(k) == 50 and k[-1, 0] == t // TF_MS[tf] * TF_MS[tf] and set(np.diff(k[:, 0])) == {TF_MS[tf]}


async def test_candles_are_ascending_with_matching_indicators(world):
    async with world() as w:
        await w.login()
        for tf in ("5", "60", "240"):
            d = (await w.c.get(f"/market/ETHUSDT/candles?tf={tf}&limit=300")).json()
            t, c = [x[0] for x in d["candles"]], [x[4] for x in d["candles"]]
            assert len(t) == 300 and {b - a for a, b in zip(t, t[1:], strict=False)} == {TF_MS[tf]}
            assert abs(t[-1] + TF_MS[tf] / 2 - time.time() * 1000) <= TF_MS[tf]  # ends with the forming candle
            assert d["indicators"]["ema20"][0] is None and min(c[-60:]) <= d["indicators"]["ema20"][-1] <= max(c[-60:])
        assert (await w.c.get("/market/NOPEUSDT/candles")).status_code == 404
        assert (await w.c.get("/market/ETHUSDT/candles?tf=7")).status_code == 422


async def test_study_runs_in_its_own_process(world, tmp_path, monkeypatch):
    (tmp_path / "mt4").mkdir()
    for k in range(2):
        np.save(tmp_path / "mt4" / f"T{k}USDT.npy", walk(200 * 96, seed=k, liquid=True))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    async with world(base_tf="5") as w:  # the engine's timeframe must not leak into the study
        await w.login()
        d = [time.strftime("%Y-%m-%d", time.gmtime(1_699_920_000 + x * 86400)) for x in (0, 190)]
        b = {"kind": "single", "start": d[0], "end": d[1], "min_score": 40}
        for bad in ({"tf": "5"}, {"start": d[1], "end": d[0]}, {"strategies": ["nope"]}):
            assert (await w.c.post("/backtests", json=b | bad)).status_code == 422
        r = await w.c.post("/backtests", json=b)
        assert r.status_code == 202 and (await w.c.post("/backtests", json=b)).status_code == 409

        async def done():
            x = (await w.c.get(f"/backtests/{r.json()['id']}")).json()
            return x if x["status"] != "RUNNING" else None
        x = await until(done, 40, "study")
        assert x["status"] == "DONE", x["error"]
        assert x["config"]["tf"] == "60" and x["results"]["full"]["trades"] > 0


async def test_websocket_needs_session_and_same_origin(world):
    async with world() as w:
        await w.login()
        url, ck = f"ws://127.0.0.1:{w.ap}/ws", {"Cookie": f"cc_session={w.c.cookies['cc_session']}"}
        for hd in ({}, {"Cookie": "cc_session=a.b"}, ck | {"Origin": "https://evil.example"}):
            with pytest.raises(websockets.InvalidStatus):
                async with websockets.connect(url, additional_headers=hd):
                    pass
        async with websockets.connect(url, additional_headers=ck) as s:
            assert json.loads(await s.recv())["type"] == "hello"


async def test_hundreds_of_markets(world):
    async with world(n=320) as w:
        # a few synthetic markets fall below the liquidity filters, as intended
        assert len(w.e.universe.eligible) > 300 and w.e.progress["analysed"] == len(w.e.watch())
        assert w.e.progress["duration_s"] < 60
        await w.login()
        r = (await w.c.get("/market/scanner")).json()
        assert len(r["rows"]) == 320
        assert np.isfinite([x["price"] for x in r["rows"]]).all()
        assert w.e.public.connected


async def test_signals_are_persisted_with_reasons(world):
    async with world() as w:
        await w.trade()
        s = await w.e.db.rows(select(StrategySignal).where(StrategySignal.symbol == "ETHUSDT").order_by(StrategySignal.id.desc()))
        assert s[0].status == "not traded" and s[0].data["detail"] and s[0].data["features"]
        assert not await w.e.db.rows(select(PositionRow)) and not await w.e.db.rows(select(OrderRow))
        assert await w.e.db.rows(select(SystemEvent))


@pytest.mark.parametrize("tf", ["5", "15", "30"])
async def test_correlation_exists_on_every_base_timeframe(world, tf):
    async with world(base_tf=tf) as w:
        a = [w.e.analysis[x] for x in w.e.universe.eligible]
        assert all(x["btc_corr"] is not None and x["cluster"] is not None for x in a)


async def test_watching_a_book_never_feeds_decisions(world):
    async with world() as w:
        assert (await w.c.get("/market/ETHUSDT/book")).status_code == 401
        await w.login()
        assert (await w.c.get("/market/NOPEUSDT/book")).status_code == 404

        async def book(sym):
            r = (await w.c.get(f"/market/{sym}/book")).json()
            return r if r["ts"] else None
        b = await until(lambda: book("ETHUSDT"), what="a book")
        bids, asks = [p for p, _ in b["bids"]], [p for p, _ in b["asks"]]
        assert bids == sorted(bids, reverse=True) and asks == sorted(asks) and bids[0] < asks[0]
        assert "ETHUSDT" in w.e.feed and "ETHUSDT" not in w.e.books  # shown, but invisible to scoring, AI and execution
        assert not any("allLiquidation" in t for t in w.e.public.focus.topics)
        await w.e.focus({"ETHUSDT"})  # now under decision: the same live book is used at once
        assert w.e.books["ETHUSDT"] is w.e.feed["ETHUSDT"] and w.e.books["ETHUSDT"].valid
        await w.e.focus(set())
        assert not w.e.books and "ETHUSDT" in w.e.feed
        for s in ("BTCUSDT", "SOLUSDT", "XRPUSDT", "ADAUSDT"):
            await w.c.get(f"/market/{s}/book")
        assert set(w.e.watched) == {"SOLUSDT", "XRPUSDT", "ADAUSDT"}
        w.e.watched = dict.fromkeys(w.e.watched, 0.0)
        await w.e.focus(set())
        assert not w.e.feed and not w.e.public.focus.topics  # nobody looks any more
