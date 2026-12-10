---
id: RCP-0028
title: Desktop-App, Gerüst (Electron)
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 1
depends_on: [RCP-0027]
created: 2026-12-10
---

# RCP-0028: Desktop-App, Gerüst (Electron)

## Nutzer

Weiter mit der Desktop-App. Stack: Electron (Entscheidung vom 2026-12-10, `docs/PLAN.md` Phase 4). Zielbild: `docs/mockups/04-desktop-app.html`.

## Akzeptanzkriterien

- Es gibt ein drittes Paket `apps/desktop` (`@rust-companion/desktop`) im Workspace. Bot und Kern verhalten sich unverändert.
- Die App startet unter Windows als ein Fenster mit dem Rahmen aus dem Mockup: Titelleiste, Navigation links mit allen Bereichen, Inhalt rechts. Hell und dunkel folgen dem System.
- Die Ansicht „Server“ zeigt die gekoppelten Server aus der Datenbank des Kerns. Ohne Kopplung steht dort der leere Zustand aus dem Mockup („Server koppeln“ mit der Anleitung). Alle anderen Bereiche zeigen einen Platzhalter „kommt noch“.
- Der Kern läuft im Hauptprozess: Die App öffnet die Datenbank über `openDb` aus `@rust-companion/core` (Migrationen wie im Bot) und liest daraus. Der Renderer bekommt Daten nur über eine schmale, typisierte Brücke (Preload), nicht über Node.
- Die App ist portabel: Die Daten liegen in einem Ordner `data` neben der Exe. Im Entwicklungsmodus liegen sie in einem ignorierten Ordner im Paket. Es wird nichts nach `%APPDATA%` oder in die Registry geschrieben, außer was Electron selbst anlegt (dessen Profilordner liegt ebenfalls unter `data`).
- Das Fenster ist abgesichert wie im Piscord-Client: `contextIsolation` an, `sandbox` an, kein `nodeIntegration`, strenge CSP, externe Links öffnen im Standardbrowser, kein Nachladen von Code aus dem Netz.
- Nur eine Instanz: Ein zweiter Start holt das laufende Fenster nach vorn.
- Im Wurzelordner gehen: `pnpm build` (baut auch die App), `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`. Dazu `pnpm --filter @rust-companion/desktop dev` (Entwicklung) und `dist:win` (portables ZIP).
- Ein GitHub-Workflow baut das ZIP auf `windows-2022` als Artefakt (von Hand gestartet). Das ZIP startet auf einem Windows-Rechner ohne Node und ohne Installation.
- Tests: die Logik im Hauptprozess (Datenordner bestimmen, Serverliste aus der Datenbank, Brücke) ist mit Vitest abgedeckt; ein Rauchtest startet die gebaute App einmal und prüft, dass das Fenster die Ansicht „Server“ zeigt.
- `CLAUDE.md` nennt Paket, Befehle und Aufbau.

## Nicht-Ziele

- Kopplung bei Rust+ (Steam-Login im App-Fenster) und Push-Empfang: eigene Spec danach.
- Verbindung zum Relay, Karte, Minimap, Geräte, Kameras, Alarme, Timer, Statistik, Tracker.
- Companion-Server-API und Anmeldung daran.
- „Zuletzt gespielt“ aus den lokalen Dateien des Rust-Clients und die automatische Server-Erkennung.
- Installer, automatisches Update, Code-Signatur, Linux- oder macOS-Build.
- Ein Release der App.

## Notizen

- Vorlage ist der Piscord-Client (`~/projects/private/piscord/apps/client`): `electron-vite` 5, Electron 44, React 19, Vite 7, `electron-builder` 26 mit `--win zip`, Aufbau `src/main`, `src/preload` (CommonJS, weil sandboxed), `src/renderer`. Code daraus darf übernommen werden (gleicher Autor); Versionen möglichst gleich halten.
- **Offene technische Frage, im Gerüst zu klären (PLAN Phase 4, Punkt 2):** `better-sqlite3` ist ein natives Modul und muss zur Electron-Version passen. Wege: beim Paketieren neu bauen (`electron-builder` mit `npmRebuild` bzw. `@electron/rebuild`, `.node` aus dem asar auspacken) oder im Kern auf `node:sqlite` wechseln (dann auch für den Bot, eigene Spec). Der Weg ist in der Schnittstelle festzulegen; gewählt wird, was den Bot nicht ändert.
- Der Kern wird heute über `exports` als `dist/*.js` ausgeliefert. Für die App bündelt `electron-vite` den Hauptprozess; `drizzle/` und `proto/` sucht der Kern relativ zur eigenen Datei (`db/index.ts`, `rustplus/relay.ts`). Im gebündelten Hauptprozess stimmen diese Pfade nicht mehr: Entweder bleibt der Kern ungebündelt als Abhängigkeit im Paket, oder die Ordner werden mitkopiert und der Pfad übergeben.
- `createApp` (Bot-Logik mit `ChatPort`) braucht die App nicht. Sie nutzt die Bausteine darunter (`openDb`, später `servers`, Rust+-Ports).
- Die Tests des Wurzelordners laufen unter Linux. Der Rauchtest der gebauten App braucht eine Anzeige (lokal `xvfb`, in CI der Windows-Runner); wo er läuft, legt die Schnittstelle fest.
- Auf dem Entwicklungsrechner gibt es WSL und Windows mit Node (`C:\Tools\nodejs`); ein Windows-Build lässt sich von WSL aus über `cmd.exe` anstoßen, sauberer ist der Workflow.
- Texte der Oberfläche auf Deutsch, wie im Mockup.

## Umsetzung

- 2026-12-10, in einem Zug umgesetzt (kein getrennter Implementierer/Tester, kein Review durch ein zweites Modell).
- **Paket `apps/desktop`** (`@rust-companion/desktop`): Electron 44.7.2, `electron-vite` 5.0.0, React 19.3.1, Vite 7.3.6, `electron-builder` 26.15.3 (Versionen wie der Piscord-Client), Symbole aus `@tabler/icons-react` 3.19.0 (MIT, nur die genutzten landen im Bündel).
  - `src/main`: `index.ts` (Fenster, Einzelinstanz, Datenordner, Datenbank, Brücke), `paths.ts`, `servers.ts`, `bridge.ts`. `src/shared/api.ts`: Typen und Kanäle. `src/preload/index.ts`: `window.rc` mit `info`, `servers`, `onTheme`. `src/renderer`: `App.tsx`, `styles.css` (Farben aus dem Mockup, `prefers-color-scheme`).
  - Titelleiste: selbst gezeichnet und ziehbar (`titleBarStyle: 'hidden'`), die Fensterknöpfe zeichnet das System (`titleBarOverlay`, Farben folgen hell/dunkel).
- **Geklärt: `better-sqlite3` in Electron (PLAN Phase 4, Punkt 2).** Version 13 ist ein N-API-Modul mit fertigen Binärdateien je Plattform (`prebuilds/win32-x64.node` usw.); es lädt in Electron ohne Neubau. `npmRebuild` ist aus, die `.node`-Datei liegt außerhalb des asar. Kein Wechsel auf `node:sqlite` nötig, der Bot bleibt unverändert.
- **Kern im gebündelten Hauptprozess:** `electron-vite` bündelt Kern und `drizzle-orm` in `out/main/index.js`; extern bleibt nur `better-sqlite3` (echte Abhängigkeit des Pakets). Die Migrationen kopiert ein kleines Build-Plugin nach `out/main/drizzle`. Einzige Änderung am Kern: `openDb(file, { migrationsFolder? })`; ohne Angabe wie bisher.
- **Abweichungen und Festlegungen:**
  - Größe: Das ZIP hat rund 155 MB, entpackt rund 370 MB (allein die Exe von Electron 44 hat 245 MB). Die Schätzung „rund 100 MB“ aus der Stack-Entscheidung war zu niedrig.
  - Kein eigenes Symbol: Fenster und Exe tragen das Electron-Symbol.
  - Die Serverkachel zeigt Name, Anzahl Geräte und Accounts und „Aktiver Server“. Spieler, Wipe, Ping und das Kartenbild aus dem Mockup brauchen die Verbindung zum Relay und folgen später.
  - „Version x.y.z“ steht unten in der Navigation (Tooltip: Datenordner); das Mockup zeigt dort nichts.
  - Der Rauchtest läuft unter Linux in einem versteckten Xvfb und nur, wenn Electron schon heruntergeladen ist. Im Release-Workflow des Bots wird er deshalb übersprungen. Für die gepackte App: `RC_TEST_DESKTOP_APP=<exe>`.
  - Electron 44 hat kein Installationsskript mehr; die Binärdatei lädt es beim ersten Start nach (`electron/install.js`). `onlyBuiltDependencies` bleibt unverändert.
  - `pnpm typecheck` im Wurzelordner prüft zuerst Kern, Bot und Tests, dann die App mit eigener `tsconfig.json` (DOM, JSX). `scripts/build-release.sh` prüft die Version jetzt auch in `apps/desktop/package.json`; der Bot-Tarball enthält nichts von der App.
- **Tests:** `test/rcp-0028-desktop.test.ts` (17 Tests: Datenordner, Serverliste ohne Tokens, `openDb` mit Migrationsordner, Brücke, Absicherung des Fensters statisch aus den Quellen), `test/rcp-0028-desktop-smoke.test.ts` (3 Tests, dazu 1 nur für die gepackte App: Start mit leerem Datenordner, Server aus der Datenbank samt HTML im Namen als Text, Platzhalter, zweite Instanz beendet sich, Daten neben der Exe), Hilfen in `test/helpers/desktop.ts` (Xvfb, Start, DevTools-Protokoll).
- **Geprüft:**
  - `pnpm format:check && pnpm lint && pnpm typecheck` grün.
  - `RC_TEST_RELEASE=1 RC_TEST_PISCORD_REPO=<piscord-checkout> pnpm test`: 66 Dateien, 1245 Tests bestanden, 1 übersprungen (der Test nur für die gepackte App).
  - Gepackte App unter Linux (`dist:linux`, `RC_TEST_DESKTOP_APP=…/linux-unpacked/rust-companion`): alle 4 Rauchtests grün, also auch Datenbank und Migrationen aus dem asar und die Daten neben der Exe.
  - Windows-ZIP unter Linux gebaut (`electron-builder --win zip -c.win.signAndEditExecutable=false`): enthält `rust-companion.exe` und `prebuilds/win32-x64.node`.
  - Fenster im Xvfb als Bildschirmfoto angesehen (hell): Rahmen, Navigation, Serverkacheln, „Server koppeln“.
- **Unter Windows geprüft (2026-12-10, Patricks Rechner, Windows 11, mit Patricks Zustimmung):** ZIP in einen temporären Ordner entpackt und `rust-companion.exe` mit einem Skript über das DevTools-Protokoll geprüft (Node 24 von Windows, ohne Abhängigkeiten): Fenster mit Ansicht „Server“ und leerem Zustand, 9 Bereiche, Platzhalter, Version, Datenordner `data` neben der Exe mit Datenbank und Electron-Profil, Sandbox ohne Node, `titleBarOverlay` sichtbar, dunkles Design (Bildschirmfoto angesehen), zweite Instanz beendet sich nach rund 100 ms. Alle Prüfungen bestanden; der Ordner ist wieder gelöscht.
- **Offen / nicht geprüft:**
  - Der Workflow `.github/workflows/desktop.yml` (Bau und Rauchtest auf dem Windows-Runner) ist noch nicht gelaufen.
  - Das Windows-ZIP von Patricks Rechner stammt aus dem Bau unter Linux ohne `signAndEditExecutable` (Exe ohne eigene Versionsangaben). Das Verhalten bei schreibgeschütztem Ordner ist ungeprüft.
  - Der Wechsel hell/dunkel im laufenden Fenster ist nicht geprüft (hell unter Linux, dunkel unter Windows je einmal angesehen).
  - Der Lauf mit `RC_TEST_PISCORD_REPO` meldet einen bis zwei unbehandelte Fehler aus `test/rcp-0016-piscord.test.ts` und endet mit Fehlercode, obwohl alle Tests bestehen. Das ist nicht neu (am Stand `v0.6.0` genauso), siehe Nachtrag in RCP-0027.
