# Datenquellen ohne Battlemetrics – Machbarkeitsprüfung

Stand: 2026-12-04. Grundlage: Quellcode von RustPlusPlus (Commit `257edd6`, 2026-11-07), Live-Abfragen gegen 11 öffentliche Rust-Server, Websuche.

## Kurzfassung

- **Battlemetrics ist nicht ausgefallen, sondern kostenpflichtig.** Seit 19.07.2026 verlangt die API ein Abo. Ein anonymer Aufruf liefert `403 – "Access denied. A subscription is required to use the API."` (selbst geprüft am 2026-12-04). Das günstigste Abo (Basic) kostet laut Preisseite 1 $/Monat bei jährlicher Zahlung. RustPlusPlus verlangt seitdem selbst einen BM-Token für die Tracker.
- **Der Großteil der RustPlusPlus-Funktionen braucht Battlemetrics gar nicht** (siehe Tabelle unten). Sie laufen über die Rust+-Companion-API (Team, Karte, Events, Smart Devices) und statische Item-Daten.
- **Serverdaten bekommen wir vollständig und kostenlos direkt vom Server** (Steam-Server-Query A2S_INFO/A2S_RULES). Das deckt alles ab, was RustPlusPlus aus Battlemetrics über den Server liest.
- **Die Online-Spielerliste mit echten Namen bekommen wir nicht.** A2S_PLAYER liefert auf allen 11 getesteten Servern nur zufällige Ersatznamen (siehe unten). Damit fallen „/players“, globale Login/Logout-Meldungen und Namenswechsel-Erkennung über die Spielerliste weg.
- **Tracker für bekannte Spieler sind über die Steam Web API teilweise machbar** (GetPlayerSummaries: Ist die SteamID gerade in Rust, und auf welchem Server?). Das funktioniert nur bei Profilen mit öffentlichen Spieldetails und ist noch nicht live geprüft (braucht einen kostenlosen Steam-API-Key).
- **Wichtig für die Architektur:** Seit dem Rust-Update vom 2026-11-05 nehmen Server keine direkten Rust+-Websockets mehr an. Clients verbinden sich über das Facepunch-Relay `wss://companion-rust.facepunch.com/socket/<relayServerId>` mit dem Rust+-Auth-Token.

## Was RustPlusPlus aus Battlemetrics holt

Der gesamte BM-Zugriff steckt in `src/structures/Battlemetrics.js` und `src/handlers/battlemetricsHandler.js` (Abfrage jede Minute). Verwendete Endpunkte:

| Endpunkt | Wofür |
|---|---|
| `GET /servers?filter[search]=<name>&filter[game]=rust` | BM-Server-ID zum Servernamen aus der Rust+-Kopplung finden |
| `GET /servers/<id>?include=player` | Serverdaten + Liste aller Online-Spieler (BM-Player-ID, Name, Sitzungsdauer) |
| `GET /players/<id>?include=identifier` | Profil eines Spielers (Namenshistorie, SteamID) |
| `GET /servers/<id>/relationships/leaderboards/time` | Spielzeit-Rangliste (nur für die „Streamer-Mode“-Erkennung) |

Daraus gebaute Funktionen: Server-Info-Kanal, Server-Änderungslog, `/players` und `!players`/`!player`, Tracker (Spielergruppen mit Login/Logout/Namenswechsel), globale Login/Logout/Namenswechsel-Meldungen.

## Ersatzquellen im Detail

### 1. A2S_INFO + A2S_RULES (Steam-Server-Query, UDP) – geprüft, funktioniert

Direkt am Query-Port des Servers, ohne Key, ohne Drittanbieter. Beispiel Rusticated EU Main (`185.248.134.61:28015`):

- **INFO:** Name, Spielerzahl/Max, Version, Game-Port, Server-SteamID, Keywords. Die Keywords enthalten `mp150` (max), `cp142` (aktuell), `qp0` (Queue), `born1796323188` (Wipe-Zeitpunkt als Unix-Zeit), `v2637`, Region, `gmrust`.
- **RULES:** `world.seed`, `world.size`, `fps`, `fps_avg`, `ent_cnt`, `uptime`, `gc_mb`, `pve`, `description_00…15` (Serverbeschreibung inkl. Wipe-Plan), `headerimage`, `url`, `map_image_url` (fertiges Kartenbild bei Facepunch), `level_url`, `build`, `hash`, `character.wipeid`.

Das ist praktisch der komplette `details`-Block, den RustPlusPlus aus BM liest (`rust_fps`, `rust_ent_cnt_i`, `rust_last_wipe`, `rust_world_seed` …). Das Server-Änderungslog lässt sich durch Vergleich zweier Abfragen 1:1 nachbauen.

Query-Port ≠ Game-Port: Rusticated meldet Game-Port 28010, antwortet aber auf 28015. Die Rust+-Kopplung liefert seit November keine IP/Port mehr → der Nutzer muss die Serveradresse einmal angeben, oder wir finden sie über die Steam-Serverliste (Punkt 3).

### 2. A2S_PLAYER – geprüft, unbrauchbar für Namen

Alle 11 antwortenden Server lieferten ausschließlich kleingeschriebene Allerwelts-Vornamen („laurence“, „orval“, „gia“ …), auch doppelt. Volle Server liefern zudem 255 Einträge, egal wie viele Spieler online sind (Zähler-Überlauf, in Foren bekannt). Echte Namen oder SteamIDs gibt es hier nicht. Nutzbar bleiben nur Anzahl und Sitzungsdauern.

Die Ursache haben wir nicht offiziell belegt gefunden: Rusts Changelog nennt `server.censorplayerlist` (Streamer Mode, Standard aus); das Verhalten ist aber auf allen getesteten Servern gleich.

Auch Battlemetrics bekommt echte Namen vermutlich nur noch von Servern, die BM per RCON angebunden haben. Das erklärt, warum RustPlusPlus eine „Streamer-Mode“-Erkennung hat.

### 3. Steam Web API (kostenloser Key) – noch zu prüfen

- `ISteamUser/GetPlayerSummaries` (bis 100 SteamIDs pro Aufruf): `personaname`, `personastate`, `gameid` (252490 = Rust) und `gameserverip` (IP:Port des Servers, sonst `0.0.0.0:0`). Damit lässt sich für eine **bekannte SteamID** feststellen: online in Rust, ggf. auf unserem Server, aktueller Steam-Name (→ Namenswechsel). Grenze: Profil und Spieldetails müssen öffentlich sein. Wie oft `gameserverip` bei Rust tatsächlich gefüllt ist, müssen wir messen.
- `IGameServersService/GetServerList` mit `\appid\252490\name_match\…`: Ersatz für die BM-Serversuche. Ohne Key: 403 (geprüft). Der alte UDP-Masterserver `hl2master.steampowered.com` existiert nicht mehr (DNS schlägt fehl, Valve-IPs antworten nicht).

**Name zur SteamID ohne Key (geprüft 2026-12-06):** `https://steamcommunity.com/profiles/<SteamID64>/?xml=1` liefert den aktuellen Steam-Namen (`steamID`) auch bei privaten Profilen. Rust zeigt im Spiel den Steam-Namen, damit stimmt er mit dem Namen im Spiel überein (Namenswechsel greift dort erst beim nächsten Verbinden). Der Online-Status ist bei privaten Profilen **immer „offline“**, auch wenn die Person spielt (geprüft mit .psY und Dresh Fumbledore, beide im Spiel). Ein Tracker muss deshalb `privacyState` auswerten und private Profile als „Status unbekannt“ zeigen, nie als offline. Mit API-Key liefert `GetPlayerSummaries` dasselbe für 100 IDs pro Aufruf; die XML-Seite ist nur für einzelne Abrufe gedacht (Rate-Limit beachten, Namen cachen).

### 4. Rust+-Companion-API – unabhängig von Battlemetrics

Liefert alles, was den Kern von RustPlusPlus ausmacht: Serverinfo (Spieler, Max, Queue, Wipe-Zeit, Seed, Größe), Uhrzeit, Kartenbild + Monumente, Map-Marker (Cargo, Heli, Chinook, Crates, Vending Machines mit Angeboten), Teaminfo (Mitglieder online/offline, Positionen, Tod, Anführer), Teamchat lesen/schreiben, Smart Switches/Alarme/Storage Monitors, Kameras (CCTV). Kopplung per FCM-Push (Steam-Login in der Companion-App bzw. Browser-Erweiterung). Seit 2026-11-05 nur noch über das Facepunch-Relay (siehe oben).

**Weggefallen (Facepunch, Sommer 2026; notiert 2026-12-10):** Rust+ liefert keine Map-Marker mehr für Automaten und Events (Cargo, Patrol Heli, Travelling Vendor; laut Berichten anderer Projekte auch Chinook und Oil-Rig-Kisten). Quellen: Facepunch-Commit `rust_reboot/main#159958` („stopped sending vending machine and event map markers to Rust+“), `KarlisKocins/homeassistant-addon-rustplusplus#48` (nennt den 06.08.2026; eine Kopie des Facepunch-Changelogs nennt den 02.07.2026), Patch-Notes von `Pronwan/rustplus-desktop` 8.0.0. Am eigenen Bot noch nicht nachgemessen (Events-Kanal, RCP-0014/RCP-0022). Erlaubter Ersatz nur für Oil Rig: RF-Empfänger (4768 groß, 4765 klein) an einem Smart Alarm, dessen Auslösung einen Timer startet. Facepunch hat bei rustplus-desktop außerdem verlangt, Event-Erkennung über den Spielton, geteilte Event-Meldungen, das Verfolgen von Spielern außerhalb des Teams, vermutete Kistenpositionen und eine Minimap dauerhaft über dem Spiel zu entfernen (2026-10).

### 5. Weitere Optionen

- **Battlemetrics-Abo als optionales Modul:** 1 $/Monat (Basic) pro Betreiber. Die einzige Quelle für echte Online-Listen fremder Server. Sinnvoll als Plug-in mit eigenem Token, nicht als Pflicht.
- **RCON:** volle Spielerliste mit SteamIDs, aber nur für Serverbetreiber. Später als Modus „eigener Server“.
- **Scraping von Listen-Seiten** (just-wiped.net, gametracker.com liefern Adressen; rust-servers.net/trackyserver blocken mit 403): nur für die Adresssuche, nicht für Spieler. Fragil, eher nicht.

### 6. Wie lösen es andere Tracker? (Stand 2026-12-04)

- **rustmetrics.eu:** Serverdaten per A2S jede Minute; Spieler über SteamID und Steam-Präsenz („reads `in_rust` and the server address straight from Steam“). Nennt die Ursache der Ersatznamen: „`censorplayerlist` replaces every name on a server's public list with randomized junk“. Der Quellcode auf GitHub ist inzwischen weg (404).
- **rust.destiny.ie:** Hat BM am 24.08.2026 entfernt („BattleMetrics did not authorize that use“) und nutzt nur noch öffentliche Steam-Daten zu exakten Profilen; die Suche nach Anzeigenamen gibt es nicht mehr.
- **teambroadcaststation.com:** Steam-Abfrage alle 60 s (online, in Rust, auf meinem Server per Adressvergleich); nur bei vollständig öffentlichem Profil. Kostenpflichtig.
- **rusttracker.space:** Steam-Serverliste plus direkte Serverabfrage, keine Spielernamen.

Fazit: Die freien Alternativen sind alle auf **SteamID-basiertes Tracking über die Steam Web API** umgestiegen. Eine anonyme „Wer ist gerade online“-Liste bietet ohne BM niemand mehr. Echte Namen fremder Server kennt BM wohl nur dort, wo der Betreiber BM-RCON nutzt (nicht geprüft).

**RustForNoobs (Solo/Duo Monthly EU, `168.100.161.54:28020`):** A2S liefert nur Ersatznamen, BM zeigt laut Patrick (2026-12-04) aber echte Namen → BM hat dort eine eigene Quelle (vermutlich RCON). Die Website des Netzwerks ([rustfornoobs.com/leaderboard](https://rustfornoobs.com/leaderboard)) zeigt echte Namen mit Kampfstatistiken pro Server, auch seit dem Wipe, aber keinen Online-Status und keine Onlinezeit. Für „wer ist gerade online, seit wann“ bleibt auf diesem Server nur BM.

**BM-Website vs. API:** Angemeldet (Steam-Login, ohne Abo) zeigt die BM-Website Namen und Spielzeit der Online-Spieler (Patrick, 2026-12-04); nur die API ist kostenpflichtig. Die Website automatisiert abzufragen, würde die Bezahlschranke umgehen. Das verstößt vermutlich gegen die Nutzungsbedingungen, gefährdet das Konto und ist technisch fragil (Cloudflare liefert Skripten 403). → Nicht verwenden; stattdessen API mit eigenem Token (Basic).

## Abdeckung der RustPlusPlus-Funktionen

| Funktion | Quelle in RustPlusPlus | Ersatz | Status |
|---|---|---|---|
| Smart Devices, Alarme, Storage Monitors | Rust+ | Rust+ | ✅ unabhängig |
| Events (Cargo, Heli, Chinook, Oil Rig, Crates) | Rust+ Map-Marker | keiner (Marker seit Sommer 2026 entfernt); Oil Rig per RF-Empfänger und Smart Alarm | ❌ weggefallen, am Bot nachmessen |
| Vending-Machine-Suche (`/market`) | Rust+ | keiner (Marker seit Sommer 2026 entfernt) | ❌ weggefallen |
| Teamchat-Brücke, Team online/offline/Tod/AFK | Rust+ | Rust+ | ✅ unabhängig |
| Karte, Uhrzeit, Pop, Queue (`!pop`, `!time`) | Rust+ | Rust+ | ✅ unabhängig |
| Craft/Recycle/Decay/Upkeep/Stack/Research | statische RustLabs-Daten | gleiche Daten | ✅ unabhängig (Herkunft/Lizenz prüfen) |
| Server-Info-Kanal (FPS, Entities, Wipe, Beschreibung …) | BM | A2S_INFO/RULES | ✅ geprüft |
| Server-Änderungslog | BM | A2S-Diff | ✅ geprüft |
| Server zu Kopplung finden | BM-Suche | Steam GetServerList / manuelle Adresse | 🟡 Steam-Key nötig |
| Tracker: bekannte Spieler online/offline | BM | Steam GetPlayerSummaries | 🟡 nur öffentliche Profile, zu messen |
| Tracker: Namenswechsel | BM | Steam `personaname` | 🟡 wie oben |
| `/players`, `!players` (alle Online-Namen) | BM | – (A2S anonymisiert) | ❌ nur mit BM-Abo oder RCON |
| Globale Login/Logout/Namenswechsel | BM | – | ❌ nur mit BM-Abo oder RCON |
| Spielzeit-Rangliste | BM | – | ❌ (nur Anzahl + Dauern aus A2S) |

## Nächste Prüfschritte

1. Kostenlosen Steam-Web-API-Key besorgen (steamcommunity.com/dev/apikey) und GetPlayerSummaries mit 20–50 SteamIDs aktiver Rust-Spieler messen: Anteil mit `gameid=252490` und gefülltem `gameserverip`.
2. GetServerList mit `name_match` testen (Ersatz für BM-Suche, Query-Port-Ermittlung).
3. Rust+-Relay-Kopplung mit eigenem Account nachbauen (Spike), da das die Grundlage des ganzen Produkts ist.

## Werkzeug

`tools/a2s_probe.py` fragt INFO/PLAYER/RULES eines Servers ab (nur Python-Standardbibliothek):

```bash
python3 -I tools/a2s_probe.py 185.248.134.61:28015
```

## Quellen

- RustPlusPlus: https://github.com/alexemanuelol/rustplusplus (`docs/battlemetrics_and_trackers.md`, `src/util/rustRelay.js`)
- BM-Preise: https://www.battlemetrics.com/subscription
- BM-API-Doku: https://www.battlemetrics.com/developers/documentation
- Anleitung zum kostenpflichtigen BM-Key: https://rustplusplus-credentials.netlify.app/guides/battlemetrics-api-key-for-rust
- A2S-Protokoll: https://developer.valvesoftware.com/wiki/Server_queries
- Steam Web API: https://developer.valvesoftware.com/wiki/Steam_Web_API, https://partner.steamgames.com/doc/webapi/IGameServersService
- Rust Streamer Mode: https://pcgamer.com/streaming-rust-just-got-safer-with-new-streamer-mode
