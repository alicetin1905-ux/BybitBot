"""The subscription provider against a stand-in for the `claude` program. The real program is checked on the operator's computer."""
import asyncio
import json
import os
import stat
import sys
from pathlib import Path

import pytest

from app.ai.agents import AiDesk
from app.ai.claude_code import ClaudeCodeProvider, classify
from app.ai.provider import AIError, make_provider
from app.ai.schemas import AnalystReport, CommitteeReport
from tests.test_ai import PAYLOAD, fin, rep


def committee(**kw):
    return CommitteeReport(**({k: rep() for k in ("trend", "momentum", "liquidity", "regime", "risk", "correlation")} | {"final": fin()} | kw))


@pytest.fixture
def claude(tmp_path, make_settings):
    """Builds a fake program that records what it gets and prints `reply`."""
    def build(reply=None, code=0, sleep=0, raw=None, answers=None, **kw):  # answers: reply for the final decision
        exe, seen = tmp_path / "claude", tmp_path / "seen"
        out = raw if raw is not None else json.dumps(reply)
        last = json.dumps(answers) if answers else out
        exe.write_text(f"""#!{sys.executable}
import json, os, sys, time
with open({str(seen)!r}, "a") as f:
    f.write(json.dumps({{"argv": sys.argv[1:], "env": dict(os.environ), "cwd": os.getcwd(), "files": os.listdir(), "stdin": sys.stdin.read(), "pid": os.getpid()}}) + "\\n")
time.sleep({sleep})
print({last!r} if '"decision"' in sys.argv[sys.argv.index('--json-schema') + 1] else {out!r})
sys.exit({code})
""")
        exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
        s = make_settings(ai_enabled=True, ai_provider="claude_code", claude_code_path=str(exe), **kw)
        return s, lambda: [json.loads(x) for x in seen.read_text().splitlines()] if seen.exists() else []
    return build


def ok(model):
    return {"is_error": False, "subtype": "success", "result": "", "structured_output": model.model_dump()}


async def test_seven_separate_calls(claude):
    s, seen = claude(ok(rep()), answers=ok(fin()))
    d = AiDesk(s, make_provider(s))
    v = await d.analyse("LONG", PAYLOAD)
    assert v.usable and v.decision == "LONG" and len(v.reports) == 6 and len(seen()) == 7
    assert len({x["pid"] for x in seen()}) == 7 and d.status()["calls_last_hour"] == 7 and d.status()["calls_per_hour"] == 28
    assert all(json.loads(x["stdin"]) == PAYLOAD for x in seen()[:6])  # no analyst sees another one's report
    assert set(json.loads(seen()[6]["stdin"])["reports"]) == set(v.reports) and not d.status()["single_call"]


async def test_one_call_gives_all_reports_and_the_decision(claude):
    s, seen = claude(ok(committee()), claude_code_single_call=True)
    d = AiDesk(s, make_provider(s))
    v = await d.analyse("LONG", PAYLOAD)
    assert v.usable and v.decision == "LONG" and len(v.reports) == 6 and len(seen()) == 1
    assert d.status()["calls_last_hour"] == 1 and d.status()["calls_per_hour"] == 28 and d.status()["single_call"]
    assert json.loads(seen()[0]["stdin"]) == PAYLOAD


@pytest.mark.parametrize("kw,want", [({"risk": rep(veto=True)}, "NO_TRADE"), ({"final": fin("SHORT")}, "NO_TRADE"),
                                     ({"trend": rep("SHORT"), "regime": rep("SHORT")}, "NO_TRADE"), ({"final": fin("WAIT")}, "WAIT")])
async def test_the_same_checks_apply(claude, kw, want):
    s, _ = claude(ok(committee(**kw)), claude_code_single_call=True)
    assert (await AiDesk(s, make_provider(s)).analyse("LONG", PAYLOAD)).decision == want


async def test_the_program_gets_no_tools_and_no_secrets(claude, monkeypatch):
    for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "BYBIT_API_KEY", "BYBIT_API_SECRET", "DASHBOARD_PASSWORD"):
        monkeypatch.setenv(k, "leak-me")
    s, seen = claude(ok(rep()), claude_code_oauth_token="tok")
    await ClaudeCodeProvider(s).complete("s", "{}", AnalystReport, "low")
    x = seen()[0]
    a = x["argv"]
    assert a[a.index("--tools") + 1] == "" and {"--safe-mode", "--strict-mcp-config", "--no-session-persistence"} <= set(a)
    assert "leak-me" not in json.dumps(x) and s.bybit_api_secret.get_secret_value() not in json.dumps(x)
    assert x["env"]["CLAUDE_CODE_OAUTH_TOKEN"] == "tok" and "tok" not in a
    assert x["files"] == [] and not Path(x["cwd"]).exists()  # noqa: ASYNC240


@pytest.mark.parametrize("kw,kind", [
    ({"raw": "no json", "code": 1}, "api_error"), ({"raw": "[1]"}, "api_error"),
    ({"reply": {"is_error": False, "result": "text only"}}, "invalid_output"),
    ({"reply": {"is_error": False, "structured_output": {"stance": "UP"}}}, "invalid_output"),
    ({"reply": {"is_error": True, "result": "You've hit your limit"}, "code": 1}, "rate_limited"),
    ({"reply": {"is_error": True, "result": "Not logged in. Please run /login"}, "code": 1}, "auth"),
    ({"reply": {"is_error": True, "result": "x", "api_error_status": 529}, "code": 1}, "api_error"),
])
async def test_failures(claude, kw, kind):
    s, _ = claude(**kw)
    with pytest.raises(AIError) as e:
        await ClaudeCodeProvider(s).complete("s", "{}", AnalystReport, "low")
    assert e.value.kind == kind


@pytest.mark.parametrize("text", ["You've hit your limit", "Not logged in"])
async def test_it_stops_asking_after_a_refusal(claude, text):
    s, seen = claude({"is_error": True, "result": text}, code=1)
    d = AiDesk(s, make_provider(s))
    for _ in range(3):
        v = await d.analyse("LONG", PAYLOAD)
        assert not v.usable and v.decision == "NO_TRADE"
    assert len(seen()) <= 3  # those already running; nothing after that


async def test_timeout_and_shutdown_leave_no_program_behind(claude):
    s, seen = claude(ok(rep()), sleep=30, ai_timeout_s=1.5)
    with pytest.raises(AIError) as e:
        await ClaudeCodeProvider(s).complete("s", "{}", AnalystReport, "low")
    assert e.value.kind == "timeout"
    s, seen = claude(ok(rep()), sleep=30)
    t = asyncio.create_task(ClaudeCodeProvider(s).complete("s", "{}", AnalystReport, "low"))
    while len(seen()) < 2:
        await asyncio.sleep(.05)
    t.cancel()
    with pytest.raises(asyncio.CancelledError):
        await t
    for x in seen():
        with pytest.raises(ProcessLookupError):
            os.kill(x["pid"], 0)


async def test_missing_program_and_hourly_limit(claude, make_settings):
    s = make_settings(ai_enabled=True, ai_provider="claude_code", claude_code_path="/nowhere/claude")
    assert (await AiDesk(s, make_provider(s)).analyse("LONG", PAYLOAD)).status == "not_installed"
    s, seen = claude(ok(committee()), claude_code_max_calls_per_hour=2, claude_code_single_call=True)
    d = AiDesk(s, make_provider(s))
    assert [(await d.analyse("LONG", PAYLOAD)).status for _ in range(3)] == ["ok", "ok", "budget"]
    assert await d.review({}) is None and len(seen()) == 2


def test_classify():
    assert classify("", 429) == "rate_limited" and classify("", 401) == "auth" and classify("Overloaded", 529) == "api_error"
