# CLAUDE.md – rust-companion

Rust+-Companion-Bot für Piscord (Vorbild RustPlusPlus). Plan: `docs/PLAN.md` · Datenquellen: `docs/RESEARCH-datenquellen.md`.

## Arbeitsregeln

- Privates Projekt: Autor `mail@paddi.org`. Conventional Commits, kleine Commits.
- Generisch für jeden Vanilla-Server mit Rust+: keine Abhängigkeit von Serverplugins (Oxide/uMod), RCON oder Serverbetreibern.
- Battlemetrics ist ein abschaltbares Modul (eigener API-Token, nur offizielle API, nie die Website); der Rest läuft über Rust+, A2S und Steam Web API.
- Keinen RustPlusPlus-Code übernehmen ohne Rücksprache (GPL-3.0).
- Piscord-seitige Änderungen (Bot-API) gehören ins Piscord-Repo `~/projects/private/piscord` und laufen dort über `/plan` und `/ship`.
- Keine stillen Architekturentscheidungen; offene Fragen stehen in `docs/PLAN.md`.

## Wissen

- Rust+ läuft seit 2026-11-05 nur noch über das Facepunch-Relay `wss://companion-rust.facepunch.com/socket/<relayServerId>` (Auth-Token nötig). Pairing-Notifications enthalten keine IP/Port mehr.
- A2S_PLAYER liefert bei Rust nur zufällige Ersatznamen; nur Anzahl und Sitzungsdauern sind brauchbar.
- Query-Port ≠ Game-Port (z. B. Game 28010, Query 28015). `tools/a2s_probe.py <ip:port>` zum Testen.

## Befehle

Stand 2026-12-06: Es gibt noch keinen Anwendungscode. Die Befehle unten sind das Ziel des Projektgerüsts (erste Spec, Typ `chore`) nach Piscord-Vorbild und laufen erst danach. Vorher: `export PATH=$HOME/.local/node22/bin:$HOME/.local/bin:$PATH` (Node 22, pnpm über corepack), einmalig `pnpm install --frozen-lockfile`.

- Gezielter Test (eine Datei oder ein Testname): `pnpm exec vitest run <datei-oder-namensteil>` bzw. `pnpm exec vitest run -t "<name>"` – noch nicht vorhanden
- Volle Testsuite: `pnpm test` – noch nicht vorhanden
- Lint/Format ohne Schreibzugriff: `pnpm format:check && pnpm lint && pnpm typecheck` – noch nicht vorhanden
- Build: `pnpm build` – noch nicht vorhanden

Heute lauffähig (geprüft 2026-12-06):

- Rust+-Spike: `cd spikes/rustplus && corepack pnpm typecheck` (lief, ~1 s); Ablauf in `spikes/rustplus/README.md`
- A2S-Abfrage: `python3 -I tools/a2s_probe.py <ip:queryport>` (lief, wenige Sekunden je Server)

## Specs

- Präfix: `RCP`
- Ordner: `docs/specs`
