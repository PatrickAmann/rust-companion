---
id: RCP-0054
title: Companion-Server, Kartenmarker und Zonen im Team teilen
status: active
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
