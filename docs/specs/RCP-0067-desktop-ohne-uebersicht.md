---
id: RCP-0067
title: Desktop-App ohne Ansicht „Übersicht“ (Inhalt im Rahmen)
status: done
started: 2026-12-14
type: feature
priority: 3
depends_on: [RCP-0030, RCP-0032, RCP-0042, RCP-0063, RCP-0064]
created: 2026-12-14
---

# RCP-0067: Desktop-App ohne Ansicht „Übersicht“

## Nutzer

Patrick (2026-12-14): Die Karte ist Startansicht, Team und Protokoll stehen im Rahmen; die „Übersicht“ soll aufgelöst werden („Jo weiter“ auf die Frage danach).

## Ziel

Es gibt zehn statt elf Bereiche. Alles, was nur die „Übersicht“ konnte, steht im Rahmen.

## Akzeptanzkriterien

- Der Bereich „Übersicht“ und die Ansicht (`OverviewView.tsx`) entfallen. Das Modul `main/overview.ts`, der Kanal `rc:overview` und `core.watch()` bleiben: Sie speisen Statusleiste, Team, Karte, Statistik und Protokoll.
- **Alarm** (früher die Leiste in der Übersicht): Das Alarmfeld der Lage-Spalte bzw. rechts in der Karte zeigt Text, Alter der letzten Auslösung, Server, „Team online: …“ und „n× ausgelöst“ und trägt die Knöpfe „Zeitleiste“ und „Gelesen“ (Kennungen `alarm-bar`, `alarm-bar-open`, `alarm-bar-read` wie bisher).
- **Szenen** (früher Schnellknöpfe in der Übersicht): im Schnellzugriff unten, ein Knopf je Szene (`dock-scene`), gesperrt ohne Verbindung und solange eine Szene läuft; das Ergebnis steht daneben (`dock-notice`).
- **Schnell-Timer** (früher in der Übersicht): im Schnellzugriff die Knöpfe 5, 10, 15, 30 min (`dock-timer`); laufende Timer wie bisher daneben (`dock-running`). Der Schnellzugriff steht damit bei jedem gezeigten Server.
- **Team, Geräte, Ereignisse, Kennzahlen:** Team und die letzten fünf Ereignisse in der Lage-Spalte, Schalter im Schnellzugriff und in „Geräte & Kameras“, Spieler, Warteschlange, Spielzeit, Wipe und Upkeep in der Statusleiste.
- Die Lage-Spalte fehlt nur noch in „Server“ und „Einstellungen“.

## Entfallen ohne Ersatz

- Kartengröße, Seed und Datum des Wipes als Kennzahlen (der Seed stand nur dort; Patrick: braucht man nicht). Die Kartengröße steht in der Karte („Raster 25 × 25“), der eingetragene nächste Wipe in „Alarme & Timer“.
- Die Liste aller Geräte mit Zustand in einer Zeile; dafür gibt es „Geräte & Kameras“.
- Acht Ereignisse auf einen Blick; die Lage-Spalte zeigt fünf, alle stehen in „Alarme & Timer“.

## Festlegungen

1. Stile der früheren Übersicht bleiben im Stylesheet, soweit andere Ansichten sie nutzen; ungenutzte Regeln räumt ein eigener Schritt auf.
2. Szenen und Schnell-Timer im Schnellzugriff tragen eigene Kennungen und nutzen `SceneButton`/`QuickTimers` nicht, damit `scene-run` und `timer-quick` der Ansichten eindeutig bleiben.

## Tests

- Rauchtest: die Abschnitte RCP-0030, 0031, 0032, 0042, 0043, 0061 und 0063 prüfen dieselben Abläufe am Rahmen statt an der Übersicht (zehn Bereiche, Team und Kennzahlen im Rahmen, Schalten aus dem Schnellzugriff, Alarmfeld, Schnell-Timer, Protokoll mit fünf Zeilen, Szene aus dem Schnellzugriff).
- `test/rcp-0063-desktop-leitstand.test.ts`: keine Übersicht mehr, eigene Kennungen.

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen. Nicht unter Windows und nicht mit einem echten Server angesehen.
