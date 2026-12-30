"""Kill switches. An active switch blocks new entries only; position management always continues."""
from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass

# kind -> requires a deliberate operator reset
KINDS = {"daily_loss": False, "drawdown": True, "api_errors": False, "stale_data": False, "order_failures": True,
         "slippage": True, "volatility": False, "reconciliation": True, "invalid_exposure": False, "emergency": True}


@dataclass
class Trip:
    kind: str
    message: str
    since: float


class KillSwitches:
    def __init__(self, on_change: Callable[[str, str, bool], Awaitable[None]] | None = None):
        self.active: dict[str, Trip] = {}
        self.on_change = on_change

    async def trip(self, kind: str, message: str) -> None:
        if kind not in KINDS:
            raise KeyError(kind)
        if kind not in self.active:
            self.active[kind] = Trip(kind, message, time.time())
            if self.on_change:
                await self.on_change(kind, message, True)

    async def clear(self, kind: str, manual: bool = False) -> bool:
        if kind not in self.active or (KINDS[kind] and not manual):
            return False
        t = self.active.pop(kind)
        if self.on_change:
            await self.on_change(kind, t.message, False)
        return True

    async def set(self, kind: str, bad: bool, message: str = "") -> None:
        if bad:
            await self.trip(kind, message)
        else:
            await self.clear(kind)

    @property
    def blocked(self) -> bool:
        return bool(self.active)

    def dump(self) -> dict:
        return {k: asdict(v) for k, v in self.active.items()}

    def load(self, d: dict) -> None:
        self.active = {k: Trip(**v) for k, v in d.items() if k in KINDS}

    def status(self) -> list[dict]:
        return [{"kind": k, "active": k in self.active, "manual_reset": m,
                 "message": self.active[k].message if k in self.active else "",
                 "since": self.active[k].since if k in self.active else None} for k, m in KINDS.items()]
