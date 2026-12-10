---
id: RCP-0039
title: Desktop-App, eigenes Icon
status: done
started: 2026-12-10
finished: 2026-12-11
type: feature
priority: 3
depends_on: [RCP-0028]
created: 2026-12-10
---

# RCP-0039: Desktop-App, eigenes Icon

## Nutzer

Die App zeigte bisher das Electron-Icon (Exe, Taskleiste, Benachrichtigungen). Sie soll ein eigenes, schlichtes Icon bekommen, das zum Logo der Titelleiste passt. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Eigenes Icon:** das „R“ auf rostfarbenem Grund (`--rust: #c4562a`) wie in der Titelleiste; das „R“ ist ein Pfad und hängt an keiner Schrift. Keine fremden Grafiken, kein Rust- oder Facepunch-Logo.
- **Quelle und Ergebnis eingecheckt:** `apps/desktop/build/icon.svg`, daraus PNG (256 und 512) und `.ico` (PNG-in-ICO), erzeugt von `scripts/build-desktop-icon.mjs`.
- **Keine neue Laufzeit-Abhängigkeit der App;** das Skript darf `@napi-rs/canvas` des Bots nutzen.
- **Eingebunden:** `electron-builder` (`build.win.icon`, `build.linux.icon`), `BrowserWindow.icon` unter Linux (Hauptfenster und Minimap), `Notification.icon`.

## Nicht-Ziele

- Icon für macOS (`.icns`), Tray-Icon, eigenes Icon für die Minimap.
- Das Logo in der Titelleiste der Oberfläche ändern (bleibt Text auf farbigem Grund).

## Notizen

- Unter Linux wird das Windows-ZIP mit `-c.win.signAndEditExecutable=false` gebaut (kein wine). Dann schreibt `electron-builder` das Icon nicht in die Exe; auf dem Windows-Runner (`desktop.yml`) schon.

## Umsetzung

- 2026-12-11, ohne Rückfrage umgesetzt. **Nicht committet, nicht gemergt, nicht gepusht** (Branch `claude/desktop-app`).
- `apps/desktop/build/icon.svg` (256 × 256: abgerundetes Quadrat `#c4562a`, weißes „R“ als ein Pfad mit `evenodd`), `icon.png` (512), `icon-256.png`, `icon.ico` (16, 24, 32, 48, 64, 128, 256 als PNG-Einträge).
- `scripts/build-desktop-icon.mjs`: zeichnet das SVG mit `@napi-rs/canvas` (über `createRequire` aus `apps/bot`) in die Größen und schreibt die ICO-Datei selbst (`ico()`: Kopf, 16 Byte je Eintrag, PNG-Daten hintereinander). Aufruf im Wurzelordner: `node scripts/build-desktop-icon.mjs`.
- `apps/desktop/package.json`: `build.win.icon` = `build/icon.ico`, `build.linux.icon` = `build/icon.png`. `electron.vite.config.ts` kopiert `build/icon-256.png` nach `out/main/icon.png`. `src/main/index.ts`: `ICON`, `icon: windowIcon()` (nur unter Linux ein Pfad, sonst `undefined`) für beide Fenster, `icon` an `Notification`.
- **Abweichungen und Festlegungen:**
  - **Form:** abgerundetes Quadrat mit 8 Pixeln Rand (bei 256), Eckenradius 52; das „R“ ist selbst gezeichnet (gerader Stamm, runder Bogen, schräges Bein, Strichstärke rund 27 von 256) und mittig gesetzt. Keine Schrift, kein Verlauf, kein Schatten: so bleibt es auch bei 16 Pixeln lesbar.
  - **Farbe fest `#c4562a`** (heller Wert von `--rust`); im dunklen Schema nutzt die Oberfläche `#e0703f`, das Icon bleibt gleich.
  - **Fenster-Icon nur unter Linux gesetzt.** Unter Windows kommt es aus der Exe; `BrowserWindow.icon` bleibt dort unberührt. Das Login-Fenster (Kind des Hauptfensters, `login.ts`) bekommt kein eigenes Icon.
  - **Benachrichtigungen** bekommen das Icon auf allen Systemen (256 Pixel, aus dem asar gelesen).
  - **Die Ergebnisse sind eingecheckt** und werden beim Build nicht neu erzeugt; nach einer Änderung am SVG das Skript von Hand laufen lassen. Ob zwei Läufe byte-gleiche Dateien ergeben, ist nicht geprüft (hängt an der Version von `@napi-rs/canvas`, exakt gepinnt auf 1.2.1).
  - Angepasster Desktop-Test: `rcp-0034-desktop-minimap.test.ts` führt die erlaubten Optionen des Minimap-Fensters als feste Liste; dort steht jetzt zusätzlich `icon: windowIcon(),` (als eigene Option, nicht als `...`, damit die Liste weiter jede Option einzeln nennt).
  - Der Ordner `apps/desktop/build` ist zugleich der Standardordner von `electron-builder` für Build-Ressourcen; er landet nicht im ZIP (`files` nennt nur `out/**` und `package.json`).
- **Tests:** `test/rcp-0039-desktop-icon.test.ts` (5 Tests): SVG (Farbe, Pfad, keine Schrift, nichts eingebunden), Maße der PNG, Aufbau der ICO-Datei (Kopf, sieben Einträge, lückenlose Lage, jedes ein PNG der angegebenen Größe), `ico()` des Skripts an zwei gestellten Einträgen, Einbindung (Builder, zwei Fenster, Benachrichtigung, Kopie im Build, keine neue Laufzeit-Abhängigkeit).
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 73 Dateien bestanden, 8 übersprungen, 1575 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 80 Dateien bestanden, 1 übersprungen, 1602 Tests bestanden, 2 übersprungen (Stand nach RCP-0037 bis RCP-0039 zusammen). Der Rauchtest lief mit (Xvfb), außerdem gegen die gepackte App (`dist:linux` mit `TMPDIR` auf der Festplatte, `RC_TEST_DESKTOP_APP=apps/desktop/release/linux-unpacked/rust-companion`: 5 Tests bestanden, 7 übersprungen). `icon-256.png` angesehen. `electron-builder --win zip -c.win.signAndEditExecutable=false` unter Linux läuft mit `build.win.icon` durch (die Exe bleibt dabei ohne Icon, siehe Notizen); `dist:linux` läuft mit `build.linux.icon` durch, `out/main/icon.png` liegt im asar. Nicht ausgeführt: Build und Ansicht unter Windows.
- **Nacharbeit nach Review (2026-12-11):** Icon und Paketierung waren ohne Befund; an dieser Spec hat sich nichts geändert. Geprüft nach der Nacharbeit: `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 73 Dateien bestanden, 8 übersprungen, 1602 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 80 Dateien bestanden, 1 übersprungen, 1629 Tests bestanden, 2 übersprungen. Der Rauchtest lief mit (Xvfb). Nicht wiederholt: `dist:linux`/`dist:win` und der Rauchtest der gepackten App.
- **Offen / nicht geprüft:**
  - **Erst der Workflow auf Windows zeigt,** ob die Exe das Icon trägt (Explorer, Taskleiste, Alt-Tab), ob Windows die PNG-Einträge der ICO-Datei in allen Größen annimmt und wie das Icon in Benachrichtigungen aussieht. Lokal unter Linux gebaut (`-c.win.signAndEditExecutable=false`) behält die Exe das Electron-Icon.
  - Das Fenster-Icon unter Linux ist nicht angesehen (im versteckten Display gibt es keine Taskleiste); geprüft ist, dass die gepackte App mit der Option startet und die Datei im asar liegt.
