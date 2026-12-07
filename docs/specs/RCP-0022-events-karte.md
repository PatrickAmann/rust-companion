---
id: RCP-0022
title: Karte „Events“ mit letztem bekannten Zeitpunkt
status: done
type: feature
priority: 2
depends_on: [RCP-0014]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0022: Karte „Events“ mit letztem bekannten Zeitpunkt

## Nutzer

Eine Karte unter rust-events mit allen bekannten Events erstellen und den letzten bekannten Event-Zeitstempel eintragen.

(2026-12-07, zuvor: „Aktuell ist Patrol Heli draußen und auf Large Oil Rig ist die Crate.“ – „Kein Heli in Rust+, keine Crate.“)

## Akzeptanzkriterien

- Im Kanal der Rolle `events` hält der Bot eine Karte „Events“ aktuell (ohne Karten als Text), mit je einer Zeile für jedes Event, das der Bot kennt: Cargo Ship, Patrol Helicopter, Chinook, verschlossene Kiste an der Large Oil Rig, verschlossene Kiste an der Small Oil Rig.
- Je Event steht, ob es gerade aktiv ist, und der letzte bekannte Zeitpunkt (Datum und Uhrzeit, wann es zuletzt erschienen ist), bzw. „noch nie gesehen“.
- Die Zeitpunkte gelten je Server und bleiben über einen Neustart des Bots erhalten.
- Die Karte wird bei jeder Änderung bearbeitet, nicht neu gesendet; für Neustart, Kanalwechsel und gelöschte Nachricht gelten die Regeln der Karte „Server“ (RCP-0011).
- Die Karte nennt in einem Satz, dass sie nur zeigt, was der Server an Rust+ meldet.
- Die bisherigen Einzelmeldungen in diesem Kanal (RCP-0014, RCP-0008) bleiben unverändert.

## Nicht-Ziele

- Vorhersage des nächsten Events.
- Events, die Rust+ nicht als Marker liefert (z. B. Bradley, Raids), oder andere Quellen als Rust+.

## Notizen

- 2026-12-07, live auf piscord-prod: RustForNoobs liefert per `getMapMarkers` nur Spieler-Marker; Patrol Helicopter und Oil-Rig-Kiste waren im Spiel aktiv, erschienen aber weder beim Bot noch in der Rust+-App. Auf diesem Server bleibt die Karte daher vorerst bei „noch nie gesehen“.

## Schnittstelle RCP-0022-events

- Nur `src/events.ts` (und Tests, `CLAUDE.md`); der bestehende 15-s-Tick (`App.eventsTick`) bleibt der Auslöser.
- **Gemerkte Zeitpunkte:** `rust_state`, Schlüssel `eventsSeen`, JSON `{ [relayId]: { cargo?: number; heli?: number; chinook?: number; crateLarge?: number; crateSmall?: number } }` (ms). Ein Event bekommt `now()` als Zeitpunkt, wenn sein Marker neu erscheint (wie die Einzelmeldung RCP-0014) und auch, wenn er im ersten Stand einer Verbindung schon da ist und für diesen Server noch kein Zeitpunkt gemerkt ist. Kisten zählen nur an der jeweiligen Oil Rig (≤ 200 m, wie RCP-0014).
- **Aktiv:** im letzten Stand ist ein passender Marker da; „aktiv seit“ ist der Zeitpunkt, zu dem der Bot ihn in dieser Verbindung zuerst gesehen hat.
- **Nachricht:** im Kanal `events`, gemerkt in `rust_state`, Schlüssel `eventsMessage`, JSON `{ channelId, messageId, relayId, cards }`; Neusenden/Bearbeiten/Fehler wie `infoMessage` (RCP-0011). Bearbeitet wird nur, wenn sich der Inhalt ändert (kein Zeitstempel „Aktualisiert“).
- **Karte** (mit `cards`): `title` `Events`, `text` `Zeigt nur, was der Server an Rust+ meldet.`, je Event ein Feld in dieser Reihenfolge: `Cargo Ship`, `Patrol Helicopter`, `Chinook`, `Kiste Large Oil Rig`, `Kiste Small Oil Rig`; Wert `aktiv seit HH:MM`, sonst `zuletzt DD.MM. HH:MM`, sonst `noch nie gesehen` (Zeitzone der App). `tone: 'info'`. Ohne Verbindung zusätzlich Feld `Rust+: <Grund aus statusLines()>`, `tone: 'warning'`, aktive Events gelten dann als nicht aktiv.
- **Ohne Karten:** derselbe Inhalt als Text (Titel, Satz, je Feld `<Name>: <Wert>`).
- Ohne Kanal `events` keine Nachricht, die Zeitpunkte werden trotzdem gemerkt. Ohne aktiven Server nichts.

**Tests**

- Einheit wie `test/rcp-0014-events.test.ts`: Karte und Text; „noch nie gesehen“; Zeitpunkt beim Erscheinen; aktiv seit / zuletzt; erster Stand mit schon aktivem Event; Zeitpunkte über Neustart; je Server getrennt; Kisten nur an Oil Rigs; Bearbeiten nur bei Änderung; Neustart mit gemerkter Nachricht, Kanalwechsel, gelöschte Nachricht; ohne Verbindung; ohne Kanal; Einzelmeldungen unverändert.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0022-events`: `src/events.ts` (Karte „Events“, `rust_state.eventsSeen` je Server, `rust_state.eventsMessage`, Bearbeiten nur bei Änderung, ohne Verbindung Feld `Rust+` und `warning`; Einzelmeldungen und Oil-Rig-Zuordnung geteilt); `src/app.ts` reicht `db` an `createEvents` durch (Abweichung von „nur events.ts“, nötig für `rust_state`, im Review akzeptiert).
- Tests: Tester `test/rcp-0022-events-karte.test.ts` (37); `test/rcp-0014-events.test.ts`: Fake-Chat blendet die Events-Karte aus, Einzelmeldungs-Prüfungen unverändert.
- Review (opus): Implementierung ohne must-fix; REQUEST_CHANGES nur wegen eines Testfehlers (Filter erkannte die Karte im Kartenmodus nicht). Abweichung: Die vom Reviewer wörtlich vorgegebene Korrektur (3 Testzeilen) hat der Orchestrator selbst gegengeprüft statt eines zweiten Reviews. Offen (nit): „aktiv seit“ bei lückenlos folgendem gleichartigem Marker; gemeinsamer Helfer für `rust_state`.
- Auf `ship/RCP-0022` (Merge-Konflikt in `CLAUDE.md` mit RCP-0021 gelöst): Format, Lint und Typecheck Exit 0; `pnpm test` 1114/1114 grün (1 übersprungen: Release-Test).
