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
| 8 | 2D dashboard and controls | COMPLETE | `frontend/e2e/panels.cjs`, `commands.cjs` |
| 9 | 3D command center | COMPLETE | `frontend/e2e/panels.cjs` |
| 10 | Integration and failure recovery | COMPLETE | `test_system`, `frontend/e2e/faults.cjs` |
| 11 | Docker, backup, documentation | COMPLETE | images built, restore drilled |
| 12 | Verify on real Bybit Demo | BLOCKED | Country block and no credentials here. Owner: `preflight`, `demo-smoke` |
| 13 | Verify with a real AI model | BLOCKED | No API key here. Owner: set `ANTHROPIC_API_KEY` |
| 14 | Multi-day soak test | NOT STARTED | Needs a server |
| 15 | Strategy with a demonstrated edge | NOT STARTED | None found, see TEST_REPORT |

## BTC IMPULSE dashboard

| Phase | State |
|---|---|
| 1 Audit and integration document | done, `docs/DASHBOARD_INTEGRATION.md` |
| 2 Design system | done, `src/index.css`, `components/ui.tsx` |
| 3 Backend gaps | done, `backend/tests/test_dashboard.py` |
| 4 Panels | done, `e2e/panels.cjs` |
| 5 AI core globe | done, `src/three` |
| 6 Charts | done, `components/Chart.tsx` |
| 7 Controls | done, `e2e/commands.cjs` |
| 8 Socket client | done, `src/lib/socket.test.ts`, `e2e/faults.cjs` |
| 9 Polish | done, checked at 390 to 2560 px. Second redesign on 31 Dec: Bybit-like colours, order book landscape and market towers in `three/Stage.tsx`, start animation in `components/Intro.tsx`. Coin logos on the globe: `app/market/logos.py`, `three/atlas.ts`. Liquidation map: `app/market/liquidations.py`, `three/LiqLand.tsx` |
| 10 Tests | done, `docs/TEST_REPORT.md` |
| 11 Validation | done on the simulator. **Open: real Bybit Demo, a real AI model, a real graphics card** |
| 12 Follow-up | done: AI report (`app/shadow.py`), phone messages (`app/notify.py`), reuse of AI answers after a restart, check of the liquidation map, Dutch interface (`src/lib/nl.ts`), logos in lists. **Open: message on a real iPhone** |
| 13 Scan at 00:00 UTC | fixed on 1 Jan: the scan ran before the closed daily candle was fetched, so that hour was lost every day. `Engine.complete_bars`, `test_scan_at_midnight_waits_for_the_daily_candle` |
