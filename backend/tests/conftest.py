import os

import pytest

for k in list(os.environ):
    if k.startswith(("BYBIT_", "ANTHROPIC_", "RISK_", "EXIT_", "AI_", "DATABASE_URL")):
        del os.environ[k]

from app.config import Settings  # noqa: E402


@pytest.fixture
def make_settings():
    def make(**kw):
        base = {"bybit_api_key": "testkey123", "bybit_api_secret": "testsecret456", "rest_rps": 5000,
                "ai_enabled": False, "dashboard_password": "correct horse battery", "session_secret": "x" * 40,
                "cookie_secure": False, "coin_logos": False}
        return Settings(_env_file=None, **(base | kw))
    return make
