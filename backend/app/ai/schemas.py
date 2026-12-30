from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Side = Literal["LONG", "SHORT"]


class AnalystReport(BaseModel):
    stance: Literal["LONG", "SHORT", "NEUTRAL"]
    confidence: float = Field(ge=0, le=1, description="Strength of the evidence, not a probability of profit")
    key_points: list[str] = Field(description="Two to four short observations that cite supplied values")
    risks: list[str] = Field(description="Up to three short risks")
    veto: bool = Field(description="True only when the data shows a disqualifying problem in your area")


class FinalDecision(BaseModel):
    decision: Literal["LONG", "SHORT", "WAIT", "NO_TRADE"]
    confidence: float = Field(ge=0, le=1)
    rationale: str = Field(description="Two or three sentences")
    disagreements: list[str] = Field(description="Material conflicts between the analysts, empty if none")
    entry_order: Literal["keep", "market", "limit"]
    stop_price: float | None = Field(description="A better structural stop, or null to keep the proposed one")


class CommitteeReport(BaseModel):
    """All six reports and the decision in one answer."""
    trend: AnalystReport
    momentum: AnalystReport
    liquidity: AnalystReport
    regime: AnalystReport
    risk: AnalystReport
    correlation: AnalystReport
    final: FinalDecision


class TradeReviewReport(BaseModel):
    thesis_valid: bool
    entry_quality: Literal["good", "acceptable", "poor"]
    stop_placement: Literal["good", "too tight", "too wide"]
    target_placement: Literal["good", "too close", "too far"]
    regime_correct: bool
    size_appropriate: bool
    cost_impact: Literal["low", "material", "dominant"]
    exit_quality: Literal["good", "acceptable", "poor"]
    lessons: list[str]
    suggested_change: str | None = Field(description="A testable hypothesis, or null. It is recorded, never applied automatically")
