---
id: RCP-0051
title: Companion-Server, erster Schritt: Tracker rund um die Uhr, die App liest vom Server
status: active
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

## Offen / nicht geprüft

- Ob auf dem Host ein Reverse-Proxy mit eigener Adresse für den Companion-Server bereitsteht (`deploy/README.md` bekommt dazu einen Abschnitt).
- Zwei Abrufer mit zwei Battlemetrics-Token (App und Server) auf denselben BM-Server: unkritisch für das Limit, aber doppelt; mit hinterlegtem Server könnte die App ihre eigenen Abrufe einstellen.
