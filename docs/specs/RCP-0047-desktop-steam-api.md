---
id: RCP-0047
title: Desktop-App, Steam-Profilname über die Steam Web API (eigener Schlüssel)
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0041, RCP-0046]
created: 2026-12-11
---

# RCP-0047: Desktop-App, Steam-Profilname über die Steam Web API (eigener Schlüssel)

## Nutzer

Patrick hat RCP-0046 unter Windows mit echtem Token getestet: Battlemetrics liefert zum Abgleich per SteamID nichts, und Steam beantwortet die Abfrage der öffentlichen Profilseite mit HTTP 429 (zu viele Anfragen von seinem Anschluss). Per SteamID geht damit nichts. Entscheidung von Patrick: Weg über einen eigenen Steam-Web-API-Schlüssel.

## Akzeptanzkriterien

- **Schlüssel in den Einstellungen** (eigener Abschnitt „Steam“, freiwillig): hinterlegen, ersetzen, entfernen. Die Oberfläche sieht nur „hinterlegt / nicht hinterlegt / hinterlegt, von Steam abgelehnt“; Passwortfeld; Entfernen mit Bestätigung. Kurzer Erklärtext (wozu, woher) und ein Knopf, der die feste Adresse `https://steamcommunity.com/dev/apikey` im Standardbrowser öffnet (aus der Oberfläche kommt keine Adresse).
- **Der Schlüssel ist ein Geheimnis wie der Battlemetrics-Token:** nur in der Datenbank (`rust_state`, Schlüssel `desktopSteamKey`), nie im Log, nie in einem Fehlertext, nie in einer Antwort der Brücke. Ersetzen und Entfernen hinterlassen keinen Klartext in Datei und WAL (`secure_delete`, `wal_checkpoint(TRUNCATE)`). Entfernen während einer laufenden Prüfung: nichts wird gespeichert.
- **Prüfung beim Speichern:** Form (20 bis 64 Zeichen aus `[0-9A-Za-z]`), dann genau eine Anfrage an die Web API. Ablehnung („Steam lehnt den Schlüssel ab“), Limit und „nicht erreichbar“ werden unterschieden gemeldet; gespeichert wird nur ein angenommener Schlüssel.
- **Abruf über die offizielle Steam Web API:** `GET https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=…&steamids=<SteamID64>` → `response.players[].personaname` des Eintrags mit der gefragten `steamid`; leere Liste: unbekannte ID. Keine Weiterleitung (`redirect: 'error'`), Zeitlimit 10 s, Antwort höchstens 100 000 Byte, nur dieser Host. HTTP 401/403: Schlüssel abgelehnt (bleibt gespeichert, wird als abgelehnt gekennzeichnet); 429: Limit, Pause nach `Retry-After` (sonst 5 min, mindestens 1 min, höchstens 1 h); alles andere und Netzfehler: nicht erreichbar.
- **Reihenfolge im Tracker bei einer SteamID:** (a) Abgleich bei Battlemetrics wie bisher; (b) Profilname: mit hinterlegtem Schlüssel über die Web API, ohne Schlüssel wie bisher über die Community-Seite; (c) Namenssuche bei Battlemetrics, Kandidatenliste, der Nutzer wählt (nie von selbst getrackt). **Mit Schlüssel wird die Community-Seite nicht mehr gefragt**, auch nicht als Rückfall bei einem Fehler der Web API.
- **Limit der Community-Seite ohne Schlüssel:** Die Meldung sagt, dass ein eigener Steam-API-Schlüssel in den Einstellungen das behebt, mit einem Sprung zum Abschnitt „Steam“.
- **Adressen `steamcommunity.com/id/<Name>`:** mit Schlüssel über `ISteamUser/ResolveVanityURL/v1/?key=…&vanityurl=<Name>` zur SteamID64 (`response.success === 1`, `steamid`), danach weiter wie bei einer SteamID. Ohne Schlüssel bleibt die Ablehnung, mit dem Hinweis, dass es mit Schlüssel geht. Der Name geht nur in erwarteter Form in die Anfrage.
- **Der Bot verhält sich unverändert;** `packages/core` ist nicht angefasst. Keine echte Anfrage an Steam in Tests, Rauchtest und Probe-Modus.

## Grenzen (hart)

- **Neues Netzziel `api.steampowered.com`:** nur mit eigenem Schlüssel des Nutzers und nur auf seine Aktion: eine Anfrage beim Speichern des Schlüssels, eine je eingegebener SteamID (nur wenn der Abgleich bei Battlemetrics nichts ergab), zwei je eingegebener Adresse …/id/<Name>. Nichts im Hintergrund, kein Wiederholen. Steam sieht dabei den Schlüssel (und damit das Konto des Nutzers), seine IP und die gefragte SteamID bzw. den Namen der Adresse.
- **Der Schlüssel dient nur dafür.** Kein Abruf von Freundeslisten, Spielzeiten, Sperren oder anderen Daten (Test am Quelltext: nur die beiden Methoden).
- **Weiterhin keine SteamIDs aus Rust+** (Team, Konto): `steamkey.ts`, `steamweb.ts`, `tracker.ts`, `trackerinput.ts` importieren nichts aus Übersicht, Team, Karte, Konto oder Relay (Test prüft die Importe). Es zählt allein, was der Nutzer selbst eingibt.
- **Der Schlüssel steht in der Adresse der Anfrage.** Die Adresse entsteht an genau einer Stelle (`address` in `steamweb.ts`) und verlässt das Modul nur in `fetch`. `steamweb.ts` kennt kein Log und gibt von einem Fehler nur Statuscode, Art (`Zeitlimit`, `Netzfehler`, `Fehler`) und einen Fehlercode in fester Form (`[A-Z0-9_]{1,40}`, nicht der Schlüssel) weiter, nie die Meldung von `fetch`. `steamkey.ts` schreibt davon nur ins Log, was kurz ist, aus Buchstaben, Ziffern, „_“ und Leerzeichen besteht und den Schlüssel nicht enthält, sonst „unbekannt“.

## Nicht-Ziele

- Andere Steam-Daten; Abgleich des Schlüssels mit einem Companion-Server; automatisches Wiederholen im Hintergrund.
- Den Schlüssel für den Namen des eigenen Kontos beim Koppeln nutzen (bleibt der Weg des Kerns).
- „Abgelehnt“ über einen Neustart merken (siehe Festlegungen).

## Notizen

- **Was belegt ist (Doku gelesen am 2026-12-11):**
  - `https://partner.steamgames.com/doc/webapi/ISteamUser`: `GetPlayerSummaries` v2 mit `key` und `steamids` (kommagetrennt, höchstens 100); die Beispielantwort hat `response.players[]` mit `steamid` und `personaname`. `ResolveVanityURL` v1 mit `key`, `vanityurl`, optional `url_type` (Standard 1: Profil). Die Seite nennt als Host `partner.steam-api.com` (Schlüssel von Publishern); die App nutzt laut Auftrag `api.steampowered.com` (Schlüssel von Nutzern).
  - `https://partner.steamgames.com/doc/webapi_overview/responses`: 200 OK; 400 „verify that all required parameters are being sent“; 401 und 403 „Access is denied. Retrying will not help. Please verify your `key=` parameter.“; 404; 405; 429 „You are being rate limited.“; 500; 503. Zu `Retry-After` steht dort nichts.
- **Was nicht belegt ist:** Die Antwort von `ResolveVanityURL` (`success: 1` mit `steamid`, sonst `success: 42`) steht auf der Seite nicht; sie stammt aus allgemeiner Kenntnis der API. `https://developer.valvesoftware.com/wiki/Steam_Web_API` ließ sich nicht abrufen (HTTP 403 für automatische Abrufe, ein Versuch). Form des Schlüssels (32 Hex-Zeichen) und des Namens einer Adresse sind Annahmen. Gegen die echte Web API ist nichts gelaufen (kein Schlüssel vorhanden, Auftrag: keine Anfrage). Siehe „Am echten Schlüssel zu prüfen“.

## Umsetzung

- 2026-12-11, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet).
- **Neu:** `main/steamweb.ts` (Port `SteamWebApi` mit `summary` und `vanity`, echte Umsetzung `steamWebApi(fetch)`, `STEAM_KEY_URL`, `STEAM_KEY_RE`) · `main/steamkey.ts` (`createSteamKey`: Schlüssel hinterlegen, prüfen, ersetzen, entfernen; `lookup` für den Tracker mit `has`, `name`, `vanity`; Pause nach 429; Kennzeichen „abgelehnt“).
- **Geändert:** `main/tracker.ts` (Option `steamKey`, Reihenfolge, Adressen …/id/<Name>, Meldungen mit `hint: 'steamKey'`) · `main/trackerinput.ts` (`parseVanity`, `VANITY_RE`) · `main/settings.ts` (`scrubWal`: das Leeren des WAL aus `tracker.ts` herausgezogen, von Token und Schlüssel gemeinsam genutzt) · `main/core.ts` (Option `steamApi`, `DesktopCore.steamKey`) · `main/index.ts` (echte Web API bzw. unechte im Probe-Modus, `openSteamKeys`, `probe('steamLimit', …)`, `probe('state').steamApiRequests`) · `main/fake.ts` (`createFakeSteamWeb`, `FAKE_STEAM_KEY`, `FAKE_STEAM_VANITY`, Limit der unechten Community-Seite schaltbar) · `main/bridge.ts` (Kanäle `rc:steam-key`, `rc:steam-key-set`, `rc:steam-key-remove`, `rc:steam-key-open`; optionale `BridgeDeps.steamKey`/`openSteamKeys`) · `shared/api.ts` (`SteamKeyState`, `TrackerAddResult` mit `hint`) · `preload/index.ts` · `renderer/views/SettingsView.tsx` (Abschnitt „Steam“) · `renderer/views/TrackerView.tsx` (Verweis in der Meldung) · `renderer/App.tsx` (Sprung zum Abschnitt) · `renderer/styles.css`.
- **Abweichungen und Festlegungen:**
  - **Eigener Abschnitt „Steam“** unter „Battlemetrics“ statt eines Unterpunkts dort: zwei Geheimnisse in einem Panel wären unruhiger, und der Sprung aus dem Tracker hat so ein klares Ziel.
  - **Form des Schlüssels:** 20 bis 64 Zeichen aus `[0-9A-Za-z]` (Annahme; Steam zeigt 32 Hex-Zeichen). Anderes geht in keine Anfrage. Die Brücke nimmt höchstens 100 Zeichen an.
  - **Prüfung beim Speichern** mit `GetPlayerSummaries` für die SteamID64 `76561197960265728` (Sockel der Zählung, Kontonummer 0, kein Konto einer Person). Erwartet: HTTP 200 mit leerer Liste. „Unbekannt“ und ein Name gelten beide als „Schlüssel angenommen“. Keine SteamID aus Rust+ und keine einer echten Person im Code.
  - **„Abgelehnt“ steht nur im Speicher.** Nach einem Neustart zeigt die Oberfläche wieder „hinterlegt“, bis die nächste Anfrage erneut abgelehnt wird. Ein abgelehnter Schlüssel wird weiter gefragt (eine Anfrage je Eingabe des Nutzers); gelingt eine Anfrage, verschwindet die Kennzeichnung. Die App löscht ihn nie von selbst.
  - **Kein Rückfall auf die Community-Seite**, solange ein Schlüssel hinterlegt ist: bei abgelehntem Schlüssel, Limit, Ausfall und unbekannter ID endet die Eingabe mit einer Meldung. Abgelehnt: „Steam lehnt den hinterlegten API-Schlüssel ab …“ mit Sprung zu den Einstellungen.
  - **Zwei getrennte Pausen:** Das Limit der Community-Seite (`tracker.ts`, wie RCP-0046) gilt nicht für die Web API und umgekehrt (`steamkey.ts`). Wer während der Pause der Community-Seite einen Schlüssel hinterlegt, kann sofort suchen. In der Pause der Web API geht keine Anfrage hinaus, auch keine Prüfung eines neuen Schlüssels.
  - **Adresse …/id/<Name>:** Name 2 bis 32 Zeichen aus `[0-9A-Za-z_-]` (Annahme zu Steams Regeln); anderes wird mit Erklärung abgelehnt, ohne Anfrage. Die aufgelöste SteamID wird wie eine eingegebene behandelt und nach dem Tracken als „SteamID (eigene Angabe)“ am Spieler gemerkt (sie stammt aus der Eingabe des Nutzers, über Steam aufgelöst, nicht aus Rust+). Ohne Schlüssel: neue Meldung „… löst die App nur mit einem eigenen Steam-API-Schlüssel auf … Ohne Schlüssel bitte die 17-stellige SteamID64 eingeben“. `classifyInput` (RCP-0046) ist unverändert; `parseVanity` läuft davor.
  - **Meldung beim Limit der Community-Seite:** mit `steamKey`-Zugang des Trackers (die App) der neue Text mit Verweis; ohne (ältere Tests) der Text aus RCP-0046.
  - **Antwort lesen:** nur der Eintrag, dessen `steamid` der gefragten gleicht; `personaname` wird wie bisher mit `printable` auf eine Zeile und 64 Zeichen gekürzt, bevor er an Battlemetrics und in den Hinweis geht.
  - **Sprung aus dem Tracker:** `TrackerAddResult` trägt bei Fehlern optional `hint: 'steamKey'`; die Ansicht zeigt dann den Link „Steam-Schlüssel in den Einstellungen hinterlegen“, der die Einstellungen öffnet und den Abschnitt „Steam“ in den sichtbaren Bereich holt (dünner Akzentrand).
  - **„Kopplung entfernen“** lässt den Steam-Schlüssel liegen (wie den Battlemetrics-Token); die Oberfläche sagt es.
  - **Probe-Modus:** Schlüssel, die mit `probe` beginnen, gelten (die Form erlaubt kein „-“, deshalb nicht `probe-…`), andere werden mit 403 abgelehnt; `window.rc.probe('steamLimit', 'community' | 'api' | null)` schaltet das Limit der unechten Community-Seite bzw. Web API; die Adresse `…/id/noxx-probe` löst zur ersten Probe-SteamID auf.
  - Angepasste Desktop-Tests: Rauchtest (Liste der Aufrufe von `window.rc`, neuer Ablauf `[RCP-0047]`). `test/rcp-0041-…`, `test/rcp-0046-…` und alle Bot-Tests sind unverändert und grün.
- **Tests:** `test/rcp-0047-desktop-steam-api.test.ts` (27 Tests): Abruf (Adresse, Parameter, `redirect: 'error'`, Name des gefragten Profils, leere Liste, Schlüssel anderer Form ohne Anfrage), Statuscodes (401/403, 429 mit `Retry-After`, 400/404/405/500/503, unlesbare Antwort), Größe (angekündigt und im Strom), `fetch` wirft mit Adresse samt Schlüssel in Meldung und Fehlercode (nichts davon kommt heraus), Zeitlimit, Adresse auflösen (Erfolg, unbekannt, unlesbar, Name anderer Form), `parseVanity`; Schlüssel speichern, prüfen, ablehnen, Limit, ersetzen, entfernen, Wettlauf (Entfernen, zweite Prüfung, Beenden), kein Klartext in Datei und WAL, Neustart, unlesbare Ablage, Kennzeichen „abgelehnt“, kein Schlüssel im Log auch bei einem Port, der Unfug als Fehlerart liefert oder wirft; Tracker (Reihenfolge ohne Community-Abfrage, fremder Name gekürzt, abgelehnt ohne Rückfall, Limit der Community-Seite ohne Schlüssel mit Verweis, getrennte Pausen, Adresse mit und ohne Schlüssel); Brücke (Typ, Länge, fremdes Fenster, ohne Modul keine Kanäle); Quelltext (eine Stelle für die Adresse mit Schlüssel, kein Log in `steamweb.ts`, nur zwei Methoden, Importe, Passwortfeld); Probe-Daten. Rauchtest `[RCP-0047]`: Limit der Community-Seite → Meldung mit Verweis → Sprung zu „Steam“ → Schlüssel-Seite (feste Adresse) → falscher Schlüssel abgelehnt → Probe-Schlüssel hinterlegt → SteamID über die Web API zu Kandidaten (Community-Seite nicht gefragt) → Adresse …/id/<Name> → Limit der Web API → Schlüssel entfernen; Schlüssel weder in Brücke, Log noch Datenbank.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 80 Dateien bestanden, 8 übersprungen, 1887 Tests bestanden, 30 übersprungen; mit `RC_TEST_PISCORD_REPO`: 87 Dateien bestanden, 1 übersprungen, 1914 Tests bestanden, 3 übersprungen. Der Rauchtest lief mit (Xvfb, ungepackt). Bildschirmfotos der Einstellungen (Abschnitt „Steam“ ohne und mit Schlüssel) und der Tracker-Meldung beim Limit angesehen, hell und dunkel. Nicht ausgeführt: `dist:win`/`dist:linux`, Rauchtest der gepackten App, jede Anfrage an das echte Steam.

## Am echten Schlüssel zu prüfen

Nichts hiervon ist gelaufen; Patrick prüft es mit seinem Schlüssel (Einstellungen → Steam, dann „Spieler hinzufügen“ im Tracker). Das Log `data/rust-companion.log` nennt bei Fehlern den Statuscode (Zeilen `steam: …`), nie Schlüssel oder SteamID.

1. **Speichern eines gültigen Schlüssels:** Antwortet Steam auf die Prüf-Anfrage (`steamids=76561197960265728`) mit HTTP 200 und leerer Liste? Wenn Steam stattdessen einen Fehler liefert (z. B. 400), meldet die App „Steam ist nicht erreichbar“ und im Log steht `Schlüssel nicht übernommen: HTTP <code>`: dann braucht die Prüfung eine andere Anfrage.
2. **Ungültiger Schlüssel:** Kommt wirklich HTTP 401 oder 403 (laut Doku ja)? Sichtbar an „Steam lehnt den Schlüssel ab“.
3. **Form des Schlüssels:** Passt er in 20 bis 64 Buchstaben und Ziffern? Sonst meldet die App „Das ist kein Schlüssel“.
4. **`GetPlayerSummaries`:** Kommt der Name für ein öffentliches und für ein privates Profil (`personaname` gilt als öffentlich; nicht belegt)? Steht `steamid` als Zeichenkette in der Antwort (die App vergleicht sie mit der gefragten)?
5. **`ResolveVanityURL`:** Ist die Antwort `response.success === 1` mit `steamid` als Zeichenkette? Eine eigene Adresse eingeben; kommt „Steam kennt kein Profil mit dieser Adresse“, obwohl es sie gibt, stimmt die Form nicht.
6. **Limit:** Schickt Steam bei 429 ein `Retry-After`? Ohne pausiert die App 5 min.
7. **Unter Windows:** `fetch` mit `redirect: 'error'` im Hauptprozess (Electron) verhält sich wie unter Linux.

## Offen / nicht geprüft

- Alles unter „Am echten Schlüssel zu prüfen“. Gegen das echte Steam ist nichts gelaufen.
- Ob ein Steam-Konto ohne Käufe überhaupt einen Schlüssel bekommt und was Steam im Formular als Domain verlangt, ist nicht geprüft; der Erklärtext sagt nur, dass Steam nach einem Domainnamen fragt.
- Der Schlüssel liegt wie der Battlemetrics-Token im Klartext in der Datenbank im Datenordner (kein Schlüsselbund des Systems); wer den Ordner lesen kann, kann ihn lesen.
- Unter Windows nicht angesehen; `dist:win` und der Rauchtest der gepackten App sind nicht gelaufen.

## Nachtrag 2026-12-14: entfallen mit RCP-0061

Entfallen mit RCP-0061: der eigene Steam-Web-API-Schlüssel der App samt Abschnitt „Steam“ in den Einstellungen, `steamweb.ts`, `steamkey.ts`, Kanälen `rc:steam-key*`, Link auf `steamcommunity.com/dev/apikey` und Probe-Fakes. Ein hinterlegter Schlüssel (`desktopSteamKey`) wird beim ersten Start sicher gelöscht. SteamIDs und Adressen `…/id/<Name>` löst der Companion-Server mit seinem Schlüssel auf (RCP-0053, `RC_STEAM_KEY`); `parseVanity` bleibt für die Eingabe.
