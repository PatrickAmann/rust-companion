---
id: RCP-0063
title: Desktop-App, Rahmen „Leitstand“ (Statusleiste, Lage-Spalte, Dock, dunkles Design)
status: done
started: 2026-12-14
type: feature
priority: 2
depends_on: [RCP-0028, RCP-0030, RCP-0031, RCP-0032]
created: 2026-12-14
---

# RCP-0063: Desktop-App, Rahmen „Leitstand“

## Nutzer

Patrick (2026-12-14): Aus sechs Vorschlägen hat er „A · Leitstand“ gewählt, als `docs/mockups/07-desktop-leitstand.html` abgelegt und um die Umsetzung gebeten. Das Mockup zeigt das Ziel: Die Karte ist die App, die Bereiche öffnen sich als Feld daneben, unten ein Dock, links bleiben Raid-Alarm und Team stehen.

## Ziel

Die App bekommt den Rahmen und die Farben des Leitstands, ohne dass eine der bestehenden Ansichten ihr Verhalten ändert. Dieser Schritt baut den Rahmen und die Gestaltung; der Umbau einzelner Ansichten auf das Mockup folgt in eigenen Specs.

## Akzeptanzkriterien

### A. Rahmen

- **Statusleiste** (Titelleiste): Logo, Server-Knopf wie bisher, daneben für den gezeigten Server Spieler, Warteschlange, Spielzeit mit Rest bis Tag oder Nacht, Alter des Wipes und Kartengröße. Ohne aktiven Server oder ohne Serverinfo steht dort nichts.
- **Dock** am unteren Rand: die elf Bereiche als eine Zeile (bricht bei schmalem Fenster um), „Einstellungen“ und die Version rechts. Darüber der Schnellzugriff: die ersten vier eigenen Smart Switches zum Schalten, der Upkeep des ersten Tool Cupboards und die nächsten zwei Timer. Ohne Schalter, Tool Cupboard und Timer gibt es die Zeile nicht.
- **Lage-Spalte** links (280 px): jüngster ungelesener Alarm der letzten 10 Minuten (führt zu „Alarme & Timer“), Team mit Zustand und Planquadrat, die letzten fünf Ereignisse des aktiven Servers. Sie fehlt in „Server“, „Übersicht“ (zeigt dasselbe) und „Einstellungen“ und ohne aktiven Server.
- Jede Ansicht liegt als **Feld** über einer Bühne mit Raster.

### B. Gestaltung

- Farben nach Mockup 07: dunkler Grund, Bernstein als Akzent, Grün für „an“, Korallrot für Alarm und Tod. Die App ist **nur noch dunkel**; Fensterknöpfe und Fenstergrund folgen nicht mehr dem System.
- Das Logo in der Titelleiste behält die Farbe des App-Icons (RCP-0039).
- Beschriftungen der Statusleiste, der Lage-Spalte und des Docks in Festbreitenschrift des Systems.

### C. Unverändert

- Alle elf Ansichten, ihre Reihenfolge, ihre Kennungen (`data-view`, `data-testid`) und ihr Verhalten.
- Keine neue Anfrage an Rust+ und kein neuer Kanal der Brücke: Der Rahmen liest `overview`, `alarms`, `devices` und `events`, die der Hauptprozess ohnehin führt; geschaltet wird über `switchDevice` wie in „Geräte & Kameras“.
- Minimap-Fenster, Einrichtungs-Assistent, Anmeldefenster.

## Festlegungen

1. **Schrift:** Das Mockup nutzt IBM Plex von Google Fonts. Die Oberfläche lädt nichts aus dem Netz (CSP); gebündelt ist die Schrift nicht. Es bleibt bei der Systemschrift, Beschriftungen in der Festbreitenschrift des Systems (`--mono`).
2. **Karte hinter dem Feld:** Im Mockup liegt hinter jedem Bereich die Karte. Umgesetzt ist eine Bühne mit Raster ohne Kartenbild: Die Karte fragt Marker nur, solange eine Ansicht sie zeigt (RCP-0033); das bleibt so.
3. **„Übersicht“, „Server“, „Alarme & Timer“, „Minimap“, „Einstellungen“** haben im Mockup keine eigene Ansicht. Sie bleiben als Bereiche im Dock.
4. **Nach dem Öffnen eines Servers** erscheint weiter die „Übersicht“, nicht die Karte.
5. **Nur dunkel:** Der helle Modus entfällt. `rc:theme` meldet das System weiter (die Karte nutzt es nicht für Farben der Oberfläche).

## Offen

- Karte als Startansicht und Karte als echte Bühne hinter den Feldern (Mockup): eigener Schritt, berührt Abfragetakte und den Rauchtest.
- „Übersicht“ auflösen (Inhalt steht in Lage-Spalte und Dock) und „Alarme & Timer“ einordnen.
- Ansichten einzeln auf das Mockup umbauen: Karte mit Ebenen links, Geräte als Kacheln, Tracker mit Wochenraster neben der Liste, Basen zweispaltig.
- IBM Plex bündeln (OFL) oder bei der Systemschrift bleiben.
- Getrackte Gegner in der Lage-Spalte: bräuchte den Stand des Companion-Servers außerhalb von „Spieler & Tracker“ (heute nur bei offener Ansicht abgerufen).

## Tests

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen. Im Rauchtest der Karte (RCP-0033) zoomt der Test jetzt so viele Schritte, bis kleine Monumente erscheinen: Das Kartenfeld ist neben Lage-Spalte und Dock kleiner als vorher.


- `test/rcp-0063-desktop-leitstand.test.ts`: Rahmen am Quelltext (Navigation mit elf Bereichen im Dock, Lage-Spalte nicht in den drei genannten Ansichten, kein neuer Kanal, Stylesheet ohne hellen Modus).
- Rauchtest `[RCP-0063]`: Statusleiste, Lage-Spalte und Dock im Probe-Modus; Schalten aus dem Dock.
