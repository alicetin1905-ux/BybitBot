# Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Bybit blocks API access from this server's country" | Use a server in a country Bybit serves |
| Demo account not verified | Key from the live account, read-only, or with transfer rights. Create it inside Demo Trading |
| Preflight reports the clock | Turn on NTP |
| "DASHBOARD_PASSWORD is not set" | Required in `.env` |
| Login works, then the login page returns | `COOKIE_SECURE=true` over plain http. Use TLS, or `false` for local use |
| Everybody is signed out after a restart | `SESSION_SECRET` is empty |
| "too many attempts" | Five wrong passwords; wait 15 minutes |
| Trading runs but nothing opens | Normal for hours on 1H candles. Check Top opportunities for the rejection reason and Risk for kill switches |
| Many setups "risk rejected" with a low RR | The next target is too close compared with the stop. Intended |
| AI status degraded | Key, credit, or the hourly call limit. Trading continues with the stricter score |
| Amber banner "Connection to the backend lost" | Values are old. The page reconnects by itself; see `docker compose logs backend` |
| 3D slow or missing | Set quality to Low, or use Markets. It never affects trading |
| Study fails with "no candles" | Download history first (deployment guide, Studies) |
| "database belongs to another environment" | Simulator and demo data must not mix. Use a new database |
