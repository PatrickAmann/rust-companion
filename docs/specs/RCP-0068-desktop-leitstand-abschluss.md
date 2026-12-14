---
id: RCP-0068
title: Desktop-App, Abschluss des Umbaus „Leitstand“ (Basen, Geräte, getrackte Gegner, Kartenfelder)
status: done
started: 2026-12-14
type: feature
priority: 3
depends_on: [RCP-0031, RCP-0036, RCP-0043, RCP-0053, RCP-0063, RCP-0064, RCP-0065, RCP-0067]
created: 2026-12-14
---

# RCP-0068: Desktop-App, Abschluss des Umbaus „Leitstand“

## Nutzer

Patrick (2026-12-14): „Wir machen alles fertig vor dem Merge auf main.“ Gemeint sind die offenen Punkte aus RCP-0063 und RCP-0064.

## Ziel

Die offenen Punkte des Umbaus nach Mockup 07 sind umgesetzt oder entschieden; danach ist der Zweig bereit für den Merge.

## Akzeptanzkriterien

- **Getrackte Gegner in der Lage-Spalte** (in der Karte rechts über dem Protokoll): Feld `lage-tracked` mit „n von m online“, bis zu fünf Spielern (Name, Dauer der Sitzung, Gruppen), „… und n weitere“, Hinweis bei altem Stand und einem Sprung zu „Spieler & Tracker“. Nur per Steam angemeldet und mit mindestens einem getrackten Spieler; sonst kein Feld. Der Rahmen liest dafür `window.rc.tracker()` ohne `open` alle 15 s und bei `rc:changed`: Das löst keinen Abruf am Companion-Server aus (der läuft wie bisher alle 60 s im Hauptprozess), kein neuer Kanal, kein neues Netzziel.
- **„Basen“:** Die Basen stehen links als Karten, die gewählte mit Rahmen in der Akzentfarbe. Ab 1500 px Fensterbreite stehen „Geräte und Kameras dieser Basis“ rechts neben den Türcodes, darunter untereinander. Je zugeordnetem Gerät steht der Zustand daneben (`base-ref-state`: an/aus, ausgelöst, Upkeep, nicht erreichbar), gelesen aus dem Stand von „Geräte & Kameras“ (`useDevices`); geschaltet wird dort weiter nicht. An den Regeln für Türcodes ändert sich nichts.
- **„Geräte & Kameras“:** Geräte als Kacheln ab 250 px Breite. Ab 1200 px Fensterbreite stehen Szenen und Geräte links und die Kameraliste in einer Spalte von 320 px rechts (`.devcols`, `.devmain`, `.devside`). Die Live-Ansicht einer Kamera bleibt über beiden Spalten in voller Breite (Abweichung vom Mockup: das Bild wäre in der Spalte zu klein, um Spieler zu erkennen).
- **Felder der Karte einklappen:** Knopf „Felder ausblenden“/„Felder einblenden“ im Kopf der Karte (`map-fields`). Ausgeblendet bleiben nur Kopf und Werkzeuge über der Karte, „ganze Karte“ nutzt die ganze Breite. Die Wahl gilt für den Lauf der App. Steht ein Alarm an, sind die Felder immer sichtbar (das Alarmfeld liegt rechts).
- Regeln der früheren „Übersicht“, die niemand mehr nutzt, sind aus dem Stylesheet entfernt (`ovgrid`, `ovalarm`, `ovic`, `ovtxt`, `ava`, `foot.quick`).

## Entschieden

- **„Alarme & Timer“ bleibt eine eigene Ansicht.** Zeitleiste aller Server, Protokoll mit Filtern, Timer mit Namen und „Nächster Wipe“ passen nicht in den Rahmen; der Rahmen zeigt den jüngsten Alarm, fünf Ereignisse und die Schnell-Timer und führt mit „Zeitleiste“ dorthin.
- **Schrift:** Es bleibt bei der Systemschrift (`--mono` für Beschriftungen). IBM Plex wird nicht gebündelt: mehr Dateien im Paket und eine weitere Lizenz für einen kleinen Unterschied im Bild.
- **„Kämpfe“ und „Session-Statistik“** sind schon zweispaltig wie im Mockup (Liste bzw. Tabelle links, Trefferzonen/Waffen bzw. Todesorte rechts) und bleiben unverändert.

## Nicht gebaut

- Suche/Befehlsfeld „Strg K“ aus dem Mockup.
- Live-Bild der Kamera in der rechten Spalte (siehe oben).

## Tests

- Rauchtest: `[RCP-0053]` (Feld der Getrackten samt Zeilenzahl aus dem Stand), `[RCP-0064]` (Felder aus- und einblenden, Spalten in „Geräte & Kameras“), `[RCP-0043]` (Zustand am zugeordneten Gerät).
- `test/rcp-0063-desktop-leitstand.test.ts`: Der Rahmen ruft `tracker()` nur ohne Argumente.

Stand 2026-12-14: Format, Lint, Typecheck und die ganze Testsuite samt Rauchtest laufen (2180 bestanden). Die zweispaltige Fassung von „Basen“ (ab 1500 px) ist nur als Stylesheet geprüft, nicht im Bild (der Rauchtest läuft mit 1280 px). Nicht unter Windows und nicht mit einem echten Server oder Companion-Server angesehen.
