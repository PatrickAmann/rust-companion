---
id: RCP-0009
title: Raid-Alarm mit getrackten Gegnern
status: ready
type: feature
priority: 1
depends_on: [RCP-0008]
created: 2026-12-07
---

# RCP-0009: Raid-Alarm mit getrackten Gegnern

## Nutzer

Erst BM-Modul

(Antwort auf Rückfrage, 2026-12-07: Aufteilung „1 und 2 zusammen“, der Raid-Alarm mit Gegnern als eigene Spec.)

Aus `docs/PLAN.md`: „Raid-Alarm aufs Handy … Kontext anhängen: welches Alarm-Gerät, wer aus dem Team online ist, welche getrackten Gegner online sind (BM).“ Zielbild: `docs/mockups/01-piscord-rust-bot.html`, `docs/mockups/02-rust-info-ohne-und-mit-bm.html` („Raid-Alarm ‚Kern‘ mit Kontext“).

## Akzeptanzkriterien

- Ist das BM-Modul eingerichtet und dem aktiven Server zugeordnet, enthält jede Raid-Alarm-Nachricht (auch `!rust alarm test`) eine Zeile „Getrackte Gegner online“: je Tracker-Gruppe mit Online-Spielern die Gruppe, „x von y“ und die Namen mit Sitzungsdauer, oder „keine“.
- Hat sich ein getrackter Spieler in den 30 Minuten vor dem Alarm eingeloggt, nennt die Nachricht ihn zusätzlich mit Uhrzeit („Zuletzt eingeloggt“).
- Wird eine Alarm-Nachricht wegen erneuter Auslösung ergänzt (RCP-0005), werden die Gegner-Angaben dabei aktualisiert.
- Ohne BM-Modul, ohne Zuordnung oder ohne aktuelle BM-Daten (älter als etwa 5 Minuten) fehlt die Zeile bzw. steht dort der Grund („Battlemetrics: keine aktuellen Daten“); der Alarm wird dadurch nie verzögert oder verhindert.
- Die Meldung verpasster Alarme (RCP-0005) bleibt ohne Gegner-Angaben.

## Nicht-Ziele

- Neue BM-Abfragen beim Alarm (es gelten die Daten aus RCP-0008).
- Nicht getrackte Spieler im Alarm; Karten und Buttons („Wer ist online?“) – brauchen Piscord-Specs.
- Alarm-Priorität (Push an alle ohne Erwähnung) – Piscord-Spec.
