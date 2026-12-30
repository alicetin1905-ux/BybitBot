"""Independent risk engine. Pure functions: nothing outside this module can produce an order quantity."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal

from app.config import ExitConfig, RiskConfig
from app.market.universe import Spec


@dataclass
class Costs:
    taker: float
    maker: float
    slippage: float  # fraction per side
    funding_rate: float = 0.0  # signed current rate
    funding_periods: float = 2.0


@dataclass
class Candidate:
    symbol: str
    side: str
    entry: float
    stop: float
    spec: Spec
    maker_entry: bool = False
    turnover_24h: float | None = None


@dataclass
class OpenRisk:
    """An open position or a pending entry."""
    symbol: str
    side: str
    qty: float
    entry: float
    stop: float | None
    margin: float
    price: float

    @property
    def s(self) -> int:
        return 1 if self.side == "LONG" else -1

    @property
    def notional(self) -> float:
        return self.qty * self.price

    @property
    def risk(self) -> float:
        """Loss versus entry if stopped. An unprotected position counts in full."""
        if not self.stop:
            return self.notional
        return max(0.0, (self.entry - self.stop) * self.s) * self.qty


@dataclass
class Portfolio:
    equity: float
    available: float
    day_start: float
    peak: float
    positions: list[OpenRisk] = field(default_factory=list)

    @property
    def open_risk(self) -> float:
        return sum(p.risk for p in self.positions)

    @property
    def daily_loss(self) -> float:
        return max(0.0, 1 - self.equity / self.day_start) if self.day_start > 0 else 1.0

    @property
    def drawdown(self) -> float:
        return max(0.0, 1 - self.equity / self.peak) if self.peak > 0 else 1.0


@dataclass
class Decision:
    approved: bool
    reasons: list[str]
    qty: Decimal = Decimal(0)
    leverage: float = 1
    margin: float = 0
    notional: float = 0
    risk: float = 0
    net_rr: float = 0
    cost_bps: float = 0
    liq_price: float = 0
    group_risk: float = 0
    targets: list[float] = field(default_factory=list)

    def as_dict(self) -> dict:
        d = {k: v for k, v in vars(self).items() if k != "qty"}
        return d | {"qty": str(self.qty)}


CorrFn = Callable[[str, str], float | None]


def targets(entry: float, stop: float, ex: ExitConfig) -> list[float]:
    return [entry + (entry - stop) * r for r in ex.tp_r]


def economics(c: Candidate, ex: ExitConfig, k: Costs) -> tuple[float, float, float]:
    """(loss per unit when stopped, net reward/risk, round-trip cost in bps), all including costs."""
    s = 1 if c.side == "LONG" else -1
    dist = (c.entry - c.stop) * s
    fee_in = c.entry * (k.maker if c.maker_entry else k.taker + k.slippage)
    funding = max(0.0, s * k.funding_rate) * k.funding_periods * c.entry
    loss = dist + fee_in + c.stop * (k.taker + k.slippage) + funding
    gain = sum(sh * dist * r for sh, r in zip(ex.tp_share, ex.tp_r, strict=True)) - fee_in - c.entry * k.maker - funding
    bps = (fee_in + c.entry * (k.taker + k.slippage)) / c.entry * 1e4
    return loss, gain / loss if loss > 0 else 0.0, bps


def group_risk(c: Candidate, p: Portfolio, corr: CorrFn, threshold: float) -> float:
    """Open risk that would lose together with the candidate. Unknown correlation counts as correlated."""
    s, total = 1 if c.side == "LONG" else -1, 0.0
    for o in p.positions:
        r = corr(c.symbol, o.symbol)
        if r is None or r * s * o.s >= threshold:
            total += o.risk
    return total


def evaluate(c: Candidate, p: Portfolio, rc: RiskConfig, ex: ExitConfig, k: Costs, corr: CorrFn,
             mmr: float = 0.02) -> Decision:
    why: list[str] = []
    s = 1 if c.side == "LONG" else -1
    dist = (c.entry - c.stop) * s
    if not (c.entry > 0 and c.stop > 0 and dist > 0 and p.equity > 0):
        return Decision(False, ["invalid entry, stop or equity"])
    stop_pct = dist / c.entry
    if stop_pct < rc.min_stop_pct:
        why.append(f"stop too tight ({stop_pct:.2%})")
    if stop_pct > rc.max_stop_pct:
        why.append(f"stop too wide ({stop_pct:.2%})")
    if p.daily_loss >= rc.max_daily_loss:
        why.append("daily loss limit reached")
    if p.drawdown >= rc.max_drawdown:
        why.append("drawdown limit reached")
    if len(p.positions) >= rc.max_positions:
        why.append("maximum positions open")
    if any(o.symbol == c.symbol for o in p.positions):
        why.append("already exposed to this symbol")
    if any(not o.stop for o in p.positions):
        why.append("an open position has no stop")
    loss_u, rr, bps = economics(c, ex, k)
    if rr < rc.min_reward_risk:
        why.append(f"net reward/risk too low ({rr:.2f} < {rc.min_reward_risk})")

    grp = group_risk(c, p, corr, rc.group_correlation)
    room = min(rc.risk_per_trade, rc.max_portfolio_risk - p.open_risk / p.equity, rc.max_group_risk - grp / p.equity,
               max(0.0, rc.max_daily_loss - p.daily_loss))  # one stop-out cannot take us past the daily limit
    if room < rc.risk_per_trade * 0.5:
        why.append(f"insufficient risk capacity (portfolio {p.open_risk / p.equity:.1%}, group {grp / p.equity:.1%})")
    if why:
        return Decision(False, why, net_rr=rr, cost_bps=bps, group_risk=grp)

    qty = room * p.equity / loss_u
    # Leverage only determines margin. It is capped so that liquidation sits well beyond the stop.
    lev = min(rc.max_leverage, c.spec.max_leverage, 1 / (2 * stop_pct + mmr))
    lev = max(1.0, float(int(lev / c.spec.leverage_step + 1e-9) * c.spec.leverage_step))
    lev = float(int(lev)) if lev >= 1 else 1.0
    used = sum(o.margin for o in p.positions)
    margin_room = min(p.available, p.equity * rc.max_margin_utilisation - used)
    gross_room = p.equity * rc.max_leverage - sum(o.notional for o in p.positions)
    caps = [max(0.0, margin_room) * 0.98 * lev / c.entry, max(0.0, gross_room) / c.entry, float(c.spec.max_mkt_qty)]
    if c.turnover_24h:
        caps.append(c.turnover_24h * rc.max_turnover_share / c.entry)
    q = c.spec.round_qty(min(qty, *caps))
    notional = float(q) * c.entry
    risk = float(q) * loss_u
    if q < c.spec.min_qty or notional < float(c.spec.min_notional):
        return Decision(False, ["size below exchange minimum"], net_rr=rr, cost_bps=bps, group_risk=grp)
    if risk < 0.25 * rc.risk_per_trade * p.equity:
        return Decision(False, ["size limited too far by margin or liquidity"], net_rr=rr, cost_bps=bps, group_risk=grp)
    liq = c.entry * (1 - s * (1 / lev - mmr))
    if lev > 1 and (c.stop - liq) * s <= 0:
        return Decision(False, ["liquidation would precede the stop"], net_rr=rr, cost_bps=bps)
    # Final invariants, independent of the arithmetic above.
    if risk > rc.risk_per_trade * p.equity * 1.0001 or notional / lev > p.available + 1e-9:
        return Decision(False, ["internal sizing invariant violated"])
    return Decision(True, [], q, lev, notional / lev, notional, risk, rr, bps, max(liq, 0.0), grp, targets(c.entry, c.stop, ex))


def largest_group(p: Portfolio, corr: CorrFn, threshold: float) -> float:
    """Largest open risk that would be lost together, measured around each open position."""
    best = 0.0
    for a in p.positions:
        t = a.risk
        for b in p.positions:
            if b is not a and ((r := corr(a.symbol, b.symbol)) is None or r * a.s * b.s >= threshold):
                t += b.risk
        best = max(best, t)
    return best


def risk_state(p: Portfolio, rc: RiskConfig, kills: list[str], foreign: list[str], corr: CorrFn) -> dict:
    """Summary for the dashboard. It decides nothing: entries are blocked by kill switches and `evaluate`."""
    e = p.equity if p.equity > 0 else 1
    parts = {"daily_loss": p.daily_loss / rc.max_daily_loss, "drawdown": p.drawdown / rc.max_drawdown,
             "open_risk": p.open_risk / e / rc.max_portfolio_risk, "group_risk": largest_group(p, corr, rc.group_correlation) / e / rc.max_group_risk,
             "margin": sum(o.margin for o in p.positions) / e / rc.max_margin_utilisation, "positions": len(p.positions) / rc.max_positions}
    loss, full = max(parts["daily_loss"], parts["drawdown"]), [k for k in ("open_risk", "group_risk", "margin", "positions") if parts[k] >= .999]
    bare = [o.symbol for o in p.positions if o.stop is None]
    why = [f"kill switch {k}" for k in kills] + [f"{x} has no stop" for x in bare] + [f"{x} was not opened by this engine" for x in foreign]
    why += [f"{k} at {parts[k]:.0%} of its limit" for k in ("daily_loss", "drawdown") if parts[k] >= .5] + [f"{k} capacity is used up" for k in full]
    state = ("TRADING HALTED" if kills else "HIGH RISK" if bare or foreign or loss >= .8 else "WARNING" if loss >= .5 or full else "SAFE")
    return {"state": state, "usage": max(parts.values()), "parts": parts, "reasons": why}


def exposure(p: Portfolio) -> dict:
    lg = sum(o.notional for o in p.positions if o.s > 0)
    sh = sum(o.notional for o in p.positions if o.s < 0)
    e = p.equity or 1
    return {"open_risk": p.open_risk, "open_risk_pct": p.open_risk / e, "long": lg, "short": sh, "gross_x": (lg + sh) / e,
            "net_x": (lg - sh) / e, "margin": sum(o.margin for o in p.positions),
            "margin_pct": sum(o.margin for o in p.positions) / e, "daily_loss": p.daily_loss, "drawdown": p.drawdown,
            "concentration": max((o.notional for o in p.positions), default=0) / (lg + sh) if lg + sh else 0}
