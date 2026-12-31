"""Database models and access (PostgreSQL in production, SQLite for development and tests)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    delete,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

Json = JSON().with_variant(JSONB(), "postgresql")
BigId = BigInteger().with_variant(Integer, "sqlite")


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: Json, list[Any]: Json, datetime: DateTime(timezone=True)}


class IdMixin:
    id: Mapped[int] = mapped_column(BigId, primary_key=True, autoincrement=True)


class TsMixin(IdMixin):
    ts: Mapped[datetime] = mapped_column(default=utcnow, index=True)


class SystemConfig(Base):
    __tablename__ = "system_config"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict[str, Any]]
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class MarketInstrument(Base):
    __tablename__ = "market_instruments"
    symbol: Mapped[str] = mapped_column(String(40), primary_key=True)
    status: Mapped[str] = mapped_column(String(24), index=True)
    spec: Mapped[dict[str, Any]]
    first_seen: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class MarketSnapshot(TsMixin, Base):
    __tablename__ = "market_snapshots"
    symbol: Mapped[str] = mapped_column(String(40))
    price: Mapped[float]
    data: Mapped[dict[str, Any]]
    __table_args__ = (Index("ix_snap_symbol_ts", "symbol", "ts"),)


class CandleRow(Base):
    __tablename__ = "candles"
    symbol: Mapped[str] = mapped_column(String(40), primary_key=True)
    tf: Mapped[str] = mapped_column(String(4), primary_key=True)
    start: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    o: Mapped[float]
    h: Mapped[float]
    l: Mapped[float]  # noqa: E741
    c: Mapped[float]
    v: Mapped[float]
    turnover: Mapped[float]


class MarketRegime(TsMixin, Base):
    __tablename__ = "market_regimes"
    symbol: Mapped[str] = mapped_column(String(40))
    regime: Mapped[str] = mapped_column(String(32))
    data: Mapped[dict[str, Any]]
    __table_args__ = (Index("ix_regime_symbol_ts", "symbol", "ts"),)


class StrategySignal(TsMixin, Base):
    __tablename__ = "strategy_signals"
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    strategy: Mapped[str] = mapped_column(String(24))
    side: Mapped[str] = mapped_column(String(5))
    bar: Mapped[int] = mapped_column(BigInteger)
    entry: Mapped[float]
    stop: Mapped[float]
    status: Mapped[str] = mapped_column(String(24))
    data: Mapped[dict[str, Any]]


class OpportunityScore(TsMixin, Base):
    __tablename__ = "opportunity_scores"
    signal_id: Mapped[int] = mapped_column(ForeignKey("strategy_signals.id", ondelete="CASCADE"), index=True)
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    score: Mapped[float]
    components: Mapped[dict[str, Any]]


class AiAnalysis(TsMixin, Base):
    __tablename__ = "ai_analyses"
    signal_id: Mapped[int | None] = mapped_column(ForeignKey("strategy_signals.id", ondelete="SET NULL"), index=True)
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    decision: Mapped[str] = mapped_column(String(10))
    confidence: Mapped[float]
    status: Mapped[str] = mapped_column(String(24))
    model: Mapped[str] = mapped_column(String(64))
    data: Mapped[dict[str, Any]]


class AgentAnalysis(TsMixin, Base):
    __tablename__ = "agent_analyses"
    analysis_id: Mapped[int] = mapped_column(ForeignKey("ai_analyses.id", ondelete="CASCADE"), index=True)
    agent: Mapped[str] = mapped_column(String(24))
    stance: Mapped[str] = mapped_column(String(10))
    confidence: Mapped[float]
    data: Mapped[dict[str, Any]]


class PositionRow(IdMixin, Base):
    """Managed position: the bot's durable intent and state for one trade."""
    __tablename__ = "positions"
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    mode: Mapped[str] = mapped_column(String(12))
    state: Mapped[str] = mapped_column(String(16), index=True)  # PENDING_ENTRY | OPEN | CLOSED | FAILED
    side: Mapped[str] = mapped_column(String(5))
    strategy: Mapped[str] = mapped_column(String(24))
    strategy_version: Mapped[str] = mapped_column(String(24))
    regime: Mapped[str] = mapped_column(String(32))
    signal_id: Mapped[int | None]
    entry_link_id: Mapped[str] = mapped_column(String(36), unique=True)
    planned_qty: Mapped[float]
    qty: Mapped[float] = mapped_column(default=0)
    open_qty: Mapped[float] = mapped_column(default=0)
    planned_entry: Mapped[float]
    entry: Mapped[float] = mapped_column(default=0)
    initial_stop: Mapped[float]
    stop: Mapped[float]
    leverage: Mapped[float]
    margin: Mapped[float] = mapped_column(default=0)
    initial_risk: Mapped[float]
    score: Mapped[float]
    opened_at: Mapped[datetime] = mapped_column(default=utcnow, index=True)
    closed_at: Mapped[datetime | None]
    close_reason: Mapped[str] = mapped_column(String(40), default="")
    plan: Mapped[dict[str, Any]]


class OrderRow(TsMixin, Base):
    __tablename__ = "orders"
    position_id: Mapped[int | None] = mapped_column(ForeignKey("positions.id"), index=True)
    link_id: Mapped[str] = mapped_column(String(36), unique=True)
    order_id: Mapped[str] = mapped_column(String(64), default="", index=True)
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    side: Mapped[str] = mapped_column(String(5))
    type: Mapped[str] = mapped_column(String(12))
    purpose: Mapped[str] = mapped_column(String(12))
    qty: Mapped[float]
    price: Mapped[float | None]
    filled_qty: Mapped[float] = mapped_column(default=0)
    avg_price: Mapped[float] = mapped_column(default=0)
    status: Mapped[str] = mapped_column(String(24))
    reduce_only: Mapped[bool] = mapped_column(default=False)
    error: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class OrderFill(TsMixin, Base):
    __tablename__ = "order_fills"
    exec_id: Mapped[str] = mapped_column(String(80), unique=True)
    position_id: Mapped[int | None] = mapped_column(ForeignKey("positions.id"), index=True)
    order_id: Mapped[str] = mapped_column(String(64), index=True)
    link_id: Mapped[str] = mapped_column(String(36), default="")
    symbol: Mapped[str] = mapped_column(String(40))
    side: Mapped[str] = mapped_column(String(5))
    kind: Mapped[str] = mapped_column(String(16))
    qty: Mapped[float]
    price: Mapped[float]
    fee: Mapped[float]


class Trade(IdMixin, Base):
    __tablename__ = "trades"
    position_id: Mapped[int] = mapped_column(ForeignKey("positions.id"), unique=True)
    mode: Mapped[str] = mapped_column(String(12), index=True)
    symbol: Mapped[str] = mapped_column(String(40), index=True)
    side: Mapped[str] = mapped_column(String(5))
    strategy: Mapped[str] = mapped_column(String(24), index=True)
    regime: Mapped[str] = mapped_column(String(32))
    entry: Mapped[float]
    exit: Mapped[float]
    qty: Mapped[float]
    leverage: Mapped[float]
    margin: Mapped[float]
    initial_risk: Mapped[float]
    fees: Mapped[float]
    funding: Mapped[float]
    slippage_bps: Mapped[float]
    gross_pnl: Mapped[float]
    net_pnl: Mapped[float]
    r_multiple: Mapped[float]
    result: Mapped[str] = mapped_column(String(12))
    exit_reason: Mapped[str] = mapped_column(String(40))
    score: Mapped[float]
    opened_at: Mapped[datetime]
    closed_at: Mapped[datetime] = mapped_column(index=True)
    data: Mapped[dict[str, Any]]


class TradeReview(TsMixin, Base):
    __tablename__ = "trade_reviews"
    trade_id: Mapped[int] = mapped_column(ForeignKey("trades.id", ondelete="CASCADE"), index=True)
    source: Mapped[str] = mapped_column(String(16))
    data: Mapped[dict[str, Any]]


class RiskEvent(TsMixin, Base):
    __tablename__ = "risk_events"
    kind: Mapped[str] = mapped_column(String(32), index=True)
    severity: Mapped[str] = mapped_column(String(10))
    message: Mapped[str] = mapped_column(Text)
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)


class SystemEvent(TsMixin, Base):
    __tablename__ = "system_events"
    kind: Mapped[str] = mapped_column(String(32), index=True)
    level: Mapped[str] = mapped_column(String(10))
    message: Mapped[str] = mapped_column(Text)
    data: Mapped[dict[str, Any]] = mapped_column(default=dict)


class BacktestRun(TsMixin, Base):
    __tablename__ = "backtest_runs"
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(24))
    status: Mapped[str] = mapped_column(String(12))
    config: Mapped[dict[str, Any]]
    error: Mapped[str] = mapped_column(Text, default="")


class BacktestResult(IdMixin, Base):
    __tablename__ = "backtest_results"
    run_id: Mapped[int] = mapped_column(ForeignKey("backtest_runs.id", ondelete="CASCADE"), index=True)
    segment: Mapped[str] = mapped_column(String(40))
    metrics: Mapped[dict[str, Any]]


class StrategyVersion(IdMixin, Base):
    __tablename__ = "strategy_versions"
    strategy: Mapped[str] = mapped_column(String(24), index=True)
    version: Mapped[str] = mapped_column(String(24))
    params: Mapped[dict[str, Any]]
    status: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    __table_args__ = (Index("ux_strategy_version", "strategy", "version", unique=True),)


class PerformanceMetric(TsMixin, Base):
    __tablename__ = "performance_metrics"
    mode: Mapped[str] = mapped_column(String(12), index=True)
    equity: Mapped[float] = mapped_column(Float)
    data: Mapped[dict[str, Any]]


class Liquidation(TsMixin, Base):
    """Reported by the exchange while the bot was running. For display only."""
    __tablename__ = "liquidations"
    symbol: Mapped[str] = mapped_column(String(40))
    side: Mapped[str] = mapped_column(String(5))  # of the liquidated position
    price: Mapped[float]
    usdt: Mapped[float]


class LiquidationCheck(TsMixin, Base):
    """How well the estimated levels matched the reported liquidations of one hour. 0.5 is what chance gives. `ts` is the hour."""
    __tablename__ = "liquidation_checks"
    symbol: Mapped[str] = mapped_column(String(40))
    side: Mapped[str] = mapped_column(String(5))
    events: Mapped[int]
    score: Mapped[float]


class ShadowTrade(TsMixin, Base):
    """What a signal would have become, whether or not the bot traded it. Never read by a decision."""
    __tablename__ = "shadow_trades"
    symbol: Mapped[str] = mapped_column(String(40))
    strategy: Mapped[str] = mapped_column(String(24))
    side: Mapped[str] = mapped_column(String(5))
    tf: Mapped[str] = mapped_column(String(4))
    bar: Mapped[int] = mapped_column(BigInteger, index=True)
    entry: Mapped[float]
    stop: Mapped[float]
    score: Mapped[float | None]
    status: Mapped[str] = mapped_column(String(24))  # what the bot did with it
    ai_decision: Mapped[str] = mapped_column(String(10), default="")  # empty: the AI gave no answer
    ai_confidence: Mapped[float | None]
    state: Mapped[str] = mapped_column(String(10), default="OPEN", index=True)  # OPEN | CLOSED | NO_FILL | NO_DATA
    r: Mapped[float | None]
    closed: Mapped[int | None] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(String(40), default="")
    __table_args__ = (Index("ux_shadow_signal", "symbol", "strategy", "side", "tf", "bar", unique=True),)


RETENTION_DAYS = {Liquidation: 3, LiquidationCheck: 90, CandleRow: 120, MarketSnapshot: 14, MarketRegime: 30, SystemEvent: 60, StrategySignal: 180,
                  PerformanceMetric: 400}


class Database:
    def __init__(self, url: str):
        kw: dict[str, Any] = {"pool_pre_ping": True}
        if url.startswith("sqlite"):
            kw["connect_args"] = {"timeout": 30}
        self.engine: AsyncEngine = create_async_engine(url, **kw)
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)

    async def create_all(self) -> None:
        async with self.engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)

    async def ping(self) -> bool:
        try:
            async with self.engine.connect() as c:
                await c.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    async def add(self, obj):
        async with self.session() as s:
            s.add(obj)
            await s.commit()
            return obj

    async def save(self, obj):
        async with self.session() as s:
            obj = await s.merge(obj)
            await s.commit()
            return obj

    async def rows(self, stmt) -> list:
        async with self.session() as s:
            return list((await s.scalars(stmt)).all())

    async def get_config(self, key: str, default: dict | None = None) -> dict | None:
        async with self.session() as s:
            row = await s.get(SystemConfig, key)
            return row.value if row else default

    async def set_config(self, key: str, value: dict) -> None:
        await self.save(SystemConfig(key=key, value=value, updated_at=utcnow()))

    async def upsert_candles(self, rows: list[dict]) -> None:
        if not rows:
            return
        if self.engine.dialect.name == "postgresql":
            from sqlalchemy.dialects.postgresql import insert
        else:
            from sqlalchemy.dialects.sqlite import insert
        async with self.session() as s:
            for i in range(0, len(rows), 500):
                st = insert(CandleRow).values(rows[i:i + 500])
                await s.execute(st.on_conflict_do_update(
                    index_elements=["symbol", "tf", "start"],
                    set_={k: st.excluded[k] for k in ("o", "h", "l", "c", "v", "turnover")}))
            await s.commit()

    async def apply_retention(self) -> None:
        now = utcnow()
        async with self.session() as s:
            for model, days in RETENTION_DAYS.items():
                cut = now - timedelta(days=days)
                if model is CandleRow:
                    await s.execute(delete(model).where(CandleRow.start < int(cut.timestamp() * 1000)))
                else:
                    await s.execute(delete(model).where(model.ts < cut))
            await s.commit()

    async def close(self) -> None:
        await self.engine.dispose()


