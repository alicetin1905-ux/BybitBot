"""JSON logging with secret redaction."""
from __future__ import annotations

import json
import logging
import logging.handlers
import re
import sys
from datetime import UTC, datetime

_PATTERNS = [
    re.compile(r"(?i)(x-bapi-(?:api-key|sign)|api[_-]?key|api[_-]?secret|authorization|password|cookie|token)"
               r"(['\"]?\s*[:=]\s*['\"]?)([^\s'\",}]+)"),
]
_STD = set(vars(logging.makeLogRecord({}))) | {"message", "asctime", "taskName"}


class Redactor(logging.Filter):
    def __init__(self, secrets: list[str]):
        super().__init__()
        self.secrets = [s for s in secrets if len(s) >= 6]

    def scrub(self, text: str) -> str:
        for s in self.secrets:
            text = text.replace(s, "***")
        for p in _PATTERNS:
            text = p.sub(r"\1\2***", text)
        return text


class JsonFormatter(logging.Formatter):
    def __init__(self, redactor: Redactor):
        super().__init__()
        self.redactor = redactor

    def format(self, record: logging.LogRecord) -> str:
        out = {"ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
               "level": record.levelname, "logger": record.name, "msg": record.getMessage()}
        out |= {k: v for k, v in vars(record).items() if k not in _STD}
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        # Scrub values before encoding so that JSON quoting cannot hide a secret from the patterns.
        return json.dumps({k: self.redactor.scrub(v) if isinstance(v, str) else v for k, v in out.items()},
                          default=lambda o: self.redactor.scrub(str(o)))


def setup_logging(level: str, secrets: list[str], file: str = "") -> None:
    fmt = JsonFormatter(Redactor(secrets))
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stdout)]
    if file:
        handlers.append(logging.handlers.RotatingFileHandler(file, maxBytes=20_000_000, backupCount=5))
    for h in handlers:
        h.setFormatter(fmt)
    logging.basicConfig(level=level, handlers=handlers, force=True)
    for noisy in ("httpx", "httpcore", "httpx2", "websockets", "uvicorn.access"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
