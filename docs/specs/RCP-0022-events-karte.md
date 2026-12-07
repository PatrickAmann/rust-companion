---
id: RCP-0022
title: Karte „Events“ mit letztem bekannten Zeitpunkt
status: ready
type: feature
priority: 2
depends_on: [RCP-0014]
created: 2026-12-07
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
