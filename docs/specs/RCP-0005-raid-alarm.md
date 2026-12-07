---
id: RCP-0005
title: Raid-Alarm aufs Handy
status: done
type: feature
priority: 1
depends_on: [RCP-0003, RCP-0004]
created: 2026-12-06
started: 2026-12-07
finished: 2026-12-07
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

## Schnittstelle RCP-0005-alarm

**Chat-Port (`src/chat.ts`, erweitert; echte Umsetzung in `src/piscord-chat.ts`)**

- `send(channelId, content): Promise<number>` liefert jetzt die ID der gesendeten Nachricht (Piscord `message.send` → `MessageDto.id`).
- Neu: `edit(messageId: number, content: string): Promise<void>` (Piscord `message.edit`; eine Bearbeitung löst in Piscord keinen neuen Web Push aus).
- Erwähnungen im Inhalt als `<@fingerprint>`.

**Quelle der Alarme**

- Push mit `channel` `alarm` (je gekoppeltem Account): `title` = Name des Alarms, `message` = Text aus dem Spiel, `body.id` = Relay-ID des Servers, `body.name` = Servername, `body.type` = `alarm`. Servername: gespeicherter Name zur Relay-ID, sonst `body.name`.
- Im Verlauf (`RustPlusAuth.history`): Einträge mit `body.type` `alarm`, `title`/`message`, `at` (ms).
- Das Relay liefert keine Alarmtexte; Alarme kommen nur über Push und Verlauf.

**Team (Rust+ über `RustPlusRelay`)**

- `request({ getTeamInfo: {} })` → `{ teamInfo: { members: [{ steamId: string, name: string, isOnline?: boolean }] } }`; fehlendes `isOnline` heißt offline (Standardwerte fehlen in der Antwort).
- Für den aktiven, verbundenen Server über die bestehende Verbindung; für andere Server (oder ohne Verbindung) über eine kurzzeitige eigene Verbindung mit dem Haupt-Account-Kandidaten für diesen Server (gleiche Auswahl wie für den aktiven Server), danach geschlossen.
- Die Team-Abfrage wartet höchstens 5 s (Uhr der App); scheitert sie oder kommt keine Antwort, gilt das Team als unbekannt.

**Alarmnachricht**

- Ziel: Kanal mit Rolle `alarme` (`channelFor('alarme')`); ohne Kanal DM an jedes zu erwähnende Mitglied (gleicher Text).
- Zu erwähnen: aktive Kopplungen, deren SteamID im Team ist; ist das Team unbekannt: aktive Kopplungen mit Spieler-Token für diesen Server und der Account, der den Push bekam.
- Inhalt (Zeilen): `Raid-Alarm: <Alarmname> auf <Servername>`, `<Text aus dem Spiel> (<HH:MM>)`, `Team: <@fp> <@fp> …` (entfällt ohne zu Erwähnende), `Online im Spiel: <Name>, <Name>` bzw. `Online im Spiel: niemand` bzw. `Online im Spiel: unbekannt`. Uhrzeit `HH:MM` in der Zeitzone `AppOptions.timeZone` (neu, optional, Standard `Europe/Berlin`).
- Gleicher Alarm = gleiche Relay-ID und gleicher Alarmname. Weitere Auslösung desselben Alarms bis 10 s nach der letzten gezählten = Duplikat (nichts passiert). Später, aber höchstens 2 Minuten nach der letzten gezählten Auslösung → keine neue Nachricht, die bestehende wird per `edit` ergänzt um die Zeile `Ausgelöst: <n>×, zuletzt <HH:MM>` (`<n>` inkl. der ersten). Danach wieder eine neue Nachricht mit Erwähnung. Bei DM-Ziel gilt dasselbe je DM.
- Die Nachricht wird gesendet, sobald das Team bekannt oder die Abfrage gescheitert ist (höchstens 5 s nach Eingang des Pushs).

**Verpasste Alarme**

- Die App führt in `rust_state` eine Lebendmarke (letzter Zeitpunkt, zu dem sie lief), mindestens jede Minute und beim Stopp aktualisiert.
- Beim Start: Verlauf je aktiver Kopplung; Alarm-Einträge mit `at` nach der Lebendmarke, ohne Duplikate (gleicher Server, Name und Text mit höchstens 10 s Abstand), werden als **eine** Nachricht gemeldet: erste Zeile `Verpasste Alarme (Bot lief nicht):`, dann je Eintrag `<HH:MM> <Alarmname> auf <Servername>: <Text>`, höchstens 20, dann `… und <n> weitere`. Keine Erwähnung. Ziel wie oben; ohne Kanal DM an die Mitglieder, in deren Verlauf die Einträge standen.
- Ohne Lebendmarke (erster Start) wird nichts gemeldet.
- Ein Alarm-Push mit gleichem Server, Namen und Text wie ein gerade als verpasst gemeldeter Eintrag, der bis 2 Minuten nach dem Start eingeht, ist ein Duplikat.

**Befehl**

- `!rust alarm test` (Admin/Moderator, Rolle über `memberRole`): Test-Alarm für den aktiven Server mit denselben Zielen und Erwähnungen; erste Zeile `TEST – Raid-Alarm: Test auf <Servername>`, Text `Das ist ein Test, kein Angriff.`; zählt nicht als Auslösung eines echten Alarms. Antwort im Befehlskanal `Test-Alarm gesendet` (entfällt, wenn der Alarm in denselben Kanal ging). Andere Rollen → „nur Admins und Moderatoren“; ohne aktiven Server → „kein Server gekoppelt“.

**Tests**

- Einheit mit Fakes wie in RCP-0003 (Chat mit `send`-IDs und `edit`, auslösbare Pushes, Relay mit steuerbarer `getTeamInfo`-Antwort bzw. ohne Antwort, Verlauf), steuerbarer Uhr, echter SQLite.
- Integration gegen echtes Piscord (`RC_TEST_PISCORD_REPO`): `send` liefert die Nachrichten-ID, `edit` ändert den Inhalt.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0005-alarm`: `src/alarms.ts` (Alarmnachricht, Duplikate 10 s, Ergänzung per `edit` bis 2 min, DM-Ersatz, verpasste Alarme mit Lebendmarke `aliveAt` in `rust_state`, gehaltene Pushes bis zum Ende des Verlaufsimports, `!rust alarm test`), `ServerLink.team()` (aktive Verbindung oder kurzzeitige Verbindung, 5 s), `ChatPort.send` liefert die ID, `ChatPort.edit` (Piscord `message.edit`), `AppOptions.timeZone`.
- Auslegungen: Uhrzeit = Eingang des Pushs; Ergänzung ersetzt die Zeile `Ausgelöst: …`; Fremdtexte (Alarmname, Text, Servername, Spielernamen) über `safe()` begrenzt und `<@` neutralisiert; Lebendmarke erst nach der Meldung verpasster Alarme und nur nach erfolgreichem Start; scheitert die erste Zustellung, löst die nächste Auslösung eine neue Nachricht aus; ohne Ziel antwortet `!rust alarm test` mit „niemand zu erreichen“.
- Tests: `test/rcp-0005-alarm.test.ts` (Tester, 49), `test/rcp-0005-alarm-integration.test.ts` (Tester, 3, gegen echtes Piscord: `send`-ID, `edit`), `test/rcp-0005-alarm-start-race.test.ts`, `test/rcp-0005-fixrunde.test.ts` (Fix-Runden; Gegenprobe jeweils rot vor dem Fix).
- Fix-Runde 1 (Gegenprobe): Lebendmarke beim Stopp, Push-Duplikat während des Verlaufsimports. Review 1 (opus): REQUEST_CHANGES (Lebendmarke nach Fehlstart, gescheiterte Erstzustellung sperrte den Alarm, Marke vor Meldung, gehaltene Pushes, Erwähnungs-Injection, nits) → Fix-Runde 2. Review 2 (opus): APPROVE; zwei should-fix und ein nit danach behoben.
- Auf `ship/RCP-0005`: Format, Lint, Typecheck, Build Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 249/249 grün.
- piscord-test: Start ok, Lebendmarke geschrieben; `!rust alarm test` mit Absage für Nutzer, „kein Server gekoppelt“ für Admin ohne Server, `!rust alarm` mit Aufrufhilfe.
- Nicht geprüft: echter Alarm vom Smart Alarm im Spiel bis aufs Handy (braucht gekoppelten Account und Pairing im Spiel – Live-Test mit Patrick). Offen (nit): Fakes in `test/rcp-0005-alarm-start-race.test.ts` per `as never`; kein Test für Fehler beim ersten Schreiben der Lebendmarke.
