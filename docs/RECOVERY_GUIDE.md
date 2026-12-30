# Recovery guide

At every start the engine verifies the account, reloads its own positions and orders from the database, compares them with
the exchange, repairs missing stops and targets, and only then allows entries.

| Situation | What happens | What you do |
|---|---|---|
| Backend crash or restart | Exits stay at the exchange; state is reconciled | Press Resume, unless `AUTO_RESUME=true` |
| Bybit unreachable | Retries with backoff; api_errors or stale_data switch blocks entries | Nothing; check status.bybit.com |
| Stream drops | Reconnects, fetches missed candles | Nothing |
| Order response lost | The order is looked up by its own id, never sent again blindly | Nothing |
| Stop missing | Attached again; if impossible the position is closed | Read the execution log |
| Reconciliation switch | Exchange and database disagree | Compare Positions with Bybit, fix, then resume with acknowledgement |
| Position "not opened by this engine" | Reported, never touched, counted in exposure | Close it yourself in Bybit |
| Database down | `/health` reports it, start is refused | Restart or restore the database |
| Server lost | Exits stay at Bybit | Restore on a new server (below) |

**Emergency without the dashboard:** open Bybit in Demo Trading and close the positions there. The engine records it.

## Restore a backup
Restore into a new database and keep the damaged one until you have checked the result.
```bash
docker compose stop backend backup
docker compose exec db createdb -U cc cc_restored
docker compose exec -T db pg_restore -U cc -d cc_restored --exit-on-error < backups/cc-YYYY-MM-DD-HHMM.dump
docker compose exec db psql -U cc -d postgres -c 'ALTER DATABASE cc RENAME TO cc_old'
docker compose exec db psql -U cc -d postgres -c 'ALTER DATABASE cc_restored RENAME TO cc'
docker compose up -d
```
Dump and `pg_restore` were tested on 2026-12-30. The two renames were not.

## Leaked key
Delete the key in Bybit first, then create a new one, put it in `.env` and run `docker compose up -d`. If the dashboard
password leaked, change `DASHBOARD_PASSWORD` **and** `SESSION_SECRET`: a new secret ends every session.
