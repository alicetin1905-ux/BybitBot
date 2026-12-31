"""Local Bybit V5 stand-in for development and tests. NOT an exchange and never used for performance claims.

Prices replay real archived Bybit candles shifted to "now" (or synthetic walks for symbols named SIM...).
Implements the subset of REST and WebSocket endpoints the bot uses, checks signatures like the real API, and can
inject faults."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response

from app.market.candles import TF_MS, resample

M15 = 900_000
DAY = 86_400_000


class Market:
    """Deterministic price path for one symbol from 15m rows, with an optional manual price override."""

    def __init__(self, symbol: str, rows: np.ndarray, shift: int):
        self.symbol = symbol
        self.rows = rows.copy()
        self.rows[:, 0] += shift
        self.t0 = int(self.rows[0, 0])
        self.override: float | None = None
        self.cache: dict[str, np.ndarray] = {}
        px = self.rows[0, 4]
        self.tick = 10.0 ** (int(np.floor(np.log10(px))) - 4)
        self.step = 10.0 ** (-int(np.floor(np.log10(px))) - 0)
        self.spread = self.tick

    def _i(self, now: int) -> int:
        return min(max((now - self.t0) // M15, 0), len(self.rows) - 1)

    def path(self, i: int) -> np.ndarray:
        """15 one-minute rows inside bar i that reproduce its OHLC."""
        t, o, h, lo, c, v, q = self.rows[i]
        pts = [(0, o), (4, lo if c >= o else h), (10, h if c >= o else lo), (15, c)]
        y = np.interp(np.arange(16), [p[0] for p in pts], [p[1] for p in pts])
        out = np.empty((15, 7))
        out[:, 0] = t + np.arange(15) * 60_000
        out[:, 1], out[:, 4] = y[:-1], y[1:]
        out[:, 2], out[:, 3] = np.maximum(y[:-1], y[1:]), np.minimum(y[:-1], y[1:])
        out[:, 5], out[:, 6] = v / 15, q / 15
        return out

    def price(self, now: int) -> float:
        if self.override is not None:
            return self.override
        m = self.path(self._i(now))
        k = min((now % M15) // 60_000, 14)
        return float(m[k, 1] + (m[k, 4] - m[k, 1]) * (now % 60_000) / 60_000)

    def klines(self, tf: str, now: int, start: int | None, end: int | None, limit: int) -> np.ndarray:
        end, past = min(end or now, now), False
        if TF_MS[tf] < M15:
            if end < now // TF_MS[tf] * TF_MS[tf]:  # a window that ended earlier: all of its candles are complete
                now, past = end // TF_MS[tf] * TF_MS[tf] + TF_MS[tf] - 1, True
            i = self._i(now)
            n = min(i + 1, limit * TF_MS[tf] // M15 + 3)
            a = np.vstack([self.path(k) for k in range(i - n + 1, i + 1)])
            a = a[a[:, 0] <= now]
            if tf != "1":
                live = a[a[:, 0] >= now // TF_MS[tf] * TF_MS[tf]]  # like Bybit, the last candle is still forming
                a = resample(a[a[:, 0] < live[0, 0]], "1", tf)
                a = np.vstack([a, [live[0, 0], live[0, 1], live[:, 2].max(), live[:, 3].min(), live[-1, 4] if past else self.price(now),
                                   live[:, 5].sum(), live[:, 6].sum()]])
        else:
            i = self._i(now)
            if tf not in self.cache:
                self.cache[tf] = self.rows if tf == "15" else resample(self.rows, "15", tf)
            a = self.cache[tf]
            a = a[a[:, 0] <= now].copy()
            live = np.vstack([self.rows[(self.rows[:, 0] >= a[-1, 0]) & (self.rows[:, 0] < now // M15 * M15)], self.path(i)[:(now % M15) // 60_000 + 1]])
            a[-1, 2:] = [live[:, 2].max(), live[:, 3].min(), self.price(now), live[:, 5].sum(), live[:, 6].sum()]
        a = a[a[:, 0] <= end]
        if start:
            a = a[a[:, 0] >= start]
        return a[-limit:]


@dataclass
class Order:
    id: str
    link: str
    symbol: str
    side: str
    type: str
    qty: float
    price: float
    reduce: bool
    tif: str
    stop: float | None
    status: str = "New"
    filled: float = 0
    avg: float = 0
    stop_type: str = ""
    reason: str = ""


@dataclass
class Pos:
    side: str
    qty: float
    entry: float
    stop: float | None = None


@dataclass
class Faults:
    lose_response: int = 0  # order IS executed but the client gets a connection error
    drop_request: int = 0  # order is NOT executed and the client gets an error
    reject: int = 0
    partial: float = 0  # fraction of the next market order that fills
    ignore_stop: int = 0  # attached stop is silently missing
    refuse_stop: bool = False
    slip: float = 0
    down: bool = False
    exec_lag: float = 0


@dataclass
class Sim:
    key: str = "simkey"
    secret: str = "simsecret"
    markets: dict[str, Market] = field(default_factory=dict)
    cash: float = 50_000
    lev: dict = field(default_factory=dict)
    pos: dict[str, Pos] = field(default_factory=dict)
    orders: dict[str, Order] = field(default_factory=dict)
    execs: list[dict] = field(default_factory=list)
    faults: Faults = field(default_factory=Faults)
    counts: dict = field(default_factory=lambda: defaultdict(int))
    page: int = 400
    status: dict[str, str] = field(default_factory=dict)
    private: set = field(default_factory=set)
    public: dict = field(default_factory=dict)
    wallet_perms: list = field(default_factory=list)

    def now(self) -> int:
        return int(time.time() * 1000)

    def quote(self, sym: str) -> tuple[float, float, float]:
        m = self.markets[sym]
        p = m.price(self.now())
        return p, p - m.spread / 2, p + m.spread / 2

    def upl(self, sym: str) -> float:
        p = self.pos[sym]
        return (self.quote(sym)[0] - p.entry) * (1 if p.side == "Buy" else -1) * p.qty

    def fill(self, o: Order, qty: float, px: float, fee: float) -> None:
        p = self.pos.get(o.symbol)
        self.cash -= qty * px * fee
        if p is None or p.side == o.side:
            old = p.qty if p else 0
            self.pos[o.symbol] = Pos(o.side, old + qty, ((p.entry * old if p else 0) + px * qty) / (old + qty), p.stop if p else None)
            if o.stop:
                if self.faults.ignore_stop:
                    self.faults.ignore_stop -= 1
                else:
                    self.pos[o.symbol].stop = o.stop
        else:
            qty = min(qty, p.qty)
            self.cash += (px - p.entry) * (1 if p.side == "Buy" else -1) * qty
            p.qty -= qty
            if p.qty < 1e-9:
                del self.pos[o.symbol]
                for x in self.orders.values():
                    if x.symbol == o.symbol and x.reduce and x.status == "New" and x is not o:
                        x.status = "Cancelled"
        o.avg = (o.avg * o.filled + px * qty) / (o.filled + qty)
        o.filled += qty
        self.execs.append({"execId": uuid.uuid4().hex, "orderId": o.id, "orderLinkId": o.link, "symbol": o.symbol,
                           "side": o.side, "execType": "Trade", "execQty": f"{qty:.10g}", "execPrice": f"{px:.10g}",
                           "execFee": f"{qty * px * fee:.10g}", "execTime": str(self.now()), "stopOrderType": o.stop_type,
                           "_visible": time.time() + self.faults.exec_lag})
        self.push("execution", self.execs[-1])

    def push(self, topic: str, d: dict) -> None:
        for q in self.private:
            q.put_nowait({"topic": f"{topic}.linear", "data": [{k: v for k, v in d.items() if k[0] != "_"}]})

    def market(self, o: Order) -> None:
        _, bid, ask = self.quote(o.symbol)
        s = 1 if o.side == "Buy" else -1
        px = (ask if s > 0 else bid) * (1 + s * self.faults.slip)
        part, self.faults.partial = self.faults.partial, 0
        self.fill(o, o.qty * (part or 1), px, .00055)
        o.status = "PartiallyFilledCanceled" if part else "Filled"

    def match(self, sym: str) -> None:
        last, bid, ask = self.quote(sym)
        for o in [x for x in self.orders.values() if x.symbol == sym and x.status == "New"]:
            if o.status == "New" and ((o.side == "Buy" and ask < o.price) or (o.side == "Sell" and bid > o.price)):
                self.fill(o, o.qty, o.price, .0002)
                o.status = "Filled"
        p = self.pos.get(sym)
        if p and p.stop and (last - p.stop) * (1 if p.side == "Buy" else -1) <= 0:
            o = Order(uuid.uuid4().hex, "", sym, "Sell" if p.side == "Buy" else "Buy", "Market", p.qty, 0, True, "IOC", None,
                      stop_type="StopLoss")
            self.orders[o.id] = o
            self.market(o)

    def set_price(self, sym: str, px: float) -> None:
        self.markets[sym].override = px
        self.match(sym)


def ok(result: dict) -> dict:
    return {"retCode": 0, "retMsg": "OK", "result": result, "time": int(time.time() * 1000)}


def err(code: int, msg: str) -> dict:
    return {"retCode": code, "retMsg": msg, "result": {}}


def order_json(o: Order) -> dict:
    return {"orderId": o.id, "orderLinkId": o.link, "symbol": o.symbol, "side": o.side, "orderType": o.type,
            "price": f"{o.price:.10g}", "qty": f"{o.qty:.10g}", "cumExecQty": f"{o.filled:.10g}", "avgPrice": f"{o.avg:.10g}",
            "orderStatus": o.status, "reduceOnly": o.reduce, "stopOrderType": o.stop_type, "rejectReason": o.reason}


def ticker_json(sim: Sim, m: Market, now: int) -> dict:
    p, bid, ask = sim.quote(m.symbol)
    i = m._i(now)
    d = m.rows[max(0, i - 95):i + 1]
    prev = d[0, 1]
    q = d[:, 6].sum()
    return {"symbol": m.symbol, "lastPrice": f"{p:.10g}", "markPrice": f"{p:.10g}", "indexPrice": f"{p:.10g}",
            "bid1Price": f"{bid:.10g}", "ask1Price": f"{ask:.10g}", "bid1Size": "1000", "ask1Size": "1000",
            "price24hPcnt": f"{p / prev - 1:.6f}", "highPrice24h": f"{d[:, 2].max():.10g}", "lowPrice24h": f"{d[:, 3].min():.10g}",
            "turnover24h": f"{q:.2f}", "volume24h": f"{d[:, 5].sum():.4f}", "openInterest": "", "openInterestValue": "",
            "fundingRate": "0.0001", "nextFundingTime": str((now // (8 * 3_600_000) + 1) * 8 * 3_600_000)}


def book_json(sim: Sim, m: Market) -> dict:
    _, bid, ask = sim.quote(m.symbol)
    size = m.rows[-1, 6] / 50 / bid

    def level(p: float, k: int) -> list[str]:
        """Synthetic size: grows away from the price, differs per price and now and then forms a wall."""
        r = (int(round(p / m.tick)) * 2654435761 % 2**32) / 2**32
        return [f"{p:.10g}", f"{size * (0.5 + r + k / 50) * (5 if r > 0.96 else 1):.6g}"]
    return {"s": m.symbol, "u": 1, "b": [level(bid - k * m.tick, k) for k in range(50)],
            "a": [level(ask + k * m.tick, k) for k in range(50)]}


def create(sim: Sim) -> FastAPI:
    app = FastAPI()

    def signed(req: Request, payload: str) -> bool:
        h = req.headers
        raw = h.get("X-BAPI-TIMESTAMP", "") + sim.key + h.get("X-BAPI-RECV-WINDOW", "") + payload
        want = hmac.new(sim.secret.encode(), raw.encode(), hashlib.sha256).hexdigest()
        return h.get("X-BAPI-API-KEY") == sim.key and hmac.compare_digest(want, h.get("X-BAPI-SIGN", ""))

    @app.middleware("http")
    async def gate(req: Request, nxt):
        p = req.url.path
        sim.counts[p] += 1
        if sim.faults.down and p.startswith("/v5"):
            return Response(status_code=503)
        if p.startswith("/v5") and not p.startswith("/v5/market"):
            payload = req.url.query if req.method == "GET" else (await req.body()).decode()
            if not signed(req, payload):
                return JSONResponse(err(10003, "API key is invalid."))
        return await nxt(req)

    @app.get("/v5/market/time")
    async def t():
        return ok({"timeNano": str(time.time_ns())})

    @app.get("/v5/market/instruments-info")
    async def instruments(cursor: str = ""):
        names = sorted(sim.markets)
        a = int(cursor or 0)
        out = []
        for n in names[a:a + sim.page]:
            m = sim.markets[n]
            out.append({"symbol": n, "baseCoin": n[:-4], "status": sim.status.get(n, "Trading"), "contractType": "LinearPerpetual",
                        "quoteCoin": "USDT", "settleCoin": "USDT", "launchTime": str(sim.now() - 900 * DAY), "deliveryTime": "0",
                        "priceFilter": {"tickSize": f"{m.tick:.10f}"}, "leverageFilter": {"maxLeverage": "50", "leverageStep": "0.01"},
                        "lotSizeFilter": {"qtyStep": f"{m.step:.10f}", "minOrderQty": f"{m.step:.10f}", "maxOrderQty": "100000000",
                                          "maxMktOrderQty": "100000000", "minNotionalValue": "5"}, "fundingInterval": 480,
                        "isPreListing": False})
        return ok({"list": out, "nextPageCursor": str(a + sim.page) if a + sim.page < len(names) else ""})

    @app.get("/v5/market/tickers")
    async def tickers():
        now = sim.now()
        return ok({"list": [ticker_json(sim, m, now) for m in sim.markets.values()]})

    @app.get("/v5/market/kline")
    async def kline(symbol: str, interval: str, limit: int = 200, start: int | None = None, end: int | None = None):
        a = sim.markets[symbol].klines(interval, sim.now(), start, end, limit)
        return ok({"list": [[str(int(r[0])), *(f"{x:.10g}" for x in r[1:])] for r in a[::-1]]})

    @app.get("/v5/market/open-interest")
    async def oi(symbol: str, intervalTime: str = "1h", limit: int = 50):
        """Synthetic: rises and falls with the traded volume."""
        a = sim.markets[symbol].klines("60", sim.now(), None, None, limit)
        base = a[:, 5].mean() * 20
        v = base * (1 + 0.25 * np.sin(np.arange(len(a)) / 9) + 0.1 * np.cumsum(np.sign(a[:, 4] - a[:, 1])) / np.sqrt(len(a)))
        return ok({"symbol": symbol, "category": "linear", "nextPageCursor": "",
                   "list": [{"openInterest": f"{x:.4f}", "timestamp": str(int(t))} for t, x in zip(a[:, 0], v, strict=True)][::-1]})

    @app.get("/v5/market/orderbook")
    async def ob(symbol: str):
        return ok(book_json(sim, sim.markets[symbol]))

    @app.get("/v5/market/recent-trade")
    async def rt(symbol: str):
        return ok({"list": []})

    @app.get("/v5/user/query-api")
    async def api_info():
        return ok({"readOnly": 0, "permissions": {"ContractTrade": ["Order", "Position"], "Wallet": sim.wallet_perms}})

    @app.get("/v5/account/info")
    async def ainfo():
        return ok({"unifiedMarginStatus": 6})

    @app.get("/v5/account/wallet-balance")
    async def wb():
        u = sum(sim.upl(s) for s in sim.pos)
        im = sum(p.qty * p.entry / sim.lev.get(s, 1) for s, p in sim.pos.items())
        return ok({"list": [{"totalEquity": f"{sim.cash + u}", "totalAvailableBalance": f"{sim.cash + u - im}",
                             "totalInitialMargin": f"{im}", "totalPerpUPL": f"{u}"}]})

    @app.get("/v5/position/list")
    async def plist():
        return ok({"list": [{"symbol": s, "side": p.side, "size": f"{p.qty:.10g}", "avgPrice": f"{p.entry:.10g}",
                             "markPrice": f"{sim.quote(s)[0]:.10g}", "stopLoss": f"{p.stop:.10g}" if p.stop else "",
                             "leverage": str(sim.lev.get(s, 1)), "positionIM": f"{p.qty * p.entry / sim.lev.get(s, 1)}",
                             "unrealisedPnl": f"{sim.upl(s)}", "liqPrice": ""} for s, p in sim.pos.items()]})

    @app.get("/v5/order/realtime")
    async def realtime(orderLinkId: str = ""):
        v = [o for o in sim.orders.values() if (o.link == orderLinkId if orderLinkId else o.status == "New")]
        return ok({"list": [order_json(o) for o in v]})

    @app.get("/v5/order/history")
    async def hist(orderLinkId: str = ""):
        return ok({"list": [order_json(o) for o in sim.orders.values() if o.link == orderLinkId]})

    @app.get("/v5/execution/list")
    async def execs(symbol: str, startTime: int = 0):
        v = [e for e in sim.execs if e["symbol"] == symbol and int(e["execTime"]) >= startTime and e["_visible"] <= time.time()]
        return ok({"list": [{k: x for k, x in e.items() if k[0] != "_"} for e in v]})

    @app.post("/v5/position/switch-mode")
    async def sm():
        return err(110025, "Position mode is not modified")

    @app.post("/v5/position/set-leverage")
    async def sl(req: Request):
        b = await req.json()
        if sim.lev.get(b["symbol"]) == float(b["buyLeverage"]):
            return err(110043, "leverage not modified")
        sim.lev[b["symbol"]] = float(b["buyLeverage"])
        return ok({})

    @app.post("/v5/position/trading-stop")
    async def ts(req: Request):
        b = await req.json()
        p = sim.pos.get(b["symbol"])
        if p is None:
            return err(10001, "can not set tp/sl/ts for zero position")
        if sim.faults.refuse_stop:
            return err(10001, "refused")
        px = float(b["stopLoss"])
        if (sim.quote(b["symbol"])[0] - px) * (1 if p.side == "Buy" else -1) <= 0:
            return err(10001, "StopLoss would trigger immediately")
        p.stop = px
        return ok({})

    @app.post("/v5/order/create")
    async def oc(req: Request):
        b = await req.json()
        f, sym = sim.faults, b["symbol"]
        if f.drop_request:
            f.drop_request -= 1
            return Response(status_code=504)
        if f.reject:
            f.reject -= 1
            return err(110007, "ab not enough for new order")
        if any(o.link == b["orderLinkId"] for o in sim.orders.values()):
            return err(110072, "OrderLinkedID is duplicate")
        m, q = sim.markets[sym], float(b["qty"])
        if q < m.step * .999 or abs(q / m.step - round(q / m.step)) > 1e-6:
            return err(10001, "Qty invalid")
        px = float(b.get("price") or 0)
        if px and abs(px / m.tick - round(px / m.tick)) > 1e-4:
            return err(10001, "Price invalid")
        o = Order(uuid.uuid4().hex, b["orderLinkId"], sym, b["side"], b["orderType"], q, px, bool(b.get("reduceOnly")),
                  b.get("timeInForce", "GTC"), float(b["stopLoss"]) if b.get("stopLoss") else None)
        p = sim.pos.get(sym)
        if o.reduce:
            if p is None or p.side == o.side:
                return err(110017, "current position is zero, cannot fix reduce-only order qty")
            o.qty = min(o.qty, p.qty)
        sim.orders[o.id] = o
        _, bid, ask = sim.quote(sym)
        if o.type == "Market":
            sim.market(o)
        elif (o.side == "Buy" and px >= ask) or (o.side == "Sell" and px <= bid):
            if o.tif == "PostOnly":
                o.status, o.reason = "Cancelled", "EC_PostOnlyWillTakeLiquidity"
            else:
                sim.market(o)
        sim.push("order", order_json(o))
        if f.lose_response:
            f.lose_response -= 1
            return Response(status_code=504)
        return ok({"orderId": o.id, "orderLinkId": o.link})

    @app.post("/v5/order/cancel")
    async def cancel(req: Request):
        b = await req.json()
        for o in sim.orders.values():
            if o.link == b["orderLinkId"] and o.status == "New":
                o.status = "Cancelled"
                return ok({})
        return err(110001, "order not exists or too late to cancel")

    @app.post("/v5/order/cancel-all")
    async def ca(req: Request):
        b = await req.json()
        for o in sim.orders.values():
            if o.status == "New":
                o.status = "Cancelled"
        if b.get("orderFilter") != "Order":
            for p in sim.pos.values():
                p.stop = None  # like the real API, an unfiltered cancel-all removes stops too
        return ok({"list": []})

    # ---- test control -------------------------------------------------------------------------------
    @app.post("/sim/price")
    async def sp(req: Request):
        b = await req.json()
        if b.get("price") is None:
            sim.markets[b["symbol"]].override = None
        else:
            sim.set_price(b["symbol"], float(b["price"]))
        return {"ok": True}

    # ---- websockets ---------------------------------------------------------------------------------
    @app.websocket("/v5/public/linear")
    async def pub(ws: WebSocket):
        await ws.accept()
        topics: set[str] = set()
        sent: dict[str, int] = {}

        async def feed():
            while True:
                now = sim.now()
                for tp in list(topics):
                    kind, *rest = tp.split(".")
                    m = sim.markets.get(rest[-1])
                    if m is None or sim.faults.down:
                        continue
                    if kind == "kline":
                        cur = now // 60_000 * 60_000
                        prev = sent.get(tp)
                        a = m.klines("1", now, None, None, 3)
                        rows = []
                        if prev is not None and cur > prev:
                            rows = [(r, True) for r in a if prev <= r[0] < cur]
                        if prev is None or cur > prev or now % 10_000 < 1000:
                            rows += [(r, False) for r in a if r[0] == cur]
                        sent[tp] = cur
                        for r, c in rows:
                            await ws.send_json({"topic": tp, "type": "snapshot", "ts": now, "data": [
                                {"start": int(r[0]), "end": int(r[0]) + 59_999, "interval": "1", "open": str(r[1]), "high": str(r[2]),
                                 "low": str(r[3]), "close": str(r[4]), "volume": str(r[5]), "turnover": str(r[6]), "confirm": c}]})
                    elif kind == "tickers":
                        await ws.send_json({"topic": tp, "type": "snapshot", "ts": now, "data": ticker_json(sim, m, now)})
                    elif kind == "allLiquidation" and np.random.random() < 0.05:  # synthetic, more often than on the exchange
                        p = sim.quote(m.symbol)[0]
                        await ws.send_json({"topic": tp, "type": "snapshot", "ts": now, "data": [
                            {"T": now, "s": m.symbol, "S": str(np.random.choice(["Buy", "Sell"])), "p": f"{p * (1 + np.random.normal() * .002):.10g}",
                             "v": f"{np.random.lognormal(9, 1.3) / p:.6g}"}]})
                    elif kind == "orderbook":
                        await ws.send_json({"topic": tp, "type": "snapshot", "ts": now, "data": book_json(sim, m)})
                await asyncio.sleep(1)
        task = asyncio.create_task(feed())
        sim.public[id(ws)] = ws
        try:
            while True:
                b = json.loads(await ws.receive_text())
                if b["op"] == "subscribe":
                    topics |= set(b["args"])
                elif b["op"] == "unsubscribe":
                    topics -= set(b["args"])
                await ws.send_json({"success": True, "op": b["op"]})
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            sim.public.pop(id(ws), None)
            task.cancel()

    @app.websocket("/v5/private")
    async def priv(ws: WebSocket):
        await ws.accept()
        b = json.loads(await ws.receive_text())
        k, exp, sig = b["args"]
        good = k == sim.key and hmac.compare_digest(sig, hmac.new(sim.secret.encode(), f"GET/realtime{exp}".encode(), hashlib.sha256).hexdigest())
        await ws.send_json({"success": good, "op": "auth", "ret_msg": "" if good else "Params Error"})
        if not good:
            return
        q: asyncio.Queue = asyncio.Queue()
        sim.private.add(q)

        async def out():
            while True:
                await ws.send_json(await q.get())
        task = asyncio.create_task(out())
        try:
            while True:
                await ws.receive_text()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            sim.private.discard(q)
            task.cancel()

    async def ticker_loop():
        while True:
            for s in set(sim.pos) | {o.symbol for o in sim.orders.values() if o.status == "New"}:
                sim.match(s)
            await asyncio.sleep(.25)

    app.router.on_startup.append(lambda: asyncio.create_task(ticker_loop()))
    return app


def replay_shift(last_ms: int, tail_days: int, now: int) -> int:
    """Shift by whole days, so that every timeframe stays aligned, leaving `tail_days` of data beyond now."""
    return ((now - last_ms) // DAY + tail_days) * DAY
