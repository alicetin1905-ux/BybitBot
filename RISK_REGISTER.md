# Risk register

| # | Risk | Impact | Mitigation | Residual |
|---|---|---|---|---|
| R1 | Bybit unreachable from the build environment (geo-block) | Demo behaviour unverified | V5 simulator; `preflight` and `demo-smoke` commands | **Open until run by the owner** |
| R2 | Strategies have no edge | Demo losses | Costed backtests, walk-forward, published honestly | **Open**, see TEST_REPORT.md |
| R3 | Accidental live trading | Real loss | No live mode; host allowlist; key verified on demo host | Low |
| R4 | Duplicate orders after timeout/restart | Double exposure | Write-ahead intent, deterministic link id, reconciliation before entries | Low |
| R5 | Unprotected position | Large loss | Stop attached to entry, verified, re-attached, else emergency close | Low |
| R6 | Lookahead bias | False confidence | Causality tests; next-bar-open fills; stop-first intrabar rule | Low |
| R7 | Survivorship bias | Optimistic results | Archive includes delisted symbols, but the 15m set is Bybit's own selection of 23 | Medium |
| R8 | AI outage, bad output, prompt injection | Wrong entries | Schema validation, only numeric features in prompts, AI can veto, or move the stop within bounds before the risk engine sizes the trade | Low |
| R9 | API secret leak | Account abuse | `SecretStr`, log redaction, `.env` ignored, never returned by API | Low |
| R10 | Dashboard abuse | Unauthorised control | Login, HttpOnly SameSite cookie, custom header on writes, rate-limited login | Low; TLS is required |
| R11 | Highly correlated alts | Cluster loss | Correlated-group risk cap 2% | Medium |
| R12 | Demo fills unlike live fills | Over-optimism | Documented; no claim of live performance | Accepted |
