---
id: RCP-0059
title: Piscord-Anbindung über die App (Schalter, Bot-Code, aktiver Server automatisch)
status: done
started: 2026-12-14
type: feature
priority: 1
depends_on: [RCP-0051, RCP-0052, RCP-0057, RCP-0058]
created: 2026-12-14
---

# RCP-0059: Piscord-Anbindung über die App

## Nutzer

Patrick (2026-12-14): Die Piscord-Anbindung ist seltsam. Piscord-Adresse und Bot-Code stehen in der env-Datei auf dem Host, und „Server einrichten“ in der App verlangt Rust+-Account, Haupt-Account und aktiven Server, ohne zu sagen, dass das alles nur für Piscord da ist. In der App soll es nur geben: Bot-Code und aktiv/aus. Den aktiven Server soll der Companion-Server selbst setzen, je nachdem, welcher Server gerade bespielt wird.

Entschieden (auch in `docs/PLAN.md` als „Geändert 2026-12-14“):

1. Abschnitt **„Piscord“** für Betreiber, der „Server einrichten“ ersetzt bzw. umfasst: Schalter aktiv/aus, Bot-Code (einmal eintragen, der Dienst löst ihn ein und merkt sich die Identität in `bot.key`), darunter der Rust+-Account für die Anzeige mit dem Satz, dass er nur für die Anzeige in Piscord nötig ist.
2. Die **Piscord-Adresse bleibt auf dem Host** (`RC_PISCORD_URL`). Ohne sie zeigt der Abschnitt nur diesen Hinweis; Schalter und Code sind nicht bedienbar.
3. **Aktiver Server automatisch:** Der Dienst folgt dem Haupt-Account. Meldet die App des Nutzers mit dessen SteamID per Team-Meldung einen anderen Rust-Server als den aktiven, wechselt der Dienst dorthin, sofern der Haupt-Account dort ein Spieler-Token hat. Die Handwahl bleibt als Rückfall.
4. Der „Haupt-Account“ erscheint in der Oberfläche nur noch, wenn mehr als ein Account gekoppelt ist.

## Ziel

Ein Betreiber bindet den Companion-Server ohne Zugang zum Host an Piscord an (nur die Adresse setzt der Mensch am Host einmal), schaltet die Anbindung zur Laufzeit an und aus und muss sich um den aktiven Rust-Server nicht kümmern.

## Akzeptanzkriterien

### A. Dienst: Piscord zur Laufzeit

- Der Dienst verbindet sich mit Piscord und trennt sich ohne Neustart, wenn der Betreiber den Schalter umlegt. Aus: keine Verbindung zu Piscord, kein Modul sendet in Kanäle, die Takte, die nur mit Piscord laufen (Info-, Team-, Events-, Geräte-, Kartenbild-, Spielzeit-Takt), ruhen; App, API, Tracker, Team-Meldungen und Rust+-Verbindung laufen weiter.
- Ein Bot-Code aus der App wird zur Laufzeit eingelöst; danach verbindet der Dienst mit der neuen Identität (`bot.key`), ohne Neustart.
- Ein abgelehnter Bot-Code aus der App ändert nichts; der Dienst läuft weiter und antwortet mit einer klaren Fehlerkennung.
- **Bestand:** Eine Installation mit `RC_PISCORD_URL` (mit oder ohne `bot.key`) und ohne gespeicherten Schalter gilt als aktiv. `RC_BOT_CODE` in der env-Datei funktioniert weiter; ein beim Start abgelehnter Code aus der env-Datei beendet den Dienst wie bisher mit Exit 1. Ohne `RC_PISCORD_URL` und ohne `RC_API_LISTEN` bleibt es beim Konfigurationsfehler (Exit 2). Ohne API endet der Dienst wie bisher bei jedem endgültigen Scheitern der Piscord-Verbindung (Exit 1).
- Der Schalter steht in der Datenbank (`rust_state`), keine neue Ablage für Geheimnisse.

### B. API (nur Betreiber)

- Gleiche Regeln wie RCP-0057: Nicht-Betreiber bekommen auf allen Wegen 403 `not_operator`, vor jeder Prüfung von Rumpf und Zustand; Token der Kommandozeile gelten als Betreiber.
- `GET /api/v1/setup` trägt den Piscord-Stand (verfügbar, aktiv, Identität vorhanden, Verbindungsstand als Kennung, Fehlerkennung, verbunden seit) und die Automatik des aktiven Servers (an/aus, Hinweis, letzter automatischer Wechsel). Nie Adresse, Code oder Schlüssel.
- `PUT /api/v1/setup/piscord` setzt den Schalter, optional mit Bot-Code; `PUT /api/v1/setup/auto` schaltet die Automatik.
- Der Bot-Code ist ein Geheimnis: genau einmal im Rumpf an den Server, nie in einer Adresse, nie gespeichert (weder App noch Server über das Einlösen hinaus), nie im Log, nie in einer Antwort, nie über die Brücke zurück. Grenzen: Rumpf höchstens 1024 Byte, höchstens 5 Bot-Codes je Betreiber und Stunde.

### C. Aktiver Server folgt dem Haupt-Account

- Nur Team-Meldungen (`PUT /api/v1/team`) des Nutzers, dessen SteamID die des Haupt-Accounts ist, zählen.
- Gewechselt wird nur, wenn der gemeldete Rust-Server dem Companion-Server bekannt ist und der Haupt-Account dort ein Spieler-Token mit gültiger Kopplung hat; sonst passiert nichts, und `GET /setup` nennt den Grund als Hinweis.
- Höchstens ein Wechsel je 60 s (kein Flattern); eine Meldung in der Pause wird nach deren Ende neu geprüft. Der Wechsel läuft über dieselbe Stelle wie die Handwahl (`App.setup.useServer`), mit Logzeile ohne Relay-ID und ohne SteamID.
- Abschaltbar durch den Betreiber (Standard an); aus: es gilt die Handwahl.

### D. App

- Einstellungen: Abschnitt „Piscord“ (baut auf `ServerSetup`, `companion-setup.ts`, `companion-api.ts` auf): Schalter, Stand der Verbindung, Bot-Code-Feld (unkontrolliert, nach dem Absenden geleert), Hinweis ohne Piscord-Adresse; „Rust+-Account für die Anzeige“ mit dem Satz „nur für die Anzeige in Piscord nötig“; „Aktiver Rust-Server“ mit Schalter der Automatik, Hinweis und Liste mit „Aktiv setzen“. Haupt-Account (Kennzeichen und „Als Haupt-Account“) nur bei mehr als einem Account.
- Ältere Server ohne die neuen Felder: der Abschnitt bleibt „Server einrichten“ wie RCP-0057.
- Einrichtungs-Assistent (RCP-0058): der Schritt heißt „Piscord“ und nutzt denselben Baustein.
- Probe-Modus und Rauchtest decken den Ablauf ab, mit Bildschirmfotos.

## API: Antworten (Stand der Umsetzung)

Rechte wie RCP-0057 (`403 not_operator` auf allen Wegen gleich, vor jeder Prüfung).

`GET /api/v1/setup` zusätzlich zu den Feldern aus RCP-0057 (`piscord` heißt jetzt: Adresse gesetzt und Schalter an):

```json
{
  "piscord": true,
  "piscordLink": {
    "available": true, "enabled": true, "identity": true,
    "status": "connected", "error": null, "since": 1797336000000, "redeeming": false
  },
  "autoServer": {
    "enabled": true,
    "hint": {"code": "not_linked", "server": "Dritter Server", "at": 1797336000000},
    "last": {"at": 1797335000000, "server": {"id": 2, "name": "Zweiter Server"}}
  }
}
```

- `piscordLink.status`: `unavailable` (keine `RC_PISCORD_URL`), `off`, `connecting`, `connected`, `reconnecting`, `needs_code` (keine Identität für dieses Piscord und kein Code), `failed` (siehe `error`).
- `piscordLink.error` nur bei `failed`: `code_invalid` (Code aus der env-Datei abgelehnt), `bot_removed` (Bot in Piscord entfernt), `banned`, `rejected` (andere Ablehnung), `protocol` (Protokollversion), `internal` (z. B. Schlüsseldatei unlesbar).
- `identity`: `bot.key` ist bei mindestens einem Piscord registriert.
- `autoServer.hint.code`: `unknown_server` (gemeldeter Server nie gekoppelt; `server` ist der gemeldete Name), `not_linked` (Haupt-Account ohne Spieler-Token für ihn), `expired` (Kopplung des Haupt-Accounts abgelaufen). `hint` ist `null`, wenn die Automatik aus ist oder die letzte Meldung des Haupt-Accounts passte.
- Ältere Server: `piscordLink` und `autoServer` fehlen.

`PUT /api/v1/setup/piscord` mit `{"enabled": true|false, "code": "<Bot-Code>"}` (nur `application/json`, höchstens 1024 Byte; `code` optional, nur mit `enabled: true`, Form `^[A-Za-z0-9_-]{8,128}$`):

```json
200 {"result": "enabled" | "disabled" | "redeemed", "piscordLink": {…}}
400 {"error": "bad_request", "text": "…"}                       (Rumpf; Texte nennen den Code nie)
400 {"error": "bot_code_invalid", "text": "Piscord hat den Bot-Code abgelehnt (ungültig, abgelaufen oder schon benutzt); erzeuge in Piscord unter Bots einen neuen"}
409 {"error": "piscord_unavailable", "text": "Auf dem Host ist keine Piscord-Adresse gesetzt (RC_PISCORD_URL); …"}
409 {"error": "busy", "text": "Eine Änderung an Piscord läuft schon"}
413 {"error": "too_large", …}
429 {"error": "rate_limited", "text": "zu viele Bot-Codes"}       (Retry-After; nur Aufrufe mit Code)
502 {"error": "piscord_refused", "text": "Piscord hat die Anmeldung abgelehnt (<Kennung>); nichts geändert"}
504 {"error": "piscord_unreachable", "text": "Piscord ist nicht erreichbar; nichts geändert"}
```

`enabled: true` ohne Code wartet höchstens 15 s auf das erste Ergebnis der Verbindung und antwortet dann mit dem Stand (auch `connecting` oder `needs_code`).

`PUT /api/v1/setup/auto` mit `{"enabled": true|false}`: `200 {"result": "auto", "autoServer": {…}}`, `400 bad_request`.

Server ohne Schalter bzw. ohne Automatik (Tests, ältere Fassungen): beide Wege `404 not_found`.

## Nicht-Ziele

- Die Piscord-Adresse lässt sich nicht in der App setzen (bleibt `RC_PISCORD_URL` auf dem Host).
- Keine Änderung an Piscord (Bot-Paket, Server). Der Code wird so eingelöst, wie es das Paket `@piscord/bot` vorsieht.
- Keine Kanalzuordnung in der App (`!rust setup` bleibt in Piscord, RCP-0057).
- Keine Automatik ohne Anmeldung per Steam (ohne Team-Meldungen weiß der Server nicht, wo der Haupt-Account spielt).

## Umsetzung

**Umschalten zur Laufzeit (`apps/bot/src/piscord-switch.ts`, `createPiscordSwitch`):** Der Kern bekommt einen `ChatPort`, der an die jeweils laufende Verbindung (`PiscordChat`) weiterreicht und ohne sie wie `NullChat` nichts tut. Er sammelt die Rückrufe des Kerns (`onMessage`, `onInteraction`, `onChannels`, `onStatus`) und hängt jede neue Verbindung daran; Ereignisse einer abgelösten Verbindung verwirft er. Einzige Änderung am Kern: `AppOptions.withoutChat` darf eine Funktion sein (`() => !control.active()`), die `channelFor` und die Erinnerungen bei jedem Gebrauch fragen. `active()` ist wahr, solange der Schalter an ist und die Verbindung nicht endgültig gescheitert ist (auch während `connecting`/`reconnecting`, wie bisher). `service.ts` legt die Takte, die nur mit Piscord laufen, an, sobald eine Adresse gesetzt ist, und lässt sie nur bei `active()` arbeiten; kommt die Verbindung zur Laufzeit dazu (`onConnected` nach dem Start), laufen Info-, Team-, Geräte- und Kartenbild-Takt einmal sofort.

**Start und Scheitern:** `connect()` (aus `app.start()`) wartet wie bisher auf die erste Verbindung, wenn der Schalter an ist; ausgeschaltet kehrt es sofort zurück, und schaltet der Betreiber während des Wartens aus, geht der Start weiter. Bei endgültigem Scheitern meldet der Schalter `onFailure({error, envCode})`; `service.ts` beendet den Dienst (Exit 1), wenn es keine API gibt oder wenn beim Start der Code aus `RC_BOT_CODE` an Piscord ging und abgelehnt wurde; sonst läuft er weiter und der Stand steht in `GET /setup`.

**Bot-Code einlösen:** Piscord nimmt einen Code nur von einer ihm unbekannten Identität an (`BOT_CODE_INVALID`, wenn der Schlüssel dort schon ein Mitglied ist), und das Paket schickt den Code nur an Server, die nicht in `bot.key.registered` stehen. Deshalb: neue Schlüsseldatei `bot.key.new` (das Paket legt sie an, 0600), Verbindung mit dem Code und höchstens 15 s Frist; gelingt sie, Verbindung zu, `bot.key.new` ersetzt `bot.key`, Schalter auf an, die laufende Verbindung beginnt neu mit `bot.key` (ohne Code). Scheitert sie, wird `bot.key.new` gelöscht und nichts geändert (die bisherige Verbindung lief währenddessen weiter). Der Code steht nur in diesem Aufruf und geht nur an das Paket.

**Schalter:** `rust_state` `piscordEnabled` (`1`/`0`); fehlt er, gilt aktiv, sobald `RC_PISCORD_URL` gesetzt ist. „Identität vorhanden“ liest nur `registered` aus `bot.key` (der Schlüssel bleibt, wo er ist).

**Automatik (`apps/bot/src/autoserver.ts`, `createAutoServer`):** `reported(steamId, relayId, serverName)` aus der Team-Meldung in `api.ts` (nach angenommener Meldung). Haupt-Account wie in `App.setup.accounts()` (`main`), ohne aktiven Server der gesetzte (`mainAccount`), ohne beide der einzige gültig gekoppelte. Wechsel über `App.setup.useServer`; Pause 60 s (auch nach einer Handwahl über `PUT /setup/server`); Schalter `rust_state` `autoServer` (`0` = aus). Logzeilen „Automatik: aktiver Server <Name> (folgt dem Haupt-Account)“ und „Automatik: Account #<id> bleibt Haupt-Account“.

**API (`apps/bot/src/api.ts`):** neue Wege `setuppiscord`, `setupauto` in `SETUP_ROUTES` (Rolle zuerst), Grenze `setupBotCodesPerUser` (5 je Stunde, zählt erst mit brauchbarem Code), Logzeilen nur „Piscord eingeschaltet/ausgeschaltet/mit neuem Bot-Code eingeschaltet“ und „Automatik des aktiven Servers an/aus“ mit dem Gerät. `PiscordChat.lastFailure()` liefert Kennung und „Bot entfernt“ des letzten endgültigen Fehlers.

**App:** `companion-api.ts` (`setupPiscord`, `setupAuto`, `parsePiscordLink`, `parseAutoServer`; `CompanionSetup.piscordLink`/`autoServer` optional, fehlen bei älteren Servern; der Code geht nur in genau der Form eines Bot-Codes und nur im Rumpf hinaus), `companion-setup.ts` (`setPiscord`, `setAuto`, Stand `ServerSetupState.piscordLink`/`autoServer`, `busy: 'piscord'`; Texte zu den Fehlerkennungen; ins Log nur feste Texte), Kanäle `rc:server-setup-piscord`, `rc:server-setup-auto` nur aus dem Hauptfenster, `SettingsView.tsx` `ServerSetup` (Überschrift „Piscord“, bei älteren Servern als Betreiber „Server einrichten“), Assistent: Schrittname „Piscord“ (`ONBOARDING_STEP_LABEL.serverSetup`), erledigt mit Bot verbunden und gültigem Rust+-Account.

**Probe-Modus:** der unechte Server kennt Schalter, Identität und Automatik (an, verbunden, letzter Wechsel vor 2 h); Bot-Code `probe-bot-code-2026` gilt, jeder andere wird abgelehnt; `probe('companion', 'piscordUnavailable'|'piscordAvailable'|'piscordOld'|'piscordNew'|'piscordNoIdentity'|'autoHint')`; `probe('state').companionSetup.botCodes` zählt die Bot-Codes an den Server.

**Doku:** `CLAUDE.md`, `deploy/README.md` (Einrichtung), Texte in `app.ts` (`SETUP_IN_APP`, Erinnerungs-DM: „Einstellungen, Companion-Server, Piscord“).

**Tests:** `test/rcp-0059-piscord-schalter.test.ts` (Schalter mit Ersatz für Piscord: Bestand, aus/an samt Neustart, ohne Adresse, „Bot-Code nötig“, Code einlösen samt neuer Identität, abgelehnt, nicht erreichbar, env-Weg, im Betrieb entfernt, `withoutChat` als Funktion im Kern; API: Rechte, Stand, Rumpf, Grenzen, ohne Adresse, ältere Server 404; Automatik: Wechsel samt Haupt-Account, Bremse samt Zeitgeber, andere Nutzer, fehlendes Spieler-Token, unbekannter Server, abgelaufen, aus, Handwahl), `test/rcp-0059-piscord-prozess.test.ts` (gebauter Dienst: aus ohne Neustart, Start wartet nicht mehr, Schalter nach Neustart, ohne Adresse), `test/rcp-0059-piscord-integration.test.ts` (echtes Piscord mit `RC_TEST_PISCORD_REPO`: Dienst läuft ohne Code weiter, falscher Code 400, echter Code aus `bot add` verbindet zur Laufzeit, aus/an, Neustart mit gespeicherter Identität; ungültiger `RC_BOT_CODE` mit API: Exit 1), `test/rcp-0059-desktop-piscord.test.ts` (Modul gegen den unechten Server, ältere Server, Brücke, Assistent, Quelltext; echtes `companionApi` gegen den echten Server mit Schalter hinter einem mitschreibenden Proxy). Rauchtest `[RCP-0059]` mit Bildschirmfotos `piscord-betreiber`, `piscord-code-abgelehnt`, `piscord-automatik`, `piscord-zwei-accounts`, `piscord-ohne-adresse`, `piscord-alter-server`; `[RCP-0057]` (Zähler `botCodes`) und `[RCP-0058]` (Schritt „Piscord“, Stand „Piscord verbunden“) angepasst.

## Festlegungen (zu bestätigen)

1. **Neue Identität beim Einlösen:** Ein Bot-Code aus der App erzeugt immer eine neue Schlüsseldatei; nach Erfolg ersetzt sie `bot.key`, die alte Identität bleibt als `bot.key.old` im Datenordner liegen (eine Fassung, Geheimnis wie `bot.key`; Zurücknehmen von Hand bei angehaltenem Dienst). Der alte Bot bleibt in Piscord als Mitglied stehen, bis ein Admin ihn dort entfernt. Einen Code braucht man also nur beim ersten Mal oder wenn der Bot in Piscord entfernt wurde; die App sagt das am Feld.
2. **Ohne gespeicherten Schalter gilt aktiv, sobald `RC_PISCORD_URL` gesetzt ist**, auch ohne `bot.key` (dann Stand „Bot-Code nötig“; mit API läuft der Dienst weiter, ohne API endet er wie bisher mit Exit 1).
3. **Exit 1 nur noch ohne API oder beim env-Weg:** Mit API beendet ein endgültiges Scheitern der Piscord-Verbindung (Bot entfernt, gebannt, Code nötig) den Dienst nicht mehr; nur ein beim Start abgelehnter `RC_BOT_CODE` (Code ging tatsächlich hinaus) beendet ihn weiter mit Exit 1.
4. **Start wartet weiter auf Piscord**, wenn der Schalter an ist (wie bisher, damit verpasste Alarme nach dem Start in Piscord ankommen); schaltet der Betreiber währenddessen aus, geht der Start sofort weiter.
5. **Ohne Chat heißt jetzt auch „gescheitert“:** Bei endgültig gescheiterter Verbindung (`failed`, `needs_code`) verhalten sich die Module wie ohne Piscord (keine Sendeversuche, gemerkte Nachrichten bleiben unberührt); während `connecting`/`reconnecting` wie bisher.
6. **`piscord` in `/info` und `/setup`** heißt jetzt „Adresse gesetzt und Schalter an“ (vorher: Adresse gesetzt).
7. **Haupt-Account der Automatik:** der für den aktiven Server geltende; gibt es keinen, der gesetzte (`mainAccount`); gibt es auch den nicht, der einzige gültig gekoppelte Account. Nach einem automatischen Wechsel bleibt er Haupt-Account (`setMain`, falls auf dem neuen Server sonst ein anderer gälte). Nach einer **Handwahl** gilt dagegen die Regel von RCP-0057: ist dort ein anderer Account früher gekoppelt und kein Haupt-Account gesetzt, folgt die Automatik danach diesem.
8. **Pause auch nach Handwahl:** `PUT /setup/server` startet die 60-s-Pause der Automatik; danach kann die nächste Meldung des Haupt-Accounts die Handwahl überschreiben. Wer dauerhaft von Hand wählen will, schaltet die Automatik aus.
9. **Hinweise der Automatik** nur für Meldungen des Haupt-Accounts, im Speicher (nach einem Neustart leer); `unknown_server` nennt den Namen aus der Meldung.
10. **Grenzen:** höchstens 5 Bot-Codes je Betreiber und Stunde (Aufrufe ohne Code zählen nur gegen die Grenze für Änderungen je Token); Frist 15 s für das Ergebnis der Verbindung beim Einlösen und Einschalten. Form eines Bot-Codes `^[A-Za-z0-9_-]{8,128}$` (Piscord erzeugt base64url, das Paket nimmt höchstens 128 Zeichen).
11. **Ältere Server:** Fehlen `piscordLink` und `autoServer`, zeigt die App den Abschnitt als Betreiber unverändert als „Server einrichten“ (RCP-0057, mit Haupt-Account auch bei einem Account). Nicht-Betreiber und Server ohne Einrichtung sehen die Überschrift „Piscord“ mit dem bisherigen Hinweis.
12. **Assistent:** der Schritt behält die interne Kennung `serverSetup` und heißt „Piscord“; erledigt ist er mit verbundenem Bot und mindestens einem gültigen Rust+-Account (ältere Server: wie RCP-0058).
13. **Code mit `enabled: false`** ist ein Fehler im Rumpf (400), kein stilles Verwerfen.

## Offen / nicht geprüft

- Ob ein mit derselben Identität erneut verwendeter Code (Bot in Piscord entfernt, dann `bot.key` behalten) je gehen sollte, ist eine Frage an Piscord (dort `BOT_CODE_INVALID` für bekannte Schlüssel); hier umgangen durch die neue Identität.
- Bricht die Verbindung beim Einlösen nach dem Einlösen, aber vor dem Willkommen ab (Frist 15 s), ist der Code verbraucht und die neue Schlüsseldatei gelöscht: dann einen neuen Code erzeugen. Nicht automatisiert geprüft.
- Nicht am echten Windows-Rechner angesehen; Bildschirmfotos nur aus dem Rauchtest unter Xvfb.
