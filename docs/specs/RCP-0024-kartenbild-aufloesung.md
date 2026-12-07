---
id: RCP-0024
title: Kartenbild in höherer Auflösung
status: ready
type: feature
priority: 2
depends_on: [RCP-0021]
created: 2026-12-07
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
