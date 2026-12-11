---
id: RCP-0045
title: Desktop-App, Nacharbeit aus dem Gesamtreview
status: done
started: 2026-12-11
finished: 2026-12-11
type: fix
priority: 2
depends_on: [RCP-0028, RCP-0029, RCP-0031, RCP-0032, RCP-0042, RCP-0043]
created: 2026-12-11
---

# RCP-0045: Desktop-App, Nacharbeit aus dem Gesamtreview

## Nutzer

RCP-0028 bis RCP-0044 sind einzeln gebaut und gereviewt. Ein Review des Zusammenspiels hat Stellen gefunden, an denen die Teile zusammen mehr Last erzeugen, mehr löschen oder schlechter enden, als jedes für sich erwarten lässt. Diese Spec behebt sie. Sie ist ohne Rückfrage entstanden; Festlegungen stehen unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

**Mittel**

- **M1 Gemeinsame Drossel für Rust+.** Alle Anfragen der App an Rust+ gehen durch eine zentrale Hülle um `ServerLink.request` (in der App, nicht im Kern); kein Modul fragt daran vorbei. Sie rechnet mit einem Vorrat von 15 und einem Nachschub von 2 je Sekunde (öffentlich bekannt, nicht gemessen: 25 und 3), Kosten `getMap` 5, `sendTeamMessage` 2, `cameraInput` 0,01, sonst 1.
  - Vorrang: (1) Schalten durch Nutzer, Szenen und Regeln samt Nachlesen, Kamera abbestellen; (2) Team, Info, Zeit, Kamera-Abo und -Steuerung, Teamchat; (3) Geräterunde, Marker, Kartenbild.
  - Klasse 1 wird nie verworfen, höchstens 3 s verzögert, danach eine klare Meldung. Klassen 2 und 3 verfallen nach 10 bzw. 15 s Wartezeit; die Module fragen im nächsten Takt wieder.
  - Die Geräterunde fragt mit 400 ms Abstand statt als Block.
  - Wechsel des Servers oder eine neue Verbindung beendet Wartende mit einem Fehler; nichts davon geht an die neue Verbindung. `stop()` räumt ab; es bleibt kein Zeitgeber. Die Uhr ist einspritzbar.
  - Die Frist von 8 s beim Schalten gilt ab dem Klick, samt Wartezeit; die 10 s des Relays zählen ab dem Absenden.
  - Bestehende Einzelgrenzen bleiben; die Kommentare zur Last sind berichtigt.
- **M2 Verfall der Türcodes.** Türcodes früherer Wipes verfallen erst, wenn die Serverinfo vollständig ist (Seed, Wipe-Zeit und Kartengröße größer 0) und zwei aufeinanderfolgende Serverinfos, deren Anfragen mindestens 60 s auseinanderliegen, dieselbe neue Kennung melden. Bis dahin gilt `pending`: der gemerkte Wipe samt Codes bleibt, geschrieben wird nicht. Karte und Statistik ändern sich nicht.
- **M3 Gepackte App.** `ELECTRON_RENDERER_URL` wird nur ungepackt gelesen (Laden und `will-navigate`). `RC_DESKTOP_RUST_DIR` nimmt nur lokale Pfade. Electron-Fuses der gepackten App: `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` aus; der Rauchtest der gepackten App läuft weiter.
- **M4 `rc:changed`.** Der Hauptprozess sendet höchstens eine Meldung je 150 ms an die Fenster. Die Geräteabfrage meldet nur einen geänderten Stand. Die Oberfläche lädt bei `rc:changed` über einen gemeinsamen Helfer höchstens alle 300 ms und nie überlappend; Aktionen des Nutzers laden sofort.

**Niedrig**

- **L1** Eine zweite Instanz während des Beendens öffnet kein Fenster.
- **L2** Nach dem Schließen der Datenbank schreibt nichts mehr (Lage der Minimap, `core.tick()`, Zeitgeber).
- **L3** Das Fenster öffnet vor dem Start des Kerns. Ein Wurf beim Start steht im Log und sichtbar in der Oberfläche; scheitert schon der Aufbau, gibt es einen Dialog und der Prozess endet.
- **L4** In `watch()` und `onConnected` hält ein werfendes Modul die anderen nicht auf (vor allem nicht das Leeren der Zwischenablage). Unbehandelte Ausnahmen und Ablehnungen im Hauptprozess stehen im App-Log, ohne Geheimnisse.
- **L6** Szenen kennen nach einer neuen Verbindung frische Gerätestände schon im ersten Takt.
- **L7** `secure_delete` einmal zentral beim Öffnen der Datenbank der App; `timers()` ohne den ganzen Alarm-Stand; eine Fassung „bestätigte Verbindung“.
- **L8** (optional) Protokoll: Zähler und jüngster Alarm ohne Abfrage je 5 s; das App-Log ist auch im Lauf begrenzt.
- **L9** Dokumentiert und in der Oberfläche gesagt, was „Kopplung entfernen“ liegen lässt. Geräte eines anderen Steam-Accounts fragt die App nicht mit dem Spieler-Token des neuen ab.
- **Doku** `CLAUDE.md`, `docs/PLAN.md` und die Verweise in RCP-0031 und RCP-0033 stimmen; `CLAUDE.md` nennt alle Netzziele des Hauptprozesses und alle `RC_DESKTOP_*`-Variablen.
- **Der Bot verhält sich unverändert;** der Kern ändert sich nicht.

## Nicht-Ziele

- Ein Knopf „Alle Daten dieser App löschen“ (offene Frage, siehe unten).
- Das Kontingent von Rust+ am echten Server messen.
- Verschlüsselung der Geheimnisse (`safeStorage`), Signieren der Exe, ASAR-Integrität.
- Änderungen am Kern oder am Bot.

## Notizen

- Die Zahlen zum Kontingent (25, 3 je Sekunde, Kosten je Art) sind öffentlich bekannte Angaben aus dem Umfeld von `rustplus.js`, nicht am Server gemessen. Die App bleibt bewusst darunter.
- Ein unvollständiges `AppInfo` kann das Protobuf des Kerns eigentlich nicht liefern (`seed` und `wipeTime` sind dort Pflichtfelder). M2 ist ein Schutz gegen den Fall, dass ein Server oder das Relay trotzdem Nullen schickt, und gegen einen einmaligen falschen Wert.

## Umsetzung

- **M1** `apps/desktop/src/main/throttle.ts` (`createThrottle`, `ThrottledLink`, `ThrottleError`, `costOf`, `priorityOf`). `core.ts` baut den `ServerLink` des Kerns (`direct`) und gibt allen Modulen nur `throttle.link`; `createGameTime`, `chatcommands`, Kameras, Karte, Übersicht, Geräte und `activity` (`servers.team`) bekommen diesen Link. `devices.ts`: Vorrang 1 für `setEntityValue` und das Nachlesen, Vorrang 3 für die Runde, 400 ms Abstand (`DEVICE_GAP_MS`, auch über das Ende einer Runde hinweg), eine verworfene Abfrage lässt das Gerät fällig und beendet die Runde ohne Log-Zeile je Gerät.
- **M2** `bases.ts`: `LiveWipe` (`complete`, `askedAt`), `WIPE_CONFIRM_MS`, Kandidat für einen anderen Wipe; `overview.ts`: `currentInfoAskedAt`; `core.ts`: `wipeOf` liefert Vollständigkeit und Zeitpunkt der Anfrage.
- **M3** `index.ts`: `devUrl` (eine Stelle, nur ungepackt), `isDevUrl` (Vergleich des Ursprungs statt des Anfangs der Adresse); `rustclient.ts`: `isLocalPath` ausdrücklich vor `isRustDir`; `apps/desktop/package.json`: `build.electronFuses`.
- **M4** `windows.ts`: `createBatcher`; `index.ts`: ein `changed` für alle; `devices.ts`: `onChange` nur bei geändertem Stand; `renderer/reloader.ts` (`createReloader`), `renderer/changed.ts` (`onChangedReload`); umgestellt: `App.tsx` (Zustand, Hinweis auf neue Version), `alarms.tsx` (Stand, Ereignisse), `automation.tsx`, `cameras.tsx`, `devices.tsx`, `views/BasesView.tsx`, `views/SettingsView.tsx`, `map/useMinimap.ts`, `map/useMap.ts`. `useTracks.ts`, `StatsView.tsx` und `TrackerView.tsx` behalten ihre eigenen, längeren Bremsen (5 s).
- **L1–L4** `index.ts`: `showWindow` prüft `quitting`/`mainClosed`; `every()` sammelt die Zeitgeber, `before-quit` löscht sie, merkt die Lage der Minimap und setzt `dbClosed`; `assemble()` mit Fenster vor `core.start()`; globale Handler mit `describeError` (`applog.ts`). `core.ts`: `guard` je Modul in `watch()` und `onConnected`, `tick()` prüft `stopped`, `start()` führt jeden Schritt für sich aus und wirft am Ende. `timers.ts`: `check()` fängt Fehler der Datenbank. Oberfläche: Hinweis `data-testid="start-error"` (`AppInfo.startError`).
- **L6** `automation.ts`: `connected()`, aufgerufen in `onConnected`.
- **L7** `settings.ts`: `secureDelete`, in `index.ts` gleich nach `openDb`; `bases.ts` und `tracker.ts` rufen dieselbe Funktion (falls ein Modul allein läuft). `activity.ts`: `timers()`, Option `link`.
- **L8** `journal.ts`: `countAfter` und `latest` gemerkt, bis `add` oder `patch` das Protokoll ändern; `applog.ts`: Rotation auch im Lauf.
- **L9** `deviceowners.ts` (`createDeviceOwners`, `rust_state` `desktopDeviceOwners`), `devices.ts` (`foreign`), `DeviceSummary.foreign`, Text in `renderer/devices.tsx`; Hinweis in `views/SettingsView.tsx` (`data-testid="unlink-note"`).
- Kern: keine Änderung. Keine Migration, keine neue Abhängigkeit (`@electron/fuses` bringt `electron-builder` mit).
- **Abweichungen und Festlegungen:**
  - **Drossel: Klassen nach Art der Anfrage.** Die Klasse folgt aus dem Schlüssel des `AppRequest` (`priorityOf`); nur das Nachlesen nach dem Schalten gibt seine Klasse ausdrücklich an (1 statt 3). So muss kein Modul außer `devices.ts` die Drossel kennen.
  - **Rest für höhere Klassen.** Klasse 2 lässt 2, Klasse 3 lässt 4 vom Vorrat stehen. Ein Klick geht damit in aller Regel sofort hinaus, auch wenn die Geräterunde läuft. Eine niedrigere Klasse überholt nie eine wartende höhere.
  - **Folge für Szenen:** Eine Szene braucht 2 Anfragen je 700 ms (2,9 je Sekunde), die Drossel gibt 2 je Sekunde nach. Ist der Vorrat leer, läuft eine lange Szene mit rund einem Schalter je Sekunde weiter (20 Schalter: etwa 20 statt 14 s). Währenddessen warten Team, Zeit und Geräterunde; Klasse 2 kann dabei nach 10 s verfallen und fragt im nächsten Takt wieder. Das ist gewollt: Schalten geht vor.
  - **Frist beim Schalten samt Wartezeit.** Die 8 s zählen ab dem Klick. Klasse 1 wartet höchstens 3 s; danach bleiben mindestens 5 s für die Antwort. Wer länger wartete, bekäme sonst eine Schaltung, mit der er nicht mehr rechnet; darum endet sie mit „zu viele Anfragen an Rust+, bitte kurz warten“. Die 10 s des Relays (`relay.ts`) zählen ab dem Absenden, weil die Drossel erst dann `ServerLink.request` ruft.
  - **Der Vorrat wird bei Serverwechsel nicht zurückgesetzt.** Rust+ zählt je Spieler und Server, daneben aber auch je Adresse; die App rechnet vorsichtig mit einem Vorrat für alles.
  - **Die Anfrage `getInfo` des Kerns** bei jeder neuen Verbindung geht am Link vorbei (Kern unverändert) und wird in `throttle.connected()` mitgezählt. `servers.team()` (Team-Stand zu einem Alarm, auch über eine Kurzzeitverbindung zu einem anderen Server) zählt als eine Anfrage der Klasse 2.
  - **Ohne Verbindung** reicht die Hülle die Anfrage durch (der Kern meldet „nicht verbunden“); das kostet nichts.
  - **Warteschlange begrenzt:** je 30 für die Klassen 2 und 3, weitere enden sofort mit `busy`. Klasse 1 hat keine Grenze der Länge; ihre Menge begrenzen die 3 s, die Sperre je Gerät und die Grenzen der Automation.
  - **`cameraInput`** wartet höchstens 1 s (eine ältere Bewegung ist überholt).
  - **Der einzelne Klick in „Geräte“ bleibt außerhalb des Zählers „40 je Minute“ der Automation** (der Fund war richtig), läuft aber durch die Drossel; damit ist die Summe begrenzt. Die Kommentare in `automation.ts` und `core.ts` sagen das jetzt so.
  - **Geräterunde versetzt:** kein eigener Versatz nach der Verbindung. Abstand und Klasse 3 genügen: Team, Info, Zeit und Teamchat gehen vor, die Geräte folgen einzeln. Bei 40 Geräten dauert die erste Runde gut 16 s; solange zeigt die Oberfläche Platzhalter.
  - **Verfall der Türcodes: Bestätigung nur, wenn Codes auf dem Spiel stehen.** Gibt es für den Server keine Türcodes in einem anderen Wipe, gilt eine neue Kennung sofort (nichts zu verlieren, keine Wartezeit beim ersten Verbinden). Sonst bleibt die Ansicht „Basen“ nach einem echten Wipe rund 60 s (bis zur zweiten Serverinfo) im Stand `pending`.
  - **Abstand nach dem Zeitpunkt der Anfrage**, nicht der Antwort: zwei Anfragen liegen durch den Takt der Übersicht mindestens 60 s auseinander, zwei Antworten wegen der Laufzeit nicht immer. Eine neue Verbindung fragt sofort neu; liegt das unter 60 s, zählt es nicht.
  - **Eine unvollständige Serverinfo unterbricht die Folge.** Fehlt die Serverinfo ganz (neue Verbindung), bleibt der Kandidat stehen.
  - **Karte und Statistik unverändert.** Eine Serverinfo mit Seed 0 gäbe ihnen kurz eine andere Wipe-Kennung (Karte lädt neu, Statistik beginnt einen Wipe „0:…“). Das zerstört nichts (die Daten des richtigen Wipes bleiben und erscheinen mit der nächsten Serverinfo wieder) und ist deshalb nicht angefasst; siehe „Offen“.
  - **`RC_DESKTOP_RUST_DIR`:** Der Fund traf nur halb zu. `isRustDir` prüfte `isLocalPath` schon vor jedem Zugriff; die Prüfung steht jetzt zusätzlich ausdrücklich in `findRustDir`, und ein Test hält fest, dass kein Dateizugriff geschieht.
  - **Fuses:** nur die drei genannten. `--remote-debugging-port` des Rauchtests ist ein Schalter von Chromium und von `EnableNodeCliInspectArguments` nicht betroffen (belegt durch den Rauchtest der gepackten App). `OnlyLoadAppFromAsar` und die ASAR-Integrität sind nicht gesetzt (Nicht-Ziel; die Exe ist nicht signiert, der Nutzer besitzt den Ordner).
  - **`rc:changed`: erste Meldung sofort, weitere gesammelt.** So wird nichts langsamer (der Rauchtest wartet auf Bedingungen), und eine Flut ergibt höchstens 6 bis 7 Meldungen je Sekunde. Der Helfer der Oberfläche arbeitet genauso (300 ms) und wartet zusätzlich auf den laufenden Ladevorgang.
  - **Start:** Scheitert der Aufbau (Kern, Brücke), gibt es kein sinnvolles Fenster: Dialog und Ende mit Code 1. Scheitert `core.start()`, bleibt die App offen und zeigt einen festen Hinweis; die Brücke arbeitet. Der Probe-Modus kann das mit `RC_DESKTOP_FAKE_START_FAIL=1` stellen.
  - **Log unbehandelter Fehler ohne Meldung:** nur Art, Code und die obersten drei Stellen als Dateiname mit Zeile. Meldungen enthalten Pfade, Adressen oder Werte. Der Preis: weniger Auskunft im Log.
  - **`secure_delete` gilt für alle Löschungen der App** (Türcodes, Battlemetrics-Token, Kopplung, Spieler-Token, Protokoll, Statistik, Marker): gesetzt einmal je Verbindung gleich nach `openDb`. Der Bot ist nicht betroffen (eigener Prozess, eigene Datenbank). Das WAL leeren weiterhin nur `bases.ts` und `tracker.ts` nach ihren Löschungen.
  - **Die beiden `createPushGate` bleiben getrennt** (`activity.ts`: stiller Oil-Rig-Alarm; `automation.ts`: Regel „irgendein Alarm“). Beide verbrauchen je Broadcast eine Zuordnung für ihren eigenen Zweck; ein gemeinsames Exemplar müsste eine Entscheidung an beide verteilen. Die Tests zu RCP-0042 prüfen jedes Modul für sich, nicht dieses Zusammenspiel; darum nicht zusammengelegt.
  - **`stats.read()`/`tracks()` schreiben weiter vor dem Lesen** (L8, bewusst nicht geändert): ohne das fehlten der Ansicht die letzten bis zu 60 s; mit nichts Ausstehendem kostet es nichts.
  - **Geräte eines anderen Accounts:** Der Kern löscht beim Koppeln eines anderen Accounts die Spieler-Token, lässt aber Server und Geräte stehen; hat der neue Account denselben Server gekoppelt, fragte die App die alten Geräte mit seinem Token ab (Rust+ antwortet dann mit `not_found`, die Geräte erschienen als „nicht erreichbar“). Die App merkt jetzt je Gerät die SteamID des koppelnden Accounts (kein Geheimnis). Geräte ohne Vermerk gelten als eigene und bekommen den Vermerk, wenn ihr Account geht. Geräte eines anderen Accounts zeigt die App mit „anderer Account, im Spiel neu koppeln“; sie werden nicht gefragt und nicht geschaltet, Umbenennen und Entfernen bleiben.
  - **„Kopplung entfernen“ lässt liegen:** Server, Geräte, Protokoll, Timer, Statistik, Marker, Basen (ohne Codes), Kameralisten, Einstellungen, Battlemetrics-Token samt Trackern und Verlauf, Kartenbilder, Vorschaubilder, Log und Electron-Profil. Steht in `CLAUDE.md` und kurz in den Einstellungen.
- **Tests:** `test/rcp-0045-desktop-gesamtreview.test.ts` (41 Tests, gestellte Uhr mit eigenen Zeitgebern):
  - M1: Kosten und Klassen; sofortiges Senden im selben Aufruf; Block ohne Überschreiten; Reihenfolge nach Klasse; Verfall der Klasse 3 und Grenze der Warteschlange; Klasse 1 mit Frist und Meldung; Serverwechsel mit voller Warteschlange; Abbruch durch das Relay; `connected()`/`stop()`; `team()`; Quelltext (nur `core.ts` baut den Link). Ganze App mit 40 Geräten, Start nach der Verbindung, laufender Szene (15 Schalter), offener Karte und Teamchat: das bekannte Kontingent (25, 3) und die eigene Rechnung (15, 2) werden nie überschritten, ein Klick geht binnen 1 s hinaus, Behälter im Abstand von mindestens 400 ms, je Gerät höchstens eine Abfrage je Minute; Frist von 8 s samt Wartezeit; Meldung nach 3 s; verworfene Runde.
  - M2: unvollständige Antwort, einmaliger Ausreißer, zu dichte Meldungen, echter Wipe, ohne Codes sofort; ganze App mit einer Serverinfo ohne Seed und Wipe-Zeit.
  - M3: Quelltext (`ELECTRON_RENDERER_URL` nur hinter `!app.isPackaged`, Variablen der Entwicklung), UNC-Pfade ohne Dateizugriff, Fuses in `package.json`.
  - M4: Sammler, Helfer der Oberfläche, Quelltext der Lader, Geräteabfrage ohne Meldung bei gleichem Stand.
  - L1–L9: Quelltext von `index.ts`; `tick()`/`watch()`/Timer nach geschlossener Datenbank; `start()` mit scheiterndem Schritt; `watch()` mit werfendem Modul leert die Zwischenablage; `describeError`; `automation.connected()`; `secureDelete`; Protokoll ohne erneute Abfrage; Rotation des Logs; Vermerk und Verhalten der Geräte eines anderen Accounts; Rest nach `unlink`.
  - Rauchtest `test/rcp-0028-desktop-smoke.test.ts`: neu „Start scheitert“ (Hinweis, Log, App bedienbar) und, nur gepackt, „`ELECTRON_RENDERER_URL`, `ELECTRON_RUN_AS_NODE`, `RC_DESKTOP_FAKE` ändern nichts“; die Stelle nach dem Koppeln wartet jetzt, bis alle Geräte abgefragt sind.
  - Angepasst (Verhalten geändert, nicht Bot): `test/rcp-0043-desktop-basen.test.ts` (Wipe gilt erst nach der zweiten Meldung; der Test „bekannte Schwäche“ prüft jetzt das Gegenteil), `test/rcp-0037-desktop-autoserver.test.ts` (Quelltext-Test folgt dem neuen Aufbau von `index.ts`), `test/helpers/desktop.ts` (ein Test darf `ELECTRON_RENDERER_URL` und `ELECTRON_RUN_AS_NODE` gezielt setzen).
- **Geprüft (2026-12-11, Linux):**
  - `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`.
  - `pnpm test`: 78 Dateien bestanden, 8 übersprungen; 1827 Tests bestanden, 30 übersprungen (rund 126 s). Mit `RC_TEST_PISCORD_REPO`: 85 Dateien bestanden, 1 übersprungen; 1854 Tests bestanden, 3 übersprungen.
  - Stabilität: ohne Rauchtest fünfmal nacheinander grün (je 1812 Tests, rund 42 s), der Rauchtest allein viermal grün (15 Tests, rund 125 s), die ganze Suite danach dreimal grün. **Davor ist ein Lauf der ganzen Suite mit einem gescheiterten Test geendet, dessen Name nicht festgehalten wurde** (die Ausgabe war gekürzt); danach wurden die zeitabhängigen Stellen entschärft (Tests zu RCP-0031 ohne den echten Abstand der Geräterunde, zwei Wartestellen im neuen Test). Ob das die Ursache war, ist nicht belegt.
  - Gepackt: `dist:linux` (mit `TMPDIR` im Home-Dateisystem), `@electron/fuses read` an `release/linux-unpacked/rust-companion`: `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` „Disabled“; Rauchtest mit `RC_TEST_DESKTOP_APP=<exe>`: 6 bestanden, 11 übersprungen (die Probe-Abläufe gibt es gepackt nicht), darunter der neue Test zu `ELECTRON_RENDERER_URL`, `ELECTRON_RUN_AS_NODE` und `RC_DESKTOP_FAKE`.
  - Bildschirmfotos aus dem Rauchtest angesehen: Hinweis auf den Fehler beim Start, hell und dunkel.
- **Offen / nicht geprüft:**
  - **Frage an Patrick: Knopf „Alle Daten dieser App löschen“?** Bewusst nicht gebaut. Heute bleibt nach „Kopplung entfernen“ fast alles liegen (siehe oben); wer alles loswerden will, löscht den Ordner `data`.
  - **Kontingent von Rust+ nicht gemessen.** Die Werte der Drossel sind Annahmen mit Abstand zum Bekannten. Stimmen die bekannten Zahlen nicht (oder zählt der Server je Adresse strenger), hilft die Drossel nur so weit.
  - **Kein echter Server.** Verhalten bei `getEntityInfo` für das Gerät eines anderen Spielers (angenommen: `not_found`) und bei einem Wipe (zwei Serverinfos nach dem Neustart) ist nicht am Server geprüft.
  - **Fuses am Windows-Build nicht geprüft.** Unter Linux gesetzt und ausgelesen; `dist:win` lief hier nicht. Der Workflow `desktop.yml` baut mit derselben Einstellung.
  - **Karte und Statistik bei einer Serverinfo mit Seed 0** nicht geändert (siehe Festlegung); falls das am Server vorkommt, wäre dort dieselbe Vollständigkeitsprüfung sinnvoll.
  - **Geräte ohne Vermerk nach einem früheren Accountwechsel:** Wer vor dieser Spec schon den Account gewechselt hat, hat Geräte ohne Vermerk; sie gelten als eigene, bis sie neu gekoppelt oder entfernt werden.
  - **Die zwei `createPushGate`** und das Schreiben vor dem Lesen in `stats.ts` sind bewusst geblieben.
  - **Anzeige „anderer Account“ nicht als Bildschirmfoto geprüft** (die Probe-Daten kennen nur einen Account); der Text hängt an derselben Stelle wie „Zustand unbekannt“.
  - **Laufzeit des Rauchtests** nicht gegen den Stand vor dieser Spec gemessen.
