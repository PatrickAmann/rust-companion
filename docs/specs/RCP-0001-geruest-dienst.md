---
id: RCP-0001
title: Projektgerüst und Betrieb als Piscord-Bot-Dienst
status: done
type: feature
priority: 1
depends_on: []
created: 2026-12-06
started: 2026-12-06
finished: 2026-12-06
---

# RCP-0001: Projektgerüst und Betrieb als Piscord-Bot-Dienst

## Nutzer

Erst mit Rust-companion weitermachen.

2026-12-06 (Rückfragen): Arbeitsweise mit Specs wie in Piscord; erster Durchstich „Raid-Alarm aufs Handy“, aufgeteilt in fünf Specs (RCP-0001 bis RCP-0005).

2026-12-06 (früher im Gespräch): „ok, dann ggf. als systemd auf piscord und später als docker-container. Beides mit Tarball.“

## Akzeptanzkriterien

- Die Befehle aus `CLAUDE.md` → `## Befehle` (gezielter Test, volle Suite, Format/Lint/Typecheck ohne Schreibzugriff, Build) laufen und sind grün; `CLAUDE.md` nennt danach keine „noch nicht vorhanden“-Befehle mehr.
- `@piscord/bot` kommt aus dem Piscord-Tarball, ohne dass das Piscord-Monorepo zur Installation gebraucht wird.
- Der Dienst startet mit einer Konfiguration (Datei und/oder Umgebungsvariablen) mit mindestens: Piscord-Adresse, Bot-Code (nur für den ersten Start nötig) und Datenordner. Fehlt eine Pflichtangabe oder ist sie ungültig, beendet er sich mit einer verständlichen Meldung und Exit-Code ≠ 0.
- Beim ersten Start meldet sich der Dienst mit dem Bot-Code als Bot bei Piscord an; danach startet er ohne Code.
- Der Datenordner enthält Schlüsseldatei und Datenbank und ist nur für den Dienst-Benutzer lesbar.
- Der Dienst hält die Verbindung zu Piscord und verbindet sich nach Abbrüchen und Piscord-Neustarts selbst neu; Verbindungswechsel stehen mit Zeitstempel im Log (stdout, für journald).
- Schreibt jemand in einem Kanal, den der Bot sieht, `!rust status`, antwortet der Bot mit Version, Laufzeit und Verbindungsstatus.
- Bei SIGTERM beendet sich der Dienst sauber innerhalb weniger Sekunden.
- Das Repo enthält eine systemd-Vorlage für `rust-companion@<instanz>` (eigener Benutzer, Neustart bei Fehler) und eine Anleitung für die Installation auf dem Piscord-Host.

## Nicht-Ziele

- Alles zu Rust+, Battlemetrics, Steam und A2S (spätere Specs).
- Docker-Image (später).
- Einbindung in `piscordctl`.
- Weitere Befehle außer `!rust status`.

## Notizen

- Bot-Seite in Piscord: PSC-0013 (Bot-Identitäten, Bot-Code per Einstellungen → Bots oder `piscordctl cli <instanz> bot add <Name>`) und PSC-0014 (`@piscord/bot`, Tarball per `pnpm -C packages/bot pack`), beide erledigt 2026-12-06.
- Betrieb und Stack: `docs/PLAN.md` → Leitentscheidungen.

## Schnittstelle RCP-0001-geruest

**Projekt**

- Node ≥ 22, ESM, TypeScript, pnpm (über corepack), vitest, eslint, prettier, SQLite (better-sqlite3) + Drizzle; Skripte `pnpm test`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build` (→ `dist/`), `pnpm start` (= `node dist/main.js`). `CLAUDE.md` → `## Befehle` zeigt die tatsächlichen Befehle ohne „noch nicht vorhanden“.
- `@piscord/bot` als Datei-Abhängigkeit auf einen eingecheckten Tarball `vendor/piscord-bot-<Version>.tgz`; `scripts/update-piscord-bot.sh <pfad-zum-piscord-repo>` baut ihn dort mit `pnpm -C packages/bot pack`, kopiert ihn nach `vendor/` und passt die Abhängigkeit an.

**Konfiguration (Umgebungsvariablen; systemd per `EnvironmentFile`)**

- `RC_PISCORD_URL` (Pflicht) – WebSocket-Adresse, `ws://…/ws` oder `wss://…/ws`.
- `RC_DATA_DIR` (Pflicht) – Datenordner; wird bei Bedarf mit Rechten `0700` angelegt, enthält `bot.key` (Schlüsseldatei von `@piscord/bot`) und `rust-companion.sqlite`.
- `RC_BOT_CODE` (optional) – Bot-Code aus Piscord, nur für die erste Anmeldung nötig.
- Fehlt eine Pflichtvariable oder ist `RC_PISCORD_URL` keine `ws(s)://`-Adresse: Meldung auf stderr, die die Variable nennt, Exit-Code `2`.

**Prozess**

- Log-Zeilen auf stdout: `<ISO-Zeitstempel> <bereich>: <text>`; jeder Verbindungswechsel zu Piscord als `<ISO> piscord: <status>` (Statusnamen wie `@piscord/bot`: `connecting`, `authenticating`, `connected`, `reconnecting`, `failed`, `closed`).
- Bei einem Fehler, nach dem `@piscord/bot` nicht wiederverbindet (`failed`, z. B. ungültiger Bot-Code), beendet sich der Dienst mit Meldung und Exit-Code `1`.
- SIGTERM/SIGINT: Verbindung schließen, Datenbank schließen, Exit-Code `0` innerhalb von 5 s.

**Kern (testbar ohne Piscord)**

- `src/chat.ts`: `interface ChatPort { connect(): Promise<void>; close(): Promise<void>; send(channelId: number, content: string): Promise<void>; onMessage(cb: (m: ChatMessage) => void): void; onStatus(cb: (s: string) => void): void }` mit `ChatMessage = { channelId: number; messageId: number; author: string /* Fingerprint */; content: string }`. `src/piscord-chat.ts` implementiert ihn mit `@piscord/bot` (eigene Nachrichten des Bots werden nicht gemeldet).
- `src/app.ts`: `createApp(opts: { chat: ChatPort; version: string; now?: () => number; log?: (line: string) => void }): { start(): Promise<void>; stop(): Promise<void> }`.
- Befehl `!rust status` (genau so am Nachrichtenanfang, Groß/Klein egal, Leerzeichen am Rand egal) → Antwort im selben Kanal mit `rust-companion <version>`, `läuft seit <dauer>` (z. B. `3 min`, `2 h 5 min`) und `Piscord: <status>`. Andere Nachrichten (auch `!rust` mit anderem Unterbefehl) → keine Antwort.

**Betrieb**

- `deploy/rust-companion@.service` (eigener Benutzer `rust-companion`, `EnvironmentFile=/etc/rust-companion/%i.env`, `ExecStart` mit `node …/dist/main.js`, `Restart=on-failure`, `TimeoutStopSec=10`) und `deploy/README.md` mit Installation auf dem Piscord-Host (Bot in Piscord anlegen, env-Datei, Dienst aktivieren, Logs per `journalctl -u rust-companion@<instanz>`).

**Tests**

- Einheit: `createApp` mit einem Fake-`ChatPort`.
- Prozess: `dist/main.js` als Kindprozess (Konfigurationsfehler → Exit 2; SIGTERM → Exit 0 in 5 s; Datenordner wird mit `0700` angelegt).
- Integration gegen echtes Piscord nur, wenn `RC_TEST_PISCORD_REPO` auf ein Piscord-Checkout zeigt (sonst übersprungen): Server im Testprozess starten, Bot per `runCli(['bot','add',…])`, erster Start mit Code, Neustart ohne Code, `!rust status` → Antwort.

## Umsetzung

**2026-12-06 – abgeschlossen**

- Einheit `RCP-0001-geruest`: Node-22/TS-Projekt (pnpm, vitest, eslint, prettier, better-sqlite3 + Drizzle mit leerem Schema und Migrationen-Ordner), `@piscord/bot` aus `vendor/piscord-bot-0.27.0.tgz` (`scripts/update-piscord-bot.sh`), Dienst `src/main.ts` mit `RC_PISCORD_URL`/`RC_DATA_DIR`/`RC_BOT_CODE`, `ChatPort` + `PiscordChat`, `createApp` mit `!rust status`, systemd-Vorlage `deploy/rust-companion@.service` (gehärtet, `RestartPreventExitStatus=2`) und `deploy/README.md`.
- Tests: `test/rcp-0001-geruest.test.ts` (Einheit, Fake-ChatPort), `test/rcp-0001-geruest-process.test.ts` (Kindprozess), `test/rcp-0001-geruest-integration.test.ts` (echter Piscord-Server, nur mit `RC_TEST_PISCORD_REPO`). Testdateien nach dem Zusammenführen einmal an Typecheck/Prettier angepasst (Importendungen, Typannotation), Verhalten unverändert.
- Review (opus): APPROVE ohne must-fix. Integration: eine Fix-Runde, weil eslint im Haupt-Checkout die Agent-Worktrees unter `.claude/` mitprüfte (jetzt ignoriert).
- Auf `ship/RCP-0001`: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` Exit 0; `RC_TEST_PISCORD_REPO=/home/debian/projects/private/piscord pnpm test` → 17/17 grün (inkl. Integration).
- Offen aus dem Review (should-fix/nit, für eine der nächsten Specs): (1) kein Test für das Wiederverbinden nach Piscord-Neustart (manuell geprüft); (2) unbrauchbarer `RC_DATA_DIR` endet mit Stacktrace/Exit 1 statt verständlicher Meldung/Exit 2; (3) zwei Log-Formatierer (`main.ts`/`app.ts`) zusammenführen; (4) `pnpm test` baut doppelt, CLAUDE.md-Hinweis dazu ungenau; (5) `deploy/README.md` legt `/etc/rust-companion` nicht an; (6) `RestartSec=5` bei dauerhaftem Fehler; (7) `src/app.test.ts` prüft ein Implementierungsdetail.

