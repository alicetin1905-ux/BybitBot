"""Provider-independent structured completion."""
from __future__ import annotations

import time
from collections import deque
from typing import Protocol, TypeVar

import anthropic
from pydantic import BaseModel, ValidationError

from app.config import Settings

T = TypeVar("T", bound=BaseModel)


class AIError(Exception):
    """Any failure to obtain a valid answer. `kind` is shown on the dashboard."""

    def __init__(self, kind: str, msg: str = ""):
        super().__init__(f"{kind}: {msg}" if msg else kind)
        self.kind = kind


class Provider(Protocol):
    model: str

    async def complete(self, system: str, content: str, schema: type[T], effort: str) -> T: ...


class AnthropicProvider:
    def __init__(self, s: Settings):
        self.model = s.ai_model
        kw = {"base_url": s.ai_base_url} if s.ai_base_url else {}
        self.client = anthropic.AsyncAnthropic(api_key=s.anthropic_api_key.get_secret_value(), timeout=s.ai_timeout_s,
                                               max_retries=1, **kw)

    async def complete(self, system: str, content: str, schema: type[T], effort: str) -> T:
        try:
            r = await self.client.messages.parse(
                model=self.model, max_tokens=8000, system=system, output_config={"effort": effort}, output_format=schema,
                messages=[{"role": "user", "content": content}])
        except anthropic.APITimeoutError as e:
            raise AIError("timeout") from e
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as e:
            raise AIError("auth", "API key rejected") from e
        except anthropic.RateLimitError as e:
            raise AIError("rate_limited") from e
        except anthropic.APIStatusError as e:
            raise AIError("api_error", f"HTTP {e.status_code}") from e
        except anthropic.APIConnectionError as e:
            raise AIError("unreachable") from e
        except (ValidationError, ValueError) as e:
            raise AIError("invalid_output", type(e).__name__) from e
        if r.stop_reason != "end_turn" or r.parsed_output is None:
            raise AIError("refusal" if r.stop_reason == "refusal" else "invalid_output", str(r.stop_reason))
        return r.parsed_output


class Budget:
    def __init__(self, per_hour: int):
        self.per_hour, self.calls = per_hour, deque()

    def used(self) -> int:
        while self.calls and self.calls[0] < time.monotonic() - 3600:
            self.calls.popleft()
        return len(self.calls)

    def take(self, n: int) -> bool:
        if self.used() + n > self.per_hour:
            return False
        self.calls.extend([time.monotonic()] * n)
        return True


def make_provider(s: Settings) -> Provider | None:
    if not s.ai_enabled or s.ai_provider == "none":
        return None
    if s.ai_provider == "claude_code":
        from app.ai.claude_code import ClaudeCodeProvider
        return ClaudeCodeProvider(s)
    if not s.anthropic_api_key.get_secret_value():
        return None
    return AnthropicProvider(s)
