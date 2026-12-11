---
id: RCP-0041
title: Desktop-App, Spieler und Tracker (Battlemetrics-Modul)
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0008, RCP-0009, RCP-0028, RCP-0032]
created: 2026-12-11
---

# RCP-0041: Desktop-App, Spieler und Tracker (Battlemetrics-Modul)

## Nutzer

PLAN Phase 4, Punkt 5: „Spieler und Tracker (nur mit BM-Modul): Gruppen, Spielzeit je Woche, Online-Zeiten als Wochentag × Uhrzeit.“ Wer die App nutzt, will sehen, wer auf dem aktiven Server online ist, Nachbarn und Gegner in Gruppen beobachten und erkennen, wann sie üblicherweise spielen. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Token:** Abschnitt „Battlemetrics“ in den Einstellungen. Der Token ist ein Geheimnis: nur in der Datenbank im Datenordner, nie im Log, nie in einer Antwort der Brücke. Die Oberfläche sieht nur „hinterlegt / nicht hinterlegt“, kann ersetzen und entfernen; das Feld ist ein Passwortfeld. Beim Speichern prüft genau eine Anfrage den Token; Fehler (abgelehnt, nicht erreichbar, Limit) stehen verständlich da, und der Token wird dann nicht gespeichert.
- **Ohne Token** fragt die App Battlemetrics nie. Die Ansicht erklärt ruhig, was das Modul tut, dass es freiwillig ist und wo man einen Token bekommt. Die Token-Seite öffnet ein eigener Kanal ohne Argument (feste Adresse im Hauptprozess).
- **Zuordnung** des aktiven Servers zu einem Battlemetrics-Server wie im Bot: bei genau gleichem Namen von selbst, sonst in der Ansicht über die Namenssuche oder per ID bzw. Adresse von battlemetrics.com (nur gelesen, nie abgerufen); änderbar.
- **Ansicht „Spieler & Tracker“:** Liste „Online, längste Sitzung zuerst“ mit Suche und Stand („Letzter Stand“ ab 5 Minuten Alter); getrackte Spieler in Gruppen mit online/offline, Sitzung, letztem Login, Spielzeit dieser Woche; Tracken per Klick aus der Liste oder per ID/Adresse; Gruppen umbenennen, Spieler verschieben, einzeln oder als Gruppe entfernen (mit Bestätigung).
- **Verlauf je getracktem Spieler** aus den eigenen Abrufen: Spielzeit je Woche (8 Wochen) und Raster Wochentag × Uhrzeit in Ortszeit, mit „beobachtet seit“ und der beobachteten Zeit je Woche. Aufbewahrung 90 Tage.
- **Meldungen:** Login, Logout und Namenswechsel getrackter Spieler stehen als Art „Tracker“ im Ereignisprotokoll; Login und Logout melden sich als Benachrichtigung (einstellbar).
- **Alarm-Kontext:** Die Raid-Zeitleiste trägt „Getrackte Gegner online“ und „Zuletzt eingeloggt“ wie im Bot (`alarmLines`); bei Daten über 5 Minuten „Battlemetrics: keine aktuellen Daten“.
- **Takt:** ein Abruf `server(id)` je 60 s, nur mit Token und aktivem Server und nur, solange die App läuft; Pause bei 429 und Ausfall wie im Kern; die Ansicht löst keine Abrufe aus.
- **Der Bot verhält sich unverändert.** Der Kern ändert sich nur additiv.
- **Keine echte Anfrage an Battlemetrics** in Tests, im Rauchtest und im Probe-Modus.

## Grenze (hart)

Facepunch hat das Verfolgen von Spielern außerhalb des Teams **über Rust+** beanstandet (PLAN, „Ideengeber rustplus-desktop“). Hier geht es ausschließlich um öffentliche Battlemetrics-Daten über deren offizielle API mit dem eigenen Token des Nutzers, wie im Bot seit Phase 2. Diese Daten werden **nicht mit Rust+-Daten verknüpft**: keine Positionen, kein Abgleich mit Karte, Kameras oder Team. `tracker.ts` kennt von Rust+ nur, welcher gekoppelte Server aktiv ist (Relay-ID und Name, für die Zuordnung wie im Bot). Die Website von Battlemetrics wird nie abgerufen; die einzige Adresse dorthin ist die Token-Seite, die der Nutzer im Browser öffnet. Ein Test prüft die Importe und Adressen im Quelltext.

## Nicht-Ziele

- Abgleich des Trackers mit einem Companion-Server, Benachrichtigung aufs Handy.
- Namensverlauf, SteamID, Rückschau über die API (gibt der Basic-Token nicht her; die App fragt auch nicht danach).
- Verlauf für nicht getrackte Spieler, Verlauf je Gruppe.

## Notizen

- **Speicher vorgerechnet:** Tabelle `bm_observed`, eine Zeile je Abschnitt „online“ oder „offline“ eines getrackten Spielers auf einem Battlemetrics-Server. Eine neue Zeile entsteht nur bei einem Wechsel oder nach einer Lücke; jeder Abruf dazwischen verlängert die letzte Zeile. Bei höchstens 50 getrackten Spielern, großzügig 20 Wechseln oder Lücken je Spieler und Tag und 90 Tagen sind das höchstens 90 000 Zeilen zu rund 50 Byte, mit Index unter 10 MB. Je Abruf schreibt die App höchstens 50 kleine Änderungen in einer Transaktion.
- **Last bei Battlemetrics:** ein Abruf je Minute (Limit des Kerns: 300 je Minute). Dazu je Nutzeraktion eine Anfrage: Token prüfen, Namenssuche (frühestens alle 2 s), Zuordnen, Tracken per ID. Tracken aus der Online-Liste braucht keine Anfrage.

## Umsetzung

- 2026-12-11, ohne Rückfrage umgesetzt, in einem eigenen Worktree lokal committet (nicht gepusht, nicht gemergt).
- **Kern (additiv):** `packages/core/src/bm.ts`: neue Option `onSnapshot` von `createBm` (jeder erfolgreiche Abruf mit Spieler-IDs, vor den Meldungen) und Typ `BmSnapshot`. `packages/core/src/db/schema.ts`: Tabelle `bm_observed`, Migration `0010_cute_thunderbolt.sql`. Der Bot gibt `onSnapshot` nicht an und nutzt die Tabelle nicht.
- **App:** `apps/desktop/src/main/tracker.ts` (ohne Electron testbar): `createTracker({ db, store, active, now, log, api, onEvent, onChange })` baut `createBm` des Kerns mit einem Ersatz für `ChatPort` (nur `send`: die Meldungen des Kerns gehen als Ereignis hinaus) und hält Token, Gruppen und Verlauf; `aggregate`, `weekStart` rechnen den Verlauf. `core.ts`: `tracker` am Kern, Option `battlemetrics` (Zugang zur API je Token; ohne Angabe gibt es das Modul nicht), `tick()` über `watch()`, `enemies` für die Alarme. `activity.ts`: `tracker(e)` schreibt die Art `tracker`, Alarme tragen `data.enemies`. `notify.ts`/`settings.ts`: Schalter `tracker`. `index.ts`: echte API (`BattlemetricsApi`) bzw. unechte im Probe-Modus, Kanal zum Öffnen der Token-Seite, Probe-Auslöser `bm` und `bmHistory`. `fake.ts`: `createFakeBm`, `fakeObserved`.
- **Brücke:** `rc:tracker`, `rc:tracker-history`, `rc:bm-token-set`, `rc:bm-token-remove`, `rc:bm-token-open`, `rc:bm-search`, `rc:bm-assign`, `rc:tracker-track`, `rc:tracker-untrack`, `rc:tracker-group-remove`, `rc:tracker-group-rename`, `rc:tracker-move`; Typen in `shared/api.ts` (`TrackerState`, `TrackerHistory`, …), Preload.
- **Oberfläche:** `views/TrackerView.tsx` (neu), `views/SettingsView.tsx` (Abschnitt „Battlemetrics“, Schalter für die Benachrichtigung), `views/AlarmsView.tsx` (Zeilen des Moduls in der Raid-Zeitleiste, Filter „Tracker“), `App.tsx`, `styles.css`.
- **Abweichungen und Festlegungen:**
  - **Wiederverwendung des Kerns:** `createBm` läuft unverändert in der App: Zuordnung (auch die selbsttätige bei genau gleichem Namen, höchstens alle 10 Minuten eine Suche), Abruf, Pausen, Login/Logout/Namenswechsel, `track`, `alarmLines`. Die App ruft `track` mit der Listennummer (Spieler aus der Online-Liste, ohne Anfrage) oder mit einer Spieler-Adresse (per ID, eine Anfrage) und `bm` zum Zuordnen. Umbenennen, Verschieben und Entfernen schreibt die App selbst in `bm_tracked` (der Kern hat dafür nur Chat-Befehle mit Namenssuche). Dem Kern fehlten nur die Spieler-IDs des letzten Abrufs; dafür `onSnapshot`.
  - **Token** in `rust_state` unter `desktopBmToken`. Angenommen wird nur druckbares ASCII ohne Leerzeichen, 20 bis 4000 Zeichen (so kann der Wert nichts in die Kopfzeile der Anfrage schmuggeln); die Form wird ohne Anfrage geprüft. Die Prüfung ist eine Namenssuche (`searchServers` mit dem Namen des aktiven Servers, sonst „Rust“). Abgelehnt, nicht erreichbar oder Limit: nicht gespeichert. `battlemetrics/api.ts` schreibt den Token in keinen Fehlertext (geprüft: nur Statuscode bzw. Name des Fehlers); das Log nennt nur „Token hinterlegt/entfernt“ und die Fehlerart.
  - **Token entfernen schaltet das Modul ab;** getrackte Spieler und Verlauf bleiben in der Datenbank, bis der Nutzer sie in der Ansicht entfernt (dafür muss wieder ein Token hinterlegt sein). Ein Abruf, der beim Entfernen oder Ersetzen noch läuft, schreibt keinen Verlauf und meldet nichts mehr.
  - **Die Liste der getrackten Spieler gilt für alle Server** (wie im Bot: `bm_tracked` hat keinen Serverbezug). Status, Online-Liste und **Verlauf hängen am Battlemetrics-Server** des aktiven Servers (`bm_observed.bm_id`); nach einem Serverwechsel beginnt dort eine eigene Beobachtung.
  - **Verlauf nur aus Beobachtung:** Gezählt wird ausschließlich die Zeit zwischen zwei erfolgreichen Abrufen, die höchstens 5 Minuten auseinanderliegen. Den Sitzungsbeginn von Battlemetrics (`updatedAt`) nutzt die App nur, wenn er in die Lücke zwischen zwei solchen Abrufen fällt (genauerer Zeitpunkt des Logins). War die App aus oder Battlemetrics länger nicht erreichbar, zählt die Zeit dazwischen nicht, auch wenn Battlemetrics danach dieselbe Sitzung meldet. Folge: Die Wochenwerte sind Untergrenzen; deshalb zeigt jede Woche „beobachtet …“ und das Raster den Anteil an der beobachteten Zeit, Felder mit unter 10 Minuten Beobachtung gelten als „nicht beobachtet“.
  - **Zeitrechnung:** Abschnitte stehen als Zeitpunkte in UTC; Wochen (Montag 00:00) und Stunden rechnet `aggregate` in Ortszeit und teilt an jeder vollen Stunde. Am Ende der Sommerzeit zählt die doppelte Stunde doppelt, am Beginn bleibt die fehlende leer.
  - **Verstellte Uhr:** Liegt ein Abruf vor dem Ende des letzten Abschnitts, schreibt die App nichts, bis die Zeit ihn überholt hat.
  - **Wer in keiner Gruppe mehr steht, verliert seinen Verlauf** (sofort gelöscht). Aufbewahrung sonst 90 Tage, geprüft beim Start und einmal am Tag.
  - **Grenzen:** höchstens 50 getrackte Spieler und 100 Einträge über alle Gruppen; Gruppenname höchstens 32 Zeichen, ohne Anführungszeichen (der Kern trennt damit); IDs höchstens 12 Ziffern. Die Brücke prüft Typ und Länge, `tracker.ts` den Inhalt.
  - **Takt:** `watch()` (alle 5 s) ruft `tracker.tick()`; es fragt höchstens alle 60 s, nach einem Serverwechsel frühestens nach 10 s. Ohne Zuordnung sucht der Kern höchstens alle 10 Minuten nach dem Namen. Während „Limit erreicht“ lehnt die App auch Suche, Zuordnen und Tracken per ID ab.
  - **Alarm-Kontext** wird beim Anlegen des Alarms festgehalten (letzter Stand, keine Anfrage); spätere Auslösungen desselben Alarms ergänzen ihn nicht.
  - **„Letzter Login“:** bei Spielern, die online sind, der Sitzungsbeginn laut Battlemetrics; sonst der Beginn der letzten beobachteten Sitzung (das kann der Start der App sein, wenn der Login davor lag).
  - **Benachrichtigung** „Getrackter Spieler kommt online oder geht offline“: Standard an; Namenswechsel stehen nur im Protokoll. Ein Klick öffnet wie bei allen Benachrichtigungen „Alarme & Timer“.
  - **Meldungstexte** wie im Bot („Login: Name (Gruppe)“), damit beide gleich lesen.
  - **Diagramme:** eine Farbe in vier Stufen für den Anteil, „nie online“ und „nicht beobachtet“ eigene Darstellung, Werte als Text daneben bzw. im Hinweis je Feld; keine neue Abhängigkeit, keine Änderung an der CSP (Stufen als Klassen, Balken als SVG).
  - **Probe-Modus:** unechtes Battlemetrics (zwei Server, sechs Spieler, einer kommt und geht mit `probe('bm')`, einer nur per ID); der Name des Servers weicht ab, damit der Rauchtest die Zuordnung von Hand durchspielt. `probe('bmHistory', id)` trägt 40 Tage gestellte Beobachtung ein.
  - Angepasste Desktop-Tests: Rauchtest (Aufrufe von `window.rc`; statt des Platzhalters zeigt „Spieler & Tracker“ ohne Token die Erklärung), `rcp-0032-desktop-alarme.test.ts` (Alarm trägt `enemies: []`). Bot-Tests sind unverändert.
- **Tests:** `test/rcp-0041-desktop-tracker.test.ts` (39 Tests, eigene Uhr, unechtes Battlemetrics): Verlauf rechnen (Mitternacht, Wochengrenze, Sommerzeit beide Richtungen, Wochenbeginn), Token (Form, abgelehnt, nicht erreichbar, Limit, nie in Zustand/Antwort/Log, Neustart, entfernen, entfernen während eines Abrufs), Zuordnung, Online-Liste, Tracken (Liste ohne Anfrage, ID mit einer Anfrage, Obergrenze), Meldungen, Gruppen, Abschnitte (lückenlos, Neustart mitten in einer Sitzung, Ausfall, Serverwechsel, Aufbewahrung), Takt (60 s, Serverwechsel, Limit, abgelehnter Token, Beenden), Alarm-Zeilen, Protokoll und Benachrichtigung, Brücke (Eingaben, fremde Fenster), Grenzen im Quelltext, unechtes Battlemetrics. Rauchtest `[RCP-0041]`: Token-Seite, falscher und richtiger Token, Zuordnung über die Suche, Online-Liste und Suche, Tracken per Klick und per Adresse, Login per Auslöser mit Ereignis und Benachrichtigung, Alarm mit Gegner-Zeilen, Verlauf, Logout, Umbenennen, Entfernen, Token entfernen; Token weder in der Oberfläche noch im Log.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 74 Dateien bestanden, 8 übersprungen, 1673 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 81 Dateien bestanden, 1 übersprungen, 1700 Tests bestanden, 2 übersprungen. Der Rauchtest lief mit (Xvfb, ungepackt). Nicht ausgeführt: `dist:win`/`dist:linux` und der Rauchtest der gepackten App. Bildschirmfotos der Ansicht ohne Token, mit Daten (hell und dunkel), des Verlaufs, der Einstellungen und der Raid-Zeitleiste angesehen.
- **Offen / nicht geprüft:**
  - **Gegen das echte Battlemetrics ist nichts gelaufen** (weder Tests noch von Hand): Token prüfen, Suche, Abruf, Verhalten von `fetch` im Hauptprozess unter Windows. Der Kern spricht dieselbe API seit RCP-0008 im Bot.
  - **Die Adresse der Token-Seite** (`https://www.battlemetrics.com/developers`) ist nicht aufgerufen worden; stimmt sie nicht, ist sie eine Konstante in `tracker.ts`.
  - Welche Rechte ein Token braucht und ob ein kostenloses Konto genügt, sagt die App bewusst nicht.
  - Bei sehr vollen Servern zeigt die Online-Liste 100 Einträge und verweist auf die Suche; mit mehreren hundert Spielern ist das nicht ausprobiert.
  - Entfernt der Nutzer den Token, bleiben getrackte Spieler und Verlauf liegen (siehe oben); ein „alles löschen“ gibt es nicht.
  - Unter Windows nicht angesehen.
