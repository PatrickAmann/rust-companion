---
id: RCP-0060
title: Zulassung über das Team statt Beitrittscode, erster Nutzer wird Betreiber, eine Steam-Anmeldung je Lauf
status: done
started: 2026-12-14
type: feature
priority: 1
depends_on: [RCP-0029, RCP-0052, RCP-0053, RCP-0057, RCP-0058, RCP-0059]
created: 2026-12-14
---

# RCP-0060: Zulassung über das Team statt Beitrittscode

## Nutzer

Patrick (2026-12-14): Die App benutzen nur er und seine Freunde; sie spielen immer auf demselben Rust-Server im selben Team. Entschieden (auch in `docs/PLAN.md` als „Geändert 2026-12-14“):

1. **Der Beitrittscode entfällt ganz.** Zugelassen wird über das Team im Spiel.
2. **Der erste angemeldete Nutzer wird Betreiber**, solange es keinen Betreiber gibt.
3. Wer nicht im Team ist, bekommt beim Anmelden **„Kein Zugang“**.
4. **Einmal bei Steam anmelden:** die Anmeldefenster der App teilen sich während eines Laufs eine Sitzung nur im Speicher.
5. Als Betreiber holt die App **direkt nach der eigenen Rust+-Kopplung das eigene Token für den Server** (zweite Facepunch-Anmeldung, der Server löst den Code ein wie RCP-0057). Das Token der App geht dabei weiterhin nie an den Server.

## Ziel

Ein frischer Companion-Server lässt sich ohne Geheimnis aus der env-Datei in Betrieb nehmen: der Erste meldet sich an und ist Betreiber, seine Mitspieler kommen über das Team im Spiel dazu, Fremde nicht. In der App fällt die Steam-Anmeldung nur einmal je Lauf an, und der Betreiber koppelt den Rust+-Account für Piscord mit einem Klick.

## Akzeptanzkriterien

### A. Server: Zulassung

- Anmeldung per Steam ist an mit `RC_API_LISTEN` + `RC_API_PUBLIC_URL`. Ein noch gesetztes `RC_API_JOIN_CODE` wird ignoriert und beim Start einmal ohne den Wert geloggt; kein Exit (auch nicht in einer früher ungültigen Form oder ohne `RC_API_LISTEN`).
- Regel beim Abholen des Geräte-Tokens (nach bestandener OpenID-Prüfung, die unverändert bleibt), in dieser Reihenfolge:
  1. gesperrter Nutzer: 403 `blocked` wie bisher.
  2. schon zugelassener Nutzer: angemeldet wie bisher (auch `code` aus der Zeit mit Beitrittscode).
  3. es gibt keinen Betreiber: der Nutzer wird zugelassen und Betreiber (eine Transaktion).
  4. `RC_API_OPERATORS` und Haupt-Account (`admitted_by` `operator`/`main`): wie bisher ohne weitere Prüfung.
  5. die SteamID steht im aktuellen Team des Rust+-Accounts des Dienstes (`App.team.current()`, höchstens 2 min alt) oder in einer höchstens 24 h alten Team-Meldung eines zugelassenen, nicht gesperrten Nutzers (Vergleich über den HMAC mit `team.key`): zugelassen mit `admitted_by = 'team'`.
  6. sonst: 403 `no_access`, kein Nutzer, kein Geräte-Token. Eine neue Anmeldung darf es erneut versuchen, ohne Sperre je SteamID; gegen Dauerfeuer gelten die Grenzen je Vorgang und Adresse.
- Alles zum Beitrittscode entfällt (Feld im Rumpf von `POST /api/v1/auth/token` wird nicht gelesen, nicht abgelehnt; Zähler, Texte, Doku). `GET /api/v1/auth` behält seine Form.
- Die Zulassung ist dauerhaft; was ein Nutzer sieht, regelt weiter die gegenseitige Team-Meldung. `user block` bleibt. `user list` zeigt die Art der Zulassung.
- Logzeilen nur mit Nummern: „Nutzer #n als erster Nutzer zugelassen (Betreiber)“, „Nutzer #n über das Team zugelassen“; Ablehnungen nur gezählt (`kein_zugang`).
- Zwei gleichzeitige erste Anmeldungen werden nie beide Betreiber.

### B. App

- Kein Beitrittscode mehr (Feld, Kanal `rc:companion-join`, Zustand, Texte, Assistent, Probe-Modus). „Kein Zugang“: Zustand `CompanionState.login.refusal = 'no_access'` mit der Erklärung „Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team einladen und melde dich dann erneut an.“ und dem Knopf „Erneut anmelden“. Ältere Server, die noch einen Code verlangen: fester Hinweis „Dieser Companion-Server ist älter und verlangt einen Beitrittscode; aktualisiere den Server“ (`refusal = 'old_server'`), kein Feld.
- **Geteilte Sitzung:** die drei Anmeldefenster (eigene Kopplung, Anmeldung am Companion-Server, Kopplung für den Server) nutzen während eines Laufs dieselbe Sitzung nur im Speicher; geleert beim Abmelden vom bzw. Entfernen des Companion-Servers und bei „Kopplung entfernen“. Alle Schutzregeln der Fenster bleiben.
- **Betreiber-Ablauf:** Betreiber, Piscord am Server verfügbar, dort kein gültiger Rust+-Account: die App bietet die Kopplung für den Server an (unter „Rust+-Account“ und im Abschnitt „Piscord“, also direkt nach der eigenen Kopplung bzw. der Anmeldung), ein Klick öffnet das Fenster ohne weiteren Hinweis-Dialog. „Erneuern“ der eigenen Kopplung erneuert als Betreiber im selben Zug den Account gleicher SteamID am Server; scheitert das, bleibt die eigene Kopplung gültig und die Oberfläche sagt es. Die App schickt nie ihr eigenes Rust+-Token.
- Einrichtungs-Assistent (RCP-0058): Schritt Companion-Server ohne Code, sonst unverändert.

### C. Tests und Doku

- Server: jede Zeile der Regel, Wettlauf, kein Nutzer/Token bei `no_access`, ignoriertes `RC_API_JOIN_CODE`, Verträge mit älteren Apps. App: „Kein Zugang“, älterer Server, Angebot, Erneuern, geteilte Sitzung soweit ohne Electron prüfbar, Rauchtest `[RCP-0060]` mit Bildschirmfotos; bestehende Tests angepasst.
- `CLAUDE.md`, `deploy/README.md` (Variablen, Anmeldung, erster Nutzer wird Betreiber, Absicherung mit `RC_API_OPERATORS`).

## API: Antworten (Stand der Umsetzung)

`POST /api/v1/auth/token` mit `{"state", "verifier", "device"}` (ein zusätzliches `joinCode` älterer Apps wird ignoriert):

```json
200 {"token": "rc_…", "steamId": "7656…", "device": "Laptop"}
400 {"error": "bad_request", "text": "„state“, „verifier“ (32 Byte base64url) und „device“ (Name des Geräts) nötig"}
403 {"error": "login_failed", "text": "Anmeldung ungültig oder abgelaufen; bitte neu anmelden"}
403 {"error": "blocked", "text": "Dieser Steam-Account ist am Companion-Server gesperrt"}
403 {"error": "no_access", "text": "Kein Zugang: Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team einladen und melde dich dann erneut an"}
409 {"error": "too_many_devices", "text": "…"}
429 {"error": "rate_limited", …}                         (Grenzen je Vorgang und je Adresse, wie RCP-0052)
```

`403 join_code` gibt es nicht mehr. `no_access` verbraucht den Vorgang (danach `login_failed`); eine neue Anmeldung kann es sofort erneut versuchen.

`GET /api/v1/auth` unverändert: `{"name": "rust-companion", "api": 1, "login": {"steam": true}}` (die App aus RCP-0052 prüft die Form streng; ein Feld „Code nötig“ gab es dort nie, die Nachfrage kam erst mit `403 join_code`).

`api_users.admitted_by`: neu `team` und `first` (Spalte `text`, keine Migration); `code` bleibt für Bestandszeilen.

## Sicherheit: was sich gegenüber RCP-0052 an der Angriffsfläche ändert

**Zulassung**

- Kein gemeinsames Geheimnis mehr. Damit entfällt die Fläche zum Raten des Codes samt ihrer Zähler (je Vorgang, je SteamID, je Stunde) und die Gefahr, dass der Code aus der env-Datei, einer Chat-Nachricht oder einem Bildschirmfoto abfließt.
- Neu zählt das Team: (a) der Team-Stand des Rust+-Accounts des Dienstes kommt von Facepunch und ist für Dritte nicht fälschbar; (b) Team-Meldungen zugelassener Nutzer (`PUT /api/v1/team`) prüft der Server nicht gegen Rust+. **Jeder zugelassene Nutzer kann also beliebige SteamIDs zulassen**, indem er sie meldet. Das entspricht der bisherigen Vertrauensstufe (jeder Zugelassene kannte den Beitrittscode und konnte ihn weitergeben); neu ist nur, dass dafür kein Weitergeben nötig ist. Gesperrte und frühere Haupt-Accounts (`revoked`) lassen niemanden zu; Meldungen gelten dafür nur 24 h.
- **Erster Nutzer wird Betreiber:** Auf einem frischen Server ohne `RC_API_OPERATORS` wird Betreiber, wer die öffentliche Adresse zuerst erreicht und sich mit irgendeinem Steam-Account anmeldet. Ein Betreiber kann Rust+-Accounts am Server koppeln, einen Piscord-Bot-Code einlösen und den aktiven Server wählen (RCP-0057, RCP-0059), aber keine fremden Rust+-Accounts ohne deren Facepunch-Anmeldung koppeln. Schutz: `RC_API_OPERATORS` setzen (dann wird nie ein erster Nutzer von selbst Betreiber), sich direkt nach dem Start selbst anmelden, `user list` prüfen. Gesperrte Betreiber zählen weiter als Betreiber (Sperren öffnet die Rolle nicht). Offen wird sie nur, wenn der Mensch am Host allen Betreibern die Rolle nimmt (`user operator … off`).
- **Bestand:** Ein Server mit Nutzern, aber ohne Betreiber (Installationen vor RCP-0057 oder ohne `user operator`) bekommt nach dem Update als Betreiber den nächsten Account, der sich zum ersten Mal anmeldet; bestehende Nutzer werden nicht von selbst Betreiber. `deploy/README.md` sagt das.
- Abgelehnte Anmeldungen legen nichts an und sperren nichts; sie verraten nur dem Inhaber der von Steam bestätigten SteamID, dass er nicht zugelassen ist (vorher: dass er einen Code braucht). Vor der Bestätigung durch Steam ist weiter nicht zu unterscheiden, ob ein Account zugelassen ist. SteamIDs abgelehnter Anmeldungen stehen nirgends.
- Wettlauf um den ersten Betreiber: `users.admitFirst` prüft und schreibt in einer Transaktion `BEGIN IMMEDIATE` (gilt auch gegenüber der Kommandozeile in einem zweiten Prozess); der Token-Abruf selbst ist synchron.
- Die Prüfungen des OpenID-Rücksprungs (RCP-0052 samt Nacharbeit) sind unverändert.

**Geteilte Sitzung der Anmeldefenster**

- Bisher hatte jedes Fenster eine eigene Sitzung, beim Schließen geleert. Jetzt gibt es eine Sitzung je Lauf (Partition ohne `persist:`, nur im Speicher), geleert beim Abmelden vom Companion-Server, beim Entfernen des Servers und bei „Kopplung entfernen“, sonst beim Beenden der App. Die Fenster der App (Oberfläche, Minimap) nutzen sie nie; Sandbox, kein Preload, Navigationsregeln des Hauptrahmens, Titelzeile mit Host, kein Client-Zertifikat, Schließen nie blockierbar bleiben je Fenster wie bisher; keine Berechtigungen und keine Downloads gelten jetzt für alle drei Fenster (vorher im Facepunch-Fenster nur keine Berechtigungsanfragen).
- **Was das für die Seite des Companion-Servers bedeutet:** Sie läuft jetzt in einer Sitzung, in der Steam (und Facepunch) schon angemeldet sein können, und zwar vom ersten Aufruf an (bisher erst, nachdem der Nutzer sich im selben Fenster bei Steam angemeldet hatte). Ein bösartiger Companion-Server könnte (a) den Hauptrahmen zu Steams OpenID für eine fremde Seite führen: Steam verlangt dort einen Klick, und der Rücksprung zu einem fremden Host wird im Hauptrahmen blockiert (Navigationsregel aus RCP-0052), die Bestätigung kommt also nicht an; (b) Steam-Seiten in Unterrahmen oder als Unterressourcen laden: Lesen verhindert die Same-Origin-Policy, Steams Formulare verlangen eigene Prüfwerte, ob Steam das Einbetten verbietet, ist nicht geprüft; (c) in einem Unterrahmen Facepunchs Rust+-Anmeldung anstoßen, um mit der geteilten Steam-Sitzung einen Rust+-Code zu bekommen. **(c) ist eingeschränkt:** aus dem Fenster des Companion-Servers sind alle Anfragen an `facepunch.com` und `playrust.com` samt Unterdomänen gesperrt (`companionRequestBlocked`, über `webRequest` nur für dieses Fenster, auch Unterrahmen und Unterressourcen). Steam selbst bleibt erlaubt, sonst ginge die Anmeldung am Server nicht.
- Die Fenster mit Facepunchs Anmeldung zeigen weiter nur Facepunch und Steam; das Cookie des Companion-Servers (`__Host-rc_login`) löscht der Server beim Rücksprung.
- Phishing: Das Steam-Passwort fällt seltener an; die Titelzeile („Steam – …“ bzw. „Seite des Companion-Servers – … (hier kein Steam-Passwort eingeben)“) bleibt wie bisher.

## Umsetzung

**Server:** `apps/bot/src/login.ts` (`token`: Regel wie oben; `opts.team` statt `joinCode`; `NO_ACCESS`; ohne Zähler für Codes), `apps/bot/src/users.ts` (`admit(steamId, via)`, `admitFirst` mit `BEGIN IMMEDIATE`, `AdmittedBy`, Spalte „zugelassen über“ in `user list`), `apps/bot/src/teams.ts` (`admits(steamId)`, `ADMIT_REPORT_MS` = 24 h), `apps/bot/src/config.ts` (`login` nur mit `RC_API_PUBLIC_URL`, `joinCodeIgnored`), `apps/bot/src/service.ts` (Zulassung über `teams.admits`, Logzeile zum ignorierten Code; „Anmeldung per Steam aus (RC_API_PUBLIC_URL fehlt)“ nur bei gesetztem Code ohne Adresse), Kommentare in `api.ts`, `app.ts`, `schema.ts` (keine Schemaänderung).

**App:** `apps/desktop/src/main/login-session.ts` (neu: `loginSession`, `restrictRequests`, `clearLoginSession`), `login.ts` und `companion-login.ts` auf der geteilten Sitzung (ohne eigenes Leeren beim Schließen), `companion-login-url.ts` (`companionRequestBlocked`), `companion.ts` (`login(address, device)`, `refusal`, `NO_ACCESS_TEXT`, `OLD_SERVER_TEXT`, `cancelLogin` verwirft den Hinweis; `joinCode` entfallen), `companion-api.ts` (`exchange` ohne Code, `attemptsLeft` entfallen), `companion-setup.ts` (`offer`, `renewAlso`, gemeinsamer Ablauf `linkNow`), `core.ts` (`link`: nach einer Erneuerung derselben SteamID `serverSetup.renewAlso`; `LinkResult.server`; Option `clearLoginSession` bei `unlink` und `onForget`), `index.ts` (übergibt `clearLoginSession`, im Probe-Modus gezählt: `probe('state').loginSessionClears`), `bridge.ts`/`preload`/`shared/api.ts` (Kanal `rc:companion-join` entfällt, `companionLogin` mit zwei Argumenten, `CompanionLoginState.refusal`, `ServerSetupState.offer`), Oberfläche `SettingsView.tsx` (Panels `companion-no-access`, `companion-old-server`, `ServerLinkOfferPanel` im Abschnitt „Piscord“ und `ServerLinkOffer` unter „Rust+-Account“), `App.tsx` (Meldung nach dem Erneuern samt Server), `OnboardingWizard.tsx` (Texte ohne Code).

**Probe-Modus:** der unechte Server lässt unbekannte Accounts über das Team zu; `probe('companion', 'noAccess'|'access'|'oldServer'|'newServer'|'setupEmpty')`; `probe('state').companionSetup.extraFields` zählt Felder im Token-Abruf außer `state`, `verifier`, `device`.

**Tests:** `test/rcp-0060-zulassung-ueber-team.test.ts` (Server), `test/rcp-0060-desktop-zulassung.test.ts` (App), Rauchtest `[RCP-0060]` mit Bildschirmfotos `companion-kein-zugang`, `betreiber-angebot`, `erneuern-mit-server`, `companion-alter-server`; angepasst: RCP-0052 (Server, Prozess, Nacharbeit, App), RCP-0053, RCP-0057, RCP-0034 (Quelltext der Fenster), Rauchtest `[RCP-0052]`, `[RCP-0053]`, `[RCP-0054]`, `[RCP-0055]`, `[RCP-0057]`, `[RCP-0058]`; Testhelfer `test/helpers/companion-login.ts` (`signIn` lässt vorher zu, `admit: false` prüft die echte Regel).

## Festlegungen (zu bestätigen)

1. **„Kein Betreiber“** heißt: kein Nutzer mit `operator` (gesperrte zählen mit) **und** `RC_API_OPERATORS` nicht gesetzt. Mit gesetzter Liste wird nie ein erster Nutzer von selbst Betreiber (sonst könnte vor dem genannten Account ein Fremder Betreiber werden).
2. **Nur neue Accounts** werden als erster Nutzer Betreiber (Regel 2 kommt vor Regel 3): schon zugelassene Bestandsnutzer werden nicht von selbst Betreiber; ein früherer Haupt-Account (`revoked`) gilt dabei als neu.
3. **Team-Meldungen zählen für die Zulassung von jedem Rust-Server**, nicht nur vom aktiven des Dienstes, und auch ohne Gegenseitigkeit (die Meldung des Zulassenden genügt).
4. **`no_access` verbraucht den Vorgang**; erneut versuchen heißt neu anmelden (mit der geteilten Sitzung meist ein Klick bei Steam).
5. **`admitted_by`-Werte** `team` und `first`; `user list` zeigt sie in der neuen Spalte „zugelassen über“ (die Spaltenreihenfolge der Ausgabe ändert sich).
6. **„Anmeldung per Steam aus (RC_API_PUBLIC_URL fehlt)“** steht nur noch im Log, wenn `RC_API_JOIN_CODE` ohne Adresse gesetzt ist (Bestand); ohne beide wie bisher keine Zeile.
7. **Angebot** (`offer`) nur, wenn Piscord am Server verfügbar ist (`piscordLink.available`, bei älteren Servern `piscord`) und kein Account den Stand `active` hat; abgelaufene zählen nicht als gültig. Es erscheint unter „Rust+-Account“ (nicht im Assistenten) und oben im Abschnitt „Piscord“; der bisherige Weg „Rust+-Account koppeln“ mit Hinweis und „Anderen Account koppeln“ bleibt daneben.
8. **Erneuern im selben Zug** nur, wenn die eigene Kopplung dieselbe SteamID behält und am Server ein Account dieser SteamID (gleich welcher Stand) gekoppelt ist; die App fragt dafür einmal `GET /api/v1/setup` frisch. Gibt es dort keinen, bleibt es beim Angebot. Gekoppelt wird ohne „Anderen Account koppeln“.
9. **Geteilte Sitzung** wird auch beim Entfernen eines Servers mit Token von Hand geleert (dieselbe Stelle `onForget` wie beim Abmelden). Wer im Fenster einen anderen Steam-Account nutzen will (etwa „Anderen Account koppeln“), meldet sich auf der Steam-Seite im Fenster ab oder meldet sich vorher vom Companion-Server ab.
10. **Sperre im Fenster des Companion-Servers**: nur Facepunch (`facepunch.com`, `playrust.com` samt Unterdomänen); unlesbare Adressen gelten als gesperrt. Weitere Einschränkungen von Unterrahmen und Unterressourcen (etwa nur Server und Steam) wären ohne Prüfung gegen das echte Steam riskant (Captcha, CDN) und sind nicht gebaut.
11. **Der Weg „Nur für mich“** im Assistenten bleibt in diesem Schritt (fällt laut Auftrag in einer späteren Spec).

## Offen / nicht geprüft

- Nicht gegen das echte Steam und Facepunch geprüft: ob Steam bei bestehender Sitzung im zweiten Fenster wirklich ohne Passwort durchwinkt (OpenID zeigt in der Regel einen Knopf „Anmelden“), und ob Steam das Einbetten seiner Seiten in Unterrahmen verbietet.
- Die Sperre der Facepunch-Anfragen ist nur am Quelltext und an der Regel ohne Electron geprüft, nicht in einem echten Fenster.
- Nicht am echten Windows-Rechner angesehen; Bildschirmfotos nur aus dem Rauchtest unter Xvfb.
