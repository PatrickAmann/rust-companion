---
id: RCP-0003
title: Server- und Geräte-Pairing, Verbindung über das Relay
status: done
type: feature
priority: 1
depends_on: [RCP-0002]
created: 2026-12-06
started: 2026-12-07
finished: 2026-12-07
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

## Schnittstelle RCP-0003-relay

**Rust+-Ports (`src/rustplus/ports.ts`, erweitert; echte Umsetzung in `src/rustplus/facepunch.ts` bzw. `src/rustplus/relay.ts`, im Test Fakes)**

- `RustPlusAuth.history(token: string): Promise<HistoryEntry[]>` mit `HistoryEntry = { id: string; at: number; title: string; message: string; body: Record<string, unknown> }` – Facepunchs Benachrichtigungsverlauf (`POST /api/history/read { AuthToken }`), `body` = geparstes `data`, `at` in ms. Fehler als `RustPlusError('UNAVAILABLE')`.
- `RustPlusRelay.connect(opts: { serverId: string; token: string; playerId: string; playerToken: string }, events: { status(s: 'connecting' | 'connected' | 'closed', reason?: string): void; broadcast(b: Record<string, unknown>): void }): RelayConnection` mit `RelayConnection = { request(body: Record<string, unknown>): Promise<Record<string, unknown>>; close(): void }`. `request` schickt ein `AppRequest` (mit `seq`, `playerId`, `playerToken` ergänzt) und liefert das `AppResponse`-Objekt; eine Fehlerantwort oder keine Antwort in 10 s → `RustPlusError('UNAVAILABLE')`. Kein eigenes Wiederverbinden im Port (`status('closed', reason)`).
- Echte Umsetzung: `wss://companion-rust.facepunch.com/socket/<serverId>?v=<ms>`, Subprotokolle `rustplus.auth.v1` + Base64url(Token), Origin `https://app.playrust.com`; Protobuf `rustplus.proto` (aus rustplus.js, MIT, mit Herkunftsvermerk), alle `required` als `optional` lesen.

**Pushes und Verlauf (App)**

- Push mit `channel` `pairing` und `body.type` `server` → Server (Relay-ID `body.id`, Name) und Spieler-Token (`body.playerId`, `body.playerToken`) für diesen Account speichern; DM an das Mitglied mit „gekoppelt“ und dem Servernamen. Gibt es noch keinen aktiven Server, wird dieser aktiv.
- Push mit `body.type` `entity` → Gerät (Server, `entityId`, Typ aus `entityType`: 1 Smart Switch, 2 Smart Alarm, 3 Storage Monitor, sonst „Gerät“; Name aus `entityName`) speichern; DM mit „gekoppelt“, Gerätetyp, Name und Server.
- Nach erfolgreicher Account-Kopplung und beim Start: `history(token)` je aktiver Kopplung; Einträge mit `body.type` `server`/`entity` wie Pushes übernehmen, aber ohne DM. Tabellen für Server, Spieler-Token je Account und Server, Geräte; Zustand „aktiver Server“ und „Haupt-Account“.

**Befehle**

- `!rust server` (jeder): nummerierte Liste der Server, der aktive mit „(aktiv)“; keine → „keine Server“.
- `!rust server use <Nummer>` (Admin/Moderator, Rolle über `memberRole`): aktiven Server wechseln, Antwort mit „aktiv“ und Servername; andere → „nur Admins und Moderatoren“; unbekannte Nummer → „unbekannt“.
- `!rust main @Mitglied` (Admin/Moderator): Erwähnung im Inhalt als `<@fingerprint>`; Haupt-Account setzen, wenn das Mitglied eine aktive Kopplung mit Spieler-Token für den aktiven Server hat, Antwort mit „Haupt-Account“; sonst Antwort mit „keine Kopplung“.
- `!rust status` ergänzt um Zeilen `Server: <Name>`, `Spieler: <players>/<maxPlayers>`, `Haupt-Account: <Piscord-Name>`, `verbunden seit <dauer>` – oder `Rust+: <Grund>` mit einem von: „kein Server gekoppelt“, „keine gültige Kopplung für diesen Server“, „nicht verbunden: <reason>“.

**Verbindung**

- Haupt-Account = gesetzter Haupt-Account, falls er eine aktive Kopplung mit Spieler-Token für den aktiven Server hat; sonst der am frühesten gekoppelte aktive Account mit Spieler-Token für diesen Server.
- Die App verbindet sich mit dem aktiven Server über `RustPlusRelay`, holt nach `connected` einmal `getInfo` (für `!rust status`) und verbindet nach `closed` neu mit wachsender Pause (5 s, 15 s, 60 s, dann alle 60 s); Wechsel von aktivem Server oder Haupt-Account, Ablauf/Entkoppeln des Haupt-Accounts → alte Verbindung schließen, neu auswählen.
- Server, Spieler-Token, Geräte, aktiver Server und Haupt-Account bleiben über Neustarts erhalten.

**Tests**

- Einheit mit Fakes (`RustPlusAuth` inkl. `history`, `RustPlusPush` mit auslösbaren Pushes, `RustPlusRelay` mit steuerbaren Status/Antworten), steuerbarer Uhr, echter SQLite.
- Relay-Protokoll ohne Netz: Kodieren eines `AppRequest` und Dekodieren eines `AppMessage` (u. a. `AppInfo` ohne `queuedPlayers`).
- Live (nach dem Merge, Orchestrator): Verbindung zum RustForNoobs-Server mit dem Spike-Token und dem Spieler-Token aus Facepunchs Verlauf.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0003-relay`: `src/servers.ts` (Server, Spieler-Token, Geräte, aktiver Server, Haupt-Account, Verbindung mit Wiederverbinden 5/15/60 s), `src/rustplus/relay.ts` (`FacepunchRelay`, Protobuf aus `proto/rustplus.proto` von rustplus.js, MIT-Text in `proto/LICENSE-rustplus`; Keepalive 30 s/10 s), `history` in `src/rustplus/facepunch.ts`, Migrationen `0003`/`0004`. Neue Abhängigkeiten: `protobufjs`, `ws`.
- Auslegungen: „am frühesten gekoppelt“ = Zeitpunkt der Account-Kopplung (`accounts.linked_at`); Erneuerung desselben Steam-Accounts behält Spieler-Token und Zeitpunkt, Entkoppeln und Steam-Wechsel löschen die Spieler-Token. `Server:` zeigt den Namen aus dem Pairing; scheitert `getInfo`, gilt die Verbindung als geschlossen („nicht verbunden: Server antwortet nicht“), der Backoff beginnt erst nach erfolgreichem `getInfo` neu. Broadcasts werden verworfen.
- Tests: `test/rcp-0003-relay.test.ts` (Tester, 40), `test/rcp-0003-fixrunde.test.ts`, `src/rustplus/relay.test.ts` (Protokoll ohne Netz, Keepalive gegen lokalen ws-Server), `src/rustplus/facepunch.test.ts`.
- Fix-Runde 1 (Gegenprobe): Haupt-Account-Reihenfolge. Review 1 (opus): REQUEST_CHANGES (Erneuerung löschte Spieler-Token; Keepalive, `getInfo`-Fehler, robuster Verlauf, MIT-Text, nits) → Fix-Runde 2. Review 2 (opus): APPROVE, zwei should-fix (doppeltes `onClosed`, Dateiendung des Lizenztexts) behoben.
- Auf `ship/RCP-0003`: Format, Lint, Typecheck, Build Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 188/188 grün.
- piscord-test: Migrationen beim Start ok; `!rust server` („keine Server“), `server use`/`main` mit Absage für Nutzer, Aufrufhilfe und „Server unbekannt“ für Admin, `!rust status` „Rust+: kein Server gekoppelt“.
- Live mit Spike-Token gegen RustForNoobs: `history` 26 Einträge; Relay `connecting → connected`, `getInfo` (66/150), `getTeamInfo` in 201 ms (2 Mitglieder), `getEntityInfo` für beide Smart Alarms. protobufjs lässt Felder mit Standardwert weg (z. B. `isOnline: false`) – Leser müssen fehlende Felder als Standardwert lesen.
- Offen: Pairing im Spiel und `!rust link` auf piscord-test brauchen Patricks Steam-Login (Live-Test am Morgen). nits: Ziel der laufenden Verbindung statt Neuberechnung in `statusLines`; zwei Migrationen ließen sich zusammenlegen; Port-Test für `seq`-Zuordnung/Fehlerantwort optional.
