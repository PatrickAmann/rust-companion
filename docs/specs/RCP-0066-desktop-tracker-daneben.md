---
id: RCP-0066
title: Desktop-App, „Spieler & Tracker“ wie im Mockup (Suche oben, gewählter Spieler neben der Liste)
status: done
started: 2026-12-14
type: feature
priority: 3
depends_on: [RCP-0053, RCP-0061, RCP-0063]
created: 2026-12-14
---

# RCP-0066: Desktop-App, „Spieler & Tracker“ wie im Mockup

## Nutzer

Patrick (2026-12-14): die Ansichten nach und nach auf `docs/mockups/07-desktop-leitstand.html` umbauen („weiter machen“).

## Ziel

Die Ansicht ordnet sich wie im Mockup: Suche über die ganze Breite, links die Liste, rechts daneben der gewählte Spieler mit Zustand und Verlauf.

## Akzeptanzkriterien

- „Spieler hinzufügen“ steht über beiden Spalten.
- Ein Klick auf „Verlauf“ an einem Spieler öffnet dessen Feld **oben in der rechten Spalte**, neben der Liste statt unter ihr.
- Über dem Verlauf steht der Zustand aus der Liste: „online seit …“ (bei unbekanntem Beginn „mind.“) oder „offline“, darunter Gruppen, letzter Login und die Spielzeit dieser Woche (`history-status`).
- Alles andere bleibt: Gruppen als Tabellen, Schalter für Team-Einträge, Companion-Server, Zuordnung, Online-Liste, Kennungen und Abruftakte.

## Festlegungen

1. Kein eigener Abruf: Der Zustand kommt aus der Liste, die die Ansicht ohnehin zeigt.
2. Steht derselbe Spieler in mehreren Gruppen, nennt das Feld alle Gruppen.
3. Die Gruppen bleiben getrennte Tabellen (das Mockup zeigt eine Tabelle mit Spalte „Gruppe“); Umbenennen und Entfernen einer Gruppe hängen an ihrer Tabelle.

## Tests

- Rauchtest `[RCP-0053]`: Suche über den Spalten, Verlauf rechts neben der Liste, Zustand über dem Verlauf.

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen. Nicht unter Windows und nicht mit einem echten Companion-Server angesehen.
