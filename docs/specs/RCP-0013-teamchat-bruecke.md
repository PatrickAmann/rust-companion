---
id: RCP-0013
title: Teamchat-Brücke zwischen #rust-team und dem Spiel
status: ready
type: feature
priority: 2
depends_on: [RCP-0012]
created: 2026-12-07
---

# RCP-0013: Teamchat-Brücke zwischen #rust-team und dem Spiel

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Nachrichten aus dem Teamchat im Spiel erscheinen im Kanal der Rolle `team` als `<Spielername>: <Text>`.
- Nachrichten von Mitgliedern im Kanal `team` gehen über den Haupt-Account (RCP-0003) in den Teamchat im Spiel, und zwar als `[<Piscord-Name>] <Text>`.
  - Ausgenommen sind Befehle mit `!` und Nachrichten von Bots.
  - Ist der Text länger als im Spiel erlaubt, wird er gekürzt.
  - Ohne Verbindung zum Spiel antwortet der Bot mit dem Grund (wie `!rust status`), ohne Nachricht im Spiel.
- Nachrichten, die der Bot selbst ins Spiel geschickt hat, kommen nicht als Echo zurück in den Kanal.
- Erwähnungen und Steuerzeichen aus dem Spiel werden neutralisiert (wie in RCP-0005).

## Nicht-Ziele

- Befehle im Spielchat (`!pop` usw., eigene Spec).
- Clan-Chat.
- Anhänge und Bilder.
- Nachholen von Nachrichten aus der Zeit, in der der Bot nicht lief.

## Notizen

- Rust+ `sendTeamMessage` (`AppSendMessage`) und die Nachricht `teamMessage` (`AppNewTeamMessage`), `getTeamChat` (`proto/rustplus.proto`). Die Längengrenze im Spiel prüft der Orchestrator live.
