import numpy as np
import pytest

from app.market.candles import MIN, TF_MS, BadCandle, CandleStore, Series, check_row, parse_klines, resample
from app.market.liquidity import Book
from app.market.universe import Spec, Ticker, Universe, fmt

T0 = 1_700_006_400_000  # aligned to 4h


def mins(n, start=T0, base=100.0):
    rng = np.random.default_rng(1)
    c = base + np.cumsum(rng.normal(0, .1, n))
    o = np.r_[base, c[:-1]]
    return np.column_stack([start + np.arange(n) * MIN, o, np.maximum(o, c) + .05, np.minimum(o, c) - .05, c,
                            np.ones(n), c])


def test_incomplete_candle_is_dropped():
    raw = [[str(x) for x in r] for r in mins(3)]
    assert len(parse_klines(raw, "1", T0 + 3 * MIN)) == 3
    assert len(parse_klines(raw, "1", T0 + 3 * MIN - 1)) == 2


def test_rollup_matches_resample_and_only_on_close():
    st = CandleStore(("15", "60"), 100)
    m = mins(240)
    st.load("A", "15", resample(m[:60], "1", "15"))
    st.load("A", "60", resample(m[:60], "1", "60"))
    st.load("A", "1", m[:60])
    closes = [st.on_minute("A", r, True) for r in m[60:]]
    assert sum("15" in c for c in closes) == 12 and sum("60" in c for c in closes) == 3
    np.testing.assert_allclose(st.get("A", "15").rows, resample(m, "1", "15"))
    np.testing.assert_allclose(st.get("A", "60").rows, resample(m, "1", "60"))
    assert not st.repair


def test_unconfirmed_never_enters_series():
    st = CandleStore(("15",), 100)
    st.on_minute("A", mins(1)[0], False)
    assert len(st.get("A", "1")) == 0 and "A" in st.live


def test_gap_marks_repair_and_blocks_signals():
    st = CandleStore(("15",), 100)
    m = mins(60)
    st.load("A", "15", resample(m[:15], "1", "15"))
    st.load("A", "1", m[:15])
    for i, r in enumerate(m[15:30]):
        if i != 7:
            st.on_minute("A", r, True)
    assert ("A", "15") in st.repair
    assert "gap" in st.problem("A", T0 + 30 * MIN, {"15": 1})
    st.load("A", "15", resample(m[:30], "1", "15"))
    assert st.problem("A", T0 + 30 * MIN, {"15": 2}) is None


def test_stale_and_short_history():
    st = CandleStore(("15",), 100)
    st.load("A", "15", resample(mins(60), "1", "15"))
    now = T0 + 60 * MIN
    assert st.problem("A", now, {"15": 4}) is None
    assert "insufficient" in st.problem("A", now, {"15": 5})
    assert "stale" in st.problem("A", now + 16 * MIN, {"15": 4})


def test_bad_candles_rejected():
    good = mins(1)[0]
    for i, v in ((2, 1.0), (3, 999.0), (4, -1.0), (1, np.nan), (0, T0 + 5)):
        r = good.copy()
        r[i] = v
        with pytest.raises(BadCandle):
            check_row(r, MIN)


def test_series_capacity_and_contiguity():
    s = Series("1", 50)
    m = mins(500)
    for r in m:
        assert s.append(r)
    np.testing.assert_array_equal(s.rows, m[-50:])
    assert not s.append(mins(1, T0 + 700 * MIN)[0])
    s.merge(np.vstack([mins(5, T0 + 700 * MIN)]))
    assert len(s) == 5


def test_resample_drops_partial_buckets():
    assert len(resample(mins(20), "1", "15")) == 1
    assert resample(mins(1440, 1_700_006_400_000 // TF_MS["D"] * TF_MS["D"]), "1", "D").shape == (1, 7)


def inst(sym, **kw):
    d = {"symbol": sym, "baseCoin": sym[:-4], "status": "Trading", "contractType": "LinearPerpetual",
         "quoteCoin": "USDT", "settleCoin": "USDT", "launchTime": "1500000000000", "deliveryTime": "0",
         "priceFilter": {"tickSize": "0.00010"}, "leverageFilter": {"maxLeverage": "50", "leverageStep": "0.01"},
         "lotSizeFilter": {"qtyStep": "0.1", "minOrderQty": "0.1", "maxOrderQty": "1000", "maxMktOrderQty": "500",
                           "minNotionalValue": "5"}, "fundingInterval": 480, "isPreListing": False}
    return d | kw


def tick(sym, turnover=1e8, bid=1.0, ask=1.0002):
    return Ticker.parse({"symbol": sym, "lastPrice": "1", "bid1Price": bid, "ask1Price": ask,
                         "turnover24h": turnover}, 0)


def test_universe_filters_and_lifecycle(make_settings):
    s, u, now = make_settings(max_symbols=2), Universe(), 1_800_000_000_000
    raw = [inst("AUSDT"), inst("BUSDT"), inst("CUSDT"), inst("LOWUSDT"), inst("WIDEUSDT"),
           inst("NEWUSDT", launchTime=str(now - 1000)), inst("PREUSDT", isPreListing=True),
           inst("GONEUSDT", deliveryTime="1900000000000"), inst("TSLAUSDT", underlyingTicker="TSLA"),
           inst("BTCUSDT-27MAR27", contractType="LinearFutures"), inst("ETHPERP", quoteCoin="USDC", settleCoin="USDC"),
           {"symbol": "BROKEN"}]
    tk = {d["symbol"]: tick(d["symbol"]) for d in raw}
    tk["AUSDT"].turnover_24h = 3e8
    tk["BUSDT"].turnover_24h = 2e8
    tk["LOWUSDT"].turnover_24h = 1e3
    tk["WIDEUSDT"].ask = 1.1
    u.update(raw, tk, s, now)
    assert u.eligible == ["AUSDT", "BUSDT"]
    assert u.rejected["CUSDT"] == ["beyond MAX_SYMBOLS"] and u.rejected["TSLAUSDT"] == ["TradFi contract"]
    assert "BTCUSDT-27MAR27" not in u.specs and "ETHPERP" not in u.specs
    assert {"LOWUSDT", "WIDEUSDT", "NEWUSDT", "PREUSDT", "GONEUSDT"} <= set(u.rejected)
    diff = u.update([inst("AUSDT", status="Closed"), inst("ZUSDT")], tk, s, now)
    assert diff["new"] == ["ZUSDT"] and diff["suspended"] == ["AUSDT"] and "BUSDT" in diff["removed"]


def test_rounding():
    sp = Spec.parse(inst("AUSDT"))
    assert fmt(sp.round_qty(12.3999)) == "12.3" and fmt(sp.round_qty(0.05)) == "0"
    assert fmt(sp.round_price(1.23456)) == "1.2346" and fmt(sp.round_price(1.23451, "down")) == "1.2345"
    assert fmt(sp.round_qty(1e2)) == "100"


def test_book_snapshot_delta_and_sequence_gap():
    b = Book("A")
    assert not b.apply("delta", {"u": 5, "b": [], "a": []})
    lv = [[f"{100 - i * .01:.2f}", "1"] for i in range(20)], [[f"{100.01 + i * .01:.2f}", "1"] for i in range(20)]
    assert b.apply("snapshot", {"u": 10, "b": lv[0], "a": lv[1]})
    assert b.apply("delta", {"u": 11, "b": [["99.95", "60"]], "a": [["100.01", "0"]]})
    m = b.metrics()
    assert m["ask"] == 100.02 and m["imbalance"] > .5 and m["walls"][0]["side"] == "bid"
    b.apply("delta", {"u": 12, "b": [["99.95", "0"]], "a": []})
    assert b.metrics()["pulled_5m"] == 1
    assert b.slippage_bps("LONG", 5) > 0 and b.slippage_bps("LONG", 1e6) is None
    assert not b.apply("delta", {"u": 20, "b": [], "a": []}) and b.metrics() is None
