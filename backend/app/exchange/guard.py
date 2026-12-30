"""Demo-account verification. Trading stays disabled unless every check passes."""
from __future__ import annotations

from dataclasses import dataclass, field

from app.config import DEMO_REST_HOST, Settings, check_endpoint
from app.exchange.rest import BybitError, BybitRest, TransportError

FORBIDDEN_WALLET = {"Withdraw", "AccountTransfer", "SubMemberTransfer", "SubMemberTransferList"}


@dataclass
class DemoReport:
    checks: dict[str, tuple[bool, str]] = field(default_factory=dict)

    def add(self, name: str, ok: bool, detail: str = "") -> bool:
        self.checks[name] = (ok, detail)
        return ok

    @property
    def ok(self) -> bool:
        return bool(self.checks) and all(ok for ok, _ in self.checks.values())

    def as_dict(self) -> dict:
        return {"ok": self.ok, "checks": [{"name": k, "ok": v[0], "detail": v[1]} for k, v in self.checks.items()]}


async def verify_demo(rest: BybitRest, s: Settings) -> DemoReport:
    r = DemoReport()
    try:
        check_endpoint(s.bybit_rest_url, {DEMO_REST_HOST}, "https", s.allow_local_simulator)
        r.add("endpoint", True, "local simulator" if s.is_simulator else DEMO_REST_HOST)
    except ValueError as e:
        r.add("endpoint", False, str(e))
        return r
    if not r.add("credentials", s.has_credentials, "" if s.has_credentials else "BYBIT_API_KEY / _SECRET not set"):
        return r
    try:
        await rest.sync_time()
        r.add("connectivity", True, f"clock offset {rest.time_offset_ms:.0f} ms")
        # Demo keys live in an isolated system: a live key is rejected by the demo host, so a successful
        # authenticated call here proves that the key belongs to a demo account.
        info = await rest.get("/v5/user/query-api", auth=True)
        r.add("demo_account", True, "key accepted by the demo host")
        perms = info.get("permissions") or {}
        r.add("read_write", int(info.get("readOnly", 1)) == 0, "key must not be read-only")
        need = {"Order", "Position"} - set(perms.get("ContractTrade") or [])
        r.add("contract_permission", not need, f"missing {sorted(need)}" if need else "Order, Position")
        bad = FORBIDDEN_WALLET & set(perms.get("Wallet") or [])
        r.add("no_transfer_permission", not bad, f"remove {sorted(bad)}" if bad else "no withdrawal or transfer")
        acct = await rest.get("/v5/account/info", auth=True)
        r.add("unified_account", int(acct.get("unifiedMarginStatus", 0)) >= 3, f"status {acct.get('unifiedMarginStatus')}")
    except BybitError as e:
        r.add("demo_account", False, f"rejected by the demo host (retCode {e.code}: {e.msg}). Create the key while "
                                     "switched to Demo Trading on bybit.com")
    except TransportError as e:
        r.add("connectivity", False, str(e))
    return r
