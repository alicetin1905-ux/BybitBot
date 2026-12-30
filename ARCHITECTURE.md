# Architecture

```
 Bybit V5 (demo REST, public WS)                      React + Three.js dashboard
        |                                                       ^  REST + WebSocket
        v                                                       |  (session cookie)
 exchange/  -> market/ -> quant/ -> ai/ -> risk/ -> execution/ -> api/
 client+guard  universe   features  agents  engine   executor     FastAPI
               candles    regime    schema  sizing   position mgr
               books      strategy  budget  kill     reconcile
                          scoring           switches
                               \________ engine.py (orchestrator) ______/
                                              |
                                      PostgreSQL / SQLite
 backtest/  reuses quant/, risk/ and execution/exits.py unchanged
```

One asyncio process owns trading. The API runs in the same process but only calls orchestrator methods; the
frontend can be closed or crash without any effect on trading.

## Key decisions
| Decision | Reason |
|---|---|
| Thin async `httpx` V5 client instead of `pybit` | `pybit` is synchronous/threaded; and a single choke point lets us enforce the demo host allowlist on every request |
| Host allowlist, no "live" setting exists | Live trading cannot be reached by configuration mistake; `config.py` rejects any host except `api-demo.bybit.com` (or loopback for the simulator) |
| 1m WS klines rolled up locally, bulk REST tickers | One topic per symbol and one call for all tickers; no per-symbol polling |
| Vectorised, causal features shared by live and backtest | The same code decides in both; tests check that truncating the future never changes a value |
| Stop attached to the entry order | Position is protected from the first fill; TPs are separate reduce-only limits that can be verified |
| Write-ahead intent with deterministic `orderLinkId` | After a timeout or crash we look the order up; never blindly resubmit |
| Risk engine is a pure function | AI and strategies can only propose; only the risk engine produces a quantity |
| Capital base = starting balance + the bot's own PnL, capped at account equity | A demo wallet holds far more than 2,000 USDT; sizing must not use it |
| 1H base timeframe by default | On shorter bars fees and slippage take too large a share of one R (docs/TEST_REPORT.md) |
| Simulator and Bybit data cannot share a database | Simulated results must never look like demo results |
| No Redis | Single process; in-memory state plus PostgreSQL is enough. Add it only if the scanner is split out |

## Order lifecycle
`PENDING_ENTRY -> OPEN -> CLOSED` or `PENDING_ENTRY -> FAILED`. The row is committed before the request is sent.
Every transition is driven by state read back from the exchange.

## Startup order
config guard -> database -> demo verification -> universe -> candles -> reconciliation -> scanner. Entries stay
disabled until all pass *and* an operator presses START (or the bot was running before a restart and
`AUTO_RESUME=true`).
