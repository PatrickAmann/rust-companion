---
id: RCP-0071
title: Desktop-App, Auto-Updater startet das Tausch-Skript wirklich
status: done
started: 2026-12-16
finished: 2026-12-16
type: fix
priority: 1
depends_on: [RCP-0062]
created: 2026-12-16
---

# RCP-0071: Desktop-App, Auto-Updater startet das Tausch-Skript wirklich

## Anlass

Erster echter Lauf des Auto-Updaters (RCP-0062) am 2026-12-16, von 0.7.0 auf 0.7.2 unter Windows 11: Hinweis, Download und Prüfung klappten, die App schloss sich und kam nicht wieder. Im Programmordner lagen `update\pending.json`, das ZIP und `swap.ps1`, aber kein `status.txt` und kein `update\new`; getauscht war nichts. Das Ereignisprotokoll „Windows PowerShell“ zeigt zu dieser Zeit keinen Start mit `swap.ps1`.

## Ursache (nachgestellt mit Node unter Windows)

Die App startete `powershell.exe` mit `detached: true`. Node setzt dafür unter Windows `DETACHED_PROCESS`, der Prozess hat dann keine Konsole. PowerShell 5.1 beendet sich so sofort mit Code 0, ohne das Skript auszuführen; `spawn` meldet trotzdem Erfolg, also beendete sich die App. Ohne `detached` läuft das Skript an, hängt aber an Nodes Job-Objekt und endet mit der App. Betroffen: 0.7.0 bis 0.7.2. **Diese Fassungen können sich nicht selbst aktualisieren;** wer sie hat, spielt 0.7.3 oder neuer einmal von Hand ein (ZIP entpacken, `data` behalten).

## Akzeptanzkriterien

- **AK Start:** Das Hilfsskript läuft als eigenständiger Prozess, der das Ende der App überlebt: ein kurzer Starter (`powershell.exe`, nicht losgelöst, versteckt) ruft `Start-Process -WindowStyle Hidden` mit den Argumenten des Skripts. Argumente bleiben PID, Programmordner und ZIP.
- **AK Meldung:** Das Skript schreibt als Erstes `update\started.txt`. Die App beendet sich erst, wenn der Starter mit Code 0 fertig ist (höchstens 20 s) und diese Datei da ist (höchstens 15 s). Sonst bleibt sie offen, zeigt den festen Hinweis für einen gescheiterten Start und hinterlässt keinen Merker `pending.json`.
- **AK Pfade:** Ordner mit Leerzeichen, `'`, `[`, `]`, `$` funktionieren. Ein Pfad mit `"`, Zeilenumbruch oder `\` am Ende wird abgelehnt (lässt sich nicht sicher übergeben).
- Der Inhalt des Skripts bleibt fest; aus dem Netz kommt weiter nichts in die Befehlszeile.

## Umsetzung

- `apps/desktop/src/main/updater-swap.ts`: `swapStart` (baut den Aufruf des Starters; Pfade als einfache PowerShell-Literale mit verdoppeltem `'`, für die Befehlszeile des Skripts in Anführungszeichen), `launch` wartet auf Starter und `started.txt`, räumt bei einem Fehlschlag `pending.json` weg; `SWAP_SCRIPT` schreibt `started.txt`.
- Tests in `test/rcp-0062-desktop-updater.test.ts` (`[RCP-0071]`).

## Geprüft

- Unter Windows 11 mit Node 24 (gleiche libuv-Regeln wie Electron) nachgestellt: `detached: true` mit und ohne `-WindowStyle Hidden` endet sofort ohne Wirkung; über `conhost.exe --headless` ebenso; über `cmd /c start` und über `Start-Process` läuft das Skript und überlebt den Elternprozess. Gewählt ist `Start-Process` (kein sichtbares Fenster, Pfade ohne die Sonderzeichenregeln von `cmd`).
- Der echte `windowsSwap` samt echtem `swap.ps1` in einem Testordner `…\rc swap 'test' [1]\app` mit Test-ZIP: Starter 1,4 s, danach `status.txt` = `ok`, neue Dateien eingesetzt, alte in `update\alt`, `data` unberührt.
- **Nicht geprüft:** der Lauf aus der gepackten Electron-App heraus und der Neustart der echten Exe. Das zeigt erst ein Update von 0.7.3 auf eine spätere Fassung.
