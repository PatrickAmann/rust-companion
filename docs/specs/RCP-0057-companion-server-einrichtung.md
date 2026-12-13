---
id: RCP-0057
title: Companion-Server über die App einrichten (Rust+-Account koppeln, aktiven Server wählen)
status: done
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0052, RCP-0056]
created: 2026-12-13
---

# RCP-0057: Companion-Server über die App einrichten

## Nutzer

Patrick (2026-12-13): „Lass uns das Einrichten der folgenden Punkte über die App bestimmen: Rust+-Account koppeln, aktiven Server wählen. Das Einrichten der Kanäle kann tatsächlich in Piscord bleiben, da dies auch Piscord-spezifisch ist.“ Auf die Frage, wer das darf: **nur Betreiber**.

Stand: Der Companion-Server koppelt Rust+-Accounts nur per DM in Piscord (`!rust link`, `!rust unlink`), den aktiven Server wählt `!rust server use <n>`, den Haupt-Account `!rust main`. Ein Server, der nie an Piscord hing, lässt sich nicht einrichten.

## Akzeptanzkriterien

### A. Betreiber

- Betreiber sind per Steam angemeldete Nutzer, die der Mensch am Host dazu macht: `node dist/main.js user operator <SteamID>` und `user operator <SteamID> off`; `user list` zeigt die Rolle. Es gibt sonst weiter keine Rollen.
- Erleichterung für den ersten Start: `RC_API_OPERATORS=<SteamID>[,<SteamID>…]` (Umgebungsvariable) macht diese Accounts beim Anmelden zu Betreibern, ohne Kommandozeile.
- Alle Wege unten antworten Nicht-Betreibern mit 403 `not_operator` (gleich, ob etwas eingerichtet ist oder nicht); Token von der Kommandozeile gelten als Betreiber.

### B. Rust+-Account am Server koppeln

- Die App öffnet für einen Betreiber das Facepunch-Anmeldefenster (dasselbe wie bei der eigenen Kopplung der App, RCP-0029: eigene Sitzung nur im Speicher, Sandbox, kein Preload) und übergibt das Ergebnis der Anmeldung an den Server: `POST /api/v1/setup/accounts` mit dem, was der Server zum Koppeln braucht (dasselbe, was heute `!rust link` per DM bekommt). Der Server koppelt wie bei `!rust link`: Token prüfen, Push registrieren, Verlauf lesen, Server und Geräte übernehmen.
- **Das ist eine zweite, eigene Anmeldung für den Server.** Die App verwendet dafür nie ihr eigenes gespeichertes Rust+-Token, und was sie dem Server übergibt, speichert sie nicht. Vor dem Fenster sagt die App ausdrücklich: Der Companion-Server kann danach für diesen Account über Rust+ lesen (Team, Alarme, Geräte, Karte) und zeigt das in Piscord an; er schaltet nichts (RCP-0056).
- Gekoppelt wird der Account, mit dem sich der Betreiber im Fenster anmeldet. Der Server lehnt ab, wenn dessen SteamID nicht die des angemeldeten Betreibers ist (kein Koppeln fremder Accounts), es sei denn, der Betreiber bestätigt in der App ausdrücklich „anderen Account koppeln“ (z. B. ein Zweit-Account für den Server).
- `GET /api/v1/setup`: gekoppelte Accounts (Steam-Name, SteamID nur für Betreiber, gültig bis, Haupt-Account ja/nein), Server je Account, aktiver Server, Stand der Verbindung. `DELETE /api/v1/setup/accounts/<id>` entkoppelt (wie `!rust unlink`: Token, Spieler-Token, Push abmelden). `PUT /api/v1/setup/main` setzt den Haupt-Account.
- Der Übergabeweg ist ein Geheimnis-Transport: nur über die hinterlegte Adresse (HTTPS), Rumpf nie im Log (Server und App), eigene enge Grenze, Antwort ohne das Geheimnis.

### C. Aktiven Server wählen

- `PUT /api/v1/setup/server` mit der Kennung eines Servers aus `GET /api/v1/setup` setzt den aktiven Server (wie `!rust server use`). Die App zeigt die Liste mit Namen und „zuletzt gekoppelt“ und den aktiven hervorgehoben.
- Die Wahl bestimmt, was Piscord anzeigt und welches Team als das des Servers gilt; die App sagt das beim Wechsel.

### D. Piscord

- Es entfallen `!rust link`, `!rust unlink`, `!rust server use`, `!rust main` (fester Antwortsatz: geschieht jetzt in der App durch einen Betreiber; Hilfe ohne sie). Es bleiben als Anzeige `!rust accounts`, `!rust server`, `!rust status`, und als Einrichtung von Piscord selbst `!rust setup` und der Test-Alarm.
- Die Erinnerung vor Ablauf einer Kopplung und die Meldung „Kopplung abgelaufen“ gehen weiter per DM an das Piscord-Mitglied, das früher per `!rust link` gekoppelt hat, sofern es eines gibt; für über die App gekoppelte Accounts zeigt die App des Betreibers den Ablauf (Hinweis in den Einstellungen, 7 Tage vorher) und bietet „Erneuern“ an.
- Bestehende Kopplungen aus Piscord bleiben gültig und erscheinen in `GET /api/v1/setup`.

### E. App

- Einstellungen „Companion-Server“, neuer Abschnitt **„Server einrichten“**, nur für Betreiber sichtbar: gekoppelte Accounts (koppeln, erneuern, entkoppeln mit Bestätigung, Haupt-Account wählen), Serverliste mit „aktiv setzen“, Stand der Verbindung des Servers zu Rust+. Nicht-Betreiber sehen nur „eingerichtet von einem Betreiber“ und den aktiven Server ihres Teams, soweit er sie betrifft.
- Probe-Modus und Rauchtest decken den Ablauf ab (Koppeln ohne echtes Facepunch), Bildschirmfotos.

## Grenzen (hart)

- Das eigene Rust+-Token der App verlässt die App nie. Was beim Koppeln für den Server entsteht, geht einmal an den Server und wird in der App nicht gespeichert, nicht geloggt und nicht über die Brücke an die Oberfläche gegeben.
- Kein Nutzer ohne Betreiber-Rolle kann koppeln, entkoppeln, den Haupt-Account oder den aktiven Server ändern.
- Der Server schaltet über Rust+ weiter nichts (RCP-0056).
- Der echte Facepunch-Weg ist nicht automatisiert testbar; Tests laufen mit gestelltem Facepunch.

## Offen

- Ob die Übergabe an den Server genau das trägt, was `!rust link` heute per DM bekommt, oder ob der Server besser selbst den Anmeldeweg öffnet (Rücksprung an den Server statt an die App): Die Umsetzung prüft beide Wege am Code (`packages/core/src/rustplus/facepunch.ts`, `apps/desktop/src/main/login.ts`) und begründet die Wahl; maßgeblich ist, dass kein Geheimnis in einer Adresse steht und die App nichts speichert.

## API: Antworten (Stand der Umsetzung)

Alle Wege unter `/api/v1/setup…` nur mit Geräte-Token eines Betreibers oder einem Token der Kommandozeile. Sonst, auf jedem dieser Wege gleich und vor jeder Prüfung von Rumpf, Kennung oder Zustand:

```json
403 {"error":"not_operator","text":"Den Server richten nur Betreiber des Companion-Servers ein"}
```

`GET /api/v1/setup` (Kennungen: `accounts[].id` ist die Kopplung, `servers[].id` der Rust-Server; keine Relay-ID, keine Token):

```json
{
  "accounts": [
    {"id": 1, "steamId": "76561198000000001", "steamName": "Alice", "status": "active",
     "expiresAt": 1797336000000, "linkedAt": 1796126400000, "main": true, "via": "app", "servers": [1]},
    {"id": 2, "steamId": "76561198000000002", "steamName": "Bob", "status": "expired",
     "expiresAt": 1796000000000, "linkedAt": 1795000000000, "main": false, "via": "piscord", "servers": [1, 2]}
  ],
  "servers": [
    {"id": 1, "name": "Mein Rust-Server", "active": true, "pairedAt": 1796040000000, "accounts": [1, 2]},
    {"id": 2, "name": "Zweiter Server", "active": false, "pairedAt": null, "accounts": [2]}
  ],
  "connection": {"server": {"id": 1, "name": "Mein Rust-Server"}, "connected": true,
                 "since": 1796126500000, "reason": null, "main": 1},
  "piscord": false
}
```

`status` `expired` heißt auch „abgelaufen, aber noch nicht vom Takt markiert“. `via`: `app` über die App gekoppelt, `piscord` früher per `!rust link`. `connection.reason` ist der Text aus `!rust status` (`kein Server gekoppelt`, `keine gültige Kopplung für diesen Server`, `nicht verbunden: …`). `pairedAt` `null` bei Servern von vor RCP-0057.

`POST /api/v1/setup/accounts` mit `{"code": "<Code der Facepunch-Anmeldung>", "allowOther": false}` (nur `application/json`, höchstens 1024 Byte, `code` in der Form eines Facepunch-Codes, höchstens 512 Zeichen; `allowOther` optional):

```json
201 {"result": "linked",  "account": {"id": 3, "steamId": "…", "steamName": "Alice", "status": "active", "expiresAt": …, "linkedAt": …, "main": false, "via": "app", "servers": []}}
200 {"result": "renewed", "account": {…dieselbe Kennung wie vorher…}}
400 {"error": "bad_request", "text": "„code“ fehlt oder hat nicht die Form eines Codes der Facepunch-Anmeldung"}
400 {"error": "code_invalid", "text": "Die Anmeldung bei Facepunch war ungültig oder abgelaufen; bitte neu anmelden"}
403 {"error": "other_account", "text": "Im Fenster war ein anderer Steam-Account angemeldet als deiner; einen anderen Account koppelst du nur nach ausdrücklicher Bestätigung"}
409 {"error": "busy", "text": "Eine Kopplung läuft schon"}
413 {"error": "too_large", "text": "Rumpf höchstens 1024 Byte"}
429 {"error": "rate_limited", "text": "zu viele Kopplungen"}            (Retry-After)
502 {"error": "push_failed", "text": "Die Push-Registrierung bei Facepunch ist fehlgeschlagen; die Anmeldung ist verbraucht, bitte neu anmelden"}
502 {"error": "facepunch_error", "text": "Facepunch ist nicht erreichbar; bitte später erneut versuchen"}
```

`DELETE /api/v1/setup/accounts/<id>`: `200 {"result": "unlinked", "unregistered": true}` (`false`: Abmeldung bei Facepunch gescheitert, gelöscht ist trotzdem), `404 not_found`.

`PUT /api/v1/setup/main` mit `{"account": <id>}`: `200 {"result": "main", "account": {…}}`, `404 not_found`, `409 no_player` (keine gültige Kopplung mit Spieler-Token für den aktiven Server), `400 bad_request`.

`PUT /api/v1/setup/server` mit `{"server": <id>}`: `200 {"result": "active", "server": {"id": 2, "name": "Zweiter Server"}}`, `404 not_found`, `400 bad_request`.

`GET /api/v1/me` trägt zusätzlich `"operator": true|false` (Token der Kommandozeile: `true`).

## Umsetzung

**Übergabeweg: der Code aus dem Rücksprung, im Rumpf, an den Server; der Server löst ihn ein.** Geprüft am Code:

- `!rust link` bekam per DM die Adresse mit `#code=…` (oder nur den Code); der Bot rief `auth.exchange(input)` (`facepunch.ts`: `POST login/exchange` mit dem Code), danach `push.register(token)` und `history(token)`. Die App macht bei ihrer eigenen Kopplung dasselbe: `login.ts` fängt den Rücksprung auf `app.playrust.com/…/yandex-browser-manifest.json#code=…` ab (`will-redirect`/`will-navigate`, Laden wird verhindert), `core.ts` löst ihn ein.
- Der Weg „Server öffnet die Anmeldung selbst, Rücksprung an den Server“ geht nicht sauber: Facepunchs `login-direct` springt auf die übergebene `returnUrl` mit dem Code in der Adresse zurück. Ein Rücksprung an den Companion-Server hieße: der Code steht in einer Adresse, die bis zum Reverse-Proxy und in dessen Zugriffslog geht (der Anker `#` erreicht den Server nicht, ein `?code=` stünde im Log); ob Facepunch fremde `returnUrl` überhaupt annimmt, ist ungeprüft (die bestehende Lösung nimmt bewusst eine statische Datei der eigenen Web-App). Das widerspricht „kein Geheimnis in einer Adresse“.
- Gewählt: dasselbe Fenster wie RCP-0029 (`captureLogin` aus `login.ts`, nur mit eigenem Titel „Rust+-Account für den Companion-Server koppeln“) als Port `companionSetupWindow` von `createDesktopCore`. Die App zieht den Code aus dem Rücksprung (`codeFromInput`, Form `CODE_PATTERN`) und schickt ihn genau einmal im Rumpf von `POST /api/v1/setup/accounts` an den Server, der ihn mit derselben Kernlogik einlöst wie früher `!rust link`. Die App löst ihn nie ein und sieht das Rust+-Token des Servers nie; sie speichert weder Rücksprung noch Code (nur lokale Variablen in `companion-setup.ts`), loggt nur feste Texte und gibt beides nicht über die Brücke. Ihr eigenes gespeichertes Token kommt in diesem Weg gar nicht vor (`companion-setup.ts` liest keine Kopplung; Test mit echter App und mitschreibendem Proxy). Der Code gilt nur einmal und kurz: auch ein abgefangener Rumpf wäre nach dem Einlösen wertlos.

**Kern (`packages/core/src/app.ts`):** `App.setup` (`AppSetup`: `accounts`, `servers`, `status`, `link`, `unlink`, `setMain`, `useServer`) ist die einzige Kopplungslogik; `handleCode`/`handleUnlink`/`handleMain`/`server use` wurden dorthin verschoben und die Chat-Antworten entfernt. Festlegungen:

- **Besitzer über die App gekoppelter Accounts:** `accounts.fingerprint` = `app:` plus 16 Hex-Zeichen Zufall (`APP_OWNER_PREFIX`, `isAppOwner` in `servers.ts`). Piscord-Fingerprints haben diese Form nie; bewusst ohne SteamID, weil Fingerprints in Logzeilen und Anzeigen stehen. Koppelt ein Betreiber eine SteamID, die schon gekoppelt ist (auch aus Piscord), gilt das als Erneuerung dieser Zeile: Besitzer, Kennung (`rowid`), Spieler-Token und `linkedAt` bleiben, der alte Push wird abgemeldet. Damit bleiben `mainAccount`, Erinnerungen an das Piscord-Mitglied und die Reihenfolge des Haupt-Accounts unverändert. `owner` als Option von `link` gibt es nur für Bestandsdaten und Tests (die API setzt es nie); damit verhält sich `link` wie früher `!rust link` eines Mitglieds (fremde SteamID: `conflict`).
- **Kennung einer Kopplung:** `rowid` von `accounts`. Eine Erneuerung desselben Accounts aktualisiert die Zeile, statt sie zu löschen und neu anzulegen (vorher delete/insert), damit die Kennung bleibt.
- **Anzeigen:** `!rust accounts` zeigt für App-Accounts „über die App: <Steam-Name>, gültig bis …“, für Kopplungen aus Piscord unverändert „<Mitglied>: …“. `!rust status` zeigt als Haupt-Account den Mitgliedsnamen wie bisher, bei App-Accounts „<Steam-Name> (über die App)“. App-Accounts bekommen keine Pairing-DM und keine Erwähnung in Alarmen (`alarms.ts`).
- **Erinnerung und Ablauf:** wie Spec D. Nur Kopplungen mit Mitglied bekommen DMs; der Text verweist auf die App (statt der Anleitung zu `!rust link`). App-Accounts: der Takt setzt sie auf `expired`, sonst nichts; die App des Betreibers zeigt 7 Tage vorher den Hinweis.
- **Zuletzt gekoppelt:** neue Spalte `servers.paired_at` (Migration 0020), gesetzt aus Pairing-Push (jetzt) bzw. Verlaufseintrag (`at`), es gilt der jüngste.
- **SteamIDs im Log:** die Logzeilen von Kopplung, Push-Empfang, Abmeldung, Verlauf und Ablauf nennen jetzt „Account #<id>“ statt der SteamID.
- **Piscord:** `!rust link`, `!rust unlink`, `!rust server use`, `!rust main` und ein Code per DM antworten mit `SETUP_IN_APP` (für alle gleich, auch für Admins); die Hilfe nennt sie nicht mehr, nur einen Satz in „Kopplung“.

**Server (`apps/bot`):**

- **Betreiber:** Spalte `api_users.operator` (Migration 0020, Standard aus). `user operator <SteamID>` setzt die Rolle (ein noch unbekannter Account wird dabei angelegt, zugelassen ohne Beitrittscode: so geht die erste Einrichtung ohne Piscord); `user operator <SteamID> off` nimmt nur die Rolle; `user list` hat die Spalte „Rolle“ (`Betreiber`/`Nutzer`). `RC_API_OPERATORS` (nur mit `RC_API_LISTEN`; falsche Form: Konfigurationsfehler, Exit 2, ohne den Wert in der Meldung): beim Start werden schon bekannte Nutzer Betreiber, beim Anmelden per Steam werden genannte Accounts Betreiber und brauchen keinen Beitrittscode. Die Variable setzt die Rolle nur, sie nimmt sie nie (sonst `user operator … off`).
- **Kein Aussperren:** Ein Betreiber ist mit `admitted_by = 'operator'` zugelassen (nicht `main`): `setOperator` stellt `main`/`revoked` darauf um, und die Rücknahme der Zulassung „durch Haupt-Account“ (RCP-0053) übergeht Betreiber. Wechselt ein Betreiber den Haupt-Account, bleibt er zugelassen.
- **Token der Kommandozeile:** gelten als Betreiber. Sie haben keine SteamID, also prüft der Server beim Koppeln keine Gleichheit (der Mensch am Host könnte die Datenbank ohnehin ändern).
- **Grenzen:** zuerst die Rolle, dann die Grenze für Änderungen je Token (wie überall), Rumpf höchstens 1024 Byte, danach je Betreiber höchstens eine laufende Kopplung (`409 busy`) und 5 Kopplungen je Stunde (`setupLinksPerUser`, zählt erst bei brauchbarem Rumpf, weil erst dann Facepunch gefragt wird).
- **SteamID-Prüfung:** vor jeder Registrierung (`accept` im Kern): die SteamID aus dem Token muss die des angemeldeten Betreibers sein, außer `allowOther: true`. Bei Ablehnung ist der Code verbraucht, registriert ist nichts.
- **Rumpf nie im Log:** Der Rumpf geht nur an `readJson` (Fehlertexte ohne Inhalt) und den Kern; Logzeilen nennen „Rust+-Account #<id> gekoppelt/erneuert/entkoppelt“ mit dem Gerät (`Nutzer #n (Gerät #m)`). Fehler von Facepunch loggt der Kern nur mit der Meldung einer `RustPlusError` (Host und Statuscode).

**App (`apps/desktop`):**

- `main/companion-setup.ts` (`createCompanionSetup`): Rolle aus `GET /api/v1/setup` (200 Betreiber, 403 `not_operator` Nicht-Betreiber, 404 ältere Server), höchstens alle 30 s und nur, solange die Einstellungen den Stand fragen; Ablauf-Hinweis 7 Tage vorher; Koppeln (Fenster, dann Übergabe), Entkoppeln, Haupt-Account, aktiver Server. An die Oberfläche gehen nur Namen, gekürzte SteamIDs, Zeitpunkte und Zahlen (`ServerSetupState`).
- `companion.ts` `setupAccess()` liefert den Zugang mit Token von Hand oder per Steam; `companion-api.ts` `setup`, `setupLink` (nur Form eines Codes, nur im Rumpf), `setupUnlink`, `setupMain`, `setupServer`, `parseSetup`; `parseMe` nimmt `operator` an (fehlt es: nein).
- Kanäle `rc:server-setup`, `rc:server-setup-link|unlink|main|server` nur aus dem Hauptfenster (sonst „Nur im Hauptfenster.“).
- Oberfläche `SettingsView.tsx` `ServerSetup`: Abschnitt „Server einrichten“ unter „Companion-Server“; vor dem Fenster ein ausdrücklicher Hinweis (eigene Anmeldung für den Server, nichts gespeichert, der Server liest Team, Alarme, Geräte, Karte und zeigt sie in Piscord, er schaltet nichts) mit „Anderen Account koppeln“; Entkoppeln mit Bestätigung; „Aktiv setzen“ mit Text, was der Wechsel bewirkt. Nicht-Betreiber sehen nur den Hinweis „richtet ein Betreiber ein“; der aktive Server ihres Teams steht weiter oben im Abschnitt „Companion-Server“ (aus `/info`, nur mit Team-Beziehung zum Bot).
- Probe-Modus: der unechte Server kennt die Einrichtung (Dresh aus Piscord, läuft in 5 Tagen ab, zwei Server), `probe('companion', 'operator'|'noOperator')`, `probe('state').companionSetup` (Zahl der Übergaben, ob jede den Code der gestellten Anmeldung trug, ob je das eigene Token der App darin stand). Vereinfachung: `noOperator` gilt im Probe-Server auch für ein Token von Hand.

**Tests:** `test/rcp-0057-companion-server-setup.test.ts` (Betreiber, Variable samt Exit 2, `not_operator` gleich, Token der Kommandozeile, Koppeln, fremde SteamID, `allowOther`, kaputte und zu große Rümpfe, Grenze, Entkoppeln, Haupt-Account, aktiver Server, Betrieb ohne Piscord von null an, Piscord), `test/rcp-0057-desktop-setup.test.ts` (Modul, Brücke, echte App mit eigener Kopplung gegen den echten Server hinter einem Proxy), Rauchtest `[RCP-0057]` mit Bildschirmfotos `server-einrichten-betreiber`, `server-einrichten-hinweis`, `server-einrichten-nicht-betreiber`. Umgestellt (statt gestrichen): RCP-0002 (Kopplung, Fehler, Erneuerung, Ablauf, Push-IDs, Neustart, Geheimnisse über `app.setup`; gestrichene Befehle prüfen den festen Satz), RCP-0003 (`server use`, `main`, Entkoppeln über die Einrichtung), RCP-0017 (Hilfe ohne die Befehle) und die Hilfsfunktion `link` in den übrigen Bot-Tests (Kopplung über `app.setup.link` mit `owner`).

## Offen / nicht geprüft

- Der echte Facepunch-Weg ist nicht automatisiert testbar; das Fenster ist dasselbe wie bei RCP-0029, die Übergabe an den Server ist gegen den echten Server getestet, aber mit gestelltem Facepunch.
- Piscord-Mitglieder, deren Kopplung abläuft, können sie nicht mehr selbst erneuern; der DM-Text verweist auf einen Betreiber. Ob das so bleiben soll (oder ein Betreiber das Mitglied in der App „übernehmen“ soll), entscheidet Patrick.
- Eine Erneuerung durch einen Betreiber behält den bisherigen Besitzer; eine Kopplung aus Piscord wird dadurch nicht zu „über die App“ (die Erinnerung geht weiter an das Mitglied, Spec D).
- Die Kennung einer Kopplung ist `rowid`; nach Entkoppeln und neuem Koppeln desselben Accounts ist es eine neue Kennung, und ein gesetzter Haupt-Account dieser Zeile fällt auf den Standard zurück.
