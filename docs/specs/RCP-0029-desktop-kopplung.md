---
id: RCP-0029
title: Desktop-App, Rust+-Kopplung und Server-Auswahl
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 1
depends_on: [RCP-0028]
created: 2026-12-10
---

# RCP-0029: Desktop-App, Rust+-Kopplung und Server-Auswahl

## Nutzer

Mit den nächsten Schritten selbstständig fortfahren (Patrick, 2026-12-10, abwesend). Nächster Schritt laut `docs/PLAN.md` Phase 4, Punkt 3: Kopplung in der App. Diese Spec ist ohne Rückfrage entstanden; Festlegungen, die Patrick noch bestätigen sollte, stehen unter „Zur Bestätigung“.

## Akzeptanzkriterien

- In der App lässt sich ein Rust+-Account koppeln: Ein Klick öffnet ein eigenes Fenster mit dem Facepunch-Login (Steam). Nach der Anmeldung liest die App den Rücksprung selbst aus, schließt das Fenster und meldet „Gekoppelt: <Steam-Name>, gültig bis <Datum>“. Kein Kopieren von Adressen.
- Das Login-Fenster hat keinen Zugriff auf Node und auf die Brücke der App, nutzt eine eigene Sitzung, die mit dem Fenster endet, und zeigt in der Titelzeile den Host der aktuellen Seite. Bricht der Nutzer ab (Fenster zu), passiert nichts.
- Nach der Kopplung empfängt die App die Pushes von Rust+. Ein Pairing im Spiel („Pair with server“, Gerät koppeln) erscheint ohne Neustart in der Ansicht „Server“. Server und Geräte aus Facepunchs Verlauf werden gleich nach der Kopplung übernommen.
- Die Ansicht „Server“ zeigt je Server, ob er der aktive ist, und für den aktiven Server den Stand der Verbindung zum Relay („verbunden“ oder den Grund). Ein Klick auf einen anderen Server macht ihn zum aktiven.
- Die Kopplung läuft ab wie im Bot: 3 Tage vorher steht in der Ansicht „Server“ ein Hinweis mit „Erneuern“ (derselbe Ablauf). Nach Ablauf gilt die Kopplung als abgelaufen, Push-Empfang und Verbindung enden.
- Unter „Einstellungen“ steht der gekoppelte Account (Steam-Name, gültig bis) mit „Erneuern“ und „Entfernen“. Entfernen meldet den Push-Empfang bei Facepunch ab (so gut es geht) und löscht Token und Zugangsdaten.
- Token und Push-Zugangsdaten stehen nur in der Datenbank im Datenordner. Sie erscheinen nicht im Log und erreichen die Oberfläche nicht.
- Die App schreibt ein Log in den Datenordner (gleiche Zeilen wie der Bot, ohne Geheimnisse).
- Der Bot verhält sich unverändert.
- Tests: Die Kopplungslogik ist mit Fake-Ports abgedeckt (Kopplung, Erneuerung, anderer Steam-Account, Fehler von Facepunch, Push mit Pairing, doppelte Pushes, Ablauf, Entfernen, Server-Wechsel). Ein Rauchtest koppelt in der gebauten App gegen eingebaute Probe-Daten (kein Netz) und sieht danach Account und Server in der Oberfläche.

## Nicht-Ziele

- Mehrere Rust+-Accounts in der App.
- Raid-Alarme anzeigen oder melden (Push `alarm`), Windows-Benachrichtigungen.
- Inhalte des aktiven Servers (Übersicht, Karte, Team, Geräte schalten).
- Companion-Server-API und Anmeldung daran.
- Gemeinsames Modul für die Kontologik von Bot und App (siehe Notizen).

## Zur Bestätigung (Patrick)

1. **Kontologik doppelt.** Die Kopplung des Bots steckt in `createApp` und hängt dort an Piscord (DM, Mitglied als Besitzer). Die App bekommt eine eigene, kleinere Fassung (`apps/desktop/src/main/core.ts`) auf denselben Bausteinen (`RustPlusAuth`, `RustPlusPush`, `createServerLink`, Tabellen). Der Bot bleibt dafür unangetastet. Ein gemeinsames Modul im Kern wäre sauberer, ändert aber den Bot; sinnvoll zusammen mit der Companion-Server-API.
2. **Geheimnisse unverschlüsselt in der Datenbank** neben der Exe, wie beim Bot. Alternative: Verschlüsselung über Windows (Electron `safeStorage`); dann ist der Datenordner aber nicht mehr auf einen anderen Rechner kopierbar.
3. **Steam-Sitzung wird nicht gemerkt.** Das Login-Fenster vergisst seine Cookies beim Schließen; alle 30 Tage (Erneuern) ist eine neue Steam-Anmeldung nötig. Alternative: Sitzung im Datenordner behalten (bequemer, aber ein Steam-Login-Cookie neben der Exe).
4. **Probemodus.** Nur in der ungepackten App und nur mit `RC_DESKTOP_FAKE=1` ersetzt die App Facepunch, Push und Relay durch eingebaute Probe-Daten (für den Rauchtest und zum Entwickeln der Oberfläche ohne Steam). In der gepackten App ist der Schalter wirkungslos.

## Notizen

- Der echte Weg über Steam und Facepunch ist nicht automatisiert testbar (wie beim Bot). Das Auslesen des Rücksprungs aus dem Login-Fenster ist deshalb nur gegen die Probe-Anmeldeseite geprüft. Der erste echte Login muss von Hand geprüft werden.
- Berichtigung zur Stack-Entscheidung vom 2026-12-10: Der Piscord-Client fängt den Steam-Login **nicht** in einem eigenen Fenster ab; das war dort nur geplant (`docs/PLAN.md` Phase 1, Punkt 5). Der Bot arbeitet mit Kopieren der Adresse. Das Login-Fenster entsteht hier neu.
- Rücksprung: `FacepunchAuth.loginUrl()` leitet nach der Anmeldung auf eine statische Datei von `app.playrust.com` mit `#code=…` bzw. `?code=…`.
- Im gebündelten Hauptprozess findet `rustplus/relay.ts` seine Protobuf-Datei nicht (Pfad relativ zur Quelldatei). Wie bei den Migrationen braucht es einen übergebbaren Pfad.
- `@liamcottle/push-receiver`, `protobufjs` und `ws` werden zur Laufzeit geladen und müssen als echte Abhängigkeiten im Paket der App liegen.

## Umsetzung

- 2026-12-10, in einem Zug und ohne Rückfrage umgesetzt (Patrick abwesend; kein getrennter Implementierer/Tester, kein Review durch ein zweites Modell). **Nicht in `main` gemergt und nicht gepusht:** Der Stand liegt auf dem Branch `claude/desktop-app` und wartet auf Patricks Blick, vor allem auf „Zur Bestätigung“.
- **App (`apps/desktop`):**
  - `src/main/core.ts`: `createDesktopCore` (Koppeln, Erneuern, Entfernen, Ablauf, Pairing-Pushes, Server-Wechsel, Zustand ohne Geheimnisse). Besitzer aller Kopplungen ist `LOCAL_OWNER = 'desktop'`.
  - `src/main/login.ts` und `login-url.ts`: Login-Fenster (modal zum Hauptfenster, Sitzung nur im Speicher und nach dem Schließen geleert, Sandbox, kein Preload, neue Fenster und Berechtigungen abgelehnt, Titelzeile „Rust+-Account koppeln – <Host>“).
  - `src/main/fake.ts`: Probe-Daten samt lokaler Anmeldeseite, deren Knopf wie Facepunch per Weiterleitung des Servers (302) auf den Rücksprung mit `#code=` führt.
  - `src/main/applog.ts`: Log `data/rust-companion.log`.
  - Brücke: `state`, `link`, `unlink`, `useServer`, Ereignis `rc:changed`; `servers` entfällt (steckt in `state`).
  - Oberfläche: Ansicht „Server“ mit „Mit Steam anmelden“, Meldung nach der Kopplung, Hinweis vor und nach dem Ablauf, Kacheln zum Auswählen mit Stand der Verbindung; Ansicht „Einstellungen“ mit Account (Erneuern, Entfernen mit Rückfrage) und „Über“.
- **Kern (ohne Verhaltensänderung am Bot):** `rustplus/relay.ts` lädt die Protobuf-Datei erst bei der ersten Nutzung und kennt `useProtoFile(file)`; `rustplus/facepunch.ts` exportiert `LOGIN_RETURN_URL`.
- **Abweichungen und Festlegungen:**
  - Die App verbindet sich nach der Kopplung über `createServerLink` wie der Bot mit dem aktiven Server; so entsteht der Stand der Verbindung in der Kachel. Inhalte des Servers zeigt sie noch nicht.
  - Der Stand der Verbindung kommt per Abfrage alle 3 s in die Oberfläche: `createServerLink` meldet nur „verbunden“, nicht den Abbruch.
  - Der Hinweis auf den Ablauf steht dauerhaft in der Ansicht „Server“, solange er gilt (im Bot: eine DM). `accounts.reminded` bleibt ungenutzt.
  - Entfernen fragt in der Oberfläche einmal nach.
  - Ein Push `alarm` wird nur als gesehen vermerkt (Nicht-Ziel).
- **Tests:** `test/rcp-0029-desktop-kopplung.test.ts` (26 Tests mit Fake-Ports: Rücksprung, Koppeln, Abbruch, gleichzeitige Kopplung, Fehler, Verlauf, Pairing, doppelte und fremde Pushes, Neustart mit bekannten Push-IDs, Erneuern, anderer Steam-Account, Ablauf, Entfernen, Server-Wechsel, Probe-Daten, Login-Fenster statisch). Im Rauchtest (`test/rcp-0028-desktop-smoke.test.ts`) zwei neue Tests gegen die Probe-Daten: kompletter Ablauf über das echte Login-Fenster von Electron (Rücksprung ausgelesen, Fenster zu, Meldung, Server aus dem Push, „verbunden“, Einstellungen, Geheimnisse weder im Zustand noch im Log, Entfernen) und Abbruch durch Schließen des Fensters. Die Tests aus RCP-0028 zur Brücke und zum leeren Zustand sind an die neue Brücke angepasst.
- **Geprüft:**
  - `pnpm format:check && pnpm lint && pnpm typecheck` grün.
  - `RC_TEST_PISCORD_REPO=<piscord-checkout> pnpm exec vitest run`: 1273 Tests bestanden, 2 übersprungen (nur gepackt bzw. nur mit Release-Schalter); dazu der bekannte unbehandelte Fehler aus `rcp-0016-piscord` (siehe RCP-0027, Nachtrag).
  - Ein Lauf mit zusätzlich `RC_TEST_RELEASE=1` (Release-Bau parallel) hatte einen Fehlschlag in `test/rcp-0004-kanaele-integration.test.ts`; einzeln dreimal und in zwei weiteren vollen Läufen bestanden. Als Wackler unter Last gewertet, nicht weiter untersucht.
  - Gepackte App unter Linux gebaut und mit dem Rauchtest gestartet (4 Tests): Die zur Laufzeit geladenen Module (`@liamcottle/push-receiver`, `protobufjs`, `ws`) liegen im Paket und laden.
  - Oberfläche im Xvfb als Bildschirmfotos angesehen (hell): gekoppelt mit Server und „verbunden“, Einstellungen mit Rückfrage.
- **Offen / nicht geprüft:**
  - **Der echte Login über Steam und Facepunch ist nicht geprüft**, ebenso wenig echter Push-Empfang und echte Relay-Verbindung aus der App heraus. Unsicher ist vor allem, über welches Ereignis Electron den echten Rücksprung meldet; abgedeckt sind Weiterleitung des Servers und Navigation der Seite, jeweils mit Code im Fragment.
  - Steam meldet sich womöglich über Fenster oder Hosts an, die das Login-Fenster ablehnt (neue Fenster sind gesperrt).
  - Unter Windows ist dieser Stand nicht gestartet (RCP-0028 war es); der Workflow `desktop` ist weiterhin nie gelaufen (`gh` fehlt auf dem Entwicklungsrechner, von dort nicht startbar).
  - Bot und App empfangen mit demselben Steam-Account parallel Pushes (laut Spike 2026-12-06 möglich); mit der App nicht nachgeprüft.
