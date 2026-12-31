"""Entry point: python -m app.main"""
from __future__ import annotations

import os
from pathlib import Path

import uvicorn
from alembic.config import Config

from alembic import command
from app.api.server import create_app
from app.config import Settings, get_settings
from app.logs import setup_logging


def secrets_of(s: Settings) -> list[str]:
    names = ("bybit_api_key", "bybit_api_secret", "anthropic_api_key", "dashboard_password", "viewer_password", "session_secret",
             "alert_webhook_url", "claude_code_oauth_token")
    return [v for n in names if (v := getattr(s, n).get_secret_value())]


def migrate() -> None:
    root = Path(__file__).resolve().parent.parent
    c = Config(str(root / "alembic.ini"))
    c.set_main_option("script_location", str(root / "alembic"))
    command.upgrade(c, "head")


def main() -> None:
    s = get_settings()
    setup_logging(s.log_level, secrets_of(s), s.log_file)
    migrate()
    # One worker on purpose: the engine is a singleton and must not run twice.
    uvicorn.run(create_app(s), host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "8000")), log_config=None,
                access_log=False, ws_max_size=65_536, timeout_graceful_shutdown=20, proxy_headers=bool(os.getenv("FORWARDED_ALLOW_IPS")))


if __name__ == "__main__":
    main()
