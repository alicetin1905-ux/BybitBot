"""Operator command line: python -m app.cli <command>"""
from __future__ import annotations

import argparse
import asyncio
import logging
import os
import sys
import time
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

from app.backtest import archive, research
from app.backtest.engine import Backtest, BtConfig, prepare
from app.config import Settings, get_settings
from app.db import BacktestResult, BacktestRun, Database
from app.exchange.guard import verify_demo
from app.exchange.rest import BybitError, BybitRest, TransportError
from app.execution.broker import BybitBroker, OrderReq
from app.market.universe import Ticker, Universe
from app.quant.strategies import LIBRARY


def say(ok: bool, name: str, detail: str = "") -> bool:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}{': ' + detail if detail else ''}")
    return ok


async def preflight(s: Settings) -> bool:
    """Read-only checks. Places no orders."""
    print(f"environment: {s.environment} ({s.bybit_rest_url})")
    db, rest, good = Database(s.database_url), BybitRest(s), True
    try:
        good &= say(await db.ping(), "database")
        good &= say(bool(s.dashboard_password.get_secret_value()), "dashboard password set")
        if s.trading_mode == "demo":
            for k, (ok, d) in (await verify_demo(rest, s)).checks.items():
                good &= say(ok, k, d)
        try:
            await rest.sync_time()
            now = time.time()
            tk = {d["symbol"]: Ticker.parse(d, now) for d in await rest.tickers()}
            u = Universe()
            u.update(await rest.instruments(), tk, s, rest.now_ms())
            good &= say(len(u.eligible) > 0, "market data", f"{len(u.specs)} USDT perpetuals, {len(u.eligible)} eligible")
        except (BybitError, TransportError) as e:
            good &= say(False, "market data", str(e))
        from app.ai.provider import AIError, make_provider
        if ai := make_provider(s):
            from app.ai.agents import FINAL
            from app.ai.schemas import FinalDecision
            try:
                r = await ai.complete(FINAL, '{"connectivity_test":true,"setup":null,"reports":null}', FinalDecision, "low")
                good &= say(True, "AI provider", f"{s.ai_model} answered {r.decision}" + (" through Claude Code" if s.ai_provider == "claude_code" else ""))
            except AIError as e:
                good &= say(False, "AI provider", str(e))
        else:
            print("[INFO] AI provider not configured: quantitative rules only, with the higher score threshold")
    finally:
        await rest.close()
        await db.close()
    print("preflight passed" if good else "preflight FAILED")
    return good


async def demo_smoke(s: Settings, symbol: str) -> bool:
    """Opens and closes one minimum-size position on the demo account and verifies every step."""
    rest = BybitRest(s)
    b, link, good = BybitBroker(rest), f"smoke-{uuid.uuid4().hex[:12]}", True
    try:
        if s.trading_mode != "demo" or not (await verify_demo(rest, s)).ok:
            return say(False, "demo account not verified; run preflight")
        await b.prepare()
        if symbol in await b.positions():
            return say(False, f"{symbol} already has a position; choose another symbol")
        t = next(Ticker.parse(d, time.time()) for d in await rest.tickers() if d["symbol"] == symbol)
        u = Universe()
        u.update(await rest.instruments(), {symbol: t}, s, rest.now_ms())
        sp = u.specs[symbol]
        q = sp.min_qty
        while float(q) * t.last < float(sp.min_notional) * 1.1:
            q += sp.qty_step
        await b.set_leverage(symbol, 1)
        stop = sp.round_price(t.last * .95, "down")
        await b.place(OrderReq(symbol, "Buy", Decimal(q), f"{link}-E", None, stop=stop))
        await asyncio.sleep(2)
        o, p = await b.get_order(symbol, f"{link}-E"), (await b.positions()).get(symbol)
        good &= say(bool(o and o.status == "Filled"), "entry filled", f"{o.filled} @ {o.avg_price}" if o else "order not found")
        good &= say(bool(p and p.stop and abs(p.stop - float(stop)) < float(sp.tick)), "stop loss attached", str(p.stop if p else None))
        if p:
            tp = sp.round_price(t.last * 1.05, "up")
            await b.place(OrderReq(symbol, "Sell", Decimal(q), f"{link}-T", tp, reduce_only=True, post_only=True))
            await asyncio.sleep(1)
            good &= say(any(x.link_id == f"{link}-T" for x in await b.open_orders()), "reduce-only target accepted")
            await b.cancel(symbol, f"{link}-T")
            await b.set_stop(symbol, sp.round_price(t.last * .96, "down"))
            await b.place(OrderReq(symbol, "Sell", Decimal(q), f"{link}-X", None, reduce_only=True))
            await asyncio.sleep(2)
        good &= say(symbol not in await b.positions(), "position closed")
        good &= say(len(await b.fills(symbol, rest.now_ms() - 60_000)) >= 2, "executions recorded")
    except (BybitError, TransportError) as e:
        good = say(False, "exchange", f"{e} - check the demo account for a leftover {symbol} position")
    finally:
        await rest.close()
    print("smoke test passed" if good else "smoke test FAILED")
    return good


def study(s: Settings, c: dict, workers: int) -> dict[str, dict]:
    start, end = date.fromisoformat(c["start"]), date.fromisoformat(c["end"])
    data = archive.load(Path(s.data_dir) / c.get("dataset", "mt4"), c.get("symbols") or None)
    if not data:
        raise FileNotFoundError(f"no candles in {s.data_dir}/{c.get('dataset', 'mt4')}: run the download command first")
    tf = c.get("tf") or s.base_tf
    if int(tf) < 15:
        raise ValueError(f"the archive holds 15m candles; a {tf}m study is not possible, choose 15, 30 or 60")
    p = prepare(data, tf)
    a, b = max(research.ms(start), p.t0), min(research.ms(end), p.t1)
    base = {"min_score": c.get("min_score", 70), "strategies": c.get("strategies") or list(LIBRARY)}
    if c["kind"] == "walk_forward":
        r = research.walk_forward(p, s, a, b, workers=workers)
        return {"out_of_sample": r["out_of_sample"], "folds": {"table": r["folds"]}}
    if c["kind"] == "sensitivity":
        return {"sensitivity": {"table": research.sensitivity(p, s, a, b, base, workers)}}
    out = {}
    split = a + int((b - a) * .7) // p.ms * p.ms
    for name, x, y in (("full", a, b), ("in_sample", a, split), ("out_of_sample", split, b)):
        bt = Backtest(p, s, BtConfig(**base), x, y)
        m, step = bt.run(), max(1, len(bt.equity) // 800)
        out[name] = m | {"equity": bt.equity[::step]}
    return out


async def run_backtest(s: Settings, run_id: int, workers: int) -> bool:
    db = Database(s.database_url)
    try:
        r = (await db.rows(select(BacktestRun).where(BacktestRun.id == run_id)))[0]
        try:
            for seg, m in (await asyncio.to_thread(study, s, r.config, workers)).items():
                await db.add(BacktestResult(run_id=r.id, segment=seg, metrics=m))
            r.status = "DONE"
        except Exception as e:
            r.status, r.error = "FAILED", f"{type(e).__name__}: {e}"[:2000]
        await db.save(r)
        print(f"run {r.id}: {r.status} {r.error}")
        return r.status == "DONE"
    finally:
        await db.close()


async def new_backtest(s: Settings, a: argparse.Namespace) -> bool:
    db = Database(s.database_url)
    c = {"kind": a.kind, "start": a.start, "end": a.end, "dataset": a.dataset, "tf": a.tf, "min_score": a.min_score,
         "strategies": a.strategies.split(",") if a.strategies else list(LIBRARY), "symbols": a.symbols.split(",") if a.symbols else []}
    r = await db.add(BacktestRun(name=a.name or f"{a.kind} {a.start}..{a.end}", kind=a.kind, status="RUNNING", config=c))
    await db.close()
    return await run_backtest(s, r.id, a.workers)


def main() -> None:
    logging.basicConfig(level="INFO", format="%(message)s")
    logging.getLogger("httpx").setLevel("WARNING")
    ap = argparse.ArgumentParser(prog="python -m app.cli")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("preflight", help="verify configuration, database, demo account and market data (read-only)")
    x = sub.add_parser("demo-smoke", help="place and close one minimum-size demo order")
    x.add_argument("--symbol", default="XRPUSDT")
    x.add_argument("--yes", action="store_true", help="confirm that a demo order may be placed")
    x = sub.add_parser("download", help="download historical candles from public.bybit.com")
    x.add_argument("--kind", choices=["mt4", "ticks"], default="mt4")
    x.add_argument("--start", default="2022-01-01")
    x.add_argument("--end", default=str(datetime.now(UTC).date()))
    x.add_argument("--symbols", default="")
    x.add_argument("--out", default="mt4")
    x = sub.add_parser("backtest", help="run a study and store the result")
    x.add_argument("--kind", choices=["single", "walk_forward", "sensitivity"], default="single")
    x.add_argument("--start", required=True)
    x.add_argument("--end", required=True)
    x.add_argument("--dataset", default="mt4")
    x.add_argument("--tf", default="")
    x.add_argument("--min-score", type=float, default=70)
    x.add_argument("--strategies", default="")
    x.add_argument("--symbols", default="")
    x.add_argument("--name", default="")
    x.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    x = sub.add_parser("run-backtest", help="execute a queued run (used by the API)")
    x.add_argument("id", type=int)
    x.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    a = ap.parse_args()
    s = get_settings()
    if a.cmd == "preflight":
        ok = asyncio.run(preflight(s))
    elif a.cmd == "demo-smoke":
        if not a.yes:
            sys.exit("this places a small order on the demo account; add --yes to confirm")
        ok = asyncio.run(demo_smoke(s, a.symbol))
    elif a.cmd == "download":
        asyncio.run(archive.download(Path(s.data_dir) / a.out, a.kind, [q for q in a.symbols.split(",") if q],
                                     date.fromisoformat(a.start), date.fromisoformat(a.end)))
        ok = True
    elif a.cmd == "backtest":
        ok = asyncio.run(new_backtest(s, a))
    else:
        ok = asyncio.run(run_backtest(s, a.id, a.workers))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
