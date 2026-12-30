from decimal import Decimal

import numpy as np
import pytest

from app.config import ExitConfig, RiskConfig
from app.market.universe import Spec
from app.risk.engine import Candidate, Costs, OpenRisk, Portfolio, evaluate
from app.risk.kill import KillSwitches
from tests.test_market import inst

RC, EX = RiskConfig(_env_file=None), ExitConfig(_env_file=None)
K = Costs(.00055, .0002, .0003)


def spec(**lot):
    d = inst("AUSDT")
    d["lotSizeFilter"] |= {"qtyStep": "0.01", "minOrderQty": "0.01", "maxMktOrderQty": "1000000"} | lot
    return Spec.parse(d)


def cand(side="LONG", entry=100., stop=98., sym="AUSDT", **kw):
    return Candidate(sym, side, entry, stop, spec(), **kw)


def port(positions=(), equity=2000., day=2000., peak=2000., avail=None):
    return Portfolio(equity, equity if avail is None else avail, day, peak, list(positions))


def op(sym, side="LONG", risk=20., entry=100., stop_gap=2.):
    q = risk / stop_gap
    return OpenRisk(sym, side, q, entry, entry - stop_gap * (1 if side == "LONG" else -1), q * entry / 5, entry)


def none_corr(a, b): return 0.0
def full_corr(a, b): return 1.0


def test_size_risks_one_percent_after_costs():
    d = evaluate(cand(), port(), RC, EX, K, none_corr)
    assert d.approved, d.reasons
    # Worst case: stop distance + entry and exit fees and slippage on the final quantity.
    q = float(d.qty)
    loss = q * (2 + 100 * .00085 + 98 * .00085)
    assert loss <= 20.0001 and loss > 19.5 and d.risk == pytest.approx(loss)
    assert d.targets == [103, 105, 107]


@pytest.mark.parametrize("c,p,word", [
    (cand(stop=101), port(), "invalid"),
    (cand(stop=99.8), port(), "tight"),
    (cand(stop=80), port(), "wide"),
    (cand(), port(day=2100, equity=2030), "daily loss"),
    (cand(), port(peak=2300), "drawdown"),
    (cand(), port([op(f"S{i}", risk=1) for i in range(5)]), "maximum positions"),
    (cand(), port([op("AUSDT", risk=1)]), "already exposed"),
    (cand(), port([OpenRisk("B", "LONG", 1, 100, None, 10, 100)]), "no stop"),
    (cand(), port([op(f"S{i}", risk=20) for i in range(4)]), "risk capacity"),
    (cand(), port(avail=1), "minimum|limited"),
    (cand(entry=float("nan")), port(), "invalid"),
    (cand(), port(equity=0), "invalid"),
])
def test_rejections(c, p, word):
    d = evaluate(c, p, RC, EX, K, none_corr)
    assert not d.approved and d.qty == 0
    assert any(w in " ".join(d.reasons) for w in word.split("|")), d.reasons


def test_correlated_group_limit():
    two = [op("B"), op("C")]
    assert evaluate(cand(), port(two), RC, EX, K, none_corr).approved
    assert not evaluate(cand(), port(two), RC, EX, K, full_corr).approved
    assert evaluate(cand("SHORT", 100, 102), port(two), RC, EX, K, full_corr).approved  # a hedge is not the same bet
    assert not evaluate(cand(), port(two), RC, EX, K, lambda a, b: None).approved  # unknown counts as correlated


def test_net_reward_risk_counts_costs():
    cheap = evaluate(cand(stop=99.5), port(), RC, EX, Costs(0, 0, 0), none_corr)
    dear = evaluate(cand(stop=99.5), port(), RC, EX, Costs(.001, .001, .001), none_corr)
    assert cheap.approved and not dear.approved and "reward/risk" in dear.reasons[0]
    longs = evaluate(cand(), port(), RC, EX, Costs(.0005, .0002, 0, .003), none_corr)
    shorts = evaluate(cand("SHORT", 100, 102), port(), RC, EX, Costs(.0005, .0002, 0, .003), none_corr)
    assert longs.net_rr < shorts.net_rr


def test_position_at_breakeven_frees_risk():
    be = OpenRisk("B", "LONG", 10, 100, 100.2, 200, 104)
    assert be.risk == 0


def test_exchange_minimums():
    c = cand()
    c.spec = spec(minOrderQty="50", minNotionalValue="5")
    assert "minimum" in evaluate(c, port(), RC, EX, K, none_corr).reasons[0]


def test_invariants_hold_for_random_inputs():
    r = np.random.default_rng(0)
    n = 0
    for _ in range(4000):
        side = r.choice(["LONG", "SHORT"])
        e = 10 ** r.uniform(-4, 5)
        sd = 1 if side == "LONG" else -1
        c = cand(side, e, e * (1 - sd * r.uniform(-.01, .1)), turnover_24h=10 ** r.uniform(5, 10))
        c.spec = spec(qtyStep=str(r.choice(["0.001", "1", "100"])), minOrderQty="0.001")
        eq = r.uniform(100, 5000)
        ps = [op(f"S{i}", r.choice(["LONG", "SHORT"]), r.uniform(0, 30)) for i in range(r.integers(0, 6))]
        p = port(ps, eq, eq * r.uniform(.98, 1.05), eq * r.uniform(1, 1.15), eq * r.uniform(0, 1))
        rho = r.uniform(-1, 1)
        d = evaluate(c, p, RC, EX, K, lambda a, b, rho=rho: rho)
        if not d.approved:
            assert d.qty == 0 and d.reasons
            continue
        n += 1
        assert d.risk <= .01 * eq * 1.0001 and p.open_risk + d.risk <= .04 * eq * 1.0001
        assert d.group_risk + d.risk <= .02 * eq * 1.0001
        assert 1 <= d.leverage <= 5 and d.margin <= p.available
        assert (d.notional + sum(o.notional for o in ps)) <= eq * 5 * 1.0001
        assert (c.stop - d.liq_price) * sd > 0 or d.leverage == 1
        assert d.qty % c.spec.qty_step == Decimal(0) and d.net_rr >= 1.5
    assert n > 150


async def test_kill_switches():
    log = []

    async def cb(*a):
        log.append(a)
    k = KillSwitches(cb)
    await k.set("stale_data", True, "x")
    await k.set("stale_data", True, "x")
    assert k.blocked and len(log) == 1
    await k.set("stale_data", False)
    assert not k.blocked
    await k.trip("drawdown", "dd")
    await k.set("drawdown", False)
    assert k.blocked, "drawdown needs a manual reset"
    k2 = KillSwitches()
    k2.load(k.dump())
    assert k2.blocked
    assert await k.clear("drawdown", manual=True) and not k.blocked
    with pytest.raises(KeyError):
        await k.trip("nonsense", "")


def test_config_bounds():
    for kw in ({"risk_per_trade": .5}, {"max_leverage": 100}, {"max_positions": 0}):
        with pytest.raises(ValueError):
            RiskConfig(_env_file=None, **kw)
    with pytest.raises(ValueError):
        ExitConfig(_env_file=None, tp_share=(.5, .3, .3))


