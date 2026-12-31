"""Configuration. There is deliberately no setting that enables live trading."""
from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import urlparse

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEMO_REST_HOST = "api-demo.bybit.com"
DEMO_WS_HOST = "stream-demo.bybit.com"
PUBLIC_WS_HOST = "stream.bybit.com"  # public market data only: demo has no public stream of its own
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class UnsafeEndpointError(ValueError):
    pass


class RiskConfig(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="RISK_", env_file=".env", extra="ignore")

    starting_balance: float = Field(2000, gt=0)
    risk_per_trade: float = Field(0.01, gt=0, le=0.05)
    max_positions: int = Field(5, ge=1, le=50)
    max_daily_loss: float = Field(0.03, gt=0, le=0.5)
    max_drawdown: float = Field(0.10, gt=0, le=0.9)
    max_portfolio_risk: float = Field(0.04, gt=0, le=0.5)
    max_group_risk: float = Field(0.02, gt=0, le=0.5)
    group_correlation: float = Field(0.7, gt=0, le=1)
    max_leverage: float = Field(5, ge=1, le=25)
    min_reward_risk: float = Field(1.5, ge=0.5)
    max_margin_utilisation: float = Field(0.8, gt=0, le=1)
    min_stop_pct: float = 0.004
    max_stop_pct: float = 0.08
    max_turnover_share: float = 0.001  # notional as a share of 24h turnover
    # Kill switches
    max_api_errors: int = 15  # within api_error_window_s
    api_error_window_s: int = 120
    max_order_failures: int = 3  # consecutive
    max_slippage_bps: float = 60
    stale_data_s: int = 45
    max_market_atr_pct: float = 0.03  # BTC 1h ATR / price


class ExitConfig(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EXIT_", env_file=".env", extra="ignore")

    tp_r: tuple[float, float, float] = (1.5, 2.5, 3.5)
    tp_share: tuple[float, float, float] = (0.4, 0.3, 0.3)
    breakeven_after_tp1: bool = True
    lock_r_after_tp2: float = 1.0
    trail_atr_after_tp2: float = 2.5
    max_hold_bars: int = 192  # base-timeframe bars (192 x 1h = 8 days)
    structure_exit: bool = True
    momentum_exit: bool = True

    @model_validator(mode="after")
    def _check(self):
        if abs(sum(self.tp_share) - 1) > 1e-9:
            raise ValueError("EXIT_TP_SHARE must sum to 1")
        if list(self.tp_r) != sorted(self.tp_r):
            raise ValueError("EXIT_TP_R must be ascending")
        return self


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # "demo" = Bybit Demo Trading; "paper" = internal fills on real market data. Nothing else exists.
    trading_mode: Literal["demo", "paper"] = "demo"
    bybit_api_key: SecretStr = SecretStr("")
    bybit_api_secret: SecretStr = SecretStr("")
    bybit_rest_url: str = f"https://{DEMO_REST_HOST}"
    bybit_public_ws_url: str = f"wss://{PUBLIC_WS_HOST}/v5/public/linear"
    bybit_private_ws_url: str = f"wss://{DEMO_WS_HOST}/v5/private"
    allow_local_simulator: bool = False
    recv_window: int = 10_000

    database_url: str = "sqlite+aiosqlite:///./command_center.db"
    log_level: str = "INFO"
    log_file: str = ""

    dashboard_user: str = "admin"
    dashboard_password: SecretStr = SecretStr("")
    viewer_user: str = "viewer"  # read-only role; disabled while the password is empty
    viewer_password: SecretStr = SecretStr("")
    session_secret: SecretStr = SecretStr("")
    session_hours: int = 12
    cookie_secure: bool = True
    allowed_origins: list[str] = []
    auto_resume: bool = False
    coin_logos: bool = True  # pictures for the dashboard, from CoinGecko; no account data is sent
    logo_folder: str = "logo_cache"

    # Universe filters
    min_turnover_24h: float = 5_000_000
    max_spread_bps: float = 15
    min_age_days: int = 60
    max_symbols: int = 400
    include_tradfi: bool = False
    base_tf: Literal["5", "15", "30", "60"] = "60"  # slower bars keep costs small relative to 1R; see TEST_REPORT.md
    ticker_interval_s: float = 5
    universe_interval_s: float = 900
    history_bars: int = 600
    rest_rps: float = 40

    # Decision making
    min_score: float = 62
    min_score_without_ai: float = 70
    max_ai_candidates: int = 4
    min_ai_confidence: float = 0.55
    enabled_strategies: list[str] = ["trend", "breakout", "momentum"]  # pullback and reversal did worst in walk-forward
    entry_order: Literal["auto", "market", "limit"] = "auto"
    limit_entry_timeout_s: float = 0  # 0 = one base bar, as modelled in the backtest
    max_entry_drift_r: float = 0.25

    taker_fee: float = 0.00055
    maker_fee: float = 0.0002
    slippage_bps: float = 3

    # AI
    ai_enabled: bool = True
    ai_provider: Literal["anthropic", "claude_code", "none"] = "anthropic"
    anthropic_api_key: SecretStr = SecretStr("")
    ai_base_url: str = ""
    # claude_code: the Claude Code program on this computer with the operator's own subscription (personal use only)
    claude_code_path: str = "claude"
    claude_code_oauth_token: SecretStr = SecretStr("")  # optional, from `claude setup-token`; otherwise the normal sign-in
    claude_code_max_calls_per_hour: int = Field(28, ge=1)  # seven per setup, so four setups
    claude_code_single_call: bool = False  # true: one call per setup, which saves the plan but the analysts are not independent
    ai_model: str = "claude-opus-5-6"
    ai_analyst_effort: Literal["low", "medium", "high"] = "low"
    ai_decision_effort: Literal["low", "medium", "high"] = "medium"
    ai_timeout_s: float = 90
    ai_max_calls_per_hour: int = 120
    ai_review_trades: bool = True

    data_dir: str = "data"  # historical candles for research runs
    alert_webhook_url: SecretStr = SecretStr("")
    ntfy_url: str = "https://ntfy.sh"  # phone notifications; switched on in the dashboard
    text_language: Literal["nl", "en"] = "nl"  # explanations of the AI and phone notifications

    risk: RiskConfig = Field(default_factory=RiskConfig)
    exits: ExitConfig = Field(default_factory=ExitConfig)

    @field_validator("dashboard_password", "viewer_password", "session_secret")
    @classmethod
    def _strip(cls, v: SecretStr) -> SecretStr:
        return SecretStr(v.get_secret_value().strip())

    @field_validator("ntfy_url")
    @classmethod
    def _https(cls, v: str) -> str:
        u = urlparse(v)
        if u.scheme != "https" and u.hostname not in LOOPBACK:
            raise ValueError("NTFY_URL must use https")
        return v.rstrip("/")

    @model_validator(mode="after")
    def _guard_endpoints(self):
        check_endpoint(self.bybit_rest_url, {DEMO_REST_HOST}, "https", self.allow_local_simulator)
        check_endpoint(self.bybit_private_ws_url, {DEMO_WS_HOST}, "wss", self.allow_local_simulator)
        check_endpoint(self.bybit_public_ws_url, {PUBLIC_WS_HOST}, "wss", self.allow_local_simulator)
        if urlparse(self.bybit_public_ws_url).path != "/v5/public/linear":
            raise UnsafeEndpointError("the public stream must be /v5/public/linear")
        return self

    @property
    def is_simulator(self) -> bool:
        return urlparse(self.bybit_rest_url).hostname in LOOPBACK

    @property
    def environment(self) -> str:
        if self.is_simulator:
            return "SIMULATOR"
        return "BYBIT DEMO" if self.trading_mode == "demo" else "PAPER"

    @property
    def has_credentials(self) -> bool:
        return bool(self.bybit_api_key.get_secret_value() and self.bybit_api_secret.get_secret_value())


def check_endpoint(url: str, hosts: set[str], scheme: str, allow_local: bool) -> None:
    """Raise unless `url` is an allowed demo host (or a loopback simulator when explicitly enabled)."""
    p = urlparse(url)
    if p.scheme == scheme and p.hostname in hosts and p.port in (None, 443) and not p.username:
        return
    if allow_local and p.hostname in LOOPBACK:
        return
    raise UnsafeEndpointError(f"refusing endpoint {p.scheme}://{p.hostname}: only {sorted(hosts)} is allowed")


@lru_cache
def get_settings() -> Settings:
    return Settings()
