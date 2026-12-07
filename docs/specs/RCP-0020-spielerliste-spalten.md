---
id: RCP-0020
title: Spielerliste in Spalten, höchstens 50 Spieler
status: ready
type: feature
priority: 1
depends_on: [RCP-0018]
created: 2026-12-07
---

# RCP-0020: Spielerliste in Spalten, höchstens 50 Spieler

## Nutzer

Bitte die Spielerliste mehrzeilig machen und auf ggf. 50 Spieler begrenzen.

(2026-12-07, Antwort auf Rückfrage: „Mehrere Spalten“ – bis zu 50 Spieler in 2–3 Spalten nebeneinander, längste Spielzeit zuerst, danach „… und n weitere“.)

## Akzeptanzkriterien

- Die Karte „Spieler online“ (RCP-0018) zeigt höchstens 50 Spieler, die längste Spielzeit zuerst; sind mehr online, steht darunter „… und <n> weitere“.
- Mit Karten stehen die Spieler in mehreren Spalten nebeneinander (Kartenfelder), höchstens 3 Spalten, gleichmäßig verteilt in der Reihenfolge der Liste (erst die erste Spalte von oben nach unten, dann die nächste); im mobilen Layout rücken die Spalten untereinander (Verhalten von Piscord).
- Getrackte Spieler bleiben markiert; Titel, Fußzeile, veralteter Stand und Grund bleiben wie in RCP-0018.
- Ohne Karten (Text) bleibt es bei einer Zeile je Spieler, ebenfalls höchstens 50 und „… und <n> weitere“.

## Nicht-Ziele

- Sortierung oder Filter auf Wunsch, Seiten blättern.
- Änderungen an `!rust players`.
