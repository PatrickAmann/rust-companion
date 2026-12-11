# Plan – rust-companion

Ziel: ein Rust+-Companion-Bot wie RustPlusPlus, aber für Piscord statt Discord. Er verbindet einen oder mehrere Rust+-Accounts mit einem Piscord-Server und bringt Team-Infos, Events, Smart Devices und Serverdaten in Piscord-Kanäle.

Stand: 2026-12-06 – Projekt angelegt, Datenquellen geprüft (`docs/RESEARCH-datenquellen.md`), Kopplung entworfen. Noch kein Code.

## Leitentscheidungen (vorgeschlagen, offen)

- **Generisch, keine Serverplugins** (Patrick): Alles muss auf möglichst jedem Vanilla-Server mit aktiviertem Rust+ laufen. Keine Funktion setzt Oxide/uMod-Plugins, RCON oder Absprachen mit Serverbetreibern voraus.
- **BM-Modul im MVP, aber abschaltbar.** Ohne Token läuft der Rest weiter (Rust+, A2S, optional Steam Web API). BM braucht einen eigenen Token des Betreibers. Es ist die einzige Quelle für echte Online-Namen mit Spielzeit auf Servern mit `censorplayerlist` (z. B. RustForNoobs).
- **BM nur über die offizielle API**, nie die Website automatisiert abfragen (Bezahlschranke, Nutzungsbedingungen, Cloudflare).
- **Stack wie Piscord:** Node 22 + TypeScript, pnpm, SQLite (WAL) + Drizzle, zod.
- **Betrieb (Patrick, 2026-12-06):** eigener Dienst, der sich wie ein Client bei Piscord anmeldet; zuerst als systemd-Dienst auf dem Piscord-Host (z. B. `rust-companion@<instanz>` neben `piscord@<instanz>`, Verbindung über localhost), später zusätzlich als Docker-Container. Nur ausgehende Verbindungen (Piscord, Facepunch-Relay, Google MCS 5228, A2S/UDP, BM/Steam HTTPS), Datenordner mit SQLite. `@piscord/bot` kommt in beiden Fällen als Tarball (`piscord-bot-<Version>.tgz`). Änderungen an `piscord-prod` nur nach Patricks OK, Tests auf `piscord-test`. **Geändert 2026-12-09 (Patrick):** rust-companion muss auch ohne Piscord laufen; Piscord ist nur ein zusätzlicher Kanal, um Infos zu verteilen (`ChatPort` optional). Für den Companion-Server ist ein eingehender Port hinter einem Reverse-Proxy erlaubt (Phase 4).
- **Eigener Code, nicht RustPlusPlus kopieren:** RustPlusPlus steht unter GPL-3.0. Übernehmen wir Code, wird unser Projekt GPL. Protokoll-Wissen (Rust+-Protobuf, Relay) und statische Item-Daten sind nutzbar; Lizenz der Item-Daten (RustLabs-Scrape) vorher klären.
- **Bot-Logik getrennt von der Chat-Plattform:** Adapter-Schicht `ChatAdapter` (Kanäle, Nachrichten, Embeds, Buttons, Slash-Befehle). Erst Piscord, später ggf. weitere.

## Kopplung Piscord-Nutzer ↔ Rust-Charakter (Entwurf)

Rust+ koppelt nicht den Charakter, sondern den **Steam-Account**. Drei Stufen:

1. **Account-Kopplung (einmalig, alle ~14 Tage erneuern):** Steam-Login bei Facepunch (`companion-rust.facepunch.com/login`) liefert den Rust+-Auth-Token (enthält SteamID und Ablauf, ca. 14 Tage gültig). Der Bot registriert damit einen eigenen Push-Empfänger (FCM/Expo) bei Facepunch und bekommt ab dann dieselben Pushes wie die Rust+-App. Die SteamID aus dem Token verknüpft der Bot mit dem Piscord-Nutzer.
   - RustPlusPlus braucht dafür eine Browser-Erweiterung oder eine eigene .exe. **Seit dem Spike (2026-12-06) geht es ohne:** `companion-rust.facepunch.com/login-direct?returnUrl=<Pfad auf app.playrust.com>` → Steam → Rücksprung mit `#code=…` → `POST /login/exchange { code }` liefert SteamID und Token. Facepunch erlaubt als Rücksprung nur `app.playrust.com`, dort aber jeden Pfad. Der Piscord-Desktop-Client fängt die Umleitung im Login-Fenster ab; in der PWA reicht Kopieren und Einfügen der Adresse.
   - Ablauf vor Fristende im Client erinnern („Rust+-Kopplung läuft in 2 Tagen ab“).
2. **Server-Kopplung (pro Server, übersteht Wipes):** im Spiel ESC → Rust+ → „Pair with server“. Facepunch schickt die Pairing-Push an alle registrierten Empfänger, also auch an den Bot. Er speichert `relayServerId`, `playerToken`, Servername und verbindet sich über das Relay.
3. **Geräte-Kopplung:** im Spiel Smart Switch/Alarm/Storage Monitor anschauen, E halten → „Pair“. Der Bot legt Eintrag und Buttons im Kanal an.

**Haupt-Account und weitere Accounts (Prinzip aus RustPlusPlus „Hoster/Lite“):**

- Pro Piscord-Server gibt es einen **Haupt-Account** (der erste gekoppelte, umstellbar). Für ihn läuft der volle Push-Empfang (Server- und Geräte-Pairing, Alarme, Tod, Team-Login), und über seinen Spieler-Token verbindet sich der Bot mit dem Rust-Server.
- **Weitere Accounts** aus dem Team koppeln ebenso. Für sie wertet der Bot Server-/Geräte-Pairing und Tod aus und merkt sich ihren Spieler-Token pro Server. Damit kann er die Teamführung übergeben (`leader`: nur der aktuelle Leader darf das, also nutzt der Bot kurz dessen Token) und ihre eigenen Alarme melden. In der Teamliste sind gekoppelte Mitglieder markiert.
- Ein Alarm, den irgendein gekoppelter Account empfängt, geht an das ganze Team in Piscord. Es reicht also, wenn einer die Alarme koppelt.

**Vergleich mit RustPlusPlus:**

| | RustPlusPlus | rust-companion |
|---|---|---|
| Token holen | separate .exe oder Browser-Erweiterung | im Piscord-Desktop-Client eingebaut |
| Push-Registrierung | macht das Hilfsprogramm; der Bot lauscht nur mit Android-ID + Security-Token | macht der Bot selbst mit dem Rust+-Token |
| Übergabe an den Bot | langen Slash-Befehl kopieren und einfügen | automatisch per Klick |
| Sicherheit | Push-Zugangsdaten stehen im Klartext im Chat-Befehl | Übergabe direkt Client → Bot, nie im Chat; Ablage im Bot verschlüsselt |
| Ablauf nach ~14 Tagen | nur eine Prüfseite im Web | Erinnerung im Client, Erneuerung per Klick |
| Zuordnung Chat-Nutzer ↔ SteamID | wer den Befehl abschickt | Piscord-Nutzer, der koppelt; SteamID aus dem Token |

Im Spike bestätigt (2026-12-06): Die Rust+-App auf dem Handy bekommt weiter alle Pushes; der Bot ist ein zusätzlicher Empfänger. Teamchat-Nachrichten des Bots erscheinen unter dem Namen des gekoppelten Spielers → beim Spiegeln aus Piscord den Absender voranstellen.

## Phasen

### Phase 0 – Spikes (vor jeder Architektur)

1. **Rust+-Kopplung über das Relay:** FCM-Registrierung, Pairing-Notification empfangen, Verbindung zu `wss://companion-rust.facepunch.com/socket/<id>`, `getInfo`, `getTeamInfo`, `getMapMarkers`, Teamchat senden. Mit eigenem Steam-Account. **Erledigt 2026-12-06** (`spikes/rustplus/README.md`): Login per Einmal-Code ohne Erweiterung, Push, Pairing, Relay, Info/Zeit/Team/Marker/Geräte funktionieren; Facepunchs Benachrichtigungsverlauf liefert verpasste Alarme und bestehende Kopplungen. Teamchat senden und Handy-App parallel ebenfalls bestätigt.
2. **Steam Web API messen:** GetPlayerSummaries für 20–50 SteamIDs → wie verlässlich sind `gameid` und `gameserverip` bei Rust? Entscheidet, ob Tracker ohne BM sinnvoll sind.
3. **Serverauflösung:** GetServerList (`name_match`), Query-Port ermitteln.

### Phase 1 – Piscord Bot-API (im Piscord-Repo, eigene Specs) – Punkte 1 (PSC-0013) und Paket (PSC-0014) erledigt 2026-12-06

Piscord hat heute keine Bot-Schnittstelle. Die Erweiterung bleibt **generisch** (nichts Rust-Spezifisches in Piscord) und nutzt, was es schon gibt: Ed25519-Identitäten, das WS-Protokoll, Uploads, Erwähnungen, Web Push, private Kanäle.

**Grundidee: Ein Bot ist eine Identität wie jede andere.** Er meldet sich mit eigenem Ed25519-Schlüssel über `/ws` an (hello → challenge → auth) und spricht dasselbe Protokoll wie der Client. Kein REST, kein zweites Auth-Verfahren. Neu ist nur, dass der Server die Identität als Bot kennt und Bots ein paar zusätzliche Nachrichtenarten senden dürfen. Dazu ein kleines Node-Paket `@piscord/bot` (im Piscord-Monorepo, auf `packages/shared` aufbauend): Verbindung halten, Schlüssel laden, typisierte Anfragen und Ereignisse.

Vorgeschlagener Spec-Schnitt (Reihenfolge = Umsetzungsreihenfolge; IDs vergibt `/plan` im Piscord-Repo):

1. **Bot-Identitäten** (Piscord `PSC-0013`, umgesetzt 2026-12-06; Node-Paket `@piscord/bot` als `PSC-0014`, ready): Admin legt unter Einstellungen → Bots einen Bot an (Name, Avatar) und bekommt einen einmaligen Bot-Schlüssel bzw. eine Bot-Einladung; CLI `bot add|list|remove`. `MemberDto.bot`, Abzeichen „BOT“, eigener Abschnitt in der Mitgliederliste, kein Sprachchat, keine Push-Abos. Rechte über die normale Rolle (User reicht, siehe Kanäle unten), Zugang zu privaten Kanälen über die bestehenden Zugangslisten.
2. **Karten (Embeds) und Live-Bearbeitung:** `MessageDto.cards[]` mit Titel, Text (Markdown), Feldern (Name/Wert, nebeneinander), Bild/Vorschaubild (Upload-ID), Fußzeile, Zeitstempel und einer **Tonfarbe** (`neutral|info|success|warning|danger`, im Client auf die Farbvariablen abgebildet, keine freien Hex-Werte). Nur Bots dürfen Karten senden. Bots bearbeiten eigene Nachrichten ohne „(bearbeitet)“-Hinweis, damit Info-Karten (Server, Team, Geräte) live aktualisiert werden können; eigenes, höheres Ratelimit fürs Bearbeiten.
3. **Alarm-Nachrichten:** `message.send { priority: 'alarm' }` (nur Bots). Push an alle, die den Kanal sehen und ihn nicht stumm geschaltet haben, unabhängig von Erwähnungen; Web Push mit `Urgency: high`, eigener Alarmton und Desktop-Benachrichtigung, die bleibt, bis man sie wegklickt. Neue Pref je Server: „Alarme auch bei Nicht stören“ (Standard aus, Patrick entscheidet).
4. **Buttons und Interaktionen:** `MessageDto.components` (Reihen mit Buttons: ID, Beschriftung, Stil, Icon, gesperrt). Klick → `interaction.press { messageId, buttonId }`; der Server prüft Sicht auf den Kanal und reicht `interaction.created { id, user, channelId, messageId, buttonId }` an die Verbindung des Bots. Antwort `interaction.respond { id, text?, ephemeral? }` (kurze Rückmeldung nur für den Klickenden) oder Bearbeiten der Karte.
5. **Konto-Verknüpfung über ein Login-Fenster (nur Desktop):** Der Bot bittet einen Nutzer um eine Verknüpfung (`link.request { url, capture }`). Der Client zeigt „Bot X möchte dein Konto bei companion-rust.facepunch.com verknüpfen“ und öffnet nach Bestätigung ein eigenes Electron-Fenster (ohne Node, eigene Session). Er fängt das Ergebnis ab (Weiterleitung auf ein Präfix oder eine `postMessage` der Seite) und gibt es nur an diesen Bot (`link.result`). Generisch für jeden Bot; für Rust+ nötig, weil Facepunch nach dem Steam-Login nur an die App zurückgibt (genaue Fangmethode im Spike klären).
6. **Befehle (Slash):** Bot meldet Befehle an (`bot.commands.set`), der Composer schlägt sie nach `/` vor, Aufruf als `interaction.created { type: 'command', name, options }`. Bis dahin reichen Textbefehle mit `!` im Bot-Kanal (keine Piscord-Änderung nötig).
7. **Optional: Kanal-Kategorien.** Piscord hat heute eine flache Kanalliste. Der Bot kommt mit 5 Kanälen aus (siehe unten); Kategorien erst, wenn es mehrere Bots oder Server gibt.

Kanäle des Bots (statt der 13 von RustPlusPlus):

| Kanal | Inhalt |
|---|---|
| `#rust-info` | Live-Karten: Server (Pop, Queue, Wipe, Uhrzeit), Team (online/offline/tot), Spielerliste (BM) |
| `#rust-alarme` | Raid-Alarme (Priorität `alarm`), Tod, Gegner online |
| `#rust-events` | Cargo, Heli, Chinook, Oil Rig, Vending, Login/Logout getrackter Spieler |
| `#rust-geräte` | eine Karte je Smart Switch/Alarm/Storage Monitor mit Buttons |
| `#rust-team` | Brücke zum Teamchat im Spiel (beide Richtungen), `!`-Befehle |

Alle als privater Kanal fürs Team (bestehende Zugangslisten).

**Kanäle weist ein Admin zu (Patrick, 2026-12-06, Variante B):** Der Bot legt keine Kanäle an und bekommt dafür kein Recht. Ein Admin legt die Kanäle an, nimmt den Bot in ihre Zugangsliste auf und ordnet jeden Kanal per Befehl im Kanal zu (z. B. `!rust setup alarme`); hilfsweise erkennt der Bot seine Kanäle am Namen (`rust-info`, `rust-alarme`, …). Der Bot meldet fehlende Zuordnungen im ersten Kanal, den er sieht. Später möglich: ein Button „Fehlende Kanäle anlegen?“, den ein Admin bestätigt (mit Punkt 4).

### Phase 2 – Bot-Kern (MVP)

- Account-Verwaltung (Rust+-Credentials, Pairing), Server-Liste
- Info-Kanal (Rust+ `getInfo` + A2S), Events-Kanal (Map-Marker-Diff), Team-Kanal (online/offline/Tod), Teamchat-Brücke
- Smart Switches/Alarme/Storage Monitors mit Buttons
- **Team-Aktivitätslog** (`#rust-team` bzw. eigener Verlauf): Tod mit Zeit und Planquadrat (letzte Position aus `getTeamInfo`/`teamChanged`), Killer mit Name und SteamID für gekoppelte Accounts (Tod-Push), Respawn, online/offline mit Sitzungsdauer, Namenswechsel, Leader-Wechsel, Beitritt/Austritt, Teamchat, Gerätewechsel. Nach einem Neustart Lücken aus Facepunchs Verlauf füllen (nur Pushes der gekoppelten Accounts).
- **Raid-Alarm aufs Handy** (Patrick: Pflicht): Smart-Alarm-Push (FCM) und `entityChanged` → Piscord-Nachricht mit Erwähnung → Web Push der Piscord-PWA. Kontext anhängen: welches Alarm-Gerät, wer aus dem Team online ist, welche getrackten Gegner online sind (BM). Rust+ selbst meldet keine zerstörten Türen oder Wände; die Auslösung kommt aus der Elektrik in der Base (Seismic Sensor bzw. HBHF-Sensor → Smart Alarm).
- **BM-Modul** (Patrick: Pflicht, „das A und O“): Online-Spielerliste mit echten Namen und Spielzeit, Login/Logout, Namenswechsel, Tracker. Eigener API-Token (Basic-Abo), nur offizielle API.
- Befehle im Spiel und in Piscord: `pop`, `time`, `wipe`, `events`, `team`, `market`, `players`

### Phase 3 – Ausbau

- Tracker über Steam Web API als Ergänzung/Fallback zu BM (falls Phase 0.2 trägt), Server-Änderungslog über A2S
- Item-Befehle (craft, recycle, decay, upkeep, stack, research)
- Karte mit Markern als Bild

### Phase 4 – Desktop-App für Windows (Idee 2026-12-08, Grundentscheidungen 2026-12-09)

Zielbild: `docs/mockups/04-desktop-app.html`. Die App **ergänzt** den Bot und ersetzt ihn nicht. Der Bot läuft rund um die Uhr, ist für das ganze Team da und bringt Alarme per Piscord aufs Handy. Die App läuft nur, solange der PC an ist. Ihre Stärken sind Interaktivität, Echtzeit und lokale Daten.

**Funktionen (Entwurf, Reihenfolge = Vorschlag):**

1. **Server-Auswahl:** alle per Rust+ gekoppelten Server als Kacheln (Spieler, Queue, Wipe, Kartengröße, Team online, Ping, zuletzt gespielt). Ein Klick macht den Server zum aktiven Server. Dazu ein Hinweis vor Ablauf der Rust+-Kopplung mit Erneuern per Klick (Steam-Login im App-Fenster wie Phase 1, Punkt 5).
2. **Übersicht des aktiven Servers:** Info, Team, Ereignisse, Spielerkurve, Events, Schnellschalter, letzter Raid-Alarm mit Kontext. Inhaltlich wie die Karten des Bots.
3. **Interaktive Karte:** Rust+-Kartenbild mit Raster (`gridLabel`), Monumenten, Team live, Events samt Routen, Automaten, ein- und ausschaltbaren Ebenen und Verlauf zum Zurückspulen. Dazu **eigene Marker und Zonen** (Name, Notiz, Farbe, „nur ich“ oder „Team“) und eine **Automaten-Suche** über `AppMarker.sellOrders` mit Preisverlauf und Benachrichtigung, wenn ein Artikel neu im Angebot ist.
4. **Geräte und Kameras:** Schalter, **Szenen** (mehrere Schalter auf einmal), **Zeitpläne** (z. B. nach Tag und Nacht im Spiel) und **Regeln** (z. B. bei Raid-Alarm Turrets an). Storage Monitor mit Inhalt und Upkeep-Verlauf (`protectionExpiry`), Warnung bei wenig Upkeep. **CCTV und PTZ live** über `cameraSubscribe`/`cameraRays`/`cameraInput`: Das Bild wird aus Strahlen berechnet, das geht nur in einer eigenen Oberfläche, nicht im Chat.
5. **Spieler und Tracker** (nur mit BM-Modul): Gruppen, Spielzeit je Woche, Online-Zeiten als Wochentag × Uhrzeit.
6. **Lokale Benachrichtigungen:** Windows-Benachrichtigung mit Ton, auch ohne offenes Piscord.
7. **Minimap als eigenes Fenster** (Patrick, 2026-12-10): normales Fenster, z. B. auf dem zweiten Monitor; merkt sich Monitor, Position, Größe, Deckkraft und Ebenen. Gleiche Karte wie Punkt 3, also auch dort eigene Marker und Zonen anlegen, beschriften und bearbeiten. Nicht dauerhaft über dem Vollbild-Spiel (siehe Grenze unten).
8. **Session-Statistik** (Patrick, 2026-12-10): je Teammitglied und Wipe Online-Zeit, zurückgelegte Strecke, Zeit ohne Bewegung (AFK), Tode, Überlebenszeit; alles aus `getTeamInfo` (Position, `isOnline`, `isAlive`, `spawnTime`, `deathTime`). Im Companion-Server für das ganze Team, in der App allein nur, solange sie läuft.

9. **Weitere Ideen** (Patrick, 2026-12-10, alle aufgenommen):
   - **Oil-Rig-Timer:** RF-Empfänger im Spiel (4768 Large, 4765 Small) an einen Smart Alarm; dessen Auslösung startet den Kisten-Countdown mit Warnungen (z. B. 10 und 5 min). Nur Timer aus der eigenen Auslösung, keine vermutete Kistenposition.
   - **Todes-Heatmap und Wipe-Verlauf:** Todesorte und Wege des Teams als Kartenebene mit Zeitregler.
   - **Geräte-Regeln nach Spielernähe:** z. B. Licht und Turrets an, wenn niemand vom Team näher als 100 m an einem Gerät ist (Position des Geräts aus der Kopplung, ungefähr).
   - **Globale Hotkeys:** Taste schaltet eine Szene, auch mit Rust im Vordergrund; nur Tastendruck an die App, keine Eingabe ins Spiel. Rate-Limit von Rust+ beachten.
   - **Eigene Timer:** per Klick oder `!timer <name> <min>` im Teamchat, mit Ansage im Teamchat und Windows-Benachrichtigung.
   - **Raid-Zeitleiste:** jede Alarm-Auslösung mit Uhrzeit, wer vom Team online war, Upkeep-Stand davor und danach.
   - **Sprachausgabe bei Alarm:** Windows-Sprachausgabe, z. B. „Raid-Alarm Hauptbase“.
   - **Wipe-Countdown und Notizen je Basis:** Countdown bis zum Wipe; Notizen und Türcodes je Basis, mit dem Team geteilt. Türcodes sind Geheimnisse: nur in der Datenbank, nie im Log.

**Kameras** (Punkt 4) bleiben fest vorgesehen (Patrick, 2026-12-10), dazu eine Kameraliste mit Umschalter und letztem Vorschaubild je Kamera.

**Weggefallen bei Rust+ (August 2026, Facepunch):** Rust+ liefert keine Marker mehr für Automaten und Events (Cargo, Patrol Heli, Travelling Vendor; laut Berichten auch Chinook und Oil-Rig-Kisten). Automaten-Suche, Event-Ebenen und -Routen aus Punkt 3 entfallen damit, ebenso trifft es den Events-Kanal des Bots (RCP-0014, RCP-0022; am laufenden Bot prüfen). Quellen: Facepunch-Commit `rust_reboot/main#159958`, `KarlisKocins/homeassistant-addon-rustplusplus#48`.

**Ideengeber rustplus-desktop** (`Pronwan/rustplus-desktop`, geprüft 2026-12-10): C#/WPF, GPL-3.0, Teile privat (Anmeldung, 3D-MapParser, HD-Kameras). Wir übernehmen nur Ideen, keinen Code. Auf Facepunchs Wunsch dort entfernt (2026-10): Event-Erkennung über den Spielton, geteilte Event-Meldungen, Verfolgen von Spielern außerhalb des Teams, vermutete Oil-Rig-Kisten, Minimap dauerhaft über dem Spiel.

**Lokale Daten des Rust-Clients** (geprüft 2026-12-08 auf Patricks Rechner, nur lesen):

| Datei | Inhalt | Nutzen |
|---|---|---|
| `%USERPROFILE%\AppData\LocalLow\Facepunch Studios LTD\Rust\menu_data.json` | `SavedServers`: Name, IP, Port, `LastConnected` | „Zuletzt gespielt“ mit Servernamen |
| `<Rust>\cfg\favorites.cfg` (JSON) | `FavoriteServers` und `HistoryServers` mit Adresse, Hostname, Zeitstempel | Favoriten und Verlauf |
| `<Rust>\client.serverlist.1.db` (SQLite, WAL) | Tabelle `ping`: `min_ping` je Server (rund 20 000 Einträge) | Ping im Dashboard ohne eigene Messung |
| `<Rust>\output_log.txt` | Bei jedem Spielstart neu: SteamID und Name, `Connecting: <ip>:<port>`, `[CrashSessionMarker]` (JSON mit `serverAddress`), Karten-URL, Ladezeiten | Optional: aktuellen Server automatisch erkennen |

**Verworfen (Patrick, 2026-12-08):** Auswertung des Kampf-Logs aus `output_log.txt`. Es steht nur nach manueller Eingabe von `combatlog` in der Konsole im Log und ist damit unbrauchbar. Disconnect, Tod und Chat waren im geprüften Log nicht zu sehen.

**Grenze Easy Anti-Cheat:** Die App liest nur Dateien und spricht Rust+, A2S, Battlemetrics und Steam an. Kein Speicherlesen, kein Mitschneiden von Paketen, kein ins Spiel eingeblendetes Overlay, keine automatisierten Eingaben. Ein normales Fenster im Vordergrund oder auf dem zweiten Monitor ist erlaubt.

**Entschieden (Patrick, 2026-12-09):**

- **Zeitpunkt:** jetzt, parallel zum Ausbau des Bots.
- **Architektur C (Hybrid):** Die App koppelt selbst bei Rust+ (eigener Push-Empfänger, eigene Relay-Verbindung; mehrere Empfänger je Account gehen, Spike 2026-12-06) und verbindet sich für Karte, Kameras und Geräte direkt über das Relay. Geteiltes (Team-Marker, Tracker, Alarmverlauf) gleicht sie optional mit einem Companion-Server ab. Ohne Server läuft sie eigenständig. Verworfen: A (nur eigenständig, keine geteilten Marker) und B (nur Oberfläche des Servers, ohne Server leer).
- **Piscord ist optional (2026-12-09):** rust-companion läuft ohne Piscord. Zwei Betriebsarten mit demselben Kern: (1) **Desktop-App** mit eingebettetem Kern (im Electron-Hauptprozess), für sich allein; (2) **Companion-Server** fürs Team, der heutige Bot, Piscord darin nur ein zusätzlicher Ausgabekanal (`ChatPort` optional, `RC_PISCORD_URL` nicht mehr Pflicht). Beide können zusätzlich nach Piscord melden.
- **Weg App ↔ Server: eigene API des Companion-Servers** (HTTPS/WSS hinter einem Reverse-Proxy auf dem Host, Anmeldung der Apps mit eigenem Token). Verworfen: Abgleich über Piscord (Gerätekopplung plus neue Piscord-Funktion) und versteckte Befehle per DM, weil beides Piscord voraussetzt.
- **Team-Marker liegen im Companion-Server** (seine SQLite). Verworfen: Ablage in Piscord.
- **Stack: Electron, portabel (geändert 2026-12-10, Patrick).** Wie der Piscord-Client: `electron-vite`, React, `electron-builder` als ZIP ohne Installation und ohne Adminrechte (rund 155 MB, entpackt rund 370 MB), Daten neben der Exe. Der gemeinsame TS-Kern (Rust+, Battlemetrics, A2S, Datenhaltung) läuft direkt im Hauptprozess, die Oberfläche im Renderer (Karte mit Leaflet, `CRS.Simple`). Kein automatisches Update; die App weist auf ein neues GitHub-Release hin. Verworfen: Tauri mit Node-Sidecar (Entscheidung vom 2026-12-09; der Sidecar bringt selbst rund 80 MB Node mit, der Größenvorteil entfällt, dazu offene Fragen bei Sidecar-Bau und Login-Fenster) und Tauri mit Kern in Rust (zweiter Kern neben dem TS-Kern des Bots, Push-Empfang in Rust ungeklärt).
- **Monorepo hier:** pnpm-Workspace mit `packages/core` (heutiger Kern aus `src/`, über Ports getrennt: `ChatPort`, `ServerLink`, Battlemetrics-Port), `apps/bot` und `apps/desktop`. Erster Schritt war das Herauslösen des Kerns, ohne Verhaltensänderung am Bot (erledigt 2026-12-10, RCP-0027). `apps/desktop` gibt es als Gerüst seit RCP-0028 (Fenster, Ansicht „Server“ aus der Datenbank; das ZIP ist unter Windows 11 einmal gestartet und geprüft).
- **Aktiven Server automatisch erkennen, abschaltbar:** über `Connecting: <ip>:<port>` bzw. `serverAddress` in `output_log.txt`, zugeordnet zu den gekoppelten Servern.
- **Nur Windows.** Gebaut in GitHub Actions auf einem Windows-Runner.

**Neu offen durch diese Entscheidungen:**

1. ~~Anmeldung der App am Companion-Server~~ entschieden 2026-12-09/10 (Patrick):
   - **Keine Rollen:** Wer Zugang hat, hat volle Rechte. Am Companion-Server gibt es keine Unterscheidung nach Admin, Moderator oder Mitglied. Die Rechte bei Piscord-Befehlen (Admins/Moderatoren für `!rust setup`, Geräte umbenennen/entfernen) bleiben vorerst wie heute.
   - **Identität per Steam-Login:** offizielles OpenID („Sign in through Steam“); den Rücksprung nimmt der Server selbst über HTTPS entgegen und prüft ihn bei Steam (`check_authentication`). Ergebnis ist die SteamID. Der Rust+-Token verlässt die App nicht. Verworfen: der Rust+-Token als Ausweis (Geheimnis mit vollem Account-Zugriff, nicht sauber prüfbar).
   - **Zugang = Team im Spiel:** Wer im Team des aktiven Servers ist (`getTeamInfo` des Haupt-Accounts), bekommt Zugang. Wer das Team verlässt, verliert ihn; seine Geräte-Tokens werden gesperrt.
   - **Einrichtungscode:** Beim ersten Start (noch kein Rust+-Account, also keine Teamliste) zeigt der Server einen Einmal-Code im Log bzw. per CLI. Wer ihn in der App eingibt, bekommt Zugang und koppelt den ersten Rust+-Account.
   - **Geräte-Token bis Widerruf:** je App ein Token, gültig bis zum Widerruf oder bis zum Team-Austritt. Der Server führt eine Geräteliste; jeder mit Zugang kann Geräte widerrufen.
   - Noch offen: Zugang für Leute außerhalb des Teams (z. B. Einladungscode). Vorerst nicht vorgesehen.
2. ~~Sidecar bauen~~ entfällt mit Electron. ~~`better-sqlite3` in Electron~~ geklärt 2026-12-10 (RCP-0028): Version 13 bringt N-API-Binärdateien für alle Plattformen mit und lädt in Electron ohne Neubau.
3. **Kopplung in der App:** umgesetzt mit RCP-0029 (2026-12-10, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt): eigenes Electron-Fenster für den Steam-Login (ohne Node, Sitzung nur im Speicher), Rücksprung ausgelesen, Push-Empfang, Server-Auswahl, Stand der Verbindung. Der echte Login ist noch nicht von Hand geprüft. Berichtigung: Der Piscord-Client hat kein solches Login-Fenster (dort nur geplant, Phase 1, Punkt 5); das Argument aus der Stack-Entscheidung stimmte in diesem Punkt nicht. Zur Bestätigung durch Patrick (Details in der Spec): Kontologik doppelt in Bot und App, Geheimnisse unverschlüsselt neben der Exe, Steam-Sitzung wird nicht gemerkt, Probemodus `RC_DESKTOP_FAKE=1`.
   - **Stand Geräte (RCP-0031, 2026-12-10, ohne Rückfrage, nicht gemergt):** Ansicht „Geräte & Kameras“ mit Zustand (Smart Switch, Smart Alarm, Storage Monitor samt Upkeep des TC), Schalten, Umbenennen, Entfernen; Schnellschalter in der Übersicht. Offen aus Punkt 4 der Funktionen: Upkeep-Verlauf (Kameras kamen mit RCP-0036, Szenen, Zeitpläne und Regeln mit RCP-0042, Namen der Gegenstände mit RCP-0044).
   - **Stand Alarme, Timer, Ereignisse (RCP-0032, 2026-12-10, ohne Rückfrage, nicht gemergt):** dauerhaftes Ereignisprotokoll je Server (Alarme, Team, Geräte, Verbindung, Timer), Raid-Zeitleiste mit „Team online“, Benachrichtigungen des Systems und Sprachausgabe (einstellbar), eigene Timer (auch `!timer` im Teamchat, standardmäßig aus), Wipe-Countdown aus eingetragenem Zeitpunkt; Ansicht „Alarme & Timer“ und die Felder „Timer“/„Ereignisse“ der Übersicht. Zur Bestätigung durch Patrick (Details in der Spec): Protokoll und Timer als Tabellen im Schema des Kerns, Teamchat-Befehle standardmäßig aus, Abfragen im Hintergrund auch ohne offene Ansicht, Regel zum Zusammenfassen von Push und Broadcast. Offen: Benachrichtigungen und Sprachausgabe unter Windows von Hand prüfen; Regeln, Oil-Rig-Timer, Upkeep vor/nach dem Alarm, getrackte Gegner in der Zeitleiste.
   - **Stand Karte (RCP-0033, 2026-12-10, ohne Rückfrage, nicht gemergt):** Ansicht „Karte“ mit dem Rust+-Kartenbild (je Server und Wipe einmal geladen, im Datenordner gemerkt), Raster wie `gridLabel`, Monumenten, Team live, Todesorten (seit RCP-0035 aus `stats_deaths`, davor aus dem Ereignisprotokoll), den Markern, die Rust+ noch liefert, und eigenen Markern und Zonen (Kreis, Rechteck) je Server und Wipe; verschieben, zoomen, messen. Zur Bestätigung durch Patrick (Details in der Spec): eigene Kartenlösung statt Leaflet (keine neue Abhängigkeit), Tabelle `map_items` im Schema des Kerns, Wipe-Kennung aus Seed, Kartengröße und Wipe-Zeitpunkt, eigene Tabelle der Monument-Namen, „Team“-Sichtbarkeit nur im Datenmodell. Offen: am echten Server prüfen, was `getMapMarkers` noch liefert, ob die Monument-Tokens stimmen und ob `wipeTime` über Server-Neustarts gleich bleibt; Verlauf, Wege und Heatmap kommen mit der Session-Statistik.
   - **Stand Minimap (RCP-0034, 2026-12-10, ohne Rückfrage, nicht gemergt):** zweites, normales Fenster mit derselben Karte; merkt sich Lage (Monitor), Größe, Deckkraft (40 bis 100 %), Ebenen, Ausschnitt und „Mitlaufen“, öffnet beim Start wieder und kommt bei abgezogenem Monitor auf den Hauptbildschirm zurück. Ein Test im Quelltext schließt aus, dass ein Fenster oben gehalten, durchklickbar, durchsichtig oder rahmenlos wird. Zur Bestätigung durch Patrick: Systemrahmen statt eigener Titelleiste, Schließen des Hauptfensters beendet die App samt Minimap, eigene Ebenen der Minimap. Offen: unter Windows von Hand prüfen (Deckkraft, zwei Monitore, Rust im Vollbild); Tastenkürzel zum Zeigen/Verstecken.
   - **Stand Session-Statistik (RCP-0035, 2026-12-10, ohne Rückfrage, nicht gemergt):** Ansicht „Session-Statistik“ (je Teammitglied und Wipe Online-Zeit, Strecke, AFK-Anteil, Tode, Überlebenszeit; Zeitraum Wipe/heute/24 h, frühere Wipes, Grafik „Online über die Zeit“, Zurücksetzen) aus den Team-Ständen der Übersicht, ohne eigene Abfrage und nur, solange die App läuft (mit „erfasst seit“ und Abdeckung); auf Karte und Minimap die Ebenen „Wege“ (je Mitglied, Zeitraum 1 h/6 h/24 h/Wipe) und „Todesorte & Heatmap“. Zur Bestätigung durch Patrick (Details in der Spec): fünf Tabellen `stats_…` im Schema des Kerns, Regeln (45 s Zusammenhang, AFK ab 3 min in 3 m, Sprung ab 45 m/s, Wegpunkt ab 15 m), Obergrenzen (20 000 Wegpunkte je Mitglied und Wipe, 6 Wipes je Server, rund 8 MB je Monats-Wipe mit 8 Spielern), Todesorte der Karte aus der Statistik statt aus dem Ereignisprotokoll, Zeitraum der Wege gemeinsam für Karte und Minimap. Offen: am echten Server prüfen, wie sich `spawnTime`, `deathTime` und die Position beim Tod verhalten; Verlauf zum Zurückspulen; Statistik fürs ganze Team über den Companion-Server.
   - **Stand Kameras (RCP-0036, 2026-12-10, ohne Rückfrage, nicht gemergt):** Abschnitt „Kameras“ in „Geräte & Kameras“: Liste je Server (Kennung, Name, Reihenfolge, letztes Vorschaubild), Live-Ansicht mit Umschalter, Schwenken für PTZ (nur wenn `controlFlags` genau „Maus“ meldet); höchstens ein Abo zur Zeit und nur bei offener, sichtbarer Ansicht. Das Bild rechnet die App aus den Strahlen (Verfahren aus `rustplus.js`, MIT; gegen dessen Ergebnis geprüft, **noch nicht gegen einen echten Server**). Bewusste Grenze: kein Feuern, Geschütze nur als Ansicht; die App sendet in `cameraInput` immer `buttons: 0`. **Zoom entfällt**, bis an einem echten Server belegt ist, welche `controlFlags` eine reine PTZ-Kamera meldet; dann nur über eine Positivliste exakter Werte. Offen: Abgleich mit dem Spiel (Aufzeichnung mit `RC_DESKTOP_CAMERA_RECORD=1`), `controlFlags` und Fehlercodes echter Server, Spieler und Bäume im Bild.
   - **Stand Server erkennen (RCP-0037, 2026-12-11, ohne Rückfrage, nicht gemergt):** Einstellung „Aktiven Server automatisch erkennen“ (**Standard aus**, weil die App dafür Dateien außerhalb ihres Datenordners liest). Eine neue Zeile `Connecting: <ip>:<port>` in `output_log.txt` macht den gekoppelten Server aktiv, dessen Name in `menu_data.json` unter dieser Adresse steht; nur bei genau einem Treffer, als Ereignis im Protokoll. Dazu „zuletzt gespielt“ an den Server-Kacheln. Zur Bestätigung durch Patrick (Details in der Spec): Zuordnung über den Namen (eine Adresse haben gekoppelte Server nicht mehr), nur `Connecting:` als Auslöser (`serverAddress` bleibt ungelesen), Rust-Ordner über `libraryfolders.vdf` unter `%ProgramFiles(x86)%\Steam` oder von Hand. **Offen: gegen echte Dateien prüfen** (für die Umsetzung wurde keine Datei des Clients gelesen; Aufbau von `menu_data.json`, Einheit von `LastConnected`, Gleichheit der Namen); Ping aus `client.serverlist.1.db`.
   - **Stand Hinweis auf neue Version (RCP-0038, 2026-12-11, ohne Rückfrage, nicht gemergt):** höchstens eine anonyme Anfrage an GitHub in 24 h (`releases/latest`), Einstellung „Nach neuer Version suchen“ (**Standard an**), Hinweis unter „Über“ und als Punkt an „Einstellungen“, nur bei einem Release mit Datei `rust-companion-desktop*.zip`; das ZIP heißt dafür jetzt `rust-companion-desktop-<version>-win-x64.zip`. Kein Download. **Offen:** `release.yml` hängt das ZIP nicht an das Release (bis dahin erscheint kein Hinweis); die echte Abfrage ist nie gelaufen.
   - **Stand Icon (RCP-0039, 2026-12-11, ohne Rückfrage, nicht gemergt):** eigenes Icon (das „R“ der Titelleiste auf rostfarbenem Grund, selbst gezeichnet) als SVG, PNG und ICO. Offen: unter Windows ansehen (die Exe bekommt das Icon erst im Workflow auf `windows-2022`).
   - **Stand Kamera-Protokoll (RCP-0040, 2026-12-11, auf dem Branch `claude/desktop-app`, nicht gemergt):** Am echten Server lehnte der Server das Abo mit `update_app` ab (Facepunch hat das Kamera-Protokoll geändert). Portiert aus `HandyS11/RustPlusApi` (MIT): Abo mit `version: 1`, Abtastmuster, Bereichskodierer und Einfärbung; `rustplus.proto` additiv ergänzt (für den Bot folgenlos). Geprüft gegen Aufzeichnungen eines echten Servers aus der Quelle (feste Kamera, PTZ, Geschütz, Drohne: Bild stimmt Bildpunkt für Bildpunkt mit deren Golden-Bildern), **nicht selbst an einem Server**. Positivliste fürs Schwenken jetzt `2` und `10` (echte PTZ-Kamera laut Quelle); `buttons: 0`, kein Zoom, kein Feuern wie bisher. Neue Erkenntnis aus der Quelle, am Server zu bestätigen: Rust+ gibt Kameras nur heraus, solange der gekoppelte Spieler nicht selbst auf dem Server im Spiel ist (`player_online`), und nie die festen Kameras der Monumente (`access_denied`). Nicht umgesetzt: Version 2 (Objekte im Bild, Rust-Premium), Bäume, Spieler im Bild.
   - **Stand Spieler und Tracker (RCP-0041, 2026-12-11, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt):** Ansicht „Spieler & Tracker“ auf dem Battlemetrics-Modul des Kerns (eigener Token in den Einstellungen, nur offizielle API, ohne Token keine Anfrage): Online-Liste, Tracker in Gruppen, Login/Logout im Ereignisprotokoll und als Benachrichtigung, Gegner-Zeilen in der Raid-Zeitleiste. Neu gegenüber dem Bot: Verlauf je getracktem Spieler aus den eigenen Abrufen (Spielzeit je Woche, Wochentag × Uhrzeit, 90 Tage, Tabelle `bm_observed`), ehrlich nur für beobachtete Zeit. Keine Verknüpfung mit Rust+-Daten. Offen: nie gegen das echte Battlemetrics gelaufen; Adresse der Token-Seite ungeprüft.
   - **Stand Szenen, Regeln, Hotkeys, Oil-Rig-Timer (RCP-0042, 2026-12-11, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt):** Szenen (bis 20 Schalter, nacheinander mit 700 ms Abstand, nie zwei gleichzeitig), Regeln in Satzform (Auslöser: Smart Alarm, Tag/Nacht im Spiel, Uhrzeit an Wochentagen, Spielernähe an einem eigenen Kartenmarker; Aktion: Szene oder Schalter) mit Abklingzeit, Schonzeit, Bremse; globale Hotkeys je Szene (Standard keine, nur Kombinationen mit Modifikator bzw. F13–F24); Oil-Rig-Timer aus einem markierten Smart Alarm (15 min als Annahme, Vorwarnungen 10 und 5 min). Regeln laufen nur, solange die App läuft. **Offen:** echte Hotkeys unter Windows mit Rust im Vollbild nie probiert; Limit von Rust+, Kistendauer und Frequenzen nicht am Server geprüft; zu bestätigen sind die Festlegungen in der Spec (u. a. markierter Oil-Rig-Empfänger ist kein Raid-Alarm mehr).
   - **Stand Namen der Gegenstände (RCP-0044, 2026-12-11, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt):** Der Storage Monitor zeigt Namen statt „ID <nr>“. Lizenzfrage der Item-Daten geklärt: Eine Liste mit freier Lizenz gibt es nicht (die Namen sind Texte von Facepunch). Deshalb eine kleine eigene Tabelle mit 168 Gegenständen: Kurzname als Tatsache, ID aus dem Hash des Kurznamens gerechnet (an zwei unabhängigen Listen nachgeprüft), deutsche Namen selbst vergeben. Unbekanntes bleibt „ID <nr>“. Offen: vollständige Liste, Prüfung am echten Server.
   - **Stand Basen mit Notizen und Türcodes (RCP-0043, 2026-12-11, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt):** Ansicht „Basen“ je Server und Wipe: Name, Notiz, verknüpfter Kartenmarker (Kennzeichen auf der Karte, Sprung zur Karte), Türcodes, zugeordnete Geräte und Kameras (nur Verweise). Türcodes als Geheimnisse: nur in der Datenbank, verdeckt, Anzeigen je Code für 30 s über einen eigenen Kanal nur im Hauptfenster, Kopieren über den Hauptprozess mit Leeren der Zwischenablage, gründliches Löschen (`secure_delete`, WAL geleert), nichts im Log, in Ereignissen oder Benachrichtigungen. Nach einem Wipe „Übernehmen“ von Name und Notiz, nie der Codes. **Teilen mit dem Team fehlt** (braucht den Companion-Server; Feld `visibility` vorgesehen). **Zur Bestätigung:** Codes im Klartext wie die übrigen Geheimnisse der App (Alternative `safeStorage` für alle Geheimnisse gemeinsam); 4 bis 8 Ziffern (Annahme: Codeschlösser haben vier); Position nur über einen Marker; Codes früherer Wipes löscht die App von selbst, sobald die bestehende Verbindung einen neuen Wipe meldet (Nacharbeit nach Review); ebenso alle Codes beim Entfernen der Kopplung und beim Koppeln eines anderen Steam-Accounts. Namen und Notizen alter Basen bleiben zum Übernehmen. Nicht geprüft: echte Zwischenablage, Zwischenablage-Verlauf von Windows.
   - **Stand Nacharbeit aus dem Gesamtreview (RCP-0045, 2026-12-11, ohne Rückfrage, auf dem Branch `claude/desktop-app`, nicht gemergt):** eine gemeinsame Drossel für alle Anfragen an Rust+ (Vorrat 15, Nachschub 2 je Sekunde, Vorrang Schalten vor Team/Info/Zeit vor Geräterunde/Marker/Kartenbild; die Geräterunde fragt mit 400 ms Abstand); Türcodes verfallen erst nach zwei gleichen, vollständigen Meldungen eines neuen Wipes im Abstand von 60 s; `ELECTRON_RENDERER_URL` wirkt gepackt nicht mehr, Electron-Fuses gesetzt; `rc:changed` gesammelt und die Lader der Oberfläche gebremst; Fenster vor dem Start des Kerns, Fehler beim Start sichtbar, sauberes Beenden; Geräte eines anderen Steam-Accounts werden nicht mehr mit dem neuen Spieler-Token abgefragt. **Zur Bestätigung:** Werte der Drossel (Szenen laufen bei leerem Vorrat mit rund einem Schalter je Sekunde statt 700 ms; die Geräterunde wartet während einer Szene), 60 s Wartezeit nach einem Wipe, bis Basen wieder beschreibbar sind (nur wenn alte Türcodes existieren). **Offen:** Knopf „Alle Daten dieser App löschen“ (bewusst nicht gebaut; „Kopplung entfernen“ lässt Server, Geräte, Protokoll, Statistik, Marker, Basen, Kameralisten und den Battlemetrics-Token liegen); das Kontingent von Rust+ ist weiter nicht am Server gemessen; Fuses am Windows-Build nicht geprüft.
   - **Stand Spieler per SteamID oder Namen tracken (RCP-0046, 2026-12-11, nach Patricks Test unter Windows, auf dem Branch `claude/desktop-app`, nicht committet):** Zeile „Spieler hinzufügen“ im Tracker nimmt SteamID64, Steam-Profiladresse, Namen, Battlemetrics-ID oder -Adresse. SteamID: Abgleich über `POST /players/match`, sonst Ausweichweg über den öffentlichen Steam-Profilnamen und die Namenssuche auf dem zugeordneten Battlemetrics-Server mit Kandidatenliste (nie von selbst getrackt). Die eingegebene SteamID bleibt als eigene Angabe am getrackten Spieler. Keine SteamIDs aus Rust+. **Offen:** ob Patricks Token beim Abgleich Treffer bekommt und die genaue Form der Antworten (nicht gegen die echte API geprüft, Doku nicht abrufbar); siehe Spec, „Am echten Token zu prüfen“.
4. ~~Build-Werkzeuge~~ geklärt 2026-12-10: Electron braucht keine Rust-Toolchain. Gebaut wird in GitHub Actions auf `windows-2022` (wie Piscord); lokal ist auf Patricks Windows Node vorhanden.
5. ~~Server ohne Piscord~~ entschieden 2026-12-10 (Patrick):
   - **Der Server führt den Stand selbst:** Ereignisse (Alarme, Team, Timer, Tracker) und Zustände (Info, Team, Geräte, Karte) liegen in seiner Datenbank und sind über seine API abrufbar, live per WebSocket.
   - **Die Apps zeigen und benachrichtigen:** Was in Piscord Karten in Kanälen sind, sind in der App die Ansichten. Alarme kommen als Windows-Benachrichtigung und Sprachausgabe.
   - **Piscord ist ein Abnehmer unter mehreren:** Mit `RC_PISCORD_URL` gehen dieselben Ereignisse wie heute in die Kanäle. Ohne Piscord entfallen Kanäle und Befehle im Chat.
   - **Handy-Push nur über Piscord.** Kein eigener Push-Dienst.
   - **Befehle im Spiel bleiben** (`!time`, `!timer` im Teamchat): Sie laufen über Rust+ und brauchen kein Piscord.

## Vorgemerkt in Piscord (Patrick, 2026-12-06: später, erst rust-companion)

Folgepunkte aus PSC-0014 (Details in Piscords `docs/specs/PSC-0014-bot-paket.md`, `## Umsetzung`), als eine kleine Piscord-Spec, wenn es soweit ist:

1. Server: ein bereits angemeldeter Bot, der den Code erneut schickt (Absturz vor dem Speichern von `registered`), wird abgelehnt → Code dann ignorieren (ändert PSC-0013).
2. `@piscord/bot`: gleichzeitiger Erststart zweier Prozesse und fehlendes `fsync` beim Anlegen der Schlüsseldatei.
3. `@piscord/bot`: zweites `connect()` bei bestehender Verbindung öffnet einen zweiten Socket.
4. Test mit knapper Zeitmarge (Upload-Zeitgrenze).

## Vorgemerkt / Offen (rust-companion)

- Restgrenze Push-Empfang (RCP-0002): `listen` nutzt `@liamcottle/push-receiver` für die MCS-Verbindung. `stop()` während eines `checkIn`-Wiederholversuchs der Bibliothek endet erst, wenn Google wieder erreichbar ist (Wiederholung ohne Obergrenze und ohne Abbruchmöglichkeit); danach wird die Verbindung sofort geschlossen, empfangen wird nichts mehr. Die Registrierung (`register`) ist davon nicht betroffen: sie läuft in `src/rustplus/fcm.ts` mit `fetch` und 60-s-Abbruch.

## Offene Fragen an Patrick

- ~~Lizenz~~ entschieden 2026-12-07: MIT (`LICENSE`); kein RustPlusPlus-Code (GPL-3.0) übernehmen, sonst müsste das Projekt GPL werden.
- Mehrere Rust-Server/Accounts pro Piscord-Server von Anfang an?
- ~~Desktop-App (Phase 4): Zeitpunkt, Architektur, Stack, Team-Marker, Repo, Server-Erkennung, Plattform, Weg App ↔ Server, Piscord optional~~ entschieden 2026-12-09, siehe Phase 4. Anmeldung am Server entschieden 2026-12-10 (Phase 4, Punkt 1). Betrieb ohne Piscord entschieden 2026-12-10 (Phase 4, Punkt 5). Stack geändert auf Electron 2026-12-10. Gerüst der App mit RCP-0028, Kopplung mit RCP-0029 (wartet auf Bestätigung, Punkt 3), Übersicht mit Status, Team und Geräteliste mit RCP-0030 (ebenfalls auf dem Branch `claude/desktop-app`). Karte mit eigenen Markern und Zonen mit RCP-0033, Minimap als eigenes Fenster mit RCP-0034 (gleicher Branch).
