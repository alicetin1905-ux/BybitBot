"""Coin logos: right project, only pictures from the known host, a cache on disk, and never a problem for the bot."""
import asyncio
import json

import httpx
import pytest

from app.market.logos import MAX_BYTES, Logos, image_type, small
from tests.test_system import world  # noqa: F401

PNG = b"\x89PNG\r\n\x1a\n" + b"x" * 40
HOST = "https://coin-images.coingecko.com/coins/images"


def source(calls, broken=(), pictures=None):
    def answer(q: httpx.Request) -> httpx.Response:
        u = str(q.url)
        calls.append(u)
        assert not {"cookie", "authorization", "x-bapi-api-key"} & set(q.headers)
        if any(x in u for x in broken):
            return httpx.Response(429)
        if "derivatives" in u:
            return httpx.Response(200, json={"tickers": [
                {"symbol": "AUSDT", "target": "USDT", "coin_id": "real-a"}, {"symbol": "BUSDT", "target": "USDT", "coin_id": "b"},
                {"symbol": "EVILUSDT", "target": "USDT", "coin_id": "evil"}, {"symbol": "STOCKUSDT", "target": "USDT", "coin_id": None},
                {"symbol": "APERP", "target": "USDC", "coin_id": "real-a"}]})
        if "markets" in u:
            assert q.url.params["ids"] == "b,evil,real-a"
            return httpx.Response(200, json=[{"id": "real-a", "image": f"{HOST}/1/large/a.png?1"}, {"id": "b", "image": f"{HOST}/2/large/b.png?1"},
                                             {"id": "evil", "image": "https://example.com/large/e.png"}])
        return httpx.Response(200, content=(pictures or {}).get(u, PNG))
    return httpx.MockTransport(answer)


ALL = ["AUSDT", "BUSDT", "EVILUSDT", "STOCKUSDT", "NEWUSDT"]


async def test_logos_are_found_by_project_and_cached(tmp_path):
    calls = []
    x = Logos(str(tmp_path), lambda: ALL, source(calls), pause=0)
    assert not x.complete
    before = x.etag
    await x.refresh()
    assert set(x.data) == {"AUSDT", "BUSDT"} and x.complete and x.etag != before  # no logo from an unknown host, none for a stock
    assert x.data["AUSDT"].startswith("data:image/png;base64,") and any("/1/small/a.png" in c for c in calls)
    n = len(calls)
    await x.refresh()
    assert len(calls) == n
    again = Logos(str(tmp_path), lambda: ALL, source(calls), pause=0)  # a restart reads the disk
    await again.refresh()
    assert again.data == x.data and len(calls) == n


async def test_bad_pictures_are_refused(tmp_path):
    svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"
    x = Logos(str(tmp_path), lambda: ALL, source([], pictures={f"{HOST}/1/small/a.png?1": svg, f"{HOST}/2/small/b.png?1": PNG + b"x" * MAX_BYTES}), pause=0)
    await x.refresh()
    assert not x.data and x.failed == {"AUSDT", "BUSDT"} and len(list(tmp_path.iterdir())) == 1  # only the list
    assert image_type(b"RIFF1234WEBP") == "image/webp" and image_type(b"") is None
    assert small("http://coin-images.coingecko.com/large/a.png") is None and small("https://coin-images.coingecko.com@evil.com/a.png") is None


async def test_an_old_list_survives_a_failing_source(tmp_path):
    x = Logos(str(tmp_path), lambda: ALL, source([]), pause=0)
    await x.refresh()
    p = tmp_path / "index.json"
    p.write_text(json.dumps(json.loads(p.read_text()) | {"listed": 1}))
    y = Logos(str(tmp_path), lambda: ALL, source([], broken=["api.coingecko"]), pause=0)
    with pytest.raises(httpx.HTTPStatusError):
        await y.refresh()
    assert y.data == x.data and y.complete
    p.write_text("not json")
    assert Logos(str(tmp_path), lambda: ALL).urls == {}


async def test_run_never_raises_and_a_read_only_folder_is_fine(tmp_path):
    (tmp_path / "file").write_text("")
    x = Logos(str(tmp_path / "file" / "sub"), lambda: ALL, source([]), pause=0)
    t = asyncio.create_task(x.run())
    await asyncio.sleep(.3)
    assert not t.done() and set(x.data) == {"AUSDT", "BUSDT"}
    t.cancel()
    y = Logos(str(tmp_path), lambda: ALL, source([], broken=["coingecko"]), pause=0)
    t = asyncio.create_task(y.run())
    await asyncio.sleep(.2)
    assert not t.done() and not y.complete
    t.cancel()


async def test_waits_when_asked_to_slow_down(tmp_path):
    calls, n = [], []

    def answer(q):
        n.append(1)
        return httpx.Response(429, headers={"retry-after": "0"}) if len(n) in (1, 3) else source(calls).handler(q)
    x = Logos(str(tmp_path), lambda: ALL, httpx.MockTransport(answer), pause=0)
    await asyncio.wait_for(x.refresh(), 10)
    assert set(x.data) == {"AUSDT", "BUSDT"}


async def test_route(world, tmp_path):  # noqa: F811
    async with world() as w:
        assert (await w.c.get("/market/logos")).status_code == 401
        await w.login()
        assert (await w.c.get("/market/logos")).json() == {"complete": True, "logos": {}}  # switched off in tests
        w.e.logos = Logos(str(tmp_path / "l"), lambda: ["AUSDT"], source([]), pause=0)
        assert not (await w.c.get("/market/logos")).json()["complete"]
        await w.e.logos.refresh()
        r = await w.c.get("/market/logos")
        assert set(r.json()["logos"]) == {"AUSDT"} and r.json()["complete"]
        assert (await w.c.get("/market/logos", headers={"If-None-Match": r.headers["etag"]})).status_code == 304
