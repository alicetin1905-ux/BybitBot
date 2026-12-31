"""HTTP and WebSocket API."""
from __future__ import annotations

import asyncio
import logging
import os
import sys
import time
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

import numpy as np
from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.ai.agents import ANALYSTS
from app.api.auth import COOKIE, Auth, session
from app.api.auth import operator as check_operator
from app.backtest.metrics import summarise
from app.config import Settings
from app.db import (
    AgentAnalysis,
    AiAnalysis,
    BacktestResult,
    BacktestRun,
    OrderFill,
    OrderRow,
    PerformanceMetric,
    PositionRow,
    RiskEvent,
    StrategySignal,
    StrategyVersion,
    SystemEvent,
    Trade,
    TradeReview,
)
from app.engine import Engine
from app.exchange.rest import BybitError, TransportError
from app.market.candles import TF_MS, parse_klines
from app.quant.indicators import atr, ema, macd, rsi, session_vwap
from app.quant.strategies import LIBRARY

log = logging.getLogger("api")


def clean(x: Any) -> Any:
    """JSON-safe: NaN and infinity become null, numpy scalars become Python numbers."""
    if isinstance(x, dict):
        return {str(k): clean(v) for k, v in x.items()}
    if isinstance(x, list | tuple | set):
        return [clean(v) for v in x]
    if isinstance(x, np.generic):
        x = x.item()
    if isinstance(x, float):
        return x if np.isfinite(x) else None
    return x


class SafeJSON(JSONResponse):
    def render(self, content: Any) -> bytes:
        return super().render(clean(content))


def row(o, skip: tuple[str, ...] = ()) -> dict:
    out = {}
    for c in o.__table__.columns:
        if c.name in skip:
            continue
        v = getattr(o, c.key)
        out[c.name] = (v if v.tzinfo else v.replace(tzinfo=UTC)).isoformat() if isinstance(v, datetime) else v
    return out


def eng(req: Request) -> Engine:
    return req.app.state.engine


def ready(req: Request) -> Engine:
    e = req.app.state.engine
    if not e.ready:
        raise HTTPException(503, e.startup_error or "engine is starting")
    return e


class Login(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=200)


class Confirm(BaseModel):
    confirm: str


class Resume(BaseModel):
    acknowledge: list[str] = []


class NewBacktest(BaseModel):
    kind: Literal["single", "walk_forward", "sensitivity"] = "single"
    start: date
    end: date
    strategies: list[str] = Field(default_factory=lambda: list(LIBRARY), min_length=1)
    min_score: float = Field(70, ge=0, le=100)
    symbols: list[str] = Field(default_factory=list, max_length=100)
    dataset: Literal["mt4", "recent"] = "mt4"
    tf: Literal["15", "30", "60"] = "60"  # the archive holds 15m candles, so 5m cannot be studied


public = APIRouter()
api = APIRouter(dependencies=[Depends(session)])


@public.get("/health")
async def health(req: Request):
    e = eng(req)
    db = await e.db.ping()
    return JSONResponse({"status": "ok" if db else "degraded", "ready": e.ready, "database": db}, 200 if db else 503)


@public.post("/auth/login")
async def login(b: Login, req: Request, res: Response):
    a: Auth = req.app.state.auth
    if not a.origin_ok(req):
        raise HTTPException(403, "cross-site request refused")
    try:
        token, role = a.login(b.username, b.password, req.client.host if req.client else "?")
    except HTTPException as x:
        if x.status_code == 401:  # the typed name is left out: people type passwords into the wrong field
            await eng(req).emit("security", "failed login", {"action": "login", "ok": False}, "warning")
        raise
    await eng(req).emit("security", f"{role} signed in", {"action": "login", "ok": True, "role": role})
    res.set_cookie(COOKIE, token, max_age=a.s.session_hours * 3600, httponly=True, samesite="strict", secure=a.s.cookie_secure)
    return {"user": b.username, "role": role}


@public.post("/auth/logout")
async def logout(req: Request, res: Response):
    req.app.state.auth.revoke(req.cookies.get(COOKIE))
    res.delete_cookie(COOKIE)
    return {"ok": True}


@api.get("/auth/me")
async def me(d: dict = Depends(session)):
    return {"user": d["u"], "role": d["r"]}


# ---- system -------------------------------------------------------------------------------------------
@api.get("/system/status")
async def system_status(e: Engine = Depends(eng)):
    return e.status()


@api.get("/system/events")
async def system_events(e: Engine = Depends(eng), limit: int = Query(200, ge=1, le=1000), kind: str | None = None):
    q = select(SystemEvent).order_by(SystemEvent.id.desc()).limit(limit)
    return [row(x) for x in await e.db.rows(q.where(SystemEvent.kind == kind) if kind else q)]


async def operator(req: Request) -> dict:
    """Operator check plus an audit event for every command, allowed or refused."""
    e, path = eng(req), req.url.path
    try:
        d = check_operator(req)
    except HTTPException as x:
        await e.emit("security", f"refused {path}: {x.detail}", {"action": path, "ok": False}, "warning")
        raise
    await e.emit("security", f"operator requested {path}", {"action": path, "ok": True, "role": d["r"]})
    return d


def problem(r: dict) -> dict:
    if not r["ok"]:
        raise HTTPException(409, r)
    return r


@api.post("/system/start", dependencies=[Depends(operator)])
async def start(e: Engine = Depends(eng)):
    return problem(await e.cmd_start())


@api.post("/system/pause", dependencies=[Depends(operator)])
async def pause(e: Engine = Depends(ready)):
    return await e.cmd_pause()


@api.post("/system/resume", dependencies=[Depends(operator)])
async def resume(b: Resume | None = None, e: Engine = Depends(ready)):
    return problem(await e.cmd_resume(b.acknowledge if b else []))


@api.post("/system/stop", dependencies=[Depends(operator)])
async def stop(e: Engine = Depends(ready)):
    return await e.cmd_stop()


def confirmed(b: Confirm, want: str) -> None:
    if b.confirm != want:
        raise HTTPException(422, f"confirm must be '{want}'")


@api.post("/system/emergency-stop", dependencies=[Depends(operator)])
async def emergency(b: Confirm, e: Engine = Depends(eng)):  # must work even when the engine is not ready
    confirmed(b, "EMERGENCY STOP")
    return problem(await e.cmd_emergency())


@api.post("/positions/close-all", dependencies=[Depends(operator)])
async def close_all(b: Confirm, e: Engine = Depends(ready)):
    confirmed(b, "CLOSE ALL")
    return problem(await e.cmd_close_all())


@api.post("/positions/{symbol}/close", dependencies=[Depends(operator)])
async def close_one(symbol: str, b: Confirm, e: Engine = Depends(ready)):
    confirmed(b, symbol)
    if symbol not in e.m.rows:
        raise HTTPException(404, "no managed position in this symbol")
    await e.m.close_symbol(symbol, "operator")
    for _ in range(40):
        await e.m.sync()
        if symbol not in e.m.positions:
            return {"ok": True}
        await asyncio.sleep(.25)
    raise HTTPException(409, {"ok": False, "problems": ["position is still open"]})


@api.post("/orders/cancel-all", dependencies=[Depends(operator)])
async def cancel_all(b: Confirm, e: Engine = Depends(ready)):
    confirmed(b, "CANCEL ALL")
    return problem(await e.cmd_cancel_all())


# ---- phone notifications ------------------------------------------------------------------------------
@api.get("/notifications")
async def notifications(e: Engine = Depends(eng), d: dict = Depends(session)):
    """The topic lets anyone read along, so a viewer does not get it."""
    return e.notify.view(d["r"] == "operator")


@api.post("/notifications/on", dependencies=[Depends(operator)])
async def notifications_on(e: Engine = Depends(ready)):
    """Switches on and sends a test message; `error` says why that one failed."""
    await e.notify.enable()
    return e.notify.view(True)


@api.post("/notifications/off", dependencies=[Depends(operator)])
async def notifications_off(e: Engine = Depends(ready)):
    await e.notify.disable()
    return e.notify.view(True)


# ---- account, positions, trades --------------------------------------------------------------------------
async def pnl_periods(e: Engine) -> dict:
    """Realised PnL of closed trades per UTC period."""
    now = datetime.now(UTC)
    day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    out = {}
    async with e.db.session() as s:
        for k, since in (("daily", day), ("weekly", day - timedelta(days=now.weekday())), ("monthly", day.replace(day=1))):
            q = select(func.coalesce(func.sum(Trade.net_pnl), 0.0)).where(Trade.mode == e.broker.name, Trade.closed_at >= since)
            out[f"{k}_realised"] = float(await s.scalar(q))
    return out


@api.get("/account/summary")
async def account(e: Engine = Depends(ready)):
    t = await e.db.rows(select(Trade).where(Trade.mode == e.broker.name))
    win, loss = sum(x.net_pnl for x in t if x.net_pnl > 0), -sum(x.net_pnl for x in t if x.net_pnl < 0)
    v, per = e.account_view(), await pnl_periods(e)
    # Everything today that is not a closed trade: open positions and targets already taken from them.
    return v | per | {"daily_open": v["daily_pnl"] - per["daily_realised"] if v else None,
        "environment": e.s.environment, "mode": e.broker.name, "trades": len(t),
        "win_rate": sum(x.net_pnl > 0 for x in t) / len(t) if t else None, "profit_factor": win / loss if loss else None,
        "drawdown": e.acct.portfolio().drawdown, "open_positions": len(e.m.positions), "exposure": e.risk_view()["exposure"]}


@api.get("/positions")
async def positions(e: Engine = Depends(ready)):
    return e.positions_view()


@api.get("/account/history")
async def account_history(e: Engine = Depends(ready), hours: int = Query(24, ge=1, le=24 * 400)):
    """Recorded account values, one point every five minutes, thinned to at most 200."""
    q = select(PerformanceMetric).where(PerformanceMetric.mode == e.broker.name, PerformanceMetric.ts >= datetime.now(UTC) - timedelta(hours=hours))
    r = await e.db.rows(q.order_by(PerformanceMetric.ts))
    keys = ("balance", "equity", "available", "unrealised", "daily_pnl", "used_margin", "gross_x", "open_risk")
    return {"hours": hours, "points": [{"ts": ms(x.ts)} | {k: x.data.get(k) for k in keys} for x in r[::-1][::max(1, -(-len(r) // 200))][::-1]]}


@api.get("/positions/{symbol}/history")
async def position_history(symbol: str, e: Engine = Depends(ready)):
    """Orders, fills and entry decision of the open position."""
    r = e.m.rows.get(symbol)
    if r is None:
        raise HTTPException(404, "no managed position in this symbol")
    # The journal stores fills when a position closes, so an open one is read from the exchange.
    fills = [{"id": f.exec_id, "ts": datetime.fromtimestamp(f.ts / 1000, UTC).isoformat(), "side": f.side, "kind": f.kind, "qty": f.qty,
              "price": f.price, "fee": f.fee} for f in await e.broker.fills(symbol, ms(r.opened_at) - 5000)]
    return {"symbol": symbol, "opened_at": r.opened_at.isoformat(), "planned_entry": r.planned_entry, "initial_stop": r.initial_stop,
            "initial_risk": r.initial_risk, "reasons": r.plan.get("reasons"), "ai": r.plan.get("ai"), "components": r.plan.get("components"),
            "orders": [row(x) for x in await e.db.rows(select(OrderRow).where(OrderRow.position_id == r.id).order_by(OrderRow.id))],
            "fills": fills}


@api.get("/orders")
async def orders(e: Engine = Depends(ready), limit: int = Query(100, ge=1, le=1000), active: bool = False):
    q = select(OrderRow).order_by(OrderRow.id.desc()).limit(limit)
    if active:
        q = q.where(OrderRow.status.in_(["New", "PartiallyFilled", "Untriggered", "SUBMITTING"]))
    return [row(x) for x in await e.db.rows(q)]


@api.get("/trades")
async def trades(e: Engine = Depends(eng), limit: int = Query(100, ge=1, le=2000), symbol: str | None = None):
    q = select(Trade).order_by(Trade.closed_at.desc()).limit(limit)
    return [row(x) for x in await e.db.rows(q.where(Trade.symbol == symbol) if symbol else q)]


@api.get("/trades/{trade_id}")
async def trade(trade_id: int, e: Engine = Depends(eng)):
    t = await e.db.rows(select(Trade).where(Trade.id == trade_id))
    if not t:
        raise HTTPException(404, "unknown trade")
    pid = t[0].position_id
    pos = await e.db.rows(select(PositionRow).where(PositionRow.id == pid))
    return row(t[0]) | {
        "position": row(pos[0]) if pos else None,
        "reviews": [row(x) for x in await e.db.rows(select(TradeReview).where(TradeReview.trade_id == trade_id))],
        "orders": [row(x) for x in await e.db.rows(select(OrderRow).where(OrderRow.position_id == pid))],
        "fills": [row(x) for x in await e.db.rows(select(OrderFill).where(OrderFill.position_id == pid).order_by(OrderFill.ts))]}


def as_bt(t: Trade) -> dict:
    return {"net_pnl": t.net_pnl, "r": t.r_multiple, "fees": t.fees, "funding": t.funding, "symbol": t.symbol, "side": t.side,
            "strategy": t.strategy, "regime": t.regime, "exit_reason": t.exit_reason}


def ms(t: datetime) -> int:
    return int((t if t.tzinfo else t.replace(tzinfo=UTC)).timestamp() * 1000)


def pnl_table(ts: list[Trade]) -> dict:
    """Net PnL of closed trades per UTC day, ISO week and month."""
    out: dict[str, dict[str, dict]] = {"day": {}, "week": {}, "month": {}}
    for t in ts:
        d = datetime.fromtimestamp(ms(t.closed_at) / 1000, UTC)
        iso = d.isocalendar()
        for k, key in (("day", f"{d:%Y-%m-%d}"), ("week", f"{iso.year}-W{iso.week:02d}"), ("month", f"{d:%Y-%m}")):
            x = out[k].setdefault(key, {"period": key, "pnl": 0.0, "trades": 0})
            x["pnl"], x["trades"] = x["pnl"] + t.net_pnl, x["trades"] + 1
    return {k: list(v.values()) for k, v in out.items()}


@api.get("/performance")
async def performance(e: Engine = Depends(ready), days: int = Query(90, ge=0, le=400)):
    """Closed trades and recorded equity of the last `days` days; 0 means everything."""
    now = datetime.now(UTC)
    since = now - timedelta(days=days) if days else datetime(2000, 1, 1, tzinfo=UTC)
    everything = await e.db.rows(select(Trade).where(Trade.mode == e.broker.name).order_by(Trade.closed_at))
    ts = [t for t in everything if ms(t.closed_at) >= since.timestamp() * 1000]
    before = [t for t in everything if days and (since - timedelta(days=days)).timestamp() * 1000 <= ms(t.closed_at) < since.timestamp() * 1000]
    eq = await e.db.rows(select(PerformanceMetric).where(PerformanceMetric.mode == e.broker.name, PerformanceMetric.ts >= since)
                         .order_by(PerformanceMetric.ts))
    curve = [(ms(x.ts), x.equity) for x in eq]
    step = max(1, len(curve) // 1500)
    # Older results exist: the period starts from the equity recorded at its beginning, not from the first deposit.
    older = days and curve and await e.db.rows(select(PerformanceMetric.id).where(
        PerformanceMetric.mode == e.broker.name, PerformanceMetric.ts < since).limit(1))
    start = curve[0][1] if older else e.s.risk.starting_balance
    prev = summarise([as_bt(t) for t in before], None, start) if before else None
    return {"source": e.broker.name, "days": days, "metrics": summarise([as_bt(t) for t in ts], curve, start), "equity": curve[::step],
            "equity_days": len({t // 86_400_000 for t, _ in curve}), "pnl": pnl_table(ts),
            "previous": prev and {k: prev.get(k) for k in ("trades", "net_pnl", "win_rate", "profit_factor", "avg_r")}} | await pnl_periods(e)


# ---- market -------------------------------------------------------------------------------------------------
@api.get("/market/universe")
async def universe(e: Engine = Depends(ready)):
    return {"lists": e.lists(), "eligible": e.universe.eligible, "rejected": e.universe.rejected, "ticker_ts": e.ticker_ts}


@api.get("/market/logos")
async def logos(request: Request, e: Engine = Depends(ready)):
    """Coin logos as data URLs, for display only. `complete` is false while they are still being fetched."""
    if e.logos is None:
        return {"complete": True, "logos": {}}
    head = {"ETag": e.logos.etag, "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match", "").removeprefix("W/") == e.logos.etag:
        return Response(status_code=304, headers=head)
    return JSONResponse({"complete": e.logos.complete, "logos": e.logos.data}, headers=head)


@api.get("/market/scanner")
async def scanner(e: Engine = Depends(ready)):
    return {"progress": e.progress, "base_tf": e.s.base_tf, "rows": [r for x in e.universe.specs if (r := e.market_row(x))]}


@api.get("/market/opportunities")
async def opportunities(e: Engine = Depends(ready)):
    return [x.as_dict() for x in e.setups]


@api.get("/market/regime")
async def regime(e: Engine = Depends(ready)):
    n: dict[str, int] = {}
    trend = {"up": 0, "down": 0, "flat": 0}
    for x in e.universe.eligible:
        a = e.analysis.get(x, {})
        if a.get("regime"):
            n[a["regime"]] = n.get(a["regime"], 0) + 1
            trend["up" if a["trend"] > 0 else "down" if a["trend"] < 0 else "flat"] += 1
    return {"btc": e.btc, "distribution": n, "breadth": trend, "clusters": e.clusters}


@api.get("/market/correlation")
async def correlation(symbols: str, e: Engine = Depends(ready)):
    s = [x for x in symbols.split(",") if x in e.universe.specs][:30]
    return {"symbols": s, "matrix": [[1 if a == b else e.corr.get(a, b) for b in s] for a in s]}


def known(symbol: str, e: Engine) -> None:
    if symbol not in e.universe.specs:
        raise HTTPException(404, "unknown symbol")


@api.get("/market/{symbol}")
async def market(symbol: str, e: Engine = Depends(ready)):
    known(symbol, e)
    t, sp = e.tickers.get(symbol), e.universe.specs[symbol]
    book = e.books[symbol].metrics() if symbol in e.books else None
    return {"row": e.market_row(symbol), "analysis": e.analysis.get(symbol), "ticker": vars(t) if t else None,
            "spec": {"tick": str(sp.tick), "qty_step": str(sp.qty_step), "max_leverage": sp.max_leverage, "status": sp.status},
            "ineligible": e.universe.rejected.get(symbol), "book": book,
            "setups": [x.as_dict() for x in e.setups if x.symbol == symbol],
            "position": next((p for p in e.positions_view() if p["symbol"] == symbol), None),
            "liquidations": [q for q in e.liqs if q["symbol"] == symbol]}


@api.get("/market/{symbol}/book")
async def book(symbol: str, e: Engine = Depends(ready)):
    """Visible order book for display: up to 50 levels a side as [price, quantity]. Null until a fresh one has arrived."""
    known(symbol, e)
    b = await e.view_book(symbol)
    if b is None or not b.valid or time.time() - b.ts > 15:
        return {"symbol": symbol, "ts": None, "bids": [], "asks": []}
    return {"symbol": symbol, "ts": b.ts, "bids": sorted(b.bids.items(), reverse=True)[:50], "asks": sorted(b.asks.items())[:50]}


@api.get("/market/{symbol}/liquidations")
async def liquidations(symbol: str, e: Engine = Depends(ready)):
    """Estimated liquidation levels over time and the liquidations Bybit reported while the bot ran. For display only."""
    known(symbol, e)
    t = e.tickers.get(symbol)
    if t is None or t.last <= 0:
        raise HTTPException(404, "no price for this market")
    return await e.liq_view.view(symbol, t.last, t.oi)


def indicators(r: np.ndarray) -> dict:
    """The same functions the strategies use, so the chart cannot disagree with the engine."""
    t, _, h, lo, c, v = r[:, :6].T
    line, signal = macd(c)
    return {k: x.tolist() for k, x in {"ema20": ema(c, 20), "ema50": ema(c, 50), "vwap": session_vwap(t, h, lo, c, v), "atr": atr(h, lo, c),
                                       "rsi": rsi(c), "macd": line, "macd_signal": signal, "macd_hist": line - signal}.items()}


@api.get("/market/{symbol}/candles")
async def candles(symbol: str, req: Request, e: Engine = Depends(ready), tf: str = "60", limit: int = Query(500, ge=50, le=1000),
                  end: int | None = Query(None, ge=0)):
    known(symbol, e)
    if tf not in TF_MS:
        raise HTTPException(422, f"tf must be one of {list(TF_MS)}")
    cache, key = req.app.state.candles, (symbol, tf, limit, end)
    if key not in cache or time.time() - cache[key][0] > 3:
        try:
            raw = await e.rest.klines(symbol, tf, limit, end=end)
            rows, src = np.array([[float(x) for x in k] for k in raw]), "exchange"
            closed = len(parse_klines(raw, tf, e.rest.now_ms()))
        except (BybitError, TransportError, ValueError) as x:
            rows = e.store.get(symbol, tf).rows[-limit:].copy() if tf in (*e.tfs, "1") and end is None else np.empty((0, 7))
            src, closed = "cache", len(rows)
            if not len(rows):
                raise HTTPException(502, "candles are unavailable") from x
        if len(cache) > 200:
            cache.clear()
        cache[key] = (time.time(), {
            "symbol": symbol, "tf": tf, "source": src, "last_closed": closed == len(rows), "candles": rows.tolist(),
            "indicators": indicators(rows)})
    return cache[key][1]


# ---- AI, risk, strategies -------------------------------------------------------------------------------------
@api.get("/ai/analyses")
async def analyses(e: Engine = Depends(eng), limit: int = Query(50, ge=1, le=500), symbol: str | None = None):
    q = select(AiAnalysis).order_by(AiAnalysis.id.desc()).limit(limit)
    a = await e.db.rows(q.where(AiAnalysis.symbol == symbol) if symbol else q)
    reports: dict[int, dict] = {}
    for r in await e.db.rows(select(AgentAnalysis).where(AgentAnalysis.analysis_id.in_([x.id for x in a]))):
        reports.setdefault(r.analysis_id, {})[r.agent] = r.data
    return [row(x) | {"reports": reports.get(x.id, {})} for x in a]


@api.get("/ai/agents")
async def agents(e: Engine = Depends(eng)):
    n: dict[str, dict] = {k: {"id": k, "name": v[0], "focus": v[1], "analyses": 0, "stances": {}} for k, v in ANALYSTS.items()}
    async with e.db.session() as s:
        for a, st, c in await s.execute(select(AgentAnalysis.agent, AgentAnalysis.stance, func.count()).group_by(AgentAnalysis.agent, AgentAnalysis.stance)):
            if a in n:
                n[a]["analyses"] += c
                n[a]["stances"][st] = c
        dec = {k: c for k, c in await s.execute(select(AiAnalysis.decision, func.count()).where(AiAnalysis.status == "ok").group_by(AiAnalysis.decision))}
    return {"status": e.ai.status(), "analysts": list(n.values()), "decisions": dec}


@api.get("/ai/scorecard")
async def scorecard(e: Engine = Depends(ready)):
    """What became of the signals, traded or not. Results are in R and simulated with the rules of the backtest."""
    return await e.shadow.view()


@api.get("/risk/status")
async def risk(e: Engine = Depends(eng)):
    ev = await e.db.rows(select(RiskEvent).order_by(RiskEvent.id.desc()).limit(50))
    return e.risk_view() | {"events": [row(x) for x in ev]}


@api.get("/strategies")
async def strategies(e: Engine = Depends(eng)):
    """Library plus results by source. Backtest, paper and demo results are never merged."""
    res: dict[str, dict] = {}
    all_t = await e.db.rows(select(Trade))
    for mode in ("paper", "demo"):
        t = [as_bt(x) for x in all_t if x.mode == mode]
        res[mode] = summarise(t, None, e.s.risk.starting_balance) if t else {"trades": 0}
    bt = await e.db.rows(select(BacktestRun).where(BacktestRun.kind == "walk_forward", BacktestRun.status == "DONE")
                         .order_by(BacktestRun.id.desc()).limit(1))
    if bt:
        r = await e.db.rows(select(BacktestResult).where(BacktestResult.run_id == bt[0].id, BacktestResult.segment == "out_of_sample"))
        res["backtest"] = (r[0].metrics if r else {"trades": 0}) | {"run_id": bt[0].id, "name": bt[0].name}
    v = await e.db.rows(select(StrategyVersion).order_by(StrategyVersion.id))
    sig: dict[str, int] = {}
    async with e.db.session() as s:
        for n, c in await s.execute(select(StrategySignal.strategy, func.count()).group_by(StrategySignal.strategy)):
            sig[n] = c
    return {"strategies": [{"name": n, "description": st.description, "params": st.params, "order": st.order,
                            "enabled": n in e.s.enabled_strategies, "signals": sig.get(n, 0),
                            "versions": [row(x) for x in v if x.strategy == n],
                            "results": {k: (m.get("by_strategy") or {}).get(n) for k, m in res.items()}} for n, st in LIBRARY.items()],
            "totals": res, "simulator": e.s.is_simulator}


# ---- backtests ----------------------------------------------------------------------------------------------------
@api.get("/backtests")
async def backtests(e: Engine = Depends(eng), limit: int = Query(30, ge=1, le=200)):
    runs = await e.db.rows(select(BacktestRun).order_by(BacktestRun.id.desc()).limit(limit))
    out: dict[int, dict] = {}
    for r in await e.db.rows(select(BacktestResult).where(BacktestResult.run_id.in_([x.id for x in runs]))):
        out.setdefault(r.run_id, {})[r.segment] = {k: v for k, v in r.metrics.items() if k not in ("equity", "trade_list")}
    return [row(x) | {"results": out.get(x.id, {})} for x in runs]


@api.get("/backtests/{run_id}")
async def backtest(run_id: int, e: Engine = Depends(eng)):
    runs = await e.db.rows(select(BacktestRun).where(BacktestRun.id == run_id))
    if not runs:
        raise HTTPException(404, "unknown run")
    res = await e.db.rows(select(BacktestResult).where(BacktestResult.run_id == run_id))
    return row(runs[0]) | {"results": {r.segment: r.metrics for r in res}}


@api.post("/backtests", dependencies=[Depends(operator)], status_code=202)
async def new_backtest(b: NewBacktest, req: Request, e: Engine = Depends(eng)):
    """Runs in its own low-priority process, so a study can never slow trading down."""
    if set(b.strategies) - set(LIBRARY) or b.end <= b.start:
        raise HTTPException(422, "unknown strategy or empty period")
    p = req.app.state.backtest
    if p and p.returncode is None:
        raise HTTPException(409, "a backtest is already running")
    r = await e.db.add(BacktestRun(name=f"{b.kind} {b.start}..{b.end}", kind=b.kind, status="RUNNING", config=b.model_dump(mode="json")))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("BYBIT_API", "ANTHROPIC", "DASHBOARD", "VIEWER", "SESSION"))}
    env["DATABASE_URL"] = e.s.database_url
    p = req.app.state.backtest = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "app.cli", "run-backtest", str(r.id), env=env, preexec_fn=lambda: os.nice(10))
    e._spawn(p.wait())
    return row(r)


# ---- live events -------------------------------------------------------------------------------------------------------
@public.websocket("/ws")
async def ws(sock: WebSocket):
    a: Auth = sock.app.state.auth
    e: Engine = sock.app.state.engine
    d = a.read(sock.cookies.get(COOKIE))
    if d is None or not a.origin_ok(sock):
        await sock.close(4401)
        return
    await sock.accept()
    q: asyncio.Queue = asyncio.Queue(500)
    e.subscribers.add(q)

    async def reader() -> None:
        while True:
            await sock.receive_text()  # clients only listen; receiving notices a disconnect
    rd = asyncio.create_task(reader())

    async def send(m: dict) -> None:
        await asyncio.wait_for(sock.send_json(jsonable_encoder(clean(m))), 10)
    try:
        await send(e.envelope({"type": "hello", "status": e.status(), "events": list(e.events)[-150:],
                    "setups": [x.as_dict() for x in e.setups], "positions": e.positions_view(), "account": e.account_view()}))
        while not rd.done() and q in e.subscribers and a.read(sock.cookies.get(COOKIE)):
            try:
                await send(await asyncio.wait_for(q.get(), 15))
            except TimeoutError:
                continue
    except (WebSocketDisconnect, RuntimeError, TimeoutError):
        pass
    finally:
        e.subscribers.discard(q)
        rd.cancel()
        try:
            await sock.close()
        except RuntimeError:
            pass


def create_app(s: Settings, engine: Engine | None = None) -> FastAPI:
    if not s.dashboard_password.get_secret_value():
        raise RuntimeError("DASHBOARD_PASSWORD is not set: refusing to expose trading controls without a login")

    @asynccontextmanager
    async def life(app: FastAPI):
        await app.state.engine.start()
        yield
        p = app.state.backtest
        if p and p.returncode is None:
            p.terminate()
        await app.state.engine.stop()

    app = FastAPI(title="Bybit Demo Command Center", version="1.0.0", lifespan=life, default_response_class=SafeJSON,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine, app.state.auth, app.state.candles, app.state.backtest = engine or Engine(s), Auth(s), {}, None

    @app.exception_handler(Exception)
    async def crash(_: Request, x: Exception):
        log.exception("unhandled error", exc_info=x)
        return JSONResponse({"detail": "internal error"}, 500)

    @app.exception_handler(TransportError)
    @app.exception_handler(BybitError)
    async def upstream(_: Request, x: Exception):
        return JSONResponse({"detail": f"exchange error: {x}"[:300]}, 502)

    @app.middleware("http")
    async def headers(req: Request, nxt):
        r = await nxt(req)
        r.headers["Cache-Control"] = "no-store"
        r.headers["X-Content-Type-Options"] = "nosniff"
        return r
    app.include_router(public)
    app.include_router(api)
    return app
