# Project audit (Phase 1, 2026-12-30)

## Existing project
The repository was empty: no commits, files, tests or dependencies. Nothing could be overwritten or broken.

## Build environment
| Item | Finding |
|---|---|
| Python / Node | 3.13 / 22 |
| PostgreSQL server binaries, Docker CLI | present |
| Bybit or AI credentials | none present |
| `api-demo.bybit.com`, `api.bybit.com` (REST) | **HTTP 403 from Bybit's CloudFront: "configured to block access from your country"** (container egress is in the US) |
| `stream-demo.bybit.com` (private WS) | 403, same reason |
| `public.bybit.com` (historical archive) | reachable; 2,200+ symbols of tick data, 15m klines for 23 symbols 2022-2024 |

### Consequences
1. Bybit Demo connectivity, authentication and demo orders **cannot be verified from the build environment**.
   The geo-restriction is Bybit's policy and was not bypassed (no VPN, proxy or alternate host).
2. The exchange client is written against the published V5 docs and tested against a local V5-compatible
   simulator (`backend/simulator`). That proves our logic, not Bybit's behaviour. `python -m app.cli preflight`
   and `python -m app.cli demo-smoke` perform the real check from a permitted location.
3. Backtests use real Bybit archive data.

## V5 facts that shaped the design
- Demo trading: REST `https://api-demo.bybit.com`, private WS `wss://stream-demo.bybit.com`; public WS is the
  mainnet stream; WS order entry is *not* supported in demo.
- Instruments default to 500 per page and there are more than 500 linear symbols: cursor pagination is mandatory.
- The linear category now also lists TradFi perpetuals, pre-market contracts and dated futures; all need filtering.
- Limits: 600 requests / 5 s per IP; order endpoints 10/s per UID; `cancel-all` 1/s for linear.
- An API acknowledgement does not mean execution: state must be read back.

## Security risks identified
See `RISK_REGISTER.md`.
