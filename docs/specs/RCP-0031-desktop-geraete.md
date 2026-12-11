---
id: RCP-0031
title: Desktop-App, Geräte: Zustand und Schalten
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 2
depends_on: [RCP-0030]
created: 2026-12-10
---

# RCP-0031: Desktop-App, Geräte: Zustand und Schalten

## Nutzer

Nächster Schritt der Desktop-App nach der Übersicht (Patrick, 2026-12-10; PLAN Phase 4, Punkt 4, erster Teil). Zielbild ist die Ansicht „Geräte & Kameras“ aus `docs/mockups/04-desktop-app.html`. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- Die Ansicht „Geräte & Kameras“ zeigt die per Rust+ gekoppelten Geräte des aktiven Servers (Tabelle `devices` des Kerns), gruppiert nach Art:
  - Smart Switch: an/aus, mit Schalter;
  - Smart Alarm: bereit/ausgelöst und „zuletzt ausgelöst“;
  - Storage Monitor: Inhalt (Gegenstände mit Menge) und bei einem Tool Cupboard „Upkeep reicht noch …“ bzw. „Upkeep verfällt“, unter 24 h in Warnfarbe.
- Der Zustand kommt über `getEntityInfo`, höchstens alle 60 s je Gerät (wie im Bot), dazu sofort bei Broadcast `entityChanged`, nach jeder neuen Verbindung und nach einer Geräte-Kopplung per Push. Abfragen nur für den aktiven Server und nur mit Verbindung.
- Schalten eines Smart Switch: mit Frist (8 s wie im Bot), Ergebnis und verständlicher Fehlermeldung. Während des Schaltens ist der Schalter gesperrt; danach zeigt er den vom Gerät gemeldeten Zustand, nicht den erhofften.
- Ein Gerät, das Rust+ nicht mehr kennt (im Spiel zerstört), steht als „nicht erreichbar“ da; die App bleibt bedienbar.
- Nach einem Wechsel des aktiven Servers oder einer neuen Verbindung erscheint kein Zustand des alten Servers bei den Geräten des neuen.
- „Zuletzt ausgelöst“ eines Smart Alarms stimmt auch, wenn die Auslösung nur als Alarm-Push ankommt (analog `devices.alarmed` im Kern).
- Umbenennen (eigener Name, höchstens 50 Zeichen) und Entfernen (mit Rückfrage) eines Geräts aus der App, wie `!rust geraet <n> name|entfernen` im Bot.
- In der Übersicht ersetzt eine kompakte Geräteliste mit Zustand und Schnellschaltern den Hinweis „Zustand und Schalten kommen noch“.
- Die Brücke prüft Eingaben (Typ, Entity-ID, Länge des Namens); das Gerät muss zum aktiven Server gehören.
- Bot und Kern verhalten sich unverändert.
- Tests: Modul-Tests mit Fake-Relay und eigener Uhr; der Rauchtest spielt gegen die Probe-Daten „schalten → Zustand wechselt“, Umbenennen und Entfernen durch.

## Nicht-Ziele

- Szenen, Zeitpläne, Regeln, Hotkeys.
- Kameras (in der Ansicht steht ein Hinweis „Kameras kommen noch“).
- Benachrichtigungen und Alarmverlauf (nächster Schritt), Upkeep-Verlauf.
- Namen der Gegenstände (siehe „Offen“).

## Notizen

- Vorbild im Kern: `packages/core/src/devices.ts` (Takt, `Relay-Fehler` = „nicht erreichbar“, `setEntityValue` mit 8 s Frist, danach Nachlesen, `lastTriggered` bei Broadcast und Alarm-Push). Dessen Leser der Antwort ist nicht exportiert und zählt nur Plätze und Mengen; die App braucht die einzelnen Gegenstände.
- Protokoll: `AppEntityPayload` (`value`, `items[]` mit `itemId`/`quantity`/`itemIsBlueprint`, `capacity`, `hasProtection`, `protectionExpiry` in Unix-Sekunden).

## Umsetzung

- 2026-12-10, ohne Rückfrage umgesetzt. **Nicht committet, nicht gemergt, nicht gepusht** (Branch `claude/desktop-app`).
- Vorarbeit (reines Umräumen): `apps/desktop/src/renderer/App.tsx` aufgeteilt in `ui.tsx` (gemeinsame Bausteine und Formatierer) und `views/ServersView.tsx`, `OverviewView.tsx`, `SettingsView.tsx`, `Placeholder.tsx`.
- `apps/desktop/src/main/devices.ts`: `createDevices({ db, servers, now, log, onChange })` und `parseEntity`. `read()` liefert sofort den letzten Stand und stößt fällige Abfragen im Hintergrund an (nacheinander, eine Runde je Verbindung); jede Antwort meldet `onChange`. `setSwitch`, `rename`, `remove`, `broadcast`, `alarmed`, `connected`, `paired`.
- `core.ts`: `createServerLink` bekommt `onBroadcast` und ein `onConnected`, das die Geräte neu liest; Push `alarm` setzt `devices.last_triggered` (Name aus dem Titel des Pushs wie im Bot), ein Geräte-Pairing liest das neue Gerät sofort. Neue Aufrufe `devices()`, `switchDevice`, `renameDevice`, `removeDevice` in `DesktopCore`, Brücke (`rc:devices`, `rc:device-switch`, `rc:device-rename`, `rc:device-remove`), Preload und `src/shared/api.ts` (`DevicesState`, `DeviceSummary`, `StorageSummary`, `DeviceResult`).
- Oberfläche: `src/renderer/devices.tsx` (`useDevices`: liest bei `rc:changed` und alle 5 s; `Toggle`, `deviceState`, `upkeep`), `views/DevicesView.tsx` (Gruppen Schalter, Alarme, Storage Monitor, Andere; Karte je Gerät mit Umbenennen und Entfernen; Hinweis „Kameras kommen noch“), Geräteliste mit Schnellschaltern in `views/OverviewView.tsx`.
- Probe-Daten (`fake.ts`): vier Geräte (Schalter „Licht Base“, „Alarm Kern“, Tool Cupboard „Haupt-TC“ mit 7 h 40 min Upkeep, zerstörter Schalter „Tor alt“); das Probe-Relay beantwortet `getEntityInfo`/`setEntityValue` und schickt nach dem Schalten `entityChanged`.
- Kern: keine Änderung.
- **Abweichungen und Festlegungen:**
  - Eigener Leser `parseEntity` in der App statt des Lesers im Kern (dort nicht exportiert und ohne Gegenstände). Die Regeln sind dieselben; ein gemeinsamer Leser im Kern wäre ein späterer Schritt (wie das gemeinsame Zustandsmodul aus RCP-0029).
  - Abfragen laufen nur, solange eine Ansicht mit Geräten offen ist (Übersicht oder „Geräte & Kameras“), dazu einmal je neuer Verbindung und je Kopplung. Ohne offene Ansicht fragt die App nicht alle 60 s (weniger Last; Broadcasts kommen trotzdem an). *Später geändert:* Seit RCP-0032 fragt `core.watch()` alle 5 s auch ohne offene Ansicht (je Gerät weiter höchstens alle 60 s), damit dem Protokoll nichts entgeht; seit RCP-0045 läuft die Runde mit 400 ms Abstand durch die gemeinsame Drossel und meldet `rc:changed` nur bei geändertem Stand.
  - `devices()` wartet nicht auf die Antworten: Geräte ohne Stand kommen als `pending` (Platzhalter), die Oberfläche lädt bei `rc:changed` nach. Ein hängendes Gerät hält so die Ansicht nicht auf.
  - Die Aufrufe der Brücke tragen `relayId` und `entityId`; passt `relayId` nicht zum aktiven Server, wird abgelehnt („Gerät unbekannt“). So trifft ein Klick während eines Serverwechsels nie ein Gerät gleicher Entity-ID auf dem anderen Server. Die Oberfläche zeigt Antworten für einen anderen Server nicht an.
  - Schalten: nach `setEntityValue` wird einmal `getEntityInfo` nachgelesen (eine zusätzliche Abfrage je Nutzeraktion, wie im Bot). Meldet das Gerät den alten Zustand, ist das ein Fehler („Geschaltet, aber das Gerät meldet weiter …“). Bleibt das Nachlesen aus, gilt „Geschaltet; der neue Zustand ist noch nicht bestätigt“. Ein zweiter Aufruf für dasselbe Gerät während des Schaltens wird abgelehnt.
  - „Nicht erreichbar“ zeigt den letzten bekannten Wert nicht mehr als Zustand an; der Schalter ist gesperrt. Der nächste erfolgreiche Abruf oder Broadcast hebt es auf.
  - Tool Cupboard = `hasProtection` oder `protectionExpiry > 0`. „Upkeep verfällt“ steht bei einem Tool Cupboard ohne `protectionExpiry` oder mit Ablauf in der Vergangenheit. Andere Behälter zeigen „n von m Plätzen belegt“.
  - Storage Monitor: Ein Broadcast ohne `capacity` (unvollständiger Inhalt) ersetzt den Stand nicht; der nächste Abruf liest ihn.
  - Gleiche Gegenstände sind zusammengezählt (Blaupausen getrennt), größte Menge zuerst, höchstens 100 Einträge.
  - Eigener Name höchstens 50 Zeichen nach `printable` (wie der Button „Umbenennen“ im Bot); die Brücke lehnt Eingaben über 200 Zeichen vorab ab. Namen in Antworten sind auf 60 Zeichen gekürzt.
  - Entfernen löscht nur die Zeile in der App. Facepunchs Verlauf kennt die Kopplung weiter: Beim nächsten Koppeln des Accounts (`importHistory`) kommt das Gerät wieder (im Bot genauso).
  - Reihenfolge der Geräte: Reihenfolge der Kopplung (`rowid`, wie im Bot), innerhalb der Gruppen. `Overview.devices` (RCP-0030) bleibt in der Brücke, die Übersicht nutzt jetzt `devices()`.
  - Angepasste Desktop-Tests: `rcp-0028-desktop.test.ts` (Kanäle der Brücke), `rcp-0029-desktop-kopplung.test.ts` (Probe koppelt vier Geräte statt eines), Rauchtest (Aufrufe von `window.rc`, neuer Ablauf). `RC_TEST_SHOTS=<ordner>` legt im Rauchtest Bildschirmfotos ab (hell und dunkel).
  - Neue Farbvariablen `--bg-danger` und `--fill-control` (aus dem Mockup).
- **Tests:** `test/rcp-0031-desktop-geraete.test.ts` (27 Tests: Lesen der Antwort, Zustand je Art, Takt, „nicht erreichbar“, Fehler ohne Antwort, Broadcast, Alarm per Broadcast und Push, Kopplung, Serverwechsel samt später Antwort, Neuverbindung, Schalten samt Sperre, Frist und abweichendem Zustand, Umbenennen, Entfernen, Eingabeprüfung der Brücke, Probe-Daten); Rauchtest: Schnellschalter in der Übersicht, Ansicht „Geräte & Kameras“ mit allen Gruppen, Ausschalten, Fehlertext für das zerstörte Gerät, Umbenennen (HTML im Namen bleibt Text), Entfernen mit Rückfrage.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm test` nach `pnpm --filter @rust-companion/desktop build`: 61 Dateien bestanden, 8 übersprungen, 1282 Tests bestanden, 29 übersprungen (ohne `RC_TEST_PISCORD_REPO`, die Piscord-Integrationstests liefen also nicht); der Rauchtest lief mit (Xvfb). Bildschirmfotos von Übersicht und „Geräte & Kameras“ (auch mit offener Rückfrage) hell und dunkel im Xvfb angesehen.
- **Offen / nicht geprüft:**
  - **Namen der Gegenstände:** Der Kern hat keine Zuordnung Item-ID → Name. Die App zeigt „ID <nr>“ mit Menge. Eine Item-Liste braucht eine Quelle mit geklärter Lizenz (PLAN, „Eigener Code“: Lizenz der Item-Daten vorher klären). Erledigt mit RCP-0044 (kleine eigene Tabelle, Herkunft dort).
  - Echte Antworten eines Rust-Servers: ob `hasProtection` bei jedem Tool Cupboard gesetzt ist (auch ohne Upkeep), ob Broadcasts eines Storage Monitors den vollen Inhalt tragen, und ob der Server nach dem eigenen Schalten einen Broadcast schickt. Die Feldnamen stammen aus dem Protobuf und dem Bot.
  - Ob der Titel eines Alarm-Pushs immer dem Kopplungsnamen des Smart Alarms entspricht (Annahme des Bots, hier übernommen).
  - Darstellung unter Windows; sehr viele Geräte; sehr lange Namen in den Karten.
  - Viele Geräte nach dem Verbinden: Die erste Runde fragt alle nacheinander ab (wie der Bot); ein eigenes Tempolimit gibt es nicht.
