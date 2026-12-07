---
id: RCP-0010
title: Karten und Alarm-Priorität aus Piscord übernehmen
status: ready
type: feature
priority: 1
depends_on: [RCP-0009]
created: 2026-12-07
---

# RCP-0010: Karten und Alarm-Priorität aus Piscord übernehmen

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Der Raid-Alarm kommt als Karte mit der Tonfarbe `danger`. Titel: Alarmname und Server. Felder: Text des Alarms, Uhrzeit, Team online, getrackte Gegner (RCP-0009), zuletzt eingeloggt. Die Erwähnungen des Teams bleiben im Nachrichtentext.
- Der Raid-Alarm geht als Alarm-Nachricht (Piscord-Priorität `alarm`) in den Kanal der Rolle `alarme`. Damit bekommt jedes Mitglied, das den Kanal sieht, die Benachrichtigung, auch ohne Erwähnung. Das gilt für den echten Alarm und für `!rust alarm test`. Der Test-Alarm ist als Test erkennbar (Titel und Tonfarbe `info`).
- Die Ergänzung bei erneuter Auslösung (RCP-0005, RCP-0009) bearbeitet die Karte und schickt keine neue Nachricht. Ein „(bearbeitet)“ erscheint dabei nicht.
- Verpasste Alarme (RCP-0005) kommen als Karte mit der Tonfarbe `warning`, ohne Alarm-Priorität.
- Geht der Alarm per DM, weil kein Kanal `alarme` zugeordnet ist, erscheint er dort als Karte ohne Alarm-Priorität. Die Erwähnung entfällt in diesem Fall.
- `!rust status`, `!rust players` und `!rust tracked` antworten mit Karten. Den Inhalt behalten sie (RCP-0001 bis RCP-0008), lange Listen werden auf mehrere Felder bzw. Karten verteilt, innerhalb der Grenzen von Piscord.
- Login, Logout und Namenswechsel getrackter Spieler (RCP-0008) bleiben kurze Textnachrichten.
- Der Bot nutzt das aktuelle `@piscord/bot` mit Karten und Alarm-Priorität. Kann der Piscord-Server keine Karten oder Alarm-Nachrichten, sendet der Bot den bisherigen Text, damit der Alarm nie verloren geht.

## Nicht-Ziele

- Buttons (Geräte-Spec, nach PSC-0017).
- Neue Inhalte; es ändert sich nur die Darstellung.
- Bilder in Karten.

## Notizen

- Piscord, gelesen am 2026-12-07 im Piscord-Repo:
  - PSC-0015 Karten: `CardDto { title, text?, fields?, image?, footer?, timestamp?, tone? }`, Grenzen: 10 Karten, 25 Felder, Feldwert 1024 Zeichen, gesamt 12 000. Bots bearbeiten ohne Hinweis und mit eigenem Limit für Bearbeitungen.
  - PSC-0016 Alarm: `message.send { priority: 'alarm' }`, nur für Bots.
  - Beide sind `done`, ein Piscord-Release damit steht aus. piscord-test und piscord-prod brauchen eine Piscord-Version mit diesen Specs.
- Das Tarball von `@piscord/bot` wird mit `scripts/update-piscord-bot.sh` aktualisiert.
