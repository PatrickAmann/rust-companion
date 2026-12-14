---
id: RCP-0065
title: Desktop-App, Felder der Karte wie im Mockup (Team und Ebenen links, Marker und Protokoll rechts)
status: done
started: 2026-12-14
type: feature
priority: 3
depends_on: [RCP-0063, RCP-0064]
created: 2026-12-14
---

# RCP-0065: Desktop-App, Felder der Karte wie im Mockup

## Nutzer

Patrick (2026-12-14): beim Mockup 07 ausdrücklich gewünscht, dass die Auswahl der Ebenen (Wege usw.) links steht; nach RCP-0064 „weiter“.

## Ziel

Die Ansicht „Karte“ ordnet ihre schwebenden Felder wie `docs/mockups/07-desktop-leitstand.html`.

## Akzeptanzkriterien

- **Links** (`.mapleft`): Team, darunter „Ebenen“ mit Kontrollkästchen, Zeitraum und Wegen je Mitglied.
- **Rechts** (`.mapside`): jüngster Raid-Alarm (wenn es einen gibt), „Marker & Zonen“, Protokoll.
- Die Lage-Spalte des Rahmens gibt es in der Karte nicht mehr; ihre drei Teile (`LageAlarm`, `LageTeam`, `LageLog` in `shell.tsx`) reicht `App.tsx` an die Kartenansicht. In allen anderen Ansichten bleibt die Lage-Spalte wie in RCP-0063.
- Beide Felder sind 280 px breit, rollen bei wenig Höhe für sich und verdecken die Karte nur dort; Kennungen und Verhalten der Ebenen und der Markerliste bleiben.

## Festlegungen

1. Ohne aktiven Server zeigt die Karte wie bisher nur den Hinweis, ohne Felder.
2. „Getrackte Gegner“ aus dem Mockup fehlen rechts weiter: Die Liste des Companion-Servers wird nur bei offener Ansicht „Spieler & Tracker“ abgerufen (offen in RCP-0063).

## Tests

- Rauchtest `[RCP-0064]`: Team und Ebenen links, „Marker & Zonen“ und Protokoll rechts, keine Lage-Spalte des Rahmens in der Karte.
- Am Quelltext: `test/rcp-0063-desktop-leitstand.test.ts`, `test/rcp-0064-desktop-karte-buehne.test.ts`.

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen. Nicht unter Windows und nicht mit einem echten Server angesehen.
