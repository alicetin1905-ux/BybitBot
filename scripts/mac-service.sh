#!/bin/bash
# Runs the bot and the dashboard in the background on a Mac, and starts them again at every sign-in.
#   install    build the dashboard, install and start both (also after an update)
#   status     show whether both answer
#   stop       stop both until `start` or the next sign-in
#   start      start both
#   uninstall  stop both and remove the two login items; code, settings and data stay
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/BtcImpulse"
BOT=local.btcimpulse.bot
WEB=local.btcimpulse.dashboard
DOMAIN="gui/$(id -u)"

die() { echo "FOUT: $*" >&2; exit 1; }
loaded() { launchctl print "$DOMAIN/$1" >/dev/null 2>&1; }
answers() { curl -s --noproxy '*' -m 3 -o /dev/null "$1"; }

stop_one() {
  loaded "$1" || return 0
  launchctl bootout "$DOMAIN/$1" 2>/dev/null || true
  for _ in $(seq 1 40); do loaded "$1" || return 0; sleep 1; done
  die "$1 stopt niet"
}

stop_all() { stop_one "$WEB"; stop_one "$BOT"; }

start_all() {
  [ -f "$AGENTS/$BOT.plist" ] && [ -f "$AGENTS/$WEB.plist" ] || die "nog niet geinstalleerd; gebruik: install"
  # Two engines on one database must never run together.
  for p in 8000 5173; do
    if answers "http://localhost:$p/"; then
      die "poort $p is al in gebruik. Ga naar het Terminal-venster van de bot en van het dashboard, druk in beide op Ctrl+C en probeer opnieuw."
    fi
  done
  launchctl bootstrap "$DOMAIN" "$AGENTS/$BOT.plist"
  launchctl bootstrap "$DOMAIN" "$AGENTS/$WEB.plist"
  for _ in $(seq 1 45); do
    if curl -sf --noproxy '*' -m 3 -o /dev/null http://localhost:5173/api/health; then
      echo "Klaar. De bot en het dashboard draaien: http://localhost:5173"
      return 0
    fi
    sleep 1
  done
  die "de bot antwoordt niet. Kijk in $LOGS/bot.log"
}

write_agents() {
  mkdir -p "$AGENTS" "$LOGS"
  ROOT="$ROOT" AGENTS="$AGENTS" LOGS="$LOGS" BOT="$BOT" WEB="$WEB" NODE="$(command -v node)" "$ROOT/backend/.venv/bin/python" - <<'PY'
import os
import plistlib
from pathlib import Path

e = os.environ
root, logs = Path(e["ROOT"]), Path(e["LOGS"])
path = ":".join(dict.fromkeys([str(Path.home() / ".local/bin"), str(Path(e["NODE"]).parent), "/usr/local/bin", "/opt/homebrew/bin",
                               "/usr/bin", "/bin", "/usr/sbin", "/sbin"]))


def agent(label, args, cwd, log, env):
    d = {"Label": label, "ProgramArguments": args, "WorkingDirectory": str(cwd), "RunAtLoad": True, "KeepAlive": True,
         "ThrottleInterval": 30, "ExitTimeOut": 30, "EnvironmentVariables": {"PATH": path} | env,
         "StandardOutPath": str(logs / log), "StandardErrorPath": str(logs / log)}
    (Path(e["AGENTS"]) / f"{label}.plist").write_bytes(plistlib.dumps(d))


# caffeinate watches the bot and ends with it; the bot itself gets the stop signal and can shut down in order.
agent(e["BOT"], ["/bin/sh", "-c", 'caffeinate -i -w $$ & exec "$0" -m app.main', str(root / "backend/.venv/bin/python")],
      root / "backend", "bot.log", {"AUTO_RESUME": "true"})
agent(e["WEB"], [e["NODE"], str(root / "frontend/node_modules/vite/bin/vite.js"), "preview", "--port", "5173", "--strictPort"],
      root / "frontend", "dashboard.log", {})
PY
}

[ "$(uname)" = Darwin ] || die "dit script is voor macOS"
case "${1:-}" in
  install)
    [ -x "$ROOT/backend/.venv/bin/python" ] || die "eerst installeren: cd backend && uv sync"
    [ -d "$ROOT/frontend/node_modules" ] || die "eerst installeren: cd frontend && npm ci"
    grep -qE '^DASHBOARD_PASSWORD=.+' "$ROOT/backend/.env" || die "DASHBOARD_PASSWORD ontbreekt in backend/.env"
    command -v node >/dev/null || die "node niet gevonden"
    if [ "$ROOT/frontend/package-lock.json" -nt "$ROOT/frontend/node_modules/.package-lock.json" ]; then # an update can bring new packages
      echo "Pakketten bijwerken..."
      (cd "$ROOT/frontend" && npm ci --no-audit --no-fund >/dev/null) || die "pakketten bijwerken mislukt; probeer: cd frontend && npm ci"
    fi
    echo "Dashboard bouwen..."
    (cd "$ROOT/frontend" && npm run build >/dev/null) || die "bouwen mislukt; probeer: cd frontend && npm run build"
    stop_all
    write_agents
    start_all ;;
  start) stop_all; start_all ;;
  stop) stop_all; echo "Gestopt. Bij de volgende keer inloggen start alles weer, tenzij je uninstall gebruikt." ;;
  status)
    loaded "$BOT" && echo "bot:       geladen" || echo "bot:       niet geladen"
    loaded "$WEB" && echo "dashboard: geladen" || echo "dashboard: niet geladen"
    curl -sf --noproxy '*' -m 5 -o /dev/null http://localhost:5173/api/health && echo "beide antwoorden: http://localhost:5173" || { echo "geen antwoord; logboek: $LOGS"; exit 1; } ;;
  uninstall)
    stop_all
    rm -f "$AGENTS/$BOT.plist" "$AGENTS/$WEB.plist"
    echo "Verwijderd. Code, instellingen en gegevens staan er nog." ;;
  *) echo "Gebruik: $0 install | status | start | stop | uninstall"; exit 2 ;;
esac
