---
id: RCP-0042
title: Desktop-App, Szenen, Zeitpläne, Regeln, Hotkeys und Oil-Rig-Timer
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 3
depends_on: [RCP-0031, RCP-0032, RCP-0033]
created: 2026-12-11
---

# RCP-0042: Desktop-App, Szenen, Zeitpläne, Regeln, Hotkeys und Oil-Rig-Timer

## Nutzer

PLAN Phase 4, Punkt 4: „Szenen (mehrere Schalter auf einmal), Zeitpläne (z. B. nach Tag und Nacht im Spiel) und Regeln (z. B. bei Raid-Alarm Turrets an)“; Punkt 9: „Geräte-Regeln nach Spielernähe“, „Globale Hotkeys“, „Oil-Rig-Timer“. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Szenen:** benannte Listen aus Smart Switches des aktiven Servers mit Sollzustand (an/aus je Schalter); anlegen, bearbeiten, löschen (mit Rückfrage). Ausführen per Klick in „Geräte & Kameras“ (Abschnitt „Szenen“ oben) und als Schnellknopf im Geräte-Feld der Übersicht. Die Szene schaltet nacheinander über `devices.setSwitch` mit Abstand, überspringt Schalter, die schon passen, meldet je Schalter Erfolg oder Fehler und ein Gesamtergebnis, läuft nie doppelt gleichzeitig und bricht bei Verbindungsabbruch, neuer Verbindung, Serverwechsel und Beenden vor dem nächsten Schalter ab. Ereignis im Protokoll.
- **Regeln** (Auslöser → Aktion), bewusst klein. Auslöser: ein bestimmter oder irgendein Smart Alarm löst aus; Tag beginnt / Nacht beginnt im Spiel (nur bei frischer Uhrzeit, genau einmal je Wechsel, beim Start nichts nachholen); Uhrzeit des PCs an Wochentagen (Zeitpläne); niemand vom Team näher als N Meter an einem eigenen Kartenmarker („alle weg“) bzw. wieder jemand da („jemand zurück“), mit Hysterese und Mindestdauer. Aktion: Szene ausführen oder einen Schalter setzen; zusätzlich Benachrichtigung. Jede Regel einzeln an/aus, mit Abklingzeit, „zuletzt ausgelöst“ und Ergebnis.
- **Sicherheitsnetz:** globale Bremse (danach Pause mit Ereignis „Regeln pausiert“), keine Schleifen (Regeln reagieren nie auf Schalterwechsel), nur bei bestätigter Verbindung (`link.ts`) und nur für den Server, zu dem sie gehören, 30 s Schonzeit nach dem Start. Fehlende oder alte Daten: nichts tun.
- **Grenze:** Regeln schalten ausschließlich Smart Switches über Rust+. Keine Eingaben ins Spiel, nichts an Kameras oder Geschützen.
- **Globale Hotkeys:** Tastenkombination → Szene, auch wenn Rust im Vordergrund ist; nur der Tastendruck geht an die App. Aufnahme in der Oberfläche, Anmeldung im Hauptprozess hinter einem Port, Konflikte und abgelehnte Anmeldung sichtbar, nur Kombinationen mit Modifikator bzw. F13–F24, Abklingzeit je Hotkey, beim Beenden alle abgemeldet, **Standard: keine**. Rückmeldung als Benachrichtigung, Ton einstellbar. Im Probe-Modus und Rauchtest wird nie eine echte Taste belegt.
- **Oil-Rig-Timer:** ein gekoppelter Smart Alarm lässt sich als „Oil Rig (groß)“ oder „Oil Rig (klein)“ markieren; löst er aus, startet ein Timer über `timers.ts` (Standard 15 min, einstellbar) mit Vorwarnungen (Standard 10 und 5 min Rest, einstellbar) als Benachrichtigung und Ereignis, im Teamchat nur mit der Einstellung aus RCP-0032. Mehrfachauslösung startet keinen zweiten Timer. Frequenzen nur als Hinweistext „laut Plan; bitte im Spiel prüfen“.
- **Oberfläche:** ruhig, hell und dunkel, Platzhalter beim Laden, Regeln in Satzform „Wenn … dann …“, deutlicher Hinweis, dass Regeln nur laufen, solange die App läuft.
- **Der Bot bleibt unverändert.** Keine Migration; dauerhafte Daten als JSON in `rust_state`.

## Nicht-Ziele

- Storage Monitor und Upkeep als Auslöser; Skripte und freie Ausdrücke; mehrere Aktionen oder Bedingungen je Regel.
- Abgleich mit einem Companion-Server: Regeln laufen nur, solange die App läuft.
- Auslöser „Timer abgelaufen“ (im Auftrag als optional genannt, nicht umgesetzt).
- Regeln für andere als den aktiven Server.

## Notizen

- Rust+ liefert keine Positionen der Geräte. Bezugspunkt der Spielernähe ist deshalb ein eigener Marker der Karte (RCP-0033, nur Marker, keine Zonen).
- Die Phase (Tag/Nacht) kannte bisher nur der Kern intern. `createGameTime` hat dafür eine optionale Rückmeldung `onSample` bekommen (additiv; der Bot übergibt sie nicht).
- Im Repo steht nichts zum Limit von Rust+ (`relay.ts` kennt keines). Öffentlich bekannt, **hier nicht nachgemessen**: je Spieler ein Budget von 25 Anfragen, das sich mit 3 je Sekunde auffüllt; `setEntityValue` und `getEntityInfo` kosten je 1.

## Umsetzung

- 2026-12-11, ohne Rückfrage umgesetzt, im eigenen Worktree lokal committet (nicht gepusht, nicht gemergt).
- **Hauptprozess:** `apps/desktop/src/main/automation.ts` (`createAutomation`: Speicher, Szenen samt Ablauf, Regeln samt Sicherheitsnetz, Hotkeys, Oil-Rig-Timer, Aufrufe der Oberfläche), `main/rules.ts` (Bausteine der Auslöser: `lastOccurrence`/`clockDue`, `createPhaseWatch`, `nearest`, `presenceStep`), `main/hotkeys.ts` (`HotkeyPort`, `memoryHotkeys`, `createHotkeys`), `shared/automation.ts` (Typen, Grenzen, `parseHotkey`, `hotkeyFromEvent`).
- **Verdrahtung:** `core.ts` (`automation` am Kern, Option `hotkeys`; Alarm-Push und Geräte-Signal `alarm`, Team-Stand, Uhrzeit-Probe, `tick()` im 5-s-Takt von `watch()`, `start`/`stop`), `overview.ts` (`onGameTime`), `activity.ts` (`note`, `say`, Option `quietAlarm`), `bridge.ts` (zehn Kanäle `rc:automation`, `rc:scene-*`, `rc:rule-*`, `rc:oilrig-set`, `rc:automation-options`, `rc:rules-resume`), `shared/api.ts`, Preload, `index.ts` (`globalShortcut` hinter dem Port, im Probe-Modus `memoryHotkeys`; Probe `hotkey`; `will-quit` meldet alle ab).
- **Kern:** `packages/core/src/gametime.ts`: optionales `onSample` und Typ `GameTimeSample`. Sonst nichts; kein Schema, keine Migration.
- **Oberfläche:** `renderer/automation.tsx` (`useAutomation`, `SceneButton`), `views/AutomationSection.tsx` (`ScenesSection`, `RulesSection` mit Formular, Oil-Rig-Feld), `views/DevicesView.tsx` (Unteransichten „Geräte & Szenen“ und „Regeln & Zeitpläne“), `views/OverviewView.tsx` (Schnellknöpfe), `styles.css` (eigener Block am Ende).
- **Abweichungen und Festlegungen:**
  - **Speicher:** ein Eintrag `desktopAutomation` in `rust_state` (Szenen, Regeln, Oil-Rig-Markierungen, laufende Countdowns, Einstellungen). Je Server höchstens 20 Szenen mit je 20 Schaltern und 30 Regeln; über alle Server 100 Szenen, 200 Regeln. Beim Lesen fällt alles weg, was nicht der Form entspricht.
  - **Szenenablauf:** Abstand 500 ms zwischen zwei Schaltungen (je Schaltung zwei Anfragen: Setzen und Nachlesen). Nach der Rechnung in `automation.ts` verbrauchen 20 Schalter höchstens 40 Anfragen in mindestens 9,5 s. **Über alle Szenen läuft höchstens eine zur Zeit**; eine zweite Anforderung (Klick, Hotkey, Regel) wird abgelehnt, nicht eingereiht. Ergebnistext z. B. „1 von 2 geschaltet, 1 passte schon, Tor: Gerät nicht erreichbar“. „Passt schon“ gilt nur bei bekanntem Stand; unbekannter Stand wird geschaltet.
  - **Regeln:** Abklingzeit 10 s bis 24 h, Standard 60 s. Bremse: mehr als 6 Ausführungen in einer Minute halten alle Regeln 10 min an (Ereignis und Benachrichtigung), von Hand fortsetzbar. Ohne Verbindung, in der Schonzeit und in der Pause steht der Grund an der Regel, aber kein Ereignis im Protokoll. Die Schonzeit gilt je Start der App, nicht je neuer Verbindung. Eine Regel mit Szene schreibt ein Ereignis „Regel (…): Szene „…“: …“; die Szene schreibt dann kein eigenes.
  - **Alarm als Auslöser:** Broadcast und Push zählen beide; die Abklingzeit macht daraus eine Ausführung. Ein Push gilt für die Smart Alarms des aktiven Servers, deren Name dem Titel entspricht; bei frei gewähltem Titel nur für „irgendein Alarm“. Pushes anderer Server lösen nichts aus.
  - **Tag/Nacht:** Übergang zwischen zwei Proben mit höchstens 2 min Abstand; erste Probe, Lücke, Serverwechsel und unsinnige Werte werden nur übernommen. Ein Zeitsprung durch einen Admin löst wie ein echter Wechsel aus.
  - **Zeitpläne:** Ortszeit des PCs. Fällig, wenn der Zeitpunkt seit der letzten Prüfung erreicht wurde und höchstens 90 s zurückliegt (kein Nachholen nach Ruhezustand oder Start). Sommerzeit: Eine Uhrzeit in der fehlenden Stunde läuft zum ersten Zeitpunkt danach (02:30 → 03:30), in der doppelten Stunde einmal (beim ersten Mal).
  - **Spielernähe:** anwesend ist, wer online und am Leben ist und im Umkreis steht (10 bis 1000 m, Standard 80). „Alle weg“ erst, wenn der Umkreis plus 25 % (mindestens 10 m) 60 s lang leer war; „jemand zurück“ sofort beim ersten Stand im Umkreis. Erster Stand, Lücke über 60 s, wieder eingeschaltete oder geänderte Regel: nur übernehmen. Ein Stand, in dem ein anwesendes Mitglied keine Position hat, zählt nicht. Fehlt der Marker (gelöscht, neuer Wipe), tut die Regel nichts und sagt es. **Folge:** Geht die Verbindung verloren, während alle gehen, schaltet „alle weg“ nach dem Wiederverbinden nicht nach.
  - **Hotkeys:** feste Form `Ctrl+Alt+Shift+<Taste>`. Buchstaben und Ziffern nur mit mindestens zwei der Tasten Strg/Alt/Umschalt (strenger als der Auftrag: `Strg+C` oder `Umschalt+K` wären sonst systemweit weg), F1–F12 mit mindestens einer (ohne `Alt+F4`), F13–F24 auch allein; sonst nichts. Angemeldet sind nur die Hotkeys der Szenen des aktiven Servers. Abklingzeit 3 s je Kombination. Rückmeldung: Benachrichtigung an, Ton aus (beides einstellbar).
  - **Oil Rig:** Timer heißt „Oil Rig (groß)“ bzw. „Oil Rig (klein)“. **Die 15 Minuten sind eine Annahme aus dem Plan**, einstellbar 1 bis 60 min; bis zu drei Vorwarnungen, jeweils kleiner als die Dauer; eine Vorwarnung, die über 60 s zu spät käme, entfällt. Solange der Countdown eines Empfängers läuft, startet kein zweiter. Nur für den aktiven Server. **Ein markierter Empfänger gilt nicht mehr als Raid-Alarm:** kein Eintrag in der Zeitleiste, keine Raid-Benachrichtigung, und „irgendein Alarm“ meint ihn nicht (eine Regel für genau diesen Alarm bleibt wirksam).
  - **Ereignisse** stehen unter der vorhandenen Art `device` (Szene, Regel, Pause) bzw. `timer` (Vorwarnung); keine neue Art, damit Filter und Tabelle unverändert bleiben.
  - Angepasste Desktop-Tests: `rcp-0028-desktop.test.ts` (Kanäle), `rcp-0031` (Brücke braucht `automation`), Rauchtest (Aufrufe von `window.rc`, neuer Ablauf).
- **Tests:** `test/rcp-0042-desktop-szenen-regeln.test.ts` (34 Tests, eigene Uhr, Zeitzone Europe/Berlin): Tastenkombinationen und Hotkey-Port; Szenen (Prüfung, Grenzen, Ablauf mit Fehlern, Gleichzeitigkeit, vier Arten von Abbruch); Regeln (Satzform, Prüfung, Abklingzeit, Schonzeit, Verbindung, anderer Server, Bremse und Fortsetzen); Tag/Nacht; Zeitpläne samt Sommerzeit; Spielernähe mit Hysterese; Oil-Rig-Timer mit Vorwarnungen; Speicher; Brücke; ein Ablauf durch `createDesktopCore` mit dem Probe-Relay. Rauchtest `[RCP-0042]`: Szene anlegen (mit Hotkey-Aufnahme), ausführen, Hotkey über die Probe, Regel „bei Alarm → Szene“, Probe-Alarm nach der Schonzeit, Oil-Rig-Alarm startet den Timer, Schnellknopf in der Übersicht, Löschen.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 74 Dateien bestanden, 8 übersprungen, 1668 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 81 Dateien bestanden, 1 übersprungen, 1695 Tests bestanden, 2 übersprungen. Der Rauchtest lief mit (Xvfb). Bildschirmfotos angesehen (hell und dunkel): Szenen, Szenen-Formular, Regeln, Regel-Formular (Alarm, Zeitplan, Spielernähe), Übersicht.
- **Offen / nicht geprüft:**
  - **Echte globale Hotkeys sind nie gelaufen** (weder unter Windows noch unter Linux); geprüft ist nur der Port im Speicher. Ob `globalShortcut` greift, während Rust im Vollbild läuft, und ob Easy Anti-Cheat daran etwas auszusetzen hat, zeigt erst der Versuch.
  - `Strg+Alt` ist auf deutschen Tastaturen AltGr: Eine Kombination wie `Strg+Alt+Q` nimmt systemweit das `@` weg. Die App warnt allgemein, sperrt solche Kombinationen aber nicht.
  - Abstand und Bremse beruhen auf den öffentlich bekannten Zahlen zum Limit von Rust+, nicht auf einer Messung am Server.
  - Dauer der gesperrten Kiste und die Frequenzen 4768/4765 stammen aus dem Plan und sind nicht im Spiel geprüft; ebenso wenig, ob der RF-Empfänger einmal oder mehrfach auslöst.
  - Spielernähe und Tag/Nacht sind nur mit gestellten Daten geprüft, nicht an einem Server.
  - Wird ein Marker gelöscht und ein neuer bekommt dieselbe ID, zeigte eine alte Regel auf den neuen (die Tabelle vergibt IDs fortlaufend, deshalb unwahrscheinlich).
  - Das Feld für die Uhrzeit zeigt im Testfenster das 12-Stunden-Format des Systems; unter einem deutschen Windows nicht angesehen.
  - Nicht wiederholt: `dist:win`/`dist:linux` und der Rauchtest der gepackten App.
