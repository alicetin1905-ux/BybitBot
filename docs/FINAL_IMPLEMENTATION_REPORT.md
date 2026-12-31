# Final implementation report (2026-12-30)

## Status
The system is built and works end to end against a local simulator of Bybit's API. Two things are open:
1. **It has never talked to Bybit Demo.** The build machine's country is blocked. The owner must run `preflight` and
   `demo-smoke` from an allowed location. Differences between Bybit and the simulator may need fixes.
2. **The strategies show no edge.** See [TEST_REPORT](TEST_REPORT.md).

## Phases
| Phase | Delivered | Accepted by |
|---|---|---|
| 1 Architecture | Audit, architecture, risks, plan | Documents |
| 2 Foundation | Settings, demo guard, logging, 23-table database, login | Tests, migration on PostgreSQL |
| 3 Market data | Dynamic universe, candles, streams, order books, repair | Tests; 320 instruments, scan about 1.9 s |
| 4 Quant | Causal indicators, 12 regimes, 5 strategies, 0-100 score | Tests that future data never changes a value |
| 5 AI | 6 analysts, decision agent, trade review | Tests with stubs, **no real model** |
| 6 Risk and execution | Sizing, 10 kill switches, verified orders and exits | Tests, **not on Bybit** |
| 7 Backtest and paper | Costed backtest, walk-forward, sensitivity, paper broker | Tests, results above |
| 8 Dashboard | BTC IMPULSE: eleven views, all controls on real endpoints, result of each command verified | Browser suites |
| 9 3D AI core | Market globe, factors, portfolio, order effects, four quality levels and off | Browser suites, 305 markets |
| 10 Integration | Failure recovery | System tests, degraded-state suite |
| 11 Deployment | Docker, backups, guides | Built, started, restored |

## Choices worth knowing
- 1H candles by default: on shorter ones costs eat the result.
- Pullback and reversal strategies are off by default because they did worst in tests.
- Without AI, only setups scoring at least 70 are traded (62 with AI).
- No Redis: one process does not need it. Liquidation and open-interest data are shown only when Bybit supplies them. The liquidation map's levels are an estimate and are labelled as such.
- Lists such as "top opportunities" come from the latest scan; nothing is hard-coded.

## Suggested next steps
1. Run `preflight`, `demo-smoke`, then a week in demo with `AUTO_RESUME=false`.
2. Compare demo fills and slippage with the backtest assumption of 3 bps.
3. Judge the AI only on forward demo trades: at least 100, compared with the setups it rejected.
4. Do not consider real money unless the 95% interval of the average trade is above zero on new data.
