"""Six specialist analysts and a final decision agent.

The AI can confirm, veto, delay, or refine a quantitative setup. It can never create a trade in the opposite
direction, choose a size, or bypass the risk engine."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass, field

from app.ai.provider import AIError, Budget, Provider
from app.ai.schemas import AnalystReport, CommitteeReport, FinalDecision, TradeReviewReport
from app.config import Settings

log = logging.getLogger("ai")

COMMON = """You are the {role} on a cryptocurrency perpetual-futures desk that trades a demo account.
You receive one JSON document of measured values about a proposed setup. Assess only your area: {area}
Use only the supplied values. A null value is unavailable: say so when it matters and never estimate it. Order-book sizes can be spoofed, so treat them as context. `score` ranks setups and is not a probability. Values suffixed `_atr` are in ATR units and `_rank` are percentiles over 200 bars. Take the opposite or neutral stance whenever the evidence supports it; the desk gains nothing from agreement. Set veto only for a disqualifying problem in your area."""

ANALYSTS = {
    "trend": ("Trend Analyst", "trend, market structure, timeframe alignment and directional bias."),
    "momentum": ("Momentum Analyst", "volume, momentum, acceleration, exhaustion and relative strength."),
    "liquidity": ("Liquidity Analyst", "spread, depth, order-book imbalance, visible concentrations, sweeps, open "
                                       "interest and funding."),
    "regime": ("Market Regime Analyst", "trend conditions, volatility, instability, BTC context, and whether this "
                                        "strategy suits the regime."),
    "risk": ("Risk Analyst", "stop distance versus volatility and structure, reward-to-risk after costs, daily loss, "
                             "drawdown and portfolio risk."),
    "correlation": ("Correlation Analyst", "influence of BTC on this market, size of its correlation group, correlation with open "
                                           "positions and the risk already concentrated in the same group.")}

FINAL = """You are the Final Decision Agent of a cryptocurrency perpetual-futures desk that trades a demo account.
You receive the measured setup and the reports of six specialists. Weigh the evidence behind each report instead of counting votes.
- Return the proposed side only when the evidence supports entering now.
- Return WAIT when the idea is sound but timing, extension or missing data argues against entering now.
- Return NO_TRADE when the thesis is weak, the specialists conflict materially, or costs outweigh the setup. Passing is always acceptable.
Never return the side opposite to the proposal; use NO_TRADE. Lower your confidence for every material disagreement or missing input. Propose stop_price only if a supplied structural level clearly makes a better stop than the proposed one. Position size is not yours to decide."""

# One call instead of seven. The reports are then no longer independent of each other, and the dashboard says so.
COMMITTEE = COMMON.format(role="complete panel of six specialists and the Final Decision Agent",
                          area="fill in all six reports first, each strictly from its own area, then the decision.") + \
    "\n\nAreas:\n" + "\n".join(f"- {k} ({role}): {area}" for k, (role, area) in ANALYSTS.items()) + \
    "\n\nThen the field `final`:\n" + FINAL

# Only the wording: the enums, numbers and the judgement stay as they are.
LANGUAGE = {"en": "", "nl": "\n\nWrite every free-text field in plain Dutch that a reader without trading experience understands. "
                            "This changes only the wording, never your judgement or the values of the other fields."}

REVIEW = """You review one closed demo trade for a systematic trading desk. Judge the process with the information available at entry, separately from the outcome: a losing trade can be well executed and a winning one poor. Use only the supplied values. One trade proves nothing, so phrase any suggested change as a hypothesis for backtesting, or return null."""


@dataclass
class Verdict:
    status: str  # ok | disabled | budget | <AIError kind>
    decision: str = "NO_TRADE"
    confidence: float = 0.0
    raw_confidence: float = 0.0
    rationale: str = ""
    disagreements: list[str] = field(default_factory=list)
    reports: dict[str, dict] = field(default_factory=dict)
    entry_order: str = "keep"
    stop_price: float | None = None
    latency_s: float = 0.0
    model: str = ""

    @property
    def usable(self) -> bool:
        return self.status == "ok"

    def as_dict(self) -> dict:
        return dict(vars(self))


def reconcile(side: str, final: FinalDecision, reports: dict[str, AnalystReport]) -> tuple[str, float, str]:
    """Deterministic checks on top of the model's own judgement: (decision, confidence, note)."""
    against = [k for k, r in reports.items() if r.stance not in (side, "NEUTRAL")]
    vetoes = [k for k, r in reports.items() if r.veto]
    if final.decision in ("LONG", "SHORT") and final.decision != side:
        return "NO_TRADE", 0.0, "model proposed the opposite side"
    if final.decision != side:
        return final.decision, final.confidence, ""
    if vetoes:
        return "NO_TRADE", 0.0, f"vetoed by {', '.join(vetoes)}"
    if len(against) >= 2:
        return "NO_TRADE", 0.0, f"{', '.join(against)} oppose the trade"
    conf = final.confidence * (0.8 if against else 1.0) * (1 - 0.1 * (len(ANALYSTS) - len(reports)))
    backing = [r.confidence for r in reports.values() if r.stance == side]
    if len(backing) < 2:
        return "WAIT", conf, "fewer than two analysts support the trade"
    return side, round(min(conf, sum(backing) / len(backing) + 0.15), 3), ""


def valid_stop(side: str, entry: float, stop: float, proposed: float | None) -> float | None:
    """Accept an AI stop only on the correct side and within 0.6-1.6x of the original distance."""
    if proposed is None:
        return None
    s = 1 if side == "LONG" else -1
    old, new = (entry - stop) * s, (entry - proposed) * s
    return proposed if old > 0 and 0.6 * old <= new <= 1.6 * old else None


class AiDesk:
    def __init__(self, s: Settings, provider: Provider | None):
        self.s, self.provider = s, provider
        self.budget = Budget(s.claude_code_max_calls_per_hour if self.subscription else s.ai_max_calls_per_hour)
        self.sem = asyncio.Semaphore(6)
        self.last_status = "disabled" if provider is None else "idle"
        self.last_ok = 0.0
        self.failures = 0
        self.active: dict[str, dict[str, str]] = {}  # symbol -> agent -> state, for the dashboard

    @property
    def single_call(self) -> bool:
        return getattr(self.provider, "single_call", False)

    @property
    def subscription(self) -> bool:
        return getattr(self.provider, "subscription", False)

    async def _call(self, system: str, payload: dict, schema, effort: str):
        async with self.sem:
            # Compact, sorted JSON of numbers and enums only; no free text from outside reaches the model.
            return await asyncio.wait_for(
                self.provider.complete(system + LANGUAGE[self.s.text_language], json.dumps(payload, sort_keys=True, separators=(",", ":")), schema, effort),
                self.s.ai_timeout_s * 2 + 5)

    def _done(self, ok: bool, status: str) -> None:
        self.last_status = status
        self.failures = 0 if ok else self.failures + 1
        if ok:
            self.last_ok = time.time()

    async def analyse(self, side: str, payload: dict, on_progress=lambda: None) -> Verdict:
        if self.provider is None:
            return Verdict("disabled", rationale="AI provider not configured")
        if not self.budget.take(1 if self.single_call else len(ANALYSTS) + 1):
            return Verdict("budget", rationale="hourly AI call budget used up")
        t0, sym = time.monotonic(), payload["symbol"]
        state = self.active[sym] = dict.fromkeys([*ANALYSTS, "final"], "waiting")
        reports: dict[str, AnalystReport] = {}
        errors: list[AIError] = []

        async def analyst(name: str) -> None:
            role, area = ANALYSTS[name]
            state[name] = "running"
            on_progress()
            try:
                reports[name] = await self._call(COMMON.format(role=role, area=area), payload, AnalystReport,
                                                 self.s.ai_analyst_effort)
                state[name] = "done"
            except AIError as e:
                errors.append(e)
                state[name] = "failed"
            except TimeoutError:
                errors.append(AIError("timeout"))
                state[name] = "failed"
            on_progress()
        try:
            if self.single_call:
                state.update(dict.fromkeys(state, "running"))
                on_progress()
                try:
                    c = await self._call(COMMITTEE, payload, CommitteeReport, self.s.ai_decision_effort)
                except TimeoutError as e:
                    raise AIError("timeout") from e
                reports.update({k: getattr(c, k) for k in ANALYSTS})
            else:
                await asyncio.gather(*(analyst(n) for n in ANALYSTS))
            dumped = {k: reports[k].model_dump() for k in ANALYSTS if k in reports}
            if len(reports) < len(ANALYSTS) - 1 or "risk" not in reports:
                raise errors[0] if errors else AIError("invalid_output")
            if self.single_call:
                f = c.final
            else:
                state["final"] = "running"
                on_progress()
                try:
                    f = await self._call(FINAL, {"setup": payload, "reports": dumped}, FinalDecision, self.s.ai_decision_effort)
                except TimeoutError as e:
                    raise AIError("timeout") from e
            dec, conf, note = reconcile(side, f, reports)
            self._done(True, "ok")
            return Verdict("ok", dec, conf, f.confidence, f"{f.rationale} [{note}]" if note else f.rationale, f.disagreements,
                           dumped, f.entry_order, valid_stop(side, payload["entry"], payload["stop"], f.stop_price),
                           round(time.monotonic() - t0, 1), self.provider.model)
        except AIError as e:
            log.warning("AI analysis failed for %s: %s", sym, e)
            self._done(False, e.kind)
            return Verdict(e.kind, rationale=str(e), reports={k: v.model_dump() for k, v in reports.items()},
                           latency_s=round(time.monotonic() - t0, 1), model=self.provider.model)
        except Exception as e:  # an AI bug must never take the trading loop down
            log.exception("unexpected AI failure")
            self._done(False, "error")
            return Verdict("error", rationale=type(e).__name__)
        finally:
            self.active.pop(sym, None)
            on_progress()

    async def review(self, payload: dict) -> TradeReviewReport | None:
        # With a subscription the few calls per hour are kept for decisions.
        if self.provider is None or self.subscription or not self.s.ai_review_trades or not self.budget.take(1):
            return None
        try:
            return await self._call(REVIEW, payload, TradeReviewReport, self.s.ai_analyst_effort)
        except Exception as e:
            log.warning("AI review failed: %s", e)
            return None

    def status(self) -> dict:
        return {"enabled": self.provider is not None, "model": getattr(self.provider, "model", None),
                "status": self.last_status, "last_ok": self.last_ok or None, "failures": self.failures,
                "calls_last_hour": self.budget.used(), "calls_per_hour": self.budget.per_hour, "active": self.active,
                "single_call": self.single_call, "subscription": self.subscription}
