# Mockups rust-companion

Entwürfe vom 06.12.2026: So soll der Bot in Piscord am Ende aussehen. Die Daten sind erfunden. Jede Datei ist eine eigenständige HTML-Seite und lässt sich direkt im Browser öffnen, hell und dunkel. Die Farbvariablen sind nur Platzhalter. In Piscord gelten die Farbvariablen des Clients.

| Datei | Inhalt |
|---|---|
| [01-piscord-rust-bot.html](01-piscord-rust-bot.html) | Piscord mit den Bot-Kanälen und diesen Elementen: Raid-Alarm-Karte (Team online, getrackte Gegner, Base, Button „Wer ist online?“), Server-Info-Karte (live), Online-Spieler (BM), Smart-Switch-Karte mit Buttons, Push aufs Handy |
| [02-rust-info-ohne-und-mit-bm.html](02-rust-info-ohne-und-mit-bm.html) | Was `#rust-info` ohne und mit BM-Token zeigt. Ohne Token: Server, Team, anonyme Statistik der Sitzungsdauern, Steam-Tracker, Events, Alarme. Mit Token zusätzlich: Online-Spieler mit Namen und Spielzeit, Tracker mit Namen, Namenswechsel, Logins/Logouts, Raid-Alarm mit Kontext |
| [03-steam-tracker-ohne-bm.html](03-steam-tracker-ohne-bm.html) | Tracker ohne BM über die Steam Web API: Namen per SteamID, Status nur bei öffentlichem Profil |
| [04-desktop-app.html](04-desktop-app.html) | Standalone-Desktop-App (Windows, Entwurf vom 08.12.2026, überarbeitet am 10.12.2026; Funktionen und Grenzen in `docs/PLAN.md` Phase 4). Klickbar: Server-Auswahl (gekoppelte Server, „Zuletzt gespielt“ aus dem lokalen Client), Übersicht als ruhiges Raster (Alarm-Banner, vier Kennzahlen, Team, Geräte, Timer, Ereignisse), Karte (Ebenen, eigene Marker anlegen und bearbeiten, Todes-Heatmap, Wipe-Verlauf mit Wegen des Teams, Oil-Rig-Timer, Basen mit Notiz und Türcode), Minimap als eigenes Fenster auf dem zweiten Monitor (dieselben Marker, Ecke, Größe, Deckkraft), Geräte und Kameras (Umschalter, PTZ, Szenen, Zeitpläne, Regel nach Spielernähe), Alarme und Timer (Raid-Zeitleiste, eigene Timer, Oil-Rig-Timer per RF-Empfänger, Sprachausgabe), Session-Statistik, Spieler und Tracker (BM), Einstellungen (globale Hotkeys, Companion-Server, Accounts). Ohne Automaten und Events: Rust+ liefert sie seit August 2026 nicht mehr |
| [05-desktop-uebersicht-varianten.html](05-desktop-uebersicht-varianten.html) | Ansicht „Übersicht“ der Desktop-App in drei ruhigeren Varianten zum Vergleich (Entwurf vom 10.12.2026): A Fokus (eine Spalte), B Karte im Zentrum mit Seitenleiste, C Raster mit vier gleich großen Feldern. **Gewählt 2026-12-10 (Patrick): C**, in Mockup 04 übernommen. A und B bleiben zum Nachschlagen |
| [06-desktop-kaempfe.html](06-desktop-kaempfe.html) | Vorschlag einer Ansicht „Kämpfe“ der Desktop-App aus dem Log des Rust-Clients (Entwurf vom 11.12.2026): Tode mit Gegner aus der Todesmeldung, Treffer und Kills aus `combatlog`, Gegnerliste, Waffen, Trefferzonen. **Freigegeben 2026-12-11 (Patrick), umgesetzt mit RCP-0048** |
| [07-desktop-leitstand.html](07-desktop-leitstand.html) | Vorschlag „Leitstand“ für die Desktop-App (Entwurf vom 14.12.2026), dunkel, eigene Farben statt der Variablen aus Mockup 04: Die Karte ist die App. Statusleiste (Server, Spieler, Spielzeit, Wipe, Upkeep), Karte mit Team, Ebenen (Kontrollkästchen wie in der App, Zeitraum und Wege je Mitglied), Raid-Alarm, getrackten Gegnern und Protokoll, darunter die Leiste der Bereiche, unten der Schnellzugriff mit Schaltern und Timern und eine Fußleiste mit Einstellungen und Version (Upkeep steht in der Statusleiste). Klickbar: Die Bereiche „Geräte & Kameras“, „Kämpfe“ (Pills Tod/Kill/überlebt wie in der App), „Tracker“, „Basen“ und „Statistik“ öffnen sich als Feld neben der Karte (links bleiben Raid-Alarm und Team stehen), „Schließen“ oder Esc führt zurück. Schalter und Filter reagieren nicht. Ohne eigene Ansicht: Server, Alarme & Timer, Minimap, Einstellungen. Die Karte ist ein echtes Rust+-Kartenbild ([07-karte.jpg](07-karte.jpg), Größe 3750, aus dem Datenordner der Desktop-App vom 10.12.2026, auf 1400 px verkleinert und auf Spielwelt plus Rand zugeschnitten); Raster und Marker liegen nach den Regeln aus `shared/mapgeo.ts` darüber, Team, Basen und Gegner sind erfunden. Die Datei braucht das Bild im selben Ordner. **Gewählt 2026-12-14 (Patrick); umgesetzt mit RCP-0063 bis RCP-0068, das Mockup zeigt den gebauten Rahmen. Nicht gebaut: Suche „Strg K“, Live-Bild der Kamera in der rechten Spalte** |

## Hinweise für die Umsetzung

- Die Mockups zeigen das Ziel, nicht die genaue Gestaltung. Verbindlich sind die Specs in `docs/specs`. Weicht eine Spec vom Mockup ab, gilt die Spec.
- **Karten, Live-Bearbeitung und Buttons gibt es in Piscord noch nicht.** Bis dahin gibt der Bot dieselben Inhalte als Text aus. Text und Erwähnungen gehen schon heute, ebenso das Bearbeiten eigener Nachrichten. Ein Bearbeiten zeigt dann aber „(bearbeitet)“.
- Piscord bleibt generisch: Rust-spezifische Darstellung gehört nicht ins Piscord-Repo, sondern in rust-companion.
- Entscheidungen, die vom Mockup abweichen:
  - **2026-12-07:** Login, Logout und Namenswechsel meldet der Bot als Nachricht nur für getrackte Spieler. Die Liste „Logins und Logouts“ aller Spieler in Mockup 02 ist damit keine Nachrichtenfolge.
  - **2026-12-07:** Zwei Smart Alarms gelten als derselbe Alarm, wenn sie auf demselben Server laufen und denselben Namen tragen (Facepunch liefert keine Geräte-ID).

## Was jedes Element braucht

Spalte „Piscord“: Spec im Piscord-Repo (`~/projects/private/piscord`, über `/plan` und `/ship`), siehe Phase 1 in `docs/PLAN.md`. Spalte „rust-companion“: Spec hier.

| Element | Piscord | rust-companion | Stand |
|---|---|---|---|
| Raid-Alarm mit Erwähnung, verpasste Alarme | – | RCP-0005 | erledigt (Text) |
| Push aufs Handy | Web Push (gibt es) | RCP-0007, Installation auf piscord-prod (https) | RCP-0007 gemergt, Release offen |
| Raid-Alarm als Karte, Farbe nach Dringlichkeit | Karten (Embeds) | Alarm auf Karten umstellen | offen |
| Push an alle im Alarm-Kanal, auch ohne Erwähnung | Alarm-Priorität | `priority: 'alarm'` nutzen | offen |
| „Getrackte Gegner online“ im Alarm | – | BM-Modul (Grundlage + Tracker), danach Raid-Alarm mit Gegnern | wird geplant |
| Online-Spieler mit Namen und Spielzeit | – (Text) / Karten | BM-Modul | wird geplant |
| Tracker, Login/Logout und Namenswechsel getrackter Spieler | – | BM-Modul | wird geplant |
| Server-Info-Karte, live aktualisiert | Karten, Bearbeiten ohne „(bearbeitet)“ | Info-Kanal (Rust+ `getInfo` + A2S) | offen |
| Team (online, Leader, Tode) | Karten | Team-Kanal / Aktivitätslog | offen |
| Events (Cargo, Heli, Oil Rig) | Karten | Events-Kanal (Diff der Karten-Marker) | offen |
| Smart-Switch-Karte mit Buttons | Karten, Buttons und Interaktionen | Geräte | offen |
| Button „Wer ist online?“ | Buttons und Interaktionen | BM-Modul + Buttons | offen |
| Anonyme Statistik der Sitzungsdauern (ohne BM) | – | Info-Kanal (A2S) | offen |
| Steam-Tracker ohne BM (Mockup 03) | – | eigene Spec (Steam Web API, Key nötig) | Phase 3 |
