import hashlib
import hmac
import json
import logging
import os
import time

import httpx
import pytest

from app.config import Settings
from app.exchange.guard import verify_demo
from app.exchange.rest import BybitError, BybitRest, GeoBlockedError, TransportError
from app.logs import JsonFormatter, Redactor


@pytest.mark.parametrize("url", [
    "https://api.bybit.com", "https://api.bytick.com", "https://api-testnet.bybit.com", "http://api-demo.bybit.com",
    "https://api-demo.bybit.com.evil.io", "https://evil@api-demo.bybit.com", "https://api-demo.bybit.com:8443",
    "http://127.0.0.1:9000"])
def test_only_demo_host_is_accepted(url):
    with pytest.raises(ValueError):
        Settings(_env_file=None, bybit_rest_url=url)


def test_private_stream_cannot_be_mainnet():
    with pytest.raises(ValueError):
        Settings(_env_file=None, bybit_private_ws_url="wss://stream.bybit.com/v5/private")
    with pytest.raises(ValueError):
        Settings(_env_file=None, bybit_public_ws_url="wss://stream.bybit.com/v5/private")


def test_live_mode_does_not_exist():
    with pytest.raises(ValueError):
        Settings(_env_file=None, trading_mode="live")


def test_simulator_flag_only_permits_loopback():
    assert Settings(_env_file=None, allow_local_simulator=True, bybit_rest_url="http://127.0.0.1:9000").is_simulator
    with pytest.raises(ValueError):
        Settings(_env_file=None, allow_local_simulator=True, bybit_rest_url="https://api.bybit.com")


async def test_guard_rechecked_at_request_time(make_settings):
    rest = BybitRest(make_settings(), httpx.MockTransport(lambda r: httpx.Response(200, json={"retCode": 0})))
    object.__setattr__(rest.s, "bybit_rest_url", "https://api.bybit.com")
    with pytest.raises(ValueError):
        await rest.get("/v5/market/time")


def test_redaction():
    f = JsonFormatter(Redactor(["supersecretvalue"]))
    rec = logging.makeLogRecord({"msg": 'x supersecretvalue api_key="abcd1234" X-BAPI-SIGN: deadbeef', "levelname": "INFO",
                                 "body": "supersecretvalue"})
    out = f.format(rec)
    for leaked in ("supersecretvalue", "abcd1234", "deadbeef"):
        assert leaked not in out


def test_settings_repr_hides_secrets(make_settings):
    s = make_settings()
    assert "testsecret456" not in repr(s) and "testsecret456" not in s.model_dump_json()


async def test_signature_matches_v5_spec(make_settings):
    seen = {}

    def handler(req):
        seen["r"] = req
        return httpx.Response(200, json={"retCode": 0, "result": {}})
    rest = BybitRest(make_settings(), httpx.MockTransport(handler))
    await rest.post("/v5/order/create", symbol="BTCUSDT", price=None, qty="1")
    r = seen["r"]
    body = r.content.decode()
    assert json.loads(body) == {"symbol": "BTCUSDT", "qty": "1"}
    raw = r.headers["X-BAPI-TIMESTAMP"] + "testkey123" + "10000" + body
    assert r.headers["X-BAPI-SIGN"] == hmac.new(b"testsecret456", raw.encode(), hashlib.sha256).hexdigest()


async def test_writes_are_never_retried_after_transport_failure(make_settings):
    calls = []

    def handler(req):
        calls.append(1)
        raise httpx.ReadTimeout("x")
    rest = BybitRest(make_settings(), httpx.MockTransport(handler))
    with pytest.raises(TransportError):
        await rest.post("/v5/order/create", symbol="X")
    assert len(calls) == 1 and rest.error_count(60) == 1


async def test_reads_are_retried(make_settings):
    n = {"c": 0}

    def handler(req):
        n["c"] += 1
        return httpx.Response(502) if n["c"] < 3 else httpx.Response(200, json={"retCode": 0, "result": {"a": 1}})
    rest = BybitRest(make_settings(), httpx.MockTransport(handler))
    assert await rest.get("/x") == {"a": 1}


async def test_pagination(make_settings):
    def handler(req):
        cur = req.url.params.get("cursor")
        page = {None: ("p2", ["A", "B"]), "p2": ("p3", ["C"]), "p3": ("", ["D"])}[cur]
        return httpx.Response(200, json={"retCode": 0, "result": {"nextPageCursor": page[0],
                                                                 "list": [{"symbol": x} for x in page[1]]}})
    rest = BybitRest(make_settings(), httpx.MockTransport(handler))
    assert [i["symbol"] for i in await rest.instruments()] == list("ABCD")


def exchange(perms=None, read_only=0, key_error=None, uta=6):
    def handler(req):
        p = req.url.path
        if p.endswith("/time"):
            return httpx.Response(200, json={"retCode": 0, "result": {"timeNano": str(time.time_ns())}})
        if p.endswith("query-api"):
            if key_error:
                return httpx.Response(200, json={"retCode": key_error, "retMsg": "API key is invalid."})
            return httpx.Response(200, json={"retCode": 0, "result": {
                "readOnly": read_only, "permissions": perms or {"ContractTrade": ["Order", "Position"], "Wallet": []}}})
        return httpx.Response(200, json={"retCode": 0, "result": {"unifiedMarginStatus": uta}})
    return httpx.MockTransport(handler)


async def test_demo_verification(make_settings):
    s = make_settings()
    assert (await verify_demo(BybitRest(s, exchange()), s)).ok
    bad = [exchange(key_error=10003), exchange(read_only=1), exchange(uta=1),
           exchange(perms={"ContractTrade": ["Order", "Position"], "Wallet": ["Withdraw"]}),
           exchange(perms={"ContractTrade": ["Order"]})]
    for t in bad:
        assert not (await verify_demo(BybitRest(s, t), s)).ok
    s2 = make_settings(bybit_api_key="")
    assert not (await verify_demo(BybitRest(s2, exchange()), s2)).ok


async def test_geo_block_is_reported_not_retried(make_settings):
    n = []

    def handler(req):
        n.append(1)
        return httpx.Response(403, text="configured to block access from your country.")
    s = make_settings()
    rest = BybitRest(s, httpx.MockTransport(handler))
    with pytest.raises(GeoBlockedError):
        await rest.get("/v5/market/time")
    assert len(n) == 1
    rep = await verify_demo(rest, s)
    assert not rep.ok and "country" in rep.checks["connectivity"][1]


async def test_business_error_surfaces(make_settings):
    rest = BybitRest(make_settings(), httpx.MockTransport(
        lambda r: httpx.Response(200, json={"retCode": 110007, "retMsg": "ab not enough"})))
    with pytest.raises(BybitError) as e:
        await rest.post("/v5/order/create", symbol="X")
    assert e.value.code == 110007


def test_migrations_build_the_tables_the_code_uses(tmp_path):
    """A table without a migration works in the other tests, which create all tables directly, but not in a real installation."""
    import sqlite3
    import subprocess
    import sys
    from pathlib import Path

    from app.db import Base
    env = {k: v for k, v in os.environ.items()} | {"DATABASE_URL": f"sqlite+aiosqlite:///{tmp_path}/m.db"}
    root = Path(__file__).resolve().parent.parent

    def run(target):
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", target], cwd=root, env=env, check=True, capture_output=True)
    run("0001")
    with sqlite3.connect(tmp_path / "m.db") as c:
        c.execute("insert into system_config(key, value, updated_at) values ('mode', '{}', '2026-01-01')")
    run("head")
    with sqlite3.connect(tmp_path / "m.db") as c:
        have = {t: {r[1] for r in c.execute(f"pragma table_info({t})")} for (t,) in c.execute("select name from sqlite_master where type='table'")}
        assert c.execute("select key from system_config").fetchall() == [("mode",)]  # existing data stays
    for name, table in Base.metadata.tables.items():
        assert have.get(name) == {x.name for x in table.columns}, name
