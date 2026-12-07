---
id: RCP-0012
title: Team – Live-Karte und Ereignisse
status: ready
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
---

# RCP-0012: Team – Live-Karte und Ereignisse

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `info` hält der Bot eine Karte „Team“ aktuell.
  - Je Teammitglied steht dort der Name, Leader-Markierung, online oder offline mit „seit <Uhrzeit>“, lebt oder tot, und ob der Account im Bot gekoppelt ist.
  - Die Karte wird bei jeder Teamänderung aus dem Spiel aktualisiert, sonst mindestens alle 5 Minuten.
  - Für Neustart und Kanalwechsel gelten dieselben Regeln wie bei der Server-Karte (RCP-0011).
- Im Kanal der Rolle `team` meldet der Bot Ereignisse des Teams als kurze Textnachricht mit Uhrzeit:
  - online, offline (mit Sitzungsdauer, soweit bekannt);
  - Tod mit Planquadrat der letzten bekannten Position, Respawn;
  - Leader-Wechsel;
  - Beitritt und Austritt eines Mitglieds;
  - Namenswechsel.
- Beim ersten Stand nach Start oder Serverwechsel meldet der Bot nichts, er übernimmt den Stand nur.
- Das Planquadrat entspricht dem der Karte im Spiel (Buchstabe und Zahl, z. B. „K14“).
- Ohne Kanal `team` gibt es keine Ereignismeldungen; die Karte entfällt ohne Kanal `info`.

## Nicht-Ziele

- Killer aus dem Todes-Push.
- Teamchat (eigene Spec).
- Nachmelden von Ereignissen aus der Zeit, in der der Bot nicht lief, auch nicht aus Facepunchs Verlauf.
- Teamführung übergeben (`promoteToLeader`).

## Notizen

- Rust+ `getTeamInfo` liefert `leaderSteamId` und je Mitglied `steamId`, `name`, `x`, `y`, `isOnline`, `spawnTime`, `isAlive`, `deathTime`. Ändert sich das Team, kommt die Nachricht `teamChanged` mit dem neuen `AppTeamInfo` (`proto/rustplus.proto`).
- Das Planquadrat wird aus `x`, `y` und `mapSize` (`getInfo`) berechnet. Die genaue Rasterformel prüft der Orchestrator live gegen die Karte im Spiel. Code von RustPlusPlus wird nicht übernommen.
