---
id: RCP-0015
title: Geräte-Kanal mit Karten und Buttons
status: ready
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
---

# RCP-0015: Geräte-Kanal mit Karten und Buttons

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `geraete` gibt es je gekoppeltem Gerät des aktiven Servers (RCP-0003) eine Karte, die der Bot aktuell hält.
  - Smart Switch: Name, Zustand an oder aus, Buttons „Einschalten“ bzw. „Ausschalten“.
  - Smart Alarm: Name, Zustand (ausgelöst oder bereit), Zeitpunkt der letzten Auslösung.
  - Storage Monitor: Name, Füllstand bzw. Inhalt, soweit Rust+ ihn liefert, und bei einem Werkzeugschrank, wie lange der Schutz noch hält.
- Ändert sich ein Gerät im Spiel, aktualisiert der Bot die Karte innerhalb weniger Sekunden.
- Drückt ein Mitglied, das den Kanal sieht, einen Schalt-Button, schaltet der Bot das Gerät über den Haupt-Account. Der Drückende bekommt eine kurze Rückmeldung (geschaltet oder Grund des Fehlers), die Karte zeigt den neuen Zustand.
- Ein Button „Umbenennen“ bzw. der Befehl `!rust geraet <Nummer> name <Name>` (Admins, Moderatoren) gibt einem Gerät einen Namen im Bot.
- Ist ein Gerät nicht mehr erreichbar (abgebaut, kein Zugriff), zeigt die Karte das und sperrt die Buttons. `!rust geraet <Nummer> entfernen` (Admins, Moderatoren) entfernt es samt Karte.
- Ohne Verbindung zum Spiel sind die Buttons gesperrt und die Karte nennt den Grund.

## Nicht-Ziele

- Gruppen von Schaltern und Zeitsteuerung.
- Kameras.
- Geräte anderer als des aktiven Servers.

## Notizen

- Rust+ `getEntityInfo`, `setEntityValue`, die Nachricht `entityChanged`, `setSubscription` (`proto/rustplus.proto`). Live geprüft (RCP-0003): `getEntityInfo` für beide Smart Alarms auf RustForNoobs.
- Buttons: PSC-0017 (`buttons` an `message.send`/`message.edit`, Ereignis `interaction.created`, `interaction.respond`, Antwort innerhalb von 10 s). Zum Zeitpunkt der Planung war PSC-0017 `in-progress`. Diese Spec startet erst, wenn PSC-0017 erledigt ist.
