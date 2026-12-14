---
id: RCP-0053
title: Companion-Server, getrackte Spieler je Team
status: done
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0051, RCP-0052]
created: 2026-12-13
---

# RCP-0053: Companion-Server, getrackte Spieler je Team

## Nutzer

Patrick (2026-12-12/13): Der Companion-Server ist die zentrale Stelle; getrackte Spieler werden zwischen den Teammitgliedern geteilt, die Anzeige „fremder“ Einträge ist in der App ein- und ausschaltbar. Battlemetrics-Token und Steam-Schlüssel sollen am Server liegen, „damit alle Teilnehmer davon profitieren, ohne eigene Token besitzen zu müssen“.

Patrick (2026-12-13): „Der Piscord-Bot soll zukünftig keine Tracks etc. mehr haben, sondern lediglich als Kanal in Richtung Piscord dienen. Wenn über `!rust track ABC` ein Spieler getrackt wird, soll dieser im Companion-Server im entsprechenden Team als getrackt gelten.“

Stand vor dieser Spec: Der Server führt eine einzige Trackerliste (die des Bots, RCP-0051); angemeldete Nutzer dürfen sie nur nutzen, wenn sie mit dem Haupt-Account des Bots im Team sind (RCP-0052).

## Ziel

Jeder angemeldete Nutzer trackt Spieler auf dem Rust-Server, auf dem er spielt. Er sieht seine Einträge und die seiner aktuellen Teammitglieder (Team-Beziehung aus RCP-0052). Der Server beobachtet alle betroffenen Battlemetrics-Server rund um die Uhr. Niemand braucht dafür einen eigenen Battlemetrics-Token oder Steam-Schlüssel.

## Akzeptanzkriterien

### A. Einträge mit Besitzer und Rust-Server

- **Es gibt nur noch eine Trackerliste: die des Companion-Servers.** Jeder Eintrag gehört einem Nutzer (`owner`) und gilt für einen Rust-Server (Relay-ID). Eine eigene Liste des Bots gibt es nicht mehr.
- **Piscord ist ein Kanal, kein Besitzer.** Befehle aus Piscord handeln als der Nutzer des **Haupt-Accounts** (der am Server gekoppelte Rust+-Account, dessen SteamID; er gilt ohne Beitrittscode als zugelassen) auf dem aktiven Rust-Server. Einzelheiten in F.
- **Bestehende Zeilen** in `bm_tracked` (bisher ohne Besitzer und ohne Server) gehen bei der Umstellung auf den Nutzer des Haupt-Accounts und den aktiven Rust-Server über. Gibt es beim Start noch keinen Haupt-Account oder keinen aktiven Server, geschieht das, sobald beides bekannt ist; bis dahin sind sie nicht sichtbar, gehen aber nicht verloren.
- **Sichtbar** sind für einen Nutzer auf einem Rust-Server: seine eigenen Einträge und die Einträge aller Nutzer, mit denen er dort gerade in einer Team-Beziehung steht.
- **Ändern und Entfernen** darf, wer einen Eintrag sieht (keine Rollen). Der Server merkt sich je Eintrag, wer ihn angelegt hat und worüber (App oder Piscord); die Antwort nennt den Besitzer (`owner`: `self` oder Name des Teammitglieds) und die Herkunft.
- **Derselbe Spieler von mehreren Teammitgliedern getrackt:** erscheint einmal; „Entfernen“ entfernt alle sichtbaren Einträge dieses Spielers. Gruppen werden über den Namen (ohne Groß-/Kleinschreibung) zusammengeführt.
- Verlässt ein Nutzer das Team, bleiben seine Einträge seine; die anderen sehen sie nicht mehr, er sieht deren nicht mehr. Tritt er einem anderen Team bei, sieht dieses seine Einträge.
- Grenzen: höchstens 200 Einträge je Nutzer und Rust-Server.

### B. Zuordnung Rust-Server ↔ Battlemetrics-Server

- Die Zuordnung gilt je Rust-Server (Relay-ID) für alle Nutzer (`bm_servers`, wie bisher). Fehlt sie, sucht der Server beim ersten Tracken den Battlemetrics-Server über den gemeldeten Servernamen (wie `!rust bm` ohne Angabe: genau ein Treffer gilt).
- Bei keinem oder mehreren Treffern: `GET /api/v1/servers/<relay>/bm/search?q=` liefert Kandidaten, `PUT /api/v1/servers/<relay>/bm` mit `{ "id": "<BM-Server-ID>" }` legt die Zuordnung fest. Ändern darf sie jeder Nutzer, der für diesen Rust-Server eine gültige Team-Meldung hat; der Server prüft die ID bei Battlemetrics und loggt die Änderung.

### C. Beobachtung rund um die Uhr

- Der Server fragt jeden Battlemetrics-Server, zu dem es Einträge gibt, höchstens einmal je Minute ab (ein Abruf je BM-Server, nicht je Nutzer oder Team) und schreibt den Verlauf wie bisher nach `bm_observed`.
- Grenzen: höchstens 30 beobachtete Battlemetrics-Server (darüber lehnt das Tracken auf einem weiteren Server mit klarer Meldung ab); die Abrufe verteilen sich über die Minute; bei 429 und Ausfall pausiert der Abruf wie bisher.
- Ein Battlemetrics-Server ohne Einträge wird nicht mehr abgefragt; sein Verlauf verfällt nach 90 Tagen.

### D. API (Änderungen gegenüber RCP-0051)

- Alle Tracker-Endpunkte tragen den Rust-Server: `GET /api/v1/tracker?relay=<Relay-ID>`, `GET /api/v1/tracker/<id>/history?relay=…`, `POST /api/v1/tracker` mit `relay` im Rumpf, `DELETE`/`PATCH /api/v1/tracker/<id>?relay=…`. Ohne `relay` gilt nur für Token von der Kommandozeile der aktive Server (siehe F); Nutzer geben `relay` immer an.
- Voraussetzung für `relay`: eine gültige eigene Team-Meldung für diesen Rust-Server (sonst 403 `no_report`). Damit kann niemand Einträge für einen Server anlegen, auf dem er nicht spielt.
- Die Liste nennt je Mitglied zusätzlich `owner` und liefert `lastLogin` und `weekMs` (Online-Zeit der laufenden Woche), damit die App die Spalten „Letzter Login“ und „Diese Woche“ ohne Anfrage je Spieler zeigen kann.
- **Gruppen:** `PATCH /api/v1/tracker/groups/<key>?relay=…` mit `{ "name" }` benennt eine Gruppe in allen sichtbaren Einträgen um, `DELETE /api/v1/tracker/groups/<key>?relay=…` entfernt alle sichtbaren Einträge der Gruppe.
- **Online-Liste:** `GET /api/v1/servers/<relay>/players` liefert die Spieler des letzten Abrufs (BM-Spieler-ID, Name, Sitzungsbeginn), sofern der BM-Server gerade beobachtet wird; sonst löst die Anfrage einen einmaligen Abruf aus (höchstens einer je Minute und Server).

### E. Token am Server: Suche und Auflösung

- **Battlemetrics-Token** des Servers (`RC_BM_TOKEN`) dient allen Nutzern. `POST /api/v1/tracker` nimmt als `ref` weiter BM-ID, BM-Adresse oder Name; bei einem Namen mit mehreren Treffern liefert der Server jetzt Kandidaten (BM-Spieler-ID, Name, online) statt nur eines Textes, die App lässt wählen.
- **Steam-Web-API-Schlüssel** am Server (`RC_STEAM_KEY`, freiwillig; Geheimnis wie `RC_BM_TOKEN`): `POST /api/v1/tracker/resolve` mit `{ "relay", "input": "<SteamID64 | steamcommunity.com/profiles/… | steamcommunity.com/id/…>" }` löst zum Profilnamen auf (`GetPlayerSummaries`, `ResolveVanityURL`), sucht ihn auf dem zugeordneten Battlemetrics-Server und liefert Kandidaten. Nie von selbst getrackt. Ohne Schlüssel am Server: 409 `no_steam_key`.
- **Die eingegebene SteamID geht dabei an den Companion-Server** (bisher verließ sie die App nie; Patrick 2026-12-13 dafür). Der Server nutzt sie nur für diese eine Auflösung, speichert sie nicht und schreibt sie nicht ins Log.
- Grenzen je Nutzer für Suche und Auflösung (teure Anfragen an Battlemetrics und Steam): z. B. 10 je Minute.
- Die eigenen Token in der App bleiben für den Betrieb ohne Companion-Server.

### F. Piscord zeigt nur an

Patrick (2026-12-13): „Keine ‚schreibenden‘ Befehle vom Piscord-Bot (auch nicht ingame) anbieten, sondern lediglich lesend arbeiten lassen. Tracks etc. geschehen über die App.“

- **Es entfallen in Piscord:** `!rust track`, `!rust untrack`, `!rust bm`. Wer sie tippt, bekommt einen Satz, dass das jetzt in der App geschieht. Die Hilfe (`help.ts`) nennt sie nicht mehr.
- **Es bleiben als Anzeige:** `!rust tracked`, `!rust players`, Login/Logout/Namenswechsel im Kanal `events`, die Karte „Spieler online“ und die Zeilen der Raid-Alarme. Sie zeigen, was der Nutzer des **Haupt-Accounts** (der am Server gekoppelte Rust+-Account) auf dem aktiven Rust-Server sieht: seine Einträge und die seiner Teammitglieder. Was jemand aus dem Team in der App trackt, steht damit in Piscord.
- Ohne gekoppelten Account oder ohne aktiven Server antworten die Anzeige-Befehle wie bisher mit dem Grund.
- Das gilt auch ohne `RC_API_LISTEN` (Bot nur an Piscord). Dann lässt sich allerdings nichts mehr tracken, weil die App die API braucht: `!rust tracked` sagt das, statt eine leere Liste zu zeigen.
- Token von der Kommandozeile (RCP-0051) handeln als Nutzer des Haupt-Accounts auf dem aktiven Server; `GET /api/v1/tracker` ohne `relay` gibt es nur für sie.
- Die übrigen ändernden Funktionen des Bots (Geräte schalten und verwalten, Teamchat Piscord → Spiel, Antwort auf `!time` im Spiel) streicht RCP-0056; die Einrichtungsbefehle bleiben, bis die App sie ersetzt.

### G. App

- „Spieler & Tracker“ mit Anmeldung per Steam: Die Liste gilt für den aktiven Rust-Server der App (`relay`), unabhängig davon, ob der Bot im Team ist. Schalter **„Einträge von Teammitgliedern zeigen“** (Standard an, in `rust_state` gemerkt); je Eintrag steht, von wem er stammt.
- Wieder verfügbar im Server-Modus: Gruppen umbenennen und entfernen, die volle Online-Liste mit „Tracken“, die Spalten „Letzter Login“ und „Diese Woche“, Zuordnung des Battlemetrics-Servers samt Suche, Kandidatenauswahl bei Namen und SteamID ohne eigenen Token.
- **„Lokale Liste übernehmen“:** Hat die App eine eigene Trackerliste, bietet sie einmal an, deren Spieler samt Gruppen am Server anzulegen (nur BM-Spieler-IDs und Gruppennamen; der lokale Verlauf bleibt lokal).
- Login/Logout-Meldungen, Alarm-Zeilen und „Zuweisen …“ in Kämpfe nutzen die Liste des aktiven Rust-Servers (der Namensvergleich mit dem Server des Bots aus RCP-0051 entfällt).
- Mit Token von Hand (ohne Steam-Anmeldung) sieht die App, was der Nutzer des Haupt-Accounts auf dem aktiven Server des Companion-Servers sieht (siehe F).

## Grenzen (hart)

- Battlemetrics nur über die offizielle API mit dem Token des Servers; der Server verfolgt über Rust+ niemanden.
- Kein Nutzer erfährt etwas über Einträge, Gruppen oder die Existenz von Nutzern außerhalb seiner Team-Beziehungen. Die Zuordnung Rust-Server ↔ Battlemetrics-Server ist keine Team-Angabe (sie ist öffentlich nachschlagbar) und gilt für alle.
- Geheimnisse (`RC_BM_TOKEN`, `RC_STEAM_KEY`) nie in Antworten oder Log; SteamIDs nie im Log.
- Was Piscord zeigt und annimmt, bleibt für ein Team ohne weitere Nutzer unverändert (bestehende Tests als Maßstab).

## Offen

- **Kern:** Die Trackerlogik des Bots (`packages/core/src/bm.ts`: eine Liste, ein aktiver Server, Antworten als Chat-Texte) wird zur Liste je Nutzer und Rust-Server; die Chat-Befehle rufen sie als Nutzer des Haupt-Accounts auf. Das ist keine rein additive Änderung am Kern mehr (von Patrick mit dieser Entscheidung gewollt); die sichtbaren Antworten in Piscord bleiben gleich, die bestehenden Tests dazu bleiben der Maßstab. Die Desktop-App ohne Companion-Server nutzt `createBm` weiter mit ihrer eigenen lokalen Liste: Die Umsetzung legt fest, wie beide dieselbe Logik teilen.
- **„etc.“:** Patrick will den Bot insgesamt nur als Kanal. Geräte, Alarme, Karte und Team-Meldungen des Bots hängen weiter am Rust+-Account des Servers; was davon in den Companion-Server wandert, klären die Folgespecs.
- Last bei vielen Battlemetrics-Servern (30 Abrufe je Minute liegen weit unter dem Limit von 300).

## API: Antworten (Serverseite, Stand der Umsetzung)

Vertrag für die App (Abschnitt G). Form wie RCP-0051: JSON, Zeiten in ms seit Epoche, IDs als Zeichenketten, Fehler immer `{ "error": "<kennung>", "text": "<deutscher Text>" }` (bei `ambiguous` zusätzlich `candidates`). `relay` ist die Relay-ID des Rust-Servers, wie die App sie aus Rust+ kennt und in der Team-Meldung schickt; der Server nennt sie in keiner Antwort und in keinem Log.

**Was sich gegenüber RCP-0051 ändert:**

- Alle Tracker-Endpunkte nehmen `relay` (Abfrage `?relay=`, bei `POST` im Rumpf). Nutzer brauchen dafür eine gültige eigene Team-Meldung für diesen Server, sonst **403 `no_report`**. Token der Kommandozeile handeln ohne `relay` als Haupt-Account auf dem aktiven Server; `relay` eines anderen Servers ergibt für sie 403 `no_report`.
- **Übergang (Abweichung, siehe unten):** Nutzer ohne `relay` bekommen wie in RCP-0052 die Liste nur mit Team-Beziehung zum Bot (sonst 403 `no_team`), dann für dessen aktiven Server. So läuft die heutige App weiter, bis sie `relay` schickt.
- Die Liste ist die Sicht des Nutzers (eigene Einträge und die seiner Teammitglieder), nicht mehr die eine Liste des Bots.
- **Additiv** in `GET /tracker`: oben `server`, `weekStart`; je Mitglied `owner`, `owners`, `origin`, `lastLogin`, `weekMs`. Die bestehende App liest die Liste streng, übergeht aber unbekannte Felder (geprüft: `parseList` in `apps/desktop/src/main/companion-api.ts`, Test „Ende zu Ende“ in `test/rcp-0051-desktop-companion.test.ts`). Dieser Test brauchte nur einen gekoppelten Haupt-Account in seinen Testdaten, weil Token der Kommandozeile jetzt als dessen Nutzer handeln (F).
- `POST /tracker` mit einem Namen: bei mehreren Online-Treffern oder Treffern der Suche bei Battlemetrics 409 `ambiguous` **mit `candidates`**, der Text lautet anders als bisher (`mehrdeutig: 2 Spieler online`, `1 Kandidat(en) gefunden, bitte wählen`). Neu sind 409 `too_many` (200 Einträge je Nutzer und Server), 409 `too_many_servers` (30 beobachtete Battlemetrics-Server) und 429 `rate_limited` für Suchen.
- Neu: Gruppen umbenennen und entfernen, Auflösen per Steam, Zuordnung und Online-Liste je Rust-Server.

**`GET /api/v1/tracker?relay=<relay>`** → 200

```json
{
  "at": 1797069600000,
  "ageMs": 20000,
  "stale": false,
  "reason": null,
  "battlemetrics": { "enabled": true, "server": { "id": "32425690", "name": "Probe-Server BM" } },
  "server": { "name": "Mein Rust-Server" },
  "weekStart": 1796943600000,
  "groups": [
    {
      "key": "raid",
      "name": "Raid",
      "online": 1,
      "total": 2,
      "members": [
        {
          "id": "1004",
          "name": "Dieter",
          "online": false,
          "since": null,
          "sinceKnown": false,
          "lastSeen": 1797062400000,
          "changedAt": 1797062400000,
          "owner": "self",
          "owners": ["self", "Bob"],
          "origin": "app",
          "lastLogin": 1797055200000,
          "weekMs": 5400000
        },
        {
          "id": "1001",
          "name": "Anna",
          "online": true,
          "since": 1797064200000,
          "sinceKnown": true,
          "lastSeen": 1797069600000,
          "changedAt": 1797064200000,
          "owner": "Bob",
          "owners": ["Bob"],
          "origin": "app",
          "lastLogin": 1797064200000,
          "weekMs": 5400000
        }
      ]
    }
  ],
  "entries": 2,
  "truncated": false
}
```

- `owner`: `self`, wenn unter den zusammengeführten Einträgen ein eigener ist, sonst der Name des Teammitglieds (Name im Spiel aus dessen eigener Team-Meldung; ohne bekannten Namen `Teammitglied`). `owners`: alle Besitzer, `self` zuerst. `origin`: Herkunft des ältesten Eintrags: `app` (Gerät eines Nutzers), `cli` (Token der Kommandozeile), `bot` (Liste des Bots vor RCP-0053, übernommen).
- `lastLogin`: online der Sitzungsbeginn, sonst Beginn des jüngsten Abschnitts „online“ im Verlauf dieses Battlemetrics-Servers, `null` ohne. `weekMs`: Online-Zeit im Verlauf seit `weekStart` (Montag 0 Uhr in der Zeitzone des Servers, Standard `Europe/Berlin`).
- `server`: gemeldeter Name des Rust-Servers (Team-Meldung; für die Kommandozeile der Name des aktiven Servers), `null` ohne.
- Ohne Sicht (Token der Kommandozeile ohne Haupt-Account oder aktiven Server): 200 mit `groups: []`, `reason: "kein Server gekoppelt"`, `server: null`.

**`POST /api/v1/tracker`** mit `{ "relay": "<relay>", "ref": "Anna", "group": "Raid" }`

- 201/200 wie RCP-0051 (`tracked`, `already`; „schon getrackt“ gilt auch, wenn ein Teammitglied den Spieler in dieser Gruppe trackt).
- 409 `ambiguous`:

```json
{
  "error": "ambiguous",
  "text": "mehrdeutig: 2 Spieler online",
  "candidates": [
    { "id": "1002", "name": "Bernd", "online": true },
    { "id": "1003", "name": "Berta", "online": true }
  ]
}
```

  Ohne Online-Treffer sucht der Server bei Battlemetrics (`GET /players` auf dem zugeordneten Server): `candidates` mit `online: false`/`null`, Text `1 Kandidat(en) gefunden, bitte wählen`. Höchstens 20 Kandidaten. Die App trackt die gewählte ID mit einem zweiten `POST` (eine Zahl ist immer eine BM-Spieler-ID).
- 404 `not_found`, 409 `no_mapping` („kein Battlemetrics-Server zugeordnet: in der App suchen und zuordnen“; vorher sucht der Server einmal nach dem gemeldeten Servernamen, genau ein Treffer gilt), 409 `too_many`, 409 `too_many_servers`, 409 `no_server` (Kommandozeile ohne Sicht), 429 `rate_limited` (Suchen), 502/503 wie RCP-0051.

**`DELETE /api/v1/tracker/<id>?relay=…`** → 200 `untracked` (entfernt alle sichtbaren Einträge des Spielers, auch die der Teammitglieder) oder 404. **`PATCH /api/v1/tracker/<id>?relay=…`** mit `{ "group": "…" }` → 200 `regrouped` oder 404. **`GET /api/v1/tracker/<id>/history?relay=…&from=…`** wie RCP-0051, nur für sichtbare Spieler (sonst 404), Verlauf des Battlemetrics-Servers, der diesem Rust-Server zugeordnet ist.

**`PATCH /api/v1/tracker/groups/<key>?relay=…`** mit `{ "name": "Nachbarn Süd" }` → 200

```json
{
  "result": "renamed",
  "text": "Gruppe Raid heißt jetzt Nachbarn Süd",
  "group": { "key": "nachbarn süd", "name": "Nachbarn Süd", "players": 2 }
}
```

`<key>` URL-kodiert (`key` aus der Liste). Gibt es die Zielgruppe schon, werden beide zusammengeführt (deren Schreibweise gilt). 404 `not_found` („Gruppe nicht gefunden“), 400 (`name` fehlt).

**`DELETE /api/v1/tracker/groups/<key>?relay=…`** → 200 `{ "result": "removed", "text": "Gruppe Raid entfernt (2 Spieler)", "group": { "key": "raid", "name": "Raid", "players": 2 } }` oder 404.

**`POST /api/v1/tracker/resolve`** mit `{ "relay": "<relay>", "input": "76561198000000003" }` (auch `steamcommunity.com/profiles/<SteamID64>` und `steamcommunity.com/id/<Name>`, mit oder ohne `https://`/`www.`) → 200

```json
{ "name": "Bernd", "candidates": [{ "id": "1002", "name": "Bernd", "online": true }], "text": "1 Kandidat gefunden" }
```

`name` ist der Steam-Profilname, `candidates` die Treffer auf dem zugeordneten Server (wie oben, leer: keiner; dann `text: "nicht gefunden"`). Nie von selbst getrackt. Fehler: 409 `no_steam_key` (kein `RC_STEAM_KEY`), 400 `bad_request` (andere Eingabe), 404 `not_found` (Steam kennt Profil oder Namen nicht), 409 `no_mapping`, 429 `rate_limited`, 503 `limited` (Steam-Limit, `Retry-After`), 502 `steam_error` (Schlüssel abgelehnt oder Steam nicht erreichbar).

**`GET /api/v1/servers/<relay>/bm`** → 200 `{ "server": { "id": "32425690", "name": "Probe-Server BM" }, "observed": true }` (`server: null` ohne Zuordnung; `observed`: der Server fragt diesen Battlemetrics-Server gerade regelmäßig ab). `<relay>` URL-kodiert.

**`GET /api/v1/servers/<relay>/bm/search?q=<Name>`** (ohne `q`: gemeldeter Servername) → 200 `{ "servers": [{ "id": "555", "name": "Zweiter Server", "players": 1, "maxPlayers": 10 }] }`, höchstens 20; 429 `rate_limited`.

**`PUT /api/v1/servers/<relay>/bm`** mit `{ "id": "556" }` (auch Adresse `…/servers/rust/556`) → 200 `{ "result": "mapped", "server": { "id": "556", "name": "Zweiter Server" } }`; 404 `not_found` (bei Battlemetrics unbekannt), 400, 502/503. Gilt für alle Nutzer dieses Rust-Servers.

**`GET /api/v1/servers/<relay>/players`** → 200

```json
{
  "server": { "id": "32425690", "name": "Probe-Server BM" },
  "at": 1797069600000,
  "ageMs": 20000,
  "stale": false,
  "reason": null,
  "players": [{ "id": "1001", "name": "Anna", "since": 1797064200000, "sinceKnown": true, "groups": ["Raid"] }],
  "total": 1,
  "truncated": false
}
```

Längste Sitzung zuerst; `groups`: Gruppen der sichtbaren Einträge (für andere Teams leer). Ist der letzte Abruf älter als 1 min, holt der Server einmal neu (höchstens ein Abruf je Minute und Battlemetrics-Server). Höchstens 500 Spieler (`truncated`). Ohne Daten `at: null`, `reason` (z. B. `kein Server zugeordnet`).

Alle `…/servers/<relay>/…` brauchen wie die Tracker-Endpunkte eine gültige Team-Meldung (403 `no_report`). Allgemeine Antworten (401, 404, 405, 413, 414, 415, 429, 500) wie RCP-0051.

## Umsetzung Serverseite

Stand 2026-12-13, auf dem Branch `claude/desktop-app`. Festlegungen mit Begründung:

- **Kern statt Bot (Architektur):** Die Trackerlogik bleibt in `packages/core/src/bm.ts` und wird zu einer Sicht auf `bm_tracked` (`BmScope`: Rust-Server, sichtbare Besitzer, Besitzer und Herkunft neuer Einträge, Namen der Teammitglieder, Grenze). Die Desktop-App ohne Companion-Server ruft `createBm` unverändert auf und bekommt `LOCAL_SCOPE` (Besitzer 0, ohne Server): ihre Zeilen tragen genau diese Werte (Standard der Migration), ihr Verhalten und ihre Tests bleiben gleich; `apps/desktop` ist nicht geändert. Der Bot gibt mit `scope` die Sicht des Haupt-Accounts für Piscord vor und mit `servers: 'all'` die Beobachtung aller Server; die API arbeitet über `scoped(scope)` und `servers`. So teilen App und Server dieselben Regeln (Gruppen, Namen, Antworttexte) ohne zweite Fassung.
- **Teams über einen Port, nicht im Kern:** `teams.ts` bleibt im Bot (HMAC-Schlüssel, Meldungen, API-Nutzer). Der Kern bekommt `AppOptions.teammates(userId, relayId)` und baut daraus die Besitzerliste; ohne Anmeldung per Steam gibt es keine Teams und jeder sieht nur seine Einträge. So hängt der Kern nicht vom Bot ab.
- **Datenmodell:** additive Spalten `owner_id` (0 = ohne), `relay_id` (leer = ohne), `origin` (Standard `bot`) an `bm_tracked`; der eindeutige Schlüssel ist jetzt (Besitzer, Rust-Server, Spieler, Gruppe), Migration `0016`. Keine eigene Tabelle für Besitzer oder Teams: Sichtbarkeit wird bei jeder Anfrage aus den Team-Meldungen berechnet, Zusammenführen geschieht beim Lesen (gleicher Spieler in gleicher Gruppe einmal, ältester Eintrag bestimmt Reihenfolge, Name und Herkunft). „Schon getrackt“ gilt, wenn ein sichtbarer Eintrag existiert: es entsteht kein zweiter.
- **Haupt-Account als Nutzer:** `mainSteamId` (`servers.ts`) wählt wie die Verbindung (gesetzter, sonst frühester gültiger Account mit Spieler-Token für den aktiven Server); ist keine Kopplung gültig, gilt derselbe Vorrang unter allen Accounts mit Spieler-Token (auch abgelaufenen), damit die Liste beim Ablauf einer Kopplung nicht verschwindet. Der Kern legt für dessen SteamID eine Zeile in `api_users` an (zugelassen ohne Beitrittscode, auch ohne `RC_API_LISTEN`). In `teams.ts` gilt für ihn der Team-Stand des Bots als seine Meldung, wenn er keine eigene gültige hat, und als Teammitglied anderer trägt er seine Nutzer-ID.
- **Übernahme der alten Liste:** beim ersten Aufruf je Lauf, sobald Haupt-Account und aktiver Server bekannt sind, gehen alle Zeilen ohne Besitzer und Server auf ihn über (`update or ignore`; Dubletten zu schon vorhandenen Einträgen fallen weg), Log `n Einträge der bisherigen Liste übernommen (Server <Name>)`. Ohne Haupt-Account oder aktiven Server bleiben sie unverändert liegen und unsichtbar.
- **Beobachtung:** `service.ts` ruft `app.bmTick()` alle 2 s auf (ein Takt zur Zeit); jeder Takt fragt höchstens einen fälligen Battlemetrics-Server ab (der am längsten wartende, je Server höchstens einmal je Minute). Damit verteilen sich bis zu 30 Abrufe über die Minute. Beobachtet werden der Server des aktiven Rust-Servers (wie bisher immer, für Piscord und die Info-Karte) und die Server aller Rust-Server mit Einträgen, in der Reihenfolge ihres ältesten Eintrags, höchstens 30. 429, 401 und Ausfall pausieren wie bisher alle Abrufe (ein Token); `NOT_FOUND` pausiert nur diesen Server 1 min (Text „zugeordneter Server unbekannt, neu zuordnen in der App“). Name und „zuletzt gesehen“ schreibt jeder Abruf für alle Einträge der zugeordneten Rust-Server fort; Meldungen gehen nur für die Sicht des Haupt-Accounts in den Kanal `events`. Der Verlauf (`bm_observed`) schreibt je Abruf nur die Spieler, die auf diesem Battlemetrics-Server getrackt sind (`BmSnapshot.tracked`). `app.bmPoll()` (aktiver Server sofort) bleibt für Tests und `!rust`-Abläufe.
- **Suche nach dem Server:** fehlt die Zuordnung, sucht der erste Track (und die Auflösung) nach dem gemeldeten Servernamen, höchstens alle 10 min je Rust-Server (Regel der automatischen Zuordnung). Zuordnen per `PUT` darf jeder mit gültiger Meldung; der Server prüft die ID mit `server(id)` und loggt `<Gerät>: Battlemetrics-Zuordnung für <Servername>: <BM-ID>`.
- **Kandidaten:** ein einzelner Online-Treffer wird getrackt (wie bisher), sonst Kandidaten; ohne Online-Treffer `searchPlayers` (optionale Port-Methode aus RCP-0046, jetzt auch vom Kern genutzt).
- **Steam:** `apps/bot/src/steamweb.ts` (Port `SteamLookup`, echt `steamLookup(key)`): eigene Fassung wie RCP-0047 (Schlüssel nur in der Adresse, kein Log im Modul, `redirect: 'error'`, 10 s, höchstens 100 000 Byte, Fehler nur mit Art und Statuscode). `RC_STEAM_KEY` nur mit `RC_API_LISTEN`, 20 bis 64 Buchstaben und Ziffern (sonst Exit 2 ohne den Wert). Die eingegebene SteamID wird nur an Steam geschickt, weder gespeichert noch geloggt (Test prüft Datenbankdatei und Log). Nach Steam-429 pausiert die Auflösung um `Retry-After` (mindestens 1 min).
- **Grenzen:** Suchen (Tracken per Name, Auflösen, Serversuche) 10 je Minute je Nutzer (Token der Kommandozeile je Token), `searchesPerUser`; 200 Einträge je Nutzer und Rust-Server (`BM_ENTRIES_MAX`); 30 Server (`BM_SERVERS_MAX`); 20 Kandidaten; Online-Liste höchstens 500.
- **Kein Leck:** Fremde Einträge, Gruppen und Spieler antworten genau wie unbekannte (404 mit gleichem Text); Zähler (`entries`, `total`, `online`) zählen nur die Sicht; die Online-Liste ist für alle gleich (öffentliche Battlemetrics-Daten), ihre `groups` zeigen nur die Sicht. Zeitverhalten: dieselben Abfragen für sichtbare und unsichtbare Ziele (keine Anfrage an Battlemetrics beim Entfernen/Ändern), nicht gemessen.
- **Piscord (F):** `!rust track`, `!rust untrack`, `!rust bm` antworten mit einem festen Satz (`TRACK_IN_APP`) ohne Wirkung; die Hilfe nennt sie nicht mehr und sagt, dass Tracken in der App geschieht (ohne API: dass es die API braucht). `!rust tracked`, `!rust players`, die Meldungen im Kanal `events`, die Karte „Spieler online“ und `alarmLines` zeigen die Sicht des Haupt-Accounts auf dem aktiven Server. Einträge, die nur Teammitgliedern gehören, tragen in `!rust tracked`, `!rust players` und den Meldungen den Zusatz `von <Name>` (z. B. `Login: Bernd (Raid, von Bob)`); die Karte „Spieler online“ und die Alarm-Zeilen bleiben ohne Zusatz (kompakt). Für ein Team ohne weitere Nutzer sind alle Texte gleich wie bisher. Ohne Haupt-Account antwortet `!rust tracked` mit `kein Server gekoppelt`; ohne `RC_API_LISTEN` und ohne Einträge mit `TRACK_NEEDS_API`.
- **Kommandozeilen-Token:** handeln als Haupt-Account auf dem aktiven Server (Herkunft `cli`); ohne ihn: Liste leer mit Grund, Tracken 409 `no_server`, Entfernen/Ändern/Verlauf 404.
- **`GET /me`:** `tracker.allowed` bleibt die Team-Beziehung zum Bot (RCP-0052) und sagt nur noch, ob der Übergang ohne `relay` geht.

Geänderte bestehende Tests (gestrichene Befehle oder von dieser Spec verlangtes Verhalten): `rcp-0008-bm` (Abschnitte zu `!rust track`/`untrack`/`bm` durch Prüfungen des festen Satzes ersetzt; Vorbereitung über `test/helpers/tracker.ts`; „Tracker serverunabhängig“ wird „Tracker je Server“; Entkoppeln des Haupt-Accounts), `rcp-0010-karten`, `rcp-0020-spalten`, `rcp-0011-info`, `rcp-0018-spieler`, `rcp-0009-alarm-gegner` (Vorbereitung ohne Chat-Befehl, erwartete Anzeigen unverändert), `rcp-0017-hilfe` (Befehlsliste), `rcp-0046` (der Kern darf `searchPlayers` nutzen), `rcp-0051-companion-server` (Piscord-Befehle, additive Felder, Kandidaten), `rcp-0051-server-nacharbeit` (Ersatz-Tracker mit neuer Schnittstelle), `rcp-0051-desktop-companion` „Ende zu Ende“ (gekoppelter Haupt-Account in den Testdaten). Neue Tests: `test/rcp-0053-companion-tracker-team.test.ts`, `test/rcp-0053-piscord-anzeige.test.ts`.

## Offen / nicht geprüft (Serverseite)

- **Abweichung (Übergang):** Nutzer ohne `relay` bekommen wie in RCP-0052 die Liste des aktiven Servers des Bots (mit Team-Beziehung zum Bot), statt 400. Grund: die heutige App schickt kein `relay`; ohne Übergang bräche sie bis G. Entfällt, sobald die App `relay` sendet (dann 400 wie in D vorgesehen).
- `ResolveVanityURL`, `GetPlayerSummaries` und die Namenssuche `GET /players` sind nur gegen gestellte Antworten geprüft (wie RCP-0046/0047); die Kandidaten der Suche hängen davon ab, was ein gewöhnlicher Token sieht.
- Zeitverhalten über Team-Grenzen ist nicht gemessen, nur dieselben Wege für sichtbare und unsichtbare Ziele.
- `lastLogin` ist der Beginn des jüngsten Abschnitts „online“; eine Lücke über 5 min mitten in einer Sitzung beginnt einen neuen Abschnitt (dann ist der Wert zu spät).
- Ein gesperrter Haupt-Account (`user block`) sieht in Piscord weiter seine eigenen Einträge, nur keine der Teammitglieder.
- Der aktive Server wird immer beobachtet, auch ohne Einträge (Piscord, Info-Karte); er zählt zu den 30.
- Piscord-Sicht hängt am Team-Stand des Bots (höchstens 2 min alt): ohne Verbindung des Haupt-Accounts zeigt Piscord nur dessen eigene Einträge.

## Umsetzung App

Stand 2026-12-13, auf dem Branch `claude/desktop-app`. Dateien: `apps/desktop/src/main/companion-api.ts` (neue Wege, strenge Prüfung), `companion.ts` (Liste je Rust-Server, Kandidaten, Gruppen, Online-Liste, Zuordnung, Übernahme, `trackerBridge`), `fake.ts` (`createFakeCompanion` nach RCP-0053), `bridge.ts`, `core.ts`, `preload/index.ts`, `shared/api.ts`, `renderer/views/TrackerView.tsx` (`RemoteTracker`, `TeamToggle`, `Adopt`), `SettingsView.tsx`, `styles.css`. Tests: `test/rcp-0053-desktop-companion.test.ts` (Modul gegen den unechten Server, echte Umsetzung gegen `apps/bot/src/api.ts`), Rauchtest `[RCP-0053]`. Festlegungen mit Begründung:

- **Per Steam immer `relay`:** Jeder Tracker-Aufruf trägt die Relay-ID des aktiven Rust-Servers der App (Abfrage, bei `POST` im Rumpf; in Pfaden und Gruppen-`key` URL-kodiert). Ohne aktiven Server fragt die App keine Liste und erklärt das (`waitingCode: 'no_server'`), statt den Übergang ohne `relay` zu nutzen. Mit Token von Hand bleibt es bei Aufrufen ohne `relay` (Sicht des Haupt-Accounts, F). Grund: G verlangt die Liste des aktiven Servers unabhängig vom Bot; ein Rückfall auf dessen Server zeigte fremde Spieler.
- **Liste je Relay-ID gemerkt:** Der letzte Stand trägt die Relay-ID (`desktopServerCache.relay`); er gilt nur für denselben aktiven Server. Ein Serverwechsel holt die Liste sofort. Login/Logout entstehen nur zwischen zwei Listen derselben Relay-ID; Alarm-Zeilen und „Zuweisen …“ gelten nur für diese Relay-ID. Der Namensvergleich (`sameServer`) gilt nur noch für Token von Hand.
- **`no_report`:** verwirft den letzten Stand (auch gespeichert), zeigt eine Erklärung samt dem Grund, warum die App gerade nicht meldet (z. B. keine Verbindung), und stößt einmal je Relay-ID eine neue Team-Meldung an (auch ohne Änderung; „einmal“, damit eine Ablehnung trotz Meldung keine Schleife wird). Nach der Meldung holt die App die Liste sofort. Ersetzt `no_team` und `TrackerRemoteState.noTeam` (Feld entfällt, neu `waiting`/`waitingCode`).
- **Schalter „Einträge von Teammitgliedern zeigen“:** in `rust_state` `desktopTrackerRemote` (`showTeam`, Standard an; bleibt beim Abmelden, kein Geheimnis). Er blendet Spieler aus, deren `owner` nicht `self` ist, und zählt sie (`hidden`). Er wirkt **nur auf die Anzeige der Liste**: Login/Logout, Alarm-Zeilen und „Zuweisen …“ nutzen weiter alle Einträge (eine Meldung über einen Gegner des Teams soll nicht davon abhängen, was jemand gerade ausblendet).
- **Besitzer und Herkunft:** je Spieler ein Kennzeichen „von <Name>“ (Name des Teammitglieds wie vom Server, als Text), Tooltip mit allen Besitzern; Herkunft `bot` als „über Piscord“ (alte Liste des Bots, mit `!rust track` angelegt), `cli` als „über Kommandozeile“; `app` ohne Kennzeichen. Die neuen Felder (`owner`, `owners`, `origin`, `lastLogin`, `weekMs`, `server`) liest die App streng, wenn sie da sind; fehlen sie (Server vor RCP-0053), gelten Standardwerte.
- **Gruppen umbenennen/entfernen** gehen auch mit Token von Hand (der Server erlaubt sie ohne `relay`); **Online-Liste und Zuordnung** nur per Steam, weil die Pfade `/servers/<relay>/…` die Relay-ID brauchen und die App die des Bots nicht kennt.
- **Online-Liste:** nur solange die Ansicht offen ist (die Ansicht fragt mit `viewing`, die Einstellungen nicht; gilt 30 s nach dem letzten Abruf der Ansicht), höchstens einmal je Minute, beim Öffnen ab 10 s; zusammen mit `GET /servers/<relay>/bm` für „beobachtet“. „Tracken“ dort schickt die BM-Spieler-ID.
- **Kandidaten:** bei 409 `ambiguous` (auch mit Token von Hand) und aus `POST /tracker/resolve` zeigt die App die Auswahl der RCP-0046; „Tracken“ geht nur für IDs der letzten Antwort (15 min) und schickt die BM-ID. `no_steam_key` erklärt, dass der Betreiber `RC_STEAM_KEY` setzen muss; per Steam angemeldet nutzt die App nie ihren eigenen Battlemetrics-Token oder Steam-Schlüssel für die Liste des Servers. Mit Token von Hand löst die App eine SteamID wie bisher selbst auf (RCP-0051).
- **SteamID an den Server:** per Steam angemeldet gehen eingegebene SteamID64, `…/profiles/<id>` und `…/id/<Name>` an den Server (`resolve`); die Eingabezeile sagt das in einem hervorgehobenen Satz. Die App schreibt sie weder ins Log noch in `desktopTrackerSteamIds`.
- **„Lokale Liste übernehmen“:** angeboten, wenn per Steam angemeldet, die eigene Liste nicht leer ist und weder abgelehnt („Nicht mehr fragen“) noch schon einmal vollständig übernommen (`desktopTrackerRemote.adoptDismissed`). Übernommen werden nur BM-Spieler-ID und Gruppenname, je Spieler und Gruppe einmal, nacheinander über `POST /tracker` mit `relay`; bei 429 wartet die App `Retry-After` (höchstens 2 min je Eintrag, dann zählt er als fehlgeschlagen), bei 401 oder `no_report` bricht sie ab. Ergebnis „n übernommen, m schon vorhanden, k fehlgeschlagen“; ins Log nur die Zahlen. Lokale Liste und lokaler Verlauf bleiben.
- **„Spieler & Tracker“ übergeben aus „Kämpfe“** ist per Steam auch ohne eigenen Battlemetrics-Token möglich (`trackable`), weil der Server die SteamID auflöst.
- **Unechter Server (Probe-Modus):** Einträge je Besitzer und Relay-ID; Dresh (Bot) trackt zwei Spieler, einen davon „über Piscord“, der Probe-Spieler einen. Steam-Nutzer brauchen `relay` (sonst 400) und eine Meldung (sonst `no_report`); ein Token von Hand sieht vereinfacht alle Einträge des Probe-Servers. Neue Modi `expired`/`valid` (Meldungen gelten nicht/wieder) und `noSteamKey`/`steamKey`.

Angepasste bestehende Tests (von G überholt): `rcp-0052-desktop-companion` „aus dem Team entfernt“ (jetzt: nur die Einträge des Teammitglieds verschwinden) und „Nacharbeit 2“ (jetzt `no_report` statt `no_team`), Log-Zeile im Test zum Beitrittscode; `rcp-0051-desktop-companion` „[AK Ändern]“ (Kandidaten statt Text, Gruppen am Server, Wrapper mit den neuen Wegen); Rauchtest `[RCP-0051]` (Gruppen-Knöpfe da, `data-via`), `[RCP-0052]` (aus dem Team entfernt: nur eigene Einträge statt Erklärung).

## Offen / nicht geprüft (App)

- Nicht gegen echtes Battlemetrics oder Steam geprüft (Kandidaten und Auflösung nur gegen den unechten Server und den echten Server mit gestelltem Battlemetrics).
- Die Abweichung „Übergang ohne `relay`“ am Server wird von der App nicht mehr gebraucht; sie kann am Server entfallen (400 wie in D).
- `me().tracker.allowed` nutzt die App nicht mehr; „Trackerliste“ in den Einstellungen sagt jetzt, ob der Server die Liste des aktiven Rust-Servers herausgibt.
- Mit Token von Hand fehlen Online-Liste und Zuordnung (die App kennt die Relay-ID des Bots nicht). Ein Weg wäre, dass `/api/v1/info` für Token der Kommandozeile die Pfade ohne Relay-ID anbietet.
- Die Übernahme läuft im Hauptprozess und endet mit dem Beenden der App; ein Neustart bietet die übrigen Einträge erneut an (der Server antwortet für schon angelegte mit „schon vorhanden“).

## Nachtrag: Nacharbeit nach Review der Zugriffsrechte

Stand 2026-12-14, auf dem Branch `claude/desktop-app`. Tests: `test/rcp-0053-nacharbeit-rechte.test.ts` (je Befund einer).

1. **Verlauf nur ab dem eigenen Tracking.** `bm_tracked.created_at` (Migration 0017, additiv). Altzeilen: die übernommene Liste des Bots (Herkunft `bot`) und die lokale Liste der App behalten 0 („schon immer“), weil ihr Verlauf für genau diese Liste entstand; Zeilen mit Besitzer aus der Zeit vor der Migration tragen deren Zeitpunkt (sie könnten sonst den Verlauf anderer zeigen). Je Spieler gilt der früheste **sichtbare** Eintrag (`BmTrackedMember.trackedSince`): `history` beginnt frühestens dort (`from` der Antwort entsprechend, Abschnitte vorn gekappt), `lastLogin` und `weekMs` zählen nur Abschnitte danach (Beginn ebenso gekappt). Piscord und die Alarm-Zeilen lesen keinen Verlauf, nur den letzten Abruf (öffentliche Daten); dort ändert sich nichts.
2. **`observed` und Online-Liste.** `observed` ist nur wahr, wenn die Sicht selbst Einträge auf dem Server hat (oder es der aktive Server des Bots ist); die App liest das Feld, es bleibt. Ohne eigene sichtbare Einträge holt `GET /servers/<relay>/players` die Liste selbst (höchstens 1 je Minute je Nutzer und Server, zählt gegen die Battlemetrics-Grenze des Nutzers); ihr Alter sagt so nichts über andere.
3. **Beobachtungsplätze.** Beobachtet und gezählt werden nur Rust-Server, zu denen ein Besitzer von Einträgen eine gültige Meldung hat und nicht gesperrt ist (`AppOptions.ownerValid`; der Haupt-Account auf dem aktiven Server immer). Je Nutzer höchstens 3 Rust-Server mit eigenen Einträgen (409 `too_many_servers`, „Du trackst schon auf 3 Rust-Servern …“). `user list` zeigt je Nutzer die Server mit Einträgen (Spalte `Tracker`) und die Art der Zulassung; `user block` gibt die Plätze frei (Einträge eines gesperrten Nutzers zählen nicht und sind für andere unsichtbar; sie bleiben gespeichert).
4. **Zuordnung gesperrt.** Eine bestehende Zuordnung ändert per `PUT /servers/<relay>/bm` nur, wer mit allen Besitzern von Einträgen auf diesem Server frisch im Team ist (oder selbst der einzige ist; für den aktiven Server zählt der Haupt-Account als Besitzer), sonst 403 `mapping_locked`. Fehlt die Zuordnung, bestimmt sie der Erste (automatisch bei genau einem Namenstreffer oder per `PUT`). Der Betreiber korrigiert sie per Kommandozeile: `node dist/main.js bm list` (Relay-ID, Rust-Server, Zuordnung, Einträge) und `bm set <Relay-ID|aktiv> <BM-ID>` (prüft die ID mit `RC_BM_TOKEN`; `apps/bot/src/bmcli.ts`). Festlegung: „im Team“ heißt hier die frische Stufe (wie beim Ändern fremder Einträge), weil die Zuordnung die Liste der anderen betrifft.
5. **Gekickte Mitglieder.** `teams.ts`: (a) Veto durch Dritte: die Beziehung U–V gilt nicht, wenn ein W mit U (oder mit V) in gegenseitiger Beziehung steht, jünger gemeldet hat als dieser und V (bzw. U) nicht mehr meldet; der Team-Stand des Bots ist dabei ein Teilnehmer wie jeder andere (für den Haupt-Account gilt er statt dessen App-Meldung). (b) Stufe „frisch“: `teammates(userId, relay, { fresh: true })` verlangt beide Meldungen höchstens 24 h alt (`TEAM_FRESH_MS`), allgemein gehalten für RCP-0054/0055. Ändern und Entfernen fremder Einträge (auch Gruppen umbenennen/entfernen und „Entfernen löscht alle sichtbaren Einträge“) nur mit frischer Beziehung zum Besitzer (`BmScope.writable`); fremde ohne bleiben unberührt. Lesen bleibt bei 30 Tagen. App: der Text des Servers nennt Besitzer und Grund, `stale_team` zeigt die App ohne Präfix.
6. **Battlemetrics-Kontingent.** Tracken per ID, `PUT …/bm` und der eigene Abruf der Online-Liste gehen über einen Eimer je Nutzer (`bmPerUser`, 20, 20 je Minute); Suchen und Auflösen je Nutzer (Token der Kommandozeile zählen als Haupt-Account). Ist der Spieler in der Gruppe schon sichtbar, antwortet der Server `already` ohne Anfrage bei Battlemetrics.
7. **Haupt-Account.** `api_users.admitted_by` (`code`, `main`, `revoked`; Migration 0017). Ohne Beitrittscode zugelassen (`main`) wird nur ein gültig gekoppelter Haupt-Account; die alte Liste geht nur an ihn. Gilt ein anderer gültiger Haupt-Account, wird der frühere (`main`) zu `revoked`, seine Geräte werden widerrufen, die nächste Anmeldung braucht den Beitrittscode (danach `code`). Sichtbarkeit in Piscord: ist keine Kopplung gültig, zeigt Piscord weiter die Liste des zuletzt zugelassenen Haupt-Accounts (bestehende Nutzer-Zeile), ohne neue Zulassung, damit eine abgelaufene Kopplung die Liste nicht verschwinden lässt.
8. **App, „Lokale Liste übernehmen“** nennt den Zielserver (`TrackerAdoptState.target`, aktiver Rust-Server der App).
9. **Tagesgrenze** für `resolve`: 200 je Nutzer und Tag (`resolvesPerUserDay`), danach 429 „Tagesgrenze …“.

**Token von Hand eines Steam-Geräts:** Die App fragt beim Eintragen eines Tokens von Hand `/me`; gehört es zu einer Steam-Anmeldung, lehnt sie es mit dem Hinweis auf „Mit Steam anmelden“ ab. Begründung: Ein Steam-Gerät braucht `relay` und die Team-Meldung, die nur der Weg „per Steam“ hat; beides für Token von Hand nachzubauen wäre ein zweiter Weg für dasselbe.

**Geänderte Antwortformen:**

- Änderungen (`untracked`, `regrouped`, `renamed`, `removed`) tragen optional `"skipped": { "entries": 1, "owners": ["Bob"] }`; `text` endet dann mit „; unberührt: 1 Eintrag gehört Bob, dessen App war seit über einem Tag nicht am Server“.
- Neu 409 `stale_team` (nur fremde Einträge ohne frische Beziehung betroffen, mit `skipped`), 403 `mapping_locked`, 409 `too_many_servers` auch für die Grenze je Nutzer, 429 für die Battlemetrics-Grenze je Nutzer und die Tagesgrenze der Auflösung.
- `history.from` und `sections`, `lastLogin`, `weekMs` beginnen frühestens beim frühesten sichtbaren Eintrag; `observed` siehe 2.
- Kommandozeile: `user list` mit Spalte `Tracker` und Zusatz `(Haupt-Account)`/`(Code nötig)` im Status; neu `bm list`, `bm set`.

Angepasste bestehende Tests: `rcp-0051-companion-server` (Haupt-Account gültig gekoppelt statt abgelaufen; Verlauf-Test mit „schon immer“-Eintrag), `rcp-0052-companion-login(-process)` (Spalte `Tracker`, Sperrtext), `rcp-0053-companion-tracker-team` (Beobachtung: je Server ein eigener Nutzer mit gültiger Meldung), `rcp-0053-desktop-companion` (Zuordnung gesperrt, solange Carl Einträge hat; `adopt.target`), `rcp-0027-kern` (Datei `bmcli.ts`).

Offen: Veto und frische Stufe sind nur gegen gestellte Meldungen geprüft; ein Team, dessen Mitglieder alle länger als einen Tag nicht am Server waren, kann fremde Einträge nur noch lesen.

## Nachtrag 2026-12-14: entfallen mit RCP-0061

Entfallen mit RCP-0061 (nur App): „Lokale Liste übernehmen“ (`adopt`, `dismissAdopt`, Kanäle `rc:tracker-adopt*`, `TrackerAdoptState`) und alle Zweige „mit Token von Hand“ (Sicht ohne `relay`, Gruppen ohne `relay`). Die Liste je Rust-Server per Steam ist jetzt die einzige Trackerliste der App; ein Feld `adoptDismissed` in `desktopTrackerRemote` wird nicht mehr gelesen.
