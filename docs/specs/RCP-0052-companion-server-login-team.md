---
id: RCP-0052
title: Companion-Server als zentrale Stelle, Anmeldung per Steam und Team-Erkennung
status: active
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

## Offen / nicht geprüft

- Steam-OpenID am echten Steam (nicht automatisiert testbar; Tests mit gestelltem Steam).
- Ob die Relay-ID je Rust-Server für alle Accounts dieselbe ist (Annahme aus den Pairing-Daten: ja; sonst erkennt der Server zwei Meldungen nicht als denselben Rust-Server).
