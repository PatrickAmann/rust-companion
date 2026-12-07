---
id: RCP-0023
title: "`!time`: Uhrzeit im Spiel und Zeit bis zum nächsten Tag-/Nacht-Wechsel"
status: ready
type: feature
priority: 2
depends_on: []
created: 2026-12-07
---

# RCP-0023: `!time` – Uhrzeit im Spiel und Zeit bis zum nächsten Tag-/Nacht-Wechsel

## Nutzer

Außerdem !time implementieren, um die aktuelle Ingame-Zeit anzuzeigen. Dazu bitte den Tag/Nacht-Intervall tracken und auswerten. Sobald bekannt, wie lange ein Zyklus geht, bei der Ausgabe hinzufügen, wann der nächste Wechsel stattfindet (in realen Minuten). Also z. B.: 04:43 - 5 Minuten bis Tag. Oder 15:43 - 43 Minuten bis Nacht.

## Akzeptanzkriterien

- `!time` (im Kanal und per DM) antwortet mit der aktuellen Uhrzeit im Spiel des aktiven Servers, z. B. `04:43`.
- Der Bot misst laufend, wie schnell Tag und Nacht im Spiel in echter Zeit vergehen, getrennt für Tag und Nacht, und merkt sich das je Server über einen Neustart hinweg.
- Ist die Dauer für die laufende Phase bekannt, steht hinter der Uhrzeit, wann der nächste Wechsel kommt, in echten Minuten: `04:43 – 5 Minuten bis Tag` bzw. `15:43 – 43 Minuten bis Nacht`.
- Ist die Dauer noch nicht bekannt, steht nur die Uhrzeit mit dem Hinweis, dass die Tag-/Nacht-Länge noch gemessen wird.
- Ohne Verbindung zum Spiel antwortet `!time` mit dem Grund (wie `!rust status`).
- `!time` steht in `!rust help`.

## Nicht-Ziele

- Befehle im Spielchat.
- Benachrichtigung vor dem Wechsel.
