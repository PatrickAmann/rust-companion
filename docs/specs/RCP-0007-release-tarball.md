---
id: RCP-0007
title: Release als Tarball über GitHub, Installation auf dem Piscord-Host
status: done
type: chore
priority: 1
depends_on: []
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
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

## Schnittstelle RCP-0007-release

**Tarball bauen: `scripts/build-release.sh [<ausgabeordner>]`** (Standard `release/`, in `.gitignore`, Lint und Format)

- Baut aus dem Arbeitsbaum (`pnpm install --frozen-lockfile`, `pnpm build`) und schreibt `<ausgabeordner>/rust-companion-<version>-linux-x64.tar.gz` plus `….tar.gz.sha256` im Format von `sha256sum` (`<hash>  <dateiname>`); `<version>` aus `package.json`.
- Inhalt: ein Ordner `rust-companion-<version>/` mit `dist/`, `drizzle/`, `proto/`, `node_modules/` (nur Produktions-Abhängigkeiten, `better-sqlite3` für linux-x64 und die Node-Hauptversion des Builds), `package.json`, `LICENSE`, `VERSION` (z. B. `0.1.0`), `NODE_MAJOR` (Hauptversion des bauenden Node, z. B. `22`), `deploy/rust-companion@.service`, `deploy/install.sh`, `deploy/README.md`. Keine `src/`, `test/`, Entwicklungs-Abhängigkeiten, `vendor/`.
- Exit 0 bei Erfolg, sonst ungleich 0.

**Release-Workflow: `.github/workflows/release.yml`**

- Auslöser: Push eines Tags `v*`. Prüft `v<package.json-Version>` = Tag, sonst Abbruch ohne Release. Node 22, pnpm über corepack.
- Läuft `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (ohne `RC_TEST_PISCORD_REPO`), dann `scripts/build-release.sh`. Danach ein GitHub-Release zum Tag mit den Assets `rust-companion-<version>-linux-x64.tar.gz`, `….sha256` und `install.sh` (Kopie von `deploy/install.sh`, fester Name, damit `releases/latest/download/install.sh` funktioniert).
- Zusätzlich `workflow_dispatch`: dieselben Prüfungen und derselbe Build, das Ergebnis als Actions-Artefakt, kein Release, kein Tag.

**Installieren/aktualisieren: `deploy/install.sh`** (bash, als root)

- `install.sh`: neueste Version aus den GitHub-Releases von `PatrickAmann/rust-companion`. `install.sh --version <x.y.z>`: diese Version. `install.sh <datei.tar.gz>`: lokale Datei; liegt `<datei>.sha256` daneben, wird sie geprüft.
- Bei Downloads wird die `.sha256` mitgeladen und geprüft. Abweichung, Download-Fehler, fehlendes Node oder falsche Hauptversion (`node -p process.versions.node` gegen `NODE_MAJOR` im Tarball): Meldung auf stderr (bei Node mit Verweis auf `deploy/README.md`), Exit 1, an der bestehenden Installation ändert sich nichts. Falsche Aufrufe: Exit 2.
- Node: `RC_NODE`, sonst `command -v node`. Die Unit `/etc/systemd/system/rust-companion@.service` wird aus der Vorlage mit dem absoluten Pfad dieses Node in `ExecStart` geschrieben (`ExecStart=<node> /opt/rust-companion/dist/main.js`).
- Programm nach `/opt/rust-companion/` (ersetzt den bisherigen Inhalt vollständig, erst nach erfolgreichem Entpacken und Prüfen). Legt bei Bedarf den Systembenutzer `rust-companion`, `/etc/rust-companion/` (root, 0700) und `/var/lib/rust-companion/` (Benutzer `rust-companion`, 0700) an. Vorhandene Dateien unter `/etc/rust-companion/` und `/var/lib/rust-companion/` bleiben unverändert.
- Danach `systemctl daemon-reload` und `systemctl restart` für jede laufende Instanz `rust-companion@*.service`; Ausgabe nennt installierte Version und neu gestartete Instanzen. Exit 0.
- Für Tests ohne root und ohne Netz: `RC_INSTALL_ROOT` (Präfix für alle Zielpfade; gesetzt → kein Benutzer anlegen, kein `chown`), `RC_SYSTEMCTL` (statt `systemctl`), `RC_RELEASE_URL` (Basis-URL statt `https://github.com/PatrickAmann/rust-companion/releases`; Download `…/download/v<version>/<datei>`, neueste Version: der Weiterleitung von `<base>/latest` auf `<base>/tag/v<version>` folgen, ohne GitHub-API und jq).

**Nachträge aus der Umsetzung**

- Meldungen englisch auf stderr mit Präfix `install.sh: `; Exit 2 nur bei falschem Aufruf (`usage: install.sh [--version <x.y.z> | <file.tar.gz>]`), sonst Exit 1. Erfolg: `rust-companion <v> installed to /opt/rust-companion (Node <version>, <pfad>)` und `Restarted: <instanzen>` bzw. `No running instances restarted`.
- Node: Pfad nur aus `A-Z a-z 0-9 / . _ + -`, nicht unter `/home`, `/root`, `/run/user`, `/tmp`, `/var/tmp` (Unit-Härtung); Versionsprüfung ohne `RC_INSTALL_ROOT` als Dienstbenutzer (`runuser`).
- Hinweise mit Exit 0: Drop-in mit eigenem `ExecStart` unter `rust-companion@*.service.d/` (wird nicht gelöscht), lokale Datei ohne `.sha256`.
- Ein Lauf zur Zeit (`flock` auf `/opt/.rust-companion.lock`); Temp-Ordner unter `/opt`, Tausch über `.new`/`.old`, Wiederherstellung nach Abbruch. Schlägt ein Neustart fehl, werden die übrigen trotzdem neu gestartet, danach Exit 1 mit Liste.
- Workflow: Job `build` (`contents: read`), Job `publish` (`contents: write`) nur bei `push` eines Tags `v*`; `gh release create --verify-tag --generate-notes`; `concurrency` je Ref.

**Tests**

- `test/rcp-0007-install.test.ts`: `deploy/install.sh` mit `RC_INSTALL_ROOT` in einem Temp-Ordner, nachgebautem kleinen Tarball, Fake-`systemctl` und Fake-Node (`RC_NODE`): Erstinstallation, Update ohne Änderung an env-Datei und Datenordner, Prüfsummen-Abweichung und falsche Node-Hauptversion brechen ohne Änderung ab, Neustart nur laufender Instanzen, Unit mit Node-Pfad.
- Build: `scripts/build-release.sh` einmal von Hand (Orchestrator), Inhalt des Tarballs prüfen, Programm aus dem entpackten Tarball mit `--help`/Konfigurationsfehler starten (Exit 2).

## Umsetzung

**2026-12-07 – Code gemergt, Release und piscord-test offen**

- Einheit `RCP-0007-release` (chore, ein Implementierer, zwei Fix-Runden): `scripts/build-release.sh`, `.github/workflows/release.yml`, `deploy/install.sh`, Unit-Vorlage mit Node-Pfad, englische `deploy/README.md`, `README.md`, `CLAUDE.md`. Tests: `test/rcp-0007-install.test.ts` (23; Gegenproben der Fix-Runden auf dem jeweils alten Stand rot: 6 bzw. 3).
- Review (opus): zweimal APPROVE ohne must-fix; umgesetzt wurden alle should-fix (Drop-in-Hinweis, Node-Pfad unter /home, Aufräumen nach Abbruch, veraltetes `dist/`, kein Release bei `workflow_dispatch`, Filter- und Prüfsummen-Tests) und die meisten nits.
- Build (gemessen vom Implementierer): Tarball ~14 MB, nur `better-sqlite3`-Prebuild linux-x64, entpacktes `dist/main.js` startet (Exit 2 ohne Konfiguration), better-sqlite3 lädt.
- Auf `ship/RCP-0007`: Format, Lint, Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 272/272 grün.
- Offen:
  - Erster Release-Tag `v0.1.0` (öffentlich, nur nach OK), dabei Workflow erstmals real; danach piscord-test umstellen (Akzeptanzkriterium) und Spec auf `done`.
  - Tarball nicht bitgenau reproduzierbar: pnpm-Shims in `node_modules/**/.bin` enthalten den Pfad des Build-Ordners, dazu `.pnpm-workspace-state-v1.json`; zur Laufzeit unerheblich.
  - Action-Versionen (`@v4`) nicht auf aktuelle Majors gehoben, nicht per SHA gepinnt; `runuser`-Zweig und https-Optionen nur von Hand geprüft.

**2026-12-07 – abgeschlossen**

- Release `v0.1.0` per Tag: Workflow-Lauf 47790900059 grün (`build`, `publish`); Assets `install.sh`, Tarball (13 991 543 Byte), `.sha256`. Heruntergeladen: Prüfsumme ok, `dist/main.js` startet (Exit 2 ohne Konfiguration).
- piscord-test umgestellt: Node 22.23.5 aus den offiziellen Binaries (Prüfsumme geprüft) unter `/opt/node22`, Link `/usr/local/bin/node`; Daten gesichert nach `/var/lib/rust-companion/test.bak-rcp0007`; `install.sh` aus dem Release (wget, curl fehlt dort) hat installiert und den Drop-in-Hinweis gegeben; Drop-ins entfernt. Unit läuft mit `/usr/local/bin/node /opt/rust-companion/dist/main.js`; `!rust status`, `!rust server`, `!rust setup` zeigen dieselbe Kopplung, denselben Server, Haupt-Account und dieselben Kanäle wie vorher.

