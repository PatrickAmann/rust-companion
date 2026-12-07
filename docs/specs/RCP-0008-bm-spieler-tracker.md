---
id: RCP-0008
title: Battlemetrics-Modul – Online-Spieler und Tracker
status: done
type: feature
priority: 1
depends_on: [RCP-0004]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0008: Battlemetrics-Modul – Online-Spieler und Tracker

## Nutzer

Erst BM-Modul

(Antworten auf Rückfragen, 2026-12-07:)

- BM-Token: „Habe ich / besorge ich“
- Aufteilung: „1 und 2 zusammen“ (Grundlage mit Spielerliste und Tracker in einer Spec, Raid-Alarm mit Gegnern getrennt)
- Login/Logout und Namenswechsel: „Nur getrackte Spieler“

Aus `docs/PLAN.md` (Patrick, 2026-12-04/06): „BM-Modul (Pflicht, ‚das A und O‘): Online-Spielerliste mit echten Namen und Spielzeit, Login/Logout, Namenswechsel, Tracker. Eigener API-Token (Basic-Abo), nur offizielle API.“

## Akzeptanzkriterien

**Ein- und Ausschalten**

- Das Modul ist aktiv, wenn der Betreiber einen Battlemetrics-API-Token konfiguriert (Umgebungsvariable `RC_BM_TOKEN`); ohne Token verhält sich der Bot wie bisher, BM-Befehle antworten mit „Battlemetrics ist nicht eingerichtet“.
- Der Token erscheint nie in Chat, Log oder Fehlermeldungen.
- Der Bot spricht Battlemetrics nur über die offizielle API an, nie über die Website.

**Server bei Battlemetrics zuordnen**

- Für den aktiven Rust-Server sucht der Bot den Battlemetrics-Server selbst über den Servernamen und übernimmt ihn bei genau einem exakten Namenstreffer.
- Admins und Moderatoren setzen die Zuordnung mit `!rust bm <BM-Server-ID oder BM-Server-URL>` von Hand; Antwort mit dem BM-Servernamen. Andere bekommen „nur Admins und Moderatoren“; eine unbekannte ID oder URL wird mit „unbekannt“ abgelehnt.
- `!rust bm` zeigt die Zuordnung des aktiven Servers oder, dass keine besteht und wie man sie setzt.
- Die Zuordnung gilt je Rust-Server und bleibt über Neustarts erhalten; ein Wechsel des aktiven Servers nutzt dessen Zuordnung.

**Online-Spieler**

- `!rust players` (jeder) listet die Spieler, die laut Battlemetrics gerade auf dem zugeordneten Server online sind: Name und Dauer der aktuellen Sitzung, absteigend nach Dauer, getrackte Spieler markiert. Ist die Liste länger als eine Nachricht sinnvoll fasst, endet sie mit „… n weitere“.
- Ist der Beginn einer Sitzung unbekannt (der Spieler war schon online, als der Bot ihn zuerst sah, und Battlemetrics liefert keinen Beginn), wird die Dauer als Mindestwert gekennzeichnet („mind. …“).
- Die Daten sind höchstens etwa 2 Minuten alt; der Bot fragt Battlemetrics dafür regelmäßig ab.
- `!rust status` ergänzt eine Zeile zu Battlemetrics: zugeordneter Server, Anzahl online und Alter der letzten Abfrage, oder der Grund, warum keine Daten da sind (nicht eingerichtet, kein Server zugeordnet, Token abgelehnt, Limit erreicht, nicht erreichbar).

**Tracker**

- `!rust track <Name oder Nummer aus !rust players oder BM-Spieler-ID oder BM-Spieler-URL> [<Gruppe>]` (jedes Mitglied) nimmt einen Spieler in eine Tracker-Gruppe auf (ohne Gruppe: „Allgemein“); Antwort mit Name und Gruppe. Ist ein Name nicht eindeutig, nennt der Bot die Treffer und trackt nichts.
- `!rust untrack <Name oder Nummer aus !rust tracked oder BM-Spieler-ID>` entfernt ihn; `!rust untrack <Gruppe>` mit dem Zusatz `alle` entfernt die ganze Gruppe.
- `!rust tracked` zeigt je Gruppe „x von y online“ und je Spieler: online mit Sitzungsdauer oder offline seit (soweit bekannt).
- Getrackt wird über die Battlemetrics-Spieler-ID: Ein Namenswechsel beendet das Tracking nicht.
- Für getrackte Spieler meldet der Bot im Kanal der Rolle `events` (RCP-0004):
  - Login auf dem zugeordneten Server mit Name und Gruppe,
  - Logout mit Sitzungsdauer,
  - Namenswechsel mit altem und neuem Namen.
- Für nicht getrackte Spieler gibt es keine Meldungen.
- Spieler, die beim Start des Bots oder beim ersten Abruf nach einer Zuordnung schon online sind, lösen keine Login-Meldung aus.
- Tracker-Gruppen und ihre Spieler bleiben über Neustarts erhalten.

**Fehler**

- Lehnt Battlemetrics den Token ab, ist das Limit erreicht oder ist die API nicht erreichbar, läuft der Bot weiter. Er wartet bei einem Limit so lange wie angegeben bzw. mit wachsender Pause, meldet den Zustand in `!rust status` und schreibt dazu höchstens eine Log-Zeile je Zustandswechsel.

## Nicht-Ziele

- Gegner im Raid-Alarm (eigene Spec danach).
- Login/Logout oder Namenswechsel nicht getrackter Spieler als Nachricht; Verlauf aller Logins.
- Nachmelden von Logins/Logouts, die in eine Zeit fallen, in der der Bot nicht lief.
- Tracking auf anderen Servern als dem zugeordneten; Tracking über die Steam Web API (Phase 3).
- Karten, Buttons, Live-Bearbeitung (brauchen Piscord-Specs; bis dahin Text).
- Spielzeit-Ranglisten, Streamer-Mode-Erkennung, Serverdaten aus Battlemetrics (kommen aus Rust+/A2S).
- Ein eigener Token je Mitglied.

## Notizen

- Recherche 2026-12-07 (Researcher, BM-Doku und Abo-Seite lieferten dem Werkzeug 403, daher vor allem über RustPlusPlus belegt):
  - PROVEN: Token im BM-Konto unter „Developers“ erzeugen (beginnt mit `eyJ`), Übergabe als `Authorization: Bearer <token>`; für Lesen von Servern und Spielern keine RCON- oder Organisationsrechte anhaken (rustplusplus-credentials.netlify.app/guides/battlemetrics-api-key-for-rust).
  - PROVEN: RustPlusPlus sucht den Server mit `GET /servers?filter[search]=<name>&filter[game]=rust` und nimmt nur einen exakten Namenstreffer; Online-Spieler über `GET /servers/<id>?include=player` (`included[]` mit `type: player`, `id`, `attributes.name`, `meta.metadata[]`); Login/Logout/Namenswechsel als Diff zweier Abfragen, Intervall 60 s; 429 wird dort nicht behandelt (`src/structures/Battlemetrics.js`, `src/discordEvents/ready.js`).
  - PROVEN: Namensverlauf über `GET /players/<id>?include=identifier` (Identifier `type: name`).
  - UNPROVEN, mit Token zu klären: Limits mit Basic (alte Doku: 60/min, 15/s; Header `X-Rate-Limit-*`), ob ein Sitzungsbeginn geliefert wird (`meta.metadata`, `/players/<id>/relationships/sessions`), ob die Namenssuche für RustForNoobs eindeutig trifft, ob BM dort echte Namen liefert (Website zeigt sie laut Patrick).
- Live-Prüfung auf piscord-test mit Patricks Token in `/etc/rust-companion/test.env` (nur lesen, nie ausgeben).

## Live-Befunde (2026-12-07, mit Patricks Token)

Abfrage auf piscord-test mit Basic-Token gegen RustForNoobs, ausgegeben wurden nur Statuscodes, Header und Datenformen:

- Limit: `X-Rate-Limit-Limit: 300`, `X-Rate-Limit-Remaining` je Antwort.
- Ungültiger Token → 401 `{"errors":[{"status":401,"title":"Unauthorized",…}]}`. Ungültige Server-ID → 400 `Invalid Server ID`.
- `GET /servers?filter[search]=<name>&filter[game]=rust`: Für „RustForNoobs.com | Solo/Duo | Monthly EU“ gibt es genau einen exakten Treffer, ID `32425690`, dazu 9 ähnliche Server des Netzwerks.
- `GET /servers/<id>?include=player` liefert `included[]` mit `type: player`, `id`, `attributes.{name, private, positiveMatch, createdAt, updatedAt}` und `meta.metadata` (nur Key `firstTime`). Echte Namen kommen an (48 Spieler).
- Bei 6 von 6 geprüften Spielern ist `attributes.updatedAt` gleich `start` der laufenden Sitzung (`/players/<id>/relationships/sessions`, `stop: null`). Damit ist der Sitzungsbeginn bekannt.
- `GET /players/<id>?include=server` liefert je Server `meta.{online, lastSeen, firstSeen, timePlayed}`. `include=identifier` liefert mit Basic keine Identifier, also weder Namensverlauf noch SteamID. `GET /sessions?filter[servers]=…` antwortet mit 403.

## Schnittstelle RCP-0008-bm

**Konfiguration:** `loadConfig` liest zusätzlich `RC_BM_TOKEN` (optional, getrimmt; leer bedeutet nicht gesetzt) und liefert es als `Config.bmToken?: string`. `main.ts` erzeugt die echte Umsetzung nur mit Token, übergibt sie als `AppOptions.bm` und ruft `app.bmPoll()` sofort nach dem Start und danach alle 60 s auf. Fehler protokolliert es mit `log('bm', …)` ohne Token.

**Port (`src/battlemetrics/ports.ts`, echte Umsetzung `src/battlemetrics/api.ts`, im Test ein Fake)**

```ts
export class BattlemetricsError extends Error {
  constructor(readonly code: 'UNAUTHORIZED' | 'RATE_LIMITED' | 'NOT_FOUND' | 'UNAVAILABLE', message: string, readonly retryAfterMs?: number);
}
export interface BmServer { id: string; name: string; players: number; maxPlayers: number }
export interface BmOnlinePlayer { id: string; name: string; /** ms seit Epoche, null = unbekannt */ sessionStart: number | null }
export interface BmPlayerStatus { id: string; name: string; online: boolean; /** ms, null = unbekannt */ lastSeen: number | null }
export interface Battlemetrics {
  searchServers(name: string): Promise<BmServer[]>;
  server(id: string): Promise<{ server: BmServer; players: BmOnlinePlayer[] }>;
  /** Status des Spielers auf diesem Server (nicht dort gesehen → online false, lastSeen null) */
  player(id: string, serverId: string): Promise<BmPlayerStatus>;
}
```

Echte Umsetzung: `new BattlemetricsApi(token, fetchImpl = fetch)` gegen `https://api.battlemetrics.com`, Header `Authorization: Bearer <token>`, `Accept: application/json`, Abbruch nach 15 s.
- `searchServers`: `GET /servers?filter[search]=…&filter[game]=rust&page[size]=10`.
- `server`: `GET /servers/<id>?include=player`. `sessionStart` ist `Date.parse(attributes.updatedAt)`, bei ungültigem Wert `null`.
- `player`: `GET /players/<id>?include=server&fields[server]=name`. `name` kommt aus `data.attributes.name`, `online` und `lastSeen` aus dem `included`-Server mit dieser ID.
- Fehler:
  - 401 und 403 → `UNAUTHORIZED`;
  - 429 → `RATE_LIMITED` mit `retryAfterMs` aus `Retry-After` in Sekunden, sonst 60 s;
  - 400 und 404 → `NOT_FOUND`;
  - alles andere, Netzwerkfehler und Abbruch → `UNAVAILABLE`.
  - Die Fehlertexte enthalten nie den Token.
- `parseBmServerRef(input)` (exportiert): erkennt eine nackte Ziffernfolge oder eine URL `https://www.battlemetrics.com/servers/rust/<id>` (mit oder ohne `www.`, Pfad dahinter erlaubt). Ergebnis ist die ID oder `null`. `parseBmPlayerRef(input)` macht dasselbe für `…/players/<id>`.

**App**

- `AppOptions.bm?: Battlemetrics`. `App.bmPoll(): Promise<void>` holt einmal die Daten. Ohne `bm` oder ohne aktiven Server tut es nichts. Sonst:
  - Fehlt die Zuordnung, sucht es per `searchServers(<Servername aus dem Pairing>)` und übernimmt den Server bei genau einem Treffer mit exakt gleichem Namen. Ohne Treffer bleibt der Server unzugeordnet, eine neue Suche gibt es frühestens nach 10 min.
  - Danach ruft es `server(<BM-ID>)` auf.
  - Bei `RATE_LIMITED` setzen alle Abrufe bis `retryAfterMs` aus. Bei `UNAVAILABLE` wird die Pause verdoppelt: 1, 2, 4 … bis höchstens 15 min.
  - Je Zustandswechsel schreibt es höchstens eine Log-Zeile.
- Die Uhr kommt aus `opts.now`. Tests rufen `bmPoll()` direkt auf.
- Neue Tabellen mit Migration (`pnpm db:generate`):
  - Zuordnung Relay-ID → BM-Server-ID und Name;
  - Tracker: BM-Spieler-ID, Gruppe, letzter bekannter Name, `lastSeen`.
- Befehle, auf Deutsch. Die Antwort geht in den Kanal des Befehls.
  - `!rust bm`:
    - ohne Modul: „Battlemetrics ist nicht eingerichtet“;
    - ohne aktiven Server: „kein Server gekoppelt“;
    - mit Zuordnung: Zeile mit „Battlemetrics:“, BM-Name und ID;
    - ohne Zuordnung: Antwort mit „keine Zuordnung“ und dem Hinweis auf `!rust bm <BM-Server-ID oder URL>`.
  - `!rust bm <ref>` (Admin oder Moderator über `memberRole`):
    - Prüft mit `server(id)`; bei Erfolg Antwort mit „zugeordnet“ und BM-Name, danach sofort `bmPoll`.
    - Andere Rollen: „nur Admins und Moderatoren“. Ungültige Referenz oder `NOT_FOUND`: „unbekannt“.
  - `!rust players`:
    - ohne Daten: „noch keine Daten“ bzw. der Grund aus der Status-Zeile;
    - sonst Kopfzeile `Online (Battlemetrics): <n> auf <BM-Name>`, danach Zeilen `<nr>. <name> – <dauer>`, absteigend nach Dauer;
    - Dauer per `formatDuration`; ist `sessionStart` null, „mind. <dauer>“ seit dem ersten Sehen;
    - getrackte Spieler bekommen ` (getrackt: <Gruppe>)`;
    - höchstens 40 Zeilen, dann `… <n> weitere`.
    - Die Nummern beziehen sich auf diese Reihenfolge beim letzten Abruf.
  - `!rust track <ref> [<Gruppe>]` (jedes Mitglied):
    - `<ref>` ist eine Nummer aus `!rust players`, eine BM-Spieler-ID bzw. -URL (Name über `player(id, serverId)`) oder ein Name unter den Online-Spielern: zuerst gleich ohne Groß/Klein, sonst eindeutiger Teilstring.
    - Gruppe Standard `Allgemein`, Groß/Klein egal, gespeichert wie zuerst geschrieben.
    - Antwort mit „getrackt“, Name und Gruppe. Mehrdeutig: „mehrdeutig“ und bis zu 5 Treffer. Kein Treffer: „nicht gefunden“. Schon in dieser Gruppe: „schon getrackt“.
  - `!rust untrack <ref>`:
    - `<ref>` ist eine Nummer aus `!rust tracked`, eine BM-ID oder ein Name unter den Getrackten. Antwort „nicht mehr getrackt: <name>“.
    - `!rust untrack <Gruppe> alle`: „Gruppe <g> entfernt (<n> Spieler)“.
    - Unbekannt: „nicht gefunden“.
  - `!rust tracked`:
    - Je Gruppe `Tracker „<g>“: <x> von <y> online`, dann nummerierte Zeilen `<nr>. <name> – online seit <dauer>` oder `offline seit <dauer>`; ohne bekanntes `lastSeen` nur `offline`.
    - Keine Tracker: „keine Spieler getrackt“.
- Meldungen im Kanal `channelFor('events')`, ohne Kanal nur eine Log-Zeile:
  - `Login: <name> (<Gruppe>)`
  - `Logout: <name> (<Gruppe>) nach <dauer>`
  - `Namenswechsel: <alt> → <neu> (<Gruppe>)`
  - Ist ein Spieler in mehreren Gruppen, gibt es eine Meldung mit allen Gruppen, kommagetrennt.
  - Login und Logout ergeben sich aus dem Vergleich zweier erfolgreicher Abrufe. Der erste erfolgreiche Abruf nach Start oder neuer Zuordnung meldet keine Logins.
  - Ein Namenswechsel ist ein abweichender Name zur gespeicherten BM-ID; er wird auch beim ersten Abruf gemeldet.
  - Logout setzt `lastSeen`.
- Alle Namen aus Battlemetrics laufen vor der Ausgabe durch `printable` (höchstens 64 Zeichen), und `<@` wird wie in `alarms.ts` neutralisiert.
- `!rust status` ergänzt eine Zeile:
  - mit Daten: `Battlemetrics: <BM-Name>, <n> online, Stand vor <dauer>`;
  - sonst: `Battlemetrics: <Grund>` mit einem von „nicht eingerichtet“, „kein Server zugeordnet“, „Token abgelehnt“, „Limit erreicht“, „nicht erreichbar“, „noch keine Daten“.
- Ist der letzte erfolgreiche Abruf älter als 5 min, zeigen `!rust players` und `!rust tracked` die vorhandenen Daten weiter, mit einer zusätzlichen Zeile `Stand vor <dauer>`. Meldungen entstehen nur aus erfolgreichen Abrufen.

**Klarstellungen (2026-12-07, nach Rückfragen des Testers)**

- `!rust tracked` nummeriert fortlaufend über alle Gruppen, in der Reihenfolge der Ausgabe. Gruppen erscheinen in der Reihenfolge ihres Anlegens, Spieler innerhalb einer Gruppe in der Reihenfolge ihres Hinzufügens. Diese Nummern nutzt `!rust untrack <Nummer>`.
- `!rust untrack <ref>` entfernt den Spieler aus allen Gruppen. `!rust untrack <ref> <Gruppe>` entfernt ihn nur aus dieser Gruppe. Antwort jeweils „nicht mehr getrackt: <name>“, im zweiten Fall mit dem Gruppennamen.
- Sortierung in `!rust players`: nach Dauer, bei `sessionStart` null nach der Zeit seit dem ersten Sehen.
- Die Logout-Dauer ist die Zeit vom Sitzungsbeginn bis zum Abruf, der den Logout feststellt. Ist der Beginn unbekannt, zählt die Zeit seit dem ersten Sehen.
- Log-Zeile ohne Events-Kanal: `bm: <Meldungstext> (kein Events-Kanal)`.
- `!rust track <BM-ID oder URL>`: liefert `player()` `NOT_FOUND`, lautet die Antwort „nicht gefunden“. Bei anderen Fehlern kommt der Grund aus der Status-Zeile.
- Nach dem Review (2026-12-07):
  - Bei `!rust track` sind reine Ziffern unter 100000 immer Listennummern. Passt die Nummer nicht in die Liste oder gibt es noch keine, lautet die Antwort „nicht gefunden“, ohne Anfrage. Ab 100000 gilt die Zahl als BM-Spieler-ID. Kleinere BM-IDs gehen nur per URL.
  - Namen und Gruppen mit Leerzeichen stehen in `"…"`, z. B. `!rust track "Name mit Leerzeichen" "Raid Team"` oder `!rust untrack "Raid Team" alle`.
  - Während einer Limit-Pause lösen auch Befehle keine Anfrage aus. Die Antwort lautet dann „Battlemetrics: Limit erreicht“. Eine manuelle Zuordnung hebt die Pause nicht auf.
  - „offline seit“ zählt höchstens ab dem letzten erfolgreichen Abruf, bei dem der Spieler online war, auch über Neustarts hinweg.
  - Liefert Battlemetrics für den zugeordneten Server `NOT_FOUND`, lautet der Grund „zugeordneter Server unbekannt“, mit Hinweis auf `!rust bm <id>`.
- Live-Prüfung (2026-12-07): Ein Aus- und Wiedereinloggen zwischen zwei Abrufen sieht der Bot nicht als Lücke. Battlemetrics beginnt dabei aber eine neue Sitzung, der Sitzungsbeginn springt nach vorn. Ist ein getrackter Spieler in beiden Abrufen online und liegt der neue Sitzungsbeginn mehr als 1 min nach dem alten, meldet der Bot `Logout: <name> (<Gruppe>) nach <dauer der alten Sitzung>` und danach `Login: <name> (<Gruppe>)`.
- Tracker gelten für die BM-Spieler-ID, unabhängig vom Server. Ausgewertet werden sie immer gegen den BM-Server des aktiven Rust-Servers. `!rust unlink` ändert an den Trackern nichts.

**Tests**

- Einheit mit Fake-`Battlemetrics` (steuerbare Antworten und Fehler), steuerbarer Uhr, echter SQLite und Fake-Chat wie in `test/rcp-0005-alarm.test.ts`.
- `api.ts` mit ersetztem `fetch`, Antworten im Format der Live-Befunde (Server-Suche, `include=player`, Spieler mit `included`-Servern, 401/429/400, Abbruch).
- Live (Orchestrator, nach dem Merge): auf piscord-test mit Patricks Token `!rust bm`, `!rust players`, `!rust track`, `!rust tracked` und eine Login/Logout-Meldung.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0008-bm`:
  - `src/battlemetrics/ports.ts`, `src/battlemetrics/api.ts`, `src/bm.ts`;
  - Änderungen in `src/app.ts`, `src/config.ts` (`RC_BM_TOKEN`), `src/main.ts` (Abruf beim Start und alle 60 s);
  - Tabellen `bm_servers`, `bm_tracked` (Migration `0005`);
  - `neutral()` in `src/rustplus/ports.ts` gemeinsam mit `alarms.ts`.
- Tests:
  - Tester: `test/rcp-0008-bm.test.ts`, `test/rcp-0008-bm-api.test.ts`. Zwei Durchgänge plus Korrekturrunde; vier Tests nahmen eine falsche Listennummer an und wurden laut Review korrigiert.
  - Implementierer: `test/rcp-0008-impl-bm.test.ts`.
  - Gegenproben der Fix-Runden waren auf dem alten Stand rot: 10, 4 und 1 Test(s).
- Review (opus):
  - Runde 1: REQUEST_CHANGES (Limit-Pause bei Befehlen, lastSeen nach Neustart, Listennummer vs. BM-ID, ungültige Antworten, Duplikat `safe`, nits).
  - Runde 2: APPROVE mit vier should-fix (Auffangnetz für eigene Fehler, NOT_FOUND aus der Suche, Race bei der Pause, `settled`-Test). Alle umgesetzt.
- Auf `ship/RCP-0008`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 419/419 grün.
- Live auf piscord-test (Patricks Token, Tarball aus `ship/RCP-0008` per `install.sh`):
  - Automatische Zuordnung an RustForNoobs (BM 32425690).
  - `!rust status`, `!rust bm`, `!rust players` (52 Spieler mit echten Namen und Sitzungsdauer).
  - `!rust track` per Name, Nummer, Anführungszeichen; „schon getrackt“ und „mehrdeutig“ kommen korrekt.
  - `!rust tracked`, `!rust untrack <Gruppe> alle`.
  - Relog von .psY → `Logout: .psY (Team) nach 14 min` und `Login: .psY (Team)` in `#rust-events`.
- Live-Befund, behoben:
  - Ein Relog innerhalb eines Abruf-Intervalls wurde nicht gemeldet.
  - Jetzt löst ein Sprung des Sitzungsbeginns um mehr als 1 min eine Logout- und eine Login-Meldung aus (Klarstellung, Test).
  - Live lief beim zweiten Versuch der Weg über die Lücke zwischen zwei Abrufen; den Sprung-Weg prüfen nur die Tests.
- Offen:
  - Gruppenreihenfolge richtet sich nach dem ältesten verbleibenden Mitglied, nicht streng nach dem Anlegen (in `CLAUDE.md` vermerkt).
  - Sitzungsbeginn = `updatedAt` nur in 6 Stichproben belegt.
  - Version bleibt 0.1.0, ein Release für RCP-0008 steht aus.

