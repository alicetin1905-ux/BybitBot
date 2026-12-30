import asyncio
from decimal import Decimal

import httpx
import numpy as np
import pytest
from sqlalchemy import select

from app.db import Database, OrderFill, OrderRow, PositionRow, RiskEvent, Trade, TradeReview
from app.exchange.rest import BybitError, BybitRest, RateLimiter
from app.execution.broker import BybitBroker, OrderReq, PaperBroker
from app.execution.manager import Plan, TradeManager
from app.market.universe import Spec, Ticker
from app.risk.engine import Decision
from app.risk.kill import KillSwitches
from simulator.server import Market, Sim, create
from simulator.synthetic import walk
from tests.helpers import frame

SYM = "AUSDT"


class Env:
    """The production client, broker and manager talking to the V5 simulator."""

    def __init__(self, make_settings, tmp_path, paper=False):
        self.s = make_settings(bybit_rest_url="http://127.0.0.1:1", allow_local_simulator=True, bybit_api_key="simkey",
                               bybit_api_secret="simsecret")
        self.sim = Sim()
        for s in (SYM, "BUSDT"):
            self.sim.markets[s] = Market(s, walk(400, seed=1), 0)
            self.sim.markets[s].override = 100.0
        self.db = Database(f"sqlite+aiosqlite:///{tmp_path}/t.db")
        self.rest = BybitRest(self.s, httpx.ASGITransport(app=create(self.sim)))
        self.rest.private = self.rest.market = RateLimiter(100_000)
        self.events, self.paper, self.tick_ts, self.paper_state = [], paper, None, None

    def ticker(self, sym):
        import time
        p, b, a = self.sim.quote(sym)
        return Ticker(sym, p, p, p, b, a, 1, 1, 0, p, p, 1e8, 1e6, 0, 0, 1e-4, 10, time.time())

    async def start(self):
        await self.db.create_all()
        self.specs = {d["symbol"]: Spec.parse(d) for d in await self.rest.instruments()}
        self.boot()
        return self

    def boot(self):
        """(Re)create all in-memory state, as after a process restart."""
        self.kill = KillSwitches()

        async def emit(kind, msg, data):
            self.events.append((kind, data))
        if self.paper:
            def save(st):
                self.paper_state = st
            self.broker = PaperBroker(self.ticker, self.specs.get, 2000, .00055, .0002, 3, save, self.paper_state)
        else:
            self.broker = BybitBroker(self.rest)
        self.m = TradeManager(self.s, self.db, self.broker, self.kill, self.specs.get, self.ticker, emit, poll_s=.002)
        self.m.UNKNOWN_GRACE_S = .15

    async def ready(self):
        await self.m.load()
        await self.m.sync()
        return self

    def price(self, px, sym=SYM):
        self.sim.set_price(sym, px)
        if self.paper:
            self.broker.on_tick(sym)

    async def open(self, side="LONG", qty="10", stop=98.0, limit=False, entry=100.0, sym=SYM):
        d = Decision(True, [], Decimal(qty), 5, 200, 1000, 20)
        return await self.m.open_trade(Plan(sym, side, entry, stop, d, limit, "trend", "1", "Strong bullish trend", 80, None,
                                            {"reasons": ["t"]}))

    async def syncs(self, n=2):
        for _ in range(n):
            await self.m.sync()

    async def all(self, model):
        return await self.db.rows(select(model))

    def live(self):
        return [o for o in self.sim.orders.values() if o.status == "New"]


@pytest.fixture(params=["demo", "paper"])
async def env(request, make_settings, tmp_path):
    e = await Env(make_settings, tmp_path, request.param == "paper").start()
    yield await e.ready()
    await e.db.close()


@pytest.fixture
async def demo(make_settings, tmp_path):
    e = await Env(make_settings, tmp_path).start()
    yield await e.ready()
    await e.db.close()


async def pos(e, sym=SYM):
    return (await e.broker.positions()).get(sym)


async def test_entry_is_verified_protected_and_targeted(env):
    assert (await env.open())[0]
    row = env.m.rows[SYM]
    p = await pos(env)
    assert row.state == "OPEN" and p.qty == 10 and p.stop == pytest.approx(98)
    tps = sorted(o.price for o in await env.broker.open_orders())
    assert tps == pytest.approx(row.plan["targets"], abs=.02) and all(o.reduce_only for o in await env.broker.open_orders())
    assert sorted(row.plan["tp_qty"]) == [3, 3, 4]
    kinds = [k for k, _ in env.events]
    assert kinds.index("order_submitted") < kinds.index("order_filled")


async def test_full_winner(env):
    await env.open()
    t = env.m.rows[SYM].plan["targets"]
    env.price(t[0] + .05)
    await env.syncs()
    row, p = env.m.rows[SYM], await pos(env)
    assert row.plan["tp_done"] == 1 and p.qty == 6 and p.stop > row.entry, "stop moved to break-even"
    env.price(t[1] + .05)
    await env.syncs()
    assert (await pos(env)).stop == pytest.approx(row.entry + abs(row.entry - row.initial_stop), abs=.02)
    env.price(t[2] + .05)
    await env.syncs()
    tr = (await env.all(Trade))[0]
    assert tr.exit_reason == "target 3" and tr.result == "WIN" and 1.9 < tr.r_multiple < 2.4
    assert tr.net_pnl == pytest.approx(tr.gross_pnl - tr.fees - tr.funding) and tr.data["complete"]
    assert len(await env.all(OrderFill)) == 4 and len(await env.all(TradeReview)) == 1
    assert not env.m.rows and (await env.all(PositionRow))[0].state == "CLOSED"


async def test_stop_loss(env):
    await env.open()
    env.price(97.9)
    await env.syncs()
    tr = (await env.all(Trade))[0]
    assert tr.exit_reason == "stop" and -1.3 < tr.r_multiple < -1
    assert not await env.broker.open_orders()


async def test_breakeven_stop_after_first_target(env):
    await env.open("SHORT", stop=102.0)
    env.price(env.m.rows[SYM].plan["targets"][0] - .05)
    await env.syncs()
    env.price(100.5)
    await env.syncs()
    tr = (await env.all(Trade))[0]
    assert tr.exit_reason == "breakeven stop" and tr.net_pnl > 0


async def test_wallet_matches_journal(env):
    before = (await env.broker.wallet()).equity
    await env.open()
    env.price(97.5)
    await env.syncs()
    after = (await env.broker.wallet()).equity
    assert after - before == pytest.approx((await env.all(Trade))[0].net_pnl, abs=1e-6)


async def test_no_second_entry_in_same_symbol(env):
    await env.open()
    assert not (await env.open())[0]
    assert (await pos(env)).qty == 10


async def test_stored_orders_reach_their_final_state(env):
    """The order list must not show the exit or the targets of a closed trade as still open."""
    await env.open()
    await env.syncs()
    assert {o.status for o in await env.all(OrderRow) if o.purpose != "entry"} == {"New"}
    env.price(env.m.rows[SYM].plan["targets"][0] + .05)
    await env.syncs()
    assert (await env.m.close_all())["ok"]
    await env.syncs()
    got = {o.purpose: (o.status, o.filled_qty) for o in await env.all(OrderRow)}
    assert got["exit"][0] == "Filled" and got["exit"][1] == 6 and got["tp1"][0] == "Filled"
    assert got["tp2"][0] == got["tp3"][0] == "Cancelled" and got["entry"][0] == "Filled"


async def test_limit_entry_fill_and_timeout(env):
    ok, _ = await env.open(limit=True, entry=99.5)
    assert ok and env.m.rows[SYM].state == "PENDING_ENTRY" and await pos(env) is None
    env.price(99.4)
    await env.syncs()
    assert env.m.rows[SYM].state == "OPEN" and (await pos(env)).stop
    env.price(97)
    await env.syncs()
    env.price(100)
    await env.open(limit=True, entry=99.5)
    env.m.s = env.s.model_copy(update={"limit_entry_timeout_s": .01})
    await asyncio.sleep(.02)
    await env.syncs(3)
    assert not env.m.rows and not await env.broker.open_orders()
    assert (await env.all(PositionRow))[-1].state == "FAILED"


async def test_operator_close_all_and_cancel_all(env):
    await env.open()
    await env.open(sym="BUSDT")
    assert (await env.m.cancel_all())["ok"]
    assert not [o for o in await env.broker.open_orders()] and (await pos(env)).stop, "stops survive cancel-all"
    await env.syncs()
    assert not await env.broker.open_orders(), "cancelled targets are not silently re-created"
    r = await env.m.close_all(wait_s=5)
    assert r == {"ok": True, "remaining": []}
    assert {t.exit_reason for t in await env.all(Trade)} == {"operator"}


async def test_strategy_exit_closes_at_market(env):
    await env.open()
    f = frame(walk(1500, seed=1))
    row = env.m.rows[SYM]
    f.b.t[-1] = row.plan["filled_ms"] + 200 * 3_600_000
    row.plan = {**row.plan, "filled_ms": row.plan["filled_ms"] - 200 * 3_600_000}
    await env.m.bar_closed(SYM, f)
    await env.syncs()
    assert (await env.all(Trade))[0].exit_reason == "time"


# ---- failure behaviour (real client only) ------------------------------------------------------------
async def test_lost_response_does_not_duplicate(demo):
    demo.sim.faults.lose_response = 1  # the order executed, but we never heard back
    await demo.open()
    assert demo.m.rows[SYM].state == "PENDING_ENTRY"
    await demo.syncs()
    assert demo.m.rows[SYM].state == "OPEN" and (await pos(demo)).qty == 10
    assert sum(o.link.endswith("-E") for o in demo.sim.orders.values()) == 1


async def test_request_that_never_arrived_fails_cleanly(demo):
    demo.sim.faults.drop_request = 1
    await demo.open()
    await demo.syncs()
    assert demo.m.rows, "too early to give up"
    await asyncio.sleep(.2)
    await demo.syncs()
    assert not demo.m.rows and not demo.sim.orders and demo.m.order_failures == 1


async def test_crash_between_intent_and_result(demo):
    demo.sim.faults.lose_response = 1
    await demo.open()
    demo.boot()  # process dies here
    assert not (await demo.open())[0], "no entries before reconciliation"
    await demo.ready()
    assert demo.m.rows[SYM].state == "OPEN"
    assert not (await demo.open())[0] and (await pos(demo)).qty == 10


async def test_restart_with_open_position_and_offline_exit(env):
    await env.open()
    row_id = env.m.rows[SYM].id
    env.boot()
    await env.ready()
    assert env.m.rows[SYM].id == row_id and len(await env.broker.open_orders()) == 3
    env.price(97)
    env.boot()  # the stop fired while the bot was down
    await env.ready()
    assert (await env.all(Trade))[0].exit_reason == "stop"


async def test_partial_market_fill(demo):
    demo.sim.faults.partial = .5
    await demo.open()
    row = demo.m.rows[SYM]
    assert row.qty == 5 and sum(row.plan["tp_qty"]) == 5 and (await pos(demo)).stop


async def test_missing_stop_is_attached(demo):
    demo.sim.faults.ignore_stop = 1
    await demo.open()
    assert (await pos(demo)).stop == pytest.approx(98)
    demo.sim.pos[SYM].stop = None  # vanishes later
    await demo.syncs()
    assert (await pos(demo)).stop == pytest.approx(98)


async def test_unprotectable_position_is_closed(demo):
    demo.sim.faults.ignore_stop, demo.sim.faults.refuse_stop = 1, True
    await demo.open()
    await demo.syncs()
    assert await pos(demo) is None
    assert (await demo.all(Trade))[0].exit_reason == "unprotected"
    assert any(e.kind == "unprotected" for e in await demo.all(RiskEvent))


async def test_rejections_trip_kill_switch(demo):
    demo.sim.faults.reject = 3
    for _ in range(3):
        assert not (await demo.open())[0]
    assert "order_failures" in demo.kill.active and not (await demo.open())[0]


async def test_abnormal_slippage_trips_kill_switch(demo):
    demo.sim.faults.slip = .01
    await demo.open(stop=95)
    assert "slippage" in demo.kill.active and (await pos(demo)).stop


async def test_unexpected_size_and_foreign_positions(demo):
    await demo.open()
    demo.sim.pos[SYM].qty = 25
    await demo.syncs()
    assert "reconciliation" in demo.kill.active
    from simulator.server import Pos
    demo.sim.pos["BUSDT"] = Pos("Buy", 3, 100)
    await demo.syncs()
    assert demo.m.foreign == {"BUSDT"} and "invalid_exposure" in demo.kill.active
    assert (await demo.m.close_all(wait_s=5))["ok"] and not demo.sim.pos


async def test_position_closed_outside_bot(demo):
    await demo.open()
    await demo.broker.place(OrderReq(SYM, "Sell", Decimal(10), "manual", reduce_only=True))
    await demo.syncs()
    assert (await demo.all(Trade))[0].exit_reason == "closed outside the bot"


async def test_late_executions_are_awaited(demo):
    await demo.open()
    demo.sim.faults.exec_lag = .1
    demo.price(97)
    await demo.syncs(1)
    assert not await demo.all(Trade)
    await asyncio.sleep(.12)
    await demo.syncs(1)
    assert (await demo.all(Trade))[0].data["complete"]


async def test_exchange_outage_keeps_state(demo):
    from app.exchange.rest import TransportError
    await demo.open()
    demo.sim.faults.down = True
    with pytest.raises(TransportError):
        await asyncio.wait_for(demo.m.sync(), 20)
    assert demo.m.rows[SYM].state == "OPEN"
    demo.sim.faults.down = False
    await demo.syncs()
    assert demo.m.rows[SYM].state == "OPEN" and len(demo.live()) == 3


async def test_cancelled_target_is_replaced(demo):
    await demo.open()
    next(o for o in demo.sim.orders.values() if o.link.endswith("-T2")).status = "Cancelled"
    await demo.syncs()
    assert len(demo.live()) == 3
    assert {r.status for r in await demo.all(OrderRow) if r.purpose == "tp2"} >= {"Cancelled"}


async def test_simulator_enforces_exchange_rules(demo):
    with pytest.raises(BybitError):
        await demo.broker.place(OrderReq(SYM, "Buy", Decimal("0.0001"), "x"))
    with pytest.raises(BybitError):
        await demo.broker.place(OrderReq(SYM, "Sell", Decimal("1"), "y", reduce_only=True))
    bad = BybitRest(demo.s.model_copy(update={"bybit_api_secret": type(demo.s.bybit_api_secret)("wrong!")}),
                    demo.rest.http._transport)
    with pytest.raises(BybitError):
        await bad.get("/v5/account/info", auth=True)


def test_market_path_reproduces_ohlc():
    r = walk(300, seed=4)
    m = Market("X", r, 0)
    for i in (5, 100, 299):
        p = m.path(i)
        got = [p[0, 1], p[:, 2].max(), p[:, 3].min(), p[-1, 4]]
        np.testing.assert_allclose(got, r[i, 1:5], rtol=1e-9)
