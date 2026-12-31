"""Following signals on paper, phone notifications, reuse of an AI answer, and the check of the liquidation map."""
import asyncio
import json
import time
from datetime import UTC, datetime

import httpx
import numpy as np
import pytest
from sqlalchemy import select

from app.ai.agents import LANGUAGE, AiDesk
from app.config import Settings
from app.db import (
    AiAnalysis,
    Database,
    LiquidationCheck,
    OpportunityScore,
    ShadowTrade,
    StrategySignal,
)
from app.market.candles import CandleStore
from app.market.liquidations import (
    HOUR,
    MIN_HOURS,
    Estimate,
    Liquidations,
    estimate,
    hit_score,
    judge,
)
from app.notify import BEAT_S, SILENCE_MIN, Notifier
from app.quant.features import Frame
from app.shadow import ENOUGH, Shadow, conclusion, figures, follow, group
from tests.test_system import FakeProvider, until, world  # noqa: F401

T0 = 1_700_006_400_000 // 86_400_000 * 86_400_000
BAR = 200


def candles(after, n=BAR + 1):
    """`n` quiet hours at 100, then the given (open, high, low, close)."""
    rows = [[T0 + k * HOUR, 100, 100.2, 99.8, 100 + .05 * (-1) ** k, 10, 1000] for k in range(n)]
    rows += [[T0 + (n + k) * HOUR, *x, 10, 1000] for k, x in enumerate(after)]
    return np.array(rows, dtype=float)


def frame(rows):
    def up(k):
        m = len(rows) // k * k
        g = rows[:m].reshape(-1, k, 7)
        return np.stack([g[:, 0, 0], g[:, 0, 1], g[:, :, 2].max(1), g[:, :, 3].min(1), g[:, -1, 4], g[:, :, 5].sum(1), g[:, :, 6].sum(1)], 1)
    return Frame("60", rows, up(4), up(24))


def sig(**kw):
    return ShadowTrade(**({"symbol": "AUSDT", "strategy": "trend", "side": "LONG", "tf": "60", "bar": T0 + BAR * HOUR, "entry": 100, "stop": 98,
                           "score": 70, "status": "wait", "ai_decision": "WAIT", "ai_confidence": .6, "state": "OPEN", "r": None, "closed": None} | kw))


def test_a_declined_signal_gets_the_result_it_would_have_had():
    s = Settings(_env_file=None)
    up = follow(s, frame(candles([(100, 101, 99.9, 101), (101, 110, 100.9, 109)])), sig())
    assert up["state"] == "CLOSED" and up["reason"] == "target 3" and 2.2 < up["r"] < 2.4  # .4*1.5 + .3*2.5 + .3*3.5 = 2.4, less costs
    down = follow(s, frame(candles([(100, 100.5, 97, 97.5)])), sig())
    assert down["reason"] == "stop" and -1.15 < down["r"] < -1
    short = follow(s, frame(candles([(100, 100.1, 99, 99), (99, 99.1, 90, 91)])), sig(side="SHORT", stop=102))
    assert short["reason"] == "target 3" and short["r"] > 2.2
    assert follow(s, frame(candles([])), sig()) == {} == follow(s, frame(candles([(100, 100.5, 99.5, 100)])), sig())  # nothing is decided yet
    assert follow(s, frame(candles([(103, 104, 102, 103)])), sig())["state"] == "NO_FILL"  # the price had run away
    assert follow(s, frame(candles([])), sig(bar=T0))["state"] == "NO_DATA"


def test_groups_and_conclusion():
    s = Settings(_env_file=None)
    assert group(sig(), s) == "ai_no" and group(sig(ai_decision="LONG"), s) == "ai_yes" and group(sig(ai_decision="LONG", ai_confidence=.4), s) == "ai_no"
    assert group(sig(ai_decision="", score=50), s) == "low_score" and group(sig(ai_decision="", score=70), s) == "other"

    def row(k, r, **kw):
        b = T0 + k * 10 * HOUR
        return sig(**({"bar": b, "state": "CLOSED", "r": r, "closed": b + 5 * HOUR} | kw))
    lost = [row(k, -1 + .1 * (k % 3)) for k in range(ENOUGH)]
    assert conclusion(figures(lost[:-1])) == "early" and conclusion(figures(lost)) == "right"
    assert conclusion(figures([row(k, 1 + .1 * (k % 3)) for k in range(ENOUGH)])) == "wrong"
    assert conclusion(figures([row(k, 1 if k % 2 else -1) for k in range(ENOUGH)])) == "unclear"
    f = figures([row(0, 1), row(0, 1, bar=T0 + 2 * HOUR), row(0, None, symbol="B", state="OPEN", closed=None), row(1, -1), row(2, 0, state="NO_FILL"), row(3, 0, state="NO_DATA")])
    assert (f["done"], f["repeats"], f["open"], f["no_fill"], f["wins"], f["total_r"]) == (2, 1, 1, 1, 1, 0)
    assert figures([]) == {"open": 0, "repeats": 0, "no_fill": 0, "done": 0}


async def test_signals_are_collected_once_and_followed(tmp_path):
    s = Settings(_env_file=None)
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/s.db")
    await db.create_all()
    store, rows = CandleStore(("60", "240", "D"), 600), candles([(100, 100.5, 97, 97.5)])
    f = frame(rows)
    for tf, x in (("60", f.b), ("240", f.h1), ("D", f.h4)):
        store.load("AUSDT", tf, np.stack([x.t, x.o, x.h, x.l, x.c, x.v, x.q], 1))
    now = [T0 + (BAR + 1) * HOUR + 60_000]
    x = Shadow(s, db, store, lambda: now[0])

    async def signal(status, **kw):
        g = await db.add(StrategySignal(**({"symbol": "AUSDT", "strategy": "trend", "side": "LONG", "bar": T0 + BAR * HOUR, "entry": 100, "stop": 98,
                                            "status": status, "data": {}} | kw)))
        await db.add(OpportunityScore(signal_id=g.id, symbol=g.symbol, score=66, components={}))
        return g
    a = await signal("wait")
    await db.add(AiAnalysis(signal_id=a.id, symbol="AUSDT", decision="WAIT", confidence=.6, status="ok", model="m", data={}))
    await signal("expired")  # the same bar again, after a restart
    await signal("below threshold", symbol="GONEUSDT")
    assert await x.collect() == 0  # the decision may still be running
    now[0] += HOUR
    assert await x.collect() == 2 and await x.collect() == 0
    await x.update()
    v = await x.view()
    assert v["groups"]["ai_no"]["done"] == 1 and v["groups"]["ai_no"]["total_r"] < -1 and v["groups"]["low_score"]["open"] == 0
    assert v["conclusion"] == "early" and len(v["recent"]) == 1 and v["recent"][0]["status"] == "wait" and v["recent"][0]["reason"] == "stop"
    assert v["groups"]["other"]["open"] == 1  # a market without candles stays open until its history is out of reach
    now[0] += 600 * HOUR
    await x.update()
    assert (await x.view())["groups"]["other"]["open"] == 0
    await db.close()


async def test_a_restart_does_not_ask_the_ai_again(world):  # noqa: F811
    async with world() as w:
        await w.login()
        await w.c.post("/system/start")
        e, p = w.e, FakeProvider("SHORT")
        e.ai = AiDesk(w.s, p)
        x = await w.trade(side="LONG")
        asked = len(p.seen)
        assert x.status == "AI rejected" and asked == 7
        again = await e._rank([(x.symbol, x.signal)], {x.symbol: x.frame})
        again[0].status = "valid"
        e.setups = again
        await e._decide()
        y = e.setups[0]
        assert len(p.seen) == asked and y.status == "AI rejected" and y.verdict.as_dict() == x.verdict.as_dict() and len(y.verdict.reports) == 6
        assert e.events[-1]["data"].get("reused") or any(v["data"].get("reused") for v in e.events)
        assert len(await e.db.rows(select(AiAnalysis))) == 1
        y.signal.entry *= 1.001  # another proposal is another question
        assert await e._known_verdict(y) is None
        r = (await w.c.get("/ai/scorecard")).json()
        assert r["conclusion"] == "early" and set(r["groups"]) == {"ai_yes", "ai_no", "low_score", "other"}
        assert "shadow" not in e.task_errors and not e.kill.active


async def test_the_language_changes_only_the_wording(make_settings):
    seen = []

    class P(FakeProvider):
        async def complete(self, system, content, schema, effort):
            seen.append((system, content))
            return await super().complete(system, content, schema, effort)
    from tests.test_ai import PAYLOAD
    for lang in ("nl", "en"):
        await AiDesk(make_settings(text_language=lang), P()).analyse("LONG", PAYLOAD)
    nl, en = sorted(seen[:7]), sorted(seen[7:])
    assert all(a[0] == b[0] + LANGUAGE["nl"] and a[1] == b[1] for a, b in zip(nl, en, strict=True)) and "Dutch" in LANGUAGE["nl"]


@pytest.fixture
async def phone(tmp_path, make_settings):
    got, reply = [], [200]

    def answer(q):
        got.append((q.method, q.url.path, json.loads(q.content) if q.content else None))
        return httpx.Response(reply[0], json={})
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/n.db")
    await db.create_all()
    yield Notifier(make_settings(), db, httpx.MockTransport(answer)), got, reply, db
    await db.close()


async def test_notifications_say_what_matters_without_amounts(phone):
    n, got, _, _ = phone
    await n.event("position_closed", {"symbol": "AUSDT", "side": "LONG", "r": 1.2, "net_pnl": 24.56, "reason": "target 3"}, "info")
    assert not got  # off until the operator wants it
    assert await n.enable() and got[0][2]["topic"] == n.topic and len(n.topic) > 30
    got.clear()
    await n.event("order_filled", {"symbol": "AUSDT", "side": "LONG", "qty": 12.5, "price": 1.25}, "info")
    await n.event("position_closed", {"symbol": "AUSDT", "side": "LONG", "r": 1.2, "net_pnl": 24.56, "reason": "target 3"}, "info")
    for _ in range(3):  # the same thing again within a short time
        await n.event("kill", {"switch": "drawdown", "active": True}, "warning")
    await n.event("kill", {"switch": "drawdown", "active": False}, "info")
    await n.event("system", {}, "error")
    await n.event("scan", {}, "info")
    assert [x[2]["title"] for x in got] == ["Nieuwe trade: A long", "A long gesloten: +1,20R", "Veiligheidsstop: maximale terugval bereikt", "De bot kan niet starten"]
    assert "zelf vrijgeven" in got[2][2]["message"] and got[2][2]["priority"] == 5 and "doel 3" in got[1][2]["message"]
    assert "24.56" not in json.dumps(got) and "12.5" not in json.dumps(got)
    got.clear()
    await n.event("kill", {"switch": "emergency", "active": True}, "warning")  # this one closes positions, the others do not
    assert "alle posities te sluiten" in got[0][2]["message"] and "houden hun stop" not in got[0][2]["message"]
    got.clear()
    for st in ("timeout", "ok", "timeout", "budget", "timeout"):
        await n.event("ai_decision", {"status": st}, "warning")
    assert not got
    await n.event("ai_decision", {"status": "auth"}, "warning")
    await n.event("ai_decision", {"status": "auth"}, "warning")
    assert len(got) == 1 and "aanmelding" in got[0][2]["message"]
    for k in range(50):
        await n.event("order_filled", {"symbol": f"S{k}USDT", "side": "LONG", "price": 1.0}, "info")
    assert len(got) <= 31


async def test_silence_alarm_is_renewed_and_withdrawn(phone):
    n, got, reply, db = phone
    assert BEAT_S * 2 < SILENCE_MIN * 60  # one missed renewal is not yet an alarm
    t = asyncio.create_task(n.run())
    await n.enable()
    await until(lambda: len(got) == 2, what="the first silence alarm")
    x = next(b for _, _, b in got if b.get("delay"))
    assert x["delay"] == "40m" and x["sequence_id"] == "silence" and n.view(True)["watching"]
    old = n.topic
    m = Notifier(n.s, db)
    await m.load()
    assert m.topic == old  # survives a restart
    await n.disable()
    assert got[-1][:2] == ("DELETE", f"/{old}/silence") and not n.on and not n.view(True)["watching"]
    reply[0] = 429
    assert not await n.enable() and n.view(True)["error"] == "limit" and n.topic != old
    t.cancel()


async def test_only_operators_see_the_topic(world):  # noqa: F811
    async with world() as w:
        w.e.notify.transport = httpx.MockTransport(lambda q: httpx.Response(200, json={}))
        assert (await w.c.get("/notifications")).status_code == 401
        await w.login("viewer", "look only please")
        assert (await w.c.post("/notifications/on")).status_code == 403
        await w.login()
        r = (await w.c.post("/notifications/on")).json()
        assert r["on"] and r["topic"] == w.e.notify.topic and not r["error"]
        await w.login("viewer", "look only please")
        r = await w.c.get("/notifications")
        assert r.json()["on"] and r.json()["topic"] is None and w.e.notify.topic not in r.text
        assert w.e.notify.topic not in (await w.c.get("/system/events")).text + (await w.c.get("/system/status")).text
        await w.login()
        assert not (await w.c.post("/notifications/off")).json()["on"]


def test_the_map_is_judged_against_chance():
    g = np.zeros((1, 100))
    g[0, 20:25] = 50
    e = Estimate(0, 100, g)
    assert hit_score(e, 0, 50, [22, 22.5, 23]) > .9 and hit_score(e, 0, 50, [40, 42, 45]) < .5
    assert hit_score(e, 0, 50, [22]) is None and hit_score(e, 60, 90, [70, 71, 72]) is None  # too few, or an empty map
    rng = np.random.default_rng(1)
    many = [hit_score(e, 0, 50, list(rng.uniform(0, 50, 5))) for _ in range(3000)]
    assert np.mean(many) == pytest.approx(.5, abs=.02)  # chance really gives a half

    def hours(score, n=MIN_HOURS):
        return [(h, score + .05 * (-1) ** h) for h in range(n)]
    assert judge(hours(.6))["verdict"] == "better" and judge(hours(.5))["verdict"] == "chance" and judge(hours(.4))["verdict"] == "worse"
    assert judge(hours(.6, 47))["verdict"] == "early" == judge([])["verdict"]
    assert judge([(1, .9)] * 500)["verdict"] == "early"  # many markets in one hour are one observation


async def test_the_check_uses_only_what_was_known_before_the_hour(tmp_path, monkeypatch):
    db = Database(f"sqlite+aiosqlite:///{tmp_path}/c.db")
    await db.create_all()
    x = Liquidations(db, None)
    hour = int(time.time() * 1000) // HOUR * HOUR - HOUR
    rng = np.random.default_rng(3)
    c = 100 * np.exp(np.cumsum(rng.normal(0, .004, 102)))
    o = np.r_[100, c[:-1]]
    bars = np.stack([hour + (np.arange(102) - 100) * HOUR, o, np.maximum(o, c) * 1.003, np.minimum(o, c) * .985, c], 1)
    oi = 1000 + np.cumsum(rng.normal(3, 5, 103))

    async def history(sym, _now):
        return bars, oi
    monkeypatch.setattr(x, "_history", history)
    seen = []
    monkeypatch.setattr("app.market.liquidations.estimate", lambda b, q, *a, **k: seen.append((b[-1, 0], len(q) - len(b))) or estimate(b, q, *a, **k))
    for k in range(5):
        x._add("AUSDT", hour / 1000 + 60 * k, "LONG", float(bars[100, 1]) * (.988 + .0005 * k), 1000)
    x._add("BUSDT", hour / 1000, "LONG", 5, 10)
    await x.check(hour)
    assert seen == [(hour - HOUR, 1)]
    rows = await db.rows(select(LiquidationCheck))
    assert len(rows) == 1 and rows[0].events == 5 and 0 <= rows[0].score <= 1 and rows[0].ts.replace(tzinfo=UTC) == datetime.fromtimestamp(hour / 1000, UTC)
    await x.check(hour)  # after a restart the same hour is not counted twice
    assert len(await db.rows(select(LiquidationCheck))) == 1 and x.checked["hours"] == 1
    await db.close()
