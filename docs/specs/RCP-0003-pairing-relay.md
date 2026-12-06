---
id: RCP-0003
title: Server- und Geräte-Pairing, Verbindung über das Relay
status: ready
type: feature
priority: 1
depends_on: [RCP-0002]
created: 2026-12-06
---

# RCP-0003: Server- und Geräte-Pairing, Verbindung über das Relay

## Nutzer

Erst mit Rust-companion weitermachen.

2026-12-06 (Rückfragen): Ein aktiver Rust-Server im ersten Durchstich (mehrere gekoppelte Accounts, Wechsel per Befehl).

## Akzeptanzkriterien

- Koppelt ein Mitglied mit gekoppeltem Account im Spiel einen Server (ESC → Rust+ → Pair with server), bestätigt der Bot ihm das per DM mit dem Servernamen.
- Koppelt ein Mitglied im Spiel einen Smart Alarm, Smart Switch oder Storage Monitor, bestätigt der Bot das per DM mit Gerätetyp, Name und Server.
- Nach einer Account-Kopplung und bei jedem Start übernimmt der Bot die Server- und Geräte-Pairings des Accounts aus Facepunchs Benachrichtigungsverlauf, sodass bestehende Pairings ohne erneutes Koppeln im Spiel gelten.
- Der erste gekoppelte Server wird der aktive Server. `!rust server` zeigt die bekannten Server und den aktiven; Admins und Moderatoren wechseln mit `!rust server use <Nummer>`, andere bekommen eine Absage.
- Der Bot verbindet sich mit dem aktiven Server über das Facepunch-Relay mit dem Haupt-Account: dem ersten gekoppelten Account, der für diesen Server gekoppelt ist. Admins und Moderatoren ändern ihn mit `!rust main @Mitglied`.
- `!rust status` zeigt zusätzlich aktiven Server, Spielerzahl, Haupt-Account und seit wann die Verbindung steht; ist keine Verbindung möglich (z. B. Kopplung abgelaufen, Pairing ungültig, Server aus), steht dort der Grund.
- Bricht die Verbindung zum Server ab, verbindet sich der Bot selbst neu.
- Server, Geräte, aktiver Server und Haupt-Account bleiben über Neustarts erhalten.

## Nicht-Ziele

- Info-Karten, Team-Log, Karte, Events, Teamchat-Brücke, Geräte-Buttons (spätere Specs).
- Mehrere Server gleichzeitig verbunden.
- Alarme (RCP-0005).

## Notizen

- Im Spike geprüft (`spikes/rustplus/README.md`): Pairing-Push enthält keine IP/Port mehr, nur Relay-ID (`id`), Name, `playerId`, `playerToken`, bei Geräten `entityId`, `entityType`, `entityName`; Pairing-Push kam mit 1–2 min Verzögerung.
- Relay: `wss://companion-rust.facepunch.com/socket/<id>?v=<ms>`, Subprotokolle `rustplus.auth.v1` + Base64url(Rust+-Token), Origin `https://app.playrust.com`; Protobuf wie `rustplus.proto` (rustplus.js, MIT), aber alle `required`-Felder als optional lesen.
- Verlauf: `POST /api/history/read { AuthToken }` liefert die Pushes der letzten Tage mit vollem `data`-Block inkl. `playerToken`.
