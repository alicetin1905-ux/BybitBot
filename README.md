# BTC IMPULSE: AI Trading Command Center (Bybit Demo)

Scans every eligible Bybit USDT perpetual, ranks setups, asks a panel of AI analysts, applies an independent risk
engine and trades autonomously on **Bybit Demo Trading**. A dashboard with the live Bybit order book and all markets in 3D shows and controls it.

> **There is no live-trading mode.** The code only accepts Bybit's demo host for orders.
>
> **The strategy has no demonstrated edge.** Walk-forward on 2022-2024: 1,202 trades, average -0.01R (95% interval
> -0.09 to +0.06), -25% return. On 27 trades in Oct-Dec 2026: -0.59R on average. See [TEST_REPORT](docs/TEST_REPORT.md).
>
> **Not yet run against Bybit itself.** Bybit blocks the country the build machine is in. Run `preflight` and
> `demo-smoke` first (below).

## Start
Needs Docker and a server in a country Bybit serves.
```bash
cp .env.example .env      # fill in the "Required" block; for http://localhost set COOKIE_SECURE=false
docker compose up -d --build
docker compose exec backend python -m app.cli preflight          # read-only checks
docker compose exec backend python -m app.cli demo-smoke --yes   # opens and closes one minimum-size demo order
```
Open http://127.0.0.1:8080, sign in, press **Start trading**.

Create the API key while your Bybit account is switched to *Demo Trading*, with contract order and position rights
only. The bot refuses keys that can withdraw or transfer.

## Without Docker
```bash
cd backend && uv sync && cp ../.env .env && .venv/bin/python -m app.main     # port 8000, SQLite by default
cd frontend && npm ci && npm run dev                                         # port 5173
```

## Try it without Bybit
The simulator replays candles over the same V5 API. The dashboard is then labelled SIMULATOR.
```bash
cd backend && .venv/bin/python -m app.cli download --kind mt4        # real history, optional
.venv/bin/python -m simulator --data data/mt4 --synthetic 300 --port 9100
# backend/.env: ALLOW_LOCAL_SIMULATOR=true, BYBIT_API_KEY=simkey, BYBIT_API_SECRET=simsecret,
#   BYBIT_REST_URL=http://127.0.0.1:9100, BYBIT_PRIVATE_WS_URL=ws://127.0.0.1:9100/v5/private,
#   BYBIT_PUBLIC_WS_URL=ws://127.0.0.1:9100/v5/public/linear
```

## Documents
| | |
|---|---|
| Use | [User guide](docs/USER_GUIDE.md), [Troubleshooting](docs/TROUBLESHOOTING.md) |
| Operate | [Deployment](docs/DEPLOYMENT_GUIDE.md), [Recovery](docs/RECOVERY_GUIDE.md), [Security](docs/SECURITY_REPORT.md) |
| Understand | [Architecture](ARCHITECTURE.md), [API](docs/API.md), [Audit](PROJECT_AUDIT.md), [Risks](RISK_REGISTER.md) |
| Status | [Final report](docs/FINAL_IMPLEMENTATION_REPORT.md), [Tests](docs/TEST_REPORT.md), [Tracker](TASK_TRACKER.md), [Plan](IMPLEMENTATION_PLAN.md) |
