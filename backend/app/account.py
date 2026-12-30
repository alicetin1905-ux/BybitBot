"""Bot capital: starting balance plus the bot's own results, never more than the exchange account holds."""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import func, select

from app.config import Settings
from app.db import Database, Trade
from app.execution.broker import Wallet
from app.execution.manager import TradeManager
from app.risk.engine import OpenRisk, Portfolio


class Account:
    def __init__(self, s: Settings, db: Database, m: TradeManager):
        self.s, self.db, self.m = s, db, m
        self.key = f"account:{m.broker.name}"
        self.wallet: Wallet | None = None
        self.realised = 0.0
        self.day = ""
        self.day_start = self.peak = s.risk.starting_balance

    async def load(self) -> None:
        st = await self.db.get_config(self.key) or {}
        self.day, self.day_start = st.get("day", ""), st.get("day_start", self.day_start)
        self.peak = st.get("peak", self.peak)
        await self.refresh_realised()

    async def refresh_realised(self) -> None:
        async with self.db.session() as ses:
            q = select(func.coalesce(func.sum(Trade.net_pnl), 0.0)).where(Trade.mode == self.m.broker.name)
            self.realised = float(await ses.scalar(q))

    @property
    def unrealised(self) -> float:
        return sum(p.upl for k, p in self.m.positions.items() if k in self.m.rows)

    @property
    def equity(self) -> float:
        e = self.s.risk.starting_balance + self.realised + self.m.partial_realised() + self.unrealised
        return min(e, self.wallet.equity) if self.wallet else e

    async def update(self) -> None:
        self.wallet = await self.m.broker.wallet()
        e, day = self.equity, datetime.now(UTC).date().isoformat()
        changed = False
        if day != self.day:
            self.day, self.day_start, changed = day, e, True
        if e > self.peak:
            self.peak, changed = e, True
        if changed:
            await self.db.set_config(self.key, {"day": self.day, "day_start": self.day_start, "peak": self.peak})

    async def reset_peak(self) -> None:
        self.peak = self.equity
        await self.db.set_config(self.key, {"day": self.day, "day_start": self.day_start, "peak": self.peak})

    def portfolio(self) -> Portfolio:
        ps = [OpenRisk(k, p.side, p.qty, p.entry, p.stop, p.margin, p.mark or p.entry) for k, p in self.m.positions.items()]
        for r in self.m.rows.values():
            if r.state == "PENDING_ENTRY" and r.symbol not in self.m.positions:
                ps.append(OpenRisk(r.symbol, r.side, r.planned_qty, r.planned_entry, r.stop,
                                   r.planned_qty * r.planned_entry / r.leverage, r.planned_entry))
        e = self.equity
        avail = e - sum(x.margin for x in ps)
        if self.wallet:
            avail = min(avail, self.wallet.available)
        return Portfolio(e, max(avail, 0.0), self.day_start, self.peak, ps)
