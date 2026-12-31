# Test report (2026-12-31)

## Not tested, and why
| Item | Reason |
|---|---|
| Real Bybit Demo: login, orders, fills, streams | Bybit blocks this build machine's country; no credentials. Run `preflight` and `demo-smoke` |
| A real AI model's answers | No API key. The real SDK client was tested against local stub servers |
| Days of continuous running | Longest unattended stretch was minutes. Memory was about 375 MB |
| 3D frame rate on a real graphics card, real phones and tablets | Only software rendering and emulated screens here, see below |
| Liquidation map with Bybit's data | Bybit is blocked here. The simulator's open interest and liquidations are invented. The bot compares the estimate with real liquidations by itself and shows a verdict after 48 hours |
| A message arriving on a real iPhone | Tested up to a local ntfy 2.41.0 server: delivery, replacement and withdrawal of the silence alarm |
| The AI report with real decisions | Needs 30 finished declined signals. The calculation is tested with constructed candles |
| Open interest in the dashboard | The simulator sends none. The column shows a dash; the calculation has a unit test |

## Automated tests
| Suite | Result | Command |
|---|---|---|
| Backend | 219 passed | `cd backend && .venv/bin/pytest -q -n 4` |
| Frontend unit | 34 passed | `cd frontend && npm test` |
| Browser, panels against backend figures, all sizes | 64 of 64 and 11 of 11 for screen sizes | `node e2e/panels.cjs <url> <password>` |
| Browser, faults | 28 of 28 | `node e2e/faults.cjs <url> <password> <viewer password>` |
| Browser, trading commands and backend restart | 22 of 22 (last run without the restart) | `node e2e/commands.cjs <url> <password> <pid or 0> <simulator url>` |

25 backend tests run the real engine and API against a V5 simulator over real HTTP and WebSocket: full trade lifecycle,
AI rejection and failure, all controls, restart with open position, exchange and stream outages, database failure,
unverified account, daily loss and drawdown, paper mode, hundreds of markets. The execution tests cover lost responses,
crash between intent and result, partial fills, missing stops, rejections and slippage.

The browser suites use the English texts and check the switch to Dutch. Earlier they ran against 305 markets on PostgreSQL. Panels and commands also passed through the nginx container with its
content security policy. The fault suite cuts, silences and corrupts the connection, fails and loses commands, and empties the
account. The number of command checks depends on whether a position is open: closing one managed position passed in an earlier
run and was skipped in another because none was open. For the last run a test-only launcher outside the repository switched off the signal age and price
drift checks and widened the stop limit, so that an order existed; the product keeps both. The simulator proves our logic, **not** Bybit's behaviour.

Docker: both images build and the stack starts. Against real Bybit it reported the country block and refused to trade. A
backup was restored into a second database.

Bugs found by running the system and fixed: blank chart (candles in the wrong order), page error on tab change, missing
correlations on short timeframes, first backup taken before tables existed, unclear failure of studies on 5m,
moving light effects in the 3D views that stood still because the 3D library copied their values,
stored exit and target orders that stayed "submitted" for ever, historical charts that ignored their end date.

One backend test, `test_full_pipeline_order_fill_target_close_journal`, failed once when the suites ran side by side: the simulated
position had already closed when the test looked for the break-even stop. It then passed three times alone and in a full rerun.
The likely cause is timing under load; this is not proven.

The nginx container was not rebuilt after the two redesigns, and the second one was not checked against its content security policy.
The light effects of the 3D scene switch off without a graphics card. They were run once by hiding that fact from the page: no errors.
The real Bybit order book has not been seen in the dashboard here; the simulator's book is synthetic.

Claude Code with a subscription: the bot's side is tested against a stand-in program (answers, bad output, limits, sign-in, timeouts,
no tools, no secrets passed on). The real program 2.1.358 was also run against a local imitation of the API. With a real Pro
subscription on a Mac the `preflight` question was answered; a full analysis of a setup has not been seen there yet.

`scripts/mac-service.sh` was rehearsed on Linux with stand-ins for `launchctl` and `caffeinate`, not on a Mac.

## Dashboard performance
`node e2e/bench.cjs <url> <password>`, 305 markets, 1600x950, **software rendering without a graphics card**, one run.

| 3D quality | First figures | Page FPS | Main thread blocked | Heap |
|---|---|---|---|---|
| Off | 285 ms | 60 | 0% | 21 MB |
| Low | 307 ms | 47 | 0% | 22 MB |
| Medium | 284 ms | 46 | 0% | 25 MB |
| High | 378 ms | 46 | 0% | 23 MB |
| Ultra | 285 ms | 46 | 0% | 25 MB |

Page FPS is how smoothly the page responds, not how often the 3D scene is drawn. The scenes draw at a limited rate and rest after
each frame, so a slow machine stays usable. Without a graphics card automatic quality uses Low and the light effects are off at
every level, which is why the levels differ little here. Otherwise it starts at Medium and moves between Low and High.
**Not measured on a real graphics card.** First load transfers about 1.2 MB.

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
