# Dashboard integration

Written before the redesign (phase 1 of the BTC IMPULSE dashboard brief) and kept in step with the code.
Ground rule: the browser shows what the backend reports. It computes no signal, no risk decision and no order.

## 1. What exists and is reused

| Area | Source | Used for |
|---|---|---|
| Engine state | `Engine.status()` | status bar, phase, scanner totals, AI state |
| Markets | `Engine.market_row()` | globe nodes, market scanner |
| Setups | `Setup.as_dict()` | opportunities, planned levels on the chart, AI panel |
| Positions | `Engine.positions_view()`, reconciled with the exchange about every 3 s | position monitor, globe |
| Risk | `Engine.risk_view()`, `app/risk/engine.py` | risk monitor. Display only |
| AI | `AiDesk`, `ai_analyses`, `agent_analyses` | AI intelligence panel, history |
| Journal | `trades`, `positions.plan`, `trade_reviews`, `order_fills` | trade journal |
| Equity | `performance_metrics`, one point every 5 minutes | equity curve, KPI history |
| Audit trail | `system_events`, `risk_events` | activity feed |

## 2. Endpoints per panel

| Panel | REST | WebSocket |
|---|---|---|
| Status bar | `/system/status` | `hello`, `status`, `phase` |
| KPI strip | `/account/summary`, `/performance?days=` | `status.account`, `positions` |
| Order book | `/market/{symbol}/book`, every second | - |
| Towers and globe | `/market/scanner` | `markets`, `progress`, `phase`, `setup`, `event` |
| Scanner funnel | `/market/opportunities` | `progress`, `setups`, `setup`, `status.lists` |
| AI intelligence | `/ai/analyses`, `/ai/agents` | `ai`, `verdict`, `setup` |
| Market scanner | `/market/scanner` | `markets` |
| Chart | `/market/{symbol}/candles`, `/trades?symbol=` | `positions`, `setup` for level lines |
| Positions | `/positions`, `/positions/{symbol}/history` | `positions` |
| Risk monitor | `/risk/status` | `event` (kill, risk) |
| Performance | `/performance?days=` | `event` (position_closed) triggers a reload |
| Journal | `/trades`, `/trades/{id}` | same |
| Activity feed | `/system/events` | `event` |
| Controls | `/system/start, pause, resume, stop, emergency-stop`, `/orders/cancel-all`, `/positions/close-all`, `/positions/{symbol}/close` | `event` (control), `status` |

## 3. Gaps found, and how each is closed

| Gap | Resolution |
|---|---|
| Messages carry no sequence number or time | Every message gets `seq`, `ts` and the `boot` id of the engine process |
| Events carry no identifier | Every event gets `id` (`boot-number`); stored events keep it in `data.event_id` |
| Steps between scan and order are not reported | New events: `scan_started`, `scan_analysed` (batch), `ai_started`, `ai_decision`, `risk_check` (passed or failed), `order_confirmed`, `trading_halted`, `trading_unblocked`, `stream_reconnected`, `security` |
| Open interest missing from market rows | Added. Null when the exchange does not send it |
| Long and short candidates not counted | `lists.long`, `lists.short`, `lists.top` |
| Chart has only EMA and no 3m | 3m offered; VWAP, ATR, RSI and MACD calculated by the same functions the strategies use |
| Performance statistics ignore the period | The period now applies to trades and equity |
| No history behind KPI cards | `/performance` returns daily results; the cards draw recorded equity |
| No execution engine state | `status.execution` |
| No correlation analyst | A sixth analyst reads the measured correlations. It can veto like the others |
| Login and command attempts not audited | `security` events without passwords or tokens |

## 4. Message envelope

```json
{"type": "...", "seq": 1042, "ts": 1790000000.12, "boot": "a1b2c3d4", "...": "payload"}
```

`seq` increases by one for every published message and restarts with a new `boot`. The client
1. drops a message whose shape is invalid, and counts it;
2. ignores `seq` values it has already processed;
3. on a gap or a new `boot` reloads the state over REST;
4. treats 5 s without a message as stale (the backend sends `status` every second), and reconnects after 15 s;
5. reconnects with growing delay (1 s to 15 s, with jitter). `hello` then replaces the state completely.

While the connection is down or stale the values are dimmed, labelled "not current", and controls are disabled, except the emergency stop. The engine does not depend on any dashboard.

## 5. Globe layout

Rules, all in `frontend/src/three/layout.ts`:

- **Longitude** is the correlation group. Groups come from the hourly return correlation matrix; each gets a sector whose width follows its number of members. Markets in groups of one or two share the last sector.
- **Latitude** is the rank of the correlation with BTC inside the sector: north is most correlated.
- **Size** is `log10` of 24h turnover, normalised between 1M and 10B USDT.
- **Height above the surface** is the setup score. Markets without a setup lie on the surface.
- **Colour**: gold is one of the three best valid setups; orange is elevated risk (unstable, high volatility or no data); green and red are trend; grey is neutral, blue is being analyzed.
- When fewer than half of the markets have a group, the view is labelled "Visual market universe" and position carries no meaning.

Motion with meaning: a flash is an analysed market, a sweep is a running scan, a beam is a valid setup or a position, travelling light is an order. The slow rotation of globe and rings is decoration and stops with "reduced motion".

## 5a. Coin logos
`GET /market/logos` (login required, ETag) returns `{complete, logos: {symbol: data URL}}` from `backend/app/market/logos.py`. A logo is looked up
by the CoinGecko project of the Bybit contract, never by ticker, because many projects share one. Only PNG, JPEG, GIF and WebP up to 100 kB from
CoinGecko's image hosts are accepted; SVG is refused. The list is renewed daily, pictures are cached in `LOGO_FOLDER`. Nothing here reaches scoring,
risk or orders, and any failure leaves the tickers in place. The browser draws all logos in one texture (`src/three/atlas.ts`); lists use the same pictures (`src/lib/logos.ts`). The logos
belong to their owners and are not part of this repository.

## 5b. Order book landscape

`three/Stage.tsx` draws it, `lib/book.ts` prepares it. `GET /market/{symbol}/book` returns up to 50 levels a side. The engine subscribes to
the book of a market somebody looks at, for 60 seconds after the last request and for three markets at most. These books live in
`Engine.feed`. Scoring, AI and execution read only `Engine.books`, which holds markets under decision or in a position, so looking at a market
never changes a decision (`test_watching_a_book_never_feeds_decisions`). A book older than 15 seconds is not sent.
Bloom, tone mapping and edge smoothing come from the `postprocessing` package and run from Medium quality on a graphics card.

## 5c. Liquidation map
`GET /market/{symbol}/liquidations` from `backend/app/market/liquidations.py`, drawn by `three/LiqLand.tsx`. Two sources that are never mixed:
- **Estimated**: 200 hourly candles and open interest values. A rise in open interest is one new long and one new short per contract, spread over
  the range of that hour and over `LEVERAGE`, with `MAINTENANCE` as margin. Levels disappear when the price reaches them; other closing shrinks
  all levels alike. Cached for two minutes. Without a day of open interest there is no estimate, and the panel says so.
- **Recorded**: the `allLiquidation` stream of all eligible markets, on its own connections, stored for 3 days in the table `liquidations`.

Both use a separate REST client and separate sockets, so a failure never counts for the API error kill switch, and the liquidation figures the AI
receives (`Engine.liqs`) are unchanged. `test_route_and_that_trading_never_sees_it` checks this. The leverage shares are an assumption.

Every full hour the map as it was at the start of that hour is compared with the liquidations reported during it, only at prices the market
visited (table `liquidation_checks`). A score of 0.5 is chance. The response carries `check` with a verdict: `early` below 48 hours, then `better`,
`chance` or `worse`, depending on whether the 95% interval leaves out 0.5. Hours count as observations, not markets, because markets move together.

## 5d. Was the AI right?
`backend/app/shadow.py` follows every signal on paper, traded or not, with the exit rules and costs of the backtest and the candles the engine
already has. Results are in R in the table `shadow_trades`. `GET /ai/scorecard` groups them by what the AI decided and draws no conclusion below 30
finished signals. Decisions never read this table.

## 5e. Phone messages
`backend/app/notify.py` publishes to ntfy (`NTFY_URL`). Off until an operator switches it on in Settings. Each heartbeat replaces a message
that is scheduled 40 minutes ahead; if the bot or the computer stops, nobody replaces it and ntfy delivers it. A failure here never
reaches the kill switches or the error counters.

## 5f. Language
`src/lib/i18n.ts`: `tr()` for texts of the interface, `say()` for texts of the engine. English is the source and the key, the Dutch is in
`src/lib/nl.ts`. A unit test fails when a translation is missing. Dutch is the default, English is a choice in Settings. `TEXT_LANGUAGE` sets the
language of AI explanations and phone messages; it changes the wording only, never the judgement.

## 6. What is deliberately not shown

- The AI confidence is the model's own statement after rule-based discounts. It is not calibrated, and the panel says so.
- Sharpe appears from 30 daily results, confidence intervals from 20 trades. Below that the field gives the reason.
- "Size" is not a probability of profit, and neither is the score.

## 7. Order of work

1 audit and this document, 2 design system, 3 backend gaps, 4 panels, 5 globe, 6 charts, 7 controls, 8 socket client, 9 polish, 10 tests, 11 validation. Progress is in `TASK_TRACKER.md`.
