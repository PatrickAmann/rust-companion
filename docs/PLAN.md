# Plan – rust-companion

Ziel: ein Rust+-Companion-Bot wie RustPlusPlus, aber für Piscord statt Discord. Er verbindet einen oder mehrere Rust+-Accounts mit einem Piscord-Server und bringt Team-Infos, Events, Smart Devices und Serverdaten in Piscord-Kanäle.

Stand: 2026-12-06 – Projekt angelegt, Datenquellen geprüft (`docs/RESEARCH-datenquellen.md`), Kopplung entworfen. Noch kein Code.

## Leitentscheidungen (vorgeschlagen, offen)

- **Generisch, keine Serverplugins** (Patrick): Alles muss auf möglichst jedem Vanilla-Server mit aktiviertem Rust+ laufen. Keine Funktion setzt Oxide/uMod-Plugins, RCON oder Absprachen mit Serverbetreibern voraus.
- **BM-Modul im MVP, aber abschaltbar.** Ohne Token läuft der Rest weiter (Rust+, A2S, optional Steam Web API). BM braucht einen eigenen Token des Betreibers. Es ist die einzige Quelle für echte Online-Namen mit Spielzeit auf Servern mit `censorplayerlist` (z. B. RustForNoobs).
- **BM nur über die offizielle API**, nie die Website automatisiert abfragen (Bezahlschranke, Nutzungsbedingungen, Cloudflare).
- **Stack wie Piscord:** Node 22 + TypeScript, pnpm, SQLite (WAL) + Drizzle, zod.
- **Betrieb (Patrick, 2026-12-06):** eigener Dienst, der sich wie ein Client bei Piscord anmeldet; zuerst als systemd-Dienst auf dem Piscord-Host (z. B. `rust-companion@<instanz>` neben `piscord@<instanz>`, Verbindung über localhost), später zusätzlich als Docker-Container. Nur ausgehende Verbindungen (Piscord, Facepunch-Relay, Google MCS 5228, A2S/UDP, BM/Steam HTTPS), Datenordner mit SQLite. `@piscord/bot` kommt in beiden Fällen als Tarball (`piscord-bot-<Version>.tgz`). Änderungen an `piscord-prod` nur nach Patricks OK, Tests auf `piscord-test`.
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
