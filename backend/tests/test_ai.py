import asyncio
import json

import pytest

from app.ai.agents import ANALYSTS, AiDesk, reconcile, valid_stop
from app.ai.provider import AIError, AnthropicProvider, make_provider
from app.ai.schemas import AnalystReport, FinalDecision
from tests.stub import StubServer

PAYLOAD = {"symbol": "AUSDT", "entry": 100.0, "stop": 98.0}


def rep(stance="LONG", conf=.7, veto=False):
    return AnalystReport(stance=stance, confidence=conf, key_points=["x"], risks=[], veto=veto)


def fin(decision="LONG", conf=.8, stop=None):
    return FinalDecision(decision=decision, confidence=conf, rationale="r", disagreements=[], entry_order="keep", stop_price=stop)


class Fake:
    model = "fake"

    def __init__(self, reports=None, final=None, fail=(), exc=None):
        self.reports, self.final, self.fail, self.exc, self.calls = reports or {}, final or fin(), fail, exc, []

    async def complete(self, system, content, schema, effort):
        self.calls.append((schema.__name__, effort, content))
        if schema is FinalDecision:
            if "final" in self.fail:
                raise self.exc
            return self.final
        name = next(k for k, v in ANALYSTS.items() if v[0] in system)
        if name in self.fail:
            raise self.exc
        return self.reports.get(name, rep())


async def run(make_settings, prov, side="LONG", **kw):
    d = AiDesk(make_settings(ai_enabled=True, **kw), prov)
    return d, await d.analyse(side, PAYLOAD)


async def test_agreement(make_settings):
    d, v = await run(make_settings, Fake(final=fin(stop=97.5)))
    assert v.usable and v.decision == "LONG" and v.confidence == .8 and len(v.reports) == 6 and v.stop_price == 97.5
    assert not d.active and d.status()["calls_last_hour"] == 7


@pytest.mark.parametrize("reports,final,want", [
    ({"trend": rep("SHORT")}, fin(), "LONG"),
    ({"trend": rep("SHORT"), "momentum": rep("SHORT")}, fin(), "NO_TRADE"),
    ({"risk": rep(veto=True)}, fin(), "NO_TRADE"),
    ({}, fin("SHORT"), "NO_TRADE"),
    ({}, fin("WAIT"), "WAIT"),
    ({k: rep("NEUTRAL") for k in ("trend", "momentum", "liquidity", "regime", "correlation")}, fin(), "WAIT"),
])
async def test_disagreement(make_settings, reports, final, want):
    _, v = await run(make_settings, Fake(reports, final))
    assert v.decision == want
    if want == "LONG":
        assert v.confidence < final.confidence


@pytest.mark.parametrize("fail", [("risk",), ("trend", "momentum"), ("final",), tuple(ANALYSTS)])
@pytest.mark.parametrize("exc", [AIError("timeout"), AIError("invalid_output"), TimeoutError()])
async def test_failures_end_in_no_trade(make_settings, fail, exc):
    d, v = await run(make_settings, Fake(fail=fail, exc=exc))
    assert not v.usable and v.decision == "NO_TRADE" and d.failures == 1 and not d.active


async def test_unexpected_exception_is_contained(make_settings):
    _, v = await run(make_settings, Fake(fail=("final",), exc=RuntimeError("boom")))
    assert v.status == "error" and v.decision == "NO_TRADE"


async def test_one_missing_analyst_lowers_confidence(make_settings):
    _, v = await run(make_settings, Fake(fail=("liquidity",), exc=AIError("timeout")))
    assert v.usable and v.confidence < .8


async def test_budget_and_disabled(make_settings):
    d, _ = await run(make_settings, Fake(), ai_max_calls_per_hour=8)
    assert (await d.analyse("LONG", PAYLOAD)).status == "budget"
    _, v = await run(make_settings, None)
    assert v.status == "disabled" and make_provider(make_settings(ai_enabled=True)) is None


def test_stop_suggestions_are_bounded():
    assert valid_stop("LONG", 100, 98, 97.5) == 97.5
    for bad in (101, 99.5, 90, None, float("nan")):
        assert valid_stop("LONG", 100, 98, bad) is None
    assert valid_stop("SHORT", 100, 102, 102.5) == 102.5 and valid_stop("SHORT", 100, 102, 99) is None


def test_reconcile_never_flips_side():
    for d in ("LONG", "SHORT", "WAIT", "NO_TRADE"):
        out, _, _ = reconcile("SHORT", fin(d), {k: rep("SHORT") for k in ANALYSTS})
        assert out != "LONG"


# --- the real SDK client against a local HTTP stub of the Messages API ---
def message(text, stop="end_turn"):
    return {"id": "m", "type": "message", "role": "assistant", "model": "x", "stop_reason": stop, "stop_sequence": None,
            "content": [{"type": "text", "text": text}], "usage": {"input_tokens": 1, "output_tokens": 1}}


async def call(make_settings, handler, **kw):
    async with StubServer(handler) as url:
        p = AnthropicProvider(make_settings(ai_enabled=True, anthropic_api_key="k", ai_base_url=url, **kw))
        return await p.complete("s", "{}", AnalystReport, "low")


async def test_sdk_roundtrip(make_settings):
    seen = {}

    async def h(body):
        seen.update(json.loads(body))
        return 200, message(rep().model_dump_json())
    assert (await call(make_settings, h)).stance == "LONG"
    assert seen["model"] == "claude-opus-5-6" and seen["output_config"]["effort"] == "low"
    assert seen["output_config"]["format"]["type"] == "json_schema" and "temperature" not in seen


@pytest.mark.parametrize("status,body,kind", [
    (200, message("not json"), "invalid_output"),
    (200, message('{"stance":"UP","confidence":2}'), "invalid_output"),
    (200, message(rep().model_dump_json(), "schema_enforcement_failed"), "invalid_output"),
    (200, message(rep().model_dump_json(), "refusal"), "refusal"),
    (401, {"type": "error", "error": {"type": "authentication_error", "message": "x"}}, "auth"),
    (400, {"type": "error", "error": {"type": "invalid_request_error", "message": "x"}}, "api_error"),
])
async def test_sdk_failures(make_settings, status, body, kind):
    async def h(_):
        return status, body
    with pytest.raises(AIError) as e:
        await call(make_settings, h)
    assert e.value.kind == kind


async def test_sdk_timeout_and_unreachable(make_settings):
    async def slow(_):
        await asyncio.sleep(3)
        return 200, {}
    with pytest.raises(AIError) as e:
        await call(make_settings, slow, ai_timeout_s=.2)
    assert e.value.kind == "timeout"
    p = AnthropicProvider(make_settings(ai_enabled=True, anthropic_api_key="k", ai_base_url="http://127.0.0.1:9"))
    with pytest.raises(AIError) as e:
        await p.complete("s", "{}", AnalystReport, "low")
    assert e.value.kind == "unreachable"
