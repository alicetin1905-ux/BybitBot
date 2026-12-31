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
- **Second row of the header**: price, change, turnover, funding, open interest and spread of the market in focus. That is the
  market you selected, otherwise an open position, the best setup, or BTC. Chart and order book show the same one.
- **Order book**: the middle of the page, live data from Bybit. Green are bids, red are asks, the gold line is the price.
  Every step is a distance from the price, its height the USDT waiting there (square-root scale). The front row is now, the
  ridges behind it are earlier books, about one a second, since you opened this market. Without new data it stands still.
  The list on the right shows the best levels as numbers. Visible orders can be withdrawn at any moment.
- **Liquidations**: the second button in the same panel. It reads like a chart: price upwards, the last 72 hours to the right, the white line
  is the price. **Red** bands above the price are shorts that would be liquidated if the price rises there, **green** bands below it are longs
  that would be liquidated if it falls there. Brighter means more USDT. A band ends where the price reached it. The bars on the right are the
  levels of now, with the largest groups named. Dots are the largest liquidations that Bybit **really reported** while the bot was running.
  The bands and amounts are an **estimate**. No exchange publishes these levels. The bot derives them from the hourly change of open
  interest over about eight days and assumed leverages (5x to 100x). Real leverage, added margin and older positions are unknown. The bot
  does not trade on it. **Check** beside the title says how good the estimate is: the bot compares it every hour with what really happened and gives a
  verdict after 48 hours. Drag to turn the map, double click to go back.
- **Towers behind it**: every eligible market. Height is 24h turnover, colour as in the table below. A white top is a market
  just analyzed. A beam marks the selected market, open positions and the best setups. Click a tower to open that market.
  Drag to look around, double-click to go back. The frame lights up while the engine works.
- **Market universe**: the same markets as a list, largest first. Press a trend or risk line to show only those, here and in 3D.
  These are trends, **not** trade setups; setups are counted below them.
- **AI intelligence**: a tick for each analyst that answered, a bar to the right for long and to the left for short with its
  confidence, the final decision, and the confidence the model states, which is not calibrated.
- **Risk monitor, performance, chart, open positions**. The arrows icon opens the full view. The buttons left of the chart
  switch volume, EMA, VWAP, RSI, MACD and ATR.

The slow sway of the view is decoration. The start animation ticks a step only when that part has really loaded, takes at most
about four seconds, and stops at a click or a key. It does not play when your system asks for less motion.

## Language
Dutch by default. Settings → Display → Language switches to English. The names in this guide are the English ones.

## Was the AI right?
Under AI intelligence. The bot follows every signal on paper, also those it did not trade, and compares what the AI declined with what it
approved. 1R is the loss planned at the stop. Below 30 finished declined signals it says that it is too early. It changes no decision.

## Messages on your phone
Settings → Messages on your phone → **Turn on**. Install the free app **ntfy**, tap **+** and enter the code shown. You get a message for a new
trade, a closed trade, a safety stop, a serious risk and a failure. The **silence alarm** comes when the bot has been silent for 40 minutes, also when the whole
computer is off. It also comes when you stop the bot on purpose, so turn the messages off first. Messages contain no amounts, but anyone with the code can
read along.

## 3D universe
Every market is a disc with the logo of its coin. The **ring** around the logo shows its state. A coin without a known logo shows its ticker.

| On the globe | Meaning |
|---|---|
| Ring: yellow | One of the three best setups |
| Ring: green, red, grey | Up trend or long, down trend or short, neutral |
| Ring: orange | Elevated risk: unstable, very volatile, or data missing |
| Ring: blue | Being analyzed by the AI now |
| Size | 24h turnover |
| Height above the surface | Setup score |
| Sector, and north to south | Correlation group, and correlation with BTC |
| White flash, light band | Market just analyzed, scan running |
| Line from the centre | Top setup or open position |
| Moving light | Opportunity found, or order sent, as reported by the backend |

The slow rotation is decoration. Drag to rotate, scroll to zoom, right-drag to pan. Click a market: the chart and the AI panel
follow. **Factors** arranges markets by volatility, momentum and relative strength; **Portfolio** shows positions as columns.
The bot fetches the logos from CoinGecko in the background after its first start, and keeps them on this machine. CoinGecko limits requests, so
this can take some minutes; until then tickers are shown. No account data is sent. `COIN_LOGOS=false` in `.env` switches it off.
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
