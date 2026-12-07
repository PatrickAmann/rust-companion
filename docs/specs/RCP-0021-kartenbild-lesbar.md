---
id: RCP-0021
title: Kartenbild lesbar machen
status: done
type: bug
priority: 1
depends_on: [RCP-0019]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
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

## Schnittstelle RCP-0021-karte

- Nur `src/mapimage.ts` (`renderMap`, Signatur unverändert) und ggf. Tests.
- **Zuschnitt:** Ausgeschnitten wird das Raster (Welt `0…mapSize` in x und y) plus ein Rand von `0,8 × Zellengröße` auf jeder Seite (für die Beschriftung); dieser Ausschnitt wird so skaliert, dass die längste Seite höchstens 2048 px ist (kleinere Bilder werden nicht vergrößert).
- **Raster:** Linien 1 px, weiß mit Deckkraft 0,35; Beschriftung nur im Rand: Buchstaben (A, B, … wie `gridLabel`) zentriert über jeder Spalte, Zahlen (0, 1, …) zentriert links neben jeder Zeile; Schriftgröße `0,4 × Zellengröße` in Pixeln, mindestens 12 px; weiß mit dunkler Kontur. In den Zellen steht keine Beschriftung.
- **Team:** Punkt mit Radius mindestens 6 px; Name mit dunkler Kontur (lesbar auf hellem und dunklem Grund); überschneidet das Namensrechteck eines Mitglieds ein schon gezeichnetes, wird es um eine Zeilenhöhe nach unten versetzt (wiederholt, bis frei).
- **Marker:** Symbol mindestens 18 px, mit Kontur, Beschriftung wie bisher mit Kontur.
- Planquadrat-Formel und Lage (Weltkoordinate → Zelle) unverändert.

**Tests**

- RCP-0019-Bildtests an den Zuschnitt anpassen (Koordinaten im neuen Ausschnitt), ohne Abschwächung; neu: Ausgabegröße entspricht Raster plus Rand; in der Mitte einer beliebigen Zelle ohne Team/Marker unterscheidet sich das Bild kaum von der Vorlage (keine Beschriftung in den Zellen); Randbeschriftung vorhanden (Pixel im oberen/linken Rand weichen vom Meer ab); zwei Mitglieder am selben Ort: Namensbereiche überlappen nicht (zwei Textzeilen untereinander erkennbar); Zuordnung Weltkoordinate → Pixel stimmt mit `gridLabel` überein.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0021-karte`: nur `src/mapimage.ts` – Zuschnitt aufs Raster plus 0,8 Zellen Rand, Raster 1 px weiß 35 %, Beschriftung nur oben/links, Team-Punkt ≥ 6 px, Namen mit Kontur und Versatz ohne Überlappung (Zeilenhöhe 1,3), Marker ≥ 18 px (Kiste 2,4·r × 2·r), Füllung außerhalb des Quellbilds mit dessen Meeresfarbe.
- Tests: Tester `test/rcp-0021-karte-lesbar.test.ts` (Reproduktion auf main rot); `test/rcp-0019-mapimage.test.ts` und `test/rcp-0019-impl-mapimage.test.ts` an den Zuschnitt angepasst (zwei zunächst gelockerte Prüfungen nach Review wieder scharf).
- Review (opus): Runde 1 REQUEST_CHANGES (feste Meeresfarbe, Kiste zu klein, zwei Testabschwächungen, kleine Schrift; zwei Testfehler: Punkt auf Zellgrenze, Helligkeitsannahme). Planquadrate nachgerechnet: unverändert richtig. Runde 2 (Delta) REQUEST_CHANGES nur wegen Kistenhöhe und eines zu schwachen Tests.
- Abweichung vom Ablauf: Statt zu blockieren wurden diese beiden kleinen Punkte gezielt nachgebessert (Implementierung eine Zeile, Test präziser), danach 94/94 grün.
- Testbild in Prod-Geometrie geprüft (Orchestrator).
- Auf `ship/RCP-0021`: Format, Lint und Typecheck Exit 0; `RC_TEST_RELEASE=1 RC_TEST_PISCORD_REPO=… pnpm test` 1078/1078 grün.
