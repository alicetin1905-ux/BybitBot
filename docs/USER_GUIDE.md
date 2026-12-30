# User guide

## Header
The badge shows the environment: **BYBIT DEMO**, **PAPER** or **SIMULATOR**. Beside it are system, trading, account,
data, stream and AI status, equity and today's result. **Emergency stop** is always visible.

| Control | Effect |
|---|---|
| Start autonomous trading | Allows new entries. Refused until the demo account is verified |
| Pause new entries | No new positions. Open ones stay managed |
| Stop all trading | Same, until you press Start again. Stops and targets stay active |
| Cancel all orders | Cancels entries and targets. Stop losses stay; missing targets are placed again for managed positions |
| Close all positions | Market close, then checked at the exchange |
| Emergency stop | Stops trading, cancels orders, closes everything. Resuming needs an acknowledgement |

The `viewer` login sees everything and can change nothing.

## Command center
The ball in the centre is the engine. Its label is the backend's real state: idle, scanning, analysing, opportunity
found, order submitted, order filled, position active, risk warning, emergency.

| In the 3D view | Meaning |
|---|---|
| Green, red, blue | Up trend, down trend, neutral |
| Purple | Being analysed by the AI now |
| Amber | Unstable, very volatile, or data missing |
| Size, brightness, height | 24h turnover, setup score, momentum |
| Correlation layout | Neighbours are correlated; closer to the centre means more correlated with BTC |
| Factors layout | Volatility left to right, momentum vertical, relative strength in depth |
| Portfolio layout | One column per position with size, margin, stop, target and status |

Drag to rotate, scroll to zoom, right-drag to pan. Click a market for its chart and details. Order effects appear only
after the backend reports a submission or a confirmed fill. Without WebGL, use the Markets tab: same data.

## Other tabs
- **Markets**: sortable, searchable table of all contracts.
- **Portfolio**: equity, results, positions, trades. Click a closed trade for its journal and AI review.
- **AI**: each decision with every analyst's view.
- **Risk**: limits, usage, kill switches. Limits change only in the server's `.env`.
- **Strategy lab**: backtest, paper and demo results side by side, never merged. Start studies here.

## How a trade happens
1. When a candle closes, all markets are scanned for five strategies (three are enabled).
2. Each setup gets 0-100 points for trend, momentum, volume, liquidity, relative strength, regime, reward/risk and more.
3. The best ones go to five AI analysts and a decision agent. The AI can reject, or move the stop
   to 0.6-1.6x the original distance; the size is then recalculated. It cannot raise risk or flip the direction. If the AI is down, only setups scoring at least 70 are traded.
4. The risk engine sets the size or rejects.
5. The entry carries its stop loss. After a verified fill, three reduce-only targets follow (1.5R, 2.5R, 3.5R).
6. After target 1 the stop moves to break-even, after target 2 it locks 1R and trails.

## Kill switches
These block new entries; open positions stay managed.
- Clear by themselves: daily loss (next UTC day), API errors, stale data, extreme volatility, invalid exposure.
- Need your acknowledgement: drawdown, order failures, abnormal slippage, reconciliation problem, emergency.
