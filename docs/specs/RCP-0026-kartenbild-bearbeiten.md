---
id: RCP-0026
title: Kartenbild still aktualisieren
status: ready
type: feature
priority: 1
depends_on: [RCP-0019]
created: 2026-12-07
---

# RCP-0026: Kartenbild still aktualisieren

## Nutzer

Beim Update der Karten bekomme ich aktuell einen Sound abgespielt. Das stört. Das muss vermutlich in Piscord selbst gefixt werden?

## Akzeptanzkriterien

- Kann der Piscord-Server Anhänge beim Bearbeiten ersetzen (PSC-0020), erneuert der Bot das Kartenbild im Kanal `info` durch Bearbeiten derselben Nachricht statt neu zu senden: kein Ton, keine neue Nachricht, das Bild bleibt an seiner Stelle im Kanal.
- Ohne diese Fähigkeit bleibt es beim bisherigen Verhalten (neu senden, alte löschen).
- Fehlt die gemerkte Nachricht, wird wie bisher neu gesendet.
- `!rust karte` im Kanal `info` erneuert das Bild ebenfalls durch Bearbeiten.

## Nicht-Ziele

- Änderungen an Piscord (PSC-0020).
- Andere Häufigkeit des Kartenbilds.

## Notizen

- Ursache des Tons (2026-12-07, Piscord-Quelle `packages/app/src/store/app.ts`): Der Client spielt den Nachrichtenton nur bei `message.created`, nicht bei Bearbeitungen. Server-, Team- und Spielerkarte werden bearbeitet und sind still; nur das Kartenbild wird neu gesendet.
- Braucht ein Piscord-Release mit PSC-0020 und danach `@piscord/bot` neu einbinden.
