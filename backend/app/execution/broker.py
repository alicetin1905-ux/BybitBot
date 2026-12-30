"""Broker interface and its two implementations: Bybit Demo and internal paper trading."""
from __future__ import annotations

import time
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass
from decimal import Decimal
from typing import Protocol

from app.exchange.rest import BybitError, BybitRest
from app.market.universe import Spec, Ticker, fmt

DONE = {"Filled", "Cancelled", "Rejected", "PartiallyFilledCanceled", "Deactivated"}


@dataclass
class Wallet:
    equity: float
    available: float
    margin: float
    upl: float


@dataclass
class ExPosition:
    symbol: str
    side: str  # LONG | SHORT
    qty: float
    entry: float
    mark: float
    stop: float | None
    leverage: float
    margin: float
    upl: float
    liq: float


@dataclass
class ExOrder:
    order_id: str
    link_id: str
    symbol: str
    side: str  # Buy | Sell
    type: str
    price: float
    qty: float
    filled: float
    avg_price: float
    status: str
    reduce_only: bool
    stop_type: str = ""
    reason: str = ""

    @property
    def done(self) -> bool:
        return self.status in DONE


@dataclass
class Fill:
    exec_id: str
    order_id: str
    link_id: str
    symbol: str
    side: str
    kind: str  # Trade | Funding | ...
    qty: float
    price: float
    fee: float
    ts: int
    stop_type: str = ""


@dataclass
class OrderReq:
    symbol: str
    side: str
    qty: Decimal
    link_id: str
    price: Decimal | None = None  # None = market
    post_only: bool = False
    reduce_only: bool = False
    stop: Decimal | None = None


class Broker(Protocol):
    name: str

    async def wallet(self) -> Wallet: ...
    async def positions(self) -> dict[str, ExPosition]: ...
    async def open_orders(self) -> list[ExOrder]: ...
    async def get_order(self, symbol: str, link_id: str) -> ExOrder | None: ...
    async def fills(self, symbol: str, since_ms: int) -> list[Fill]: ...
    async def set_leverage(self, symbol: str, lev: float) -> None: ...
    async def place(self, r: OrderReq) -> str: ...
    async def cancel(self, symbol: str, link_id: str) -> None: ...
    async def cancel_all(self) -> None: ...
    async def set_stop(self, symbol: str, stop: Decimal) -> None: ...


def _f(d: dict, k: str) -> float:
    return float(d.get(k) or 0)


class BybitBroker:
    name = "demo"

    def __init__(self, rest: BybitRest, stop_trigger: str = "LastPrice"):
        self.rest, self.stop_trigger = rest, stop_trigger

    async def prepare(self) -> None:
        """One-way position mode for all USDT perpetuals (a no-op when already set)."""
        await self.rest.post("/v5/position/switch-mode", category="linear", coin="USDT", mode=0)

    async def wallet(self) -> Wallet:
        r = (await self.rest.get("/v5/account/wallet-balance", auth=True, accountType="UNIFIED"))["list"][0]
        eq, im = _f(r, "totalEquity"), _f(r, "totalInitialMargin")
        avail = r.get("totalAvailableBalance")
        return Wallet(eq, float(avail) if avail not in (None, "") else max(eq - im, 0), im, _f(r, "totalPerpUPL"))

    async def _pages(self, path: str, **kw) -> list[dict]:
        out, cur = [], None
        for _ in range(50):
            r = await self.rest.get(path, auth=True, category="linear", cursor=cur, **kw)
            out += r.get("list") or []
            nxt = r.get("nextPageCursor") or None
            if not nxt or nxt == cur:
                break
            cur = nxt
        return out

    async def positions(self) -> dict[str, ExPosition]:
        out = {}
        for d in await self._pages("/v5/position/list", settleCoin="USDT", limit=200):
            if _f(d, "size") > 0:
                out[d["symbol"]] = ExPosition(
                    d["symbol"], "LONG" if d["side"] == "Buy" else "SHORT", _f(d, "size"), _f(d, "avgPrice"),
                    _f(d, "markPrice"), _f(d, "stopLoss") or None, _f(d, "leverage") or 1, _f(d, "positionIM"),
                    _f(d, "unrealisedPnl"), _f(d, "liqPrice"))
        return out

    @staticmethod
    def _order(d: dict) -> ExOrder:
        return ExOrder(d["orderId"], d.get("orderLinkId", ""), d["symbol"], d["side"], d["orderType"], _f(d, "price"),
                       _f(d, "qty"), _f(d, "cumExecQty"), _f(d, "avgPrice"), d["orderStatus"], bool(d.get("reduceOnly")),
                       d.get("stopOrderType") or "", d.get("rejectReason") or "")

    async def open_orders(self) -> list[ExOrder]:
        return [self._order(d) for d in await self._pages("/v5/order/realtime", settleCoin="USDT", openOnly=0, limit=50)]

    async def get_order(self, symbol: str, link_id: str) -> ExOrder | None:
        for path in ("/v5/order/realtime", "/v5/order/history"):
            r = await self.rest.get(path, auth=True, category="linear", symbol=symbol, orderLinkId=link_id)
            if r.get("list"):
                return self._order(r["list"][0])
        return None

    async def fills(self, symbol: str, since_ms: int) -> list[Fill]:
        out, start, now = {}, since_ms, self.rest.now_ms()
        while start < now:  # the endpoint accepts windows of at most 7 days
            end = min(start + 7 * 86_400_000 - 1, now)
            for d in await self._pages("/v5/execution/list", symbol=symbol, startTime=start, endTime=end, limit=100):
                out[d["execId"]] = Fill(d["execId"], d["orderId"], d.get("orderLinkId", ""), d["symbol"], d["side"],
                                        d.get("execType", "Trade"), _f(d, "execQty"), _f(d, "execPrice"), _f(d, "execFee"),
                                        int(d["execTime"]), d.get("stopOrderType") or "")
            start = end + 1
        return sorted(out.values(), key=lambda x: x.ts)

    async def set_leverage(self, symbol: str, lev: float) -> None:
        v = f"{lev:g}"
        await self.rest.post("/v5/position/set-leverage", category="linear", symbol=symbol, buyLeverage=v, sellLeverage=v)

    async def place(self, r: OrderReq) -> str:
        kw: dict = {"category": "linear", "symbol": r.symbol, "side": r.side, "qty": fmt(r.qty), "orderLinkId": r.link_id,
                    "positionIdx": 0, "orderType": "Market" if r.price is None else "Limit"}
        if r.price is not None:
            kw |= {"price": fmt(r.price), "timeInForce": "PostOnly" if r.post_only else "GTC"}
        if r.reduce_only:
            kw["reduceOnly"] = True
        elif r.stop is not None:
            kw |= {"stopLoss": fmt(r.stop), "slTriggerBy": self.stop_trigger, "tpslMode": "Full", "slOrderType": "Market"}
        return (await self.rest.post("/v5/order/create", **kw))["orderId"]

    async def cancel(self, symbol: str, link_id: str) -> None:
        try:
            await self.rest.post("/v5/order/cancel", category="linear", symbol=symbol, orderLinkId=link_id)
        except BybitError as e:
            if e.code != 110001:  # already filled, cancelled or unknown: state is read back by the caller
                raise

    async def cancel_all(self) -> None:
        # orderFilter=Order: without it Bybit would also cancel the protective stop-losses.
        await self.rest.post("/v5/order/cancel-all", category="linear", settleCoin="USDT", orderFilter="Order")

    async def set_stop(self, symbol: str, stop: Decimal) -> None:
        await self.rest.post("/v5/position/trading-stop", category="linear", symbol=symbol, tpslMode="Full",
                             positionIdx=0, stopLoss=fmt(stop), slTriggerBy=self.stop_trigger)


class PaperBroker:
    """Fills against real quotes. Pessimistic: market orders cross the spread plus slippage, limits must be traded
    through, stops slip. State is a plain dict so it can be persisted across restarts."""
    name = "paper"

    def __init__(self, ticker: Callable[[str], Ticker | None], specs: Callable[[str], Spec | None], start: float,
                 taker: float, maker: float, slip_bps: float, save: Callable[[dict], None] | None = None,
                 state: dict | None = None):
        self.ticker, self.specs, self.taker, self.maker, self.slip = ticker, specs, taker, maker, slip_bps / 1e4
        self.save = save
        s = state or {}
        self.cash = s.get("cash", start)
        self.pos = {k: ExPosition(**v) for k, v in s.get("pos", {}).items()}
        self.orders = {k: ExOrder(**v) for k, v in s.get("orders", {}).items()}
        self.stops: dict[str, float] = s.get("stops", {})
        self.log = [Fill(**f) for f in s.get("fills", [])]
        self.lev: dict[str, float] = s.get("lev", {})
        self.funded: dict[str, int] = s.get("funded", {})

    def _persist(self) -> None:
        orders = dict(list(self.orders.items())[-400:])
        if self.save:
            self.save({"cash": self.cash, "pos": {k: asdict(v) for k, v in self.pos.items()},
                       "orders": {k: asdict(v) for k, v in orders.items()}, "stops": self.stops,
                       "fills": [asdict(f) for f in self.log[-600:]], "lev": self.lev, "funded": self.funded})

    async def prepare(self) -> None:
        return None

    async def wallet(self) -> Wallet:
        upl = sum(p.upl for p in self.pos.values())
        m = sum(p.margin for p in self.pos.values())
        return Wallet(self.cash + upl, max(self.cash + upl - m, 0), m, upl)

    async def positions(self) -> dict[str, ExPosition]:
        return {k: ExPosition(**asdict(v)) for k, v in self.pos.items()}

    async def open_orders(self) -> list[ExOrder]:
        return [ExOrder(**asdict(o)) for o in self.orders.values() if not o.done]

    async def get_order(self, symbol: str, link_id: str) -> ExOrder | None:
        o = self.orders.get(link_id)
        return ExOrder(**asdict(o)) if o else None

    async def fills(self, symbol: str, since_ms: int) -> list[Fill]:
        return [f for f in self.log if f.symbol == symbol and f.ts >= since_ms]

    async def set_leverage(self, symbol: str, lev: float) -> None:
        self.lev[symbol] = lev

    async def place(self, r: OrderReq) -> str:
        if r.link_id in self.orders:
            raise BybitError(110072, "duplicate orderLinkId")
        t = self.ticker(r.symbol)
        if t is None or t.bid <= 0 or time.time() - t.ts > 60:
            raise BybitError(-1, "no fresh quote")
        pos = self.pos.get(r.symbol)
        qty = float(r.qty)
        if r.reduce_only:
            if not pos or (pos.side == "LONG") == (r.side == "Buy"):
                raise BybitError(110017, "reduce-only rule not satisfied")
        o = ExOrder(uuid.uuid4().hex, r.link_id, r.symbol, r.side, "Market" if r.price is None else "Limit",
                    float(r.price or 0), qty, 0, 0, "New", r.reduce_only)
        self.orders[r.link_id] = o
        if r.stop is not None and not r.reduce_only:
            self.stops[r.link_id] = float(r.stop)
        if r.price is None:
            px = t.ask * (1 + self.slip) if r.side == "Buy" else t.bid * (1 - self.slip)
            self._fill(o, px, self.taker)
        elif (r.side == "Buy" and o.price >= t.ask) or (r.side == "Sell" and o.price <= t.bid):
            if r.post_only:
                o.status, o.reason = "Cancelled", "EC_PostOnlyWillTakeLiquidity"
            else:
                self._fill(o, t.ask if r.side == "Buy" else t.bid, self.taker)
        self._persist()
        return o.order_id

    def _fill(self, o: ExOrder, px: float, rate: float, stop_type: str = "") -> None:
        p, side = self.pos.get(o.symbol), "LONG" if o.side == "Buy" else "SHORT"
        q = o.qty
        if o.reduce_only:
            if p is None:
                o.status = "Cancelled"
                return
            q = min(q, p.qty)
        fee = px * q * rate
        self.cash -= fee
        if p is None or p.side == side:
            lev = self.lev.get(o.symbol, 1)
            old = p.qty if p else 0
            entry = ((p.entry * old if p else 0) + px * q) / (old + q)
            stop = self.stops.pop(o.link_id, None) or (p.stop if p else None)
            sd = 1 if side == "LONG" else -1
            self.pos[o.symbol] = ExPosition(o.symbol, side, old + q, entry, px, stop, lev, entry * (old + q) / lev, 0,
                                            max(entry * (1 - sd * (1 / lev - .02)), 0) if lev > 1 else 0)
        else:
            sd = 1 if p.side == "LONG" else -1
            self.cash += (px - p.entry) * sd * q
            p.qty -= q
            p.margin = p.entry * p.qty / p.leverage
            spec = self.specs(o.symbol)
            if p.qty < (float(spec.qty_step) / 2 if spec else 1e-9):
                del self.pos[o.symbol]
                for x in self.orders.values():
                    if x.symbol == o.symbol and x.reduce_only and not x.done and x is not o:
                        x.status = "Cancelled"
        o.filled, o.avg_price, o.status = q, px, "Filled" if q >= o.qty - 1e-12 else "PartiallyFilledCanceled"
        self.log.append(Fill(uuid.uuid4().hex, o.order_id, o.link_id, o.symbol, o.side, "Trade", q, px, fee,
                             int(time.time() * 1000), stop_type))

    def on_tick(self, symbol: str) -> bool:
        """Match resting orders and stops against the latest quote. True when something filled."""
        t = self.ticker(symbol)
        if t is None or t.bid <= 0:
            return False
        n = len(self.log)
        for o in [o for o in self.orders.values() if o.symbol == symbol and not o.done]:
            if (o.side == "Buy" and t.ask < o.price) or (o.side == "Sell" and t.bid > o.price):
                self._fill(o, o.price, self.maker)
        p = self.pos.get(symbol)
        if p:
            sd = 1 if p.side == "LONG" else -1
            p.mark, p.upl = t.last, (t.last - p.entry) * sd * p.qty
            if p.stop and (t.last - p.stop) * sd <= 0:
                o = ExOrder(uuid.uuid4().hex, "", symbol, "Sell" if sd > 0 else "Buy", "Market", 0, p.qty, 0, 0, "New", True,
                            "StopLoss")
                self.orders[o.order_id] = o
                self._fill(o, (t.bid if sd > 0 else t.ask) * (1 - sd * self.slip), self.taker, "StopLoss")
            elif t.next_funding:
                due = self.funded.get(symbol)
                if due and t.next_funding > due:  # the funding timestamp passed while we held the position
                    fee = t.funding * sd * p.qty * t.mark
                    self.cash -= fee
                    self.log.append(Fill(uuid.uuid4().hex, "", "", symbol, "Sell" if sd > 0 else "Buy", "Funding", p.qty,
                                         t.mark, fee, int(time.time() * 1000)))
                self.funded[symbol] = t.next_funding
        else:
            self.funded.pop(symbol, None)
        if len(self.log) != n:
            self._persist()
            return True
        return False

    async def cancel(self, symbol: str, link_id: str) -> None:
        o = self.orders.get(link_id)
        if o and not o.done:
            o.status = "Cancelled"
            self._persist()

    async def cancel_all(self) -> None:
        for o in self.orders.values():
            if not o.done:
                o.status = "Cancelled"
        self._persist()

    async def set_stop(self, symbol: str, stop: Decimal) -> None:
        p, t = self.pos.get(symbol), self.ticker(symbol)
        if not p:
            raise BybitError(10001, "can not set tp/sl/ts for zero position")
        if t and (t.last - float(stop)) * (1 if p.side == "LONG" else -1) <= 0:
            raise BybitError(10001, "stop would trigger immediately")
        p.stop = float(stop)
        self._persist()
