---
id: RCP-0027
title: Kern in ein eigenes Paket herauslösen (Monorepo)
status: done
started: 2026-12-10
finished: 2026-12-10
type: chore
priority: 1
depends_on: []
created: 2026-12-10
---

# RCP-0027: Kern in ein eigenes Paket herauslösen (Monorepo)

## Nutzer

Die Desktop-App (Phase 4 in `docs/PLAN.md`) und der Bot sollen denselben Kern nutzen. Erster Schritt ist das Herauslösen des Kerns in ein eigenes Paket, ohne dass sich am Bot etwas ändert.

## Akzeptanzkriterien

- Das Repo ist ein pnpm-Workspace mit zwei Paketen: `packages/core` (Kern) und `apps/bot` (heutiger Bot-Prozess). `apps/desktop` entsteht noch nicht.
- Der Bot verhält sich wie vorher: dieselben Befehle, Nachrichten, Karten, Ticks, Log-Zeilen, Exit-Codes, dieselben Umgebungsvariablen `RC_*`, dieselbe Datenbank samt Migrationen.
- `packages/core` hängt nicht von `@piscord/bot` ab. Piscord kommt nur über `ChatPort` in den Kern; die Umsetzung `PiscordChat` liegt in `apps/bot`.
- `packages/core` lädt `@napi-rs/canvas` nicht. Das Zeichnen des Kartenbilds liegt in `apps/bot` und wird dem Kern übergeben (die Desktop-App zeichnet die Karte selbst).
- Prozess, Konfiguration aus der Umgebung und Signale (`main.ts`, `config.ts`) liegen in `apps/bot`.
- Die bestehenden Tests laufen weiter und sind grün. Geändert werden an ihnen nur Importpfade und Ablageort, keine Erwartungen.
- Die Befehle aus `CLAUDE.md` gehen weiter vom Repo-Wurzelordner aus: `pnpm test`, `pnpm build`, `pnpm format:check && pnpm lint && pnpm typecheck`, `pnpm db:generate`, `scripts/build-release.sh`.
- Ein Release-Tarball aus dem neuen Aufbau lässt sich mit `deploy/install.sh` über eine bestehende Installation (0.6.0) einspielen. Der Dienst startet danach mit unveränderter Konfiguration und unverändertem Datenordner.
- `CLAUDE.md` (Befehle, Repo-Layout) und `deploy/README.md` beschreiben den neuen Aufbau.

## Nicht-Ziele

- Die Desktop-App, der Sidecar und die API des Companion-Servers.
- Betrieb ohne Piscord (`RC_PISCORD_URL` bleibt in dieser Spec Pflicht).
- Wechsel der Datenbankbibliothek (`better-sqlite3` → `node:sqlite`).
- Neue Funktionen, geänderte Texte oder geändertes Verhalten.
- Ein Release. Version und Tag folgen getrennt, nach Rückfrage.

## Notizen

- Grundlage: `docs/PLAN.md`, Phase 4, „Monorepo hier“ (Patrick, 2026-12-09).
- Stand heute (2026-12-10): rund 5300 Zeilen in `src/`, 59 Testdateien in `test/` (zuletzt 1221 Tests), die über `../src/…` importieren.
- Vorschlag für die Aufteilung, in der Schnittstelle festzulegen:
  - **`packages/core`:** `app.ts`, `chat.ts`, `channels.ts`, `cards.ts`, `help.ts`, `log.ts`, `servers.ts`, `alarms.ts`, `bm.ts`, `battlemetrics/`, `info.ts`, `players.ts`, `team.ts`, `teamchat.ts`, `events.ts`, `devices.ts`, `gametime.ts`, `map.ts`, `a2s.ts`, `rustplus/`, `db/`; dazu `drizzle/` und `proto/`, weil `db/index.ts` und `rustplus/relay.ts` sie relativ zur eigenen Datei suchen.
  - **`apps/bot`:** `main.ts`, `config.ts`, `piscord-chat.ts`, `mapimage.ts`, `assets/` (Schrift für das Kartenbild), `vendor/` (`@piscord/bot`-Tarball), `deploy/`.
- Stellen, die Pfade relativ zur Quelldatei bilden und beim Umzug brechen können: `main.ts` (`../package.json` für die Version), `mapimage.ts` (`../assets/fonts/…`), `rustplus/relay.ts` (`../../proto/rustplus.proto`), `db/index.ts` (`../../drizzle`).
- `map.ts` ruft heute `renderMap` aus `mapimage.ts` direkt. Für das Kriterium ohne `@napi-rs/canvas` im Kern braucht `createApp` einen übergebenen Zeichner (Port). Die Tests, die das Kartenbild prüfen, müssen den echten Zeichner weiter erreichen.
- Das Release-Skript packt heute `dist drizzle proto assets` in einen Ordner, behält bei `@napi-rs/canvas` nur `linux-x64-gnu` und rendert zur Probe einmal aus `dist/mapimage.js`. `deploy/install.sh` prüft `dist/main.js`. Entweder bleibt der Aufbau im Tarball gleich, oder `install.sh` und die systemd-Vorlage ziehen mit; das Einspielen über 0.6.0 muss in beiden Fällen gehen.
- `spikes/` und `tools/` bleiben außerhalb des Workspaces (wie heute außerhalb von Lint, Format und `tsc`).
- Der Schritt ist groß im Diff, aber mechanisch. Sinnvoll in kleinen Commits: Workspace anlegen, Dateien verschieben, Zeichner als Port, Release und Installation, Doku.

## Umsetzung

- 2026-12-10, in einem Zug umgesetzt (kein getrennter Implementierer/Tester, kein Review durch ein zweites Modell).
- **Aufbau:**
  - `pnpm-workspace.yaml` mit `packages/*` und `apps/*`. `packages/core` (`@rust-companion/core`): bisheriges `src/` ohne die vier Bot-Dateien, dazu `drizzle/`, `proto/`, `drizzle.config.ts`. `apps/bot` (`@rust-companion/bot`): `main.ts`, `config.ts`, `piscord-chat.ts`, `mapimage.ts`, dazu `assets/` und `vendor/`.
  - Der Bot importiert den Kern als `@rust-companion/core/<datei>.js` (`exports` im Kern: `./*.js` → `dist/*.js` mit Typen aus `dist/*.d.ts`). Im Wurzelordner lösen `tsc` (`paths`) und `vitest` (`alias`) das auf die Quellen auf, damit Typecheck und Tests ohne Build des Kerns laufen und nur ein Modulstand geladen wird.
  - Wurzel-`package.json`: Skripte wie bisher (`build` baut erst den Kern, dann den Bot), Werkzeuge als `devDependencies`, dazu die Pakete, die Tests direkt importieren oder ersetzen (`better-sqlite3`, `drizzle-orm`, `@napi-rs/canvas`, `@piscord/bot` für `vi.mock`).
- **Kartenzeichner:** `MapInput`, `MapMarker`, `MapTeamMember` und der Typ `MapRenderer` stehen im Kern (`map.ts`); `apps/bot/src/mapimage.ts` exportiert die Typen weiter. `AppOptions.renderMap` ist optional. `main.ts` übergibt `renderMap`.
- **Abweichungen und Festlegungen:**
  - `deploy/` bleibt im Wurzelordner (nicht in `apps/bot`, wie in den Notizen vorgeschlagen): Workflow, `install.sh`-Test und Anleitung bleiben so unverändert.
  - Tests bleiben gemeinsam in `test/` (nur `app.test.ts` zog mit nach `packages/core/src`). Geändert: Importpfade, der Pfad zu `apps/bot/dist/main.js`, im Release-Test der Ordner, aus dem `dist/mapimage.js` geladen wird (`apps/bot`). Zwei Tests (`rcp-0019-karte`, `rcp-0026-karte-bearbeiten`) übergeben zusätzlich `renderMap` an `createApp`; Erwartungen sind unverändert.
  - Neu ohne Zeichner (kommt im Bot nicht vor): `mapTick` ohne Wirkung, `!rust karte` antwortet `Keine Karte: Kartenbild nicht verfügbar`.
  - Release-Tarball: der Workspace ohne Quellen (`packages/core` mit `dist`, `drizzle`, `proto`; `apps/bot` mit `dist`, `assets`), Abhängigkeiten per `pnpm install --prod --frozen-lockfile` wie bisher. `dist/main.js` im Paketordner enthält nur `import '../apps/bot/dist/main.js'`; `install.sh` und die systemd-Vorlage sind unverändert. `pnpm deploy` schied aus: ohne `injectWorkspacePackages` nur als `--legacy`, und das löst Abhängigkeiten neu auf statt aus dem Lockfile.
  - Die Version steht in drei `package.json` (Wurzel, Kern, Bot); `build-release.sh` bricht bei Abweichung ab. `update-piscord-bot.sh` trägt den Tarball im Bot und in der Wurzel ein.
- **Neuer Test** `test/rcp-0027-kern.test.ts`: keine Abhängigkeit und kein Import von `@piscord/bot`/`@napi-rs/canvas` im Kern, Aufteilung der Bot-Dateien, Verhalten ohne Zeichner.
- **Geprüft:**
  - Ausgangsstand vor dem Umbau: 55 Dateien, 1193 Tests grün, 28 übersprungen.
  - Danach: `pnpm format:check && pnpm lint && pnpm typecheck && RC_TEST_RELEASE=1 RC_TEST_PISCORD_REPO=<piscord-checkout> pnpm test` grün: 64 Dateien, 1225 Tests, nichts übersprungen (inklusive Release-Test, Integration gegen echtes Piscord und der vier RCP-0027-Tests).
  - Einspielen über 0.6.0: Tarball aus dem Tag `v0.6.0` und Tarball aus diesem Stand lokal gebaut, beide nacheinander mit `deploy/install.sh` (`RC_INSTALL_ROOT`) installiert, `dist/main.js` jeweils mit demselben Datenordner gestartet: Ausgabe bis auf Zeitstempel identisch, Datenbank und Schlüsseldatei werden weiterverwendet, `ExecStart` unverändert.
- **Offen / nicht geprüft:**
  - Lokal lief alles mit Node 25 (kein Node 22 und kein `corepack` auf dem Rechner; `corepack` war durch ein Durchreich-Skript ersetzt). Der Release-Workflow mit Node 22 ist ungeprüft, bis er einmal läuft (`workflow_dispatch` baut nur ein Artefakt).
  - `pnpm db:generate` wurde nicht ausgeführt (keine Schema-Änderung).
- **Nachtrag 2026-12-10 (bei RCP-0028 bemerkt):** Die Angabe „grün … nichts übersprungen“ oben stimmt für die Tests (1225 bestanden), aber der Lauf mit `RC_TEST_PISCORD_REPO` meldet zusätzlich einen bis zwei unbehandelte Fehler aus `test/rcp-0016-piscord.test.ts` (`PiscordBotError: Verbindung getrennt` in `PiscordChat.respond` nach Testende); `vitest` endet dann mit Fehlercode. Das hatte ich damals nicht geprüft. Der Fehler tritt am Stand `v0.6.0` (vor dem Umbau) genauso auf und kommt nicht von RCP-0027. Ohne `RC_TEST_PISCORD_REPO` (so läuft der Release-Workflow) ist der Lauf sauber.
- **Behoben 2026-12-10:** Die unbehandelten Fehler kamen aus dem Test selbst (`void chat.respond(…)` ohne Abfangen; die Bestätigung des Servers traf nach dem Schließen der Verbindung ein). Der Bot fängt dieselbe Ablehnung in `devices.ts` ab, im Betrieb gab es das Problem nicht. `test/rcp-0016-piscord.test.ts` fängt sie jetzt ab.
