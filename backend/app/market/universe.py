"""Dynamic discovery and eligibility of USDT linear perpetuals."""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_DOWN, ROUND_HALF_UP, ROUND_UP, Decimal

from app.config import Settings

TRADFI_TYPES = {"stock", "commodity", "forex", "index", "xstocks", "etf"}


@dataclass(frozen=True)
class Spec:
    symbol: str
    base: str
    status: str
    tick: Decimal
    qty_step: Decimal
    min_qty: Decimal
    max_qty: Decimal
    max_mkt_qty: Decimal
    min_notional: Decimal
    max_leverage: float
    leverage_step: float
    launch_ms: int
    delist_ms: int
    pre_listing: bool
    tradfi: bool
    funding_min: int
    contract: str
    quote: str
    settle: str

    @classmethod
    def parse(cls, d: dict) -> Spec:
        lot, pf, lf = d["lotSizeFilter"], d["priceFilter"], d["leverageFilter"]
        return cls(
            symbol=d["symbol"], base=d.get("baseCoin", ""), status=d["status"], tick=Decimal(pf["tickSize"]),
            qty_step=Decimal(lot["qtyStep"]), min_qty=Decimal(lot["minOrderQty"]), max_qty=Decimal(lot["maxOrderQty"]),
            max_mkt_qty=Decimal(lot.get("maxMktOrderQty") or lot["maxOrderQty"]),
            min_notional=Decimal(lot.get("minNotionalValue") or "5"), max_leverage=float(lf["maxLeverage"]),
            leverage_step=float(lf.get("leverageStep") or 0.01), launch_ms=int(d.get("launchTime") or 0),
            delist_ms=int(d.get("deliveryTime") or 0), pre_listing=bool(d.get("isPreListing")),
            tradfi=bool(d.get("marketRegion") or d.get("underlyingTicker")
                        or str(d.get("symbolType", "")).lower() in TRADFI_TYPES),
            funding_min=int(d.get("fundingInterval") or 480), contract=d.get("contractType", ""),
            quote=d.get("quoteCoin", ""), settle=d.get("settleCoin", ""))

    def round_qty(self, q: float) -> Decimal:
        d = Decimal(repr(q))
        return (d / self.qty_step).to_integral_value(ROUND_DOWN) * self.qty_step

    def round_price(self, p: float, mode: str = "near") -> Decimal:
        r = {"near": ROUND_HALF_UP, "up": ROUND_UP, "down": ROUND_DOWN}[mode]
        return (Decimal(repr(p)) / self.tick).to_integral_value(r) * self.tick


def fmt(d: Decimal) -> str:
    """Plain decimal string (Bybit rejects exponents)."""
    return format(d.normalize(), "f")


@dataclass
class Ticker:
    symbol: str
    last: float
    mark: float
    index: float
    bid: float
    ask: float
    bid_size: float
    ask_size: float
    change_24h: float
    high_24h: float
    low_24h: float
    turnover_24h: float
    volume_24h: float
    oi: float
    oi_value: float
    funding: float
    next_funding: int
    ts: float  # local receive time (seconds)

    @classmethod
    def parse(cls, d: dict, ts: float) -> Ticker:
        def f(k: str) -> float:
            return float(d.get(k) or 0)
        return cls(d["symbol"], f("lastPrice"), f("markPrice"), f("indexPrice"), f("bid1Price"), f("ask1Price"),
                   f("bid1Size"), f("ask1Size"), f("price24hPcnt"), f("highPrice24h"), f("lowPrice24h"),
                   f("turnover24h"), f("volume24h"), f("openInterest"), f("openInterestValue"), f("fundingRate"),
                   int(d.get("nextFundingTime") or 0), ts)

    @property
    def spread_bps(self) -> float:
        if self.bid <= 0 or self.ask <= 0 or self.ask < self.bid:
            return float("inf")
        return (self.ask - self.bid) / ((self.ask + self.bid) / 2) * 1e4


def is_usdt_perp(sp: Spec) -> bool:
    return sp.contract == "LinearPerpetual" and sp.quote == "USDT" and sp.settle == "USDT"


def ineligibility(sp: Spec, tk: Ticker | None, s: Settings, now_ms: int) -> list[str]:
    out = []
    if sp.status != "Trading":
        out.append(f"status {sp.status}")
    if sp.pre_listing:
        out.append("pre-market contract")
    if sp.delist_ms:
        out.append("delisting scheduled")
    if sp.tradfi and not s.include_tradfi:
        out.append("TradFi contract")
    if now_ms - sp.launch_ms < s.min_age_days * 86_400_000:
        out.append("listed too recently")
    if tk is None or tk.last <= 0:
        out.append("no ticker")
        return out
    if tk.turnover_24h < s.min_turnover_24h:
        out.append("low turnover")
    if tk.spread_bps > s.max_spread_bps:
        out.append("wide spread")
    return out


@dataclass
class Universe:
    specs: dict[str, Spec] = field(default_factory=dict)
    eligible: list[str] = field(default_factory=list)
    rejected: dict[str, list[str]] = field(default_factory=dict)

    def update(self, raw: list[dict], tickers: dict[str, Ticker], s: Settings, now_ms: int) -> dict[str, list[str]]:
        """Rebuild lists. Returns what changed: new, removed, suspended."""
        specs = {}
        for d in raw:
            try:
                sp = Spec.parse(d)
            except (KeyError, ValueError, ArithmeticError):
                continue
            if is_usdt_perp(sp):
                specs[sp.symbol] = sp
        old = self.specs
        diff = {
            "new": sorted(set(specs) - set(old)) if old else [],
            "removed": sorted(set(old) - set(specs)),
            "suspended": sorted(k for k, v in specs.items()
                                if v.status != "Trading" and k in old and old[k].status == "Trading")}
        self.specs = specs
        self.refilter(tickers, s, now_ms)
        return diff

    def refilter(self, tickers: dict[str, Ticker], s: Settings, now_ms: int) -> None:
        rejected, ok = {}, []
        for sym, sp in self.specs.items():
            why = ineligibility(sp, tickers.get(sym), s, now_ms)
            if why:
                rejected[sym] = why
            else:
                ok.append(sym)
        ok.sort(key=lambda x: -tickers[x].turnover_24h)
        for sym in ok[s.max_symbols:]:
            rejected[sym] = ["beyond MAX_SYMBOLS"]
        self.eligible, self.rejected = ok[:s.max_symbols], rejected
