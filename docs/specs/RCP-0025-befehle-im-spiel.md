---
id: RCP-0025
title: "`!time` im Teamchat des Spiels"
status: in-progress
type: feature
priority: 2
depends_on: [RCP-0013, RCP-0023]
created: 2026-12-07
started: 2026-12-07
---

# RCP-0025: `!time` im Teamchat des Spiels

## Nutzer

Außerdem ging !time ingame eben nicht.

(2026-12-07, zuvor RCP-0023: „!time implementieren, um die aktuelle Ingame-Zeit anzuzeigen“. Live auf piscord-prod: `!time` im Teamchat des Spiels kam als „.psY: !time“ in `#rust-team` an, im Spiel kam keine Antwort.)

## Akzeptanzkriterien

- Schreibt ein Team-Mitglied im Teamchat des Spiels `!time`, antwortet der Bot dort im Teamchat (über den Haupt-Account) mit derselben Ausgabe wie `!time` in Piscord (RCP-0023), z. B. `15:43 – 43 Minuten bis Nacht`.
- Die Antwort hält die Längengrenze des Teamchats ein und kommt nicht als Echo in den Kanal `team` zurück.
- Ohne Kanal `team` oder ohne Teamchat-Brücke funktioniert `!time` im Spiel trotzdem.
- Die Nachricht `!time` aus dem Spiel erscheint weiter wie jede Teamchat-Nachricht im Kanal `team`.
- Andere Texte im Teamchat lösen nichts aus.

## Nicht-Ziele

- Weitere Befehle im Spielchat (z. B. `!pop`, `!events`) – eigene Spec.
- Befehle im globalen Chat oder Clan-Chat.

## Schnittstelle RCP-0025-spielbefehl

- `createTeamChat` bekommt die Option `commands?: { time(): Promise<string> }`; `app.ts` übergibt `gameTime.command`.
- Ein Broadcast `teamMessage`, dessen `message` nach `trim()` genau `!time` ist (Groß-/Kleinschreibung egal), löst – unabhängig vom Kanal `team` und von der Echo-Prüfung – `commands.time()` aus. Die Antwort geht über denselben Weg wie Nachrichten aus Piscord ins Spiel (`sendTeamMessage`, `printable`, Kürzung auf 128 Zeichen, Echo-Eintrag), aber ohne Präfix `[<Name>]`.
- Fehler (`time()` wirft, Senden scheitert) werden protokolliert (`teamchat`), im Spiel erscheint dann nichts.
- Die Weiterleitung der Nachricht `!time` in den Kanal `team` bleibt wie bisher. Die Antwort des Bots kommt als Echo nicht in den Kanal.
- Nur Nachrichten aus dem Team des aktiven Servers (Broadcasts der Verbindung); Echos eigener Bot-Nachrichten lösen nie einen Befehl aus.

**Tests**

- Einheit wie `test/rcp-0013-teamchat.test.ts`: `!time`/`!TIME`/` !time ` im Spiel → `sendTeamMessage` mit der Ausgabe von `!time`; ohne Kanal `team`; `!timex`/`!time jetzt` nichts; Antwort ohne Echo im Kanal; Fehler von `time()` und beim Senden; Weiterleitung von `!time` in den Kanal bleibt.
