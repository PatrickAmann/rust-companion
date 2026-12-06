---
id: RCP-0001
title: Projektgerüst und Betrieb als Piscord-Bot-Dienst
status: ready
type: feature
priority: 1
depends_on: []
created: 2026-12-06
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
