# Implementation plan

| Phase | Objective | Main files | Depends on | Acceptance criteria | Fails if |
|---|---|---|---|---|---|
| 1 Architecture | Audit, V5 docs, design | `*.md` | - | Constraints known and documented | Exchange facts assumed |
| 2 Foundation | Config, logging, DB, auth, demo guard | `app/config.py`, `db.py`, `exchange/` | 1 | Non-demo hosts rejected; secrets redacted; migrations run on PostgreSQL | Any path to a live host |
| 3 Market data | Universe, candles, WS, validation | `app/market/` | 2 | Paginated discovery, gap repair, stale detection, 300+ symbols | Signals on incomplete candles |
| 4 Quant | Indicators, regime, strategies, score | `app/quant/` | 3 | Causality proven for every feature and signal | Future data used |
| 5 AI | Agents, schema, budget, fallback | `app/ai/` | 4 | Timeout / bad output / refusal all end safely | AI can raise risk |
| 6 Risk + execution | Sizing, kill switches, orders, SL/TP | `app/risk/`, `app/execution/` | 4 | Limits enforced; no duplicates; fills verified | Unprotected position survives |
| 7 Backtest + paper | Costed simulation, walk-forward | `app/backtest/` | 4, 6 | Runs on real data with same logic as live | Unrealistic fills |
| 8 2D dashboard | All panels on real APIs | `frontend/src` | 2-7 | Loading/empty/error/stale states | Decorative buttons |
| 9 3D | Core, universe, portfolio | `frontend/src/three` | 8 | Hundreds of nodes, driven by backend state | Fake activity |
| 10 Integration | End-to-end, failure recovery | `backend/tests/test_system.py`, `frontend/e2e/` | all | Full pipeline; restart without duplicates | - |
| 11 Deployment | Docker, backup, guides | `docker-compose.yml`, `docs/` | 10 | Images build, restart recovery | - |

Status is tracked in `TASK_TRACKER.md`. A task is COMPLETE only after its tests pass.
