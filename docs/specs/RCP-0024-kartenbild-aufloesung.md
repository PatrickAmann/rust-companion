---
id: RCP-0024
title: Kartenbild in höherer Auflösung
status: in-progress
type: feature
priority: 2
depends_on: [RCP-0021]
created: 2026-12-07
started: 2026-12-07
---

# RCP-0024: Kartenbild in höherer Auflösung

## Nutzer

Das ist das Kartenbild. Geht das größer?

(2026-12-07, Antwort auf Rückfrage: „Beides planen“ – Zoom im Bildbetrachter von Piscord, PSC-0019, und ein höher aufgelöstes Kartenbild im Bot.)

## Akzeptanzkriterien

- Das Kartenbild (`!rust karte` und im Kanal `info`) wird in 2048 px Kantenlänge ausgegeben, auch wenn der Ausschnitt aus dem Rust+-Bild kleiner ist; die Karte selbst wird dafür hochskaliert.
- Raster, Randbeschriftung, Namen und Event-Symbole werden in der Zielauflösung gezeichnet und bleiben dadurch scharf; ihre Größe im Verhältnis zum Bild bleibt wie in RCP-0021.
- Die Datei bleibt so klein, dass Hochladen und Anzeigen im Chat flüssig bleiben (höchstens etwa 2 MB).
- Planquadrate und Lage aller Einträge bleiben wie in RCP-0021.

## Nicht-Ziele

- Mehr Kartendetails als das Rust+-Bild liefert.
- Andere Ausschnitte oder Zoomstufen im Bild.

## Notizen

- 2026-12-07, piscord-prod (RustForNoobs): Rust+-Bild 2048 × 2048, `oceanMargin` 394; Ausschnitt nach RCP-0021 1341 × 1341, Datei 664 KB.

## Schnittstelle RCP-0024-aufloesung

- Nur `src/mapimage.ts` (`renderMap`, Signatur unverändert) und Tests.
- Der Ausschnitt nach RCP-0021 (Raster plus 0,8 Zellen Rand) wird immer so skaliert, dass seine längste Seite genau 2048 px ist (auch hochskalieren; Glättung an).
- Alle Größen (Linien, Randschrift, Team-Punkt, Namen, Symbole, Konturen) hängen von der Zellgröße in Ausgabepixeln ab wie in RCP-0021; die Mindestwerte bleiben.
- JPEG-Qualität 0,8; ist die Datei größer als 2 000 000 Byte, wird mit 0,7 und dann 0,6 neu kodiert, bis sie passt (höchstens bis 0,6).
- Weltkoordinate → Pixel und Planquadrate unverändert.

**Tests**

- RCP-0019/0021-Bildtests an die neue Ausgabegröße anpassen, ohne Abschwächung; neu: kleiner Ausschnitt wird auf 2048 hochskaliert; Seitenverhältnis bleibt; Prod-Geometrie (2048/394/3750) ergibt 2048 × 2048; Dateigröße ≤ 2 000 000 Byte auch bei verrauschtem Quellbild; Symbole und Schrift skalieren mit (Symbol in Prod-Geometrie ≥ 18 · 2048/1341 px).
