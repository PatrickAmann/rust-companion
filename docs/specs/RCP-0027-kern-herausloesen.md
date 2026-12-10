---
id: RCP-0027
title: Kern in ein eigenes Paket herauslösen (Monorepo)
status: ready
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
