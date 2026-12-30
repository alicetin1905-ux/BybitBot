# Task tracker

| # | Task | Status | Evidence or blocker |
|---|---|---|---|
| 1 | Audit, architecture, risks, plan | COMPLETE | root documents |
| 2 | Configuration, demo guard, database, login | COMPLETE | `test_foundation`, `test_system` |
| 3 | Universe, candles, streams, repair | COMPLETE | `test_market`, `test_system` |
| 4 | Indicators, regimes, strategies, score | COMPLETE | `test_quant` |
| 5 | AI analysts, decision, review | COMPLETE | `test_ai`, stub in the live stack |
| 6 | Risk engine, execution, position management | COMPLETE | `test_risk`, `test_execution` |
| 7 | Backtest, walk-forward, paper | COMPLETE | `test_backtest`, TEST_REPORT |
| 8 | 2D dashboard and controls | COMPLETE | `frontend/e2e/check.cjs` |
| 9 | 3D command center | COMPLETE | `frontend/e2e/check.cjs` |
| 10 | Integration and failure recovery | COMPLETE | `test_system`, `frontend/e2e/states.cjs` |
| 11 | Docker, backup, documentation | COMPLETE | images built, restore drilled |
| 12 | Verify on real Bybit Demo | BLOCKED | Country block and no credentials here. Owner: `preflight`, `demo-smoke` |
| 13 | Verify with a real AI model | BLOCKED | No API key here. Owner: set `ANTHROPIC_API_KEY` |
| 14 | Multi-day soak test | NOT STARTED | Needs a server |
| 15 | Strategy with a demonstrated edge | NOT STARTED | None found, see TEST_REPORT |

## BTC IMPULSE dashboard

| Phase | State |
|---|---|
| 1 Audit and integration document | done, `docs/DASHBOARD_INTEGRATION.md` |
| 2 Design system | open |
| 3 Backend gaps | in progress |
| 4 Panels | open |
| 5 AI core globe | open |
| 6 Charts | open |
| 7 Controls | open |
| 8 Socket client | open |
| 9 Polish | open |
| 10 Tests | open |
| 11 Validation | open |
