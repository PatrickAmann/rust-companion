---
id: RCP-0054
title: Companion-Server, Kartenmarker und Zonen im Team teilen
status: done
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0033, RCP-0052]
created: 2026-12-13
---

# RCP-0054: Companion-Server, Kartenmarker und Zonen im Team teilen

## Nutzer

Patrick (2026-12-12/13): Infos sollen zwischen den Teammitgliedern geteilt werden, „wie z. B. getrackte Spieler, Map-Marker etc.“; „Marker und Zonen sowie getrackte Spieler: Anzeige von ‚fremden‘ togglebar“.

Stand: Eigene Marker, Kreise und Rechtecke liegen je Server und Wipe nur lokal in der App (`map_items`, RCP-0033, höchstens 200). Das Datenmodell kennt schon eine Sichtbarkeit „Team“, sie hat bisher keine Wirkung.

## Akzeptanzkriterien

### A. Server

- Geteilte Karteneinträge liegen am Companion-Server (`api_map_items`): Besitzer (Nutzer), Rust-Server (Relay-ID), Wipe-Kennung, Art (Marker, Kreis, Rechteck), Lage und Maße in Spielkoordinaten, Name, Farbe, Symbol, Notiz, geändert am, geändert von. Dieselben Grenzen und Prüfungen wie in der App (`shared/mapitems.ts`): Werte außerhalb werden abgelehnt, nicht gekürzt.
- **Sichtbar** sind eigene Einträge und die der aktuellen Teammitglieder auf diesem Rust-Server (Team-Beziehung, RCP-0052), nur mit gültiger eigener Team-Meldung für diesen Server (sonst 403 `no_report`).
- **Ändern und Löschen** darf, wer einen Eintrag sieht (keine Rollen). Jede Änderung trägt den bearbeiteten Stand (`updatedAt`); ist der Eintrag inzwischen geändert, 409 `changed` mit dem aktuellen Stand (wie heute lokal „inzwischen geändert“).
- Endpunkte: `GET /api/v1/map/items?relay=&wipe=` (alle sichtbaren, mit `owner`: `self` oder Name des Teammitglieds, und einer Marke `rev` für „nichts geändert“), `POST /api/v1/map/items`, `PATCH`/`DELETE /api/v1/map/items/<id>`.
- **Wipe:** Die Wipe-Kennung (`Seed:Größe:Wipe-Zeit`) meldet die App aus der Serverinfo ihrer bestehenden Rust+-Verbindung. Einträge früherer Wipes liefert der Server nicht mehr aus und löscht sie nach 30 Tagen. Eine Wipe-Kennung, die keinem je von einem anderen Nutzer gemeldeten Stand gleicht, ist erlaubt (der Erste nach dem Wipe).
- Grenzen: höchstens 200 geteilte Einträge je Nutzer, Rust-Server und Wipe; Änderungen je Nutzer begrenzt.
- Der Server speichert keine Positionen von Spielern und keine Kartenbilder.

### B. App

- Jeder Karteneintrag ist **„nur ich“ oder „Team“**, wählbar beim Anlegen und nachträglich (`ItemEditor`). Standard beim Anlegen: „Team“, wenn per Steam angemeldet, sonst „nur ich“ (ohne Server gibt es die Wahl nicht).
- „Nur ich“ bleibt wie heute lokal. „Team“ liegt am Server; die App hält eine lokale Kopie des letzten Stands, damit die Karte ohne Verbindung zum Companion-Server weiter etwas zeigt (gekennzeichnet „Stand von …“; Änderungen an Team-Einträgen gehen dann nicht).
- Wechsel der Sichtbarkeit: „nur ich“ → „Team“ legt den Eintrag am Server an und entfernt ihn lokal; „Team“ → „nur ich“ (nur für eigene Einträge) holt ihn zurück und löscht ihn am Server.
- **Schalter „Einträge von Teammitgliedern zeigen“** als Ebene der Karte (Standard an, gilt für Karte und Minimap, gemerkt wie die übrigen Ebenen). Einträge anderer tragen den Namen des Besitzers.
- Abruf: beim Öffnen der Karte und danach alle 15 s, solange Karte oder Minimap offen sind (`rev` spart die Übertragung, wenn nichts geändert ist); nach eigener Änderung sofort.
- Basen (RCP-0043) können mit einem Marker verknüpft sein: Die Verknüpfung bleibt beim Wechsel der Sichtbarkeit bestehen; was das für geteilte Basen heißt, regelt RCP-0055.
- Mit Token von Hand (ohne Steam-Anmeldung) gibt es keine Team-Einträge.

## Grenzen (hart)

- Kein Nutzer erfährt etwas über Karteneinträge außerhalb seiner Team-Beziehungen.
- Notizen an Markern sind Freitext des Teams: nie im Log des Servers.
- Die App ohne Companion-Server verhält sich wie bisher.

## Offen

- Verlässt ein Mitglied das Team, verschwinden seine Einträge bei den anderen (Grundsatz aus RCP-0052). Ob ein Team Einträge eines ausgetretenen Mitglieds „behalten“ können soll, ist nicht vorgesehen.

## API: Antworten (Stand der Umsetzung)

Form wie RCP-0051/0053: JSON, Zeiten in ms seit Epoche, IDs als Zeichenketten, Fehler immer `{ "error": "<kennung>", "text": "<deutscher Text>" }`. Nur Geräte per Steam angemeldeter Nutzer (Token der Kommandozeile: 403 `no_user`; ohne Anmeldung per Steam gibt es die Wege nicht, 404). `relay` ist die Relay-ID, `wipe` die Wipe-Kennung `Seed:Größe:Wipe-Zeit` (`-?\d{1,20}:\d{1,6}:-?\d{1,13}`, Größe 1 bis 100 000; sie begrenzt die Koordinaten). Voraussetzung für alles: gültige eigene Team-Meldung für `relay` (sonst 403 `no_report`).

**`GET /api/v1/map/items?relay=<relay>&wipe=<wipe>[&rev=<rev>]`** → 200

```json
{
  "rev": "pF3k0wQ1cUz8mXJ2b9a7Lq",
  "unchanged": false,
  "items": [
    {
      "id": "17",
      "kind": "marker",
      "name": "Basis",
      "note": "Airlock Nord",
      "color": "red",
      "icon": "home",
      "x": 1200,
      "y": 900,
      "x2": null,
      "y2": null,
      "radius": null,
      "owner": "self",
      "writable": true,
      "createdAt": 1797069600000,
      "updatedAt": 1797070200000,
      "updatedBy": "Bob"
    },
    {
      "id": "21",
      "kind": "circle",
      "name": "Gefahr Ost",
      "note": "",
      "color": "red",
      "icon": "pin",
      "x": 2600,
      "y": 1400,
      "x2": null,
      "y2": null,
      "radius": 180,
      "owner": "Bob",
      "writable": false,
      "createdAt": 1797066000000,
      "updatedAt": 1797066000000,
      "updatedBy": "Bob"
    }
  ],
  "own": { "count": 1, "max": 200 }
}
```

Mit `rev` gleich der aktuellen Marke: `{ "rev": "pF3k0wQ1cUz8mXJ2b9a7Lq", "unchanged": true }` ohne Einträge.

- `owner`: `self` oder Name des Teammitglieds im Spiel (aus dessen eigener Team-Meldung, sonst `Teammitglied`). `writable`: eigener Eintrag oder frische Beziehung zum Besitzer (beide Meldungen höchstens 24 h alt). `updatedBy`: `self`, Name eines Teammitglieds der eigenen Sicht oder `null` (jemand außerhalb der eigenen Sicht).
- Älteste zuerst (`id`). `own.count`: eigene Einträge auf diesem Server und Wipe, `own.max` die Grenze.

**`POST /api/v1/map/items`** mit `{ "relay", "wipe", "kind", "name", "note", "color", "icon", "x", "y", "x2", "y2", "radius" }` → 201 `{ "result": "created", "item": { … wie oben … } }`. Marker ohne `x2`/`y2`/`radius` (oder `null`), Kreis mit `radius`, Rechteck mit `x2`/`y2` (Ecken werden geordnet).

**`PATCH /api/v1/map/items/<id>?relay=&wipe=`** mit denselben Feldern (ohne `relay`/`wipe`) und `"updatedAt": <bearbeiteter Stand>` (Pflicht) → 200 `{ "result": "updated", "item": { … } }`. Die Art bleibt (sonst 400).

**`DELETE /api/v1/map/items/<id>?relay=&wipe=[&updatedAt=<Stand>]`** → 200 `{ "result": "deleted", "id": "17" }`. Mit `updatedAt` (die App schickt ihn immer) nur, wenn der Stand passt.

Fehler:

- 400 `bad_request` (Feld fehlt, falscher Typ, Text zu lang, Wert außerhalb der Grenzen oder der Karte, unbekannte Farbe/Symbol/Art, Wipe-Kennung unlesbar, Art geändert). Texte werden bereinigt (Steuerzeichen, Leerraum), nie gekürzt.
- 403 `no_report`, 403 `no_user`.
- 404 `not_found` („Eintrag nicht gefunden“): unbekannt, fremd, anderer Server, anderer Wipe, früherer Wipe des Besitzers. Immer derselbe Rumpf.
- 409 `changed` mit dem aktuellen Stand:

```json
{ "error": "changed", "text": "Der Eintrag wurde inzwischen geändert", "item": { "id": "17", "name": "Bob war hier", "updatedBy": "Bob", "…": "…" } }
```

- 409 `stale_team`: „Nur lesen: Der Eintrag gehört Bob. Ändern geht erst wieder, wenn eure beiden Apps in den letzten 24 Stunden am Companion-Server waren“.
- 409 `too_many` (200 je Nutzer, Server und Wipe; 600 je Nutzer insgesamt), 409 `too_many_servers` (3 Rust-Server mit eigenen Einträgen), 429 `rate_limited` mit `Retry-After` (Änderungen je Nutzer).

## Umsetzung

Stand 2026-12-13, auf dem Branch `claude/desktop-app`. Server: `apps/bot/src/mapitems.ts` (`createSharedMap`, Prüfung `parseMapFields`, `mapRev`), Wege in `apps/bot/src/api.ts` (`mapRoute`), Tabellen `api_map_items` und `api_map_wipes` (`packages/core/src/db/schema.ts`, Migration 0018, nur neue Tabellen), `service.ts`. App: `apps/desktop/src/main/sharedmap.ts` (`createSharedMap`), `map.ts` (Wechsel der Sichtbarkeit), `mapitems.ts` (`check`), `companion-api.ts` (Wege, strenge Prüfung `parseMapItem`/`parseMapList`, `changed` mit Stand), `companion.ts` (`mapAccess`, `mapNoReport`, `reportBlocker`), `bases.ts` (Team-Marker, `relinkMarker`), `core.ts`, `bridge.ts`, `preload/index.ts`, `shared/api.ts` (`MapSharedState`, Ebene `shared`), `shared/mapitems.ts` (`MapItemTeam`, `isTeamId`), `fake.ts` (Dresh teilt zwei Einträge), Oberfläche `renderer/map/ItemEditor.tsx`, `MapCanvas.tsx`, `MapLayers.tsx`, `views/MapView.tsx`, `styles.css`. Festlegungen mit Begründung:

- **Zugriff wie beim Tracker (Befunde des Reviews von RCP-0053):** Lesen mit Team-Beziehung (30 Tage, Veto durch Dritte, gesperrte Nutzer weder Teilnehmer noch sichtbar), Ändern und Löschen fremder Einträge nur mit frischer Beziehung (`teammates(…, { fresh: true })`), eigene immer. Voraussetzung überall die eigene gültige Meldung für den Server. Die Prüfung liegt in einer Funktion: `access(userId, relayId)` liefert sichtbare und änderbare Besitzer, `visibleItem(access, wipe, id)` sagt für einen Eintrag „sichtbar“ und „änderbar“ (Schnittstelle für RCP-0055).
- **Kein Orakel:** fremde, unbekannte und andere Server/Wipes antworten mit demselben 404. Die Eingabe wird vor der Meldung und dem Eintrag geprüft, damit fremde und unbekannte IDs denselben Weg laufen. `rev` ist ein Hash über genau die Antwort der eigenen Sicht (Einträge mit Besitzer- und Bearbeiternamen, `writable`): eine Änderung außerhalb der Sicht ändert sie nicht, eine leere Sicht hat für alle dieselbe Marke.
- **Wipe je Besitzer:** `api_map_wipes` merkt je Nutzer und Rust-Server die zuletzt gemeldete Kennung (jede Anfrage mit gültiger Meldung). Ein Eintrag gilt als „früherer Wipe“, wenn seine Kennung nicht die zuletzt gemeldete seines **Besitzers** ist; er wird nicht mehr ausgeliefert und 30 Tage nach dem Wechsel des Besitzers gelöscht. Eine falsche Kennung (frei behauptet) trifft so nur die eigenen Einträge: sie kann Einträge anderer weder ausblenden noch löschen, und wer eine falsche Kennung abfragt, sieht nur Einträge mit genau dieser Kennung. Eine neue Kennung, die noch niemand gemeldet hat, ist erlaubt. Zusätzlich: Einträge eines Nutzers, der die Karte eines Servers 90 Tage nicht abgerufen hat, werden gelöscht (sonst blieben sie für immer, wenn jemand aufhört zu spielen). Aufräumen höchstens stündlich bei einer Anfrage.
- **Grenzen:** 200 je Nutzer, Server und Wipe (wie lokal); 3 Rust-Server mit eigenen Einträgen und 600 Einträge insgesamt je Nutzer (gegen erfundene Relay-IDs; zählt auch frühere Wipes, bis sie gelöscht sind); Änderungen je Nutzer 60 auf Vorrat, 1 je Sekunde (`mapWritesPerUser`, statt der allgemeinen Grenze für Änderungen je Token, die für das Verschieben von Markern zu eng wäre); Abrufe zählen gegen die allgemeine Grenze je Token (60, 1 je Sekunde; die App fragt alle 15 s).
- **`user block`:** blendet aus, löscht nicht (wie beim Tracker): gesperrte Nutzer sind keine Teilnehmer, ihre Einträge sieht niemand; `unblock` zeigt sie wieder.
- **Prüfung wie in der App, aber streng:** eigene Fassung im Bot (der Bot hängt nicht von `apps/desktop` ab), ein Test hält Grenzen und Auswahl gleich. Abweichend von der App wird ein zu langer Text abgelehnt statt gekürzt; Marker mit Radius oder Ecke und Kreise mit Ecke werden abgelehnt statt verworfen.
- **IDs:** AUTOINCREMENT, nie wieder vergeben. **Log:** nur `Nutzer #n (Gerät #m): Karteneintrag #id angelegt|geändert|gelöscht`, nie Namen, Notizen, Relay-IDs.
- **App, IDs:** Team-Einträge tragen in der App die negative Server-ID als `id` (`visibility: 'team'`, `team` mit Besitzer, „nur lesen“-Grund und letztem Bearbeiter). So bleiben Brücke, Oberfläche und die Verknüpfung der Basen bei einer Zahl; lokale IDs bleiben positiv.
- **App, Abruf:** `map.read()` (also nur, solange Karte oder Minimap fragen) stößt `sharedmap.read` an; der Abruf läuft höchstens alle 15 s, nach eigener Änderung sofort, mit `rev`. Nach `no_report` stößt die App einmal je Relay-ID eine Team-Meldung an (`companion.mapNoReport`) und fragt nach 3 s wieder; die Erklärung nennt den Grund, warum die App gerade nicht meldet.
- **App, lokale Kopie:** `rust_state` `desktopSharedMap` mit Schlüssel der Anmeldung (Hash aus Adresse, Token, SteamID), höchstens 5 Rust-Server. Ohne Anmeldung per Steam oder mit anderer Anmeldung wird sie verworfen. Als aktuell gilt der Stand bis 45 s nach dem letzten gelungenen Abruf; danach, nach einem gescheiterten Abruf oder einer gescheiterten Änderung (nicht erreichbar, Token abgelehnt) ist er „Stand von …“ und nur zu lesen, bis ein Abruf gelingt.
- **App, Wechsel der Sichtbarkeit:** „nur ich“ → „Team“: Stand und Eingabe lokal prüfen, am Server anlegen, dann lokal löschen; scheitert das Anlegen, bleibt alles lokal. „Team“ → „nur ich“ (nur eigene, nur änderbar): lokal anlegen (lokale Grenze 200), am Server mit dem bearbeiteten Stand löschen; scheitert das, wird die lokale Kopie zurückgenommen und der Team-Eintrag bleibt. Danach hängt `bases.relinkMarker` die Verknüpfung einer Basis um.
- **Basen:** Eine lokale Basis kann auf einen Team-Marker zeigen; gespeichert wird das ohne Migration als negative `bases.marker_id`. Die Auswahl der Basis bietet Team-Marker aus der lokalen Kopie an. Fehlt der Marker (gelöscht, ausgetreten, nicht angemeldet), gilt die Basis als nicht verknüpft (wie bisher). Was geteilte Basen sind, bleibt RCP-0055.
- **App, Oberfläche:** „Sichtbar für: Nur ich | Team“ im Formular, nur per Steam angemeldet (Standard beim Anlegen „Team“), sonst der bisherige Satz. Fremde Einträge: Kennzeichen „von <Name>“, „Nur ich“ gesperrt. Nur lesbare Einträge: Felder gesperrt, Grund als Hinweis, kein Speichern, kein Löschen, Verschieben auf der Karte abgelehnt. Ebene „Einträge von Teammitgliedern“ (`shared`, Standard an, je Karte und Minimap gemerkt wie die übrigen Ebenen); eigene Team-Einträge zählen zur Ebene „Eigene Marker & Zonen“. Die Liste heißt jetzt „Marker & Zonen“ und zeigt bei Team-Einträgen den Besitzer bzw. „Team“; über ihr steht „Team-Einträge: Stand von …“, wenn die Kopie nicht aktuell ist. Fremde Marker mit gestrichelter Kante und Namen des Besitzers unter dem Namen.
- **Was hinausgeht:** Relay-ID und Wipe-Kennung des aktiven Servers sowie genau die Felder des Eintrags (Art, Name, Notiz, Farbe, Symbol, Lage, Maße), bei Änderungen der bearbeitete Stand. Nie Sichtbarkeit, IDs der App, Basen, Positionen von Spielern oder Kartenbilder.

Angepasste bestehende Tests: `rcp-0033-desktop-karte` (`saveItem`/`deleteItem` liefern jetzt immer ein Promise; negative IDs sind an der Brücke gültig, `deleteMapItem` reicht den Stand weiter), `rcp-0043-desktop-basen` (neue Abhängigkeit `sharedMarkers` in `core.ts`), `rcp-0027-kern` (neue Datei `mapitems.ts` im Bot), `rcp-0035-desktop-statistik` (Liste der Ebenen um `shared` länger). Neue Tests: `test/rcp-0054-companion-server-marker.test.ts` (Server), `test/rcp-0054-desktop-marker.test.ts` (App, echte Umsetzung gegen den echten Server), Rauchtest `[RCP-0054]` mit Bildschirmfotos `karte-team`, `karte-team-editor`, `karte-team-ebene-aus`, `karte-team-ohne-server`.

## Offen / nicht geprüft

- Regeln „Spielernähe“ der Automation (RCP-0042) beziehen sich nur auf lokale Marker; nach einem Wechsel ins Team zeigt eine solche Regel „Marker fehlt“.
- Ein ausgetretenes Mitglied behält seine Einträge; wer sie „übernehmen“ will, legt sie neu an (siehe „Offen“ oben).
- Zeitverhalten über Team-Grenzen nicht gemessen (dieselben Abfragen für sichtbare und unsichtbare IDs).
- Kein Test gegen einen echten Server mit HTTPS; die Anzeige in der Minimap ist nur über dieselbe Ebene geprüft (eigener Schalter je Fenster), nicht mit Bildschirmfoto.

## Nachtrag (RCP-0055, Nacharbeit nach Review)

- **Wipe-Kennung:** Die gemerkte Kennung je Nutzer und Rust-Server ersetzt nur eine vollständige mit größerer Wipe-Zeit; ältere oder unvollständige Meldungen ändern nichts (auch das Ausliefern nicht). Die App meldet nur die Kennung der bestehenden, bestätigten Verbindung, sonst fragt sie mit `peek=1` (nur lesen). Der Weg der Karte löst kein Löschen geteilter Codes aus.
- **„Team → nur ich“ nach Netzfehler** (`unreachable`, `timeout` beim Löschen am Server): die App fragt nach (`SharedMap.check`); noch da → lokale Kopie zurückgenommen, weg → sie bleibt, nicht feststellbar → sie bleibt auch (doppelt ist besser als weg). Nach einem mehrdeutigen Fehler beim Anlegen ruft sie den Stand neu ab.
- **Abmelden:** `desktopSharedMap` wird sofort geleert (nicht erst beim nächsten Abruf der Karte).
