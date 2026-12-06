---
id: RCP-0005
title: Raid-Alarm aufs Handy
status: ready
type: feature
priority: 1
depends_on: [RCP-0003, RCP-0004]
created: 2026-12-06
---

# RCP-0005: Raid-Alarm aufs Handy

## Nutzer

Ausserdem: wir brauchen Infos wenn die base geraidet wird via push auf das handy. Kriegst du infos von rust+ wenn zB eine türe oder eine wand kaput gemacht wird?

Wir bauen auf kein serverseitiges plugin auf. Es soll so generisch wie möglich bleiben und auf bestenfalls jedem server funktionieren.

2026-12-06 (Rückfragen): Raid-Alarm aufs Handy als erster Durchstich; der Alarm erwähnt die gekoppelten Teammitglieder.

## Akzeptanzkriterien

- Löst ein gekoppelter Smart Alarm aus, schreibt der Bot innerhalb weniger Sekunden nach Eingang der Rust+-Meldung eine Nachricht in den Kanal mit der Rolle `alarme`: Name des Alarms, Server, Uhrzeit und den Text aus dem Spiel.
- Die Nachricht erwähnt alle Piscord-Mitglieder mit gekoppeltem Account, deren SteamID im Spiel-Team des Servers ist; dadurch bekommen sie den Web Push der Piscord-App aufs Handy.
- Die Nachricht nennt, wer aus dem Team gerade im Spiel online ist.
- Kommt derselbe Alarm doppelt an (z. B. Push und Relay oder über mehrere gekoppelte Accounts), entsteht nur eine Nachricht.
- Löst derselbe Alarm innerhalb von 2 Minuten erneut aus, schreibt der Bot keine neue Nachricht mit erneuter Erwähnung, sondern ergänzt die bestehende um die Zahl der Auslösungen und die letzte Uhrzeit.
- Ist kein Kanal mit der Rolle `alarme` vorhanden, schickt der Bot den Alarm den gekoppelten Teammitgliedern per DM.
- Alarme gekoppelter Server, die nicht der aktive Server sind, werden ebenso gemeldet, mit Servernamen.
- Alarme, die eingingen, während der Bot nicht lief, meldet er nach dem Start aus Facepunchs Benachrichtigungsverlauf als „verpasst“ mit Uhrzeit, ohne Erwähnung.
- `!rust alarm test` (Admins und Moderatoren) schreibt einen deutlich als Test markierten Alarm mit denselben Erwähnungen, um den Weg bis aufs Handy zu prüfen.

## Nicht-Ziele

- Zerstörte Türen/Wände direkt erkennen – Rust+ meldet das nicht; ausgelöst wird über Elektrik in der Base (Seismic Sensor bzw. HBHF-Sensor → Smart Alarm). Keine Serverplugins.
- Getrackte Gegner (Battlemetrics) im Alarm (BM-Modul, später).
- Hohe Push-Dringlichkeit, Alarm bei „Nicht stören“, Buttons wie „Turrets an“ (brauchen Piscord-Erweiterungen, später).
- Karte oder Planquadrat der Base.

## Notizen

- Im Spike gesehen: Alarm-Pushes kommen als Kanal `alarm` mit Titel (Name des Alarms, z. B. „Alarm“) und Text (z. B. „Your base is under attack!“); Facepunchs Verlauf enthielt 9 solche Einträge vom 04.12., davon 5 innerhalb von 3 Minuten.
- Piscord schickt Web Push bei Erwähnungen an Mitglieder, die den Kanal sehen, nicht auf „Nicht stören“ stehen und mit dem Gerät gerade nicht verbunden sind (`docs/ARCHITECTURE.md` in Piscord, Web Push).
- Das Spiel-Team liefert `getTeamInfo` (SteamID, Name, online) über das Relay.
