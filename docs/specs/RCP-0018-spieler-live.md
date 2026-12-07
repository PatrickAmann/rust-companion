---
id: RCP-0018
title: Spielerliste als Live-Karte im Info-Kanal
status: ready
type: feature
priority: 2
depends_on: []
created: 2026-12-07
---

# RCP-0018: Spielerliste als Live-Karte im Info-Kanal

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, Antworten auf Rückfragen: „Alle drei planen, danach prod“; Spielerliste: „Alle Spieler mit Spielzeit“.)

## Akzeptanzkriterien

- Ist das Battlemetrics-Modul eingerichtet und dem aktiven Server zugeordnet, hält der Bot im Kanal der Rolle `info` eine eigene Nachricht „Spieler online“ aktuell, neben den Karten „Server“ und „Team“.
  - Sie listet alle online Spieler mit Namen und Spielzeit (wie `!rust players`), die längste Spielzeit zuerst.
  - Getrackte Spieler (RCP-0008) sind mit ihrer Tracker-Gruppe markiert.
  - Passt die Liste nicht in die Grenzen einer Nachricht, wird sie gekürzt und endet mit „… und <n> weitere“.
  - Die Überschrift nennt die Anzahl online und die Zeit des letzten Battlemetrics-Abrufs.
- Die Nachricht wird nach jedem Battlemetrics-Abruf aktualisiert, wenn sich etwas geändert hat.
- Sind die Battlemetrics-Daten veraltet oder fehlen sie, zeigt die Nachricht den letzten Stand mit Hinweis bzw. den Grund.
- Für Neustart, Kanalwechsel, gelöschte Nachricht und den Wechsel zwischen Karte und Text gelten dieselben Regeln wie bei der Karte „Server“ (RCP-0011).
- Ohne Battlemetrics-Modul, ohne Zuordnung oder ohne Kanal `info` gibt es diese Nachricht nicht.

## Nicht-Ziele

- Spielerliste ohne Battlemetrics (A2S liefert keine echten Namen).
- Buttons an der Liste (z. B. „Tracken“).
- Änderungen an `!rust players`.
