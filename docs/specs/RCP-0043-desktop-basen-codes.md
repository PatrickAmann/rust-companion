---
id: RCP-0043
title: Desktop-App, Basen mit Notizen und Türcodes
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 3
depends_on: [RCP-0028, RCP-0031, RCP-0033, RCP-0036]
created: 2026-12-11
---

# RCP-0043: Desktop-App, Basen mit Notizen und Türcodes

## Nutzer

PLAN Phase 4, Punkt 9: „Wipe-Countdown und Notizen je Basis: Countdown bis zum Wipe; Notizen und Türcodes je Basis, mit dem Team geteilt. Türcodes sind Geheimnisse: nur in der Datenbank, nie im Log.“ Den Wipe-Countdown gibt es seit RCP-0032. Wer die App nutzt, will je Basis festhalten, was man sonst auf einem Zettel hat: eine Notiz und die Codes der Türen. Die Codes sollen nicht offen herumstehen. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Basen** je Server und Wipe (höchstens 20): Name, mehrzeilige Notiz (höchstens 2000 Zeichen), optional ein eigener Kartenmarker, Türcodes, zugeordnete Geräte und Kameras (nur Verweise). Anlegen, ändern, löschen (mit Rückfrage).
- **Marker:** Ist eine Basis mit einem eigenen Marker verknüpft, trägt der Marker auf der Karte ein kleines Kennzeichen, und die Ansicht „Basen“ springt zur Karte an diese Stelle.
- **Nach einem Wipe** bleiben die alten Basen gespeichert, werden aber nicht gezeigt. „Übernehmen“ kopiert Name und Notiz in den neuen Wipe, nie die Codes.
- **Türcodes sind Geheimnisse:**
  - nur in der Datenbank im Datenordner; nie im Log, nie in Fehlertexten, Ereignissen, Benachrichtigungen, der Minimap oder dem Probe-Protokoll;
  - der regelmäßige Stand der Ansicht trägt nur Anzahl und Bezeichnungen; ein Wert geht nur auf ausdrückliche Anforderung über einen eigenen Kanal an das Hauptfenster;
  - in der Oberfläche verdeckt („••••“), Anzeigen je Code per Klick, nach 30 s und beim Verlassen der Ansicht oder Verstecken des Fensters wieder verdeckt; verdeckt steht kein Wert im DOM und nicht im Zustand der Oberfläche;
  - Kopieren über den Hauptprozess; die Zwischenablage wird nach 30 s geleert, wenn sie den Code dann noch enthält;
  - gelöschte und ersetzte Codes hinterlassen keinen Klartext in der Datenbankdatei und im WAL.
- **Eingaben prüft der Hauptprozess:** Längen, Anzahl, Code nur Ziffern; Basis, Code, Marker, Geräte und Kameras gehören zum aktiven Server und zum laufenden Wipe.
- **Der Bot verhält sich unverändert.** Der Kern ändert sich nur additiv (zwei Tabellen, eine Migration).

## Nicht-Ziele

- Teilen mit dem Team (braucht den Companion-Server; das Feld `visibility` ist vorgesehen, die Oberfläche sagt „kommt mit dem Companion-Server“).
- Verschlüsselung mit eigenem Passwort, Import/Export, Upkeep-Rechner.
- Schalten von Geräten oder Live-Bilder aus der Ansicht „Basen“ (bleibt unter „Geräte & Kameras“).

## Notizen

- Rust+ kennt weder Basen noch Codeschlösser; alles hier ist eigene Buchführung der App.
- Wie ein Geheimnis gespeichert und gelöscht wird, folgt dem Battlemetrics-Token (RCP-0041): `secure_delete` auf der Verbindung, danach `wal_checkpoint(TRUNCATE)`.

## Umsetzung

- **Kern:** `packages/core/src/db/schema.ts`: Tabellen `bases` (je Server und Wipe; Name, Notiz, `marker_id`, `devices`, `cameras` als JSON, `visibility`) und `base_codes` (`base_id` mit `ON DELETE CASCADE`, `label`, `code`); Migration `packages/core/drizzle/0011_supreme_dracula.sql`. Sonst nichts.
- **Hauptprozess:** `apps/desktop/src/main/bases.ts` (`createBases`): Stand, Anlegen/Ändern/Löschen, Türcodes, „Code zeigen“, Kopieren mit späterem Leeren (`tick()` im 5-s-Takt von `watch()`, `stop()` beim Beenden), Übernehmen aus dem letzten Wipe, Löschen früherer Wipes, `markerNames` für die Karte. `shared/bases.ts`: Grenzen und Typen. Verdrahtet in `core.ts` (Option `clipboard`), `bridge.ts` (neun Kanäle `rc:base*`, optionales `bases`), `index.ts` (Zwischenablage von Electron, im Probe-Modus eine im Speicher; Probe `clipboard` meldet nur „gefüllt“ und Länge), `shared/api.ts`, `preload/index.ts`. `map.ts` bekommt optional `bases` und setzt an verknüpften Markern das Feld `MapItem.base` (Name der Basis).
- **Oberfläche:** `renderer/views/BasesView.tsx` (Liste links, rechts Detail mit Notiz, Türcodes, Geräten und Kameras; Formular; Hinweis nach dem Wipe), Eintrag „Basen“ in der Navigation (`App.tsx`), Kennzeichen am Marker (`map/MapLayers.tsx`, `map/MapCanvas.tsx` reicht `base` durch), `views/MapView.tsx` nimmt optional `focus` (Karte öffnet auf dieser Stelle), Stile in `styles.css`.
- **Abweichungen und Festlegungen:**
  - **Klartext in der Datenbank, keine Verschlüsselung.** Die Codes liegen wie Rust+-Token, Spieler-Token und Battlemetrics-Token unverschlüsselt in der Datenbank im Datenordner (RCP-0029 „Zur Bestätigung“). Grund: einheitliches Verhalten, und der Datenordner bleibt portabel. Die Alternative `safeStorage` von Electron bände die Codes an das Windows-Konto: Der Datenordner ließe sich dann nicht mehr auf einen anderen PC mitnehmen, und sie schützte nur diese eine Sorte Geheimnis, während die wertvolleren Token daneben offen lägen. Eine Verschlüsselung mit eingebautem Schlüssel wäre keine. **Offen für Patrick:** ob alle Geheimnisse der App gemeinsam auf `safeStorage` umziehen sollen (dann als eigene Spec, mit Umzug der vorhandenen Daten).
  - **Länge eines Codes: 4 bis 8 Ziffern.** Annahme: Codeschlösser in Rust haben vier Ziffern. Das ist nicht im Spiel nachgeprüft; damit eine andere Länge nicht an der App scheitert, nimmt sie 4 bis 8 Ziffern an (nur ASCII-Ziffern, führende Nullen bleiben erhalten). Die verdeckte Anzeige ist immer „••••“ und verrät die Länge nicht.
  - **Eigene Ansicht „Basen“** statt eines Abschnitts in „Geräte & Kameras“: Diese Ansicht trägt schon Geräte, Kameras, Szenen und Regeln, und Geheimnisse sollen nicht nebenbei auf dem Bildschirm stehen, wenn man einen Schalter bedient. Icon `IconBuildingCastle` (Tabler).
  - **Position nur über einen Marker.** Die im Auftrag genannte Alternative „eigene Position per Klick auf der Karte“ gibt es nicht als zweiten Weg: Die Karte setzt Marker schon per Klick, und zwei Quellen für eine Position wären mehr Oberfläche ohne Gewinn. Das Formular sagt, wo man den Marker setzt. Je Marker höchstens eine Basis. Wird der Marker gelöscht, gilt die Basis als nicht verknüpft (der Verweis bleibt in der Zeile stehen, IDs der Marker werden nicht neu vergeben).
  - **„Code zeigen“ gilt je Code**, nicht je Basis: Der Kanal `rc:base-code-reveal` liefert genau einen Wert (enger als im Auftrag). Beim Ändern eines Codes bleibt der Wert stehen, wenn das Feld leer bleibt; so muss er zum Umbenennen nicht in die Oberfläche.
  - **Nur das Hauptfenster:** Alle Kanäle der Basen beantworten nur Aufrufe aus dem Hauptfenster. Die Minimap bekommt einen leeren Stand und „Nur im Hauptfenster.“; über die Karte sieht sie nur den Namen der Basis am Marker.
  - **Eingabe eines Codes** in einem Passwortfeld (wie der Battlemetrics-Token); nach dem Speichern prüft man ihn über „Anzeigen“.
  - **Wieder verdecken:** nach 30 s, beim Verlassen der Ansicht, beim Wechsel der Basis, beim Bearbeiten der Basis, bei Wechsel von Server oder Wipe (die Ansicht hängt am aktiven Server) und wenn das Fenster nicht mehr sichtbar ist (`visibilitychange`: minimiert, versteckt). Eine Antwort auf „Code zeigen“, die erst nach dem Verdecken eintrifft, wird verworfen. **Nicht** bei bloßem Verlust des Fokus: Wer auf dem zweiten Bildschirm den Code abliest, während das Spiel den Fokus hat, soll ihn sehen können.
  - **Zwischenablage:** Der Hauptprozess schreibt den Wert, merkt sich nur dessen SHA-256 und leert nach 30 s (geprüft im 5-s-Takt, also nach 30 bis 35 s) sowie beim Beenden, jeweils nur, wenn die Zwischenablage dann noch denselben Inhalt hat. Die Zwischenablage von Electron 44 arbeitet mit Promises; der Port ist deshalb asynchron.
  - **Wipe:** Der Wipe ist die Kennung der Karte (`wipeKey`: Seed, Größe, Wipe-Zeitpunkt), wie bei `map_items`. Ohne Verbindung gilt der zuletzt bekannte (gemerkt in `rust_state` `desktopBasesWipe`); war die App nie mit dem Server verbunden, lassen sich keine Basen anlegen. „Übernehmen“ nimmt die Basen des letzten früheren Wipes, deren Name im laufenden noch nicht vergeben ist (ohne Rücksicht auf Groß-/Kleinschreibung), mit Name und Notiz; Marker, Geräte und Kameras nicht (sie gehören zur alten Karte). **Dabei werden die Codes aller früheren Wipes dieses Servers gelöscht** (nach dem Wipe wertlos, nur noch ein Risiko). „Alte Basen löschen“ entfernt die Basen früherer Wipes ganz. Wer keins von beidem tut, behält die alten Basen samt Codes in der Datenbank (siehe „Offen“).
  - **Geräte und Kameras** sind Listen von Entity-IDs bzw. Kennungen in der Zeile der Basis; Name und Art kommen beim Lesen aus der Tabelle `devices` (nur gelesen) bzw. aus der Kameraliste. Neue Verweise müssen auf etwas Gekoppeltes bzw. Eingetragenes zeigen; verschwundene bleiben als „nicht mehr gekoppelt“ bzw. „nicht mehr eingetragen“ stehen und lassen sich abwählen. `devices.ts` ist unverändert.
  - **Namen** von Basen sind je Wipe eindeutig. Die Notiz ist kein Geheimnis und steht im regelmäßigen Stand; das Formular sagt, dass Codes nicht in die Notiz gehören. Auch Notizen und Basen werden mit `secure_delete` gelöscht.
  - **Log:** Das Modul schreibt nur feste Texte und die Art eines Fehlers (`Error`), nie Namen, Bezeichnungen oder Werte. Es hat keinen Zugang zu Benachrichtigungen, Protokoll oder Sprachausgabe.
  - Angepasste Desktop-Tests: Rauchtest (zehn statt neun Einträge in der Navigation, neuer Ablauf).
- **Tests:** `test/rcp-0043-desktop-basen.test.ts` (22 Tests, eigene Uhr, unechte Zwischenablage): Anlegen/Ändern/Löschen und Grenzen; Bindung an Server und Wipe; letzter bekannter Wipe; Marker; Geräte und Kameras; Prüfung der Codes ohne Eingabe in der Meldung; Stand und Antworten ohne Wert; Zwischenablage (Frist, fremder Inhalt bleibt, Beenden, Fehler); nichts im Log; Wipe-Wechsel und Übernehmen ohne Codes; Datei-Datenbank ohne Klartext nach Ersetzen, Löschen, Übernehmen (Gegenprobe: ohne `secure_delete` bzw. ohne Leeren des WAL schlägt der Test fehl); Quelltext (die Spalte mit dem Wert liest nur `secretOf`, aufgerufen nur aus `reveal` und `copy`; Log-Zeilen nur mit `kind(e)`; keine Importe von Benachrichtigungen, Protokoll, Minimap; `BaseCodeSecret` und `revealBaseCode` nur an den vorgesehenen Stellen); Brücke (Typen, Kennungen, Minimap, fremde Absender, ohne Modul keine Kanäle). Rauchtest `[RCP-0043]`: Basis mit Marker und Gerät anlegen, Code hinzufügen, verdeckt, anzeigen, verdecken (auch durch Verlassen der Ansicht), kopieren (Probe-Zwischenablage), Sprung zur Karte mit Kennzeichen, Basis löschen; danach steht der Probe-Code weder im DOM noch in Ereignissen, Benachrichtigungen, Ausgabe, Log oder Datenbankdatei.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 76 Dateien bestanden, 8 übersprungen, 1763 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 83 Dateien bestanden, 1 übersprungen, 1790 Tests bestanden, 2 übersprungen. In einem früheren vollen Lauf fiel einmal `rcp-0001-geruest-process` (Exit-Code des Bots bei fehlender `RC_PISCORD_URL`) aus; allein und in den folgenden vollen Läufen bestand er (vermutlich Last durch parallele Arbeit, nicht untersucht). Bildschirmfotos der Ansicht hell und dunkel angesehen (leer, Formular, verdeckt, angezeigt mit Probe-Code, Karte mit Kennzeichen).
- **Offen / nicht geprüft:**
  - **Für Patrick:** Klartext oder `safeStorage` (oben); ob Codes früherer Wipes von selbst gelöscht werden sollen, sobald ein neuer Wipe erkannt ist (jetzt erst bei „Übernehmen“ oder „Alte Basen löschen“; von selbst wäre sicherer, löschte aber auch bei einer falsch erkannten Karte unwiederbringlich); ob die Position nur über einen Marker genügt.
  - **Zwischenablage-Verlauf von Windows** (Win+V) und die Synchronisierung der Zwischenablage zwischen Geräten: Leeren entfernt einen Eintrag dort nach meinem Wissen nicht. Ob sich ein Eintrag mit Electrons neuer Zwischenablage vom Verlauf ausnehmen lässt, ist nicht untersucht. Unter Windows ist das Kopieren nicht gelaufen; die echte Zwischenablage ist auch unter Linux nicht geprüft (nur der Port im Speicher).
  - `secure_delete` und das Leeren des WAL wirken in der Datenbankdatei. Was das Dateisystem, eine SSD oder eine Sicherung des Datenordners von früheren Fassungen behält, liegt außerhalb der App.
  - Ein angezeigter Code liegt bis zu 30 s im Speicher der Oberfläche; JavaScript kann Zeichenketten nicht gezielt überschreiben. Ein Bildschirmfoto oder eine Bildschirmübertragung zeigt einen angezeigten Code.
  - Die Länge der Codes im Spiel ist nicht nachgeprüft (Annahme oben).
  - `visibilitychange` beim Minimieren ist nur aus der Dokumentation bekannt, nicht im Rauchtest geprüft (dort: Verlassen der Ansicht).
  - Nicht gebaut und nicht geprüft: `dist:win`/`dist:linux` und der Rauchtest der gepackten App.
