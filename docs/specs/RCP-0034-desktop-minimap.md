---
id: RCP-0034
title: Desktop-App, Minimap als eigenes Fenster
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 2
depends_on: [RCP-0033]
created: 2026-12-10
---

# RCP-0034: Desktop-App, Minimap als eigenes Fenster

## Nutzer

Nächster Schritt der Desktop-App nach der Karte (Patrick, 2026-12-10; PLAN Phase 4, Punkt 7). Zielbild ist die Ansicht „Minimap“ aus `docs/mockups/04-desktop-app.html`. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Zweites Fenster:** Die Minimap ist ein zweites, normales Fenster (z. B. für den zweiten Monitor) mit derselben Kartenkomponente wie RCP-0033, kompakt und ohne Seitenleiste.
- **Öffnen und Schließen** über die Ansicht „Minimap“ im Hauptfenster; dort stehen auch die Einstellungen der Minimap.
- **Gemerkt werden:** Monitor und Position, Größe, Deckkraft (Regler 40 bis 100 %), sichtbare Ebenen, Zoom und Ausschnitt, „dem eigenen Spieler folgen“ (zentriert auf den eigenen Team-Eintrag; SteamID des gekoppelten Accounts). War die Minimap beim Beenden offen, öffnet der nächste Start sie wieder. Liegt die gemerkte Position außerhalb aller Bildschirme (Monitor abgezogen), kommt das Fenster auf den Hauptbildschirm zurück.
- **Gleiche Karte:** Auch in der Minimap lassen sich eigene Marker und Zonen anlegen, beschriften und bearbeiten; Änderungen erscheinen sofort in beiden Fenstern.
- **Grenze Easy Anti-Cheat / Facepunch (hart):** ein normales Fenster. Es hält sich nicht über anderen Fenstern, ist nicht rahmenlos, nicht durchklickbar und nicht durchsichtig; die Deckkraft ist nur die Fenster-Deckkraft eines normalen Fensters. Ein Test stellt im Quelltext der App sicher, dass die entsprechenden Fenster-Optionen und -Aufrufe nirgends vorkommen.
- **Sicherheit:** Das zweite Fenster hat dieselben `webPreferences` (Sandbox, `contextIsolation`, Preload) und dieselbe CSP. Die Brücke beantwortet Aufrufe aus beiden eigenen Fenstern und sonst keine; Meldungen an die Oberfläche (`rc:changed`, Farbschema) gehen an beide.
- **Lebensdauer:** Einzelinstanz, `window-all-closed`, sauberes Beenden und das Login-Fenster (Elternfenster) stimmen weiter. Schließen des Hauptfensters beendet die App samt Minimap.
- **Rauchtest:** Minimap öffnen (zweites CDP-Ziel), Karte und Team-Marker dort sichtbar, Marker im Hauptfenster anlegen → erscheint in der Minimap; Fenster schließen; ein Neustart im selben Datenordner öffnet sie wieder an gleicher Stelle und in gleicher Größe.

## Nicht-Ziele

- Globale Tastenkürzel zum Zeigen und Verstecken, Auswahl von Monitor und Ecke per Knopf, Größenregler (das Fenster wird wie jedes andere verschoben und in der Größe gezogen).
- Mehrere Minimaps; Minimap ohne laufendes Hauptfenster (Tray).
- Alles, was die Karte selbst noch nicht kann (siehe RCP-0033).

## Notizen

- Facepunch hat bei `Pronwan/rustplus-desktop` (2026-10) die Minimap dauerhaft über dem Spiel entfernen lassen (PLAN, „Ideengeber rustplus-desktop“). Ein Fenster, das sich über das Vollbild-Spiel legt, ist außerdem genau das, was die gemeinsamen Vorgaben als Grenze zu Easy Anti-Cheat ausschließen.
- Electron setzt `BrowserWindow.setOpacity` nur unter Windows und macOS um; unter Linux hat der Aufruf keine Wirkung.

## Umsetzung

- 2026-12-10, ohne Rückfrage umgesetzt. **Nicht committet, nicht gemergt, nicht gepusht** (Branch `claude/desktop-app`).
- `apps/desktop/src/main/minimap.ts` (ohne Electron testbar): `createMinimap({ store, window, onChange })` mit `start`, `state`, `set`, `reset`, `moved`, `closedByUser`; `placeWindow` (Lage beim Öffnen), `cleanPrefs`. Das Fenster hängt als Port `MinimapWindowPort` daran.
- `src/main/index.ts`: `createMinimapWindow` (gewöhnliches Fenster mit Rahmen und Titelleiste des Systems, Mindestgröße 320 × 300), gemeinsame `webPreferences()` und `loadApp()` für beide Fenster (kein Menü, fremde Adressen im Standardbrowser, keine Berechtigungen), `sendAll` für Meldungen an beide Fenster, `trusted` für beide Fenster. Das Fenster der Minimap lädt dieselbe `index.html` mit `?view=minimap`.
- Brücke: `rc:minimap`, `rc:minimap-set`, `rc:minimap-reset`; `shared/api.ts` (`MinimapState`, `MinimapPatch`), Preload.
- Oberfläche: `src/renderer/main.tsx` (wählt nach `?view=minimap`), `views/MinimapWindow.tsx` (Karte `compact`, darunter eine Zeile mit Server, Verbindung, eigenem Planquadrat und dem Schalter „Mitlaufen“), `views/MinimapView.tsx` (Öffnen/Schließen, Deckkraft, Mitlaufen, Lage zurücksetzen, Ebenen der Minimap, Hinweis zur Grenze), `map/useMinimap.ts`. `MapCanvas` bekommt `initialView`, `onView` und `follow`.
- Probe-Daten: Der Wipe-Zeitpunkt der Probe ist jetzt ein fester Zeitpunkt (Tagesbeginn vor fünf Tagen) statt „jetzt minus fünf Tage“; sonst hätte jede Abfrage einen neuen Wipe gemeldet und die Marker wären nach einem Neustart verschwunden.
- **Abweichungen und Festlegungen:**
  - **Normales Fenster mit Systemrahmen.** Die Minimap nutzt die Titelleiste des Systems (das Hauptfenster zeichnet seine eigene). So ist sie unverwechselbar ein gewöhnliches Fenster, lässt sich mit Bordmitteln verschieben, in der Größe ziehen, minimieren und auf einen anderen Monitor schieben; ein eigener Rahmen entfällt. Der Titel ist „Minimap – <Servername>“.
  - **Grenze im Quelltext geprüft:** `test/rcp-0034-desktop-minimap.test.ts` durchsucht alle Dateien unter `apps/desktop/src` nach den Optionen und Aufrufen, mit denen ein Fenster oben gehalten, durchklickbar, durchsichtig oder rahmenlos würde (auch „auf allen Arbeitsflächen sichtbar“, nicht fokussierbar, Kiosk, aus der Taskleiste genommen, besondere Fenstertypen). Deshalb stehen diese Wörter auch nicht in Kommentaren der App.
  - **Schließen des Hauptfensters beendet die App samt Minimap** (wie bisher `window-all-closed`). Die Minimap gilt dann weiter als „war offen“ und öffnet beim nächsten Start wieder. Schließt der Nutzer das Fenster der Minimap selbst oder über den Knopf, läuft die App weiter und merkt sich „zu“.
  - **Lage:** gemerkt als Bildschirmkoordinaten (damit auch der Monitor) und Größe, 400 ms nach dem letzten Verschieben und beim Schließen. Beim Öffnen gilt sie, wenn mindestens 120 Pixel Breite des Fensters und seine Oberkante auf der Arbeitsfläche eines Bildschirms liegen; sonst kommt das Fenster in gemerkter Größe oben rechts auf den Hauptbildschirm (24 Pixel Abstand). Erstes Öffnen: 460 × 500. „Zurücksetzen“ stellt Standardgröße und -lage her und vergisst den Ausschnitt. Ein maximiertes Fenster wird mit seiner normalen Größe gemerkt.
  - **Deckkraft:** 40 bis 100 % in Schritten von 5, als Fenster-Deckkraft (`setOpacity`). Unter Linux wirkt sie nicht; die Ansicht sagt das („wirkt unter Windows“), der Wert wird trotzdem gemerkt.
  - **Ebenen** der Minimap sind eigene (getrennt von der Karte im Hauptfenster), eigene Marker und Zonen sind dieselben. Alle Angaben stehen in `rust_state` unter `desktopMinimap`.
  - **Ausschnitt:** Mitte in Spielkoordinaten und Zoom in Bildschirmpixeln je Meter; die Minimap meldet ihn 400 ms nach der letzten Änderung. Das Merken löst kein `rc:changed` aus (sonst lüden beide Fenster bei jedem Verschieben neu). Der Ausschnitt gilt für alle Server gemeinsam; passt er nicht zur Karte, begrenzt ihn die Karte.
  - **Mitlaufen:** Bei jedem neuen Team-Stand (alle 15 s) rückt der Ausschnitt auf den eigenen Spieler, der Zoom bleibt. Dazwischen lässt sich die Karte frei verschieben. Ohne eigene Position (offline, 0/0) bleibt der Ausschnitt stehen.
  - **Brücke:** Beide Fenster haben dieselbe Brücke mit allen Aufrufen; die Minimap könnte also auch koppeln oder schalten, nutzt aber nur Karte und Minimap. Sprachausgabe und „Ansicht öffnen“ gehen nur an das Hauptfenster (sonst spräche die App doppelt).
  - **Abfragen:** Die Minimap fragt wie die Karte `map()` alle 5 s; solange sie offen ist, läuft `getMapMarkers` also weiter (höchstens alle 15 s), auch wenn im Hauptfenster eine andere Ansicht offen ist.
  - Angepasste Desktop-Tests: `rcp-0028-desktop.test.ts` (Kanäle), `rcp-0031` (Brücke braucht `minimap`), Rauchtest (Aufrufe von `window.rc`); `test/helpers/desktop.ts` wählt als Hauptfenster das Ziel ohne `view=minimap`.
- **Tests:** `test/rcp-0034-desktop-minimap.test.ts` (12 Tests: Lage auf den Bildschirmen samt abgezogenem Monitor, Standard und Bereinigung, Öffnen/Schließen und Wiederöffnen beim Start, Deckkraft-Grenzen, Mitlaufen, Ebenen, Ausschnitt ohne Meldung, Zurücksetzen, Brücke für beide Fenster, Grenze im Quelltext, gemeinsame Fenster-Einstellungen und eine CSP). Rauchtest `[RCP-0034 Minimap]`: gemerkte Lage außerhalb des Bildschirms wird zurückgeholt (Größe bleibt), zweites Fenster mit Brücke und ohne Node, Karte und Team, Marker aus dem Hauptfenster erscheint, Marker in der Minimap anlegen (Rechtsklick, Formular) erscheint im Hauptfenster, eigene Ebenen, Mitlaufen, Deckkraft, Schließen und Öffnen über die Ansicht, Neustart öffnet an gleicher Stelle und Größe mit allen Einstellungen, selbst geschlossenes Fenster bleibt nach dem Neustart zu.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm test` nach `pnpm --filter @rust-companion/desktop build`: 64 Dateien bestanden, 8 übersprungen, 1381 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 71 Dateien bestanden, 1 übersprungen, 1408 Tests bestanden, 2 übersprungen. Der Rauchtest lief mit (Xvfb, ein Bildschirm 1600 × 1000). Bildschirmfotos der Ansicht „Minimap“ (hell, dunkel) und des Fensters der Minimap (hell, dunkel, mit Marker-Formular) angesehen. Nicht ausgeführt: `dist:linux` und der Rauchtest der gepackten App (keine neue Laufzeit-Abhängigkeit).
- **Nacharbeit nach Review (2026-12-10):**
  - **M4 (Zurücksetzen bei offener Minimap):** `reset` zählt `resets` hoch; die offene Minimap beginnt daraufhin neu mit der ganzen Karte. Weil die Karte ihren ersten Ausschnitt nicht meldet (auch nicht das Zentrieren durch „Mitlaufen“ gleich nach dem Öffnen), bleibt der Ausschnitt vergessen, bis der Nutzer ihn ändert.
  - **M2/M3:** siehe RCP-0033 (Mitlaufen nur bei geänderter Position, keine Meldung ohne geänderten Ausschnitt). Zusätzlich schreibt `set` nichts in die Datenbank, wenn sich nichts geändert hat.
  - **N4 (System schließt alle Fenster):** Ob der Nutzer die Minimap geschlossen hat, entscheidet der Hauptprozess 400 ms nach dem Schließen: Ist dann das Hauptfenster zu, endet die App oder ist die Minimap wieder offen, bleibt „war offen“ stehen. Die Oberfläche erfährt sofort, dass das Fenster zu ist.
  - **N5:** Die Oberkante darf bis 30 Pixel über der Arbeitsfläche liegen, ohne dass das Fenster zurückgeholt wird.
  - **Vertraute Fenster:** `src/main/windows.ts` (`isOwnSender`, `sendToWindows`) als reine Funktionen, getestet auch für geschlossene und neu geöffnete Fenster.
  - **Grenze im Quelltext gehärtet:** weitere Muster (nach vorn holen, Vollbild, Kiosk, nicht fokussierbar per Aufruf, Hintergrundmaterial, Milchglas, schmaler Rahmen) samt Gegenprobe, dass die Muster greifen. Der Options-Block von `createMinimapWindow` muss genau der festen Liste entsprechen (`...bounds`, `minWidth`, `minHeight`, `show`, `title`, `backgroundColor`, `webPreferences`), `Bounds` trägt nur Lage und Größe, und am Fenster der Minimap ruft der Hauptprozess nur `on`, `setOpacity`, `getNormalBounds`, `isDestroyed`, `close` und `setBounds`. Bewusste, im Test benannte Ausnahme: das Hauptfenster mit `titleBarStyle: 'hidden'` (RCP-0028), nur dort und nur einmal.
  - Neue Tests (jetzt 15 in `rcp-0034-desktop-minimap.test.ts`): Oberkante knapp über der Arbeitsfläche, Monitor links mit negativem `x`, riesige Maße, leere Bildschirmliste, Zeichenketten in der gemerkten Lage, kein Schreiben ohne Änderung, Options-Liste. Rauchtest: Ablehnung „inzwischen geändert“ über zwei Fenster, verschobener Ausschnitt bleibt bei „Mitlaufen“ über 6,5 s und ein `rc:changed` stehen und wird genau einmal gemeldet (Zähler im Probe-Modus), Zurücksetzen bei offener Minimap, Beenden gleich nach dem Öffnen lässt sie gemerkt.
  - Geprüft nach der Nacharbeit: `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 64 Dateien bestanden, 8 übersprungen, 1398 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 71 Dateien bestanden, 1 übersprungen, 1425 Tests bestanden, 2 übersprungen. Bildschirmfotos der Karte (hell, dunkel, nah, große Karte bei größtem Zoom) und der Minimap neu angesehen.
- **Offen / nicht geprüft:**
  - **Unter Windows von Hand zu prüfen:** Deckkraft des Fensters, Verhalten mit zwei Monitoren (Lage auf dem zweiten Monitor, Monitor abziehen, unterschiedliche Skalierung), Rust im randlosen Vollbild auf demselben Monitor (die Minimap muss dahinter liegen). Im Xvfb gibt es einen Bildschirm, keinen Fenstermanager und keine Deckkraft.
  - Der echte Weg über Rust+ (eigener Spieler im Team, Mitlaufen in Bewegung) ist nicht automatisiert testbar.
  - Minimieren und Maximieren der Minimap sind nicht eigens behandelt (gemerkt wird die normale Größe).
