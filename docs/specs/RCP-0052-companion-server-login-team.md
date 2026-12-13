---
id: RCP-0052
title: Companion-Server als zentrale Stelle, Anmeldung per Steam und Team-Erkennung
status: done
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0051]
created: 2026-12-13
---

# RCP-0052: Companion-Server als zentrale Stelle, Anmeldung per Steam und Team-Erkennung

## Nutzer

Patrick (2026-12-12): „Der Companion-Server soll zentrale Stelle sein. Wenn jemand die App nutzt, soll automatisch erkannt werden, in wessen Team sich der Spieler befindet. Wenn andere die App ebenfalls nutzen, soll auch hier automatisch ‚gemapped‘ werden und die Infos zwischen den Teammitgliedern geshared, wie z. B. getrackte Spieler, Map-Marker etc.“

## Entschieden (Patrick, 2026-12-13)

1. **Reichweite:** selbst gehostet, eigener Kreis. Wer einen Server betreibt, gibt dessen Adresse weiter; in der App steht keine Adresse fest.
2. **Zutritt:** Steam-Login plus Beitrittscode des Betreibers (einmal je Steam-Account).
3. **Team-Erkennung:** gegenseitige Meldung der Apps. Der Server braucht dafür keinen Rust+-Account und bedient beliebig viele Teams.
4. **Geteilt wird:** getrackte Spieler, Kartenmarker und Zonen (die Anzeige „fremder“ Einträge ist in der App ein- und ausschaltbar), Basen mit Notizen und Türcodes (jede Base und jeder Türcode beim Anlegen „privat“ oder „geteilt“, nachträglich änderbar).

Das ersetzt aus `docs/PLAN.md` (Phase 4, „Anmeldung der App am Companion-Server“): „Zugang = Team im Spiel (`getTeamInfo` des Haupt-Accounts)“ und den „Einrichtungscode“. Es bleibt: Identität per Steam-OpenID, keine Rollen, Geräte-Token bis Widerruf.

## Schritte

Diese Spec baut das Fundament. Das Teilen selbst folgt in eigenen Specs, jeweils auf diesem Fundament:

- **RCP-0052 (diese):** Anmeldung, Beitrittscode, Geräte, Team-Meldung, Team-Beziehung, „Wer aus meinem Team nutzt den Server“.
- **RCP-0053:** getrackte Spieler je Team (Besitzer je Eintrag, Beobachtung mehrerer Battlemetrics-Server, Anzeige fremder Einträge schaltbar).
- **RCP-0054:** Kartenmarker und Zonen teilen.
- **RCP-0055:** Basen und Türcodes privat/geteilt.

## Grundsatz: Daten gehören ihrem Ersteller, sichtbar sind sie für das aktuelle Team

Es gibt am Server keinen festen „Team-Raum“ (Rust+ liefert keine Team-Kennung, und Teams ändern sich). Stattdessen:

- Jeder geteilte Eintrag gehört dem Nutzer, der ihn angelegt hat, und gilt für einen Rust-Server.
- Ein Nutzer sieht die geteilten Einträge aller Nutzer, mit denen er **gerade** in einer Team-Beziehung steht (siehe C). Verlässt jemand das Team, verschwinden seine Einträge bei den anderen und deren Einträge bei ihm; tritt er einem anderen Team bei, kommen seine Einträge mit.
- Keine Rollen: Wer einen geteilten Eintrag sieht, darf ihn auch ändern und löschen (Einzelheiten je Folgespec).

## Akzeptanzkriterien

### A. Anmeldung per Steam (Server)

- Voraussetzung: `RC_API_LISTEN` (RCP-0051), `RC_API_PUBLIC_URL=https://<host>[/<pfad>]` (die Adresse, unter der der Reverse-Proxy den Server zeigt; nur `https://`, Ausnahme `http://127.0.0.1`/`localhost` für Tests) und `RC_API_JOIN_CODE` (Beitrittscode, mindestens 8 Zeichen). Fehlt eines der beiden letzten, gibt es keine Anmeldung per Steam (`/api/v1/info` sagt das), der Rest läuft wie in RCP-0051.
- Ablauf (kein Geheimnis in einer Adresse):
  1. Die App erzeugt einen zufälligen Prüfwert (`verifier`, 32 Byte) und öffnet `GET <public>/auth/steam/start?challenge=<sha256(verifier), base64url>`.
  2. Der Server merkt sich einen Vorgang (zufällige `state`, `challenge`, 10 min gültig, höchstens 200 offene) und leitet zu `https://steamcommunity.com/openid/login` weiter (OpenID 2.0, `checkid_setup`, `identifier_select`, `return_to = <public>/auth/steam/return?state=<state>`, `realm = <public>`).
  3. Rücksprung `GET /auth/steam/return`: Der Server prüft `state` (bekannt, unbenutzt), `openid.mode = id_res`, `openid.op_endpoint`, `openid.return_to` (genau die eigene Adresse samt `state`), `openid.claimed_id` (`^https://steamcommunity\.com/openid/id/(7656\d{13})$`) und `openid.response_nonce` (höchstens 5 min alt, nie zweimal), dann bei Steam mit `check_authentication` (POST an `https://steamcommunity.com/openid/login`, 10 s, keine Weiterleitung, Antwort enthält `is_valid:true`). Erst danach gilt die SteamID.
  4. Der Server leitet auf `<public>/auth/done?state=<state>` weiter (schlichte Seite „Anmeldung abgeschlossen, dieses Fenster schließt sich“ bzw. bei Fehler ein fester Text ohne Einzelheiten).
  5. Die App erkennt `/auth/done`, schließt das Fenster und ruft `POST /api/v1/auth/token` mit `{ "state", "verifier", "device": "<Name des Geräts>", "joinCode": "<nur beim ersten Mal>" }`. Der Server prüft `sha256(verifier) = challenge`, den Vorgang (einmalig, 10 min), und – wenn der Steam-Account noch nicht zugelassen ist – den Beitrittscode (Vergleich in konstanter Zeit). Antwort: `{ "token": "rc_…", "steamId": "…", "device": "…" }`. Fehlt der Code beim ersten Mal oder ist er falsch: 403 `join_code` (der Vorgang bleibt für höchstens 3 Versuche gültig, damit ein Tippfehler keinen neuen Steam-Login braucht).
- Zugelassene Steam-Accounts stehen in `api_users` (SteamID, zugelassen am, zuletzt gesehen, gesperrt). Geräte-Token wie in RCP-0051 (`api_tokens`, nur Hash), jetzt mit `user_id`. Token von der Kommandozeile (ohne Nutzer) gelten weiter wie in RCP-0051.
- Grenzen: Anmeldeversuche je Adresse (nach der Regel aus RCP-0051: ohne gültiges Token), falsche Beitrittscodes je Vorgang und insgesamt je Stunde; alle Antworten auf `/auth/*` ohne Zwischenspeicherung, mit `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'`.
- Neues Netzziel des Servers: `steamcommunity.com/openid/login` (nur bei einer Anmeldung).
- Kommandozeile: `node dist/main.js user list` (SteamID, Geräte, zuletzt gesehen), `user block <SteamID>` (sperrt den Account und widerruft seine Geräte), `user unblock <SteamID>`.

### B. Eigene Geräte

- `GET /api/v1/me`: eigene SteamID, Name des Geräts, eigene Geräte (Name, angelegt, zuletzt benutzt), Stand der Team-Meldung je Rust-Server (siehe C).
- `DELETE /api/v1/me/devices/<id>`: eigenes Gerät widerrufen (auch das, mit dem man fragt: „Abmelden“).

### C. Team-Meldung und Team-Beziehung

- Die App meldet je Rust-Server ihr Team aus Rust+: `PUT /api/v1/team` mit `{ "server": { "relay": "<Relay-ID>", "name": "<Servername>" }, "members": [{ "steamId": "…", "name": "…" }], "leader": "<SteamID>" }` (höchstens 64 Mitglieder; ein Spieler ohne Team meldet nur sich selbst). Der Server lehnt eine Meldung ab, in der die eigene, per Steam geprüfte SteamID nicht vorkommt (dann ist in der App ein anderer Steam-Account gekoppelt als angemeldet; die App sagt das).
- Gespeichert je Nutzer und Rust-Server nur die **letzte** Meldung (`api_team_reports`): Zeitpunkt, Servername und die Mitglieder. **SteamIDs von Mitgliedern, die selbst nicht angemeldet sind, speichert der Server nur als HMAC-SHA-256 mit einem Schlüssel des Servers** (im Datenordner erzeugt, nie herausgegeben); Namen fremder Mitglieder speichert er nicht. Die Relay-ID ist die Kennung des Rust-Servers am Companion-Server; sie steht in keiner Antwort.
- **Team-Beziehung:** Zwei Nutzer U und V stehen auf einem Rust-Server in einer Team-Beziehung genau dann, wenn die letzte Meldung von U für diesen Server V enthält **und** die letzte Meldung von V für diesen Server U enthält, und beide Meldungen jünger als 30 Tage sind. Eine einseitige Behauptung genügt nie.
- Die App meldet nach der Anmeldung, bei jeder Änderung des Teams (Beitritt, Austritt, Leader) und sonst höchstens alle 15 min, nur mit bestätigter Rust+-Verbindung und nur für den aktiven Server. Der Server begrenzt Meldungen je Nutzer.
- `GET /api/v1/team?relay=<Relay-ID>`: die eigene Meldung (Alter) und die Nutzer, mit denen gerade eine Team-Beziehung besteht (`steamId`, Name aus der eigenen Meldung, zuletzt gesehen). Nichts über Nutzer anderer Teams, auch nicht ihre Zahl.
- **Der Bot als Teilnehmer:** Hat der Companion-Server selbst einen gekoppelten Rust+-Account (Betrieb mit Piscord wie bisher), gilt dessen Haupt-Account als Nutzer, und sein Team aus `getTeamInfo` (`team.ts`) als dessen Meldung für den aktiven Server (vom Server selbst gelesen, alle 15 s frisch). So gehört, was über Piscord angelegt wird, zum Team des Haupt-Accounts.
- **Zugriff auf die Trackerliste aus RCP-0051** (bis RCP-0053 sie je Team führt): Ein per Steam angemeldetes Gerät darf die Endpunkte `/api/v1/tracker…` nur nutzen, wenn sein Nutzer auf dem aktiven Server des Bots in einer Team-Beziehung mit dessen Haupt-Account steht; sonst 403 `no_team`. Token von der Kommandozeile wie bisher.

### D. App

- Einstellungen „Companion-Server“: Adresse eintragen, „Mit Steam anmelden“ (eigenes Fenster wie beim Koppeln: eigene Sitzung nur im Speicher, Sandbox, kein Preload, Titelzeile zeigt den Host; erlaubt sind nur die Adresse des Servers und `steamcommunity.com`/die Seiten, auf die Steam beim Anmelden weiterleitet; die App liest aus dem Fenster nichts außer dem Erreichen von `/auth/done`), Feld „Beitrittscode“ (nur beim ersten Mal nötig; die App fragt nach, wenn der Server `join_code` meldet). „Abmelden“ widerruft das eigene Gerät am Server und löscht das Token lokal. Das Eintragen eines Tokens von Hand (RCP-0051) bleibt als „Erweitert“.
- Die App zeigt: angemeldet als (Steam-Name aus der Kopplung, SteamID gekürzt), Gerät, und „Dein Team am Companion-Server“: wer aus dem Team den Server ebenfalls nutzt, wer nicht (aus der eigenen Rust+-Teamliste: „nutzt den Companion-Server nicht“), Alter der eigenen Meldung. Ohne Team-Beziehung zum Bot erklärt die Ansicht „Spieler & Tracker“, warum die Liste des Servers nicht gilt (RCP-0053 ändert das).
- Stimmt die per Steam angemeldete SteamID nicht mit dem in der App gekoppelten Rust+-Account überein, meldet die App kein Team und sagt, was zu tun ist.
- Die App schickt an den Companion-Server: die Relay-ID und den Namen des aktiven Rust-Servers und die SteamIDs und Namen der Mitglieder des eigenen Teams. **Das ist neu** (bisher verließ keine SteamID aus Rust+ die App) und steht in der Oberfläche beim Anmelden und in `CLAUDE.md`. Nie: Rust+-Token, Spieler-Token, Positionen, SteamIDs von Spielern außerhalb des eigenen Teams.
- Probe-Modus: gestellter Server mit Anmeldung (lokale Seite statt Steam), zweiter gestellter Nutzer im Team, Auslöser für „anderer Account“, „Beitrittscode falsch“, „aus dem Team entfernt“. Rauchtest.

## Grenzen (hart)

- Der Rust+-Token und die Spieler-Token verlassen die App nie. Der Server verfolgt über Rust+ niemanden.
- Der Server gibt SteamIDs nur an Nutzer heraus, die mit dem Betreffenden in einer Team-Beziehung stehen (und dem Betreffenden selbst).
- Kein Zugang ohne Steam-Anmeldung und Beitrittscode (oder ein Token von der Kommandozeile). Der Beitrittscode steht nie im Log.
- `packages/core` nur additiv; der Bot ohne `RC_API_LISTEN` verhält sich wie heute, mit `RC_API_LISTEN` ohne `RC_API_PUBLIC_URL`/`RC_API_JOIN_CODE` wie nach RCP-0051.
- Keine neue Abhängigkeit für OpenID (wenige Anfragen mit `fetch`).

## Bekannte Grenzen der gegenseitigen Meldung

- Eine Meldung stammt aus der App und ist nicht beweisbar. Die Gegenseitigkeit verhindert, dass sich jemand in ein fremdes Team hineinbehauptet; sie verhindert nicht, dass zwei angemeldete Nutzer sich absprechen und gegenseitig als Team melden. Das ist gewollt harmlos: Sie teilen dann nur ihre eigenen Daten miteinander.
- Wer aus dem Team entfernt wird, verliert die Beziehung zu einem Mitglied erst, wenn dessen App das nächste Mal meldet. Zu Mitgliedern, deren App danach nicht läuft, bleibt sie bis dahin bestehen (höchstens 30 Tage).
- Der Bot als Teilnehmer meldet selbst und laufend; ist er im Team, endet die Beziehung zu ihm binnen Sekunden.

## API: Antworten (Serverseite, Stand der Umsetzung)

Vertrag für die App (Abschnitt D). Gilt nur, wenn der Server mit `RC_API_PUBLIC_URL` und `RC_API_JOIN_CODE` läuft; sonst verhält er sich genau wie in RCP-0051 (alle Wege unten ohne Token: 401 wie jeder andere Pfad; `/api/v1/me` und `/api/v1/team` mit Token der Kommandozeile: 404). JSON-Antworten und Fehlerform wie in RCP-0051 (`{ "error", "text" }`), Zeiten in ms seit Epoche.

**Pfade und Reverse-Proxy:** Der Server sieht Pfade immer ab der Wurzel (`/api/…`, `/auth/…`). Läuft er unter einem Unterpfad (`RC_API_PUBLIC_URL=https://host/rc`), schneidet der Proxy `/rc` ab (Caddy `handle_path /rc/*`, nginx `location /rc/ { proxy_pass http://127.0.0.1:8787/; }`); so war es für die App schon mit RCP-0051 nötig. Den Pfadteil nutzt der Server nur für die Adressen, die er selbst baut (`return_to`, `realm`, Weiterleitung auf `/auth/done`, Pfad des Cookies). Die App nimmt als Basis immer die eingetragene Adresse samt Pfad.

**Kopfzeilen unter `/auth/` und auf `/api/v1/auth…`:** `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`; Seiten als `text/html; charset=utf-8`. Diese Wege brauchen kein Token und belasten den Eimer je Adresse (RCP-0051: 120 Vorrat, 2 je Sekunde; darüber 429 mit `Retry-After`).

**`GET /api/v1/auth`** (ohne Token) → 200

```json
{ "name": "rust-companion", "api": 1, "login": { "steam": true } }
```

Ohne Anmeldung: 401 wie jeder Pfad ohne Token. Die App erkennt daran, ob sie „Mit Steam anmelden“ anbieten kann (401: nur Token von Hand).

**`GET /auth/steam/start?challenge=<base64url(sha256(verifier))>`** (ohne Token; `verifier` 32 Zufallsbytes, base64url ohne `=`, 43 Zeichen; `challenge` ebenso 43 Zeichen)

- 302 nach `https://steamcommunity.com/openid/login?openid.ns=http://specs.openid.net/auth/2.0&openid.mode=checkid_setup&openid.return_to=<public>/auth/steam/return?state=<state>&openid.realm=<public>&openid.identity=…identifier_select&openid.claimed_id=…identifier_select` mit `Set-Cookie: rc_login=<zufällig>; Path=<pfad>/auth/; Max-Age=600; HttpOnly; SameSite=Lax; Secure` (`Secure` nur bei `https://`).
- 400 Seite „Anmeldung fehlgeschlagen …“ (Challenge fehlt oder falsche Form), 503 Seite mit `Retry-After: 60` (200 Vorgänge offen).

**`GET /auth/steam/return?state=…&openid.…`** (Steam leitet hierher; die App tut nichts)

- 302 nach `<public>/auth/done?state=<state>` und `Set-Cookie: rc_login=; …; Max-Age=0`, im Erfolg wie im Fehler (Vorgang bekannt). Unbekannter oder abgelaufener `state`: 400 Seite „Anmeldung fehlgeschlagen. Bitte in der App erneut versuchen.“

**`GET /auth/done?state=…`** → 200 Seite „Anmeldung abgeschlossen, dieses Fenster schließt sich.“ (Steam hat bestätigt) oder „Anmeldung fehlgeschlagen. Bitte in der App erneut versuchen.“ (sonst; keine Einzelheiten). Die App erkennt das Erreichen dieser Adresse, nimmt `state` aus ihr und schließt das Fenster; ob die Anmeldung gelang, sagt erst `POST /api/v1/auth/token`.

**`POST /api/v1/auth/token`** (ohne Token) mit `{ "state": "…", "verifier": "…", "device": "Laptop", "joinCode": "…" }` (`joinCode` nur beim ersten Mal; `device` 1 bis 32 druckbare Zeichen nach Bereinigung, Eingabe höchstens 200)

- 200 `{ "token": "rc_…", "steamId": "76561198000000001", "device": "Laptop" }`
- 403 `{ "error": "join_code", "text": "Beitrittscode nötig (nur bei der ersten Anmeldung)", "attemptsLeft": 3 }` bzw. `"text": "Beitrittscode falsch"` mit `attemptsLeft` 2, 1 und beim dritten falschen `"Beitrittscode falsch; bitte neu anmelden"`, `attemptsLeft: 0` (danach ist der Vorgang weg). Ein fehlender Code zählt nicht als Versuch.
- 403 `{ "error": "login_failed", "text": "Anmeldung ungültig oder abgelaufen; bitte neu anmelden" }`: Vorgang unbekannt, abgelaufen (10 min ab Start), schon eingelöst, nicht von Steam bestätigt oder falscher `verifier` (verbraucht den Vorgang).
- 403 `{ "error": "blocked", "text": "Dieser Steam-Account ist am Companion-Server gesperrt" }`
- 409 `{ "error": "too_many_devices", … }` (20 Geräte je Steam-Account)
- 429 `rate_limited` mit `Retry-After` (falsche Beitrittscodes insgesamt 20 je Stunde erreicht; der Vorgang bleibt), 400 `bad_request`, 413, 415.

**`GET /api/v1/info`** (mit Token) wie RCP-0051, zusätzlich `"login": { "steam": true }`; ohne Anmeldung fehlt das Feld (kein `"steam": false`, damit die Antwort ohne die neuen Variablen genau die aus RCP-0051 bleibt). `device` ist bei Geräten von Nutzern der beim Anmelden übergebene Name.

**`GET /api/v1/me`** → 200

```json
{
  "steamId": "76561198000000001",
  "device": { "id": 2, "name": "Laptop" },
  "devices": [
    { "id": 2, "name": "Laptop", "createdAt": 1797069600000, "lastUsed": 1797069660000, "current": true },
    { "id": 3, "name": "PC", "createdAt": 1797069660000, "lastUsed": null, "current": false }
  ],
  "teams": [
    {
      "server": "Mein Rust-Server",
      "reportedAt": 1797069600000,
      "ageMs": 60000,
      "valid": true,
      "members": 3,
      "teammates": 1
    }
  ],
  "tracker": { "allowed": true }
}
```

`teams`: eigene letzte Meldung je Rust-Server, jüngste zuerst (höchstens 50), `valid` = jünger als 30 Tage, `teammates` = Zahl der Teilnehmer mit Team-Beziehung. `tracker.allowed`: darf `/api/v1/tracker…` nutzen (Team-Beziehung zum Haupt-Account des Bots auf dessen aktivem Server). Token der Kommandozeile: `{ "steamId": null, "device": { "id": 1, "name": "laptop" }, "devices": [], "teams": [], "tracker": { "allowed": true } }`.

**`DELETE /api/v1/me/devices/<id>`** → 200 `{ "result": "revoked", "device": { "id": 3, "name": "PC" } }`; auch das fragende Gerät („Abmelden“, danach 401). 404 `not_found` für fremde, widerrufene und unbekannte Nummern (gleiche Antwort). Token der Kommandozeile: 403 `{ "error": "no_user", "text": "Token von der Kommandozeile gehört keinem Steam-Account" }`. Zählt zur Grenze für Änderungen je Token.

**`PUT /api/v1/team`** mit

```json
{
  "server": { "relay": "<Relay-ID>", "name": "Mein Rust-Server" },
  "members": [
    { "steamId": "76561198000000001", "name": "Alice" },
    { "steamId": "76561198000000002", "name": "Bob" }
  ],
  "leader": "76561198000000001"
}
```

- 200 mit derselben Form wie `GET /api/v1/team` (Stand nach dem Speichern).
- 422 `{ "error": "wrong_account", "text": "Deine SteamID steht nicht in der Meldung: in der App ist ein anderer Steam-Account gekoppelt als angemeldet" }`
- 400 `bad_request`: `server` fehlt, `relay` nicht 1 bis 128 druckbare ASCII-Zeichen ohne Leerzeichen, `name` kein Text oder über 200 Zeichen, `members` leer oder über 64, `steamId` keine SteamID64 (`7656` + 13 Ziffern), doppelte SteamID, `members[].name` kein Text oder über 200, `leader` weder weggelassen/`null`/`""`/`"0"` noch ein gemeldetes Mitglied.
- 403 `no_user` (Token der Kommandozeile), 413 (Rumpf über 16 KiB), 415, 429 `rate_limited` (je Nutzer 20 Meldungen Vorrat, eine je 30 s Nachschub; zählt nicht zur Grenze für Änderungen).

**`GET /api/v1/team?relay=<Relay-ID>`** → 200

```json
{
  "server": "Mein Rust-Server",
  "report": { "at": 1797069600000, "ageMs": 60000, "valid": true, "members": 2 },
  "validDays": 30,
  "teammates": [
    { "steamId": "76561198000000002", "name": "Bob", "lastSeen": 1797069650000, "bot": false, "leader": false },
    { "steamId": "76561198000000009", "name": "Dora", "lastSeen": 1797069655000, "bot": true, "leader": true }
  ]
}
```

- Ohne eigene Meldung für diesen Server: `"server": null, "report": null, "teammates": []`. Über 30 Tage alt: `valid: false`, `teammates: []`.
- `teammates`: nur Teilnehmer mit Team-Beziehung (sonst nichts über andere, auch nicht ihre Zahl), nach Namen sortiert. `name` ist der Name im Spiel aus der Meldung des Teilnehmers selbst (beim Bot aus dessen Team-Stand). `lastSeen`: späteres von „Gerät zuletzt benutzt“ und „zuletzt gemeldet“; beim Bot der Zeitpunkt seines Team-Stands. `bot: true`: der Haupt-Account des Bots (meldet sich der Haupt-Account auch selbst per Steam an, steht er einmal mit `bot: true`). `leader`: Leader laut eigener Meldung.
- 400 (`relay` fehlt, doppelt oder falsche Form), 403 `no_user`. Die Relay-ID steht in keiner Antwort.

**`/api/v1/tracker…`** (RCP-0051) mit dem Gerät eines Nutzers ohne Team-Beziehung zum Haupt-Account des Bots auf dessen aktivem Rust-Server: 403 `{ "error": "no_team", "text": "Kein gemeinsames Team mit dem Rust+-Account des Servers auf dessen aktivem Rust-Server" }` (alle fünf Endpunkte, vor jeder anderen Prüfung des Wegs). Token der Kommandozeile wie bisher.

## Umsetzung Serverseite

2026-12-13, Abschnitte A, B, C, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet). Abschnitt D (App) siehe „Umsetzung App“ und deren Nacharbeit.

- **Neu:** `apps/bot/src/login.ts` (`createLogin`: Start, Rücksprung samt allen Prüfungen, `done`, Token; `parsePublicUrl`; `DEFAULT_LOGIN_LIMITS`) · `apps/bot/src/steam-openid.ts` (Port `SteamOpenId`, echte Rückfrage `steamOpenId(fetch)`, `isValidResponse`) · `apps/bot/src/users.ts` (`createUserStore`, `runUserCli`, `userCommand`, `STEAM_ID_RE`) · `apps/bot/src/teams.ts` (`createTeams` mit `report`, `own`, `ownAll`, `teammates`, `withBot`, `botStand`; `loadTeamKey`; `TEAM_VALID_MS`, `BOT_STAND_MAX_MS`, `TEAM_MEMBERS_MAX`, `TEAM_SERVERS_MAX`) · Tabellen `api_users`, `api_team_reports`, Spalte `api_tokens.user_id`, Migration `packages/core/drizzle/0015_clumsy_lethal_legion.sql` (nur `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE … ADD`) · Tests `test/rcp-0052-companion-login.test.ts`, `test/rcp-0052-companion-team.test.ts`, `test/rcp-0052-companion-login-process.test.ts`, Hilfen `test/helpers/companion-login.ts`.
- **Geändert:** `apps/bot/src/api.ts` (Option `account`; Wege ohne Token; `/me`, `/me/devices/<id>`, `/team`; Zugriffsregel Tracker; `info.login`; Eimer je Token nach Token-ID statt Name) · `apps/bot/src/tokens.ts` (`verify` liefert `userId`, Geräte gesperrter Nutzer gelten nie; `issue`; `token add|list|revoke` nur für Token ohne Nutzer; „zuletzt gesehen“ des Nutzers geht mit `last_used`; `withDataDb` für beide Kommandozeilen) · `apps/bot/src/config.ts` (`RC_API_PUBLIC_URL`, `RC_API_JOIN_CODE`, `login`, `loginMissing`) · `apps/bot/src/service.ts` (Aufbau mit Anmeldung, `team.key`, Team-Takt auch ohne Piscord bei eingeschalteter Anmeldung, Logzeile) · `apps/bot/src/main.ts` (`user …`) · `packages/core/src/team.ts` (additiv: `current()`, Stand merkt die SteamID der Verbindung) · `packages/core/src/app.ts` (additiv: `App.team` (`AppTeam`)) · `test/rcp-0027-kern.test.ts` (Liste der Dateien in `apps/bot/src` um die vier neuen ergänzt; der Auftrag legt sie in den Bot) · `deploy/README.md` · `CLAUDE.md` · `docs/PLAN.md`.
- **Festlegungen:**
  - **Pfadteil der öffentlichen Adresse:** Der Proxy schneidet ihn ab (siehe „API: Antworten“). Grund: RCP-0051 setzte das schon voraus (der Server kennt nur `/api/v1/…`); ein zweiter Weg (Pfad durchreichen) wäre mehrdeutig, sobald der Pfadteil selbst mit `/api` oder `/auth` beginnt. `RC_API_PUBLIC_URL`: nur `https://` (`http://` für 127.0.0.1, localhost, [::1]), ohne Zugangsdaten, `?`, `#`, Kodierung, `.`/`..` im Pfad; Pfad aus `[A-Za-z0-9._~-]`, Schrägstrich am Ende fällt weg. `RC_API_JOIN_CODE`: 8 bis 128 druckbare Zeichen (getrimmt); falsche Form: Exit 2, die Meldung nennt den Wert nicht. Eine der beiden ohne `RC_API_LISTEN`: Exit 2. Nur eine gesetzt: Anmeldung aus, Logzeile `api: Anmeldung per Steam aus (<fehlende> fehlt)`. Mit beiden: `api: Anmeldung per Steam an, öffentliche Adresse <Adresse>`.
  - **Zusätzlich zur Spec: Cookie bindet den Vorgang an den Browser.** Ohne Bindung könnte ein Angreifer einen Vorgang starten (er kennt `state` aus der Weiterleitung und den eigenen `verifier`), dem Opfer die Steam-Adresse schicken und nach dessen Anmeldung das Token für dessen SteamID einlösen. Der Start setzt `rc_login` (32 Zufallsbytes, gespeichert nur als SHA-256), der Rücksprung verlangt es (Vergleich in konstanter Zeit). `SameSite=Lax` reicht, weil Steam per Weiterleitung (GET, oberste Ebene) zurückkommt. Für die App: Das Login-Fenster muss Cookies annehmen (eine Sitzung im Speicher tut das).
  - **Prüfungen des Rücksprungs** (in dieser Reihenfolge; jede Ablehnung ohne Rückfrage bei Steam): Vorgang bekannt, nicht abgelaufen, noch nicht zurückgekehrt (ein zweiter Rücksprung ändert nichts und fragt Steam nicht); Cookie; kein `openid.*`-Feld und kein `state` doppelt; `openid.ns` = OpenID 2.0, `mode` = `id_res`; `op_endpoint` = `https://steamcommunity.com/openid/login`; `return_to` gleich der selbst gebauten Adresse samt `state`; `claimed_id` passt auf `^https://steamcommunity\.com/openid/id/(7656\d{13})$` und `identity` ist gleich; `signed` enthält `op_endpoint`, `claimed_id`, `identity`, `return_to`, `response_nonce`, `assoc_handle`, und `sig`, `assoc_handle` sind da (sonst prüfte Steam die übrigen Felder nicht mit); Nonce höchstens 5 min alt, höchstens 60 s in der Zukunft, nie zuvor gesehen (gemerkt bis sicher abgelaufen, höchstens 5000, voll = Ablehnung). Danach `check_authentication`: alle `openid.*`-Felder, `mode` ersetzt, POST, 10 s, `redirect: 'error'`, Antwort höchstens 64 KiB, gültig nur mit einer Zeile genau `is_valid:true`. Eine Ablehnung macht den Vorgang ungültig.
  - **Zugelassen wird erst beim Einlösen** (`POST /api/v1/auth/token`), nie beim Rücksprung: Bis Steam bestätigt hat, ist jede Antwort für zugelassene und unbekannte Accounts gleich.
  - **Beitrittscode:** Vergleich der SHA-256 beider Codes mit `timingSafeEqual`. Ein fehlender Code zählt nicht als Versuch (die App darf zuerst ohne fragen). Drei falsche je Vorgang, insgesamt 20 falsche je Stunde (gleitend); ist die Grenze erreicht, wird gar nicht mehr verglichen (429). Nie im Log; im Log steht nur der Grund `beitrittscode`.
  - **Geräte:** Name des Geräts aus der App (bereinigt, 32 Zeichen, nicht eindeutig), höchstens 20 je Nutzer. Im Log nur `Nutzer #<id>` und `Gerät #<id>` (der Name ist eine Eingabe der App). Die Tabelle der Token ist dieselbe; `token add|list|revoke` betrifft nur Token der Kommandozeile, Geräte von Nutzern verwaltet `user …` und `DELETE /api/v1/me/devices/<id>`. Ohne Anmeldung (Variablen wieder entfernt) gelten Geräte von Nutzern nicht (401), die Zeilen bleiben.
  - **Sperren:** `user block <SteamID>` setzt `blocked_at` und widerruft alle Geräte in einer Transaktion; `verify` lässt Geräte gesperrter Nutzer zusätzlich nie gelten. `user unblock` hebt nur die Sperre auf: die Zulassung bleibt (keine neue Eingabe des Codes), die Geräte bleiben widerrufen. Unbekannte SteamIDs lassen sich nicht vorab sperren (Exit 1). Gesperrte Nutzer haben und sind keine Teamkollegen.
  - **Team-Meldung:** gespeichert je Nutzer und Relay-ID nur die letzte (Zeitpunkt, Servername höchstens 100 Zeichen, HMAC-SHA-256 aller gemeldeten SteamIDs samt der eigenen, HMAC des Leaders, eigener Name höchstens 64 Zeichen). **Namen anderer Mitglieder speichert der Server gar nicht**, auch nicht die angemeldeter: der Name eines Teamkollegen kommt aus dessen eigener Meldung (Abweichung vom Wortlaut „Name aus der eigenen Meldung“; gleicher Inhalt, weil beide aus Rust+ stammen, und es bleibt kein Name eines Dritten liegen). Höchstens 50 Server je Nutzer (darüber fällt die älteste Meldung weg).
  - **HMAC-Schlüssel:** `team.key` im Datenordner, 32 Zufallsbytes, beim ersten Start mit Anmeldung angelegt (`O_EXCL`, 0600, bei jedem Start auf 0600 gesetzt), sonst nie. Nicht lesbar oder falsche Länge: Exit 2. Gegenseitigkeit: die Meldung von U enthält `HMAC(V.steamId)` und die von V `HMAC(U.steamId)`; ein später angemeldeter Nutzer wird in alten Meldungen erkannt, weil seine SteamID erst mit der Anmeldung bekannt ist und der HMAC dann passt. Wer den Schlüssel löscht, macht alle Meldungen wertlos (die Apps melden binnen 15 min neu). Den Schlüssel sichern wie `bot.key`.
  - **Schnittstelle für RCP-0053 bis RCP-0055:** `Teams.teammates(userId, relayId): Teammate[]` (`userId: number | null` – `null` nur für den Haupt-Account des Bots ohne eigene Anmeldung –, `steamId`, `name`, `lastSeen`, `bot`, `leader`) und `Teams.withBot(userId)`. Daten, die über Piscord angelegt werden, gehören dem Bot (`userId: null`, `bot: true`).
  - **Bot als Teilnehmer:** `App.team.current()` (Kern, additiv) liefert den letzten Stand von `getTeamInfo`/`teamChanged` samt der SteamID des Accounts der Verbindung, über die er kam, solange er zum aktiven Server gehört. Gilt im Bot höchstens 2 min (`BOT_STAND_MAX_MS`): Takt 15 s, ein Abbruch samt Wiederverbinden (5/15/60 s) reißt die Beziehung nicht sofort ab, ein Austritt aus dem Team (neuer Stand ohne den Nutzer) beendet sie sofort. Ohne gekoppelten Account oder ohne Verbindung kommt kein neuer Stand; nach 2 min gibt es keine Beziehung zum Bot mehr. Nach einem Serverwechsel sofort keine (der Kern verwirft den Stand). Der Stand wird nicht gespeichert. Mit Anmeldung läuft der Team-Takt (15 s) auch ohne Piscord; ohne Chat sendet `team.ts` nichts (`withoutChat`). Mit Piscord ändert sich nichts.
  - **Zugriffsregel Tracker:** Steam-Geräte nur, wenn `withBot` gilt: frischer Stand des Bots enthält die SteamID des Nutzers und die gültige Meldung des Nutzers für denselben Server enthält den Haupt-Account. Ist der Nutzer selbst der Haupt-Account, gilt sie immer.
  - **`/api/v1/info`** nennt die Anmeldung nur, wenn sie an ist (`login: { steam: true }`), damit die Antwort ohne die neuen Variablen unverändert bleibt; vor der Anmeldung fragt die App `GET /api/v1/auth` (ohne Token).
  - **Log** (Bereich `api`): `Nutzer #<n> mit Beitrittscode zugelassen`, `Nutzer #<n> angemeldet (Gerät #<m>)`, `Nutzer #<n>: Gerät #<m> abgemeldet`, Änderungen am Tracker als `Nutzer #<n> (Gerät #<m>): getrackt …`; abgelehnte Anmeldungen gesammelt höchstens einmal je Minute: `<k> Anmeldung(en) abgelehnt (<Gründe>)` mit festen Kennungen (`challenge`, `state`, `state_benutzt`, `cookie`, `doppelt`, `modus`, `endpunkt`, `return_to`, `claimed_id`, `signatur`, `nonce_zeit`, `nonce_doppelt`, `nonce_speicher`, `steam_ungueltig`, `steam_nicht_erreichbar`, `token_state`, `verifier`, `gesperrt`, `beitrittscode`, `beitrittscode_grenze`, `zu_viele_geraete`, `voll`). Nie: SteamID, Code, Token, `state`, `verifier`, Gerätename, Adresse.
  - **Speicher im Arbeitsspeicher:** Vorgänge (höchstens 200, 10 min), Nonces (höchstens 5000), Zeitpunkte falscher Codes (eine Stunde); ein Neustart verwirft offene Anmeldungen.
- **Tests:** `test/rcp-0052-companion-login.test.ts` (16): ganzer Ablauf samt Adresse zu Steam, Cookie, Kopfzeilen, Seite, Token, zweiter Login ohne Code, Log ohne Geheimnisse; `/api/v1/auth`; 16 abgelehnte Varianten der Antwort (falscher Endpunkt, fremde und falsche `claimed_id`, `identity` ≠ `claimed_id`, `return_to` eines anderen Vorgangs und eines anderen Hosts, `cancel`, Namensraum, unsigniert, ohne Signatur, alter/künftiger/kaputter Nonce, ohne/fremdes Cookie, doppeltes Feld) ohne Rückfrage bei Steam und mit gleicher Seite, `is_valid:false` und Steam nicht erreichbar; Nonce zweimal, `state` doppelt/unbekannt/abgelaufen, falscher Prüfwert, Formen, 200 offene Vorgänge; Beitrittscode (fehlt, falsch, drei Versuche, Grenze je Stunde, zugelassener Account unberührt, nie im Log, Quelltext des Vergleichs); gleiche Antworten für zugelassene und unbekannte Accounts vor der Bestätigung; Sperren/Entsperren und `user list`; Grenzen je Adresse, Geräte je Nutzer, Gerätename; Betrieb hinter einem echten kleinen Proxy unter `/rc`; `/me` (Nutzer und Token der Kommandozeile), eigene Geräte widerrufen (fremd = unbekannt, Abmelden, `no_user`); ohne Anmeldung wie RCP-0051 (auch Geräte von Nutzern aus früherer Zeit 401); Konfiguration; die echte `companionApi` der App liest `/info` mit `login`; echte Rückfrage mit gestelltem `fetch`; `return_to`/`realm` nur aus der Konfiguration (Quelltext). `test/rcp-0052-companion-team.test.ts` (8): Meldung samt Prüfungen und Grenzen (eigene ID fehlt 422, 64/65 Mitglieder, doppelt, Leader, Rumpf 16 KiB, je Nutzer 429, `no_user`); HMAC (keine Klartext-SteamID und kein fremder Name in der Tabelle, später angemeldeter Nutzer erkannt, anderer Schlüssel erkennt nichts); `team.key` 0600; Beziehung einseitig/beidseitig/andere Relay-ID/30 Tage genau/Austritt/gesperrt, nichts über andere Teams; `/me` je Server; Bot als Teilnehmer und Zugriffsregel (403 `no_team` für alle fünf Tracker-Wege, CLI unverändert, einseitig, anderer Server, Stand über 2 min, Austritt, der Haupt-Account selbst), Bot und gleicher Nutzer einmal; der Kern liefert über eine gestellte Relay-Verbindung ohne Piscord das Team des Haupt-Accounts, nach Serverwechsel nicht mehr. `test/rcp-0052-companion-login-process.test.ts` (5, `dist/main.js`): Start mit Anmeldung (Logzeile, `team.key` 0600, `/api/v1/auth`, Weiterleitung zu Steam, Code nie im Log), Konfigurationsfehler ohne den Code in der Meldung, nur eine Variable, ohne die Variablen keine Zeile und kein `team.key`, `user list|block|unblock` mit Exit-Codes.

## Offen / nicht geprüft (Serverseite)

- Steam-OpenID am echten Steam: nicht gelaufen (gestelltes Steam). Insbesondere ungeprüft: dass Steam `return_to` Zeichen für Zeichen zurückgibt (der Server vergleicht genau), dass `signed` die sechs verlangten Felder enthält, die Form von `response_nonce` und die Antwort von `check_authentication`.
- Kein Reverse-Proxy mit HTTPS ausprobiert (nur ein kleiner Proxy im Test, ohne TLS); ob Steam mit einem `realm` ohne Schrägstrich am Ende und mit Unterpfad umgeht, ist ungeprüft.
- Wer ohne Token in kurzer Zeit 200 Anmeldungen startet, sperrt neue Anmeldungen für bis zu 10 min (Grenze je Adresse hinter dem Proxy für alle gemeinsam). Bewusst so: begrenzter Speicher geht vor.
- Ob die Relay-ID je Rust-Server für alle Accounts dieselbe ist (siehe oben).
- Uhrabweichung zwischen Server und Steam beim Nonce: ±60 s in die Zukunft, 5 min in die Vergangenheit; mit NTP unkritisch.
- Ein gesperrter Nutzer bleibt mit seinen Meldungen in der Datenbank (sie zählen nicht). Löschen eines Nutzers samt Meldungen gibt es noch nicht.

## Offen / nicht geprüft

- Steam-OpenID am echten Steam (nicht automatisiert testbar; Tests mit gestelltem Steam).
- Ob die Relay-ID je Rust-Server für alle Accounts dieselbe ist (Annahme aus den Pairing-Daten: ja; sonst erkennt der Server zwei Meldungen nicht als denselben Rust-Server).

## Nachtrag: Nacharbeit Serverseite nach Review

2026-12-13, nach unabhängigem Sicherheits-Review des Stands `9c24063` (nicht committet). Geändert: `apps/bot/src/login.ts`, `api.ts`, `config.ts`, `service.ts`, `teams.ts`, `packages/core/src/team.ts` (additiv), `deploy/README.md`, Tests `test/rcp-0052-companion-login.test.ts` (Cookie-Name und Verdrängung angepasst), neu `test/rcp-0052-server-nacharbeit.test.ts`.

1. **Anmeldung ohne Token nicht billig blockierbar.** (a) `flowsMax` 2000: Der Eimer je Adresse (120 Vorrat, 2 je Sekunde) lässt in 10 min höchstens 1320 Starts zu. Ist der Speicher trotzdem voll, wird der älteste unbestätigte Vorgang verdrängt (erst gescheiterte, dann offene, dann gerade bei Steam nachfragende), nie ein von Steam bestätigter; nur wenn alle bestätigt sind: 503 wie bisher. (b) Rücksprung, `/auth/done` und `POST /api/v1/auth/token` mit **bekanntem** `state` laufen nicht über den Eimer der Adresse, sondern über eine Grenze des Vorgangs (30 Anfragen, darüber 429 mit `Retry-After: 60`); unbekanntes oder fehlendes `state`, der Start, `GET /api/v1/auth` und falsche Methoden weiter über den Eimer der Adresse. Der Token-Abruf liest dafür den Rumpf (höchstens 4 KiB) vor der Grenze.
2. **Erstzulassung nicht mit einem Account sperrbar.** Falsche Codes zählen zusätzlich je SteamID: nach 5 falschen (je 24 h) für diese SteamID 24 h keine Codeprüfung, Antwort 429 `rate_limited` mit `Retry-After` (Sekunden bis zum Ende der Sperre). Die Grenze insgesamt ist jetzt 100 je Stunde; ein Account erreicht sie nie (je 24 h höchstens 5). Zähler höchstens 10 000 SteamIDs, darüber fällt die am längsten nicht berührte weg (es braucht dafür verschiedene, von Steam bestätigte Accounts). Log-Grund `beitrittscode_account`.
3. **Cookie gegen Nachbar-Subdomains.** Bei `https://` heißt es `__Host-rc_login` mit `Path=/`, `Secure`, ohne `Domain` (vorher `rc_login` mit `Path=<pfad>/auth/`); bei `http://` (127.0.0.1/localhost) wie bisher `rc_login` mit `Path=<pfad>/auth/`. Kommen im Rücksprung mehrere Cookies dieses Namens an oder keines: Ablehnung (`cookie`). Für die App: nichts zu tun, solange das Login-Fenster Cookies annimmt.
4. **`GET /api/v1/info`** für das Gerät eines Nutzers **ohne** Team-Beziehung zum Haupt-Account des Bots: `"server": null`, `"battlemetrics": { "enabled": <wie bisher>, "server": null }`, `"missing": []` (ohne Rückschluss). Mit Beziehung und für Token der Kommandozeile unverändert. Die App aus RCP-0051 liest die Form (getestet).
5. **Gesammelte Ablehnungen** (abgelehnte Anmeldungen und 401 ohne Token): Was in der Minute nach einer Logzeile kommt, schreibt ein Zeitgeber (`unref`) am Ende der Minute nach; `close()` der API schreibt den Rest und räumt die Zeitgeber auf.
6. **`team.key`:** Das README sagt jetzt, dass der Schlüssel neben der Datenbank liegt und der HMAC nur schützt, wenn die Datenbank allein abfließt. Neu `RC_API_TEAM_KEY_FILE=<absoluter Pfad>` (nur mit `RC_API_LISTEN`, nur wirksam mit Anmeldung; der Ordner muss bestehen; Datei wird wie bisher mit 0600 angelegt). Falsche Form: Exit 2.
7. **Kein Mischstand im Team-Stand (`team.ts`):** Die SteamID der Verbindung wird vor `getTeamInfo` bzw. beim Eintreffen von `teamChanged` gelesen; hat sie sich bis zum Übernehmen geändert, bleibt der Stand ohne SteamID (`App.team.current()` liefert dann nichts, bis der nächste Stand kommt). Ereignisse und Karte in Piscord unverändert.
8. **Sicherheits-Kopfzeilen auch bei 414 und 500** auf `/auth/…` und `/api/v1/auth…`.

**Geänderte Antwortformen:** Cookie-Name und -Pfad (Punkt 3); `/info` für Nutzer ohne Beziehung (Punkt 4); neue 429 auf Rücksprung/`done`/Token bei mehr als 30 Anfragen je Vorgang und beim Token-Abruf bei gesperrter SteamID; 503 beim Start nur noch, wenn 2000 bestätigte Vorgänge offen sind.

**Tests:** `test/rcp-0052-server-nacharbeit.test.ts` (15): Grenzen-Rechnung für 2000 Vorgänge; leerer Eimer der Adresse, ein begonnener Vorgang kommt mit Standardgrenzen zu Ende, unbekanntes `state` 429; Grenze je Vorgang; ein Angreifer-Account erschöpft sein Kontingent, ein anderer neuer Nutzer wird zugelassen, nach 24 h wieder; Speicher der Zähler; `__Host-` mit Path=/ ohne Domain, zwei Cookies abgelehnt, alter Name bei https abgelehnt; http wie bisher; `/info` ohne/mit Beziehung, CLI, echte `companionApi`; Zeitgeber der gesammelten Ablehnungen (falsche Uhr) und 401 beim Schließen; `RC_API_TEAM_KEY_FILE`; Wechsel des Accounts während `getTeamInfo`; 414/500 mit Kopfzeilen; Tracker nach `user block` bei frischem Bot-Stand; Token-Abruf während der Rückfrage bei Steam (abgelehnt, Vorgang bleibt, danach 200). Angepasst in `rcp-0052-companion-login.test.ts`: Cookie-Erwartung (Punkt 3) und der Test „zu viele offene Vorgänge“ (jetzt: drei bestätigte belegen alles, dann 503; nach dem Einlösen eines wieder 302).

## Umsetzung App (Abschnitt D)

2026-12-13, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet), gegen den Stand der Serverseite samt Nacharbeit oben. `apps/bot` und `packages/core` unverändert.

- **Neu:** `apps/desktop/src/main/companion-login.ts` (`captureCompanionLogin`, das Anmelde-Fenster; nur aus `index.ts`) · `apps/desktop/src/main/companion-login-url.ts` (`companionDoneState`, `companionNavAllowed`; ohne Electron, getestet) · Test `test/rcp-0052-desktop-companion.test.ts`.
- **Geändert:** `companion-api.ts` (`companionPublicApi` mit `auth`/`exchange` ohne Token; `companionApi` zusätzlich `me`, `revokeDevice`, `reportTeam`, `team`; strenge Prüfung `parseMe`, `parseTeam`, `parseIssued`, `parseAuth`; `attemptsLeft` in `CompanionError.detail`; `steamStartUrl`) · `companion.ts` (Anmeldung, Beitrittscode, Abmelden, Geräte, Team-Meldung `teamReport`, Stand `CompanionState.login`/`account`, `TrackerRemoteState.noTeam`) · `core.ts` (Port `companionLogin`, `self`, `connected`; jeder Team-Stand aus `overview.onTeam` geht an `companion.team`) · `bridge.ts`, `preload/index.ts`, `shared/api.ts` (fünf Kanäle, nur Hauptfenster) · `index.ts` (echte Ports, Probe `companion`) · `fake.ts` (`createFakeCompanion` mit Anmeldung, Nutzern, Geräten, Team, Bot) · `renderer/views/SettingsView.tsx` (Abschnitt „Companion-Server“) · `renderer/views/TrackerView.tsx` (Hinweis `no_team`) · `renderer/styles.css` · Rauchtest.
- **Festlegungen:**
  - **Ports:** Die Anmeldung kommt als eigener Port `CompanionLoginPorts` (`public`, `account`, `window`) neben dem bisherigen `companionApi`. Ohne ihn (ältere Tests, alle bisherigen Aufrufer) gibt es keine Anmeldung per Steam, alles bleibt wie in RCP-0051. Grund: `CompanionApi` bleibt unverändert, die Tests von RCP-0051 laufen ohne Anpassung.
  - **Ablauf:** `GET /api/v1/auth` (401 = keine Anmeldung, Hinweis auf „Erweitert“), dann Prüfwert (32 Zufallsbytes base64url, nur im Hauptprozess) und Fenster mit `steamStartUrl`, dann `POST /api/v1/auth/token`. Steht im Feld „Beitrittscode“ schon etwas, geht es gleich mit (der Server prüft ihn nur bei einem neuen Account); sonst fragt die App nach `join_code` nach. Der offene Vorgang (Adresse, `state`, Prüfwert, Gerätename) bleibt nur im Speicher und gilt 10 min ab Start wie am Server; „Weiter“ löst ohne neues Fenster ein, „Abbrechen“ verwirft. Bei `attemptsLeft: 0`, `login_failed`, `blocked`, `too_many_devices` ist der Vorgang weg; bei Netzfehler und 429 bleibt er. Der Code steht nach dem Absenden in keinem Feld, keinem Stand, keinem Log.
  - **Gerätename:** Eingabe in der Oberfläche (höchstens 32 Zeichen); leer: „Desktop-App“. Der Rechnername geht nicht hinaus (er nennt oft Person oder Firma).
  - **Gespeichert:** `desktopServerToken` bekommt `via: 'steam'` und die angemeldete `steamId` (bei Token von Hand `via: 'token'`; alte Zeilen ohne `via` gelten als Token von Hand). Löschen wie bisher mit `secure_delete` und geleertem WAL. Geräte, Team-Stand und Antworten von `/me` und `/team` nur im Speicher.
  - **Anmelde-Fenster:** wie das Login-Fenster der Kopplung (Sitzung nur im Speicher, ohne Präfix `persist:`, Sandbox, kein Preload, kein Node, Titelzeile mit dem Host, Seitentitel unterdrückt) und zusätzlich: Navigation des Hauptrahmens (`will-navigate`, `will-redirect`) nur unter der eingetragenen Adresse (gleicher Ursprung, Pfad gleich oder darunter) und zu `steamcommunity.com`, `steampowered.com` samt Unterdomänen (nur HTTPS, Standardport); sonst verhindert, nicht im Browser geöffnet. Keine neuen Fenster, Downloads werden abgebrochen, alle Berechtigungen abgelehnt (`setPermissionRequestHandler`, `setPermissionCheckHandler`). Das Ende erkennt die App nur an `<adresse>/auth/done` mit genau einem `state` der erwarteten Form; der Rücksprung dorthin wird abgefangen, die Seite selbst nicht geladen. Unterrahmen (etwa auf der Steam-Seite) sind nicht eingeschränkt; sie können den Hauptrahmen nicht wegführen. Die erlaubten Steam-Hosts sind eine Annahme (siehe unten).
  - **Vergleich der Accounts:** Angemeldete SteamID gegen `accounts.steamId` der Kopplung, ohne Anfrage. Weichen sie ab (oder lehnt der Server mit `wrong_account` ab), meldet die App nichts und sagt in den Einstellungen, was zu tun ist. Ohne Kopplung ebenso keine Meldung.
  - **Team-Meldung:** Grundlage ist jeder Team-Stand der Übersicht (`overview.onTeam`, also `getTeamInfo` alle 15 s und `teamChanged`), keine eigene Anfrage an Rust+. Gemeldet wird, wenn sich Mitglieder oder Leader geändert haben (Signatur aus Relay-ID, sortierten SteamIDs und Leader; Namensänderungen gehen mit der nächsten Meldung), sonst alle 15 min, nur bei bestätigter Verbindung (`link.ts`) und nur für den aktiven Server. Die eigene SteamID steht immer vorn (ohne Team: nur sie), höchstens 64, keine doppelten, nur SteamID64; Name aus Rust+ (höchstens 64 Zeichen, die SteamID als Ersatzname wird leer gesendet); Leader nur, wenn er in der Meldung steht, sonst `"0"`. Fehler: 429 pausiert nach `Retry-After`, `wrong_account` 15 min, sonst 1, 2, 4 … bis 15 min; 401 wie bei der Trackerliste („Token abgelehnt“). `api.reportTeam` baut den Rumpf aus genau diesen Feldern neu (was der Aufrufer sonst mitgibt, geht nicht hinaus).
  - **Abrufe:** `/me` und `/team?relay=` höchstens alle 60 s (im Takt von `watch()` über `companion.tick()`), dazu sofort nach Anmeldung, Meldung, Widerruf und „Jetzt abfragen“. Nach einer Meldung kommt `/me` (Freigabe der Trackerliste) gleich danach; war die Liste nicht freigegeben, holt die App sie danach sofort.
  - **„Dein Team am Companion-Server“:** je Mitglied der eigenen Rust+-Teamliste „nutzt den Companion-Server“ (Team-Beziehung laut `/team`) oder „nutzt den Companion-Server nicht“, Leader, „Bot des Servers“, zuletzt gesehen; man selbst nutzt ihn, sobald die eigene Meldung gilt. Teilnehmer mit Beziehung, die nicht mehr in der Teamliste stehen, als eigene Zeile. Alter der eigenen Meldung aus `ageMs` in eigener Uhr. Die Oberfläche bekommt keine SteamIDs der Mitglieder, nur Namen und Kennzeichen; die eigene angemeldete SteamID nur gekürzt („7656…0001“).
  - **`no_team`:** Lehnt der Server die Trackerliste mit 403 `no_team` ab, gilt sie nicht, auch nicht ihr letzter Stand: „Spieler & Tracker“ erklärt das (`tracker-remote-noteam`), ohne Liste, ohne „Spieler hinzufügen“, ohne Rückfall auf die eigene Liste; Gegner-Zeilen der Alarme und „Zuweisen …“ in den Kämpfen sind dann leer. Es ist kein Ausfall (Stand „angemeldet“, kein „nicht erreichbar“); der Abruf läuft im Takt weiter.
  - **Abmelden:** `DELETE /api/v1/me/devices/<eigene Nummer>` (Nummer aus `/me`), danach lokal löschen. Antwortet der Server 401 oder `not_found`, gilt das Gerät schon als ungültig und die App löscht lokal. Ist er nicht erreichbar, löscht die App nichts und verweist auf „Nur in der App entfernen“ unter „Erweitert“ (das Gerät bleibt dann am Server gültig). Mit Token von Hand ist „Abmelden“ das bisherige „Server entfernen“.
  - **Oberfläche:** Ohne Anmeldung zeigt der Abschnitt „Mit Steam anmelden“ (Adresse, Gerätename, Beitrittscode als Passwortfeld) mit dem Hinweis, was an den Server geht; das Token von Hand liegt unter „Erweitert“ (`<details>`, offen, wenn ein Token von Hand hinterlegt ist). Angemeldet: angemeldet als, Gerät, „Jetzt abfragen“, „Abmelden“ (mit Bestätigung), „Deine Geräte am Server“ mit „Widerrufen“ (mit Bestätigung, nicht für das eigene), „Dein Team am Companion-Server“. Die Kanäle der Anmeldung (`rc:companion-login|join|cancel|logout|revoke`) beantwortet nur das Hauptfenster.
  - **Probe-Modus:** `createFakeCompanion` hat eine Anmeldung ohne Fenster und ohne Steam (das „Fenster“ gelingt sofort für den gewählten Account), Beitrittscode `probe-beitritt-2026` (drei Versuche je Vorgang), je neu zugelassenem Account ein vorhandenes Gerät „Laptop“, Dresh aus dem Probe-Team als Haupt-Account des Bots (meldet das Probe-Team, ist also der zweite gestellte Nutzer im Team), Kalle ohne App. `window.rc.probe('companion', …)`: `noSteam`/`steam` (Server bietet die Anmeldung nicht an), `other`/`self` (anderer Steam-Account meldet sich an), `kicked`/`team` (Dresh meldet dich nicht mehr bzw. wieder), dazu wie bisher `ok`/`down`/`rejected`; danach fragt die App sofort neu. „Beitrittscode falsch“ entsteht durch Eingabe eines falschen Codes. `probe('state').companionReports` liefert die Rümpfe der Meldungen.
- **Tests:** `test/rcp-0052-desktop-companion.test.ts` (14): Regeln des Fensters (Ende nur genau unter `/auth/done` mit einer gültigen `state`, Navigation nur Server samt Pfad und Steam über HTTPS); Abruf (`auth` 401 = keine Anmeldung, ohne Kopfzeile `Authorization`, `join_code` mit `attemptsLeft`, Code nur wenn gesetzt, Token und SteamID streng geprüft; `reportTeam` schickt genau Server, Mitglieder, Leader); `teamReport` (eigene ID vorn, Positionen weg, höchstens 64, Relay-ID-Form); Modul mit unechtem Server (Nachfrage, falsch mit Restversuchen, richtig, nichts Geheimes in Stand oder Log, drei falsche verbrauchen den Vorgang, Nachfrage verfällt, Server ohne Anmeldung; Meldung nach Anmeldung, nicht vor 15 min ohne Änderung, nach 15 min, bei Leaderwechsel und Austritt sofort, ohne Verbindung nicht, keine SteamID im Log; anderer Account und ohne Kopplung keine Meldung; `no_team` ohne Liste und ohne Rückfall, zurück im Team wieder da; Gerät widerrufen, Abmelden, Token von Hand ohne Meldung; Abmelden bei Ausfall löscht nichts); Brücke (nur Hauptfenster, Eingaben geprüft, kein Token und kein Code in Antworten); **echte Umsetzung gegen den echten Server** hinter einem kleinen Proxy unter `/rc` (Schritte des Fensters per `fetch` mit Cookie, Navigationen gegen `companionNavAllowed` geprüft, Beitrittscode falsch und richtig, Bob meldet sich selbst an und meldet zurück, Team-Beziehung in der Ansicht, gesendete Rümpfe: Meldung genau Server/SteamID/Name/Leader, ohne Token nur `/api/v1/auth…`, Code nur an `/api/v1/auth/token`; Abmelden → 401; zweite Anmeldung ohne Code; anderer gekoppelter Account meldet nicht). Rauchtest `[RCP-0052]` mit Bildschirmfotos `companion-vor-anmeldung`, `companion-beitrittscode`, `companion-team`, `companion-tracker-ohne-team`, `companion-anderer-account`; dazu die Liste der Brücke um die fünf Kanäle ergänzt. `test/rcp-0034-desktop-minimap.test.ts` (Grenze Easy Anti-Cheat) kennt jetzt `companion-login.ts` als drittes Fenster und prüft an beiden Login-Fenstern Sandbox, getrennte Welten, kein Node, kein Preload, keine dauerhafte Partition.

## Offen / nicht geprüft (App)

- Das echte Anmelde-Fenster mit Steam ist nicht gelaufen (nicht automatisiert testbar; im Rauchtest ist das Fenster gestellt). Insbesondere ungeprüft: ob Steam beim Anmelden (Steam Guard, QR-Code, Hilfe) nur auf `steamcommunity.com`/`steampowered.com` navigiert (sonst bleibt das Fenster an dieser Stelle stehen und der Host muss in `companion-login-url.ts` ergänzt werden), ob `will-redirect` den Rücksprung auf `/auth/done` in jedem Fall vor dem Laden meldet, und dass das Cookie `__Host-rc_login` in der Sitzung im Speicher ankommt.
- Nicht gegen einen echten Server mit HTTPS und Reverse-Proxy geprüft (nur 127.0.0.1 mit kleinem Proxy ohne TLS).
- Ob Rust+ für einen Spieler ohne Team `teamInfo` mit nur ihm selbst liefert (die App meldet dann nur sich selbst; liefert Rust+ eine leere Liste, ebenso).
- Die Team-Meldung hängt am Takt der Übersicht (`watch()` alle 5 s, `getTeamInfo` alle 15 s): läuft die App ohne Verbindung, meldet sie nicht; die Beziehung zu ihr endet am Server erst nach 30 Tagen oder mit der nächsten Meldung der anderen.
- Name eines Teammitglieds am Server kommt aus dessen eigener Meldung; die App zeigt in „Dein Team“ den Namen aus der eigenen Rust+-Teamliste.

## Nachtrag: Nacharbeit App-Seite nach Review

2026-12-13, nach unabhängigem Review des Stands `9c93377` (nicht committet). `status: done` gilt erst mit dieser Nacharbeit. Geändert: `apps/desktop/src/main/companion.ts`, `companion-api.ts`, `companion-login.ts`, `companion-login-url.ts`, `login.ts`, `core.ts`, `index.ts`, `renderer/views/SettingsView.tsx`; Tests `test/rcp-0052-desktop-companion.test.ts`, `test/rcp-0034-desktop-minimap.test.ts`.

1. **Team-Meldung nur mit dem eigenen Team (Datenschutz).** Ein Team-Stand trägt Server, Verbindung (`connectionId` aus `overview.onTeam`) und den beim Eintreffen gekoppelten Account. Gemeldet wird nur, wenn alle drei zur bestätigten Verbindung (`connection` aus `core.ts`: die Kennung aus `onConnected`, nur bei bestätigter Verbindung) und zur Kopplung passen und die eigene SteamID in der Liste steht; sonst wird der Stand verworfen. Damit gelten Stände nach Accountwechsel, Kopplung entfernen, Serverwechsel und neuer Verbindung nicht mehr, auch eine Antwort der alten Verbindung, die nach dem Wechsel eintrifft. `teamReport` setzt die eigene SteamID nur bei leerer Liste ein; eine nicht leere Liste ohne sie ergibt keine Meldung. Die Reihenfolge in `watch()` (Companion vor Übersicht) ist damit gleichgültig: ein Stand aus einer früheren Verbindung passt nie zur bestätigten.
2. **`no_team` verwirft den letzten Stand.** Die gespeicherte Liste wird gelöscht (`desktopServerCache.list = null`, `noTeam: true`), `previous` verworfen; `noTeam` bleibt bis zu einem erfolgreichen Abruf, auch über „nicht erreichbar“ und einen Neustart hinweg. Alarm-Zeilen und „Zuweisen …“ sind dann leer.
3. **401:** Nach einem abgelehnten Token fragt die App `/me`, `/team` und die Team-Meldung erst nach 1, 2, 4 … bis 15 min erneut (vorher bei jedem Takt von 5 s); ein neues Token (Anmeldung, Token von Hand) und „Jetzt abfragen“ heben die Pause auf.
4. **Phishing im Anmelde-Fenster:** Titelzeile nach Art des Hosts (`companionLoginTitle`): „Steam – <host>“ nur für HTTPS-Seiten von `steamcommunity.com`/`steampowered.com`, sonst „Seite des Companion-Servers – <host> (hier kein Steam-Passwort eingeben)“. Unter „Mit Steam anmelden“ steht, dass das Steam-Passwort nur hingehört, wenn die Titelzeile einen Steam-Host zeigt.
5. **Electron:** `app.on('select-client-certificate')` bietet nie ein Client-Zertifikat an (ganze App, `index.ts`). `will-prevent-unload` im Anmelde-Fenster und im Login-Fenster der Kopplung: eine Seite kann das Schließen nie verhindern.
6. **`GET /api/v1/team?relay=`** nur, wenn die angemeldete SteamID die des gekoppelten Accounts ist und die Verbindung bestätigt ist (sonst ginge die Relay-ID ohne Grund hinaus). `/me` bleibt unabhängig davon (für Geräte und Freigabe).
7. **Grenzen:** `Retry-After` bis 24 h (vorher auf 1 h gekürzt), in Worten („nächster Versuch in rund 23 h“, `waitText`) in Problemtexten, bei der Anmeldung und bei der Team-Meldung. „Jetzt abfragen“ hebt die Pause der Team-Meldung nicht mehr auf. Die 10-min-Frist der Nachfrage nach dem Beitrittscode zählt ab dem Öffnen des Fensters (wie am Server ab dem Start).
8. **`state`** genau 43 base64url-Zeichen.
9. **Test der Fenstersicherheit** (`rcp-0034`): in beiden Login-Fenstern verboten `webviewTag`, `nodeIntegrationInSubFrames`, `nodeIntegrationInWorker`, `allowRunningInsecureContent`, `experimentalFeatures`, `sandbox: false`, `webSecurity: false`, `contextIsolation: false`, `nodeIntegration: true`, Preload und dauerhafte Partition; verlangt `will-prevent-unload`, abgelehnte neue Fenster und Berechtigungen; im Anmelde-Fenster am Quelltext die Navigationsregel für `will-navigate`/`will-redirect`, das abgefangene Ende, `setPermissionCheckHandler`, abgebrochene Downloads, Titel nach `companionLoginTitle`; in `index.ts` `select-client-certificate`.
10. **Doku:** `CLAUDE.md` (Anmelde-Fenster: nur die Navigation des Hauptrahmens ist eingeschränkt, Unterrahmen und Unterressourcen nicht; Titel; Client-Zertifikat; Regeln der Team-Meldung), Kommentar in `companion.ts` zu Zeilen ohne gültige SteamID richtiggestellt (gelten wie ein Token von Hand, ohne Team-Meldung), der Satz „die Spec bleibt `active`“ in „Umsetzung Serverseite“ ersetzt.

**Tests:** `test/rcp-0052-desktop-companion.test.ts` jetzt 20: neu Titel und Länge von `state`; `teamReport` mit fremder Liste; angemeldet A, gekoppelt B, dann A gekoppelt (Stand der alten Verbindung, verspätete Antwort ohne A, Kennung der alten Verbindung nach neuer: nie eine Meldung mit B oder dessen Mitspieler, an den gesendeten Rümpfen geprüft; danach genau A und dessen Team; Kopplung entfernt: keine Meldung); `no_team` (Liste gespeichert gelöscht, bei Ausfall und nach Neustart keine Liste, Alarm-Zeilen und „Zuweisen …“ leer, nach Erfolg wieder da); 401 über 10 min mit Takt 5 s und wechselndem Team höchstens 4 Anfragen an die Wege des Nutzers, „Jetzt abfragen“ fragt erneut; `/team` nur bei gleichem Account und bestätigter Verbindung; `Retry-After` 23 h 20 min in Worten, Frist ab Start des Fensters. `rcp-0034` siehe Punkt 9.
