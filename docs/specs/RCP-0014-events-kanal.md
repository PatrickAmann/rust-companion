---
id: RCP-0014
title: Events-Kanal aus den Kartenmarkern
status: ready
type: feature
priority: 2
depends_on: [RCP-0012]
created: 2026-12-07
---

# RCP-0014: Events-Kanal aus den Kartenmarkern

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `events` meldet der Bot Ereignisse auf der Karte des aktiven Servers als kurze Textnachricht mit Uhrzeit und Planquadrat (wie RCP-0012):
  - Cargo Ship erscheint oder verlässt die Karte;
  - Patrol Helicopter erscheint oder verschwindet bzw. wird abgeschossen, soweit unterscheidbar;
  - Chinook (CH47) erscheint;
  - eine verschlossene Kiste erscheint an einer Oil Rig, mit dem Namen der Oil Rig, soweit erkennbar.
- Der Bot fragt die Kartenmarker regelmäßig ab, mindestens alle 30 Sekunden, solange die Verbindung steht.
- Beim ersten Stand nach Start oder Serverwechsel meldet er nichts, er übernimmt ihn nur.
- Die Meldungen zu Login, Logout und Namenswechsel getrackter Spieler (RCP-0008) bleiben in diesem Kanal unverändert.

## Nicht-Ziele

- Verkaufsautomaten und Marktsuche.
- Explosionen.
- Karte als Bild.
- Live-Karte „Events“ im Info-Kanal (Mockup 02, später).

## Notizen

- Rust+ `getMapMarkers` mit `AppMarkerType`: `CH47 = 4`, `CargoShip = 5`, `Crate = 6`, `PatrolHelicopter = 8`. Monumente kommen aus `getMap` (`proto/rustplus.proto`). Wie eine Oil-Rig-Kiste zu erkennen ist, klärt die Umsetzung live.
