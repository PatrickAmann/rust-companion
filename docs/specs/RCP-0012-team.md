---
id: RCP-0012
title: Team – Live-Karte und Ereignisse
status: done
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0012: Team – Live-Karte und Ereignisse

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `info` hält der Bot eine Karte „Team“ aktuell.
  - Je Teammitglied steht dort der Name, Leader-Markierung, online oder offline mit „seit <Uhrzeit>“, lebt oder tot, und ob der Account im Bot gekoppelt ist.
  - Die Karte wird bei jeder Teamänderung aus dem Spiel aktualisiert, sonst mindestens alle 5 Minuten.
  - Für Neustart und Kanalwechsel gelten dieselben Regeln wie bei der Server-Karte (RCP-0011).
- Im Kanal der Rolle `team` meldet der Bot Ereignisse des Teams als kurze Textnachricht mit Uhrzeit:
  - online, offline (mit Sitzungsdauer, soweit bekannt);
  - Tod mit Planquadrat der letzten bekannten Position, Respawn;
  - Leader-Wechsel;
  - Beitritt und Austritt eines Mitglieds;
  - Namenswechsel.
- Beim ersten Stand nach Start oder Serverwechsel meldet der Bot nichts, er übernimmt den Stand nur.
- Das Planquadrat entspricht dem der Karte im Spiel (Buchstabe und Zahl, z. B. „K14“).
- Ohne Kanal `team` gibt es keine Ereignismeldungen; die Karte entfällt ohne Kanal `info`.

## Nicht-Ziele

- Killer aus dem Todes-Push.
- Teamchat (eigene Spec).
- Nachmelden von Ereignissen aus der Zeit, in der der Bot nicht lief, auch nicht aus Facepunchs Verlauf.
- Teamführung übergeben (`promoteToLeader`).

## Notizen

- Rust+ `getTeamInfo` liefert `leaderSteamId` und je Mitglied `steamId`, `name`, `x`, `y`, `isOnline`, `spawnTime`, `isAlive`, `deathTime`. Ändert sich das Team, kommt die Nachricht `teamChanged` mit dem neuen `AppTeamInfo` (`proto/rustplus.proto`).
- Das Planquadrat wird aus `x`, `y` und `mapSize` (`getInfo`) berechnet. Die genaue Rasterformel prüft der Orchestrator live gegen die Karte im Spiel. Code von RustPlusPlus wird nicht übernommen.

## Schnittstelle RCP-0012-team

**Rust+ (`src/servers.ts`)**

- `createServerLink` bekommt die Option `onBroadcast?: (b: Record<string, unknown>) => void`. Sie wird für jede Broadcast-Nachricht der Verbindung zum aktiven Server aufgerufen (z. B. `{ teamChanged: { playerId, teamInfo } }`), nicht für die Kurzzeitverbindungen von `team()` und nicht für Nachrichten einer schon ersetzten Verbindung.
- Die Relay-Dekodierung lässt Standardwerte weg (`defaults: false`): Ein fehlendes `isOnline`/`isAlive` bedeutet `false`, ein fehlendes `x`, `y`, `spawnTime`, `deathTime` oder `leaderSteamId` bedeutet `0`. SteamIDs kommen als Strings.

**Team (`src/team.ts`, neu)**

- `App.teamTick(): Promise<void>`. `main.ts` ruft es nach dem Start und danach alle 15 s auf. Die App ruft es außerdem nach `connected` (wie `infoTick`) und nach jedem Wechsel des aktiven Servers. Ticks und Broadcasts werden nacheinander verarbeitet.
- Ein Tick ohne aktiven Server tut nichts. Ist der Server verbunden, holt der Tick `servers.request({ getTeamInfo: {} })` → `{ teamInfo: {...} }` und verarbeitet den Stand.
- Ein Broadcast `teamChanged` mit `teamInfo` wird verarbeitet wie die Antwort eines Ticks, ohne eigene Anfrage.
- Der erste Stand nach dem Start und nach einem Wechsel des aktiven Servers wird nur übernommen, ohne Meldung. Der Stand liegt nur im Speicher.
- Exportiert: `gridLabel(x: number, y: number, mapSize: number): string | undefined`.
  - Zellenzahl `n = floor(mapSize / 146.3)`, Zellengröße `mapSize / n`.
  - Spalte `floor(x / Zellengröße)` als Buchstaben: A … Z, danach AA, AB …
  - Zeile `floor((mapSize − y) / Zellengröße)`, oben 0.
  - Liegt `x` oder `y` außerhalb von `[0, mapSize)` oder ist `n < 1`: `undefined`.
  - Beispiel `mapSize` 3750 (n = 25, Zelle 150 m): `x` 1650, `y` 1650 → „L14“.
- `mapSize` holt das Modul über `servers.request({ getInfo: {} })` und merkt es je Server. Schlägt das fehl, gilt die Position als unbekannt.

**Ereignisse im Kanal `team`** (`app.channelFor('team')`; ohne Kanal keine Meldungen)

- Je verarbeitetem Stand mit Änderungen geht eine Textnachricht mit einer Zeile je Ereignis. `HH:MM` ist `now()` in `AppOptions.timeZone`. Namen laufen durch `neutral(name, 50)`.
  - Beitritt (neue SteamID): `HH:MM <Name> ist dem Team beigetreten`
  - Austritt (SteamID fehlt): `HH:MM <Name> hat das Team verlassen`
  - Danach je Mitglied in der Reihenfolge von `members` (ohne gerade beigetretene):
    - Namenswechsel: `HH:MM <alt> heißt jetzt <neu>`
    - `isOnline` false → true: `HH:MM <Name> ist online`
    - `isOnline` true → false: `HH:MM <Name> ist offline (war <dauer> online)`. Ohne bekannten Beginn (er ist bekannt, wenn der Bot den Wechsel auf online gesehen hat): `HH:MM <Name> ist offline`.
    - Tod (`isAlive` true → false, oder `deathTime` größer als im vorigen Stand): `HH:MM <Name> ist gestorben (<Planquadrat>)`. Ohne Planquadrat: `HH:MM <Name> ist gestorben (Position unbekannt)`.
      - Position: `x`/`y` aus dem neuen Stand. Sind beide 0, oder lebt das Mitglied im neuen Stand schon wieder, gilt die Position aus dem vorigen Stand.
    - Respawn (`isAlive` false → true, oder `spawnTime` größer als im vorigen Stand bei `isAlive` true): `HH:MM <Name> ist respawnt`. Bei Tod und Respawn zwischen zwei Ständen stehen beide Zeilen da, Tod zuerst.
  - Zuletzt Leader-Wechsel (`leaderSteamId` geändert, neuer Leader im Team): `HH:MM <Name> ist jetzt Teamleader`.
- Fehler beim Senden werden protokolliert (`team`), der Stand gilt trotzdem als übernommen.

**Karte „Team“ im Kanal `info`** (`app.channelFor('info')`; ohne Kanal keine Karte)

- Eigene Nachricht neben der Server-Karte. Gemerkt in `rust_state`, Schlüssel `teamMessage`, JSON `{ channelId, messageId, relayId, cards }`. Neu senden, Bearbeiten und Fehler genau wie bei `infoMessage` (RCP-0011, Klarstellungen).
- Die Karte wird gesendet bzw. bearbeitet,
  - wenn sich ihr Inhalt außer der Fußzeile ändert (Stand, Kopplung, Verbindung),
  - wenn noch keine Nachricht gemerkt ist bzw. sie neu gesendet werden muss,
  - sonst spätestens 5 min nach der letzten Bearbeitung (beim nächsten Tick).
- **Mit Karten**, eine Karte:
  - `title`: `Team: <online> von <anzahl> online`; ohne Stand `Team`.
  - Je Mitglied in der Reihenfolge von `members` ein Feld:
    - `name`: `<Name>`, beim Leader `<Name> (Leader)`.
    - `value`: `online seit HH:MM` bzw. `offline seit HH:MM`, ohne bekannten Wechselzeitpunkt nur `online` bzw. `offline`; dann ` · lebt` bzw. ` · tot`; dann ` · gekoppelt` bzw. ` · nicht gekoppelt`.
    - „gekoppelt“: In `accounts` gibt es eine Zeile mit dieser `steamId` und `status` `active`.
  - `footer`: `Aktualisiert HH:MM`. Ohne Verbindung `Letzter Stand HH:MM` (Zeit des gezeigten Stands) bzw. `Letzter Stand: keiner`, dazu ein Feld `Rust+` mit dem Grund aus `statusLines()` und `tone: 'warning'`, sonst `tone: 'info'`.
  - Nach einem Wechsel des aktiven Servers gilt der Stand des alten Servers nicht mehr.
- **Ohne Karten:** derselbe Inhalt als Text, erste Zeile der Titel, danach je Feld `<Name>: <Wert>`, zuletzt die Fußzeile.

**Klarstellungen nach dem Review (2026-12-07)**

- Eine Position (0, 0) gilt als unbekannt, im neuen wie im vorigen Stand. Ist auch die vorige Position (0, 0), lautet die Zeile `(Position unbekannt)`.
- Ein Wechsel des aktiven Servers verwirft den gemerkten Stand, auch beim Zurückwechseln (A → B → A): Der erste Stand danach wird ohne Meldung übernommen, und die Karte zeigt bis dahin keinen Stand des alten Servers.
- Ein Broadcast gehört zu dem Server, der beim Eintreffen aktiv war. Ist bei seiner Verarbeitung ein anderer Server aktiv, wird er verworfen.
- `mapSize` gilt je Verbindung: Nach jeder neuen Verbindung wird sie bei Bedarf neu geholt (Wipe mit anderer Kartengröße).

**Tests**

- Einheit mit Fake-Relay (Antworten auf `getTeamInfo`/`getInfo`, Broadcasts `teamChanged`), Fake-Chat mit und ohne `cards`, steuerbarer Uhr, echter SQLite. Abzudecken:
  - Karte und Text, Leader, gekoppelt und nicht gekoppelt, „seit“ bekannt und unbekannt;
  - Bearbeiten bei Änderung, sonst erst nach 5 min; Neustart mit gemerkter Nachricht; Kanalwechsel; gelöschte Nachricht;
  - ohne Verbindung;
  - jedes Ereignis einzeln, mehrere in einem Stand, Tod und Respawn zwischen zwei Ständen;
  - erster Stand ohne Meldung, auch nach Serverwechsel;
  - Broadcast `teamChanged` ohne Tick;
  - fehlende Standardwerte (`isOnline`/`isAlive` fehlen);
  - ohne Kanal `team` bzw. `info`;
  - `gridLabel` mit Rändern und Spalten über Z;
  - Neutralisierung der Namen.
- Live (Orchestrator): Karte im Kanal `info` und Ereignisse im Kanal `team` auf piscord-test; Planquadrat gegen die Karte im Spiel prüfen.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0012-team`:
  - `src/team.ts` (neu): Teamstand, Ereignisse im Kanal `team`, Karte „Team“ im Kanal `info`, `gridLabel`.
  - `src/servers.ts`: Option `onBroadcast`.
  - `src/app.ts`: `App.teamTick`, Aufrufe nach `connected` und `!rust server use`, `Team.connected()` (Kartengröße neu holen), `Team.switched()` (Serverwechsel sofort erfassen).
  - `src/main.ts`: Takt 15 s.
- Tests:
  - Tester: `test/rcp-0012-team.test.ts` (58).
  - Implementierer: `test/rcp-0011-info.test.ts` (Fake-Chat ignoriert die Team-Karte im selben Kanal) und `test/rcp-0005-alarm.test.ts` (Zählung der `getTeamInfo`-Anfragen relativ) angepasst; laut Review legitim.
  - Der Tester sah im Worktree zuerst die Schnittstelle nicht (Worktree auf dem gepushten Stand) und hat nachgezogen.
- Review (opus):
  - Runde 1: REQUEST_CHANGES. Die 24 roten Tests lagen an fünf Testfehlern (Filter der Karte, Handshake-`getInfo`, Position bei Tod und Respawn, Testdaten, Edits der Server-Karte). Echte Fehler: Zurückwechseln A → B → A meldete Ereignisse nach; ein wartender Broadcast landete beim neuen Server. Dazu (0, 0) als Position und `mapSize` über Wipes. Klarstellungen in der Spec.
  - Gegenprobe: alle vier neuen Klarstellungs-Tests rot auf dem Stand vor dem Fix.
  - Runde 2: APPROVE. Der should-fix (Serverwechsel synchron erfassen) ist umgesetzt, Zwischenprüfung grün.
  - Offen (nit): `mapSize` als einzelner Wert statt Map je Server.
- Auf `ship/RCP-0012`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 691/691 grün.
- Live auf piscord-test (Text, Piscord ohne `cards`):
  - Karte in `#rust-info`: `Team: 1 von 2 online`, `.psY: online seit 17:29 · lebt · gekoppelt`, Leader markiert.
  - Ereignis in `#rust-team`: `17:29 .psY ist online`.
  - Tod: `17:34 .psY ist gestorben (O15)`, im Spiel O15 – Rasterformel bestätigt (ein Messpunkt).
  - Noch nicht live: Respawn, Leader-Wechsel, Beitritt/Austritt.
