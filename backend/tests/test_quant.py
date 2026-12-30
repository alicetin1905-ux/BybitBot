import numpy as np
import pandas as pd
import pytest

from app.quant import indicators as ta
from app.quant.correlation import Correlation, rank01
from app.quant.features import REGIMES, Frame
from app.quant.scoring import WEIGHTS, Context, score
from app.quant.strategies import LIBRARY, scan
from tests.helpers import frame, walk


@pytest.fixture(scope="module")
def frames():
    return [frame(walk(seed=s)) for s in range(6)]


def test_indicators_against_reference():
    w = walk(500)
    h, lo, c = w[:, 2], w[:, 3], w[:, 4]
    # Reference values from an independent pandas implementation, compared after warm-up convergence.
    ref = pd.Series(c).ewm(span=20, adjust=False).mean().values
    np.testing.assert_allclose(ta.ema(c, 20)[300:], ref[300:], rtol=1e-6)
    d = pd.Series(c).diff()
    up, dn = (x.ewm(alpha=1 / 14, adjust=False).mean() for x in (d.clip(lower=0), -d.clip(upper=0)))
    np.testing.assert_allclose(ta.rsi(c)[400:], (100 - 100 / (1 + up / dn)).values[400:], rtol=1e-4)
    np.testing.assert_allclose(ta.rmax(h, 20)[19:], pd.Series(h).rolling(20).max().values[19:])
    np.testing.assert_allclose(ta.std(c, 20)[19:], pd.Series(c).rolling(20).std(ddof=0).values[19:], rtol=1e-6)
    a = ta.adx(h, lo, c)[0]
    assert np.nanmin(a) >= 0 and np.nanmax(a) <= 100


def test_rsi_edge_cases():
    assert ta.rsi(np.arange(1, 50.))[-1] == 100
    assert ta.rsi(np.full(50, 5.))[-1] == 50


def _public(f: Frame):
    out = {k: v for k, v in vars(f).items() if isinstance(v, np.ndarray) and len(v) == f.n}
    out |= {f"b.{k}": v for k, v in vars(f.b).items()}
    for n, st in LIBRARY.items():
        out |= {f"{n}{s}": st.mask(f, s) for s in (1, -1)}
    return out


def test_no_lookahead_in_any_feature_or_signal():
    """Recomputing with the future removed must not change a single value."""
    rows = walk(3000, seed=3)
    full = _public(frame(rows))
    for cut in (1500, 1777, 2222, 2999):
        part = _public(frame(rows[:cut]))
        for k, v in part.items():
            np.testing.assert_allclose(v.astype(float), full[k][:cut].astype(float), rtol=1e-9, atol=1e-9, err_msg=k)


def test_higher_timeframe_uses_closed_bars_only(frames):
    f = frames[0]
    close = f.b.t + 900_000
    assert (f.h1.t[f.i1[100:]] + 3_600_000 <= close[100:]).all()
    assert (f.h4.t[f.i4[100:]] + 14_400_000 <= close[100:]).all()


def test_all_strategies_fire_both_ways_with_valid_levels(frames):
    seen = set()
    for f in frames:
        for n, st in LIBRARY.items():
            for s in (1, -1):
                for i in np.flatnonzero(st.mask(f, s)):
                    sig = st.signal(f, int(i), s)
                    seen.add((n, s))
                    assert (sig.entry - sig.stop) * s > 0
                    assert .99 <= abs(sig.entry - sig.stop) / f.b.atr[i] <= 3.01
                    assert f.regime[i] in st.regimes(s)
    assert len(seen) == 10, set((n, s) for n in LIBRARY for s in (1, -1)) - seen


def test_strategies_are_symmetric():
    """A price-inverted market must produce the mirrored signals."""
    rows = walk(6000, seed=11)
    inv = rows.copy()
    inv[:, 1], inv[:, 4] = 1e4 / rows[:, 1], 1e4 / rows[:, 4]
    inv[:, 2], inv[:, 3] = 1e4 / rows[:, 3], 1e4 / rows[:, 2]
    a, b = frame(rows), frame(inv)
    for st in LIBRARY.values():
        n1, n2 = st.mask(a, 1).sum(), st.mask(b, -1).sum()
        assert abs(int(n1) - int(n2)) <= max(3, .35 * max(n1, n2))


def test_regimes(frames):
    seen = {REGIMES[int(r)] for f in frames for r in f.regime[f.ready]}
    assert seen == set(REGIMES)
    up = frame(walk(4000, vol=.002, drift=.0012, regime=False))
    assert np.isin(up.regime[-500:], [REGIMES.index("Strong bullish trend"), REGIMES.index("Weak bullish trend")]).mean() > .5
    assert (up.trend[-500:] >= 0).all()


def test_no_signal_without_enough_history():
    f = frame(walk(150))
    assert not f.ready.any() and scan(f, list(LIBRARY)) == []


def test_flat_market_is_no_trade():
    r = walk(3000)
    r[:, 1:5] = 100
    f = frame(r)
    assert not any(st.mask(f, s).any() for st in LIBRARY.values() for s in (1, -1))


def test_score_bounds_and_missing_inputs(frames):
    n = 0
    for f in frames:
        for st in LIBRARY.values():
            for i in np.flatnonzero(st.mask(f, 1))[:10]:
                sig = st.signal(f, int(i), 1)
                v, comp = score(f, int(i), sig, Context(), 14, 2.0)
                assert 0 <= v <= 100 and set(comp) == set(WEIGHTS)
                assert comp["spread"]["value"] is None  # unavailable inputs are reported, not invented
                good = Context(1, .9, 1, 1e9, .5, -.0001, .5)
                bad = Context(0, .9, -1, 5e6, 14, .001, -.5)
                assert score(f, int(i), sig, good, 14, 2)[0] > score(f, int(i), sig, bad, 14, 2)[0]
                n += 1
    assert n > 20


def test_correlation_and_clusters():
    r = np.random.default_rng(0)
    m = r.normal(0, .01, 300)
    px = {f"A{i}": np.exp(np.cumsum(m + r.normal(0, .002, 300))) for i in range(4)}
    px |= {f"B{i}": np.exp(np.cumsum(r.normal(0, .01, 300))) for i in range(3)}
    c = Correlation()
    c.update(px)
    assert c.get("A0", "A1") > .9 and abs(c.get("A0", "B0")) < .4 and c.get("A0", "nope") is None
    cl = c.clusters()
    assert len({cl[f"A{i}"] for i in range(4)}) == 1 and cl["B0"] == -1
    assert rank01({"a": 1, "b": 3, "c": 2}) == {"a": 0, "b": 1, "c": .5}
