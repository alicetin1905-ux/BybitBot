# Deployment guide

## Server
2 CPU cores, 2 GB RAM, 20 GB disk, Docker, correct clock (NTP). The engine used about 375 MB with 320 markets here.
Bybit refuses API calls from some countries, including the US. Check from the server before anything else:
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://api-demo.bybit.com/v5/market/time   # 200 is good, 403 is blocked
```
Do not work around a block. Also check that perpetuals are offered for your account's region.

## Install
1. `cp .env.example .env && chmod 600 .env`, fill in the required block.
2. In Bybit's Demo Trading, request demo funds (at least 2,000 USDT) and use one-way position mode.
3. `docker compose up -d --build`
4. `docker compose exec backend python -m app.cli preflight` must be all PASS.
5. `docker compose exec backend python -m app.cli demo-smoke --yes`
6. Sign in and press Start. Watch the first trades.

Database migrations run at every start.

## On a Mac without Docker
After `uv sync` in `backend`, `npm ci` in `frontend` and a filled in `backend/.env`:
```bash
bash scripts/mac-service.sh install    # also after an update; further: status, start, stop, uninstall
```
Two login items (`~/Library/LaunchAgents/local.btcimpulse.*.plist`) start the bot and the built dashboard at sign-in and after a
crash. The dashboard is at http://localhost:5173, logs are in `~/Library/Logs/BtcImpulse`. The bot runs with `AUTO_RESUME=true`
whatever `.env` says, so trading continues if it was running and no protection was active. The items hold no keys. The Mac is
kept from idle sleep; it must stay signed in.

## Remote access
The dashboard listens on 127.0.0.1 only. Either use an SSH tunnel (`ssh -L 8080:127.0.0.1:8080 server`, with
`COOKIE_SECURE=false`) or a TLS proxy with `COOKIE_SECURE=true`. Caddy example:
```
trading.example.com {
  reverse_proxy 127.0.0.1:8080
}
```
On a Mac with `scripts/mac-service.sh`, Tailscale is simpler: `tailscale serve --bg 5173` gives an https address that only devices in your own
tailnet can open; `tailscale serve reset` ends it. The dashboard accepts names ending in `.ts.net`. **Never use `tailscale funnel`**: that puts it
on the public internet.

Behind a proxy all logins share one address, so five wrong passwords lock the login for everybody for 15 minutes.

## Running 24/7
- Containers restart by themselves. With `AUTO_RESUME=true` trading continues after a restart if it was running and no
  kill switch needs you. The default `false` waits for an operator.
- `GET /api/health` returns `ready` and `database`. Point an uptime monitor at it.
- `ALERT_WEBHOOK_URL` receives warnings and errors (Slack and Discord compatible).
- Logs are JSON: `docker compose logs -f backend`, and `logs/engine.log` in the `logs` volume.
- `backups/` gets one dump a day. **Old dumps are not deleted**: set your own retention and copy them off the machine.

## Update
```bash
docker compose exec db pg_dump -U cc -Fc cc > before-update.dump
git pull && docker compose up -d --build
```
Open positions keep their stop and targets at the exchange while the backend restarts.
Run only one backend per Bybit account.

## AI
Set `ANTHROPIC_API_KEY`. Each candidate costs seven calls (six analysts, one decision), each closed trade one more, capped
by `AI_MAX_CALLS_PER_HOUR`. The default model needs an organisation with 30-day data retention.

### With a Claude subscription instead of an API key
For your own use, without Docker. Install Claude Code, run `claude` once and sign in, then set in `backend/.env`:
```
AI_PROVIDER=claude_code
```
- One setup costs seven calls: six analysts that do not see each other's answers, then the decision. At most
  `CLAUDE_CODE_MAX_CALLS_PER_HOUR` (28, so four setups). Closed trades are not reviewed.
- `CLAUDE_CODE_SINGLE_CALL=true` asks everything in one call. That saves the plan, but the reports are then **not independent**.
- Claude Code runs in an empty folder without tools, settings, plugins or MCP servers. It gets only the measured values of the
  setup, and none of the bot's keys. An `ANTHROPIC_API_KEY` is ignored, so nothing is billed per call through it.
- When the plan's limit is reached the bot stops asking for 30 minutes, after a failed sign-in for 10. Without an AI answer only
  setups with a score of `MIN_SCORE_WITHOUT_AI` or more are traded.
- If the normal sign-in does not work in the background, run `claude setup-token` and set `CLAUDE_CODE_OAUTH_TOKEN` in `backend/.env`.
- Anthropic's plan limits assume "ordinary, individual usage". Whether a bot that runs all day is ordinary is not stated.
  Offering the bot to others needs an API key.
- Test with `.venv/bin/python -m app.cli preflight`; that asks one real question.


## Studies
Docker images contain no price history. Download it on the host; it is mounted read-only:
`cd backend && uv sync && .venv/bin/python -m app.cli download --kind mt4`
