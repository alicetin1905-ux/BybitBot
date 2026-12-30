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
| POST `/system/resume` | `{"acknowledge":true}` after a manual kill switch |
| POST `/system/stop` |  |
| POST `/system/emergency-stop` | `{"confirm":"EMERGENCY STOP"}` |
| POST `/positions/close-all` | `{"confirm":"CLOSE ALL"}` |
| POST `/positions/{symbol}/close` | `{"confirm":"<symbol>"}` |
| POST `/orders/cancel-all` | `{"confirm":"CANCEL ALL"}` |
| GET `/account/summary` |  |
| GET `/positions` |  |
| GET `/orders` | `limit`, `active` |
| GET `/trades` | `limit`, `symbol` |
| GET `/trades/{trade_id}` |  |
| GET `/performance` | `days` |
| GET `/market/universe` |  |
| GET `/market/scanner` |  |
| GET `/market/opportunities` |  |
| GET `/market/regime` |  |
| GET `/market/correlation` | `symbols` |
| GET `/market/{symbol}` |  |
| GET `/market/{symbol}/candles` | `tf`, `limit` |
| GET `/ai/analyses` | `limit`, `symbol` |
| GET `/ai/agents` |  |
| GET `/risk/status` |  |
| GET `/strategies` |  |
| GET `/backtests` | `limit` |
| POST `/backtests` | `kind` (single, walk_forward, sensitivity), `start`, `end`, `tf`, `min_score`, `strategies`, `symbols`, `dataset` |
| GET `/backtests/{run_id}` |  |

## WebSocket `/ws`
Needs the session cookie and the same origin. The server sends `hello` with a full snapshot, then changes as
`{"type": ...}` messages. Clients only listen. A client that cannot keep up is disconnected and should reconnect.
