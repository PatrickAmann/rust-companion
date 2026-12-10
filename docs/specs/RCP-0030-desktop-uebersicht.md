---
id: RCP-0030
title: Desktop-App, Übersicht mit Live-Daten (Status, Team, Geräteliste)
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 2
depends_on: [RCP-0029]
created: 2026-12-10
---

# RCP-0030: Desktop-App, Übersicht mit Live-Daten (Status, Team, Geräteliste)

## Nutzer

Mit den nächsten Schritten selbstständig fortfahren (Patrick, 2026-12-10, abwesend). Zielbild ist die Übersicht aus `docs/mockups/04-desktop-app.html` (Variante C „Raster“, gewählt 2026-12-10). Diese Spec ist ohne Rückfrage entstanden und liefert bewusst nur den Teil, der ohne neue Entscheidungen geht.

## Akzeptanzkriterien

- Die Ansicht „Übersicht“ zeigt für den aktiven Server, solange die Verbindung steht:
  - eine Leiste mit vier Werten: Spieler (mit Maximum und Queue), Uhrzeit im Spiel (mit „bis Tag/Nacht“, sobald gemessen), Wipe (Datum und „vor n Tagen“), Karte (Größe und Seed);
  - das Team: Name, online/offline, Leader, Planquadrat bei bekannter Position, bei Toten „tot“;
  - die gekoppelten Geräte des Servers mit Name und Art (ohne Zustand, ohne Schalten).
- Ohne Verbindung steht dort der Grund (wie in der Server-Kachel) und der letzte bekannte Stand mit Uhrzeit, falls es einen gibt. Ohne aktiven Server ein Hinweis mit Sprung zur Ansicht „Server“.
- Die Daten erneuern sich von selbst (Team und Zeit etwa alle 10 s, Serverinfo etwa alle 60 s), ohne das Limit von Rust+ zu reizen: nie mehr Anfragen als im Bot (Info 60 s, Team 15 s, Zeit 30 s) plus eine Abfrage beim Öffnen.
- Namen von Spielern, Servern und Geräten erscheinen als Text (kein HTML), gekürzt wie im Bot.
- Bot und Kern verhalten sich unverändert.
- Tests: Lesen und Aufbereiten der Antworten mit Fake-Relay (auch unvollständige Antworten, Abbruch der Verbindung, Wechsel des Servers); Rauchtest gegen die Probe-Daten.

## Nicht-Ziele

- Die Felder „Timer“ und „Ereignisse“ der Übersicht, der Raid-Alarm, Upkeep des TC, Schalter und Szenen.
- Verlauf über die Laufzeit der App hinaus (Statistik).
- Ein gemeinsames Zustandsmodul im Kern für Bot, Companion-Server und App (siehe RCP-0029, „Zur Bestätigung“ 1). Das Lesen der Antworten liegt hier in der App.

## Notizen

- Quellen: `getInfo`, `getTime`, `getTeamInfo` über `ServerLink.request`; „bis Tag/Nacht“ aus `createGameTime` des Kerns (misst wie im Bot über `rust_state.gameTime`).
- Planquadrat über `gridLabel` aus `team.ts` des Kerns.
- Die Übersicht im Mockup hat vier Felder (Team, Geräte, Timer, Ereignisse); hier entstehen zwei. Timer und Ereignisse brauchen eigene Entscheidungen (Timer anlegen, was nach dem Wegfall der Event-Marker als Ereignis zählt).

## Umsetzung

- 2026-12-10, in einem Zug und ohne Rückfrage umgesetzt (Patrick abwesend; kein Review durch ein zweites Modell). **Nicht in `main` gemergt und nicht gepusht** (Branch `claude/desktop-app`).
- `apps/desktop/src/main/overview.ts`: `createOverview` (liest `getInfo`, `getTeamInfo` und über `createGameTime` des Kerns die Uhrzeit; Höchstalter 60 s / 15 s / 30 s; gleichzeitige Aufrufe teilen sich eine Abfrage; Stand je aktivem Server), `parseInfo`, `parseTeam`. `DesktopCore.overview()`, Brücke `rc:overview`, `window.rc.overview()`.
- Oberfläche: Ansicht „Übersicht“ nach Variante C mit Leiste (Spieler, Im Spiel, Wipe, Karte) und den Feldern Team und Geräte; fragt alle 5 s, der Hauptprozess entscheidet über neue Anfragen.
- Probe-Daten: das Probe-Relay beantwortet `getInfo`, `getTime` und `getTeamInfo`.
- **Abweichungen und Festlegungen:**
  - Viertes Feld der Leiste ist „Karte“ (Größe, Seed) statt „Upkeep“ aus dem Mockup: Upkeep braucht einen Storage Monitor am TC (Nicht-Ziel).
  - „bis Tag/Nacht“ erscheint erst, wenn der Kern die Dauer gemessen hat (wie `!time` im Bot, nach etwa 5 gemessenen Minuten je Phase); bis dahin „Dauer wird noch gemessen“. Die App nimmt dafür alle 60 s eine Zeitprobe, auch wenn die Übersicht zu ist.
  - Beim Team steht „tot“ nur bei Mitgliedern, die online sind; „seit wann“ und der Todesort fehlen noch.
  - Eine leere Antwort auf `getTime` zeigt der Kern als `00:00` (Verhalten von `gametime.ts`, hier nicht geändert).
- **Tests:** `test/rcp-0030-desktop-uebersicht.test.ts` (9 Tests: Lesen der Antworten, ohne Server, verbunden, Takt je Art, gleichzeitige Aufrufe, Fehler einzelner Antworten, ohne Verbindung, Wechsel des Servers); der Rauchtest der Kopplung prüft zusätzlich die Übersicht gegen die Probe-Daten (Werte der Leiste, Team mit HTML im Namen als Text, Gerät).
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` und der volle Testlauf mit `RC_TEST_PISCORD_REPO` grün: 67 Dateien, 1282 Tests bestanden, 2 übersprungen, keine unbehandelten Fehler; Bildschirmfoto der Übersicht im Xvfb angesehen (hell).
- **Offen / nicht geprüft:** echte Antworten eines Rust-Servers in der App (die Feldnamen stammen aus dem Bot, der sie im Betrieb liest); Darstellung unter Windows und im dunklen Design; lange Teams und lange Namen in der Leiste.

## Nachtrag 2026-12-10: Server öffnen, Platzhalter beim Laden

Nach dem ersten Test mit echtem Login (Patrick):

- Ein Klick auf eine Server-Kachel macht den Server aktiv und öffnet sofort seine Übersicht (vorher: nur aktiv machen). Der Klick auf den schon aktiven Server öffnet ebenfalls die Übersicht.
- Solange Werte noch nicht gelesen sind, zeigen Serverliste, Übersicht und Einstellungen graue Platzhalter (`data-testid="skeleton"`) statt leerer Felder oder „–“. In der Übersicht gilt das, bis die erste Antwort da ist, und solange die Verbindung zum eben gewählten Server noch aufgebaut wird. Scheitert die Verbindung, stehen wie bisher Grund und „–“.
- Die Übersicht merkt sich je Server den letzten Stand in der Oberfläche und zeigt ihn beim Zurückkehren sofort; die nächste Abfrage ersetzt ihn.
- Geprüft: Rauchtest (Klick auf die Kachel öffnet die Übersicht, danach keine Platzhalter mehr). Nicht geprüft: das Aussehen der Platzhalter mit echtem Server.
