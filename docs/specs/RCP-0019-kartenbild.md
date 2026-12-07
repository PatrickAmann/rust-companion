---
id: RCP-0019
title: Kartenbild mit Raster, Team und Events
status: ready
type: feature
priority: 2
depends_on: []
created: 2026-12-07
---

# RCP-0019: Kartenbild mit Raster, Team und Events

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, Antworten auf Rückfragen: „Alle drei planen, danach prod“; Kartenbild: „Befehl + Live in #rust-info“.)

## Akzeptanzkriterien

- `!rust karte` schickt ein Bild der Karte des aktiven Servers in den Kanal, in dem der Befehl steht (auch per DM).
- Im Kanal der Rolle `info` hält der Bot ein Kartenbild aktuell und erneuert es etwa alle 5 Minuten; dort steht immer nur ein Kartenbild des Bots.
- Auf dem Bild sind eingezeichnet:
  - das Raster mit Beschriftung wie im Spiel (Planquadrate wie RCP-0012);
  - die Team-Mitglieder mit Namen, online und offline unterscheidbar, tote Mitglieder erkennbar;
  - Cargo Ship, Patrol Helicopter, Chinook und verschlossene Kisten an den Oil Rigs (wie RCP-0014).
- Dazu steht die Uhrzeit des Stands; mit Karten als Karte mit dem Bild, sonst als Text mit dem Bild als Anhang.
- Ohne Verbindung zum Spiel antwortet `!rust karte` mit dem Grund (wie `!rust status`); das Bild im Kanal `info` bleibt beim letzten Stand und nennt den Grund.

## Nicht-Ziele

- Verkaufsautomaten, Spieler außerhalb des Teams, Explosionen und Monumentnamen auf dem Bild.
- Zoom, Ausschnitte oder interaktive Karte.
- Kartenbild auf anderen Servern als dem aktiven.

## Notizen

- Rust+ `getMap` liefert `jpgImage`, `width`/`height`, `oceanMargin` und `monuments` (`proto/rustplus.proto`); Marker aus `getMapMarkers`, Team aus `getTeamInfo`. Live gemessen 2026-12-07 (RustForNoobs): Bild 2875 × 2875, `oceanMargin` 500, `mapSize` 3750.
- `@piscord/bot`: `bot.upload(channelId, { name, mime, data })` liefert eine Anhang-ID für `message.send { attachments }`; Karten können ein Bild aus einem Upload zeigen (PSC-0015). Ob Bots Anhänge beim Bearbeiten ersetzen können und wie alte Uploads aufgeräumt werden, klärt die Umsetzung (sonst neu senden und die alte Nachricht löschen).
- Das Zeichnen auf das Bild braucht eine Bildbibliothek; die Wahl (Abhängigkeit, Lizenz, native Teile im Release-Tarball) ist eine Architekturentscheidung der Umsetzung und wird vorher mit Patrick geklärt.
