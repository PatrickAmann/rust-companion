# Plan – rust-companion

Ziel: ein Rust+-Companion-Bot wie RustPlusPlus, aber für Piscord statt Discord. Er verbindet einen oder mehrere Rust+-Accounts mit einem Piscord-Server und bringt Team-Infos, Events, Smart Devices und Serverdaten in Piscord-Kanäle.

Stand: 2026-12-06 – Projekt angelegt, Datenquellen geprüft (`docs/RESEARCH-datenquellen.md`), Kopplung entworfen. Noch kein Code.

## Leitentscheidungen (vorgeschlagen, offen)

- **Generisch, keine Serverplugins** (Patrick): Alles muss auf möglichst jedem Vanilla-Server mit aktiviertem Rust+ laufen. Keine Funktion setzt Oxide/uMod-Plugins, RCON oder Absprachen mit Serverbetreibern voraus.
- **BM-Modul im MVP, aber abschaltbar.** Ohne Token läuft der Rest weiter (Rust+, A2S, optional Steam Web API). BM braucht einen eigenen Token des Betreibers. Es ist die einzige Quelle für echte Online-Namen mit Spielzeit auf Servern mit `censorplayerlist` (z. B. RustForNoobs).
- **BM nur über die offizielle API**, nie die Website automatisiert abfragen (Bezahlschranke, Nutzungsbedingungen, Cloudflare).
- **Stack wie Piscord:** Node 22 + TypeScript, pnpm, SQLite (WAL) + Drizzle, zod. Betrieb als systemd-Dienst ohne Docker.
- **Eigener Code, nicht RustPlusPlus kopieren:** RustPlusPlus steht unter GPL-3.0. Übernehmen wir Code, wird unser Projekt GPL. Protokoll-Wissen (Rust+-Protobuf, Relay) und statische Item-Daten sind nutzbar; Lizenz der Item-Daten (RustLabs-Scrape) vorher klären.
- **Bot-Logik getrennt von der Chat-Plattform:** Adapter-Schicht `ChatAdapter` (Kanäle, Nachrichten, Embeds, Buttons, Slash-Befehle). Erst Piscord, später ggf. weitere.

## Kopplung Piscord-Nutzer ↔ Rust-Charakter (Entwurf)

Rust+ koppelt nicht den Charakter, sondern den **Steam-Account**. Drei Stufen:

1. **Account-Kopplung (einmalig, alle ~14 Tage erneuern):** Steam-Login bei Facepunch (`companion-rust.facepunch.com/login`) liefert den Rust+-Auth-Token (enthält SteamID und Ablauf, ca. 14 Tage gültig). Der Bot registriert damit einen eigenen Push-Empfänger (FCM/Expo) bei Facepunch und bekommt ab dann dieselben Pushes wie die Rust+-App. Die SteamID aus dem Token verknüpft der Bot mit dem Piscord-Nutzer.
   - RustPlusPlus braucht dafür eine Browser-Erweiterung oder eine eigene .exe, weil Facepunch nach dem Login nur auf eine App-Adresse zurückleitet. **Bei uns kann das der Piscord-Desktop-Client übernehmen** (Electron-Fenster mit Steam-Login, Token abfangen, an den Bot geben) – ohne Erweiterung. In der PWA geht das nicht; dort Fallback per Erweiterung oder Desktop.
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

Noch im Spike zu prüfen: Bleibt die Rust+-App auf dem Handy nach der Registrierung des Bots weiter aktiv?

## Phasen

### Phase 0 – Spikes (vor jeder Architektur)

1. **Rust+-Kopplung über das Relay:** FCM-Registrierung, Pairing-Notification empfangen, Verbindung zu `wss://companion-rust.facepunch.com/socket/<id>`, `getInfo`, `getTeamInfo`, `getMapMarkers`, Teamchat senden. Mit eigenem Steam-Account.
2. **Steam Web API messen:** GetPlayerSummaries für 20–50 SteamIDs → wie verlässlich sind `gameid` und `gameserverip` bei Rust? Entscheidet, ob Tracker ohne BM sinnvoll sind.
3. **Serverauflösung:** GetServerList (`name_match`), Query-Port ermitteln.

### Phase 1 – Piscord Bot-API (im Piscord-Repo, eigene Specs)

Piscord hat heute keine Bot-Schnittstelle. Mindestumfang für diesen Bot:

- Bot-Accounts mit Token (vom Owner angelegt, eigene Rolle/Rechte, Kennzeichnung „Bot“ in der UI)
- Gateway-Zugang für Bots (Nachrichten-Events in freigegebenen Kanälen) und REST zum Senden/Bearbeiten/Löschen von Nachrichten
- Kanäle und Kategorien per API anlegen (RustPlusPlus legt eine eigene Kategorie mit 13 Kanälen an)
- Reiche Nachrichten: Embeds (Titel, Felder, Farbe, Bild, Thumbnail) und Bild-Uploads (Karte)
- Interaktion: Buttons (Smart Switch an/aus) und Slash-Befehle mit Optionen
- Erwähnungen/Benachrichtigungen für Alarme; optional Sprachausgabe im Sprachkanal (RustPlusPlus kann TTS)

Spec-Schnitt und Reihenfolge wird im Piscord-Repo mit `/plan` geplant.

### Phase 2 – Bot-Kern (MVP)

- Account-Verwaltung (Rust+-Credentials, Pairing), Server-Liste
- Info-Kanal (Rust+ `getInfo` + A2S), Events-Kanal (Map-Marker-Diff), Team-Kanal (online/offline/Tod), Teamchat-Brücke
- Smart Switches/Alarme/Storage Monitors mit Buttons
- **Raid-Alarm aufs Handy** (Patrick: Pflicht): Smart-Alarm-Push (FCM) und `entityChanged` → Piscord-Nachricht mit Erwähnung → Web Push der Piscord-PWA. Kontext anhängen: welches Alarm-Gerät, wer aus dem Team online ist, welche getrackten Gegner online sind (BM). Rust+ selbst meldet keine zerstörten Türen oder Wände; die Auslösung kommt aus der Elektrik in der Base (Seismic Sensor bzw. HBHF-Sensor → Smart Alarm).
- **BM-Modul** (Patrick: Pflicht, „das A und O“): Online-Spielerliste mit echten Namen und Spielzeit, Login/Logout, Namenswechsel, Tracker. Eigener API-Token (Basic-Abo), nur offizielle API.
- Befehle im Spiel und in Piscord: `pop`, `time`, `wipe`, `events`, `team`, `market`, `players`

### Phase 3 – Ausbau

- Tracker über Steam Web API als Ergänzung/Fallback zu BM (falls Phase 0.2 trägt), Server-Änderungslog über A2S
- Item-Befehle (craft, recycle, decay, upkeep, stack, research)
- Karte mit Markern als Bild

## Offene Fragen an Patrick

- Lizenz: eigenes Projekt unter welcher Lizenz? (GPL nur nötig, wenn wir RustPlusPlus-Code übernehmen.)
- Läuft der Bot pro Piscord-Instanz mit (wie LiveKit, verwaltet über `piscordctl`) oder als eigenständiger Dienst, der sich wie ein normaler Client verbindet?
- Mehrere Rust-Server/Accounts pro Piscord-Server von Anfang an?
