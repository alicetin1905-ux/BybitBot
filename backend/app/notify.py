"""Phone notifications through ntfy. The operator switches them on in the dashboard.

Whoever knows the topic can read along, so it is a long random name, only operators see it, and messages hold no balances, amounts or secrets.
The silence alarm is a message that the server delivers later unless the bot replaces it in time. It therefore also works when the whole computer
is off. It says nothing about the reason.
"""
from __future__ import annotations

import asyncio
import logging
import secrets
import time

import httpx

from app.config import Settings
from app.db import Database
from app.risk.kill import KINDS

log = logging.getLogger("notify")

BEAT_S, SILENCE_MIN = 900, 40  # 96 a day, below the free limit of 250 messages
HOURLY = 30
QUIET_S = {"ai": 12 * 3600, "start": 3600, "risk": 600, "kill": 60}
SEQ = "silence"

NL = {
    "opened": "Nieuwe trade: {coin} {side}", "opened_t": "Ingestapt op {price}. Omgeving: {env}.",
    "closed": "{coin} {side} gesloten: {r}R", "closed_t": "Reden: {why}. Omgeving: {env}.",
    "kill": "Veiligheidsstop: {what}", "kill_t": "De bot opent geen nieuwe trades. Open posities houden hun stop.",
    "flat_t": "De bot opent geen nieuwe trades en probeert alle posities te sluiten. Kijk in het dashboard of dat gelukt is.",
    "manual": " Dit moet je zelf vrijgeven in het dashboard.",
    "free": "Handel weer vrij", "free_t": "Er is geen veiligheidsstop meer actief.",
    "risk": "Risico: controleer de bot", "risk_t": "Er is een ernstig risico gemeld. Kijk in het dashboard bij Risico.",
    "start": "De bot kan niet starten", "start_t": "Hij blijft het proberen. Kijk in het dashboard voor de oorzaak.",
    "ai": "Claude antwoordt niet", "ai_auth": "De aanmelding van Claude op je Mac is verlopen. Meld je daar opnieuw aan.",
    "ai_t": "Meerdere analyses achter elkaar zijn mislukt. Zonder AI handelt de bot alleen bij een hogere score.",
    "test": "Meldingen werken", "test_t": "Zo ziet een bericht van je bot eruit.",
    "silence": "De bot is stil", "silence_t": "Al minstens {n} minuten geen teken van leven. Kijk of je Mac aan staat en internet heeft.",
}
EN = {
    "opened": "New trade: {coin} {side}", "opened_t": "Entered at {price}. Environment: {env}.",
    "closed": "{coin} {side} closed: {r}R", "closed_t": "Reason: {why}. Environment: {env}.",
    "kill": "Safety stop: {what}", "kill_t": "The bot opens no new trades. Open positions keep their stop.",
    "flat_t": "The bot opens no new trades and tries to close every position. See the dashboard for the result.",
    "manual": " You have to release this yourself in the dashboard.",
    "free": "Trading unblocked", "free_t": "No safety stop is active any more.",
    "risk": "Risk: check the bot", "risk_t": "A serious risk was reported. See Risk in the dashboard.",
    "start": "The bot cannot start", "start_t": "It keeps trying. See the dashboard for the cause.",
    "ai": "Claude does not answer", "ai_auth": "The Claude sign-in on the computer has ended. Sign in there again.",
    "ai_t": "Several analyses in a row failed. Without AI the bot only trades at a higher score.",
    "test": "Notifications work", "test_t": "This is what a message from your bot looks like.",
    "silence": "The bot is silent", "silence_t": "No sign of life for at least {n} minutes. Check that the computer is on and online.",
}
KILL_NL = {"daily_loss": "dagverlies bereikt", "drawdown": "maximale terugval bereikt", "api_errors": "storing bij Bybit", "stale_data": "koersen lopen achter",
           "order_failures": "orders mislukken", "slippage": "te slechte uitvoeringsprijs", "volatility": "markt te wild", "reconciliation": "posities kloppen niet",
           "invalid_exposure": "risico kan niet worden berekend", "emergency": "noodstop"}
WHY_NL = {"stop": "stop geraakt", "breakeven stop": "stop op break-even", "locked stop": "stop met vastgezette winst", "time": "te lang open", "structure": "trend gedraaid",
          "momentum": "vaart eruit", "operator": "door jou gesloten", "target 1": "doel 1", "target 2": "doel 2", "target 3": "doel 3", "emergency": "noodstop"}


class Notifier:
    def __init__(self, s: Settings, db: Database, transport: httpx.AsyncBaseTransport | None = None):
        self.s, self.db, self.transport = s, db, transport
        self.topic = ""
        self.last_ok, self.last_error, self.beat = 0.0, "", 0.0
        self.sent: list[float] = []
        self.quiet: dict[str, float] = {}
        self.ai_failed = 0
        self.wake = asyncio.Event()

    @property
    def on(self) -> bool:
        return bool(self.topic)

    def view(self, secret: bool) -> dict:
        return {"on": self.on, "topic": self.topic if secret else None, "server": self.s.ntfy_url, "last_ok": self.last_ok or None,
                "error": self.last_error, "silence_min": SILENCE_MIN, "watching": bool(self.beat) and time.time() - self.beat < SILENCE_MIN * 60}

    # ---- sending ---------------------------------------------------------------------------------------------------
    async def _call(self, method: str, path: str, body: dict | None = None) -> bool:
        why = ""
        try:
            async with httpx.AsyncClient(timeout=10, transport=self.transport) as c:
                r = await c.request(method, self.s.ntfy_url + path, json=body)
            if r.status_code == 429:
                why = "limit"
            elif r.status_code >= 300:
                why = f"http {r.status_code}"
        except httpx.HTTPError as e:
            why = type(e).__name__
        if why:
            log.warning("notification failed: %s", why)  # never the topic
        else:
            self.last_ok = time.time()
        self.last_error = why
        return not why

    async def send(self, title: str, text: str, priority: int = 3, tag: str = "", **extra) -> bool:
        return await self._call("POST", "/", {"topic": self.topic, "title": title, "message": text, "priority": priority} | ({"tags": [tag]} if tag else {}) | extra)

    async def heartbeat(self) -> bool:
        t = self.words
        ok = await self.send(t["silence"], t["silence_t"].format(n=SILENCE_MIN), 4, "zzz", delay=f"{SILENCE_MIN}m", sequence_id=SEQ)
        if ok:
            self.beat = time.time()
        return ok

    # ---- switching ----------------------------------------------------------------------------------------------------
    async def load(self) -> None:
        self.topic = (await self.db.get_config("notify") or {}).get("topic", "")

    async def enable(self) -> bool:
        if not self.on:
            topic = "btc-impulse-" + secrets.token_urlsafe(18).replace("_", "a").replace("-", "b")
            await self.db.set_config("notify", {"topic": topic})
            self.topic, self.beat = topic, 0.0
            self.wake.set()
        return await self.test()

    async def disable(self) -> None:
        old, self.topic, self.beat = self.topic, "", 0.0
        await self.db.set_config("notify", {"topic": ""})
        if old:
            await self._call("DELETE", f"/{old}/{SEQ}")  # otherwise the silence alarm would still arrive

    async def test(self) -> bool:
        return await self.send(self.words["test"], self.words["test_t"], 3, "white_check_mark")

    # ---- events ---------------------------------------------------------------------------------------------------------
    @property
    def words(self) -> dict[str, str]:
        return NL if self.s.text_language == "nl" else EN

    def compose(self, kind: str, d: dict, level: str) -> tuple[str, str, str, int, str] | None:
        """(what it is about, title, text, priority, picture) or None when it is not worth a message."""
        t, nl = self.words, self.s.text_language == "nl"
        coin, side = str(d.get("symbol", "")).removesuffix("USDT"), str(d.get("side", "")).lower()
        if kind == "order_filled":
            return "", t["opened"].format(coin=coin, side=side), t["opened_t"].format(price=f"{d['price']:g}", env=self.s.environment), 3, "chart_with_upwards_trend"
        if kind == "position_closed":
            why, r = str(d.get("reason", "")), f"{d['r']:+.2f}"
            return ("", t["closed"].format(coin=coin, side=side, r=r.replace(".", ",") if nl else r),
                    t["closed_t"].format(why=WHY_NL.get(why, why) if nl else why, env=self.s.environment), 3, "moneybag" if d["r"] > 0 else "small_red_triangle_down")
        if kind == "kill" and d.get("active"):
            k = str(d["switch"])
            return f"kill:{k}", t["kill"].format(what=KILL_NL.get(k, k) if nl else k.replace("_", " ")), t["flat_t" if k == "emergency" else "kill_t"] + (t["manual"] if KINDS.get(k) else ""), 5, "octagonal_sign"
        if kind == "trading_unblocked":
            return "kill:free", t["free"], t["free_t"], 3, "white_check_mark"
        if kind == "risk" and d.get("severity") == "critical":
            return f"risk:{d.get('kind')}", t["risk"], (f"{coin}: " if coin else "") + t["risk_t"], 5, "warning"
        if kind == "system" and level == "error":
            return "start", t["start"], t["start_t"], 4, "warning"
        if kind == "ai_decision":
            st = d.get("status")
            self.ai_failed = 0 if st == "ok" else self.ai_failed + (st != "budget")
            if st in ("auth", "not_installed") or self.ai_failed >= 3:
                return "ai", t["ai"], t["ai_auth"] if st == "auth" else t["ai_t"], 4, "warning"
        return None

    async def event(self, kind: str, d: dict, level: str) -> None:
        if not self.on:
            return
        try:
            m = self.compose(kind, d, level)
            if m is None:
                return
            key, title, text, prio, tag = m
            now = time.time()
            if key and now - self.quiet.get(key, 0) < QUIET_S[key.split(":")[0]]:
                return
            self.sent = [x for x in self.sent if now - x < 3600]
            if len(self.sent) >= HOURLY and prio < 5:
                return
            self.sent.append(now)
            for wait in (5, 30, 0):  # a short network problem must not lose a message
                if await self.send(title, text, prio, tag):
                    if key:
                        self.quiet[key] = now
                    return
                if self.last_error == "limit":
                    return
                await asyncio.sleep(wait)
        except Exception:
            log.exception("notification failed")

    async def run(self) -> None:
        while True:
            self.wake.clear()
            wait = BEAT_S
            if self.on:
                try:
                    if not await self.heartbeat():
                        wait = 120
                except Exception:
                    log.exception("silence alarm could not be renewed")
                    wait = 120
            try:
                await asyncio.wait_for(self.wake.wait(), wait)
            except TimeoutError:
                pass
