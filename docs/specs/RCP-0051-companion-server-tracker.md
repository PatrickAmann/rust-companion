---
id: RCP-0051
title: Companion-Server, erster Schritt: Tracker rund um die Uhr, die App liest vom Server
status: done
started: 2026-12-12
type: feature
priority: 1
depends_on: [RCP-0041, RCP-0046]
created: 2026-12-12
---

# RCP-0051: Companion-Server, erster Schritt: Tracker rund um die Uhr, die App liest vom Server

Diese Spec ändert den Bot. Patrick hat die vier Punkte unter „Entschieden“ am 2026-12-12 beantwortet.

## Nutzer

Patrick (2026-12-11): „Wo läuft das Tracking? Im Client oder auf dem Server? Damit die Spieler auch getrackt werden, wenn mein Client nicht läuft.“ Die Desktop-App zeichnet den Verlauf getrackter Spieler nur auf, solange sie läuft (`bm_observed`, RCP-0041). Entscheidung von Patrick: Weg über den Companion-Server. 2026-12-12: „Weiter mit dem Companion-Server“.

Was schon entschieden ist (`docs/PLAN.md`, Phase 4): Der Companion-Server ist der heutige Bot mit einer eigenen API (HTTPS/WSS hinter einem Reverse-Proxy), Piscord darin nur ein Ausgabekanal. Keine Rollen. Identität per Steam-Login (OpenID), Zugang = Team im Spiel, Einrichtungscode beim ersten Start, Geräte-Token bis Widerruf.

## Ziel dieses Schritts

Der kleinste Schritt, der Patricks Frage beantwortet: **Der Server zeichnet den Verlauf der getrackten Spieler rund um die Uhr auf, und die Ansicht „Spieler & Tracker“ der App zeigt diesen Verlauf.** Alles andere am Companion-Server (geteilte Marker, Alarmverlauf, Geräte, Steam-Login) folgt in eigenen Specs.

## Akzeptanzkriterien

### A. Server zeichnet auf

- Der Bot schreibt bei jedem erfolgreichen Battlemetrics-Abruf (`app.bmPoll()`, alle 60 s) für jeden getrackten Spieler den Verlauf nach `bm_observed`: dieselben Regeln wie in der App (Abschnitte online/offline, eine Lücke über 5 min unterbricht, 90 Tage Aufbewahrung). Die Logik zieht dafür aus `apps/desktop/src/main/tracker.ts` in den Kern (`packages/core/src/bmhistory.ts`), App und Bot nutzen dieselbe Fassung. Die Tabelle gibt es schon, keine Migration.
- Am Verhalten der Piscord-Befehle und -Meldungen ändert sich nichts (`!rust track`, `!rust tracked`, Login/Logout im Kanal `events`).

### B. API des Servers

- Nur mit `RC_API_LISTEN=<host>:<port>` (Standard: aus, dann lauscht der Bot wie heute auf nichts). Gedacht ist `127.0.0.1:<port>` hinter dem Reverse-Proxy des Hosts, der TLS macht. `node:http`, keine neue Abhängigkeit.
- Endpunkte (JSON):
  - `GET /api/v1/info`: Version, Name des aktiven Servers, ob das Battlemetrics-Modul läuft und ob dem aktiven Server ein BM-Server zugeordnet ist.
  - `GET /api/v1/tracker`: getrackte Spieler (BM-Spieler-ID, Name, Gruppe, online/offline, letzter Wechsel), Gruppen in der Reihenfolge von `!rust tracked`, Stand und Alter des letzten Abrufs, Grund, wenn es keinen aktuellen Stand gibt.
  - `GET /api/v1/tracker/<bmPlayerId>/history?from=<ms>`: Abschnitte aus `bm_observed` für den zugeordneten BM-Server.
  - `POST /api/v1/tracker` mit `{ "ref": "<BM-ID, BM-Adresse oder Name>", "group": "<Gruppe, optional>" }`: wie `!rust track <ref> [<Gruppe>]`, dieselben Regeln und Antworten des Kerns (nicht gefunden, mehrdeutig, schon getrackt). Eine reine Zahl ist hier immer eine BM-Spieler-ID (keine Listennummern wie im Chat).
  - `DELETE /api/v1/tracker/<bmPlayerId>`: wie `!rust untrack`.
  - `PATCH /api/v1/tracker/<bmPlayerId>` mit `{ "group": "<Gruppe oder leer>" }`: Gruppe ändern.
- Schreibende Anfragen: nur `Content-Type: application/json`, Rumpf höchstens 4 KiB, Namen und Gruppen durch dieselbe Prüfung wie im Chat (`printable`, Längen des Kerns). Jede Änderung steht mit dem Namen des Geräte-Tokens im Log des Servers (ohne Token). Die Trackerliste ist dieselbe wie in Piscord: was die App ändert, zeigt `!rust tracked`, und umgekehrt.
- Jede Anfrage trägt `Authorization: Bearer <Geräte-Token>`. Ohne oder mit falschem Token: 401, ohne Unterschied in Text und Zeit (Vergleich in konstanter Zeit). Grenzen: Anfragen je Token und je Adresse, Größe der Antwort, keine Weiterleitungen, kein CORS (die App fragt aus dem Hauptprozess).
- Der Server gibt nie heraus: Rust+-Token, Spieler-Token, Push-Zugangsdaten, den Battlemetrics-Token, SteamIDs.

### C. Zugang (erste Stufe)

- `node dist/main.js token add <Name>` (auf dem Host, gegen den Datenordner) legt ein Geräte-Token an und zeigt es **einmal**; gespeichert wird nur sein Hash (Tabelle `api_tokens`: Name, Hash, angelegt, zuletzt benutzt, widerrufen). `token list`, `token revoke <Name>`.
- Der Steam-Login, „Zugang = Team im Spiel“ und der Einrichtungscode aus `docs/PLAN.md` kommen in einer eigenen Spec; das Geräte-Token bleibt dabei das, womit die App anfragt.

### D. App liest vom Server

- Einstellungen, neuer Abschnitt „Companion-Server“: Adresse (`https://…`) und Geräte-Token hinterlegen, prüfen (eine Anfrage an `/info`), entfernen. Das Token ist ein Geheimnis wie der Battlemetrics-Token (`rust_state` `desktopServerToken`, nie im Log, nie über die Brücke, Löschen mit `secureDelete`).
- Nur `https://`; Ausnahme `http://127.0.0.1`/`localhost` für Tests. Keine Weiterleitungen, 10 s Frist.
- Ansicht „Spieler & Tracker“ mit hinterlegtem Server: **es gilt die Liste des Servers** (eine Liste fürs Team). Liste, Zustand und Verlauf kommen vom Server (Abruf alle 60 s, beim Öffnen und nach jeder eigenen Änderung), gekennzeichnet „vom Companion-Server“. Tracken, Entfernen und Gruppe ändern gehen an den Server. Die lokale Liste der App und ihr eigener Verlauf bleiben gespeichert, werden aber nicht gezeigt, und die App stellt ihre eigenen Battlemetrics-Abrufe ein, solange ein Server hinterlegt ist.
- „Spieler hinzufügen“ mit Server: BM-ID, BM-Adresse oder Name gehen als `ref` an den Server. Eine SteamID löst die App wie in RCP-0046/0047 selbst zu einer BM-Spieler-ID auf (dafür braucht sie weiter den eigenen Battlemetrics-Token; ohne ihn sagt sie das) und schickt dann die BM-ID. Die SteamID verlässt die App nicht.
- Ist der Server nicht erreichbar oder lehnt er das Token ab, zeigt die Ansicht den letzten Stand vom Server mit Alter und Grund; sie fällt nicht still auf die lokale Liste zurück. „Server entfernen“ in den Einstellungen stellt den bisherigen Betrieb wieder her.
- Neues Netzziel des Hauptprozesses: die vom Nutzer eingetragene Adresse des Companion-Servers, sonst keines.

## Grenzen (hart)

- Keine Serverplugins, kein RCON. Battlemetrics nur über die offizielle API mit dem Token des Servers.
- Der Server verfolgt über Rust+ niemanden außerhalb des Teams; der Tracker bleibt Battlemetrics.
- `packages/core` nur additiv; der Bot ohne `RC_API_LISTEN` verhält sich wie heute.
- Kein eingehender Port ohne ausdrückliche Einstellung; TLS macht der Reverse-Proxy.

### E. Server ohne Piscord

- `RC_PISCORD_URL` ist nicht mehr Pflicht. Ohne sie läuft der Server ohne Chat: ein leerer `ChatPort` in `apps/bot` (keine Kanäle, keine Fähigkeiten, Senden ohne Wirkung), der Kern bleibt unverändert. Mit `RC_PISCORD_URL` verhält sich der Bot wie heute, auch beim Beenden nach einem Verbindungsfehler.
- Ohne `RC_PISCORD_URL` und ohne `RC_API_LISTEN` bricht der Start mit einem Konfigurationsfehler ab (der Prozess hätte keine Aufgabe).
- **Grenze dieses Schritts:** Rust+-Accounts koppelt man weiter nur per DM in Piscord (`!rust link`), ebenso die Zuordnung des BM-Servers (`!rust bm`). Ein Server, der nie an Piscord hing, hat deshalb noch keinen aktiven Server und kann nichts tracken; er läuft, die API antwortet, `/info` sagt, was fehlt. Koppeln ohne Piscord kommt mit dem Steam-Login und dem Einrichtungscode.

## Nicht Teil dieses Schritts

- Geteilte Marker, Alarmverlauf, Geräte, Statistik über den Server.
- Steam-Login, Zugang über das Team, Einrichtungscode, Koppeln ohne Piscord.
- Push vom Server an die App (WSS); die App fragt im Takt.
- Kandidatensuche per Namen über den Server (die Namenssuche der App aus RCP-0046 braucht weiter den eigenen Token).

## Entschieden (Patrick, 2026-12-12)

1. **Umfang:** anzeigen und ändern (Tracken, Entfernen, Gruppen aus der App am Server).
2. **Zugang:** Geräte-Token von der Kommandozeile; der Steam-Login folgt als eigene Spec.
3. **Trackerliste:** mit hinterlegtem Server gilt die Liste des Servers.
4. **Ohne Piscord:** jetzt schon (Abschnitt E, mit der dort genannten Grenze).

## API: Antworten (Stand der Umsetzung, Version 1)

Alle Antworten sind JSON (`Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`). Zeiten sind ms seit Epoche, IDs Zeichenketten. Fehler haben immer die Form `{ "error": "<kennung>", "text": "<deutscher Text>" }`.

**`GET /api/v1/info`** → 200

```json
{
  "name": "rust-companion",
  "version": "0.6.0",
  "api": 1,
  "device": "laptop",
  "piscord": true,
  "server": { "name": "Mein Rust-Server" },
  "battlemetrics": { "enabled": true, "server": { "id": "32425690", "name": "Probe-Server BM" } },
  "missing": []
}
```

`device` ist der Name des anfragenden Geräte-Tokens. `server` ist `null` ohne aktiven Server, `battlemetrics.server` `null` ohne Zuordnung. `missing` nennt, was fehlt: `rustServer` (kein aktiver Server, also nie `!rust link` und Pairing in Piscord), `battlemetrics` (kein `RC_BM_TOKEN`), `bmServer` (aktiver Server ohne BM-Zuordnung, `!rust bm`).

**`GET /api/v1/tracker`** → 200

```json
{
  "at": 1797069600000,
  "ageMs": 20000,
  "stale": false,
  "reason": null,
  "battlemetrics": { "enabled": true, "server": { "id": "32425690", "name": "Probe-Server BM" } },
  "groups": [
    {
      "key": "nachbarn",
      "name": "Nachbarn",
      "online": 1,
      "total": 2,
      "members": [
        {
          "id": "1003",
          "name": "Gamma",
          "online": false,
          "since": null,
          "sinceKnown": false,
          "lastSeen": 1797062400000,
          "changedAt": 1797062400000
        },
        {
          "id": "1001",
          "name": "Alpha",
          "online": true,
          "since": 1797067800000,
          "sinceKnown": true,
          "lastSeen": 1797069600000,
          "changedAt": 1797067800000
        }
      ]
    }
  ],
  "entries": 2,
  "truncated": false
}
```

- `at`: letzter erfolgreicher Abruf des aktiven, zugeordneten Servers (`null` ohne), `ageMs` sein Alter, `stale` ab 5 min.
- `reason`: wie `!rust tracked`, `null` bei aktuellem Stand; sonst z. B. `noch keine Daten`, `kein Server zugeordnet`, `Token abgelehnt`, `Limit erreicht`, `nicht erreichbar`, `Battlemetrics ist nicht eingerichtet`. Bei einem Problem nach einem früheren Abruf steht der letzte Stand (`at`) daneben.
- Gruppen und Mitglieder in der Reihenfolge von `!rust tracked`; ein Spieler kann in mehreren Gruppen stehen. `online`/`since` aus dem letzten Abruf; `since` ist der Sitzungsbeginn (`sinceKnown: false`: erste eigene Sichtung, „mindestens seit“). `lastSeen`: zuletzt online gesehen (`null` = unbekannt; für frisch getrackte Online-Spieler bis zum nächsten Abruf). `changedAt` = letzter Wechsel: online `since`, offline `lastSeen`.
- `entries`: Zahl aller Einträge; höchstens 500 stehen in `groups` (`truncated`).

**`GET /api/v1/tracker/<bmPlayerId>/history?from=<ms>`** → 200, 404 (`not_found`, nicht getrackt), 400 (`from` keine Zahl)

```json
{
  "id": "1001",
  "name": "Alpha",
  "from": 1789293600000,
  "keepDays": 90,
  "gapMs": 300000,
  "battlemetrics": { "id": "32425690", "name": "Probe-Server BM" },
  "reason": null,
  "sections": [
    { "online": true, "start": 1796810400000, "end": 1796814000000 },
    { "online": false, "start": 1796814000000, "end": 1796896800000 }
  ],
  "truncated": false
}
```

Abschnitte des zugeordneten BM-Servers des aktiven Servers, die nach `from` enden (Standard: jetzt minus 90 Tage), nach Beginn geordnet. Zeiten zwischen zwei Abschnitten ohne Anschluss sind nicht beobachtet (Lücke über `gapMs`). Höchstens 5000 Abschnitte, bei mehr die jüngsten (`truncated`). Ohne Zuordnung: `battlemetrics: null`, `reason: "kein Server zugeordnet"` (ohne Modul `"Battlemetrics ist nicht eingerichtet"`), `sections: []`.

**`POST /api/v1/tracker`** mit `{ "ref": "1001", "group": "Nachbarn" }` (`group` optional, leer: „Allgemein“)

- 201 `{ "result": "tracked", "text": "getrackt: Alpha (Gruppe Nachbarn)", "player": { "id": "1001", "name": "Alpha", "group": "Nachbarn" } }`
- 200 `{ "result": "already", "text": "schon getrackt: Alpha (Nachbarn)", "player": { … } }`
- 404 `not_found` („nicht gefunden“), 409 `ambiguous` („mehrdeutig: 1. Alpha, 2. Albert“), 409 `no_server`, `no_mapping`, `no_data` (Name ohne Abruf; `text` ist der Grund), 503 `limited` (mit `Retry-After: 60`), 503 `off` (kein Battlemetrics-Modul), 502 `bm_error` („Battlemetrics: Token abgelehnt“ / „nicht erreichbar“ …).
- 400 `bad_request` (kein Objekt, `ref` fehlt, leer, kein Text oder über 200 Zeichen, `group` kein Text oder über 200 Zeichen), 413 `too_large` (über 4096 Byte), 415 `unsupported_media_type`.

**`DELETE /api/v1/tracker/<bmPlayerId>`** → 200 `{ "result": "untracked", "text": "nicht mehr getrackt: Alpha", "player": { "id": "1001", "name": "Alpha" } }` oder 404 `not_found`. Entfernt den Spieler aus allen Gruppen.

**`PATCH /api/v1/tracker/<bmPlayerId>`** mit `{ "group": "Nachbarn" }` → 200 `{ "result": "regrouped", "text": "Gruppe von Alpha: Nachbarn", "player": { "id": "1001", "name": "Alpha", "group": "Nachbarn" } }`, 404 `not_found`, 400 (`group` fehlt), 415, 413.

**Allgemein:** 401 `{ "error": "unauthorized", "text": "Geräte-Token fehlt oder ist ungültig" }` mit `WWW-Authenticate: Bearer` (immer gleich, auch für unbekannte Pfade), 404 `not_found` („unbekannter Pfad“, erst nach gültigem Token), 405 `method_not_allowed` mit `Allow`, 414 `uri_too_long` (über 2048 Zeichen), 429 `rate_limited` mit `Retry-After` (Sekunden), 500 `too_large` (Antwort über 1 MiB) oder `internal`.

## Umsetzung

- 2026-12-12, Serverseite (Abschnitte A, B, C, E), im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet). Abschnitt D (App) fehlt noch; deshalb bleibt die Spec `active`.
- **Neu:** `packages/core/src/bmhistory.ts` (`createBmHistory`: `record`, `plausible`, `prune`, `dropOrphans`, `sections`; `GAP_MS`, `KEEP_DAYS`, `PLAUSIBLE_MS`) · `apps/bot/src/api.ts` (`createApiServer`, `DEFAULT_LIMITS`) · `apps/bot/src/tokens.ts` (`createTokenStore`, `runTokenCli`, `tokenCommand`) · `apps/bot/src/null-chat.ts` (`NullChat`) · `apps/bot/src/service.ts` (der bisherige Prozess aus `main.ts`) · Tabelle `api_tokens` im Schema des Kerns, Migration `packages/core/drizzle/0014_red_junta.sql` (nur `CREATE TABLE` und ein eindeutiger Index auf `hash`).
- **Geändert:** `apps/bot/src/main.ts` (nur noch Einstieg: `token …` oder Dienst) · `apps/bot/src/config.ts` (`RC_PISCORD_URL` optional, `RC_API_LISTEN`, `parseListen`) · `packages/core/src/bm.ts` (additiv: `BmModule.mapping`, `trackedState`, `trackRef`, `untrackId`, `regroup`; die Regeln von `!rust track` liegen jetzt in `trackTarget`, das der Chat mit Listennummern und die API ohne nutzt; Texte unverändert) · `packages/core/src/app.ts` (additiv: `App.tracker` (`AppTracker`), Aufzeichnung über `onSnapshot`, Aufräumen nach jedem `bmPoll`) · `apps/desktop/src/main/tracker.ts` (nutzt `createBmHistory`; `GAP_MS`, `KEEP_DAYS`, `PLAUSIBLE_MS` werden von dort weiter exportiert) · `deploy/README.md` · `CLAUDE.md` · `docs/PLAN.md`.
- **Abweichungen und Festlegungen:**
  - **Aufzeichnung im Bot immer, wenn `RC_BM_TOKEN` gesetzt ist**, unabhängig von `RC_API_LISTEN` (Abschnitt A verlangt es für den Bot; ohne API ist der Verlauf noch unsichtbar, wird aber schon gesammelt). Schreibt nur `bm_observed`; Chat-Ausgaben unverändert.
  - **Aufräumen:** nach jedem `bmPoll` höchstens einmal am Tag (bei glaubwürdiger Uhr wie in der App) Abschnitte über 90 Tage löschen und, nur im Bot, gleich danach den Verlauf von Spielern, die in keiner Gruppe mehr stehen (die App löscht ihn wie bisher sofort beim Entfernen). Folge: Wer im Bot entfernt und am selben Tag wieder getrackt wird, behält seinen Verlauf. `!rust untrack` blieb dafür unverändert (kein Zugriff auf `bm_observed` in `bm.ts`).
  - **Eine reine Zahl ist in der API immer eine BM-Spieler-ID** (`trackRef`), auch unter 100000; Namen gehen ohne Anführungszeichen-Syntax, Gruppen werden wie im Chat behandelt (`neutral`, 32 Zeichen, leer „Allgemein“, vorhandene Schreibweise der Gruppe gewinnt). `ref` und `group` sind auf 200 Zeichen begrenzt (vor dem Kürzen des Kerns).
  - **Gruppe ändern (`PATCH`)**: der Spieler steht danach in genau dieser Gruppe; steht er in mehreren, bleibt die Zeile in der Zielgruppe oder sonst die älteste (damit die Reihenfolge von `!rust tracked` möglichst bleibt), die übrigen fallen weg. Im Chat gibt es dafür keinen Befehl.
  - **`DELETE`** entfernt den Spieler aus allen Gruppen (wie `!rust untrack <Name>` ohne Gruppe).
  - **„schon getrackt“ ist 200 mit `result: "already"`**, kein Fehler: das Ergebnis (Spieler steht in der Gruppe) ist erreicht.
  - **Geräte-Token:** `rc_` plus 32 Zufallsbytes in base64url (46 Zeichen); gespeichert nur SHA-256 (hex). Ein Salz oder ein langsamer Hash ist bei 256 Bit Zufall nicht nötig. Namen 1 bis 32 Zeichen `[A-Za-z0-9._-]` (stehen im Log), eindeutig unter den nicht widerrufenen; widerrufene Zeilen bleiben mit `revoked_at` stehen. `token add` schreibt das Token als einzige Zeile auf stdout, Hinweise auf stderr; `token list` auf stdout. Die Kommandozeile verweigert (Exit 2), wenn der Datenordner einem anderen Benutzer gehört (sonst legte etwa root Dateien der Datenbank an, die der Dienst nicht öffnen kann).
  - **Prüfung des Tokens:** liest die Tabelle bei jeder Anfrage (Widerruf und neues Token gelten ab der nächsten Anfrage, kein Takt nötig), hasht das vorgelegte Token (ohne Kopfzeile ein leeres) und vergleicht mit `timingSafeEqual` gegen jeden nicht widerrufenen Hash ohne frühes Ende. Die Arbeit hängt nur von der Zahl der Token ab, nicht vom vorgelegten. `last_used` wird höchstens einmal je Minute und Token geschrieben.
  - **Grenzen** (`DEFAULT_LIMITS`): je Adresse 120 Anfragen Vorrat, 2 je Sekunde (vor der Prüfung des Tokens, zählt auch 401), je Token 60 / 1 je Sekunde, Änderungen je Token zusätzlich 10 / 1 je 6 s; Rumpf 4096 Byte, Kopfzeilen 8 KiB, Adresse 2048 Zeichen, Antwort 1 MiB, Kopfzeilen 5 s, ganze Anfrage 10 s, Leerlauf 10 s, 64 Verbindungen, 100 Anfragen je Verbindung. `X-Forwarded-For` wird nicht ausgewertet (ohne feste Liste vertrauter Proxys fälschbar): hinter dem Reverse-Proxy gilt die Grenze je Adresse für alle gemeinsam (in `deploy/README.md` gesagt).
  - **Log:** Änderungen als `api: <Gerät>: getrackt|nicht mehr getrackt|Gruppe geändert <BM-ID> [(Gruppe …)]`, ohne Spielernamen (Angaben über Dritte) und ohne Token. Abgelehnte Anfragen nur gezählt, höchstens eine Zeile je Minute, ohne Adresse. Fehler nur mit Art (`e.name`). Beim Lauschen die Adresse aus der Konfiguration.
  - **Keine Relay-ID, keine IP/Port des Spielservers** in den Antworten (nicht geheim, aber für die App unnötig); die BM-Server-ID und ihr Name stehen drin.
  - **Ohne Piscord** laufen nur die Takte Kopplungsprüfung (10 min) und Battlemetrics (60 s). Info, Team, Events, Geräte, Kartenbild und Spielzeit fragen ohne Chat nur Rust+, ohne dass jemand die Ausgabe sieht; ihre Takte entfallen. Nach jeder Relay-Verbindung stößt der Kern sie einmal an (`onConnected`, unverändert); ihre Ausgaben gehen an den leeren Chat. Der leere Chat meldet nie `onChannels`, damit der Kern gemerkte Kanalzuordnungen nicht als „verschwunden“ löscht (sie gelten wieder, sobald der Dienst mit Piscord läuft).
  - **Start:** die API lauscht vor `app.start()`. Fehler beim Lauschen (z. B. Port belegt) beenden den Dienst mit Exit 1 (systemd versucht es erneut), ein falsches `RC_API_LISTEN` ist ein Konfigurationsfehler (Exit 2). Beim Beenden schließt die API zuerst.
  - **`main.ts` → `service.ts`:** der bisherige Prozess steht unverändert in `service.ts` (dazu Chat-Auswahl, Takte ohne Piscord, API); `main.ts` lädt ihn per `import()` oder die Token-Kommandozeile. Pfad und Aufruf (`dist/main.js`) bleiben, das Release-Skript braucht keine Änderung (es kopiert `apps/bot/dist` vollständig), die systemd-Vorlage auch nicht.
  - **Geänderter Test:** `test/rcp-0041-desktop-tracker.test.ts`, „[AK Bot unverändert]“: verlangte, dass `app.ts` kein `onSnapshot` enthält. Abschnitt A verlangt genau das jetzt; die Prüfung lautet nun, dass `app.ts` und `bm.ts` die Tabelle `bm_observed` nicht selbst ansprechen (das tut nur `bmhistory.ts`). `test/rcp-0027-kern.test.ts`, „[AK Aufteilung]“: zählt die Dateien in `apps/bot/src` genau auf; die Liste nennt jetzt zusätzlich `api.ts`, `null-chat.ts`, `service.ts`, `tokens.ts` (der Auftrag legt die API in den Bot). Alle übrigen Tests sind unverändert.
- **Tests:** `test/rcp-0051-companion-server.test.ts` (22 Tests): Aufzeichnung im Bot (Abschnitte, Anschluss, Wechsel mit Sitzungsbeginn in der Lücke, Ausfall schreibt nichts, Lücke über 5 min, 90 Tage, verwaiste Spieler), Chat unverändert und dieselbe Liste wie die API, Antworten des Kerns ohne Chat (nicht gefunden, mehrdeutig, schon getrackt, ohne Zuordnung/Modul/Server, Gruppenname gekürzt), Gruppe ändern; jeder Endpunkt samt Fehlern, Rumpfprüfung (415, 413, 4096 Byte genau, kein JSON, kein Objekt, Typen), 404/405/OPTIONS, kein CORS, keine Geheimnisse/SteamIDs/Relay-ID/IP in Antworten, 401 gleich für neun Varianten und zwei Pfade (Text und Kopfzeilen), jede Anfrage prüft ein Token, Quelltext des Vergleichs, Grenzen je Adresse/Token/Änderungen, Antwortgröße, Adresslänge, langsame Kopfzeilen und langsamer Rumpf; Token anlegen/auflisten/widerrufen (nur Hash in der Datenbank), Widerruf und neues Token über eine zweite Verbindung zur selben Datei bei laufender API; Konfiguration, leerer Chat. `test/rcp-0051-companion-server-process.test.ts` (7 Tests, `dist/main.js` als Kindprozess): Token-Kommandozeile (stdout nur das Token, Exit-Codes), ohne Piscord und ohne API Exit 2, falsches `RC_API_LISTEN` Exit 2, nur mit API (Start, `/info`, neues Token und Widerruf aus einem zweiten Prozess ohne Neustart, kein Token im Log, SIGTERM), belegter Port Exit 1, mit Piscord ohne API wie bisher (keine `api:`-Zeile, Startzeile wie bisher), mit Piscord und API.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `RC_TEST_PISCORD_REPO=<piscord> pnpm test` (baut vorher alles, Rauchtest der Desktop-App lief mit): 92 Dateien bestanden, 1 übersprungen, 2072 Tests bestanden, 3 übersprungen. Nicht ausgeführt: `scripts/build-release.sh`, Installation auf einem Host, Reverse-Proxy, echtes Battlemetrics.

## Offen / nicht geprüft

- Ob auf dem Host ein Reverse-Proxy mit eigener Adresse für den Companion-Server bereitsteht (`deploy/README.md` hat dazu Beispiele für Caddy und nginx; keines ist gelaufen).
- Zwei Abrufer mit zwei Battlemetrics-Token (App und Server) auf denselben BM-Server: unkritisch für das Limit, aber doppelt; mit hinterlegtem Server stellt die App ihre eigenen Abrufe ein (Abschnitt D).
- Nicht gegen das echte Battlemetrics gelaufen (unechtes Battlemetrics in den Tests); nicht auf dem Host installiert, `scripts/build-release.sh` nicht ausgeführt (es kopiert `apps/bot/dist` ganz, neue Dateien kommen also mit).
- Gleichheit der Zeit bei 401 ist nur am Aufbau geprüft (gleicher Weg, ein Hash, Vergleich mit allen Token, Quelltext-Test), nicht gemessen.
- Grenzen je Adresse hinter einem Reverse-Proxy gelten für alle Clients gemeinsam; ob 120/min für ein Team mit mehreren Apps reicht (je App etwa 2 Anfragen je Minute im Takt), ist geschätzt.
- Spielernamen getrackter Spieler gehen über die API an jedes Gerät mit Token; die Token haben volle Rechte (keine Rollen, entschieden).
- Ohne Piscord, aber mit gemerkten Kanalzuordnungen aus früherem Betrieb, senden die einmal je Verbindung angestoßenen Module (Info, Team, Geräte, Kartenbild) und die Spieler-Karte nach jedem Abruf an den leeren Chat und merken sich dessen Nachrichten-ID `0` in `rust_state`. Kehrt Piscord zurück, schlägt das Bearbeiten fehl und die Karten werden neu gesendet; die alten Nachrichten in Piscord bleiben stehen. Nicht behoben (der Kern bleibt unverändert).
- Ohne Piscord gibt es noch keinen Weg, Accounts zu koppeln oder den BM-Server zuzuordnen (Grenze dieses Schritts).
- `token add` als root wird verweigert, wenn der Datenordner einem anderen Benutzer gehört; mit `sudo -u rust-companion` und dem `node` aus der Unit nicht auf einem echten Host geprüft.

## Nachtrag: Nacharbeit Serverseite nach Review

2026-12-12, nach unabhängigem Review des Stands `e3113d9` (nicht committet). Geändert: `apps/bot/src/api.ts`, `apps/bot/src/tokens.ts`, `apps/bot/src/service.ts`, `packages/core/src/app.ts`, `packages/core/src/bmhistory.ts`, `deploy/README.md`; Tests `test/rcp-0051-companion-server.test.ts` (angepasst), neu `test/rcp-0051-server-nacharbeit.test.ts`.

1. **Eimer je Adresse (Risiko):** Bisher belastete jede Anfrage vor der Prüfung des Tokens den Eimer der Adresse; hinter dem Reverse-Proxy (immer `127.0.0.1`) konnte jeder ohne Token mit mehr als 2 Anfragen je Sekunde die API für alle sperren. Jetzt wird zuerst das Token geprüft (gleiche Arbeit wie bisher). Gültige Token laufen nur über ihren eigenen Eimer; den Eimer der Adresse belasten und auswerten nur Anfragen ohne gültiges Token (401, darüber 429). Die bestehende Prüfung „[AK B] Grenzen“ ist entsprechend geändert (vorher erwartete sie 429 für ein gültiges Token nach drei 401).
2. **Betrieb ohne Chat (Fehler im Mischbetrieb):** neue Option `AppOptions.withoutChat` (Standard aus; mit Piscord übergibt `service.ts` `false`, also unverändert). Damit liefert `channelFor` nie einen Kanal: kein Modul sendet, bearbeitet oder löscht Kanalnachrichten oder fasst gemerkte Nachrichten (`rust_state` `infoMessage`, `teamMessage`, `playersMessage`, `eventsMessage`, `mapMessage`, `devices.message_id`) an; Kanalzuordnungen (`channel_roles`) bleiben. Zusätzlich gilt die Erinnerung vor dem Ablauf einer Kopplung ohne Chat nicht als zugestellt (`reminded` bleibt falsch und geht mit Piscord später hinaus). **Bleibt:** Alarme ohne Kanal gehen wie bisher per DM an den leeren Chat (ohne Wirkung, ohne gemerkten Zustand); die Lebendmarke der Alarme rückt weiter, verpasste Alarme aus der Zeit ohne Piscord werden später nicht nachgemeldet. Die Meldung über das Ablaufen einer Kopplung geht ohne Chat verloren.
3. **Glaubwürdige Zeit nach langer Pause:** `createBmHistory` hat die Option `confirmMs`. Mit ihr gilt eine Zeit jenseits von `trusted + PLAUSIBLE_MS`, sobald erfolgreiche Abrufe (`record`) sie so lange ohne Rücksprung bestätigen; ein Rücksprung unter die Grenze verwirft den Kandidaten. Der Bot nutzt `CONFIRM_MS` = 24 h: Nach einer Pause des Dienstes über 7 Tage läuft die Aufbewahrung einen Tag nach dem Neustart wieder; eine vorgestellte Uhr, die binnen eines Tages berichtigt wird (NTP), löscht nichts. **Warum nicht einfach bei jedem Abruf vorrücken:** Der bestehende Test der App „[Fund 4] vorgestellte Uhr beim Start oder im Lauf löscht den Verlauf nicht“ verlangt, dass eine beim Start um 400 Tage vorgehende Uhr auch nach einem Tag mit erfolgreichen Abrufen nichts löscht. Die App startet oft neu und übernimmt dabei ohnehin das größte Ende aus `bm_observed`; deshalb gibt sie `confirmMs` nicht an und verhält sich genau wie bisher. **Rest-Risiko im Bot:** Eine um mehr als 7 Tage vorgehende Uhr, die einen ganzen Tag lang falsch bleibt und Battlemetrics erreicht, löscht Verlauf, der relativ zu ihr älter als 90 Tage ist.
4. **Fristen:** Leerlauf einer Verbindung jetzt 30 s (vorher 10 s), länger als die 15-s-Frist einer Battlemetrics-Anfrage beim Tracken per ID. Die 10 s für das Empfangen der Anfrage bleiben; die Bearbeitung zählt dort nicht.
5. **`Connection: close`:** jede Antwort auf eine Anfrage mit Rumpf (`Content-Length` > 0 oder `Transfer-Encoding`), der nicht ganz gelesen wurde, schließt die Verbindung (auch 429, 401, 404, GET mit Rumpf). Sonst bleibt sie offen, auch bei 401 ohne Rumpf (vorher immer `close`; die 401-Antworten sind untereinander weiter gleich).
6. **`last_used`:** wird nicht mehr im Anfragepfad geschrieben, sondern vorgemerkt und gleich danach (`setTimeout` 0) mit `busy_timeout` 0 nur für diese Anweisungen geschrieben. Hält ein anderer Prozess die Schreibsperre, bleibt der Wert vorgemerkt; Fehler werden verschluckt und führen nie zu 500 oder zu Wartezeit. `TokenStore.flushUsage()` schreibt sofort.
7. **Token-Kommandozeile:** Erst Besitzer prüfen, dann `chmod`. Als root mit fehlendem Datenordner: Exit 2 mit Hinweis, nichts wird angelegt. Fremder Besitzer: Exit 2 mit Hinweis auf `sudo -u rust-companion`, die Rechte des Ordners bleiben. Fehler beim Öffnen oder Schreiben der Datenbank (gesperrt, kaputt): eine Zeile `Datenbank nicht nutzbar (<Code>); später erneut versuchen`, Exit 1, kein Stacktrace. `tokenCommand` nimmt für Tests die Benutzer-ID als optionalen Parameter.

**Tests:** `test/rcp-0051-server-nacharbeit.test.ts` (15 Tests): Angreifer ohne Token füllt den Eimer, gültige Token kommen durch, gültige Token belasten ihn nicht; ohne Chat mit gemerkten Zuordnungen, Nachrichten und Geräte-Karten nach Start, Verbindung und allen Takten kein Aufruf am Chat und nichts geändert, ohne Option wie bisher; Pause über 7 Tage mit Bestätigung, Sprung ohne Bestätigung, ohne `confirmMs` wie die App; langsame Änderung über der Empfangsfrist wird beantwortet; `Connection` je Fall; `last_used` bei gehaltener Schreibsperre; Kommandozeile als root, fremder Besitzer, kaputte Datenbank, eigener neuer Ordner.

**Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün. Gezielt `pnpm exec vitest run rcp-0051 rcp-0041 rcp-0027 rcp-0005 rcp-0011 rcp-0012 rcp-0015 rcp-0019 rcp-0008 rcp-0018 rcp-0046 rcp-0047 rcp-0001 rcp-0013 rcp-0014 rcp-0022 rcp-0026`: 34 Dateien bestanden, 6 übersprungen; 842 Tests bestanden, 21 übersprungen; die volle Suite lief nicht (parallele Arbeit an der App-Seite).

## Umsetzung App (Abschnitt D)

2026-12-12, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet). `apps/bot` und `packages/core` unverändert.

- **Neu:** `apps/desktop/src/main/companion-api.ts` (Port `CompanionApi`, echte Umsetzung `companionApi(address, token, fetch)`, `parseCompanionAddress`, Prüfung jeder Antwort `parseInfo`/`parseList`/`parseHistory`/`parseChange`, Fehler `CompanionError` mit Art `unauthorized`/`limited`/`unreachable`/`timeout`/`invalid`/`incompatible`/`refused`) · `apps/desktop/src/main/companion.ts` (`createCompanion`: Hinterlegen, Prüfen, Entfernen, Abruf, Stand für die Ansicht, Verlauf, Änderungen, Login/Logout, Alarm-Zeilen; `trackerBridge`: verteilt die Aufrufe der Ansicht) · `test/rcp-0051-desktop-companion.test.ts`.
- **Geändert:** `tracker.ts` (optionale Option `remote` (`TrackerRemote`): mit Server ruht `tick()`, „Spieler hinzufügen“ schickt BM-ID/Adresse/Name als `ref` an den Server und löst nur SteamID und Adresse …/id/<Name> selbst auf; ohne Server unverändert) · `core.ts` (`companion`, `trackerView`, Takt in `watch()`, Alarm-Zeilen und „Zuweisen …“ aus der Liste des Servers) · `bridge.ts` (Kanäle `rc:companion`, `rc:companion-set`, `rc:companion-check`, `rc:companion-remove`; `rc:tracker` nimmt `open`) · `index.ts`, `preload/index.ts`, `shared/api.ts` (`CompanionState`, `TrackerState.remote`, `TrackerHistory.source`/`problem`) · `fake.ts` (`createFakeCompanion`, `FAKE_COMPANION`, Probe `companion`) · `renderer/views/TrackerView.tsx` (`RemoteTracker`), `SettingsView.tsx` (Abschnitt „Companion-Server“), `styles.css` · Tests `test/rcp-0028-desktop-smoke.test.ts` (neuer Ablauf, Liste der Brücke um vier Kanäle ergänzt).
- **Abweichungen und Festlegungen:**
  - **Speicher:** Adresse und Token zusammen als ein Geheimnis in `rust_state` `desktopServerToken` (`{ address, token }`); der letzte Stand vom Server (Info, Trackerliste mit Abrufzeit) in `desktopServerCache` (kein Geheimnis, enthält Spielernamen wie `bm_tracked`), damit nach einem Neustart der letzte Stand mit Alter da ist. „Server entfernen“ löscht beide Zeilen (`secure_delete`, WAL geleert). Die Oberfläche sieht Adresse (vom Nutzer eingegeben, im Formular wieder sichtbar), Gerätename, Version, aktiven Rust-Server, BM-Zuordnung und `missing`, nie das Token.
  - **Adresse:** ohne Schema gilt `https://`; `http://` nur für `127.0.0.1`, `localhost`, `[::1]`. Ein Pfad bleibt (Reverse-Proxy unter einem Unterordner), ein angehängtes `/api/v1…` fällt weg, Schrägstrich am Ende auch. Ohne Benutzer/Passwort, Abfrage, Anker; höchstens 300 Zeichen. Token: 16 bis 400 druckbare ASCII-Zeichen ohne Leerzeichen.
  - **Abruf:** `fetch` mit `redirect: 'error'`, `credentials: 'omit'`, Frist 10 s zum Lesen und 20 s für Änderungen (`WRITE_TIMEOUT_MS`, Nachtrag: Tracken fragt am Server Battlemetrics mit bis zu 15 s), Antwort höchstens 1 MiB + 1 KiB, nur `Content-Type: application/json`. 502/503/504 ohne JSON gelten als „nicht erreichbar“ (Reverse-Proxy ohne Dienst), anderes ohne JSON als unlesbar. Eine andere `api`-Version als 1 lehnt die App ab („Bitte App oder Server aktualisieren“).
  - **Prüfung der Antworten:** IDs nur Ziffern (1 bis 12), Zeiten ganze ms zwischen 0 und Jahr 5000, Namen und Texte durch `printable` (Namen 100, Gruppen 64, Gerät 32, Version 40, Gründe 300 Zeichen; Text über das Vierfache: unlesbar), höchstens 200 Gruppen und 500 Einträge, keine doppelten Gruppen oder Spieler je Gruppe, Abschnitte mit `end ≥ start`, höchstens 5000, `history.id` gleich der gefragten; unbekannte Kennungen in `missing` fallen weg. Eine ungültige Antwort verwirft die ganze Antwort (letzter Stand bleibt).
  - **Takt:** Trackerliste über `watch()` höchstens alle 60 s (dann ruht `tracker.tick()`), `/info` höchstens alle 10 min (und bei „Jetzt abfragen“, nach dem Hinterlegen). Beim Öffnen der Ansicht (`window.rc.tracker(true)`, erster Aufruf des Laders) fragt die App, wenn der letzte Abruf mindestens 10 s her ist; nach jeder eigenen Änderung sofort. Nach HTTP 429 beim Abruf Pause bis `Retry-After`. Der Verlauf wird bei jedem Öffnen und je neuem Stand (`at`) des Servers neu geholt, nicht zwischengespeichert.
  - **Zeiten:** der Stand des Servers zählt in der Uhr der App ab der eigenen Antwort (`at` = Abrufzeit − `ageMs`); `since`/`lastSeen` übernimmt die App unverändert (Uhrenabweichung zwischen Server und PC wird nicht ausgeglichen).
  - **Was der Server nicht kann, fehlt in der Ansicht:** Gruppen umbenennen und entfernen (Knöpfe fehlen; über die Brücke: Ablehnung mit Begründung), Zuordnung des BM-Servers und Server-Suche (Abschnitt fehlt; über die Brücke abgelehnt, „in Piscord mit !rust bm“), die Online-Liste des ganzen Servers und „Tracken“ daraus (an ihrer Stelle „Getrackte Spieler online“), die Spalten „Letzter Login“ und „Diese Woche“ (der Server liefert sie nicht ohne eine Verlaufsanfrage je Spieler). „Entfernen“ entfernt am Server aus allen Gruppen (`DELETE`), „Verschieben“ heißt „Gruppe ändern“ (`PATCH`, danach steht der Spieler nur noch in dieser Gruppe); beides sagen Titel und Rückfrage.
  - **Kandidatensuche per Name** geht nicht über den Server: ein Name geht als `ref` hin; bei mehreren Treffern zeigt die App den Text des Servers („Mehrdeutig: 1. …, 2. …“). Die Auswahl nach einer SteamID (mehrere Treffer des Abgleichs oder über den Steam-Namen) bleibt in der App mit eigenem BM-Token und den BM-Server-ID des Companion-Servers (`info`/Liste); „Tracken“ darin schickt die BM-ID an den Server. Die SteamID verlässt die App nicht und wird mit Server auch nicht lokal als „eigene Angabe“ gemerkt (der Spieler steht nicht in der lokalen Liste).
  - **Kein stiller Rückfall:** nicht erreichbar, Token abgelehnt, unlesbar: Hinweis über der Liste mit Grund und Alter des letzten Abrufs; Liste, Verlauf und Stand bleiben die des Servers. Ohne jeden Stand: „Keine Liste vom Server.“ Lehnt der Server das Token ab, zeigt auch der Abschnitt in den Einstellungen „Token abgelehnt“.
  - **Änderungen:** Antworttext des Servers mit großem Anfangsbuchstaben; Ablehnungen als „Companion-Server: <Text des Servers>“, `not_found` bei Entfernen/Gruppe als eigener Satz. Eine Zeitüberschreitung beim Ändern sagt, dass die Liste nach dem nächsten Abruf zeigt, ob es angekommen ist (Tracken per Name fragt am Server Battlemetrics mit bis zu 15 s). 429 beim Ändern betrifft nur Änderungen (eigener Eimer am Server), der Abruf läuft weiter.
  - **Login/Logout/Namenswechsel** meldet die App auch mit Server, aus dem Vergleich zweier aufeinanderfolgender Listen desselben BM-Servers (Abstand höchstens 5 min, `at` des Servers vorgerückt, beide nicht `stale`), als Ereignis der Art `tracker` beim aktiven Server (Benachrichtigung wie bisher über die Einstellung). Nach einem Neustart erst ab dem zweiten Abruf.
  - **Alarm-Zeilen** („Getrackte Gegner online“, „Zuletzt eingeloggt“) mit Server aus dessen Liste, nur wenn der aktive Rust-Server des Companion-Servers denselben Namen hat wie der aktive Server der App und eine BM-Zuordnung besteht; Stand über 5 min: „Battlemetrics: keine aktuellen Daten“.
  - **„Zuweisen …“ in den Kämpfen** (RCP-0050) bietet mit Server dessen getrackte Spieler an (BM-ID und Name).
  - **Log** (Bereich `companion`): `Server hinterlegt`, `Server entfernt`, `Server nicht übernommen: <Art> [(HTTP n)]`, `Abruf fehlgeschlagen: <Art>` (nur bei geänderter Art), `Server wieder erreichbar`, `Änderung am Server: tracked|already|untracked|regrouped`. Keine Adresse, kein Token, keine Namen.
  - **Netzziel:** nur die vom Nutzer eingetragene Adresse (und nur mit hinterlegtem Server bzw. beim Prüfen).
  - **„Kopplung entfernen“** lässt Adresse und Token des Companion-Servers liegen (wie Battlemetrics-Token und Steam-Schlüssel); die Oberfläche sagt das.
  - **Probe-Modus:** `createFakeCompanion` im Speicher (kein Port), Adresse `https://probe.invalid`, Token `rc_probe…`; drei Gruppen-Einträge aus den Probe-Spielern, Verlauf `fakeObserved`, Tracken nach ID oder Name samt „mehrdeutig“ und „nicht gefunden“. `window.rc.probe('companion', 'ok'|'down'|'rejected')` schaltet um und fragt sofort; `probe('state')` zählt `companionRequests`.
- **Tests:** `test/rcp-0051-desktop-companion.test.ts` (19 Tests): Adresse; Abruf (Kopfzeile, keine Weiterleitung, keine Zugangsdaten, keine Anfrage mit ungeprüfter Adresse oder Token anderer Form), Schreiben (Methode, Pfad, Rumpf, nur Ziffern-IDs), Fehlerarten samt Meldung von `fetch` ohne Weitergabe, Frist 10 s, strenge Prüfung der Antworten; Hinterlegen (falsches Token/Adresse speichert nichts, Token nur in einer Zeile, nicht in Stand und Log), Liste des Servers bei unangetasteter lokaler Liste, Takt (60 s, Öffnen ab 10 s, nach Änderung), eigene BM-Abrufe ruhen, Ändern über den Server (ID, Name, mehrdeutig, nicht gefunden, schon getrackt, Gruppe, Entfernen) und gesperrte Funktionen, SteamID nur mit eigenem Token und nie an den Server, Ausfall/Ablehnung mit letztem Stand, Neustart mit gespeichertem Stand, Entfernen (kein Token mehr in Datei und WAL), Verlauf, Login/Logout und Alarm-Zeilen, Brücke (Eingaben, Token nie in Antworten, nur eigene Fenster), ohne Server unverändert, Quelltext (kein Log von Adresse/Token, echter Zugang nur in `index.ts`); **Ende zu Ende:** echte `companionApi` gegen `createApiServer` aus `apps/bot/src/api.ts` auf 127.0.0.1 Port 0 mit unechtem Battlemetrics: `info`, Liste, tracken, schon getrackt, nicht gefunden, Gruppe ändern, Verlauf (auch durch die App aggregiert), entfernen, 404, 401 nach Widerruf und mit falschem Token, die App zeigt danach „abgelehnt“ mit letztem Stand. Rauchtest „[RCP-0051]“: Einstellungen (falsches Token, hinterlegen, Passwortfeld, Token nirgends in Oberfläche und Antworten), Ansicht mit Liste vom Server (Kennzeichnung, keine Umbenennen/Entfernen-Knöpfe der Gruppen, keine Zuordnung, eigene Liste nicht sichtbar, Namen als Text), tracken per Name, entfernen mit Rückfrage, Verlauf, Ausfall und Ablehnung, Server entfernen → wieder eigene Liste; Log und Datenbank ohne Token. Bildschirmfotos `einstellungen-companion`, `tracker-companion`, `tracker-companion-verlauf`, `tracker-companion-ausfall` (hell und dunkel).
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `RC_TEST_PISCORD_REPO=<piscord> pnpm test` (baut vorher alles, Rauchtest der Desktop-App lief mit, zusammen mit der Nacharbeit der Serverseite im selben Arbeitsverzeichnis): 94 Dateien bestanden, 1 übersprungen, 2107 Tests bestanden, 3 übersprungen. Bildschirmfotos hell und dunkel angesehen. Nicht ausgeführt: echter Server hinter HTTPS, gepackte App unter Windows.

## Offen / nicht geprüft (App)

- Nicht gegen einen echten Companion-Server hinter einem Reverse-Proxy mit HTTPS geprüft (nur `http://127.0.0.1` im Test); Zertifikatsfehler zeigt die App als „nicht erreichbar“ (Art ohne Einzelheiten).
- Zwischen zwei Abrufen (60 s) sieht die App Änderungen anderer (Piscord, andere Geräte) erst beim nächsten Abruf oder beim Öffnen der Ansicht; kein Push (Nicht-Ziel).
- Die Spalten „Letzter Login“ und „Diese Woche“ fehlen mit Server; ein Feld dafür in `GET /api/v1/tracker` wäre eine Erweiterung der Serverseite.
- Uhrenabweichung zwischen Server und PC: „seit“ und „zuletzt gesehen“ kommen in der Uhr des Servers.
- Eine Sortierung oder Gruppenverwaltung (umbenennen, entfernen) über die API gibt es nicht; die App blendet sie aus.


## Nachtrag: Nacharbeit App-Seite nach Review

2026-12-12, nach unabhängigem Review des Stands `f22f5e3` (nicht committet). Geändert: `apps/desktop/src/main/companion-api.ts`, `companion.ts`, `shared/api.ts`, `renderer/views/TrackerView.tsx`; Tests in `test/rcp-0051-desktop-companion.test.ts` (fünf neue, „[Nacharbeit n]“). Vorher (vom Auftraggeber): `WRITE_TIMEOUT_MS` = 20 s für Änderungen.

1. **Gespeicherter Stand nach Neustart (Fehler):** `desktopServerCache` speicherte die Info in der Form der App (`server` als Text), das Zurücklesen prüfte sie mit `parseInfo` in der Form der API und verwarf sie. Folge: nach jedem Neustart keine Angaben in den Einstellungen, keine Alarm-Zeilen, eine zusätzliche `/info`-Anfrage. Jetzt speichert die App die Info mit `infoToWire` in der Form der API und liest sie mit derselben Prüfung zurück wie eine Antwort des Servers. Test: Neustart mit nicht erreichbarem Server.
2. **Login/Logout nur für denselben Rust-Server:** Meldungen aus dem Vergleich zweier Listen nur, wenn der aktive Rust-Server des Companion-Servers denselben Namen hat wie der aktive Server der App (dieselbe Bedingung wie die Alarm-Zeilen, gemeinsame Hilfsfunktion `sameServer`); sonst wird nur der Stand für den nächsten Vergleich fortgeschrieben.
3. **Frist:** 10 s zum Lesen, 20 s für Änderungen (Spec „Umsetzung App“ und `CLAUDE.md` nachgezogen); der Text bei Zeitüberschreitung nennt keine feste Zahl mehr („antwortet nicht rechtzeitig“).
4. **`rc:tracker-track` mit Server:** nimmt nur eine BM-Spieler-ID (`^\d{1,12}$`), sonst Ablehnung ohne Anfrage. Namen und SteamIDs gehen nur über „Spieler hinzufügen“ (`add`), wo die SteamID in der App bleibt.
5. **Verlauf und Generation:** Eine Verlaufsantwort oder ein 401 eines inzwischen ersetzten oder entfernten Servers ändert nichts am Zustand des neuen; die Ansicht bekommt „Der Companion-Server wurde inzwischen geändert. Bitte erneut versuchen.“
6. **Neu laden des Verlaufs:** nur bei neuem Stand des Servers. `TrackerRemoteState.serverAt` (das `at` der Liste in der Uhr des Servers) ist der Auslöser, nicht mehr das in die Uhr der App umgerechnete `at`, das sich mit jedem Abruf verschob. Nicht eigens getestet (Oberfläche); der Rauchtest läuft unverändert.
7. **Adressprüfung:** Eingaben mit `schema:` ohne `//` (`http:\\host`, `http:/x`, `https:host`, `file:/…`, `data:…`) und jede Eingabe mit Backslash werden abgelehnt statt mit `https://` davor umgedeutet; `host:port` ohne Schema bleibt erlaubt.

## Nachtrag 2026-12-14: entfallen mit RCP-0061

Entfallen mit RCP-0061 (nur App, der Server bleibt unverändert): das Geräte-Token von Hand („Erweitert“, `DesktopCompanion.set`, Kanal `rc:companion-set`), die Sicht ohne `relay` in der App, der Rückfall auf bzw. die gespeicherte lokale Trackerliste und das Auflösen einer SteamID mit eigenem Battlemetrics-Token. Ein gespeichertes Token von Hand wird beim ersten Start samt letztem Stand gelöscht. `token add` der Kommandozeile gibt es weiter; der Port `companion-api.ts` ist unverändert. Ausfall mit letztem Stand und Grund gilt weiter.
