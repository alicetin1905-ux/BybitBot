"""Trade lifecycle. Every transition is driven by state read back from the broker.

Write-ahead rule: intent is committed to the database before any request is sent. When the outcome of a request is
unknown the order is looked up by its link id; nothing is ever resubmitted on a guess."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.config import Settings
from app.db import Database, OrderFill, OrderRow, PositionRow, RiskEvent, Trade, TradeReview, utcnow
from app.exchange.rest import BybitError, TransportError
from app.execution.broker import DONE, Broker, ExOrder, ExPosition, Fill, OrderReq
from app.execution.exits import ExitState, on_bar, stop_after_targets
from app.market.candles import TF_MS
from app.market.universe import Spec, Ticker, fmt
from app.risk.engine import Decision
from app.risk.kill import KillSwitches

log = logging.getLogger("trades")
Emit = Callable[[str, str, dict], Awaitable[None]]


@dataclass
class Plan:
    symbol: str
    side: str
    entry: float
    stop: float
    decision: Decision
    limit: bool
    strategy: str
    version: str
    regime: str
    score: float
    signal_id: int | None
    context: dict  # rationale, AI verdict, score components


FINAL = (*sorted(DONE), "REJECTED", "NotFound")


def aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def sgn(side: str) -> int:
    return 1 if side == "LONG" else -1


def order_side(side: str, closing: bool = False) -> str:
    return "Buy" if (side == "LONG") != closing else "Sell"


class TradeManager:
    UNKNOWN_GRACE_S = 45

    def __init__(self, s: Settings, db: Database, broker: Broker, kill: KillSwitches, spec: Callable[[str], Spec | None],
                 ticker: Callable[[str], Ticker | None], emit: Emit, poll_s: float = 0.4):
        self.s, self.db, self.broker, self.kill = s, db, broker, kill
        self.spec, self.ticker, self.emit, self.poll_s = spec, ticker, emit, poll_s
        self.lock = asyncio.Lock()
        self.order_failures = 0
        self.positions: dict[str, ExPosition] = {}
        self.rows: dict[str, PositionRow] = {}  # symbol -> active managed position
        self.foreign: set[str] = set()
        self.reconciled = False
        self.last_sync = 0.0
        self._resting: dict[str, tuple[str, float]] = {}  # open orders already stored in this state
        self.on_closed: Callable[[Trade, PositionRow], Awaitable[None]] | None = None

    # ---- persistence helpers -----------------------------------------------------------------------
    async def load(self) -> None:
        rows = await self.db.rows(select(PositionRow).where(PositionRow.state.in_(["PENDING_ENTRY", "OPEN"]),
                                                            PositionRow.mode == self.broker.name))
        self.rows = {r.symbol: r for r in rows}

    async def _save(self, row: PositionRow, **plan) -> PositionRow:
        if plan:
            row.plan = {**row.plan, **plan}  # new object, so the JSON change is detected
        row = await self.db.save(row)
        if row.state in ("PENDING_ENTRY", "OPEN"):
            self.rows[row.symbol] = row
        else:
            self.rows.pop(row.symbol, None)
        return row

    async def _risk_event(self, kind: str, sev: str, msg: str, **data) -> None:
        await self.db.add(RiskEvent(kind=kind, severity=sev, message=msg, data=data))
        await self.emit("risk", msg, {"kind": kind, "severity": sev, **data})

    async def _order(self, row: PositionRow, req: OrderReq, purpose: str) -> tuple[str, str]:
        """Send one order with write-ahead logging. Returns (outcome, detail): sent | rejected | unknown."""
        rec = await self.db.add(OrderRow(
            position_id=row.id, link_id=req.link_id, symbol=req.symbol, side=req.side, qty=float(req.qty),
            type="Market" if req.price is None else "Limit", price=float(req.price) if req.price is not None else None,
            purpose=purpose, status="SUBMITTING", reduce_only=req.reduce_only))
        info = {"symbol": req.symbol, "side": req.side, "qty": fmt(req.qty), "purpose": purpose, "link_id": req.link_id}
        try:
            rec.order_id = await self.broker.place(req)
            rec.status, out = "SUBMITTED", ("sent", rec.order_id)
            await self.emit("order_submitted", f"{purpose} {req.side} {fmt(req.qty)} {req.symbol}", info)
        except BybitError as e:
            rec.status, rec.error, out = "REJECTED", str(e), ("rejected", str(e))
            await self.emit("order_rejected", f"{purpose} {req.symbol}: {e.msg}", info)
        except TransportError as e:
            rec.status, rec.error, out = "UNKNOWN", str(e), ("unknown", str(e))
            await self.emit("order_unknown", f"{purpose} {req.symbol}: outcome unknown, checking", info)
        await self.db.save(rec)
        return out

    async def _record_order(self, o: ExOrder) -> None:
        async with self.db.session() as ses:
            rec = (await ses.scalars(select(OrderRow).where(OrderRow.link_id == o.link_id))).first()
            if rec and (rec.status, rec.filled_qty) != (o.status, o.filled):
                rec.order_id, rec.status, rec.filled_qty, rec.avg_price = o.order_id, o.status, o.filled, o.avg_price
                await ses.commit()

    async def _count_failure(self, msg: str) -> None:
        self.order_failures += 1
        if self.order_failures >= self.s.risk.max_order_failures:
            await self.kill.trip("order_failures", f"{self.order_failures} consecutive order failures: {msg}")

    # ---- entry ---------------------------------------------------------------------------------------
    async def open_trade(self, p: Plan) -> tuple[bool, str]:
        async with self.lock:
            d, spec = p.decision, self.spec(p.symbol)
            if not d.approved or d.qty <= 0 or spec is None:
                return False, "not approved by the risk engine"
            if not self.reconciled or self.kill.blocked:
                return False, "entries are blocked"
            if p.symbol in self.rows or p.symbol in self.positions or p.symbol in await self.broker.positions():
                return False, "position already exists"
            s, base = sgn(p.side), f"cc-{uuid.uuid4().hex[:14]}"
            stop = spec.round_price(p.stop, "down" if s > 0 else "up")
            row = await self._save(await self.db.add(PositionRow(
                symbol=p.symbol, mode=self.broker.name, state="PENDING_ENTRY", side=p.side, strategy=p.strategy,
                strategy_version=p.version, regime=p.regime, signal_id=p.signal_id, entry_link_id=f"{base}-E",
                planned_qty=float(d.qty), planned_entry=p.entry, initial_stop=float(stop), stop=float(stop),
                leverage=d.leverage, initial_risk=d.risk, score=p.score,
                plan={"base": base, "limit": p.limit, "tp_done": 0, "base_tf": self.s.base_tf, "decision": d.as_dict(), **p.context})))
            try:
                await self.broker.set_leverage(p.symbol, d.leverage)
            except (BybitError, TransportError) as e:
                await self._fail(row, f"leverage: {e}")
                await self._count_failure(str(e))
                return False, "could not set leverage"
            price = None
            if p.limit:
                t = self.ticker(p.symbol)
                # Never bid above the current best bid (or offer below the best ask): stay passive.
                px = min(p.entry, t.bid) if s > 0 and t else max(p.entry, t.ask) if t else p.entry
                price = spec.round_price(px, "down" if s > 0 else "up")
            out, detail = await self._order(row, OrderReq(p.symbol, order_side(p.side), d.qty, row.entry_link_id, price,
                                                          post_only=p.limit, stop=stop), "entry")
            if out == "rejected":
                await self._fail(row, detail)
                await self._count_failure(detail)
                return False, detail
            if out == "sent" and not p.limit:
                for _ in range(25):
                    await asyncio.sleep(self.poll_s)
                    await self._pending(self.rows[p.symbol])
                    r = self.rows.get(p.symbol)
                    if r is None or r.state != "PENDING_ENTRY":
                        break
            return True, "submitted"

    async def _fail(self, row: PositionRow, why: str) -> None:
        row.state, row.close_reason, row.closed_at = "FAILED", why[:40], utcnow()
        await self._save(row, failure=why)
        await self.emit("entry_failed", f"{row.symbol}: {why}", {"symbol": row.symbol})

    async def _pending(self, row: PositionRow) -> None:
        """Resolve a pending entry from exchange state."""
        o = await self.broker.get_order(row.symbol, row.entry_link_id)
        age = (utcnow() - aware(row.opened_at)).total_seconds()
        if o is None:
            pos = (await self.broker.positions()).get(row.symbol)
            if age > self.UNKNOWN_GRACE_S and pos is None:
                await self._fail(row, "order never reached the exchange")
                await self._count_failure("order lost")
            return
        await self._record_order(o)
        if not row.plan.get("confirmed"):
            row = await self._save(row, confirmed=True)
            await self.emit("order_confirmed", f"entry {row.symbol} is on the exchange, status {o.status}",
                            {"symbol": row.symbol, "side": row.side, "order_id": o.order_id, "status": o.status})
        if not o.done:
            limit = self.s.limit_entry_timeout_s or TF_MS[self.s.base_tf] / 1000 - 60
            if age > (limit if row.plan.get("limit") else 20):
                await self.broker.cancel(row.symbol, row.entry_link_id)
            return
        if o.filled <= 0:
            self.order_failures = 0 if o.status == "Cancelled" else self.order_failures
            await self._fail(row, f"entry {o.status.lower()} {o.reason}".strip())
            return
        await self._activate(row, o)

    async def _activate(self, row: PositionRow, o: ExOrder) -> None:
        """The entry filled (possibly partially): verify the position and its protection, then place targets."""
        s, spec = sgn(row.side), self.spec(row.symbol)
        self.order_failures = 0
        row.state, row.qty, row.open_qty, row.entry = "OPEN", o.filled, o.filled, o.avg_price
        row.margin = o.avg_price * o.filled / row.leverage
        slip = (o.avg_price - row.planned_entry) * s / row.planned_entry * 1e4
        r = abs(row.entry - row.initial_stop)
        tps = [float(spec.round_price(row.entry + s * r * k, "down" if s > 0 else "up")) for k in self.s.exits.tp_r]
        row.initial_risk = r * o.filled
        row = await self._save(row, targets=tps, slippage_bps=round(slip, 2), tp_qty=self._split(spec, o.filled),
                               filled_ms=int(time.time() * 1000))
        await self.emit("order_filled", f"{row.side} {row.symbol} filled {o.filled:g} @ {o.avg_price:g}",
                        {"symbol": row.symbol, "side": row.side, "qty": o.filled, "price": o.avg_price, "slippage_bps": slip})
        if slip > self.s.risk.max_slippage_bps:
            await self.kill.trip("slippage", f"{row.symbol} entry slipped {slip:.0f} bps")
        pos = (await self.broker.positions()).get(row.symbol)
        if pos is None:
            return  # already stopped out; the next sync finalises it
        self.positions[row.symbol] = pos
        if await self._protect(row, pos):
            await self._place_targets(row)

    def _split(self, spec: Spec, qty: float) -> list[float]:
        """Target sizes in valid steps. Sizes below the exchange minimum are folded into the last target."""
        out, left = [], spec.round_qty(qty)
        for sh in self.s.exits.tp_share[:-1]:
            q = spec.round_qty(qty * sh)
            q = q if q >= spec.min_qty and left - q >= spec.min_qty else spec.round_qty(0)
            out.append(q)
            left -= q
        return [float(x) for x in [*out, left]]

    async def _protect(self, row: PositionRow, pos: ExPosition) -> bool:
        """Ensure the exchange holds a stop at least as tight as ours; otherwise attach it, otherwise close."""
        s, spec = sgn(row.side), self.spec(row.symbol)
        tick = float(spec.tick)
        if pos.stop and (pos.stop - row.stop) * s >= -tick / 2:
            if (pos.stop - row.stop) * s > tick / 2:  # tightened outside the bot: respect it
                row.stop = pos.stop
                await self._save(row)
            return True
        for _ in range(3):
            try:
                await self.broker.set_stop(row.symbol, spec.round_price(row.stop, "down" if s > 0 else "up"))
                cur = (await self.broker.positions()).get(row.symbol)
                if cur is None:
                    return False
                if cur.stop and (cur.stop - row.stop) * s >= -tick:
                    return True
            except (BybitError, TransportError) as e:
                log.warning("stop for %s not accepted: %s", row.symbol, e)
            await asyncio.sleep(self.poll_s)
        await self._risk_event("unprotected", "critical", f"{row.symbol}: stop could not be verified, closing", symbol=row.symbol)
        await self._close(row, "unprotected")
        return False

    async def _place_targets(self, row: PositionRow) -> None:
        spec = self.spec(row.symbol)
        for k, (px, q) in enumerate(zip(row.plan["targets"], row.plan["tp_qty"], strict=True)):
            if q > 0 and k >= row.plan["tp_done"]:
                await self._target(row, spec, k, px, q)

    async def _target(self, row: PositionRow, spec: Spec, k: int, px: float, q: float) -> None:
        n = row.plan.get("tp_try", [0, 0, 0])
        link = f"{row.plan['base']}-T{k + 1}" + (f"-{n[k]}" if n[k] else "")
        links = list(row.plan.get("tp_links", ["", "", ""]))
        links[k] = link
        n = [x + (i == k) for i, x in enumerate(n)]
        await self._save(row, tp_links=links, tp_try=n)
        await self._order(row, OrderReq(row.symbol, order_side(row.side, True), spec.round_qty(q), link,
                                        spec.round_price(px, "near"), reduce_only=True), f"tp{k + 1}")

    # ---- continuous management ----------------------------------------------------------------------
    async def sync(self) -> None:
        """Reconcile with the exchange and manage every position. Safe to call at any time."""
        async with self.lock:
            pos = await self.broker.positions()
            orders = {o.link_id: o for o in await self.broker.open_orders() if o.link_id}
            self.positions = pos
            for link, o in orders.items():  # keep the stored order list equal to what rests on the exchange
                if self._resting.get(link) != (o.status, o.filled):
                    await self._record_order(o)
            self._resting = {k: (o.status, o.filled) for k, o in orders.items()}
            for row in list(self.rows.values()):
                try:
                    if row.state == "PENDING_ENTRY":
                        await self._pending(row)
                    else:
                        await self._manage(row, pos.get(row.symbol), orders)
                except BybitError as e:
                    log.warning("managing %s: %s", row.symbol, e)
            foreign = set(pos) - set(self.rows)
            for sym in foreign - self.foreign:
                await self._risk_event("foreign_position", "warning", f"{sym}: position not opened by this bot; it counts "
                                       "towards exposure and is not managed", symbol=sym)
            self.foreign = foreign
            await self.kill.set("invalid_exposure", any(not pos[x].stop for x in foreign),
                                "a position outside the bot's control has no stop-loss")
            try:
                await self._settle_orders()
            except (BybitError, TransportError) as e:  # bookkeeping only; retried on the next pass
                log.info("settling stored orders: %s", e)
            self.reconciled, self.last_sync = True, time.time()

    async def _settle_orders(self) -> None:
        """Give stored orders of finished positions their final state. Exits and targets fill or are cancelled after the last
        time anyone looks at them, so without this the order list would show them as open for ever."""
        live = [r.id for r in self.rows.values()]
        now = utcnow()
        for rec in await self.db.rows(select(OrderRow).where(
                OrderRow.status.not_in(FINAL), OrderRow.position_id.not_in(live), OrderRow.ts > now - timedelta(days=6))
                .order_by(OrderRow.id.desc()).limit(10)):
            o = await self.broker.get_order(rec.symbol, rec.link_id)
            if o:
                await self._record_order(o)
            elif (now - aware(rec.ts)).total_seconds() > self.UNKNOWN_GRACE_S:
                rec.status = "NotFound"
                await self.db.save(rec)

    async def _manage(self, row: PositionRow, pos: ExPosition | None, orders: dict[str, ExOrder]) -> None:
        if pos is None:
            await self._finalise(row)
            return
        spec = self.spec(row.symbol)
        if spec is None:
            return
        if pos.side != row.side:
            await self.kill.trip("reconciliation", f"{row.symbol}: exchange shows {pos.side}, expected {row.side}")
            return
        if pos.qty > row.open_qty + float(spec.qty_step) / 2:
            await self.kill.trip("reconciliation", f"{row.symbol}: size {pos.qty:g} exceeds expected {row.open_qty:g}")
        if row.plan.get("closing"):
            await self._close(row, row.plan["closing"])
            return
        done = await self._targets_done(row, orders)
        if done != row.plan["tp_done"] or pos.qty != row.open_qty:
            hit = done > row.plan["tp_done"]
            row.open_qty = pos.qty
            row = await self._save(row, tp_done=done)
            if hit:
                await self.emit("target_hit", f"{row.symbol} target {done} filled", {"symbol": row.symbol, "target": done})
        st = self.exit_state(row)
        new = stop_after_targets(st, self.s.exits, 2 * self.s.taker_fee + self.s.slippage_bps / 1e4)
        await self._move_stop(row, pos, new)
        if row.symbol in self.rows and not row.plan.get("closing"):
            await self._repair_targets(self.rows[row.symbol], orders)

    async def _targets_done(self, row: PositionRow, orders: dict[str, ExOrder]) -> int:
        done, filled = row.plan["tp_done"], list(row.plan.get("tp_filled", [False] * 3))
        for k, link in enumerate(row.plan.get("tp_links", [])):
            if not link or filled[k] or link in orders:
                continue
            o = await self.broker.get_order(row.symbol, link)
            if o:
                await self._record_order(o)
                filled[k] = o.status == "Filled"
        # A target folded away for size counts as reached when a later one fills.
        done = max([done] + [k + 1 for k in range(3) if filled[k]])
        if filled != row.plan.get("tp_filled", [False] * 3):
            await self._save(row, tp_filled=filled)
        return done

    async def _repair_targets(self, row: PositionRow, orders: dict[str, ExOrder]) -> None:
        """Replace targets that vanished without filling, unless the operator cancelled them."""
        if row.plan.get("targets_off"):
            return
        links, spec = row.plan.get("tp_links", ["", "", ""]), self.spec(row.symbol)
        filled = row.plan.get("tp_filled", [False] * 3)
        for k, q in enumerate(row.plan["tp_qty"]):
            if q <= 0 or filled[k] or links[k] in orders or row.plan.get("tp_try", [0] * 3)[k] >= 4:
                continue
            if links[k] and not (o := await self.broker.get_order(row.symbol, links[k])) and o is None:
                sent = (await self.db.rows(select(OrderRow).where(OrderRow.link_id == links[k])))[0]
                if (utcnow() - aware(sent.ts)).total_seconds() < self.UNKNOWN_GRACE_S and sent.status == "UNKNOWN":
                    continue  # may still appear
            await self._target(row, spec, k, row.plan["targets"][k], q)
            row = self.rows[row.symbol]

    def exit_state(self, row: PositionRow) -> ExitState:
        bars = int((time.time() * 1000 - row.plan.get("filled_ms", time.time() * 1000)) // TF_MS[row.plan["base_tf"]])
        return ExitState(row.side, row.entry, row.initial_stop, row.stop, row.plan["tp_done"], bars)

    async def _move_stop(self, row: PositionRow, pos: ExPosition, new: float) -> None:
        s, spec, t = sgn(row.side), self.spec(row.symbol), self.ticker(row.symbol)
        price = t.last if t and time.time() - t.ts < 30 else pos.mark
        if (new - row.stop) * s >= float(spec.tick):
            if (price - new) * s <= 0:  # price is already beyond the improved stop
                await self._close(row, "locked stop" if row.plan["tp_done"] >= 2 else "breakeven stop")
                return
            row.stop = float(spec.round_price(new, "down" if s > 0 else "up"))
            row = await self._save(row)
            await self.emit("stop_moved", f"{row.symbol} stop moved to {row.stop:g}", {"symbol": row.symbol, "stop": row.stop})
        elif (price - row.stop) * s < 0 and pos.stop is None:
            await self._close(row, "stop")
            return
        await self._protect(row, pos)

    async def bar_closed(self, symbol: str, frame) -> None:
        """Strategy exits, evaluated once per confirmed base bar."""
        async with self.lock:
            row, pos = self.rows.get(symbol), self.positions.get(symbol)
            if not row or row.state != "OPEN" or not pos or row.plan.get("closing"):
                return
            bar = int(frame.b.t[-1])
            if row.plan.get("last_bar") == bar or bar + TF_MS[self.s.base_tf] <= row.plan.get("filled_ms", 0):
                return
            row = await self._save(row, last_bar=bar)
            stop, why = on_bar(self.exit_state(row), frame, -1, self.s.exits)
            if why:
                await self._close(row, why)
            else:
                await self._move_stop(row, pos, stop)

    # ---- closing -------------------------------------------------------------------------------------
    async def _close(self, row: PositionRow, reason: str) -> None:
        """Submit a reduce-only market close. Reduce-only makes a repeat harmless; in-flight orders are awaited."""
        n = row.plan.get("close_n", 0)
        if n:
            last = await self.broker.get_order(row.symbol, f"{row.plan['base']}-X{n}")
            if last and not last.done:
                return
        pos = (await self.broker.positions()).get(row.symbol)
        if pos is None:
            row = await self._save(row, closing=row.plan.get("closing") or reason)
            return
        spec = self.spec(row.symbol)
        row = await self._save(row, closing=row.plan.get("closing") or reason, close_n=n + 1)
        q = min(spec.round_qty(pos.qty), spec.max_mkt_qty)
        out, detail = await self._order(row, OrderReq(row.symbol, order_side(row.side, True), q, f"{row.plan['base']}-X{n + 1}",
                                                      reduce_only=True), "exit")
        if out == "rejected":
            await self._count_failure(detail)

    async def close_symbol(self, symbol: str, reason: str) -> None:
        async with self.lock:
            row = self.rows.get(symbol)
            if row and row.state == "OPEN":
                await self._close(row, reason)

    async def close_all(self, reason: str = "operator", wait_s: float = 30) -> dict:
        """Close every position on the account, managed or not, and verify that none remain."""
        async with self.lock:
            for row in list(self.rows.values()):
                if row.state == "PENDING_ENTRY":
                    await self.broker.cancel(row.symbol, row.entry_link_id)
            for sym, p in (await self.broker.positions()).items():
                row, spec = self.rows.get(sym), self.spec(sym)
                if row and row.state == "OPEN":
                    await self._close(row, reason)
                elif spec:
                    q = min(spec.round_qty(p.qty), spec.max_mkt_qty)
                    try:
                        await self.broker.place(OrderReq(sym, order_side(p.side, True), q, f"cc-{uuid.uuid4().hex[:14]}-F",
                                                         reduce_only=True))
                    except (BybitError, TransportError) as e:
                        log.error("closing %s failed: %s", sym, e)
        end = time.monotonic() + wait_s
        left: dict = {}
        while time.monotonic() < end:
            await self.sync()
            left = self.positions
            if not left:
                break
            await asyncio.sleep(self.poll_s)
        return {"ok": not left, "remaining": sorted(left)}

    async def cancel_all(self) -> dict:
        """Cancel all active orders. Protective stops stay in place."""
        async with self.lock:
            for row in list(self.rows.values()):
                await self._save(row, targets_off=True)
            await self.broker.cancel_all()
            left: list = []
            for _ in range(20):
                left = [o for o in await self.broker.open_orders() if not o.stop_type and not o.done]
                if not left:
                    break
                await asyncio.sleep(self.poll_s)
        return {"ok": not left, "remaining": [o.order_id for o in left]}

    async def _finalise(self, row: PositionRow) -> None:
        """The position is gone: rebuild the result from actual executions."""
        since = int(aware(row.opened_at).timestamp() * 1000) - 5_000
        fills = await self.broker.fills(row.symbol, since)
        entry_order = await self.broker.get_order(row.symbol, row.entry_link_id)
        eid = entry_order.order_id if entry_order else ""
        opening, closing = order_side(row.side), order_side(row.side, True)
        ent = [f for f in fills if f.kind == "Trade" and f.side == opening and (f.link_id == row.entry_link_id or f.order_id == eid)]
        first = ent[0].ts if ent else since
        ex = [f for f in fills if f.kind != "Funding" and f.side == closing and f.ts >= first]
        fund = [f for f in fills if f.kind == "Funding" and f.ts >= first]
        qe, qx = sum(f.qty for f in ent), sum(f.qty for f in ex)
        tries = row.plan.get("final_try", 0)
        complete = qe > 0 and abs(qe - qx) <= 1e-6 * qe + 1e-12
        if not complete and tries < 10:  # executions can lag behind the position update
            await self._save(row, final_try=tries + 1)
            return
        s = sgn(row.side)
        qty = qe or row.qty
        entry = sum(f.qty * f.price for f in ent) / qe if qe else row.entry
        exit_ = sum(f.qty * f.price for f in ex) / qx if qx else row.stop
        fees, funding = sum(f.fee for f in ent + ex), sum(f.fee for f in fund)
        gross = (exit_ - entry) * s * qty
        net = gross - fees - funding
        reason = row.plan.get("closing") or self._reason(row, ex)
        for link in row.plan.get("tp_links", []):
            if link:
                o = await self.broker.get_order(row.symbol, link)
                if o and not o.done:
                    await self.broker.cancel(row.symbol, link)
        closed = datetime.fromtimestamp(ex[-1].ts / 1000, UTC) if ex else utcnow()
        r = net / row.initial_risk if row.initial_risk else 0
        async with self.db.session() as ses:
            known = set(await ses.scalars(select(OrderFill.exec_id).where(OrderFill.exec_id.in_([f.exec_id for f in fills]))))
            for f in ent + ex + fund:
                if f.exec_id not in known:
                    ses.add(self._fill_row(row, f))
            tr = Trade(position_id=row.id, mode=row.mode, symbol=row.symbol, side=row.side, strategy=row.strategy,
                       regime=row.regime, entry=entry, exit=exit_, qty=qty, leverage=row.leverage, margin=row.margin,
                       initial_risk=row.initial_risk, fees=fees, funding=funding, slippage_bps=row.plan.get("slippage_bps", 0),
                       gross_pnl=gross, net_pnl=net, r_multiple=r, result="WIN" if net > 0 else "LOSS", exit_reason=reason,
                       score=row.score, opened_at=aware(row.opened_at), closed_at=closed,
                       data={"complete": complete, "stop": row.initial_stop, "targets": row.plan.get("targets"),
                             "tp_done": row.plan["tp_done"], "reasons": row.plan.get("reasons"), "ai": row.plan.get("ai"),
                             "components": row.plan.get("components"), "features": row.plan.get("features")})
            ses.add(tr)
            await ses.flush()
            ses.add(TradeReview(trade_id=tr.id, source="rules", data=rules_review(tr, row)))
            merged = await ses.merge(row)
            merged.state, merged.open_qty, merged.closed_at, merged.close_reason = "CLOSED", 0, closed, reason
            await ses.commit()
        self.rows.pop(row.symbol, None)
        self.order_failures = 0
        await self.emit("position_closed", f"{row.symbol} closed: {net:+.2f} USDT ({r:+.2f}R, {reason})", {
            "symbol": row.symbol, "side": row.side, "net_pnl": net, "r": r, "result": tr.result, "reason": reason,
            "strategy": row.strategy, "duration_s": (closed - aware(row.opened_at)).total_seconds()})
        if self.on_closed:
            await self.on_closed(tr, row)

    @staticmethod
    def _fill_row(row: PositionRow, f: Fill) -> OrderFill:
        return OrderFill(exec_id=f.exec_id, position_id=row.id, order_id=f.order_id, link_id=f.link_id, symbol=f.symbol,
                         side=f.side, kind=f.kind, qty=f.qty, price=f.price, fee=f.fee,
                         ts=datetime.fromtimestamp(f.ts / 1000, UTC))

    @staticmethod
    def _reason(row: PositionRow, ex: list[Fill]) -> str:
        if not ex:
            return "unknown"
        last = ex[-1]
        if "StopLoss" in last.stop_type:
            return ("stop", "breakeven stop", "locked stop")[min(row.plan["tp_done"], 2)]
        if last.link_id.startswith(row.plan["base"] + "-T"):
            return "target " + last.link_id.split("-T")[1][0]
        return "closed outside the bot"

    # ---- valuation -----------------------------------------------------------------------------------
    def partial_realised(self) -> float:
        """Banked PnL of targets already filled plus entry fees, for positions that are still open."""
        total = 0.0
        for r in self.rows.values():
            if r.state != "OPEN":
                continue
            total -= r.entry * r.qty * (self.s.maker_fee if r.plan.get("limit") else self.s.taker_fee)
            for k, f in enumerate(r.plan.get("tp_filled", [])):
                if f:
                    px, q = r.plan["targets"][k], r.plan["tp_qty"][k]
                    total += (px - r.entry) * sgn(r.side) * q - px * q * self.s.maker_fee
        return total


def rules_review(t: Trade, row: PositionRow) -> dict:
    """Deterministic post-trade facts; the AI review, when available, is stored separately."""
    cost_r = (t.fees + t.funding) / t.initial_risk if t.initial_risk else 0
    notes = []
    if cost_r > .2:
        notes.append(f"costs consumed {cost_r:.2f}R")
    if t.slippage_bps > 15:
        notes.append(f"entry slipped {t.slippage_bps:.0f} bps")
    if t.r_multiple < -1.25:
        notes.append("loss exceeded the planned risk")
    if t.exit_reason == "stop" and (t.closed_at - aware(row.opened_at)).total_seconds() < 2 * TF_MS[row.plan["base_tf"]] / 1000:
        notes.append("stopped out within two bars: entry timing or stop distance")
    return {"cost_r": round(cost_r, 3), "tp_done": row.plan["tp_done"], "planned_risk": t.initial_risk,
            "execution_quality": "poor" if t.slippage_bps > 15 else "good", "notes": notes}
