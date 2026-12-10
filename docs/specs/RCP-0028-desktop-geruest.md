---
id: RCP-0028
title: Desktop-App, Gerüst (Electron)
status: ready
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
