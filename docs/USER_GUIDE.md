# User guide

## Status bar
Six lights, each with a symbol and a word: account, API, WebSocket, market data, AI engine and execution. Hover for details. Green works, amber is degraded, red has failed, grey is off or unknown. The first light says
**Bybit Demo** (verified or not), **Paper** or **Simulator**. **System status** at the bottom left sums them up and adds
whether trading runs, is paused or halted. **Emergency stop** at the bottom right is always there, even without a live link.

If the connection drops, a banner says so, all values are dimmed and commands are disabled. The engine keeps running.

## Controls
| Control | Effect |
|---|---|
| Start trading | Allows new entries. Refused until the demo account is verified |
| Pause trading | No new positions. Open ones stay managed |
| Resume trading | After a pause or a kill switch. Some kill switches need your acknowledgement |
| Stop trading | No new entries until you press Start. Stops and targets stay active |
| Close all | Market close of **every** position on the account, checked at the exchange. Pauses new entries |
| Cancel orders | Cancels entries and targets. Stop losses stay; missing targets are placed again for managed positions |
| Emergency stop | Blocks trading, cancels entries, closes everything. Resuming needs an acknowledgement |

After each command the dashboard reads the state again. It reports success only if the result is there; otherwise it says
"accepted, but not in effect" or "outcome unknown". On phones, press **All controls**. The `viewer` login sees everything and
can change nothing.

## Dashboard
- **Top row**: balance, daily PnL, win rate, profit factor, largest drawdown and exposure. All twelve figures are under Portfolio.
- **Market universe**: the globe and how many markets trend up, trend down, are being analyzed, are neutral or carry elevated
  risk. Press a line to highlight those markets. These are trends, **not** trade setups; setups are counted above them.
- **Coin**: the colour of the light and the words below it are the state the engine reports. Around it are six markets: open
  positions first, then the best setups, then the largest markets. Click one to select it.
- **AI intelligence**: a tick for each analyst that answered and an arrow for its view, the final decision, and the confidence
  the model states, which is not calibrated.
- **Risk monitor, performance, chart, open positions**. The arrows icon opens the full view. The buttons left of the chart
  switch volume, EMA, VWAP, RSI, MACD and ATR.

The city, the hooded figure, the brain and all slow movement are decoration.

## 3D universe
| On the globe | Meaning |
|---|---|
| Gold | One of the three best setups |
| Green, red, grey | Up trend or long, down trend or short, neutral |
| Yellow | Elevated risk: unstable, very volatile, or data missing |
| Blue | Being analyzed by the AI now |
| Size | 24h turnover |
| Height above the surface | Setup score |
| Sector, and north to south | Correlation group, and correlation with BTC |
| White flash, light band | Market just analyzed, scan running |
| Line from the centre | Top setup or open position |
| Moving light | Opportunity found, or order sent, as reported by the backend |

The slow rotation is decoration. Drag to rotate, scroll to zoom, right-drag to pan. Click a market: the chart and the AI panel
follow. **Factors** arranges markets by volatility, momentum and relative strength; **Portfolio** shows positions as columns.
Quality is automatic, or low, medium, high, ultra, or off. Everything works without 3D.

The score from 0 to 100 ranks setups. Like the AI confidence, it is **not** a probability of profit.

## Other views
- **Market scanner**: all contracts; search, sort, favorites, filters for side, volume and risk. Click for details.
- **Portfolio**: all key figures and every value per position, with plan, fills and orders under **Details**.
- **AI intelligence**: each decision with every analyst's view.
- **Risk**: use of each limit, kill switches, risk events. Limits change only in the server's `.env`.
- **Performance**: results per period. Sharpe appears from 30 recorded days, the confidence interval from 20 trades.
- **Trade journal**: closed trades with chart, costs, reasons for entry and exit, and AI review.
- **Strategy lab**: backtest, paper and demo results side by side, never merged. Backtests start here.
- **Activity**: every event, with a filter.
- **Settings**: 3D quality, reporting period, connection figures. Trading limits are shown, not changed.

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
