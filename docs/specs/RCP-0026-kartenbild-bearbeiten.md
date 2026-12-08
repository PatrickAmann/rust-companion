---
id: RCP-0026
title: Kartenbild still aktualisieren
status: in-progress
started: 2026-12-08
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

## Schnittstelle RCP-0026-bearbeiten

Grundlage ist `@piscord/bot` aus Piscord-main mit PSC-0020 (`vendor/piscord-bot-0.30.0.tgz`, gebaut aus 79d3cdb, im Interface-Commit enthalten). Den Typ dazu liefert die Capability `editAttachments` mit `message.edit.attachments`.

**`ChatPort` (`src/chat.ts`)**

- `edit(messageId, content, extra?: { cards?: Card[]; buttons?: Button[][] | null; attachments?: string[] })`. Fehlt `attachments`, bleiben die Anhänge. Ein Array ist der neue Satz von Anhängen (IDs aus `upload` bzw. vorhandene). Die Kapabilität dafür ist `editAttachments` in `capabilities()`.
- `PiscordChat.edit` gibt `attachments` an `message.edit` weiter, wenn es gesetzt ist.

**Kartenbild (`src/map.ts`)**

- `publish(channelId, jpg, server)` erneuert das Bild im Kanal `info`, für den Tick und für `!rust karte` im Kanal `info`:
  - **Bearbeiten**, wenn `chat.capabilities?.()` `editAttachments` enthält und eine gemerkte Nachricht (`mapMessage`) im selben Kanal existiert:
    - Hochladen wie bisher.
    - Dann `chat.edit(stored.messageId, …)` mit `attachments: [neueId]`. Im Kartenmodus geht dazu dieselbe Karte wie bei `post` mit `image: neueId`, im Textmodus der Text `Karte: <Server> · Stand <HH:MM>`.
    - Danach wird `mapMessage` mit derselben `messageId` sowie neuen `cards` bzw. neuem `content` und der neuen `relayId` gespeichert. `why` entfällt, `stale` bleibt.
    - Es geht kein `send` und kein `delete` raus.
  - **Bearbeiten wirft:** Es wird ins Log geschrieben (`map`) und auf den bisherigen Weg ausgewichen. Bei `NOT_FOUND`/`FORBIDDEN` wird neu gesendet, die alte Nachricht gilt als weg, es gibt kein `delete`. Bei anderen Fehlern wird neu gesendet und die alte Nachricht wie bisher gelöscht bzw. in `stale` gemerkt.
  - **Ohne Capability, ohne gemerkte Nachricht oder mit gemerkter Nachricht in einem anderen Kanal:** bisheriger Weg. Es wird neu gesendet, die alte Nachricht gelöscht und die neue gemerkt.
- Das Verhalten ohne Verbindung (Bearbeiten mit Grund) und `stale` bleiben unverändert.

**CLAUDE.md:** Absatz Kartenbild anpassen: Mit `editAttachments` wird bearbeitet statt neu gesendet. Der Satz „`message.edit` kann keine Anhänge ändern“ gilt nur ohne Capability.

**Tests**

- `test/rcp-0026-karte-bearbeiten.test.ts`, mit FakeChat und Capabilities wie in den RCP-0019-Tests:
  - Mit `editAttachments`: Der Tick nach dem ersten Senden bearbeitet dieselbe Nachricht mit `attachments: [neu]` und der Karte mit `image: neu`. Es gibt kein `send` und kein `delete`, `mapMessage.messageId` bleibt gleich.
  - Textmodus (ohne `cards`, mit `editAttachments`): Bearbeiten mit Text und Anhang.
  - `!rust karte` im Kanal `info` bearbeitet. In einem anderen Kanal und in einer DM wird weiterhin gesendet.
  - Bearbeiten mit `NOT_FOUND`: Es wird neu gesendet, kein `delete`, die neue Nachricht wird gemerkt.
  - Andere Fehler: Es wird neu gesendet und die alte Nachricht gelöscht.
  - Ohne Capability: wie bisher, mit `send` und `delete`.
  - Ohne gemerkte Nachricht: `send`.
  - Gemerkte Nachricht in einem anderen Kanal (Kanal `info` neu zugeordnet): `send` in den neuen Kanal, die alte Nachricht wird gelöscht.
  - Nach einer Phase ohne Verbindung (`why` gesetzt) bearbeitet der nächste Tick mit Bild und entfernt den Grund.
- Integration mit echtem Piscord (`RC_TEST_PISCORD_REPO`), wie `test/rcp-0019-piscord.test.ts`:
  - Nach zwei Ticks gibt es genau eine Kartennachricht im Kanal.
  - Ihr Anhang ist der neue, und die alte Anhang-ID ergibt beim GET 404.
  - Ein zweiter Client bekommt kein `message.created`.
