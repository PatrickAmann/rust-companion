---
id: RCP-0014
title: Events-Kanal aus den Kartenmarkern
status: in-progress
type: feature
priority: 2
depends_on: [RCP-0012]
created: 2026-12-07
started: 2026-12-07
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

## Schnittstelle RCP-0014-events

**Live-Befund (2026-12-07, RustForNoobs, `mapSize` 3750):** `getMap` liefert `monuments` mit `token`, `x`, `y`. Die Oil Rigs heißen `oil_rig_small` (145, −328) und `large_oil_rig` (4060, 71); beide liegen außerhalb des Rasters. Marker kommen als `{ mapMarkers: { markers: [{ id, type, x, y, … }] } }`, `type` als Name (`CH47`, `CargoShip`, `Crate`, `PatrolHelicopter`, `Explosion`, …). Fehlende Felder gelten als 0 (wie RCP-0012).

**Modul (`src/events.ts`, neu; `App.eventsTick(): Promise<void>`)**

- `main.ts` ruft `eventsTick` alle 15 s auf. Ticks laufen nacheinander.
- Ein Tick ohne aktiven Server oder ohne Verbindung (`servers.connected()`) tut nichts.
- Je Verbindung holt das Modul einmal `getInfo` (`mapSize`) und `getMap` (`monuments`). Schlägt eine der Anfragen fehl, bricht der Tick ab (Log `events`), der nächste Tick versucht es neu.
- Danach `servers.request({ getMapMarkers: {} })`. Verfolgt werden die Typen `CargoShip`, `PatrolHelicopter`, `CH47`, `Crate` und `Explosion`, jeweils nach `id`.
- Der erste Stand nach jeder neuen Verbindung (damit auch nach Start und Serverwechsel) wird nur übernommen, ohne Meldung. Eine neue Verbindung erkennt das Modul über `App`: `onConnected` ruft `events.connected()`; ein Wechsel des aktiven Servers ruft `events.switched()`. Beides verwirft den Stand und die gemerkten `mapSize`/Monumente.
- Planquadrat: `gridLabel` aus `src/team.ts`. Positionsangabe in Meldungen: ` (<Planquadrat>)`, außerhalb des Rasters ` (auf See)`.

**Meldungen im Kanal `events`** (`app.channelFor('events')`; ohne Kanal keine Meldungen, der Stand wird trotzdem übernommen)

- Je Tick mit Ereignissen eine Textnachricht, eine Zeile je Ereignis, Reihenfolge wie unten, innerhalb eines Typs nach `id`. `HH:MM` ist `now()` in `AppOptions.timeZone`.
  - Neuer `CargoShip`: `HH:MM Cargo Ship ist erschienen<pos>`.
  - `CargoShip` fehlt: `HH:MM Cargo Ship hat die Karte verlassen`.
  - Neuer `PatrolHelicopter`: `HH:MM Patrol Helicopter ist erschienen<pos>`.
  - `PatrolHelicopter` fehlt:
    - Gibt es im neuen Stand einen neuen `Explosion`-Marker (nicht im vorigen Stand) höchstens 500 m von der letzten Position des Helis entfernt: `HH:MM Patrol Helicopter wurde abgeschossen<pos der Explosion>`.
    - Sonst: `HH:MM Patrol Helicopter hat die Karte verlassen`.
  - Neuer `CH47`: `HH:MM Chinook ist erschienen<pos>`.
  - Neue `Crate` höchstens 200 m von einem Monument `large_oil_rig` bzw. `oil_rig_small`: `HH:MM Verschlossene Kiste an der Large Oil Rig<pos>` bzw. `… an der Small Oil Rig<pos>`. Andere Kisten werden nicht gemeldet.
- Fehler beim Senden werden protokolliert (`events`), der Stand gilt trotzdem als übernommen.
- Login/Logout/Namenswechsel aus RCP-0008 gehen unverändert in denselben Kanal.

**Klarstellungen nach dem Review (2026-12-07)**

- Nur ein Fehler von `getInfo`/`getMap` lässt den nächsten Tick die Karte neu holen. Schlägt nur `getMapMarkers` fehl, bleiben `mapSize` und Monumente der Verbindung gemerkt.
- Neue Verbindung sicher erkennen: `ServerLink.connectionId(): number | undefined` liefert eine Kennung der bestehenden Verbindung zum aktiven Server, die bei jeder neuen Verbindung wächst (Zähler, kein Zeitpunkt: zwei Verbindungen können denselben `now()` haben), ohne Verbindung `undefined`. Das Modul merkt sich den Wert; ändert er sich, gilt der Tick als erster Stand einer neuen Verbindung (Stand, `mapSize` und Monumente verworfen), auch wenn `events.connected()` noch nicht gelaufen ist.
- Sendefehler werden als `Senden fehlgeschlagen: …` protokolliert, Abfragefehler als `Abfrage fehlgeschlagen: …`.

**Tests**

- Einheit mit Fake-Relay (Antworten auf `getInfo`, `getMap`, `getMapMarkers`), Fake-Chat, steuerbarer Uhr, echter SQLite. Abzudecken:
  - jedes Ereignis einzeln, mehrere in einem Tick, Reihenfolge;
  - Planquadrat und „auf See“;
  - Heli abgeschossen (Explosion nah) und verlassen (keine bzw. ferne oder alte Explosion);
  - Oil-Rig-Kiste (beide Rigs) und Kiste anderswo (keine Meldung);
  - erster Stand ohne Meldung nach Start, nach neuer Verbindung und nach Serverwechsel;
  - ohne Verbindung, `getMap`/`getMapMarkers` wirft, fehlende Felder;
  - ohne Kanal `events`;
  - BM-Meldungen weiter im Kanal (bestehende Tests aus RCP-0008 bleiben grün).
- Live (Orchestrator): Meldungen auf piscord-test, Abschuss-Erkennung und Oil-Rig-Kiste soweit beobachtbar.
