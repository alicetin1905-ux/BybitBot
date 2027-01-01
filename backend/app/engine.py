"""Orchestrator: owns all state and background tasks. Independent of the API and the dashboard."""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections import Counter, deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from sqlalchemy import select

from app.account import Account
from app.ai.agents import AiDesk, Verdict
from app.ai.provider import make_provider
from app.config import Settings
from app.db import (
    AgentAnalysis,
    AiAnalysis,
    BacktestResult,
    BacktestRun,
    Database,
    MarketInstrument,
    MarketRegime,
    MarketSnapshot,
    OpportunityScore,
    PerformanceMetric,
    PositionRow,
    RiskEvent,
    StrategySignal,
    StrategyVersion,
    SystemEvent,
    Trade,
    TradeReview,
)
from app.exchange.guard import DemoReport, verify_demo
from app.exchange.rest import BybitError, BybitRest, GeoBlockedError, TransportError
from app.exchange.ws import PublicStreams, Stream, private_stream
from app.execution.broker import BybitBroker, PaperBroker
from app.execution.manager import Plan, TradeManager
from app.market.candles import TF_MS, CandleStore, parse_klines
from app.market.liquidations import Liquidations
from app.market.liquidity import Book
from app.market.logos import Logos
from app.market.universe import Ticker, Universe, fmt
from app.notify import Notifier
from app.quant.correlation import Correlation, rank01
from app.quant.features import HTF, REGIMES, Frame, history_needed
from app.quant.scoring import Context, score
from app.quant.strategies import LIBRARY, VERSION, Signal, scan
from app.risk.engine import Candidate, Costs, economics, evaluate, exposure, risk_state
from app.risk.kill import KillSwitches
from app.shadow import Shadow

log = logging.getLogger("engine")
# Everything except the scan progress, which would flood the table.
PERSIST_EVENTS = {"order_submitted", "order_filled", "order_rejected", "order_unknown", "position_closed", "entry_failed",
                  "target_hit", "stop_moved", "system", "control", "universe", "kill", "opportunity", "scan",
                  "ai_decision", "risk_check", "order_confirmed", "trading_halted", "trading_unblocked", "stream_reconnected",
                  "security"}
ALERT = {"position_closed", "order_filled", "kill", "risk"}


def shipped_research() -> list[dict]:
    f = Path(__file__).resolve().parent.parent / "research" / "results.json"
    return json.loads(f.read_text()) if f.exists() else []


@dataclass
class Setup:
    """A ranked opportunity from the latest scan."""
    symbol: str
    signal: Signal
    score: float
    components: dict
    net_rr: float
    cost_bps: float
    bar: int
    frame: Frame
    status: str = "valid"
    detail: str = ""
    signal_id: int | None = None
    verdict: Verdict | None = None
    decision: dict | None = None
    ts: float = field(default_factory=time.time)

    def as_dict(self) -> dict:
        g = self.signal
        return {"symbol": self.symbol, "side": g.side, "strategy": g.strategy, "regime": g.regime, "entry": g.entry,
                "stop": g.stop, "order": g.order, "reasons": g.reasons, "score": self.score, "components": self.components,
                "net_rr": round(self.net_rr, 2), "cost_bps": round(self.cost_bps, 1), "bar": self.bar, "status": self.status,
                "detail": self.detail, "ts": self.ts, "ai": self.verdict.as_dict() if self.verdict else None,
                "targets": (self.decision or {}).get("targets") or None, "decision": self.decision}


class Engine:
    def __init__(self, s: Settings, db: Database | None = None, rest: BybitRest | None = None):
        self.s = s
        self.db = db or Database(s.database_url)
        self.rest = rest or BybitRest(s)
        self.kill = KillSwitches(self._kill_changed)
        self.universe, self.tickers = Universe(), {}
        self.tfs = (s.base_tf, *HTF[s.base_tf])
        self.need = history_needed(s.base_tf)
        self.store = CandleStore(self.tfs, s.history_bars)
        self.books: dict[str, Book] = {}  # only markets under decision or held; decisions read nothing else
        self.feed: dict[str, Book] = {}  # every subscribed book, also those only shown in the dashboard
        self.focused: set[str] = set()
        self.watched: dict[str, float] = {}  # market shown in a dashboard -> last request
        self.liqs: deque[dict] = deque(maxlen=200)
        self.oi_hist: dict[str, deque] = {}
        self.corr = Correlation()
        self.clusters: dict[str, int] = {}
        self.ai = AiDesk(s, make_provider(s))
        self.broker: BybitBroker | PaperBroker | None = None
        self.m: TradeManager | None = None
        self.acct: Account | None = None
        self.public: PublicStreams | None = None
        self.private: Stream | None = None
        self.report = DemoReport()
        # Operator intent: STOPPED | RUNNING | PAUSED
        self.mode = "STOPPED"
        self.phase = "STARTING"
        self.phase_symbol = ""
        self.ready = False
        self.startup_error = ""
        self.analysis: dict[str, dict] = {}
        self.setups: list[Setup] = []
        self.progress: dict[str, Any] = {"running": False, "total": 0, "analysed": 0, "rejected": 0, "setups": 0, "started": None,
                                         "finished": None, "duration_s": None}
        self.btc: dict = {}
        self.events: deque[dict] = deque(maxlen=400)
        self.subscribers: set[asyncio.Queue] = set()
        self.dirty: set[str] = set()
        self.tasks: dict[str, asyncio.Task] = {}
        self.logos = Logos(s.logo_folder, lambda: self.universe.eligible) if s.coin_logos else None
        self.liq_view = Liquidations(self.db, BybitRest(s))
        self.shadow = Shadow(s, self.db, self.store, self.rest.now_ms)  # measures afterwards, decides nothing
        self.notify = Notifier(s, self.db)
        self.liq_streams: PublicStreams | None = None  # separate connections, for display only
        self.task_errors: dict[str, dict] = {}
        self.ticker_ts = 0.0
        self.started = time.time()
        self.bar_event = asyncio.Event()
        self.wake = asyncio.Event()
        self._bg: set[asyncio.Task] = set()
        self._paper_dirty: dict | None = None
        self._push_n = 0
        self.boot = uuid.uuid4().hex[:8]  # changes with every process, so that clients notice a restart
        self.seq = 0
        self._event_n = 0
        self._reconnects = 0
        self.sync_ts = 0.0
        self.hold_until = 0.0
        self.retry: dict[tuple[str, str], tuple[int, float]] = {}  # failed repairs: (attempts, not before)

    # ---- events ------------------------------------------------------------------------------------
    async def emit(self, kind: str, message: str, data: dict | None = None, level: str = "info") -> None:
        self._event_n += 1
        ev = {"id": f"{self.boot}-{self._event_n}", "ts": time.time(), "kind": kind, "level": level, "message": message, "data": data or {}}
        self.events.append(ev)
        self.publish({"type": "event", "event": ev})
        log.log(logging.WARNING if level in ("warning", "error") else logging.INFO, "%s: %s", kind, message)
        if kind in PERSIST_EVENTS:
            try:
                await self.db.add(SystemEvent(kind=kind, level=level, message=message[:2000],
                                              data={**(data or {}), "event_id": ev["id"]}))
            except Exception:
                log.exception("event could not be stored")
        if kind in ALERT:
            self._spawn(self._alert(f"[{self.s.environment}] {message}"))
        if self.notify.on:
            self._spawn(self.notify.event(kind, data or {}, level))

    def envelope(self, msg: dict) -> dict:
        return {**msg, "seq": self.seq, "ts": time.time(), "boot": self.boot}

    def publish(self, msg: dict) -> None:
        self.seq += 1
        msg = self.envelope(msg)
        for q in list(self.subscribers):
            if q.full():  # a slow dashboard must never hold the engine back
                self.subscribers.discard(q)  # its socket notices and closes, the client then reconnects
                continue
            q.put_nowait(msg)

    def _spawn(self, coro) -> None:
        t = asyncio.create_task(coro)
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def _alert(self, text: str) -> None:
        url = self.s.alert_webhook_url.get_secret_value()
        if not url:
            return
        try:
            async with httpx.AsyncClient(timeout=10) as c:
                await c.post(url, json={"text": text, "content": text})
        except httpx.HTTPError as e:
            log.warning("alert failed: %s", type(e).__name__)

    async def _kill_changed(self, kind: str, message: str, active: bool) -> None:
        await self.db.set_config("kill_switches", self.kill.dump())
        await self.db.add(RiskEvent(kind=kind, severity="critical" if active else "info", message=message, data={"active": active}))
        await self.emit("kill", f"{'TRIPPED' if active else 'cleared'}: {kind} - {message}", {"switch": kind, "active": active},
                        "warning" if active else "info")
        if active and len(self.kill.active) == 1:
            await self.emit("trading_halted", f"new entries are blocked: {message}", {"switch": kind}, "warning")
        elif not active and not self.kill.blocked:
            await self.emit("trading_unblocked", "no kill switch is active", {"mode": self.mode})

    def set_phase(self, phase: str, symbol: str = "", hold_s: float = 0) -> None:
        """`hold_s` keeps a short-lived state readable: only another activity may replace it earlier."""
        self.hold_until = time.time() + hold_s
        if (phase, symbol) != (self.phase, self.phase_symbol):
            self.phase, self.phase_symbol = phase, symbol
            self.publish({"type": "phase", "phase": phase, "symbol": symbol})

    # ---- lifecycle -----------------------------------------------------------------------------------
    async def start(self) -> None:
        """Start and keep retrying in the background, so that the API can report what is wrong."""
        try:
            await self.notify.load()
        except Exception:
            log.exception("notification settings could not be read")  # the start-up below reports a broken database
        self.tasks["notify"] = asyncio.create_task(self.notify.run())
        self.tasks["startup"] = asyncio.create_task(self._startup())

    async def _startup(self) -> None:
        delay = 5
        while True:
            try:
                await self._boot()
                return
            except asyncio.CancelledError:
                raise
            except GeoBlockedError as e:
                self.startup_error, delay = str(e), 300
            except (TransportError, BybitError) as e:
                self.startup_error = str(e)
            except Exception as e:
                log.exception("startup failed")
                self.startup_error = f"{type(e).__name__}: {e}"
            self.set_phase("ERROR")
            await self.emit("system", f"startup failed: {self.startup_error}", level="error")
            await asyncio.sleep(delay)
            delay = min(delay * 2, 300)

    async def _boot(self) -> None:
        self.set_phase("STARTING")
        if not await self.db.ping():
            raise RuntimeError("database unavailable")
        kind = "simulator" if self.s.is_simulator else "real"
        seen = (await self.db.get_config("exchange_kind") or {}).get("kind")
        if seen not in (None, kind):  # never mix simulated and real history
            raise RuntimeError(f"this database belongs to a {seen} environment; use a separate DATABASE_URL")
        await self.db.set_config("exchange_kind", {"kind": kind})
        self.kill.load(await self.db.get_config("kill_switches") or {})
        for n, st in LIBRARY.items():
            known = await self.db.rows(select(StrategyVersion).where(StrategyVersion.strategy == n, StrategyVersion.version == VERSION))
            if not known:
                await self.db.add(StrategyVersion(strategy=n, version=VERSION, params=st.params, status="demo"))
        await self._seed_research()
        await self.rest.sync_time()
        if self.s.trading_mode == "demo":
            self.report = await verify_demo(self.rest, self.s)
        await self.refresh_tickers()
        await self.refresh_universe()
        self._make_broker(await self.db.get_config("paper_state"))
        await self.acct.load()
        await self.m.load()
        self.public = PublicStreams(self.s, self.on_public, self.on_reconnect)
        await self.public.set_bulk([f"kline.1.{x}" for x in self.watch()])
        await self.backfill(self.watch())
        if self.liq_streams is None:
            self.liq_streams = PublicStreams(self.s, self.liq_view.on_message, self._nothing)
        await self.liq_streams.set_bulk([f"allLiquidation.{x}" for x in self.universe.eligible])
        if self.can_trade:
            await self.broker.prepare()
            await self.m.sync()
            await self.acct.update()
        self.startup_error, self.ready = "", True
        if self.report.ok and self.s.trading_mode == "demo" and "private" not in self.tasks:
            self.private = private_stream(self.s, lambda _m: self.wake.set(), self.rest.now_ms)
            self.tasks["private"] = asyncio.create_task(self.private.run())
        for name, fn, every in (("tickers", self.ticker_job, self.s.ticker_interval_s), ("manage", self.manage_job, 3),
                                ("risk", self.risk_job, 5), ("repair", self.repair_job, 10),
                                ("universe", self.universe_job, self.s.universe_interval_s), ("persist", self.persist_job, 300),
                                ("push", self.push_job, 1), ("retention", self.retention_job, 86_400)):
            self.tasks[name] = asyncio.create_task(self._forever(name, fn, every))
        self.tasks["scan"] = asyncio.create_task(self._scan_loop())
        self.tasks["liquidations"] = asyncio.create_task(self.liq_view.run())
        self.tasks["shadow"] = asyncio.create_task(self.shadow.run())
        if self.logos:
            self.tasks["logos"] = asyncio.create_task(self.logos.run())
        prev = (await self.db.get_config("mode") or {}).get("mode", "STOPPED")
        self.mode = prev if prev != "RUNNING" or (self.s.auto_resume and self.can_trade) else "PAUSED"
        self.set_phase("IDLE")
        await self.emit("system", f"engine ready: {len(self.universe.eligible)} eligible of {len(self.universe.specs)} "
                                  f"instruments, mode {self.mode}", {"environment": self.s.environment})

    async def _seed_research(self) -> None:
        """Load the studies that ship with the code, so the dashboard shows the evidence from the first start."""
        if await self.db.rows(select(BacktestRun).limit(1)):
            return
        for x in shipped_research():
            r = await self.db.add(BacktestRun(name=x["name"], kind=x["kind"], status="DONE", config=x["config"],
                                              ts=datetime.fromisoformat(x["ts"]).replace(tzinfo=UTC)))
            for seg, m in x["results"].items():
                await self.db.add(BacktestResult(run_id=r.id, segment=seg, metrics=m))

    def _make_broker(self, paper_state: dict | None) -> None:
        if self.s.trading_mode == "demo":
            self.broker = BybitBroker(self.rest)
        else:
            def save(st: dict) -> None:
                self._paper_dirty = st
            self.broker = PaperBroker(self.tickers.get, self.universe_spec, self.s.risk.starting_balance, self.s.taker_fee,
                                      self.s.maker_fee, self.s.slippage_bps, save, paper_state)
        self.m = TradeManager(self.s, self.db, self.broker, self.kill, self.universe_spec, self.tickers.get, self.emit)
        self.m.on_closed = self.trade_closed
        self.acct = Account(self.s, self.db, self.m)

    def universe_spec(self, sym: str):
        return self.universe.specs.get(sym)

    @property
    def can_trade(self) -> bool:
        """Demo mode requires a verified demo account; paper mode never touches an account."""
        return self.broker is not None and (self.s.trading_mode == "paper" or self.report.ok)

    async def _forever(self, name: str, fn: Callable[[], Awaitable[None]], every: float) -> None:
        while True:
            try:
                if name == "manage":
                    try:
                        await asyncio.wait_for(self.wake.wait(), every)
                    except TimeoutError:
                        pass
                    self.wake.clear()
                await fn()
                self.task_errors.pop(name, None)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                n = self.task_errors.get(name, {}).get("count", 0) + 1
                self.task_errors[name] = {"error": f"{type(e).__name__}: {e}"[:300], "count": n, "ts": time.time()}
                (log.warning if isinstance(e, (TransportError, BybitError)) else log.exception)("%s job failed: %s", name, e)
                if name == "manage" and n >= 5:
                    await self.kill.trip("reconciliation", f"positions could not be reconciled {n} times: {e}")
            if name != "manage":
                await asyncio.sleep(every)
            elif name in self.task_errors:
                await asyncio.sleep(2)

    async def _nothing(self) -> None:
        """A reconnected display stream needs no repair."""

    async def stop(self) -> None:
        """Graceful shutdown. Open positions keep their exchange-side stops and targets."""
        for t in [*self.tasks.values(), *self._bg]:
            t.cancel()
        await asyncio.gather(*self.tasks.values(), *self._bg, return_exceptions=True)
        if self.public:
            await self.public.close()
        if self.liq_streams:
            await self.liq_streams.close()
        try:
            await self.liq_view.flush()
        except Exception:
            log.exception("liquidations could not be stored")
        await self.liq_view.rest.close()
        await self._save_paper()
        await self.rest.close()
        await self.db.close()

    # ---- market data -----------------------------------------------------------------------------------
    def watch(self) -> list[str]:
        """Eligible symbols plus anything we hold, plus BTC as reference."""
        held = list(self.m.rows) if self.m else []
        extra = [x for x in ["BTCUSDT", *held] if x in self.universe.specs]
        return list(dict.fromkeys([*extra, *self.universe.eligible]))

    async def refresh_tickers(self) -> None:
        now = time.time()
        for d in await self.rest.tickers():
            t = Ticker.parse(d, now)
            self.tickers[t.symbol] = t
        self.ticker_ts = now
        for sym, t in self.tickers.items():
            if t.oi_value > 0:
                h = self.oi_hist.setdefault(sym, deque(maxlen=60))
                if not h or now - h[-1][0] >= 300:
                    h.append((now, t.oi))

    async def ticker_job(self) -> None:
        await self.refresh_tickers()
        if isinstance(self.broker, PaperBroker):
            for sym in {*self.broker.pos, *(o.symbol for o in self.broker.orders.values() if not o.done)}:
                if self.broker.on_tick(sym):
                    self.wake.set()
            await self._save_paper()

    async def _save_paper(self) -> None:
        if self._paper_dirty is not None:
            st, self._paper_dirty = self._paper_dirty, None
            await self.db.set_config("paper_state", st)

    async def refresh_universe(self) -> None:
        raw = await self.rest.instruments()
        diff = self.universe.update(raw, self.tickers, self.s, self.rest.now_ms())
        async with self.db.session() as ses:
            known = {r.symbol: r for r in (await ses.scalars(select(MarketInstrument))).all()}
            for sym, sp in self.universe.specs.items():
                spec = {"tick": fmt(sp.tick), "qty_step": fmt(sp.qty_step), "min_qty": fmt(sp.min_qty),
                        "min_notional": fmt(sp.min_notional), "max_leverage": sp.max_leverage, "launch_ms": sp.launch_ms}
                r = known.get(sym)
                if r is None:
                    ses.add(MarketInstrument(symbol=sym, status=sp.status, spec=spec))
                elif r.status != sp.status or r.spec != spec:
                    r.status, r.spec = sp.status, spec
            for sym, r in known.items():
                if sym not in self.universe.specs and r.status != "Removed":
                    r.status = "Removed"
            await ses.commit()
        for kind, syms in diff.items():
            if syms:
                await self.emit("universe", f"{kind}: {', '.join(syms[:12])}{'…' if len(syms) > 12 else ''}", {kind: syms})
        for sym in diff["removed"]:
            self.store.drop(sym)
            self.analysis.pop(sym, None)

    async def universe_job(self) -> None:
        if time.time() - self.started < 60:
            return
        before = set(self.watch())
        await self.rest.sync_time()
        await self.refresh_universe()
        await self.public.set_bulk([f"kline.1.{x}" for x in self.watch()])
        if self.liq_streams:
            await self.liq_streams.set_bulk([f"allLiquidation.{x}" for x in self.universe.eligible])
        new = [x for x in self.watch() if x not in before]
        if new:
            await self.backfill(new)

    async def _load(self, sym: str, tf: str) -> None:
        limit = 300 if tf == "1" else min(self.s.history_bars + 1, 1000)
        rows = parse_klines(await self.rest.klines(sym, tf, limit), tf, self.rest.now_ms())
        self.store.load(sym, tf, rows)

    async def backfill(self, syms: list[str]) -> None:
        async def one(sym: str) -> None:
            for tf in (*self.tfs, "1"):
                try:
                    await self._load(sym, tf)
                except (BybitError, TransportError, ValueError) as e:
                    log.warning("backfill %s %s: %s", sym, tf, e)
                    self.store.repair.add((sym, tf))
        sem = asyncio.Semaphore(12)

        async def limited(sym: str) -> None:
            async with sem:
                await one(sym)
        await asyncio.gather(*(limited(x) for x in syms))

    async def repair_job(self) -> None:
        """Refill gaps from REST."""
        now, watch = self.rest.now_ms(), set(self.watch())
        bad = [k for k in self.store.repair if k[0] in watch]
        self.store.repair = set(bad)
        for sym in watch:
            for tf in self.tfs:
                ser = self.store.get(sym, tf)
                if now - ser.last_close_time >= ser.ms + 15_000 and (sym, tf) not in bad:
                    bad.append((sym, tf))
        t = time.time()
        for sym, tf in [k for k in bad if self.retry.get(k, (0, 0))[1] <= t][:400]:
            if await self._refill(sym, tf) and tf == self.s.base_tf:
                self.bar_event.set()

    async def _refill(self, sym: str, tf: str) -> bool:
        try:
            await self._load(sym, tf)
            self.retry.pop((sym, tf), None)
            return True
        except (BybitError, ValueError) as e:  # bad data for one market: back off, up to 30 minutes
            n = self.retry.get((sym, tf), (0, 0))[0] + 1
            self.retry[(sym, tf)] = (n, time.time() + min(10 * 2 ** n, 1800))
            log.warning("repair %s %s: %s", sym, tf, e)
            return False

    async def complete_bars(self, tries: int = 4, pause_s: float = 2) -> None:
        """Fetch closed candles that a scan needs and the stream could not build. The daily candle is always one of them:
        it is longer than the minutes kept in memory. Without this the scan at 00:00 UTC finds no usable data."""
        sem = asyncio.Semaphore(12)

        async def one(sym: str, tf: str) -> None:
            async with sem:
                await self._refill(sym, tf)
        for n in range(tries):
            now, t = self.rest.now_ms(), time.time()
            todo = [(sym, tf) for sym in self.watch() for tf in self.tfs if self.retry.get((sym, tf), (0, 0))[1] <= t
                    and ((sym, tf) in self.store.repair or self.store.get(sym, tf).last_close_time < now // TF_MS[tf] * TF_MS[tf])]
            if not todo:
                return
            if n:
                await asyncio.sleep(pause_s)  # the exchange may need a moment to publish it
            await asyncio.gather(*(one(*k) for k in todo))

    async def on_reconnect(self) -> None:
        """Runs after every connect. Gaps are detected per symbol by on_minute and repaired from REST."""
        n = sum(x["reconnects"] for x in self.public.status()) if self.public else 0
        if n > self._reconnects:
            await self.emit("stream_reconnected", "market data stream reconnected", {"reconnects": n})
        self._reconnects = n

    def on_public(self, msg: dict) -> None:
        kind, _, rest = msg["topic"].partition(".")
        d = msg["data"]
        if kind == "kline":
            sym = rest.split(".")[1]
            for k in d:
                row = np.array([k["start"], *(float(k[x]) for x in ("open", "high", "low", "close", "volume", "turnover"))], dtype=float)
                if self.s.base_tf in self.store.on_minute(sym, row, bool(k["confirm"])):
                    self.bar_event.set()
        elif kind == "orderbook":
            sym = rest.split(".")[1]
            if sym not in self.focused and sym not in self.watched:
                return  # still under way after unsubscribing
            b = self.feed.setdefault(sym, Book(sym))
            if sym in self.focused:
                self.books[sym] = b
            if not b.apply(msg["type"], d) and self.public:
                self._spawn(self.public.focus.resubscribe(msg["topic"]))
        elif kind == "allLiquidation":
            for x in d:
                self.liqs.append({"symbol": x["s"], "side": "LONG" if x["S"] == "Buy" else "SHORT", "qty": float(x["v"]),
                                  "price": float(x["p"]), "ts": x["T"] / 1000})

    async def focus(self, syms: set[str]) -> None:
        """Order book and liquidation streams, only for symbols under decision or held."""
        self.focused = set(syms)
        await self._refocus()

    async def _refocus(self) -> None:
        self.watched = {x: t for x, t in self.watched.items() if time.time() - t < 60}
        want = self.focused | set(self.watched)
        self.feed = {x: b for x, b in self.feed.items() if x in want}
        self.books = {x: b for x, b in self.feed.items() if x in self.focused}
        if self.public:
            await self.public.set_focus({f"orderbook.50.{x}" for x in want} | {f"allLiquidation.{x}" for x in self.focused})

    async def view_book(self, sym: str) -> Book | None:
        """Order book of a market that somebody looks at. It never reaches a score, the AI or an order."""
        new = sym not in self.watched
        self.watched[sym] = time.time()
        if new:
            for x in sorted(self.watched, key=self.watched.get)[:-3]:  # a few dashboards at most
                del self.watched[x]
            await self._refocus()
        return self.feed.get(sym)

    # ---- scanning --------------------------------------------------------------------------------------
    async def _scan_loop(self) -> None:
        self.bar_event.set()
        while True:
            await self.bar_event.wait()
            await asyncio.sleep(4)  # let the remaining symbols of the same bar arrive
            self.bar_event.clear()
            try:
                try:
                    await asyncio.wait_for(self.complete_bars(), 60)
                except (TransportError, TimeoutError) as e:
                    log.warning("candles before the scan: %s", str(e) or "too slow")  # the scan rejects what is missing
                await self.run_scan()
                self.task_errors.pop("scan", None)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.exception("scan failed")
                self.task_errors["scan"] = {"error": f"{type(e).__name__}: {e}"[:300], "count": 1, "ts": time.time()}
                self.progress["running"] = False
            self.rest_phase()

    def _analyse(self, sym: str) -> tuple[Frame | None, str | None]:
        why = self.store.problem(sym, self.rest.now_ms(), self.need)
        if why:
            return None, why
        f = Frame(self.s.base_tf, *(self.store.get(sym, tf).rows.copy() for tf in self.tfs))
        return (f, None) if f.ready[-1] else (None, "indicators not ready")

    async def run_scan(self) -> None:
        syms = self.watch()
        t0 = time.time()
        self.progress = {"running": True, "total": len(syms), "analysed": 0, "rejected": 0, "setups": 0, "started": t0,
                         "finished": None, "duration_s": None}
        self.set_phase("SCANNING")
        await self.emit("scan_started", f"scan of {len(syms)} markets started", {"total": len(syms)})
        quarter = max(1, len(syms) // 4)
        frames: dict[str, Frame] = {}
        found: list[tuple[str, Signal]] = []
        for k, sym in enumerate(syms):
            f, why = await asyncio.to_thread(self._analyse, sym)
            if f is None:
                self.progress["rejected"] += 1
                self.analysis[sym] = {"symbol": sym, "status": "no data", "reason": why, "ts": time.time()}
            else:
                frames[sym] = f
                sigs = scan(f, self.s.enabled_strategies) if sym in self.universe.eligible else []
                found += [(sym, x) for x in sigs]
                self.analysis[sym] = {"symbol": sym, "status": "setup" if sigs else "no setup", "reason": None, "ts": time.time(),
                                      "bar": int(f.b.t[-1]), **f.snapshot()}
            self.dirty.add(sym)
            self.progress["analysed"] = k + 1
            self.progress["setups"] = len(found)
            if k % 10 == 9 or k == len(syms) - 1:
                done = syms[k // 10 * 10:k + 1]
                self.publish({"type": "progress", "progress": dict(self.progress), "symbols": done,
                              "results": {x: self.analysis[x]["status"] for x in done}})
            if (k + 1) % quarter == 0 and k + 1 < len(syms):
                await self.emit("scan_analysed", f"{k + 1} of {len(syms)} markets analysed, {len(found)} setups",
                                {"analysed": k + 1, "total": len(syms), "last": sym})
        if "BTCUSDT" in frames:
            f = frames["BTCUSDT"]
            self.btc = {"trend": int(f.trend[-1]), "regime": REGIMES[int(f.regime[-1])], "atr_pct": float(f.atr_pct[-1]),
                        "volatility": self.analysis["BTCUSDT"]["volatility_state"]}
        for sym in set(self.m.rows) & set(frames):  # once per bar inside; covers bars closed during downtime
            await self.m.bar_closed(sym, frames[sym])
        await self._cross_section(frames)
        self.setups = await self._rank(found, frames)
        self.progress |= {"running": False, "finished": time.time(), "duration_s": round(time.time() - t0, 1)}
        self.publish({"type": "progress", "progress": dict(self.progress), "symbols": [], "results": {}})
        self.publish({"type": "setups", "setups": [x.as_dict() for x in self.setups]})
        await self.emit("scan", f"scanned {len(syms)} markets in {self.progress['duration_s']}s: {len(self.setups)} setups, "
                                f"{self.progress['rejected']} without usable data", {"setups": len(self.setups)})
        best = next((x for x in self.setups if x.status == "valid" and x.symbol not in self.m.rows and self._age_ok(x)), None)
        if best:
            self.set_phase("OPPORTUNITY FOUND", best.symbol, 4)
        await self._decide()
        self._spawn(self._store_scan(frames))

    async def _cross_section(self, frames: dict[str, Frame]) -> None:
        """Correlation, clusters and relative strength across the universe, on the same final bar."""
        if not frames:
            return
        last = max(int(f.b.t[-1]) for f in frames.values())
        same = {k: f for k, f in frames.items() if int(f.b.t[-1]) == last}
        # Hourly closes: the stored 1H series when there is one, otherwise thinned from the base series.
        if "60" in self.tfs:
            closes = {k: self.store.get(k, "60").rows for k in same}
            end = max(r[-1, 0] for r in closes.values())
            closes = {k: r[:, 4].copy() for k, r in closes.items() if r[-1, 0] == end}
        else:
            step = 3_600_000 // TF_MS[self.s.base_tf]
            closes = {k: f.b.c[::-1][::step][::-1] for k, f in same.items()}
        n = min(168, max(len(c) for c in closes.values()) - 1)
        await asyncio.to_thread(self.corr.update, closes, n)
        self.clusters = await asyncio.to_thread(self.corr.clusters)
        rs = rank01({k: float(f.ret_24h[-1]) for k, f in same.items()})
        for k in frames:
            c = self.corr.get(k, "BTCUSDT")
            self.analysis[k] |= {"rs_rank": rs.get(k), "btc_corr": None if c is None else round(c, 3), "cluster": self.clusters.get(k)}

    def costs(self, sym: str) -> Costs:
        t = self.tickers.get(sym)
        half = t.spread_bps / 2e4 if t and np.isfinite(t.spread_bps) else 0
        return Costs(self.s.taker_fee, self.s.maker_fee, self.s.slippage_bps / 1e4 + half, t.funding if t else 0)

    def candidate(self, sym: str, g: Signal) -> Candidate:
        t = self.tickers.get(sym)
        return Candidate(sym, g.side, g.entry, g.stop, self.universe.specs[sym], self._is_limit(g), t.turnover_24h if t else None)

    def _is_limit(self, g: Signal) -> bool:
        return (g.order if self.s.entry_order == "auto" else self.s.entry_order) == "limit"

    async def _rank(self, found: list[tuple[str, Signal]], frames: dict[str, Frame]) -> list[Setup]:
        out = []
        for sym, g in found:
            f, t, a = frames[sym], self.tickers.get(sym), self.analysis[sym]
            _, rr, bps = economics(self.candidate(sym, g), self.s.exits, self.costs(sym))
            book = self.books[sym].metrics() if sym in self.books else None
            ctx = Context(a.get("rs_rank"), a.get("btc_corr"), self.btc.get("trend"), t.turnover_24h if t else None,
                          t.spread_bps if t else None, t.funding if t else None, book["imbalance"] if book else None)
            sc, comp = score(f, -1, g, ctx, bps, rr)
            out.append(Setup(sym, g, sc, comp, rr, bps, int(f.b.t[-1]), f))
        out.sort(key=lambda x: -x.score)
        seen: set[str] = set()
        for x in out:
            x.status = "valid" if x.score >= self.s.min_score else "below threshold"
            if x.symbol in seen:
                x.status, x.detail = "rejected", "a better setup exists in this market"
            seen.add(x.symbol)
            self.analysis[x.symbol] |= {"status": x.status, "score": max(x.score, self.analysis[x.symbol].get("score") or 0),
                                        "strategy": x.signal.strategy, "side": x.signal.side}
            row = await self.db.add(StrategySignal(symbol=x.symbol, strategy=x.signal.strategy, side=x.signal.side, bar=x.bar,
                                                   entry=x.signal.entry, stop=x.signal.stop, status=x.status,
                                                   data={"reasons": x.signal.reasons, "regime": x.signal.regime,
                                                         "features": self._features(x.symbol)}))
            x.signal_id = row.id
            await self.db.add(OpportunityScore(signal_id=row.id, symbol=x.symbol, score=x.score, components=x.components))
        return out

    def _features(self, sym: str) -> dict:
        return {k: v for k, v in self.analysis.get(sym, {}).items() if k not in ("ts", "reason", "status", "symbol")}

    # ---- decisions ---------------------------------------------------------------------------------------
    @property
    def entries_enabled(self) -> bool:
        return self.mode == "RUNNING" and self.can_trade and self.ready and self.m.reconciled and not self.kill.blocked

    def entry_block_reason(self) -> str:
        if self.mode != "RUNNING":
            return f"trading is {self.mode.lower()}"
        if not self.can_trade:
            return "demo account not verified"
        if self.kill.blocked:
            return "kill switch: " + ", ".join(self.kill.active)
        return "" if self.entries_enabled else "engine not ready"

    def _set(self, x: Setup, status: str, detail: str = "") -> None:
        x.status, x.detail = status, detail
        if x.symbol in self.analysis:
            self.analysis[x.symbol]["status"] = status
            self.dirty.add(x.symbol)
        self.publish({"type": "setup", "setup": x.as_dict()})

    async def _finish(self, x: Setup, status: str, detail: str = "") -> None:
        self._set(x, status, detail)
        async with self.db.session() as ses:
            row = await ses.get(StrategySignal, x.signal_id)
            row.status, row.data = status[:24], {**row.data, "detail": detail}
            await ses.commit()

    async def _decide(self) -> None:
        cands = [x for x in self.setups if x.status == "valid"][:self.s.max_ai_candidates]
        rest = [x for x in self.setups if x.status == "valid"][self.s.max_ai_candidates:]
        for x in rest:
            await self._finish(x, "not selected", "ranked below the analysis limit")
        if not cands:
            await self.focus(set(self.m.rows))
            return
        await self.focus({x.symbol for x in cands} | set(self.m.rows))
        if not self.entries_enabled:
            why = self.entry_block_reason()
            for x in cands:
                await self._finish(x, "not traded", why)
            return
        await asyncio.sleep(2)  # first book snapshots
        for x in cands:
            await self._consider(x)

    def _age_ok(self, x: Setup) -> bool:
        ms = TF_MS[self.s.base_tf]
        return self.rest.now_ms() - (x.bar + ms) <= 0.15 * ms

    async def _consider(self, x: Setup) -> None:
        """AI analysis, independent risk check, execution check, order. Any doubt ends in no trade."""
        g, sym = x.signal, x.symbol
        if sym in self.m.rows:
            return await self._finish(x, "in position", "a position or entry is already open in this market")
        if not self._age_ok(x):
            return await self._finish(x, "expired", "signal bar closed too long ago")
        traded = await self.db.rows(select(PositionRow).where(PositionRow.symbol == sym, PositionRow.signal_id.is_not(None))
                                    .order_by(PositionRow.id.desc()).limit(1))
        if traded and traded[0].plan.get("bar") == x.bar:
            return await self._finish(x, "rejected", "this signal bar was already traded")
        # Cheap pre-check before paying for AI.
        pre = evaluate(self.candidate(sym, g), self.acct.portfolio(), self.s.risk, self.s.exits, self.costs(sym), self.corr.get)
        if not pre.approved:
            x.decision = pre.as_dict()
            await self._risk_check(x, pre, "before analysis")
            return await self._finish(x, "risk rejected", "; ".join(pre.reasons))
        self.set_phase("ANALYZING", sym)
        self._set(x, "analyzing")
        v = await self._known_verdict(x) if self.ai.provider else None
        if v:
            x.verdict = v
            await self.emit("ai_decision", f"{sym}: {v.decision}, confidence {v.confidence:.0%} (earlier answer for this signal)",
                            {"symbol": sym, "decision": v.decision, "confidence": v.confidence, "status": v.status, "proposed": g.side, "reused": True})
        else:
            v = await self._ask_ai(x, pre)
        order = g.order
        if v.usable:
            if v.decision != g.side:
                return await self._finish(x, "wait" if v.decision == "WAIT" else "AI rejected", v.rationale[:300])
            if v.confidence < self.s.min_ai_confidence:
                return await self._finish(x, "AI rejected", f"confidence {v.confidence:.2f} below {self.s.min_ai_confidence}")
            if v.stop_price:
                g.stop = v.stop_price
            order = v.entry_order if v.entry_order != "keep" else order
        elif x.score < self.s.min_score_without_ai:
            return await self._finish(x, "not traded", f"AI {v.status}: score {x.score} below {self.s.min_score_without_ai}")
        if self.s.entry_order == "auto":
            g.order = order
        # Everything below uses fresh state: the analysis may have taken a minute.
        if not self.entries_enabled:
            return await self._finish(x, "not traded", self.entry_block_reason())
        why = self.execution_problem(x)
        if why:
            return await self._finish(x, "execution rejected", why)
        t = self.tickers[sym]
        c = self.candidate(sym, g)
        if not self._is_limit(g):
            c.entry = t.ask if g.side == "LONG" else t.bid
        d = evaluate(c, self.acct.portfolio(), self.s.risk, self.s.exits, self.costs(sym), self.corr.get)
        x.decision = d.as_dict()
        await self._risk_check(x, d, "before the order")
        if not d.approved:
            return await self._finish(x, "risk rejected", "; ".join(d.reasons))
        if sym in self.books and not self._is_limit(g):
            slip = self.books[sym].slippage_bps(g.side, float(d.qty))
            if slip is None and self.books[sym].metrics():
                return await self._finish(x, "execution rejected", "visible depth cannot absorb the order")
            if slip is not None and slip > self.s.max_spread_bps:
                return await self._finish(x, "execution rejected", f"expected slippage {slip:.1f} bps")
        await self.emit("opportunity", f"{g.side} {sym} {g.strategy}, score {x.score}", {"symbol": sym, "side": g.side, "score": x.score})
        self.set_phase("ORDER SUBMITTED", sym)
        ok, detail = await self.m.open_trade(Plan(
            sym, g.side, c.entry, g.stop, d, self._is_limit(g), g.strategy, VERSION, g.regime, x.score, x.signal_id,
            {"bar": x.bar, "reasons": g.reasons, "components": x.components, "ai": v.as_dict(), "features": self._features(sym)}))
        if sym in self.m.rows and self.m.rows[sym].state == "OPEN":  # confirmed by the exchange
            self.set_phase("ORDER FILLED", sym, 5)
        await self._save_paper()
        await self._finish(x, "ordered" if ok else "order failed", detail)
        await self.acct.update()
        return None

    async def _ask_ai(self, x: Setup, pre) -> Verdict:
        sym = x.symbol
        if self.ai.provider:
            await self.emit("ai_started", f"{sym}: analysis started", {"symbol": sym, "proposed": x.signal.side, "score": x.score})
        book = self.books[sym].metrics() if sym in self.books else None
        v = x.verdict = await self.ai.analyse(x.signal.side, self.payload(x, pre, book), lambda: self.publish({"type": "ai", "ai": self.ai.status()}))
        await self._store_verdict(x, v)
        if v.status != "disabled":
            await self.emit("ai_decision", f"{sym}: {v.decision}, confidence {v.confidence:.0%}" if v.usable else f"{sym}: analysis {v.status}",
                            {"symbol": sym, "decision": v.decision, "confidence": v.confidence, "status": v.status, "proposed": x.signal.side},
                            "info" if v.usable else "warning")
        return v

    async def _known_verdict(self, x: Setup) -> Verdict | None:
        """The answer the AI already gave for this very signal bar, for example just before a restart. Asking again costs calls and
        gives no new view. Every risk and execution check still runs on fresh data."""
        rows = await self.db.rows(select(AiAnalysis).join(StrategySignal, AiAnalysis.signal_id == StrategySignal.id).where(
            StrategySignal.symbol == x.symbol, StrategySignal.strategy == x.signal.strategy, StrategySignal.side == x.signal.side,
            StrategySignal.bar == x.bar, StrategySignal.entry == x.signal.entry, StrategySignal.stop == x.signal.stop, AiAnalysis.status == "ok")
            .order_by(AiAnalysis.id.desc()).limit(1))
        if not rows or "entry_order" not in rows[0].data:
            return None
        a, d = rows[0], rows[0].data
        reports = await self.db.rows(select(AgentAnalysis).where(AgentAnalysis.analysis_id == a.id))
        return Verdict("ok", a.decision, a.confidence, d["raw_confidence"], d["rationale"], d["disagreements"], {r.agent: r.data for r in reports},
                       d["entry_order"], d["stop_price"], d["latency_s"], a.model)

    async def _risk_check(self, x: Setup, d, stage: str) -> None:
        msg = f"passed, risk {d.risk:.2f} USDT" if d.approved else "failed: " + "; ".join(d.reasons)
        await self.emit("risk_check", f"{x.symbol} {x.signal.side} {msg}", {
            "symbol": x.symbol, "side": x.signal.side, "passed": d.approved, "stage": stage, "reasons": d.reasons, "risk": d.risk},
            "info" if d.approved else "warning")

    def execution_problem(self, x: Setup) -> str | None:
        t, g = self.tickers.get(x.symbol), x.signal
        if t is None or time.time() - t.ts > 3 * self.s.ticker_interval_s + 5:
            return "quote is stale"
        if t.spread_bps > self.s.max_spread_bps:
            return f"spread {t.spread_bps:.1f} bps"
        s = 1 if g.side == "LONG" else -1
        r, px = abs(g.entry - g.stop), t.ask if s > 0 else t.bid
        if (px - g.entry) * s > self.s.max_entry_drift_r * r:
            return "price ran away from the planned entry"
        if (px - g.stop) * s < 0.5 * r:
            return "price already moved towards the stop"
        if not self._age_ok(x):
            return "signal expired during analysis"
        return None

    def payload(self, x: Setup, d, book: dict | None) -> dict:
        t, p, g = self.tickers.get(x.symbol), self.acct.portfolio(), x.signal
        h = self.oi_hist.get(x.symbol)
        oi = (h[-1][1] / h[0][1] - 1) * 100 if h and len(h) > 1 and h[0][1] else None
        cl = self.clusters.get(x.symbol)
        group = None if cl is None or cl < 0 else sum(v == cl for v in self.clusters.values())
        liq = [q for q in self.liqs if q["symbol"] == x.symbol and time.time() - q["ts"] < 900]
        return {"symbol": x.symbol, "side": g.side, "strategy": g.strategy, "strategy_description": LIBRARY[g.strategy].description,
                "signal_reasons": g.reasons, "timeframe": self.s.base_tf, "entry": g.entry, "stop": g.stop, "targets": d.targets,
                "score": x.score, "score_components": {k: v["value"] for k, v in x.components.items()},
                "net_reward_risk": round(d.net_rr, 2), "cost_bps": round(d.cost_bps, 1),
                "stop_distance_atr": round(abs(g.entry - g.stop) / float(x.frame.b.atr[-1]), 2), "features": self._features(x.symbol),
                "market": {"spread_bps": round(t.spread_bps, 2), "turnover_24h_usdt": round(t.turnover_24h), "funding_rate": t.funding,
                           "open_interest_change_pct": oi, "open_interest_window_min": round((h[-1][0] - h[0][0]) / 60) if oi is not None else None} if t else None,
                "order_book": {k: v for k, v in book.items() if k != "walls"} | {"walls": book["walls"][:6]} if book else None,
                "liquidations_15m": {"count": len(liq), "long_usdt": round(sum(q["qty"] * q["price"] for q in liq if q["side"] == "LONG")),
                                     "short_usdt": round(sum(q["qty"] * q["price"] for q in liq if q["side"] == "SHORT"))} if x.symbol in self.books else None,
                "btc": self.btc or None,
                "correlation": {"to_btc": self.corr.get(x.symbol, "BTCUSDT"), "group_size": group,
                                "group_risk_pct": round(d.group_risk / p.equity * 100, 2), "group_risk_limit_pct": self.s.risk.max_group_risk * 100},
                "portfolio": {"open_positions": [{"symbol": o.symbol, "side": o.side, "correlation": self.corr.get(o.symbol, x.symbol)}
                                                 for o in p.positions], "open_risk_pct": round(p.open_risk / p.equity * 100, 2),
                              "daily_loss_pct": round(p.daily_loss * 100, 2), "drawdown_pct": round(p.drawdown * 100, 2)}}

    async def _store_verdict(self, x: Setup, v: Verdict) -> None:
        a = await self.db.add(AiAnalysis(signal_id=x.signal_id, symbol=x.symbol, decision=v.decision, confidence=v.confidence,
                                         status=v.status, model=v.model or "none",
                                         data={"rationale": v.rationale, "disagreements": v.disagreements, "side": x.signal.side,
                                               "latency_s": v.latency_s, "raw_confidence": v.raw_confidence, "score": x.score,
                                               "entry_order": v.entry_order, "stop_price": v.stop_price}))
        for k, r in v.reports.items():
            await self.db.add(AgentAnalysis(analysis_id=a.id, agent=k, stance=r["stance"], confidence=r["confidence"], data=r))
        self.publish({"type": "verdict", "symbol": x.symbol, "verdict": v.as_dict()})

    # ---- periodic jobs -----------------------------------------------------------------------------------
    async def manage_job(self) -> None:
        if not self.can_trade:
            return
        await self.m.sync()
        self.sync_ts = time.time()
        await self._save_paper()
        await self.acct.update()
        self.publish({"type": "positions", "positions": self.positions_view(), "account": self.account_view()})
        if self.phase in ("IDLE", "POSITION ACTIVE", "RISK WARNING", "EMERGENCY", "OPPORTUNITY FOUND", "ORDER FILLED"):
            self.rest_phase()

    def rest_phase(self) -> None:
        if time.time() >= self.hold_until:
            self.set_phase(self.resting_phase())

    def resting_phase(self) -> str:
        if "emergency" in self.kill.active or "drawdown" in self.kill.active:
            return "EMERGENCY"
        if self.kill.blocked:
            return "RISK WARNING"
        return "POSITION ACTIVE" if self.m and any(r.state == "OPEN" for r in self.m.rows.values()) else "IDLE"

    async def risk_job(self) -> None:
        rc, k = self.s.risk, self.kill
        if self.can_trade:
            p = self.acct.portfolio()
            await k.set("daily_loss", p.daily_loss >= rc.max_daily_loss, f"daily loss {p.daily_loss:.2%}")
            if p.drawdown >= rc.max_drawdown:
                await k.trip("drawdown", f"drawdown {p.drawdown:.2%}")
        n = self.rest.error_count(rc.api_error_window_s)
        await k.set("api_errors", n >= rc.max_api_errors, f"{n} API errors in {rc.api_error_window_s}s")
        age = time.time() - self.ticker_ts
        ws_age = time.time() - self.public.last_msg if self.public and self.public.bulk else 0
        stale = age > rc.stale_data_s or ws_age > max(rc.stale_data_s, 90)
        await k.set("stale_data", stale, f"tickers {age:.0f}s old, stream {ws_age:.0f}s old")
        atr = self.btc.get("atr_pct")
        if atr is not None:
            await k.set("volatility", atr > rc.max_market_atr_pct, f"BTC ATR {atr:.2%} of price")

    async def persist_job(self) -> None:
        if self.can_trade and self.acct.wallet:
            await self.db.add(PerformanceMetric(mode=self.broker.name, equity=self.acct.equity, data=self.account_view() | {"gross_x": exposure(self.acct.portfolio())["gross_x"],
                                                                 "open_risk": self.acct.portfolio().open_risk}))

    async def retention_job(self) -> None:
        await self.db.apply_retention()

    async def _store_scan(self, frames: dict[str, Frame]) -> None:
        rows, snaps = [], []
        for sym, f in frames.items():
            for tf, x in ((self.s.base_tf, f.b), (HTF[self.s.base_tf][0], f.h1)):
                for k in range(-2, 0):
                    rows.append({"symbol": sym, "tf": tf, "start": int(x.t[k]), "o": float(x.o[k]), "h": float(x.h[k]), "l": float(x.l[k]),
                                 "c": float(x.c[k]), "v": float(x.v[k]), "turnover": float(x.q[k])})
            a = self.analysis[sym]
            snaps.append(MarketSnapshot(symbol=sym, price=a["price"], data=self._features(sym)))
            snaps.append(MarketRegime(symbol=sym, regime=a["regime"], data={"trend": a["trend"], "volatility": a["volatility_state"]}))
        try:
            await self.db.upsert_candles(rows)
            async with self.db.session() as ses:
                ses.add_all(snaps)
                await ses.commit()
        except Exception:
            log.exception("scan could not be stored")

    async def push_job(self) -> None:
        """Batched deltas for the dashboard."""
        if not self.subscribers:
            self.dirty.clear()
            return
        dirty, self.dirty = self.dirty, set()
        self._push_n += 1
        syms = self.universe.specs if self._push_n % 5 == 0 else dirty
        rows = [r for x in syms if (r := self.market_row(x))]
        if rows:
            self.publish({"type": "markets", "rows": rows})
        self.publish({"type": "status", "status": self.status()})

    async def trade_closed(self, t: Trade, row: PositionRow) -> None:
        await self.acct.refresh_realised()
        self._spawn(self._review(t, row))

    async def _review(self, t: Trade, row: PositionRow) -> None:
        r = await self.ai.review({
            "symbol": t.symbol, "side": t.side, "strategy": t.strategy, "regime_at_entry": t.regime, "entry": t.entry, "exit": t.exit,
            "initial_stop": row.initial_stop, "targets": row.plan.get("targets"), "targets_hit": row.plan["tp_done"], "exit_reason": t.exit_reason,
            "r_multiple": round(t.r_multiple, 3), "net_pnl": round(t.net_pnl, 2), "fees": round(t.fees, 3), "funding": round(t.funding, 3),
            "entry_slippage_bps": t.slippage_bps, "planned_risk_usdt": round(t.initial_risk, 2), "leverage": t.leverage,
            "duration_hours": round((t.closed_at - t.opened_at).total_seconds() / 3600, 2), "score": t.score,
            "features_at_entry": row.plan.get("features")})
        if r:
            await self.db.add(TradeReview(trade_id=t.id, source="ai", data=r.model_dump()))

    # ---- operator controls -------------------------------------------------------------------------------
    async def _set_mode(self, mode: str, msg: str) -> None:
        self.mode = mode
        await self.db.set_config("mode", {"mode": mode})
        await self.emit("control", msg, {"mode": mode})

    async def _health_gate(self) -> list[str]:
        out = []
        if not self.ready:
            out.append(self.startup_error or "engine is still starting")
            return out
        if self.s.trading_mode == "demo":
            self.report = await verify_demo(self.rest, self.s)
            out += [f"{k}: {d}" for k, (ok, d) in self.report.checks.items() if not ok]
        if not await self.db.ping():
            out.append("database unavailable")
        if not out and self.can_trade:
            try:
                await self.m.sync()
                await self.acct.update()
            except (BybitError, TransportError) as e:
                out.append(f"reconciliation failed: {e}")
        if not out and self.acct.equity <= 0:
            out.append("no equity")
        out += [f"kill switch {k}: {t.message}" for k, t in self.kill.active.items()]
        return out

    async def cmd_start(self) -> dict:
        bad = await self._health_gate()
        if bad:
            return {"ok": False, "problems": bad}
        await self._set_mode("RUNNING", "autonomous trading started")
        self.bar_event.set()
        return {"ok": True, "mode": self.mode}

    async def cmd_pause(self) -> dict:
        await self._set_mode("PAUSED", "new entries paused; positions remain managed")
        return {"ok": True, "mode": self.mode}

    async def cmd_resume(self, acknowledge: list[str]) -> dict:
        """Manual kill switches are only reset when the operator names them."""
        for k in acknowledge:
            if k in self.kill.active and await self.kill.clear(k, manual=True):
                if k == "drawdown" and self.acct:
                    await self.acct.reset_peak()
                if k == "order_failures" and self.m:
                    self.m.order_failures = 0
        return await self.cmd_start()

    async def cmd_stop(self) -> dict:
        await self._set_mode("STOPPED", "trading stopped; protective stops and risk monitoring stay active")
        if self.can_trade:
            for r in list(self.m.rows.values()):
                if r.state == "PENDING_ENTRY":
                    await self.broker.cancel(r.symbol, r.entry_link_id)
        return {"ok": True, "mode": self.mode}

    async def cmd_close_all(self) -> dict:
        if not self.can_trade:
            return {"ok": False, "problems": ["no verified trading account"]}
        await self._set_mode("PAUSED" if self.mode == "RUNNING" else self.mode, "operator requested closing all positions")
        r = await self.m.close_all()
        await self.emit("control", "all positions closed and verified" if r["ok"] else f"still open: {r['remaining']}", r,
                        "info" if r["ok"] else "error")
        return r

    async def cmd_cancel_all(self) -> dict:
        if not self.can_trade:
            return {"ok": False, "problems": ["no verified trading account"]}
        r = await self.m.cancel_all()
        await self.emit("control", "all orders cancelled and verified; stops kept" if r["ok"] else "some orders remain", r)
        return r

    async def cmd_emergency(self) -> dict:
        """Emergency stop: block entries, then flatten. Requires an acknowledged resume."""
        await self.kill.trip("emergency", "operator emergency stop")
        await self.cmd_stop()
        self.set_phase("EMERGENCY")
        return await self.cmd_close_all() if self.can_trade else {"ok": True, "remaining": []}

    # ---- views ---------------------------------------------------------------------------------------------
    def market_row(self, sym: str) -> dict | None:
        t, a = self.tickers.get(sym), self.analysis.get(sym, {})
        if t is None:
            return None
        elig = sym not in self.universe.rejected and sym in self.universe.specs
        pos = self.m.positions.get(sym) if self.m else None
        status = "position" if pos else a.get("status", "waiting") if elig else "filtered"
        keys = ("trend", "roc10_atr", "rs_rank", "score", "strategy", "side", "regime", "atr_pct", "btc_corr", "cluster", "volatility_state",
                "structure", "rsi", "adx", "volume_ratio")
        return {"symbol": sym, "price": t.last, "change": t.change_24h, "turnover": t.turnover_24h,
                "spread": round(t.spread_bps, 2) if np.isfinite(t.spread_bps) else None, "funding": t.funding, "eligible": elig,
                "oi": t.oi_value or t.oi * t.last or None,  # 0 means that the exchange sent nothing
                "status": status, "reason": a.get("reason") or (self.universe.rejected.get(sym) or [None])[0],
                "ai": next((x.verdict.decision for x in self.setups if x.symbol == sym and x.verdict and x.verdict.usable), None),
                **{k: a.get(k) for k in keys}}

    def lists(self) -> dict:
        st = [x.status for x in self.setups]
        good = [x for x in self.setups if x.score >= self.s.min_score and x.detail != "a better setup exists in this market"]
        why = Counter(r[0] for r in self.universe.rejected.values() if r)
        why.update(str(a.get("reason")) for x in self.universe.eligible if (a := self.analysis.get(x, {})).get("status") == "no data")
        return {"long": sum(x.signal.side == "LONG" for x in good), "short": sum(x.signal.side == "SHORT" for x in good),
                "top": [x.symbol for x in good[:3]], "reject_reasons": dict(why.most_common(6)),
                "discovered": len(self.universe.specs), "eligible": len(self.universe.eligible),
                "high_liquidity": sum(1 for x in self.universe.eligible if self.tickers[x].turnover_24h >= 1e8),
                "rejected": len(self.universe.rejected), "setups": len(self.setups),
                "ranked": sum(1 for x in self.setups if x.score >= self.s.min_score), "analysing": st.count("analyzing"),
                "positions": len(self.m.positions) if self.m else 0,
                "blocked": sum(1 for x in self.universe.eligible if self.analysis.get(x, {}).get("status") == "no data")}

    def positions_view(self) -> list[dict]:
        if not self.m:
            return []
        out = []
        for sym in {*self.m.rows, *self.m.positions}:
            r, p = self.m.rows.get(sym), self.m.positions.get(sym)
            out.append({"symbol": sym, "managed": r is not None, "state": r.state if r else "OPEN", "side": p.side if p else r.side,
                        "qty": p.qty if p else 0, "planned_qty": r.planned_qty if r else None, "entry": p.entry if p else r.planned_entry,
                        "mark": p.mark if p else None, "stop": p.stop if p else r.stop, "targets": r.plan.get("targets") if r else None,
                        "tp_done": r.plan["tp_done"] if r else 0, "leverage": p.leverage if p else r.leverage, "margin": p.margin if p else 0,
                        "notional": p.qty * p.mark if p else 0, "upl": p.upl if p else 0,
                        "r": p.upl / r.initial_risk if p and r and r.initial_risk else None,
                        "risk": max(0, (p.entry - p.stop) * (1 if p.side == "LONG" else -1) * p.qty) if p and p.stop else None,
                        "strategy": r.strategy if r else None, "regime": r.regime if r else None, "score": r.score if r else None,
                        "opened_at": r.opened_at.isoformat() if r else None, "closing": bool(r and r.plan.get("closing")),
                        "btc_corr": self.corr.get(sym, "BTCUSDT"), "management": self._management(r, p)})
        return sorted(out, key=lambda x: x["symbol"])

    def _management(self, r: PositionRow | None, p) -> str:
        """What the fixed exit rules do next. Managing a position is rule-based; the AI only judges entries."""
        if r is None:
            return "Not opened by this engine. It is not managed here."
        if r.state != "OPEN" or p is None:
            return "Waiting for the entry to fill"
        if r.plan.get("closing"):
            return "Closing at market"
        n, x = r.plan["tp_done"], self.s.exits
        if n == 0:
            return "Holding. At target 1 the stop moves to break-even" if x.breakeven_after_tp1 else "Holding with the initial stop"
        if n == 1:
            return f"Stop at break-even. At target 2 it locks {x.lock_r_after_tp2:g}R" if x.breakeven_after_tp1 else "Holding for target 2"
        return f"Trailing the stop {x.trail_atr_after_tp2:g} ATR behind the price"

    def execution_view(self) -> dict:
        if not self.ready or not self.m:
            return {"state": "failed" if self.startup_error else "starting", "detail": self.startup_error or "engine is starting", "pending": 0}
        pending = sum(r.state == "PENDING_ENTRY" for r in self.m.rows.values())
        bad = sorted({"order_failures", "reconciliation", "slippage"} & set(self.kill.active))
        age = time.time() - self.sync_ts if self.sync_ts else None
        if not self.can_trade:
            state, why = "failed", "the demo account is not verified"
        elif not self.m.reconciled:
            state, why = "degraded", "local state is not reconciled with the exchange"
        elif bad or "manage" in self.task_errors:
            state, why = "degraded", ", ".join(bad) or self.task_errors["manage"]["error"]
        elif age is not None and age > 30:
            state, why = "degraded", f"last reconciliation {age:.0f}s ago"
        else:
            state, why = "operational", "reconciled with the exchange"
        return {"state": state, "detail": why, "pending": pending, "sync_age_s": round(age, 1) if age is not None else None}

    def risk_state(self) -> dict:
        if not self.acct:
            return {"state": "UNKNOWN", "usage": 0, "reasons": ["no account data"], "parts": {}}
        return risk_state(self.acct.portfolio(), self.s.risk, sorted(self.kill.active), sorted(self.m.foreign), self.corr.get)

    def account_view(self) -> dict:
        if not self.acct:
            return {}
        p, w = self.acct.portfolio(), self.acct.wallet
        return {"balance": self.s.risk.starting_balance + self.acct.realised, "equity": p.equity, "available": p.available,
                "used_margin": sum(x.margin for x in p.positions), "unrealised": self.acct.unrealised, "realised": self.acct.realised,
                "daily_pnl": p.equity - p.day_start, "day_start": p.day_start, "peak": p.peak,
                "account_equity": w.equity if w else None, "total_pnl": p.equity - self.s.risk.starting_balance, "starting_balance": self.s.risk.starting_balance}

    def risk_view(self) -> dict:
        rc = self.s.risk
        base = {"limits": rc.model_dump(), "kill_switches": self.kill.status(), "entries_enabled": bool(self.m) and self.entries_enabled,
                "block_reason": self.entry_block_reason() if self.m else "engine not ready", "reconciled": bool(self.m and self.m.reconciled),
                "foreign_positions": sorted(self.m.foreign) if self.m else []}
        return base | {"state": self.risk_state(), "exposure": exposure(self.acct.portfolio()) if self.acct else None}

    def status(self) -> dict:
        now = time.time()
        return {"environment": self.s.environment, "mode": self.mode, "phase": self.phase, "phase_symbol": self.phase_symbol,
                "ready": self.ready, "startup_error": self.startup_error, "demo": self.report.as_dict(), "can_trade": self.can_trade,
                "entries_enabled": bool(self.m) and self.entries_enabled, "block_reason": self.entry_block_reason() if self.m else "engine not ready",
                "uptime_s": round(now - self.started), "ticker_age_s": round(now - self.ticker_ts, 1) if self.ticker_ts else None,
                "latency_ms": round(self.rest.latency_ms), "api_errors": self.rest.error_count(self.s.risk.api_error_window_s),
                "ws": {"connected": bool(self.public and self.public.connected), "private": bool(self.private and self.private.connected),
                       "streams": self.public.status() if self.public else []},
                "ai": self.ai.status(), "progress": self.progress, "lists": self.lists() if self.ready else {}, "btc": self.btc,
                "kill": sorted(self.kill.active), "tasks": self.task_errors, "base_tf": self.s.base_tf, "account": self.account_view(),
                "server_time": now, "execution": self.execution_view(), "risk": self.risk_state(),
                "simulator": self.s.is_simulator}
