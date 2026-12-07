---
id: RCP-0007
title: Release als Tarball über GitHub, Installation auf dem Piscord-Host
status: ready
type: chore
priority: 1
depends_on: []
created: 2026-12-07
---

# RCP-0007: Release als Tarball über GitHub, Installation auf dem Piscord-Host

## Nutzer

Deploy-Spec planen

(Antworten auf Rückfragen, 2026-12-07:)

- Quelle des Tarballs: „repo ist öffentlich gemacht. Dort per Release-Workflow releasen und von dort laden“
- Node: „Node etc. muss eigenständig als Dependency installiert werden. Bitte entsprechende README anlegen (auf Englisch), wie was installiert wird und was dafür benötigt wird.“
- Zusätzlich: „piscord-test umstellen“

## Akzeptanzkriterien

- Ein GitHub-Actions-Workflow im Repo `PatrickAmann/rust-companion` baut beim Push eines Tags `v<version>` einen Tarball `rust-companion-<version>-linux-x64.tar.gz` und veröffentlicht ihn als GitHub-Release dieses Tags. Stimmt der Tag nicht mit der Version in `package.json` überein, bricht der Workflow ohne Release ab.
- Der Workflow veröffentlicht nur, wenn Format-Check, Lint, Typecheck und Testsuite grün sind (ohne den Integrationstest gegen echtes Piscord).
- Zum Tarball gehört eine SHA-256-Prüfsumme im Release.
- Der Tarball enthält alles, was der Dienst zur Laufzeit braucht (gebautes Programm, Produktions-Abhängigkeiten inkl. nativer Teile für linux-x64, Migrationen, Protobuf, systemd-Vorlage, Installationsskript), aber weder Node noch Quellen, Tests oder Entwicklungs-Abhängigkeiten.
- Node ist eine eigenständig installierte Abhängigkeit des Hosts. Der Dienst nutzt dieses Node, weder ein mitgeliefertes noch das von Piscord.
- Ein Installationsskript installiert oder aktualisiert rust-companion auf einem Linux-Host mit systemd ohne Node-Build, pnpm oder git:
  - wahlweise die neueste Version aus den GitHub-Releases, eine angegebene Version oder eine lokale Tarball-Datei;
  - es prüft die SHA-256-Prüfsumme heruntergeladener Tarballs und bricht bei Abweichung ab, ohne die laufende Installation zu ändern;
  - es prüft vor der Installation, ob Node in der benötigten Hauptversion vorhanden ist, und bricht sonst mit einem Hinweis auf die README ab;
  - es legt bei Bedarf den Systembenutzer, die systemd-Vorlage `rust-companion@.service` und `/etc/rust-companion/` an;
  - es überschreibt keine vorhandene Konfiguration (`/etc/rust-companion/<instanz>.env`) und keine Daten (`/var/lib/rust-companion/<instanz>`);
  - nach einem Update startet es laufende Instanzen `rust-companion@<instanz>` neu.
- Eine englische `deploy/README.md` ersetzt die bisherige deutsche Anleitung. Sie beschreibt:
  - die Voraussetzungen (Linux x64, systemd, Node in der benötigten Hauptversion) und wie Node installiert wird;
  - was das Installationsskript wohin installiert (Programm, Benutzer, Unit, Konfiguration, Datenordner);
  - Erstinstallation je Piscord-Instanz (Bot in Piscord anlegen, env-Datei, Dienst aktivieren, Prüfen mit `!rust status`), Update und Konfiguration (`RC_*`);
  - welche Dateien geheim sind und gesichert werden sollten (`bot.key`, `rust-companion.sqlite`).
- Das Haupt-`README.md` verweist auf die Anleitung und die Releases. `CLAUDE.md` nennt den Release-Ablauf.
- piscord-test ist auf den neuen Weg umgestellt:
  - Node ist dort eigenständig installiert.
  - rust-companion ist aus einem GitHub-Release mit dem Installationsskript installiert.
  - Drop-in und Quellbaum der Handinstallation sind entfernt.
  - `rust-companion@test` läuft mit derselben Bot-Identität, Rust+-Kopplung, Server-, Geräte- und Kanalzuordnung wie vorher, ohne neues `!rust link`. Prüfen mit `!rust status`.
- Bestehendes Verhalten des Bots bleibt unverändert; volle Testsuite grün.

## Nicht-Ziele

- Installation auf piscord-prod (danach, nur nach ausdrücklichem OK).
- Docker-Container.
- Rollback auf eine vorherige Version, mehrere Versionen nebeneinander.
- Backup des Datenordners durch rust-companion selbst.
- Signatur der Releases (über die Prüfsumme hinaus), andere Architekturen als linux-x64.
- Einbindung in `piscordctl` oder andere Änderungen am Piscord-Repo.
- Deinstallation per Skript.

## Notizen

- Stand piscord-test (2026-12-07): Handinstallation unter `/opt/rust-companion` (kompletter Quellbaum inkl. Entwicklungs-Abhängigkeiten, per tar über ssh), Drop-in `/etc/systemd/system/rust-companion@test.service.d/` mit `ExecStart=/opt/piscord/current/bin/node …`. Es gibt kein `/usr/bin/node`. Benutzer `rust-companion` existiert. Konfiguration `/etc/rust-companion/test.env`, Daten `/var/lib/rust-companion/test`.
- Piscord bringt Node v22.23.3 unter `/opt/piscord/current/bin/node` mit; sein Update-Modell (`releases/<version>`, Symlink `current`, Ed25519-Signatur, `piscordctl update`/`rollback`) steht in `~/projects/private/piscord/docs/DEPLOYMENT.md`.
- `better-sqlite3` (13.0.3) bringt ein natives Modul mit, das an die ABI der Node-Hauptversion gebunden ist. Der Tarball passt daher nur zu der Node-Hauptversion, mit der er gebaut wurde (derzeit 22, `engines.node >= 22`).
- Das Repo ist öffentlich (geprüft 2026-12-07). Ein Release-Tag veröffentlicht den Tarball. Vor dem ersten Tag wird gefragt, wie bei piscord-releases. `package.json` hat `license: UNLICENSED`; die Lizenzfrage steht offen in `docs/PLAN.md`.
- Bisher gibt es keine Workflows unter `.github/workflows`.
