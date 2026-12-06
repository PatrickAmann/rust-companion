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
