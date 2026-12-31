# API

Base path `/api` through the dashboard, `/` on the backend. Full schema: [openapi.json](openapi.json).

Log in with `POST /auth/login`; the session is an HttpOnly cookie. Every POST needs the header
`X-Requested-With: command-center` and the operator role. Errors are `{"detail": "..."}`.

| Method and path | Query or body |
|---|---|
| GET `/health` |  |
| POST `/auth/login` | `{"username","password"}` |
| POST `/auth/logout` |  |
| GET `/auth/me` |  |
| GET `/system/status` |  |
| GET `/system/events` | `limit`, `kind` |
| POST `/system/start` |  |
| POST `/system/pause` |  |
| POST `/system/resume` | `{"acknowledge":["emergency", ...]}`: every active kill switch that needs a manual reset |
| POST `/system/stop` |  |
| POST `/system/emergency-stop` | `{"confirm":"EMERGENCY STOP"}` |
| POST `/positions/close-all` | `{"confirm":"CLOSE ALL"}` |
| POST `/positions/{symbol}/close` | `{"confirm":"<symbol>"}` |
| POST `/orders/cancel-all` | `{"confirm":"CANCEL ALL"}` |
| GET `/account/summary` |  |
| GET `/account/history` | `hours`: recorded balance, equity, margin, exposure (at most 200 points) |
| GET `/positions` |  |
| GET `/positions/{symbol}/history` | plan, reasons, AI verdict, orders, and fills read from the exchange |
| GET `/orders` | `limit`, `active` |
| GET `/trades` | `limit`, `symbol` |
| GET `/trades/{trade_id}` |  |
| GET `/performance` | `days` (0 = everything): metrics, equity, daily, weekly and monthly PnL, previous period |
| GET `/market/universe` |  |
| GET `/market/scanner` |  |
| GET `/market/opportunities` |  |
| GET `/market/regime` |  |
| GET `/market/correlation` | `symbols` |
| GET `/market/{symbol}` |  |
| GET `/market/{symbol}/candles` | `tf` (1, 3, 5, 15, 30, 60, 240, D), `limit`, `end` in ms. Includes EMA, VWAP, ATR, RSI, MACD |
| GET `/ai/analyses` | `limit`, `symbol` |
| GET `/ai/agents` |  |
| GET `/ai/scorecard` |  |
| GET `/notifications` | the topic only for operators |
| POST `/notifications/on`, `/notifications/off` | operator |
| GET `/risk/status` |  |
| GET `/strategies` |  |
| GET `/backtests` | `limit` |
| POST `/backtests` | `kind` (single, walk_forward, sensitivity), `start`, `end`, `tf`, `min_score`, `strategies`, `symbols`, `dataset` |
| GET `/backtests/{run_id}` |  |

## WebSocket `/ws`
Needs the session cookie and the same origin. Clients only listen; commands go through REST. Every message has the envelope
`{"type", "seq", "ts", "boot"}`: `seq` rises by one, `ts` is Unix time in seconds, `boot` identifies the engine process.
A client that cannot keep up is disconnected.

| `type` | Payload | Sent |
|---|---|---|
| `hello` | `status`, `events[]`, `setups[]`, `positions[]`, `account` | once, after connecting |
| `status` | `status`: mode, phase, kill switches, streams, AI, execution, risk, scan progress, lists, account | every second |
| `phase` | `phase`, `symbol` | on change |
| `progress` | `progress {running,total,analysed,rejected}`, `symbols[]`, `results {symbol: status}` | per batch during a scan |
| `ai` | `ai`: active analyses by market and analyst, failures, calls | when an agent starts or ends |
| `verdict` | `symbol`, `verdict` | after an AI decision |
| `markets` | `rows[]`: price, change, turnover, `oi`, funding, spread, features, score, status | changed rows |
| `setups`, `setup` | `setups[]`, `setup` | after a scan, on change |
| `positions` | `positions[]`, `account` | after reconciliation and on price changes |
| `event` | `event {id, ts, kind, level, message, data}` | as it happens |

Event kinds: `scan_started`, `scan_analysed`, `scan`, `opportunity`, `ai_started`, `ai_decision`, `risk_check`,
`order_submitted`, `order_confirmed`, `order_filled`, `order_rejected`, `order_unknown`, `entry_failed`, `stop_moved`,
`target_hit`, `position_closed`, `kill`, `trading_halted`, `trading_unblocked`, `stream_reconnected`, `control`, `security`,
`risk`, `system`, `universe`. The checks a client should apply are in `frontend/src/lib/schema.ts` and `socket.ts`.
