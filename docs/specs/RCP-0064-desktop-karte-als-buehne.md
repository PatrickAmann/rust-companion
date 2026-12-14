---
id: RCP-0064
title: Desktop-App, Karte als Bühne (füllt den Raum, Felder schweben, Startansicht, Bild hinter den Ansichten)
status: done
started: 2026-12-14
type: feature
priority: 2
depends_on: [RCP-0033, RCP-0063]
created: 2026-12-14
---

# RCP-0064: Desktop-App, Karte als Bühne

## Nutzer

Patrick (2026-12-14): nach dem Rahmen „Leitstand“ (RCP-0063) als Nächstes die Karte als Bühne, wie in `docs/mockups/07-desktop-leitstand.html`.

## Ziel

In der Ansicht „Karte“ ist die Karte die Bühne: Sie füllt den ganzen Raum zwischen Statusleiste und Dock, alles andere schwebt darüber. Ein Server öffnet mit seiner Karte. In den anderen Ansichten liegt das Kartenbild abgedunkelt hinter den Feldern.

## Akzeptanzkriterien

### A. Ansicht „Karte“

- Das Kartenfeld ist so breit und hoch wie der Raum zwischen Statusleiste und Dock, ohne Rand und ohne Feld darum. Sein Grund hat die Farbe des Meers im Kartenbild von Rust+.
- Darüber schweben: links die Lage-Spalte, rechts „Ebenen“ und „Marker & Zonen“, oben dazwischen der Kopf (Titel, Verbindung, „Bild neu laden“, „Minimap“), Meldungen darunter. Werkzeuge und die Anzeige unter dem Mauszeiger stehen neben der Lage-Spalte statt darunter.
- „Ganze Karte“ und der erste Ausschnitt passen das Bild in die Mitte zwischen den Feldern ein (`pad` und `padTop` an `MapCanvas`: 294 px je Seite, 76 px unter dem Kopf; ist das Fenster dafür zu klein, gilt die ganze Fläche). Ein gemerkter Ausschnitt und der Sprung auf einen Marker bleiben wie bisher auf die Mitte des Kartenfelds bezogen; sie liegt zwischen den gleich breiten Feldern.
- Alle Bedienelemente, Kennungen und das Verhalten der Karte (RCP-0033, 0035, 0054) bleiben.

### B. Startansicht

- Ein Klick auf einen Server (Ansicht „Server“) macht ihn aktiv und öffnet seine **Karte** statt der „Übersicht“. Die „Übersicht“ bleibt als Bereich im Dock.

### C. Bild hinter den Ansichten

- In allen anderen Ansichten liegt hinter den Feldern das zuletzt geladene Kartenbild des gezeigten Servers, abgedunkelt und ohne Marker. Es erscheint, sobald die Karte in diesem Lauf einmal offen war; vorher bleibt es beim Raster.
- Dafür fragt die App nichts ab: kein `window.rc.map()`, kein neuer Kanal. Marker von Rust+ und Team-Einträge werden weiter nur abgerufen, solange Karte oder Minimap offen sind (RCP-0033, RCP-0054).
- Nach einem Serverwechsel zeigt die Bühne das Bild erst wieder, wenn die Karte des neuen Servers geladen ist (nie das Bild eines anderen Servers).

## Festlegungen

1. **Keine laufende Karte hinter den Feldern.** Team-Punkte, Marker und Wege gibt es nur in der Ansicht „Karte“. Eine lebende Karte hinter jedem Feld hieße, Marker und Team-Einträge dauernd abzurufen; das ändert die Abfragetakte und ist nicht Teil dieser Spec.
2. **Feste Feldbreite:** 280 px plus 14 px Abstand je Seite, in `styles.css` und als `STAGE_PAD` in `MapView.tsx`.
3. **Minimap-Fenster** unverändert (eigene Darstellung, `compact`).

## Offen

- Felder der Karte einklappen (mehr Karte bei schmalem Fenster).
- „Übersicht“ auflösen, da die Karte jetzt Startansicht ist.
- Ebenen-Auswahl nach links zur Lage (Mockup 07): umgesetzt mit RCP-0065.

## Tests

- Rauchtest `[RCP-0064]`: Karte füllt die Bühne, Felder schweben, „ganze Karte“ liegt zwischen den Feldern, Bild hinter den Ansichten erst nach dem ersten Öffnen der Karte, Karte als Startansicht.
- `test/rcp-0064-desktop-karte-buehne.test.ts`: am Quelltext (die Bühne fragt nichts ab, Breite der Felder an einer Stelle je Datei gleich).

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen. Im Rauchtest der großen Karte (RCP-0033) liegt die Grenze für beschriftete Planquadrate jetzt bei 600 statt 400: Das Kartenfeld ist rund 2,7-mal so groß, im Ausschnitt liegen mehr Zellen. Nicht unter Windows und nicht mit einem echten Server angesehen.
