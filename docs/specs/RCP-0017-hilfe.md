---
id: RCP-0017
title: Befehlsübersicht `!rust help`
status: ready
type: feature
priority: 2
depends_on: []
created: 2026-12-07
---

# RCP-0017: Befehlsübersicht `!rust help`

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, nach der Übersicht der Kanäle und Befehle: „Alle drei planen, danach prod“ – gemeint sind Kartenbild, Spielerliste als Live-Karte und `!rust help`.)

## Akzeptanzkriterien

- `!rust help` (auch `!rust hilfe` und `!rust` allein) antwortet mit einer Übersicht aller Befehle des Bots, je Befehl eine kurze Beschreibung, gruppiert (z. B. Kopplung, Server, Battlemetrics, Geräte, Alarm, Einrichtung).
- Die Übersicht nennt außerdem, welche Kanäle der Bot von selbst füllt (Rollen `info`, `alarme`, `events`, `geraete`, `team`) und welchem Kanal jede Rolle gerade zugeordnet ist bzw. dass sie fehlt.
- Befehle, die nur Admins und Moderatoren dürfen, sind als solche gekennzeichnet.
- Ohne Battlemetrics-Modul fehlen dessen Befehle in der Übersicht, mit einem Satz, dass es abgeschaltet ist.
- Mit Karten kommt die Übersicht als Karte(n), sonst als Text; sie funktioniert im Kanal und per DM.

## Nicht-Ziele

- Hilfe zu einzelnen Befehlen (`!rust help <befehl>`).
- Neue Befehle oder geänderte Befehle.
