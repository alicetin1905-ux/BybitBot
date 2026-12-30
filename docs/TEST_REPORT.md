# Test report (2026-12-30)

## Not tested, and why
| Item | Reason |
|---|---|
| Real Bybit Demo: login, orders, fills, streams | Bybit blocks this build machine's country; no credentials. Run `preflight` and `demo-smoke` |
| A real AI model's answers | No API key. The real SDK client was tested against local stub servers |
| Days of continuous running | Longest unattended stretch was minutes. Memory was about 375 MB |
| 3D frame rate on a real graphics card | Only software rendering here: 10-31 FPS with 305 markets |

## Automated tests
| Suite | Result | Command |
|---|---|---|
| Backend | 166 passed | `cd backend && .venv/bin/pytest -q -n 4` |
| Frontend unit | 7 passed | `cd frontend && npm test` |
| Browser, all controls and views | 26 of 26 | `node e2e/check.cjs <url> <password>` |
| Browser, degraded states | 9 of 9 | `node e2e/states.cjs <url> <password> <viewer password> <pid>` |

25 backend tests run the real engine and API against a V5 simulator over real HTTP and WebSocket: full trade lifecycle,
AI rejection and failure, all controls, restart with open position, exchange and stream outages, database failure,
unverified account, daily loss and drawdown, paper mode, hundreds of markets. The execution tests cover lost responses,
crash between intent and result, partial fills, missing stops, rejections and slippage.

The browser suites ran against 305 markets on PostgreSQL. The first suite also passed through the nginx container with its
content security policy. The simulator proves our logic, **not** Bybit's behaviour.

Docker: both images build and the stack starts. Against real Bybit it reported the country block and refused to trade. A
backup was restored into a second database.

Bugs found by running the system and fixed: blank chart (candles in the wrong order), page error on tab change, missing
correlations on short timeframes, first backup taken before tables existed, unclear failure of studies on 5m.

## Does the strategy make money? No evidence that it does
All after fees, 3 bps slippage and assumed funding of 0.01% per 8 hours. 1H candles.

| Study | Trades | Win rate | Average R (95% interval) | Profit factor | Return | Max drawdown |
|---|---|---|---|---|---|---|
| Walk-forward, Oct 2022 - Oct 2024, 23 markets | 1,202 | 41.8% | -0.012 (-0.088 to +0.064) | 0.97 | -25.4% | 39.4% |
| Unseen, Oct - Dec 2026, 10 markets | 27 | 18.5% | -0.59 (-1.01 to -0.18) | 0.34 | -13.9% | 14.4% |

By strategy in the walk-forward: momentum +0.04R, trend -0.03R, breakout -0.05R. In the sensitivity study every variant was
near zero or negative; without slippage +0.005R, with 10 bps -0.08R.

Limits of these numbers:
- The three enabled strategies were chosen after seeing walk-forward results, so that row is slightly flattering.
- The AI layer is not in any backtest: a model may know the past. Only forward demo trading can measure it.
- 23 markets, not the full universe. Turnover was approximated. The 2026 sample is small.

Do not use this with real money.
