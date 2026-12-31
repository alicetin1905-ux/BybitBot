# Security guide and report (2026-12-30)

## Controls
| Threat | Protection |
|---|---|
| Trading a live account | No live mode. Order hosts are fixed to Bybit's demo hosts, checked at start and on every request |
| Unverified account | Trading cannot start until key, account and permissions are verified |
| Dangerous key | Keys with withdrawal or transfer rights are refused |
| Secret leak | Secrets only in `.env` (git-ignored), masked in logs, never in API responses (tested). None in the frontend or browser storage |
| Dashboard takeover | Password required to start; signed HttpOnly, SameSite=strict cookie; origin check; custom header on writes; 5 failures lock for 15 minutes |
| Too much access | `viewer` role is read-only, enforced by the server. Destructive actions need an explicit confirmation value in the request |
| AI misbehaviour | Answers are validated against a schema. AI sees numbers, not news or web text. The risk engine decides after it |
| Self-modification | None. AI trade reviews are stored as text and change nothing |
| Injection | ORM queries; React escaping; content security policy |
| Containers | Non-root, read-only backend, no capabilities; only the dashboard port is published, on 127.0.0.1 |

## Checks run
- `pip-audit` and `npm audit`: no known vulnerabilities.
- Ruff security rules: clean. Git history searched for common key formats: none.
- Browser tests: no calls to other hosts, no secrets in storage, viewer commands refused by the server, writes without the
  custom header refused, no violation of the content security policy.
- Every login and every refused command is an event in the activity feed and the database, without the typed name or password.
- The dashboard signs nothing and holds no exchange key; the built files were searched for key names.

This was a self-review, not an external penetration test.

## Known limits
- One password per role, no second factor. Keep the dashboard behind TLS, better behind a VPN or SSH tunnel.
- Phone messages pass through the public ntfy server. The random topic (over 100 bits) is the only protection: anyone who has it can read along and
  post fake messages. Messages carry coin, side, price and result in R, never amounts, balances or keys. Viewers do not get the topic.
- A signed-out session is remembered in memory only. After a backend restart a stolen, signed-out cookie would work again
  until it expires (12 hours). Changing `SESSION_SECRET` ends all sessions at once.
- Behind the proxy the login lock applies to everybody at once.
- `.env` and backups are not encrypted: restrict file access.
- API documentation pages are disabled on the server.

## Checklist for the owner
Demo-only key, order and position rights only, IP allowlist for the server; long unique passwords; `chmod 600 .env`; TLS
with `COOKIE_SECURE=true`; backups off the machine; keep the host updated.
