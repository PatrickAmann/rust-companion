---
id: RCP-0062
title: Desktop-App, Auto-Updater mit signiertem Manifest
status: done
started: 2026-12-14
finished: 2026-12-14
type: feature
priority: 2
depends_on: [RCP-0028, RCP-0038, RCP-0045]
created: 2026-12-14
---

# RCP-0062: Desktop-App, Auto-Updater mit signiertem Manifest

## Nutzer

Patrick (2026-12-14), fest entschieden (auch in `docs/PLAN.md` als „Geändert 2026-12-14“):

1. **Portabel, eigener Updater.** Die App bleibt ein portables ZIP mit `data` neben der Exe, kein Installer, kein `electron-updater`. Die App lädt das neue ZIP vom GitHub-Release, prüft es, beendet sich, tauscht die Programmdateien und startet neu. `data` bleibt unberührt.
2. **Hinweis, ein Klick.** Der Hinweis auf eine neue Version (RCP-0038) bekommt den Knopf „Jetzt aktualisieren“. Ohne Klick wird nichts geladen oder ersetzt.
3. **Eigene Signatur (Ed25519).** Der Release-Workflow signiert, die App trägt den öffentlichen Schlüssel und spielt nur gültig signierte Updates ein.

## Akzeptanzkriterien

- **Signiert wird ein Manifest:** `rust-companion-desktop-<version>-update.json` mit genau `{"v":1,"version","file","size","sha256"}` (Ed25519 über die exakten Bytes) und die abgetrennte Signatur `…-update.json.sig` (base64, eine Zeile). Beide sind Release-Assets neben `rust-companion-desktop-<version>-win-x64.zip` (Name wie RCP-0038).
- **Prüfkette, in dieser Reihenfolge,** erst danach wird etwas entpackt oder ausgeführt: (1) Signatur mit dem eingebauten öffentlichen Schlüssel, (2) Version im Manifest strikt neuer als die laufende und gleich dem Tag des Release (kein Downgrade, kein Wiedereinspielen), (3) Dateiname = `rust-companion-desktop-<version>-win-x64.zip`, (4) Download mit Größenbegrenzung (Größe aus dem Manifest, harte Obergrenze 400 MiB), (5) SHA-256 der Datei = Manifest. Jeder Fehlschlag: Datei gelöscht, nichts geändert, fester Hinweistext, Log nur feste Texte und `describeError`.
- **Öffentlicher Schlüssel** als eine Konstante (`UPDATE_PUBLIC_KEY` in `apps/desktop/src/main/updater.ts`). Schlüsselpaar mit `scripts/update-keygen.mjs`, Signieren mit `scripts/sign-update.mjs`.
- **Tausch nur in der gepackten Windows-App;** ungepackt und unter Linux kein Tausch („Diese Fassung aktualisiert sich nicht selbst“). Im Probe-Modus ein gestellter Ablauf (Download, Prüfung echt mit Probe-Schlüssel, „Neustart“ nur gezählt).
- **Brücke nur fürs Hauptfenster,** Kanäle ohne Argumente; abgelehnt, solange ein Anmeldefenster offen ist, die App endet oder schon ein Update läuft. Zustand über den Update-Stand (`UpdateState.install`): bereit, prüft, lädt mit Fortschritt (abbrechbar), Prüfsumme, startet neu, Fehler, eingespielt.
- **Netz:** nur `api.github.com` (wie RCP-0038) und die Assets unter `https://github.com/<repo>/releases/download/<tag>/<name>`; Weiterleitungen nur auf https und auf eine feste Liste von GitHub-Hosts. Anonym, ohne Cookies, mit Fristen und Abbruch. Adressen baut die App aus Repo, Tag und festem Namensmuster, nie aus der API-Antwort.
- **Release-Workflow:** ein Tag baut auch das Windows-ZIP, signiert es mit dem Secret `RC_UPDATE_SIGNING_KEY` und hängt ZIP, Manifest und Signatur an; ohne Secret scheitert der Job mit klarer Meldung.
- Die Einstellung „Nach neuer Version suchen“ bleibt; geladen wird nur auf Klick.

## Nicht-Ziele

- Installer, `electron-updater`, Delta-Updates, Hintergrund-Download, Update ohne Klick.
- Authenticode-Signatur der Exe (siehe „Offen“).
- Zurückrollen auf eine frühere Version über die App.
- Updates für Linux oder macOS.

## Umsetzung

- **`apps/desktop/src/main/updater.ts`** (ohne Electron): `UPDATE_PUBLIC_KEY`, `ZIP_MAX_BYTES` (400 MiB), `DOWNLOAD_HOSTS`, `assetUrl`, `zipName`, `manifestName`, `verifyManifest` (Schritt 1 samt fester Form), `checkManifest` (Schritte 2 und 3, Obergrenze), `allowedDownloadUrl`, Port `UpdateDownloads` mit `githubDownloads(version, fetch)` (Weiterleitungen von Hand, je Stufe geprüft, höchstens fünf; kleine Dateien 10 s, ZIP 30 s ohne Daten und 30 min gesamt; Größe beim Lesen begrenzt, SHA-256 beim Schreiben), Port `UpdateSwap` (`NO_SWAP` ohne Tausch), `createUpdateInstaller` (Zustandsautomat `idle → check → download → verify → restart`, Fehler `failed`, Ergebnis `done`), `FAIL_TEXT` und `SWAP_FAILED_TEXT` (feste Hinweise).
- **`apps/desktop/src/main/updater-swap.ts`**: `windowsSwap` (Prüfung vor dem Download, Start des Hilfsskripts, Ergebnis und Aufräumen beim nächsten Start), `SWAP_SCRIPT` (PowerShell, fester Inhalt), `isInside`.
- **`apps/desktop/src/main/fake-update.ts`**: gestelltes Release für den Probe-Modus (eigener Probe-Schlüssel je Start, „ZIP“ aus 2 MiB Zufallsbytes, gestellter `fetch` mit Weiterleitung wie bei GitHub; Modi `ok`, `slow`, `signature`, `manifest`, `hash`, `redirect`, `notWritable`, `swapFail`; Ergebnis des „Neustarts“ in `<Datenordner>/probe-update/probe-result.json`).
- **`update.ts`**: `createUpdateCheck` nimmt optional `installer`; `state()` trägt `install` nur, wenn es etwas zu zeigen gibt (so bleibt der Stand ohne Updater wie in RCP-0038); neu `install`, `cancelInstall`, `dismissNotice`. `abortable` exportiert.
- **`core.ts`**: `updates.installer` wird durchgereicht. **`index.ts`**: baut den Updater (echter Schlüssel und `windowsSwap` nur gepackt unter Windows ohne Probe-Modus; Probe-Modus mit `createFakeUpdate`; sonst `NO_SWAP`), `blocked` (App endet, ein weiteres Fenster außer Haupt- und Minimap-Fenster ist offen), Aufräumen nach dem Start (`installer.cleanup()` nach Fenster und Kern), Probe `window.rc.probe('update'[, <modus>])`.
- **Brücke** `rc:update-install`, `rc:update-cancel`, `rc:update-notice-dismiss` (nur Hauptfenster, keine Argumente; Minimap: „Nur im Hauptfenster.“), `shared/api.ts` (`UpdateInstall`), Preload.
- **Oberfläche** `SettingsView.tsx` (`UpdateInstallLine` im Hinweis unter „Über“: Knopf, Fortschritt mit Balken und „Abbrechen“, Fehler mit „Jetzt aktualisieren“ und „Ausblenden“, „Update auf Version … eingespielt.“), `styles.css` (`.upd-line`). Der Satz „Die App aktualisiert sich nicht selbst“ ist entfallen; der Hinweis am Schalter sagt, dass nur auf Klick geladen wird.
- **Skripte:** `scripts/update-keygen.mjs <datei>` (Ed25519, PEM mit 0600, `wx`: überschreibt nie, gibt nur den öffentlichen Schlüssel aus), `scripts/sign-update.mjs <zip> [<ordner>]` (Schlüssel aus `RC_UPDATE_SIGNING_KEY` oder `RC_UPDATE_SIGNING_KEY_FILE`; `RC_UPDATE_EXPECT_PUBLIC_KEY` bricht ab, wenn der Schlüssel nicht zur App passt; ohne Schlüssel Exit 2, sonstige Fehler Exit 1, dann ohne Ausgabedateien), `scripts/verify-update.mjs <manifest> <signatur> [<zip>]` (Nachtrag des Koordinators: prüft mit dem öffentlichen Schlüssel, den es aus `apps/desktop/src/main/updater.ts` liest (Tests: `RC_UPDATE_APP_SOURCE`), Signatur, feste Form, Dateiname und mit ZIP Name, Größe und SHA-256; Exit 0 gültig, 1 ungültig, 2 Aufruf oder Quelle unbrauchbar).
- **Schlüssel:** einmal erzeugt am 2026-12-14, privat in `~/.config/rust-companion-release/update-signing.pem` (Ordner 0700, Datei 0600, nicht im Repo). Öffentlich: `57KBpmGfs8RNXi3bZeDDqPFbB77E-Z81rse8fU6Hqjc`. Das Secret `RC_UPDATE_SIGNING_KEY` ist laut Koordinator von Hand angelegt.
- **`.github/workflows/release.yml`**: neuer Job `desktop` auf `windows-2022` (zuerst Prüfung des Secrets, dann Tag = Version von `apps/desktop/package.json`, Build, Rauchtest der gepackten App, Signieren mit dem öffentlichen Schlüssel aus `updater.ts` als Erwartung, danach Prüfung von Manifest, Signatur und ZIP mit `verify-update.mjs` gegen den eingebauten Schlüssel, erst dann Artefakt `desktop-release`; das Secret ist schon von Hand angelegt, passt es nicht, scheitert das Release, bevor Assets angehängt werden); `publish` braucht `build` und `desktop`, prüft, dass ZIP, Manifest und Signatur da sind, und hängt alles an. `desktop.yml` (von Hand, nur ZIP) bleibt.

### Tauschweg und warum

Die laufende Exe und ihre DLLs lassen sich unter Windows nicht ersetzen, `ELECTRON_RUN_AS_NODE` ist per Fuse aus. Gewählt ist der vorgeschlagene Weg mit einem **PowerShell-Hilfsskript**:

1. Die App lädt nach `<Programmordner>\update\`, prüft, schreibt `update\swap.ps1` (fester Inhalt aus `SWAP_SCRIPT`) und `update\pending.json` (`{from, to, at}`, nur geprüfte Versionen) und startet `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File <skript> -ParentPid <pid> -AppDir <ordner> -Zip <zip>` losgelöst (`detached`, `windowsHide`, Argumente als Liste, keine Shell). Dann beendet sie sich über den regulären Weg (`app.quit()` → `before-quit`, Datenbank sauber zu).
2. Das Skript wartet auf das Ende des Prozesses (höchstens 2 min, sonst `failed:wait` und Ende ohne Änderung), entpackt mit `System.IO.Compression.ZipFile` nach `update\new` (.NET verweigert Einträge außerhalb des Ziels), verlangt `rust-companion.exe` im Inhalt (auch eine Ebene tiefer) und weder `data` noch `update`, verschiebt alles außer `data` und `update` nach `update\alt`, setzt den neuen Inhalt ein und schreibt `update\status.txt` = `ok`. Jeder Schritt wird bis 30 s wiederholt (Virenscanner, späte Dateisperren). Scheitert etwas, entfernt es das schon Eingesetzte, holt die alten Dateien zurück und schreibt `failed:<schritt>`. Am Ende startet es `rust-companion.exe`.
3. Beim nächsten Start liest die App das Ergebnis: eingespielt nur bei `ok` **und** laufender Version = Ziel; sonst „Das Update ließ sich nicht einspielen …“. Erst nach dem Aufbau von Fenster und Kern löscht sie `update\` (also die alte Fassung erst, wenn der neue Start geklappt hat). Bleiben nach einem Fehlschlag Dateien in `update\alt`, bleiben sie liegen.

Begründung: PowerShell 5.1 ist auf jedem Windows 10/11 vorhanden, kann ohne Zusatzprogramm entpacken und Prozesse abwarten; ein `cmd`-Skript bräuchte `tar` und Schleifen mit `tasklist`, ein eigenes Hilfsprogramm eine zweite Exe im ZIP (mit eigener Signatur- und Build-Frage). Alle Pfade gehen im Skript über .NET (`[System.IO.…]`) statt über Cmdlets mit Platzhaltern, damit Ordner mit Leerzeichen, `[`, `]`, `$` oder `'` literal bleiben; `-File` bindet Argumente ohne Auswertung. Der Text des Skripts enthält keinen einzigen eingesetzten Wert.

### Erlaubte Hosts

`github.com` (die Asset-Adresse selbst), `release-assets.githubusercontent.com`, `objects.githubusercontent.com`, `github-releases.githubusercontent.com`. Quelle: `https://api.github.com/meta`, Abschnitt `domains.actions_inbound.full_domains` (abgerufen 2026-12-14; dort stehen genau diese drei Hosts für Release-Dateien). Beobachtet am 2026-12-14: `https://github.com/<owner>/<repo>/releases/download/<tag>/<datei>` antwortet mit 302 auf `https://release-assets.githubusercontent.com/github-production-release-asset/…`. `objects.githubusercontent.com` und `github-releases.githubusercontent.com` sind die früher verwendeten Hosts und bleiben erlaubt, damit eine Umstellung bei GitHub die App nicht sofort bricht. Nicht erlaubt: `*.githubusercontent.com` als Platzhalter (darunter fallen auch Nutzerinhalte wie `raw.githubusercontent.com`).

## Angriffsfläche und Festlegungen

- **Vertrauensanker** ist allein der eingebaute öffentliche Schlüssel. GitHub (Konto, Release, Hosts) gilt als nicht vertrauenswürdig: ein fremdes Asset ohne gültige Signatur wird verworfen, bevor das ZIP auch nur angefragt wird. Wer den privaten Schlüssel hat, kann Updates ausliefern; er liegt nur beim Betreiber und als Secret im Workflow.
- **Downgrade und Wiedereinspielen:** Version strikt neuer als die laufende und gleich dem Tag des geprüften Release (Tag selbst aus RCP-0038, nur `vX.Y.Z`). Ein altes, gültig signiertes Manifest unter einem neuen Tag scheitert an Schritt 2.
- **Feste Form:** Das Manifest darf keine weiteren Felder haben (etwa eine Adresse); `version` ohne `v`, `sha256` klein geschrieben, `size` ganzzahlig größer 0.
- **Adressen:** nur `assetUrl(tag, name)` mit geprüftem Tag und Namensmuster; die API-Antwort liefert nur das Tag (RCP-0038). Weiterleitungen werden einzeln geprüft (https, Host aus der Liste, ohne Zugangsdaten, ohne eigenen Port), bevor sie angefragt werden.
- **Größe:** Obergrenze 400 MiB vor dem Download, `content-length` größer als angekündigt bricht sofort ab, beim Lesen Abbruch ab dem ersten Byte über der Größe, am Ende genau die Größe.
- **Datei:** `<Programmordner>\update\<zip>`, vorher gelöscht, neu angelegt (`wx`); bei jedem Fehlschlag gelöscht.
- **Hilfsskript:** fester Text (Test: kein `${` im Template, nur ASCII, kein `Invoke-Expression`, `-Command`, `cmd.exe`, keine Cmdlets mit Platzhalter-Pfaden). Argumente nur PID (Zahl), Programmordner (aus `app.getPath('exe')`) und Pfad des geprüften ZIP (gebaut aus Programmordner und geprüftem Dateinamen). `-ExecutionPolicy Bypass` gilt nur für diesen Prozess. PowerShell über den festen Pfad unter `%SystemRoot%`, nicht über `PATH`.
- **Wer den Programmordner beschreiben kann,** kann die App ohnehin ersetzen; das Skript in `update\` schützt dagegen nicht und muss es nicht.
- **Vor dem Download geprüft:** Programmordner beschreibbar (Probedatei), nicht die Wurzel eines Laufwerks, Datenordner entweder `<Programmordner>\data` oder außerhalb (sonst würde ein Datenordner mit anderem Namen wie Programmdateien verschoben; `RC_DESKTOP_DATA`). Sonst feste Hinweise.
- **Abgelehnt:** ohne gemeldete neuere Version (Suche aus oder „nicht mehr anzeigen“ heißt auch kein Knopf), während ein Anmeldefenster offen ist (jedes Fenster außer Hauptfenster und Minimap), während die App endet, während schon ein Update läuft.
- **Abbrechen** geht nur beim Prüfen des Manifests und beim Download; danach (Prüfsumme, Neustart) nicht mehr. Abbrechen zeigt keinen Fehler, sondern wieder „Jetzt aktualisieren“.
- **Log** nur feste Texte mit geprüfter Version und Fehlerkennung (`Update abgebrochen (hash)`), unerwartete Fehler über `describeError`; keine Pfade, keine Adressen.
- **Probe-Modus** nutzt nie den echten Schlüssel; der Probe-Schlüssel entsteht bei jedem Start neu.
- **`RC_DESKTOP_NO_UPDATE_CHECK=1`** (Tests) schaltet über die fehlende Quelle auch den Knopf ab.
- **Übergangs-Release:** Fassungen bis einschließlich 0.6.0 kennen den Updater nicht; das erste Release mit RCP-0062 muss man noch von Hand holen.

## Tests

- `test/rcp-0062-desktop-updater.test.ts` (27 Tests, eigenes Schlüsselpaar, gestellter `fetch`, Ordner mit Leerzeichen und Sonderzeichen): gültiger Ablauf samt Reihenfolge und Kopfzeilen; fremder Schlüssel, verändertes Manifest, kaputte und leere Signatur, App mit anderem Schlüssel; ältere, gleiche Version und Tag ≠ Version; fremder Dateiname; zu groß, größer und kleiner als angekündigt; falscher Hash; Weiterleitung auf fremde Hosts, http, Zugangsdaten, Port, `file:`, Endlosschleife; Abbruch; Vorbedingungen (nicht beschreibbar, Anmeldefenster, doppelt, ohne Version, nicht unterstützt); Scheitern des Tauschstarts; Ergebnis eines früheren Tauschs; feste Form des Manifests; Adressen; Keygen (0600, kein Überschreiben, nur öffentlicher Schlüssel) und `sign-update` gegen `verifyManifest` (Datei und Umgebung, falscher Schlüssel, falscher Name, ohne Schlüssel); `verify-update` (gültig mit und ohne ZIP, anderer Schlüssel in der Quelle, echter Schlüssel der App gegen eine Test-Signatur, verändertes ZIP, Aufruf und Quelle unbrauchbar); öffentlicher Schlüssel an genau einer Stelle; `windowsSwap` mit gestelltem `spawn` (Vorbereitung, Datenordner, Skript und Argumente, Ende der App, Ergebnis und Aufräumen in allen Fällen); Update-Stand und Brücke; Probe-Modus mit allen Fehlermodi; Quelltext (Skript, Adressen, Log, Workflow).
- Rauchtest `[RCP-0062]` im Probe-Modus: Knopf, ungültige Signatur (kein ZIP geladen, kein Neustart), Fortschritt und Abbrechen, Erfolg mit gezähltem Neustart und Ablehnung eines zweiten Klicks, Log ohne Pfad, nächster Start mit „eingespielt“, Aufräumen des Probe-Ordners, Ausblenden. Angepasst: Liste der Aufrufe von `window.rc`.

## Nicht automatisiert prüfbar

- **Der echte Tausch unter Windows** (PowerShell-Skript: Warten auf den Prozess, Entpacken, Verschieben, Wiederherstellen, Neustart) ist nie gelaufen. Geprüft sind nur die Dateien und Argumente bis zum Start des Skripts mit gestelltem `spawn` und der feste Text im Quelltext. Insbesondere offen: ob Virenscanner `-ExecutionPolicy Bypass` oder das Verschieben der Exe aufhalten, ob 30 s Wiederholung für späte Sperren reichen, ob Windows SmartScreen die neue, nicht Authenticode-signierte Exe nach dem Tausch anders behandelt (die Dateien kommen nicht aus dem Browser und tragen keine Zone-Markierung).
- **Der echte Release-Workflow** (Job `desktop`, Signieren mit dem Secret, Anhängen der Assets) ist nicht gelaufen; die YAML-Syntax ist geprüft.
- **Echte Downloads von GitHub** (Weiterleitung, Fristen, Proxy) sind nie aus der App gelaufen; nur die Weiterleitung von `github.com` auf `release-assets.githubusercontent.com` ist einmal von Hand beobachtet.

## Offen

- Ob das von Hand angelegte Secret `RC_UPDATE_SIGNING_KEY` zum eingebauten Schlüssel passt, zeigt erst der erste Release-Lauf (er scheitert sonst vor dem Anhängen der Assets).
- Verlust oder Wechsel des Schlüssels: Neue Fassungen mit neuem öffentlichem Schlüssel muss man dann einmal von Hand holen; ein Wechselverfahren gibt es nicht.
- Authenticode-Signatur der Exe (SmartScreen-Warnung beim ersten Start) ist unabhängig davon offen.

## Geprüft

- 2026-12-14: `pnpm format:check && pnpm lint && pnpm typecheck` grün; `RC_TEST_PISCORD_REPO=… pnpm test`: 118 Dateien bestanden, 1 übersprungen, 2225 Tests bestanden, 3 übersprungen (Rauchtest mit Xvfb lief mit, `[RCP-0062]` bestanden). Nach dem Nachtrag `verify-update.mjs`: `pnpm exec vitest run rcp-0062` 27 Tests bestanden, Format/Lint/Typecheck erneut grün. Bildschirmfotos von Knopf, Fortschritt und Fehler (hell und dunkel) angesehen. Nicht gebaut: `dist:win`/`dist:linux`.
