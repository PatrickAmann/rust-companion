---
id: RCP-0021
title: Kartenbild lesbar machen
status: ready
type: bug
priority: 1
depends_on: [RCP-0019]
created: 2026-12-07
---

# RCP-0021: Kartenbild lesbar machen

## Nutzer

Zudem ist die Karte so leider nicht brauchbar. Das Raster überlagert alles.

## Akzeptanzkriterien

- Das Raster stört die Karte nicht mehr:
  - dünne, halbtransparente Linien;
  - Beschriftung nur am Rand: Buchstaben über der obersten Zeile, Zahlen links neben der ersten Spalte, gut lesbar, keine Beschriftung in den Zellen.
- Das Bild zeigt die Insel groß: der Meeresrand um das Raster ist bis auf einen schmalen Streifen für die Randbeschriftung abgeschnitten.
- Namen von Team-Mitgliedern, die nah beieinander stehen, überlappen nicht (versetzt oder zusammengefasst), und sind auf hellem wie dunklem Untergrund lesbar.
- Event-Symbole (Cargo, Heli, Chinook, Kiste) sind auf dem kleineren Bild klar erkennbar.
- Planquadrate auf dem Bild entsprechen weiter denen im Spiel (RCP-0012).

## Reproduktion

1. `!rust karte` auf piscord-prod (RustForNoobs, `mapSize` 3750), 2026-12-07.
2. Ist: jede der 625 Zellen trägt eine große Beschriftung (z. B. „A10“, „B11“), die über die Nachbarzelle läuft und die Karte fast ganz verdeckt; etwa ein Drittel des Bildes ist Meer außerhalb des Rasters; die Namen zweier Team-Mitglieder am selben Ort liegen übereinander.
3. Soll: siehe Akzeptanzkriterien.

## Nicht-Ziele

- Neue Inhalte auf dem Bild (Monumente, Verkaufsautomaten, fremde Spieler).
- Zoom oder Ausschnitte.

## Notizen

- Gerendertes Bild vom 2026-12-07 (2048 × 2048, 660 KB): Raster 335…1595 px in jeder Richtung, Schrift etwa so hoch wie eine halbe Zelle.
- 2026-12-07, live auf piscord-prod: Rust+ liefert für RustForNoobs nur Spieler-Marker. Ein Patrol Helicopter und eine Kiste an der Large Oil Rig waren laut Patrick im Spiel unterwegs, erschienen aber weder in `getMapMarkers` noch in der Rust+-App („Kein Heli in Rust+, keine Crate“). Events auf dem Bild hängen also davon ab, was der Server an Rust+ gibt.
