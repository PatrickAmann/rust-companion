---
id: RCP-0038
title: Desktop-App, Hinweis auf neue Version
status: done
started: 2026-12-10
finished: 2026-12-11
type: feature
priority: 3
depends_on: [RCP-0028]
created: 2026-12-10
---

# RCP-0038: Desktop-App, Hinweis auf neue Version

## Nutzer

PLAN Phase 4, Stack-Entscheidung: „Kein automatisches Update; die App weist auf ein neues GitHub-Release hin.“ Die App ist ein portables ZIP ohne Installer; wer sie nutzt, soll erfahren, dass es eine neuere gibt, und sie selbst holen. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Abfrage:** `GET https://api.github.com/repos/PatrickAmann/rust-companion/releases/latest`, ohne Token, `User-Agent: rust-companion-desktop/<version>`, keine Nutzerdaten, Zeitlimit 10 s.
- **Takt:** höchstens einmal je Start und dann alle 24 h. Fehler bleiben still; der nächste Versuch kommt frühestens nach 24 h.
- **Vergleich** semantisch (Zahl für Zahl); Vorabversionen zählen nicht.
- **Hinweis nur mit Desktop-ZIP:** Das Release muss eine Datei haben, deren Name mit `rust-companion-desktop` beginnt und auf `.zip` endet. Dazu heißt das ZIP der App ab jetzt `rust-companion-desktop-<version>-<os>-<arch>.zip`.
- **Adresse:** Die App baut die Adresse der Release-Seite selbst aus dem geprüften Tag (`https://github.com/PatrickAmann/rust-companion/releases/tag/<tag>`). Sie öffnet keine Adresse aus der Antwort und keine aus der Oberfläche (eigener Kanal ohne Argument).
- **Einstellung „Nach neuer Version suchen“, Standard an,** abschaltbar.
- **Dezent:** eine Zeile unter „Über“ in den Einstellungen und ein kleiner Punkt an „Einstellungen“ in der Navigation; „Für diese Version nicht mehr anzeigen“.
- **Kein Download, kein Ausführen.**
- **Keine echte Abfrage in Tests, im Rauchtest und im Probe-Modus.** Die Abfrage liegt hinter einem Port.

## Nicht-Ziele

- Automatisches Update, Download in der App, Prüfsummen, Änderungsliste anzeigen.
- Das ZIP im Workflow `release.yml` an das Release hängen (siehe „Offen“).
- Benachrichtigung des Systems für eine neue Version.

## Notizen

- Das Repository ist öffentlich (`git remote -v`: `PatrickAmann/rust-companion`). Ohne Token erlaubt GitHub 60 Anfragen je Stunde und IP; eine Anfrage am Tag liegt weit darunter.
- `releases/latest` liefert nie Entwürfe oder Vorabversionen; die App prüft beides trotzdem.

## Umsetzung

- 2026-12-11, ohne Rückfrage umgesetzt. **Nicht committet, nicht gemergt, nicht gepusht** (Branch `claude/desktop-app`).
- `apps/desktop/src/main/update.ts` (ohne Electron testbar): Port `ReleaseSource`, `githubReleases(version, fetch)` (echte Abfrage), `createUpdateCheck({ store, now, version, source, log, onChange })` mit `state`, `setEnabled`, `dismiss`, `url`, `tick`; `parseVersion`, `ownVersion`, `compareVersions`, `hasDesktopAsset`, `releaseUrl`, `parseRelease`.
- `core.ts`: `update` am Kern (Option `updates: { version, source }`). `index.ts`: Quelle wählen, `tick()` beim Start und alle 10 Minuten (gefragt wird nur, wenn 24 h um sind), `openRelease` über `shell.openExternal`. `fake.ts`: unechte Quelle `release` und Zähler `probe.releaseRequests()`.
- Brücke: `rc:update`, `rc:update-set`, `rc:update-dismiss`, `rc:update-open`; `shared/api.ts` (`UpdateState`), Preload.
- Oberfläche: `App.tsx` (Stand der Suche, Punkt `nav-dot` an „Einstellungen“), `views/SettingsView.tsx` (Hinweis und Schalter unter „Über“), `styles.css` (`.navdot`, `.upd`).
- `apps/desktop/package.json`: `artifactName` ist `rust-companion-desktop-${version}-${os}-${arch}.${ext}`. `.github/workflows/desktop.yml` lädt `rust-companion-desktop-*.zip` hoch. Andere Stellen kannten den alten Namen nicht (`CLAUDE.md`, Specs und README nennen keinen Dateinamen).
- **Abweichungen und Festlegungen:**
  - **Standard an,** weil der Hinweis sonst niemanden erreicht, der ihn braucht, und die Suche nichts über den Nutzer verrät: eine anonyme Anfrage an GitHub je Tag, ohne Konto, ohne Kennung, nur mit der Version der App im `User-Agent`. GitHub sieht dabei wie jeder Webserver die IP-Adresse. Der Schalter steht mit diesem Satz unter „Über“.
  - **Höchstens eine Anfrage in 24 h, auch über Neustarts.** Der Zeitpunkt des letzten Versuchs steht im Datenordner; ein Neustart innerhalb von 24 h fragt nicht erneut. Das ist strenger als „einmal je Start“ und passt zu „eine Anfrage je Tag“. Folge: Ein neues Release sieht die App bis zu 24 h später.
  - **Der Versuch zählt vor der Antwort.** Auch ein Fehler, ein Zeitlimit oder ein Absturz mitten in der Anfrage verkürzt den Abstand nicht. Fehler schreiben eine gekürzte Zeile ins Log der App (höchstens eine je 24 h), die Oberfläche zeigt nichts.
  - **Verstellte Uhr:** Liegt der gemerkte Zeitpunkt in der Zukunft, setzt die App ihn auf jetzt (ohne Anfrage); sonst wäre die Suche bis dahin gesperrt.
  - **Tag:** nur `1.2.3` oder `v1.2.3` (je Zahl höchstens sechs Stellen). Alles andere, auch `1.2.3-rc.1`, gilt nicht als Version; die Adresse wird nur aus einem so geprüften Tag gebaut. Die Version der laufenden App darf einen Zusatz tragen (`0.7.0-beta.1` zählt als `0.7.0`).
  - **Ein Release ohne Desktop-ZIP ändert nichts.** Ein früher gesehener Hinweis bleibt stehen (z. B. wenn das neueste Release nur den Bot betrifft).
  - **Gespeichert** wird in `rust_state` unter `desktopUpdate`: `{ enabled, checkedAt, latest, dismissed }` (Tags). Ist die laufende Version gleich oder neuer als `latest`, verschwindet der Hinweis von selbst.
  - **Ausgeschaltet:** keine Anfrage und kein Hinweis (auch kein früher gesehener). Wieder eingeschaltet, gilt die 24-h-Regel weiter; gab es noch nie eine Anfrage, fragt die App sofort.
  - **„Nicht mehr anzeigen“** gilt für die gemeldete Version und alle älteren; eine neuere meldet sich wieder. Danach verschwinden Zeile und Punkt.
  - **Antwort:** höchstens 1 MB, gelesen werden nur `tag_name`, `prerelease`, `draft` und die Namen der Dateien (höchstens 100). Adressen aus der Antwort werden nicht einmal übernommen.
  - **Abschalten für Tests:** `RC_DESKTOP_NO_UPDATE_CHECK=1` (wirkt auch in der gepackten App): Die App hat dann keine Quelle und fragt nie. `test/helpers/desktop.ts` setzt die Variable bei jedem Start, nach den Angaben des Tests, damit kein Test sie versehentlich aufhebt.
  - **Probe-Modus:** immer die unechte Quelle (kein Netz), unabhängig von der Variable. `RC_DESKTOP_FAKE_RELEASE=<tag>` stellt ein neuestes Release mit Desktop-ZIP; ohne Angabe meldet die Quelle `v0.0.0` (nichts Neueres). „Release-Seite öffnen“ merkt sich die Adresse dort nur (`probe('state').opened`), es öffnet sich kein Browser.
  - **`fetch` des Hauptprozesses** (Node in Electron), `credentials: 'omit'`, keine neue Abhängigkeit, keine Änderung an der CSP (die Oberfläche fragt nicht selbst).
  - Angepasste Desktop-Tests: `rcp-0028-desktop.test.ts` (Kanäle), `rcp-0031` (Brücke braucht `update` und `openRelease`), Rauchtest (Aufrufe von `window.rc`; ohne Probe-Modus kein Hinweis, kein Punkt, keine Zeile im Log).
- **Tests:** `test/rcp-0038-desktop-update.test.ts` (vor der Nacharbeit 23, danach 30 Tests, eigene Uhr, gestellte Quelle, `fetch` als Fake): Versionsvergleich, was keine Version ist, Asset-Muster, Name des ZIPs aus `package.json` und Workflow, Adresse aus dem Tag; Antwort lesen, genau eine Anfrage mit den erwarteten Kopfzeilen, Fehlerarten; Hinweis und kein Hinweis (sieben Fälle), 24-h-Takt auch über Neustarts, gleichzeitige Aufrufe, Fehler ohne kürzeren Abstand, früherer Hinweis bleibt, verstellte Uhr, „nicht mehr anzeigen“, Hinweis verschwindet nach dem Aktualisieren, Einstellung aus → keine Anfrage, ohne Quelle nie, Inhalt im Datenordner; unechte Quelle, Brücke (Öffnen ohne Argument, fremde Fenster), Prüfung im Quelltext (nur die selbst gebaute Adresse, Schalter im Test-Helfer, nur zwei Adressen in `update.ts`). Rauchtest `[RCP-0038]` (Probe-Modus): Punkt an „Einstellungen“, Hinweis unter „Über“, Öffnen (Adresse gemerkt), aus- und einschalten ohne neue Abfrage, ausblenden, nach Neustart weiter ausgeblendet und keine zweite Abfrage.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 73 Dateien bestanden, 8 übersprungen, 1575 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 80 Dateien bestanden, 1 übersprungen, 1602 Tests bestanden, 2 übersprungen (Stand nach RCP-0037 bis RCP-0039 zusammen). Der Rauchtest lief mit (Xvfb), außerdem gegen die gepackte App (`dist:linux` mit `TMPDIR` auf der Festplatte, `RC_TEST_DESKTOP_APP=apps/desktop/release/linux-unpacked/rust-companion`: 5 Tests bestanden, 7 übersprungen). `electron-builder --win zip -c.win.signAndEditExecutable=false` unter Linux ergibt `release/rust-companion-desktop-0.6.0-win-x64.zip`. Bildschirmfotos des Hinweises unter „Über“ und des Punkts an „Einstellungen“ (hell und dunkel) angesehen. Nicht ausgeführt: eine echte Anfrage an GitHub, der Workflow `desktop.yml`.
- **Nacharbeit nach Review (2026-12-11):**
  - **Fund 5 (Größe, Weiterleitung):** `githubReleases` prüft `content-length` (über 1 MB: abgelehnt, ohne den Körper zu lesen) und liest den Körper als Strom, mit Abbruch (`cancel`) bei 1 MB. Das Zeitlimit von 10 s gilt für Anfrage und Körper zusammen und greift auch, wenn `fetch` oder der Körper hängen. `redirect: 'error'`: Weiterleitungen folgt die App nicht, eine dennoch gefolgte Antwort (`redirected`) gilt nicht. **Gewollte Folge:** Nach einer Umbenennung des Repositorys findet die App nichts mehr (eine Log-Zeile am Tag); sie spricht nur mit der einen festen Adresse.
  - **Entwicklungsstart fragt nicht mehr echt:** Die echte Quelle gibt es nur in der gepackten App. Ungepackt (`pnpm … dev`, `start`) fragt die App nur mit `RC_DESKTOP_UPDATE_CHECK=1`. `RC_DESKTOP_NO_UPDATE_CHECK=1` schaltet weiterhin überall ab und geht vor; der Probe-Modus hat immer nur die unechte Quelle.
  - **Takt:** Es bleibt bei höchstens einer Anfrage in 24 h, auch über Neustarts. Ein bereits bekannter Hinweis und „für diese Version nicht mehr anzeigen“ stehen sofort beim Start aus dem Datenordner bereit, ohne neue Anfrage (Test `[Nacharbeit Start]`; im Rauchtest der Neustart nach dem Ausblenden).
  - **Fund 6 (gemeinsam mit RCP-0037):** Der Start der Suche läuft in `index.ts` erst nach `createWindow()`; ein Fehler dort schreibt nur seine Art ins Log.
  - Weitere Tests (jetzt 30): großer Körper mit und ohne Längenangabe, hängender Körper, hängende Anfrage, Weiterleitung, Antwort in Stücken, Hinweis sofort beim Start, Brücke `rc:update-set` gegen das echte Modul (überlanger Text, Zahl, `null`), Prüfung im Quelltext (echte Quelle nur gepackt oder mit Variable). Rauchtest: Im Lauf ohne Probe-Modus enthält das Log der App keine Zeile zur Versionssuche.
  - Geprüft nach der Nacharbeit: `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 73 Dateien bestanden, 8 übersprungen, 1602 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 80 Dateien bestanden, 1 übersprungen, 1629 Tests bestanden, 2 übersprungen. Der Rauchtest lief mit (Xvfb). Nicht wiederholt: `dist:linux`/`dist:win` und der Rauchtest der gepackten App.
- **Offen / nicht geprüft:**
  - **Die echte Abfrage bei GitHub ist nie gelaufen** (weder in Tests noch von Hand). Geprüft ist nur der Aufbau der Anfrage und das Lesen einer gestellten Antwort. Ob `fetch` im Hauptprozess von Electron unter Windows den eigenen `User-Agent` sendet und hinter einem Proxy funktioniert, zeigt erst die laufende App.
  - **`release.yml` hängt das Desktop-ZIP nicht an das Release.** Bis dahin (oder bis jemand das ZIP von Hand anhängt) erscheint nie ein Hinweis. Der Workflow ist bewusst nicht umgebaut; er läuft auf Linux, das ZIP entsteht auf `windows-2022` (`desktop.yml`).
  - Solange es kein Release gibt, antwortet GitHub mit 404: eine Log-Zeile am Tag, sonst nichts.
  - Der Hinweis nennt nur die Version; Änderungen stehen auf der Release-Seite.
