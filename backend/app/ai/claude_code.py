"""Answers from the Claude Code program on this computer, signed in with the operator's own Claude subscription.

For personal use only: a product for others needs an API key. The program gets no tools, no settings, no project files and
no secrets of the bot. It reads one question on stdin and returns one JSON document, which is validated again here."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
import tempfile
import time
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from app.ai.provider import AIError
from app.config import Settings

T = TypeVar("T", bound=BaseModel)
# Nothing else is passed on. ANTHROPIC_API_KEY is left out on purpose: Claude Code would use it and bill per call.
PASS_ENV = ("PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SHELL", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "NO_PROXY",
            "NODE_EXTRA_CA_CERTS")
PAUSE_S = {"rate_limited": 1800, "auth": 600}  # do not keep asking when the plan is used up or the sign-in has ended


def classify(text: str, status: int | None = None) -> str:
    t = text.lower()
    if status == 429 or "limit reached" in t or "usage limit" in t or "hit your" in t or "rate limit" in t:
        return "rate_limited"
    if status in (401, 403) or any(x in t for x in ("/login", "log in", "logged in", "authenticat", "oauth", "api key")):
        return "auth"
    return "api_error"


class ClaudeCodeProvider:
    subscription = True  # its own hourly limit, and no calls for reviews of closed trades

    def __init__(self, s: Settings):
        self.s, self.model, self.single_call = s, s.ai_model, s.claude_code_single_call
        self.sem = asyncio.Semaphore(3)  # six analysts are two rounds, which fits the time limit of the desk
        self.blocked_until, self.blocked_kind = 0.0, ""

    def env(self) -> dict[str, str]:
        e = {k: os.environ[k] for k in PASS_ENV if k in os.environ}
        if t := self.s.claude_code_oauth_token.get_secret_value():
            e["CLAUDE_CODE_OAUTH_TOKEN"] = t
        return e | {"DISABLE_AUTOUPDATER": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}

    def args(self, exe: str, system: str, schema: type[BaseModel], effort: str) -> list[str]:
        return [exe, "-p", "--output-format", "json", "--json-schema", json.dumps(schema.model_json_schema()),
                "--system-prompt", system, "--model", self.model, "--effort", effort, "--tools", "", "--safe-mode",
                "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--permission-mode", "dontAsk"]

    async def complete(self, system: str, content: str, schema: type[T], effort: str) -> T:
        async with self.sem:
            if time.monotonic() < self.blocked_until:
                raise AIError(self.blocked_kind, "paused after the last refusal")
            try:
                return await self._ask(system, content, schema, effort)
            except AIError as e:
                if e.kind in PAUSE_S:
                    self.blocked_until, self.blocked_kind = time.monotonic() + PAUSE_S[e.kind], e.kind
                raise

    async def _ask(self, system: str, content: str, schema: type[T], effort: str) -> T:
        exe = shutil.which(self.s.claude_code_path)
        if not exe:
            raise AIError("not_installed", "Claude Code was not found; set CLAUDE_CODE_PATH")
        with tempfile.TemporaryDirectory(prefix="btc-impulse-ai-") as cwd:
            p = await asyncio.create_subprocess_exec(
                *self.args(exe, system, schema, effort), cwd=cwd, env=self.env(), start_new_session=True,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            try:
                out, err = await asyncio.wait_for(p.communicate(content.encode()), self.s.ai_timeout_s)
            except TimeoutError as e:
                raise AIError("timeout") from e
            finally:  # also when the engine stops: no program may be left behind
                if p.returncode is None:
                    try:
                        os.killpg(p.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    await p.wait()
        try:
            r = json.loads(out)
            if not isinstance(r, dict):
                raise ValueError
        except ValueError as e:
            raise AIError(classify(err.decode(errors="replace")), f"exit {p.returncode}, no JSON") from e
        if r.get("is_error") or p.returncode:
            # The text of the program is not shown: it may name the account.
            raise AIError(classify(str(r.get("result", "")), r.get("api_error_status")), f"exit {p.returncode}, {r.get('subtype')}")
        try:
            return schema.model_validate(r.get("structured_output"))
        except ValidationError as e:
            raise AIError("invalid_output", type(e).__name__) from e
