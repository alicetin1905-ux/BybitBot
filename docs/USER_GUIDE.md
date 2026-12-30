# User guide

## Status bar
Eight lights, each with a symbol and a word: account, API, WebSocket, market data, AI engine, execution, trading and
emergency. Hover for details. Green works, amber is degraded, red has failed, grey is off or unknown. The first light says
**Bybit Demo** (verified or not), **Paper** or **Simulator**. **Emergency stop** is always there, even without a live link.

If the connection drops, a banner says so, all values are dimmed and commands are disabled. The engine keeps running.

## Controls
| Control | Effect |
|---|---|
| Start autonomous trading | Allows new entries. Refused until the demo account is verified |
| Pause new entries | No new positions. Open ones stay managed |
| Resume trading | After a pause or a kill switch. Some kill switches need your acknowledgement |
| Stop trading | No new entries until you press Start. Stops and targets stay active |
| Close all positions | Market close of **every** position on the account, checked at the exchange. Pauses new entries |
| Cancel all orders | Cancels entries and targets. Stop losses stay; missing targets are placed again for managed positions |
| Emergency stop | Blocks trading, cancels entries, closes everything. Resuming needs an acknowledgement |

After each command the dashboard reads the state again. It reports success only if the result is there; otherwise it says
"accepted, but not in effect" or "outcome unknown". On phones, press **All controls**. The `viewer` login sees everything and
can change nothing.

## Command view
The market globe in the centre shows every scanned market. The coin in the middle is the engine; its glow is the current state.

| On the globe | Meaning |
|---|---|
| Gold | One of the three best setups |
| Green, red, blue | Up trend or long, down trend or short, neutral |
| Amber | Elevated risk: unstable, very volatile, or data missing |
| Purple | Being analyzed by the AI now |
| Size | 24h turnover |
| Height above the surface | Setup score |
| Sector, and north to south | Correlation group, and correlation with BTC |
| White flash, light band | Market just analyzed, scan running |
| Line from the centre | Top setup or open position |
| Moving light | Opportunity found, or order sent, as reported by the backend |

The slow rotation is decoration. Drag to rotate, scroll to zoom, right-drag to pan. Click a market: the chart and the AI panel
follow. **Factors** arranges markets by volatility, momentum and relative strength; **Portfolio** shows positions as columns.
Quality is automatic, or low, medium, high, ultra, or off. Everything works without 3D.

Around it: key figures with a period, scanner, AI intelligence, live activity, chart (EMA, VWAP, RSI, MACD, ATR, entry, stop,
targets, trades), open positions and the risk monitor.

The score from 0 to 100 ranks setups. Like the AI confidence, it is **not** a probability of profit.

## Other views
- **Markets**: all contracts; search, sort, favorites, filters for side, volume and risk. Click for details.
- **Positions**: every value per position, with plan, fills and orders under **Details**.
- **AI**: each decision with every analyst's view.
- **Risk**: use of each limit, kill switches, risk events. Limits change only in the server's `.env`.
- **Performance**: results per period. Sharpe appears from 30 recorded days, the confidence interval from 20 trades.
- **Journal**: closed trades with chart, costs, reasons for entry and exit, and AI review.
- **Strategy lab**: backtest, paper and demo results side by side, never merged. Start studies here.

## How a trade happens
1. When a candle closes, all markets are scanned for five strategies (three are enabled).
2. Each setup gets 0-100 points for trend, momentum, volume, liquidity, relative strength, regime, reward/risk and more.
3. The best ones go to six AI analysts and a decision agent. The AI can reject, or move the stop
   to 0.6-1.6x the original distance; the size is then recalculated. It cannot raise risk or flip the direction. If the AI is down, only setups scoring at least 70 are traded.
4. The risk engine sets the size or rejects.
5. The entry carries its stop loss. After a verified fill, three reduce-only targets follow (1.5R, 2.5R, 3.5R).
6. After target 1 the stop moves to break-even, after target 2 it locks 1R and trails.

## Kill switches
These block new entries; open positions stay managed.
- Clear by themselves: daily loss (next UTC day), API errors, stale data, extreme volatility, invalid exposure.
- Need your acknowledgement: drawdown, order failures, abnormal slippage, reconciliation problem, emergency.
