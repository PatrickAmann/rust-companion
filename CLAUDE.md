# CLAUDE.md – rust-companion

Rust+-Companion-Bot für Piscord (Vorbild RustPlusPlus). Plan: `docs/PLAN.md` · Datenquellen: `docs/RESEARCH-datenquellen.md` · Zielbild: `docs/mockups/` (Specs haben Vorrang).

## Arbeitsregeln

- Privates Projekt: Autor `mail@paddi.org`. Conventional Commits, kleine Commits.
- Generisch für jeden Vanilla-Server mit Rust+: keine Abhängigkeit von Serverplugins (Oxide/uMod), RCON oder Serverbetreibern.
- Battlemetrics ist ein abschaltbares Modul (eigener API-Token, nur offizielle API, nie die Website); der Rest läuft über Rust+, A2S und Steam Web API.
- Keinen RustPlusPlus-Code übernehmen ohne Rücksprache (GPL-3.0).
- Piscord-seitige Änderungen (Bot-API) gehören ins Piscord-Repo `~/projects/private/piscord` und laufen dort über `/plan` und `/ship`.
- Keine stillen Architekturentscheidungen; offene Fragen stehen in `docs/PLAN.md`.

## Wissen

- Rust+ läuft seit 2026-11-05 nur noch über das Facepunch-Relay `wss://companion-rust.facepunch.com/socket/<relayServerId>` (Auth-Token nötig). Pairing-Notifications enthalten keine IP/Port mehr.
- A2S_PLAYER liefert bei Rust nur zufällige Ersatznamen; nur Anzahl und Sitzungsdauern sind brauchbar.
- Query-Port ≠ Game-Port (z. B. Game 28010, Query 28015). `tools/a2s_probe.py <ip:port>` zum Testen.

## Befehle

Vorher: `export PATH=$HOME/.local/node22/bin:$HOME/.local/bin:$PATH` (Node 22, pnpm über corepack), einmalig `pnpm install --frozen-lockfile`. Prozesstests starten `dist/main.js`: vor `vitest` direkt erst `pnpm build` (`pnpm test` baut selbst).

- Gezielter Test (eine Datei oder ein Testname): `pnpm exec vitest run <datei-oder-namensteil>` bzw. `pnpm exec vitest run -t "<name>"` (~2 s)
- Volle Testsuite: `pnpm test` (baut vorher; ~10 s, Stand RCP-0001)
- Lint/Format ohne Schreibzugriff: `pnpm format:check && pnpm lint && pnpm typecheck` (~3 s)
- Build: `pnpm build` (`tsc` → `dist/`, ~3 s); Start: `pnpm start` (Konfiguration über `RC_*`, siehe `deploy/README.md`)
- Release-Tarball bauen: `scripts/build-release.sh [<ausgabeordner>]` (Standard `release/`; Tarball + `.sha256`, ~14 MB)
- Piscord-Tarball aktualisieren: `scripts/update-piscord-bot.sh <pfad-zum-piscord-repo>`
- Neue Migration nach Schema-Änderung: `pnpm db:generate`
- Integrationstest gegen echtes Piscord nur mit `RC_TEST_PISCORD_REPO=<piscord-checkout>`

Release: `version` in `package.json` anheben, committen, Tag `v<version>` pushen (erst nach Rückfrage, das Repo ist öffentlich). `.github/workflows/release.yml` prüft Tag = Version, läuft Format/Lint/Typecheck/Tests, baut den Tarball und legt das GitHub-Release an (Assets: Tarball, `.sha256`, `install.sh`). `workflow_dispatch` baut nur ein Artefakt. Installation/Update auf dem Host: `deploy/install.sh` (Node der passenden Hauptversion muss dort vorhanden sein, siehe `deploy/README.md`).

Außerhalb des Gerüsts (geprüft 2026-12-06):

- Rust+-Spike: `cd spikes/rustplus && corepack pnpm typecheck` (~1 s); Ablauf in `spikes/rustplus/README.md`
- A2S-Abfrage: `python3 -I tools/a2s_probe.py <ip:queryport>` (wenige Sekunden je Server)
- Rust+-Kopplung per DM (`!rust link`, `!rust unlink`, `!rust accounts`): Token und Push-Zugangsdaten stehen nur in der Tabelle `accounts` (Datenordner), nie in Chat oder Log. Je Kopplung stehen die letzten 200 Push-IDs in `accounts.push_ids` und gehen beim Start an Google (`persistentIds`); `@liamcottle/push-receiver` hat keine Typen (Einbindung per `createRequire`, wie im Spike). Der echte Facepunch-Weg ist nicht automatisiert testbar.
- Server und Verbindung (`!rust server`, `!rust server use <n>`, `!rust main @Mitglied`, `!rust status`): Pairing-Pushes und Facepunchs Verlauf füllen die Tabellen `servers`, `server_players` (Spieler-Token je Account und Server: Geheimnis), `devices` und `rust_state` (`activeServer`, `mainAccount`). `src/servers.ts` wählt den Haupt-Account (gesetzter, sonst der am frühesten gekoppelte Account, `accounts.linked_at`) und hält die Relay-Verbindung zum aktiven Server samt Wiederverbinden (5/15/60 s). Protokoll in `proto/rustplus.proto` (rustplus.js, MIT, Lizenztext `proto/LICENSE-rustplus`).
- Kanalzuordnung (`!rust setup [<rolle> …]`, Rollen `info`, `alarme`, `events`, `geraete`, `team`): Admins/Moderatoren ordnen den Kanal, in dem sie schreiben, einer Rolle zu (Tabelle `channel_roles`); ohne Zuordnung gilt ein sichtbarer Kanal `rust-<rolle>`. Der Bot legt keine Kanäle an und sieht private Kanäle nur, wenn er in deren Zugangsliste steht. Andere Specs holen den Kanal über `app.channelFor(role)`.
- Battlemetrics-Modul (nur mit `RC_BM_TOKEN`; `!rust bm [<id|url>]`, `!rust players`, `!rust track <ref> [<Gruppe>]`, `!rust untrack <ref>|<Gruppe> alle`, `!rust tracked`): `src/bm.ts` ordnet dem aktiven Server einen BM-Server zu (Tabelle `bm_servers`, Namenssuche oder von Hand), `app.bmPoll()` fragt alle 60 s `server(id)` ab und meldet Login/Logout/Namenswechsel getrackter Spieler (Tabelle `bm_tracked`, nach BM-Spieler-ID) im Kanal `events`. Basic-Token liefert keinen Namensverlauf und keine SteamID; der Sitzungsbeginn ist `attributes.updatedAt` des Spielers. Limit 300/min, bei 429 und Ausfall pausiert der Abruf (`Retry-After`, sonst 1/2/4 … 15 min). Bei `track` sind reine Ziffern unter 100000 immer Listennummern von `!rust players` (passt sie nicht: „nicht gefunden“, keine Anfrage), kleinere BM-IDs nur per URL; `untrack` zählt in der Trackerliste. Gruppennamen mit Leerzeichen in Anführungszeichen. Entfällt das erste Mitglied einer Gruppe, rückt die Gruppe in der Reihenfolge von `!rust tracked` nach (Reihenfolge = ältestes verbleibendes Mitglied je Gruppe, kleinste `id`; bekannte Abweichung von „Reihenfolge ihres Anlegens“). Port `src/battlemetrics/ports.ts`, echte API `src/battlemetrics/api.ts`. Raid-Alarme (RCP-0009) tragen die Zeilen „Getrackte Gegner online“ und „Zuletzt eingeloggt“ aus `alarmLines` (nur letzter Stand, Daten über 5 min alt: „Battlemetrics: keine aktuellen Daten“; Ergänzungen bauen die Nachricht mit frischen Zeilen neu; verpasste Alarme ohne).
- Karten und Alarm-Priorität (RCP-0010): `src/cards.ts` (`fitCards`, `cardModes`). Karten gehen nur, wenn `chat.capabilities()` `cards` enthält, die Alarm-Priorität (Raid-Alarm und Test-Alarm im Kanal `alarme`) nur mit `alarms`; sonst bleibt es beim bisherigen Text (der Piscord-Server meldet die Fähigkeiten im Welcome, Fakes ohne `capabilities` gelten als ohne). Karten: Raid-/Test-Alarm, verpasste Alarme, `!rust status`/`players`/`tracked`; Login/Logout/Namenswechsel und alles übrige bleibt Text. Festlegungen: `!rust status` zeigt „verbunden seit …“ als Feld `Verbunden seit`; Zeilen ohne `: ` werden in Karten zum Feld `Hinweis`. `fitCards` lässt leere oder nicht passende Teile weg (Piscord lehnt leere `text`/`footer`/Felder ab). Lehnt der Server die Karte eines Raid-/Test-Alarms mit `BAD_REQUEST` ab, geht der Text (Log `alarm`); Ergänzungen folgen dem tatsächlich gesendeten Modus.
- Info-Karte (RCP-0011): `src/info.ts` hält im Kanal `info` eine Karte „Server“ (ohne `cards`: Text) durch Bearbeiten aktuell (`app.infoTick()`: `main.ts` alle 60 s, außerdem nach `connected` und `!rust server use`); die Nachricht steht in `rust_state.infoMessage`, fehlt sie oder wirft das Bearbeiten, wird neu gesendet. Daten über `ServerLink.request` (`getInfo`/`getTime`), ohne Verbindung letzter Stand plus Grund. FPS/Entities aus A2S_RULES (`src/a2s.ts`, `node:dgram`, 3 s) nur mit Battlemetrics-Adresse (`BmModule.address`: `ip`/`portQuery` aus dem letzten Abruf).
- Team (RCP-0012): `src/team.ts` hält im Kanal `info` eine zweite Karte „Team“ (ohne `cards`: Text; Nachricht in `rust_state.teamMessage`, Neusenden wie bei der Info-Karte, Bearbeiten bei Änderung, sonst alle 5 min) und meldet im Kanal `team` online/offline, Tod mit Planquadrat (`gridLabel`, Raster `floor(mapSize / 146.3)`), Respawn, Leader, Beitritt/Austritt und Namenswechsel. `app.teamTick()`: `main.ts` alle 15 s, außerdem nach `connected` und `!rust server use`; Broadcast `teamChanged` über `onBroadcast` von `createServerLink`. Der erste Stand nach Start oder Serverwechsel wird nur übernommen (Stand nur im Speicher, keine Nachmeldung).
- Teamchat-Brücke (RCP-0013): `src/teamchat.ts` verbindet den Kanal `team` mit dem Teamchat im Spiel. Spiel → Kanal als `<Name>: <Text>` (Broadcast `teamMessage`, neutralisiert; nach `connected` einmal `getTeamChat`, damit der Server Broadcasts schickt, ohne Nachholen). Kanal → Spiel als `[<Piscord-Name>] <Text>` über den Haupt-Account (`sendTeamMessage`, höchstens 128 Zeichen, eine Zeile, in Reihenfolge); nicht für `!`-Befehle, Bots (`ChatMessage.bot`) und DMs; ohne Verbindung Antwort `Nicht ins Spiel gesendet: <Grund>`. Echo: gesendete Texte merkt sich die Brücke mit `ServerLink.playerId()` 60 s, ein passender Broadcast wird einmal verworfen.
- Geräte (RCP-0015): `src/devices.ts` hält im Kanal `geraete` je Gerät des aktiven Servers (Smart Switch, Smart Alarm, Storage Monitor) eine Karte (ohne `cards`: Text; mit der Fähigkeit `buttons` samt Buttons `geraet:<entityId>:an|aus|name`); die Nachricht steht in `devices.channel_id/message_id/display`, Neusenden wie bei der Info-Karte, Bearbeiten nur bei Änderung. `app.devicesTick()`: `main.ts` alle 60 s, außerdem nach `connected`, `!rust server use` und Geräte-Kopplung; `getEntityInfo` je Gerät (Fehler `Relay-Fehler` = „nicht erreichbar“), Broadcast `entityChanged` und Raid-Alarm-Push (`devices.alarmed`, setzt `last_triggered`) aktualisieren sofort. Button-Druck (`ChatPort.onInteraction`/`respond`) schaltet über den Haupt-Account (8 s Frist) und läuft ohne Warteschlange. Befehle `!rust geraete`, `!rust geraet <n> name <Name>`, `!rust geraet <n> entfernen` (Admins, Moderatoren); Nummer = Position unter den Geräten des aktiven Servers (`rowid`); Karten von Geräten anderer Server löscht der nächste Tick.
- Events (RCP-0014): `src/events.ts` fragt per `app.eventsTick()` (`main.ts` alle 15 s) `getMapMarkers` des aktiven Servers ab und meldet im Kanal `events` Cargo Ship (erschienen/verlassen), Patrol Helicopter (erschienen, abgeschossen = neue Explosion höchstens 500 m von der letzten Heli-Position, sonst verlassen), Chinook und neue Kisten höchstens 200 m an `large_oil_rig`/`oil_rig_small` (Monumente aus `getMap`, Planquadrat per `gridLabel` oder „auf See“). Der erste Stand je Verbindung (`events.connected()` in `onConnected`, `events.switched()` nach `servers.use`) wird nur übernommen; Stand nur im Speicher.

## Repo-Layout

- `src/main.ts` Prozess (Konfiguration, Signale, Exit-Codes) · `src/app.ts` Bot-Logik (`createApp`) · `src/chat.ts` `ChatPort` · `src/channels.ts` Kanalrollen · `src/piscord-chat.ts` `ChatPort` über `@piscord/bot` · `src/config.ts` Umgebungsvariablen · `src/log.ts` Log-Zeilen (`log(area, text)`) · `src/db/` Drizzle-Schema (`accounts`, `channel_roles`) und `openDb` · `src/servers.ts` Server, Haupt-Account, Relay-Verbindung · `src/bm.ts` Battlemetrics-Modul · `src/info.ts` Info-Karte · `src/team.ts` Team · `src/teamchat.ts` Teamchat-Brücke · `src/events.ts` Events-Kanal · `src/devices.ts` Geräte-Karten · `src/a2s.ts` A2S · `src/battlemetrics/` Port und API · `src/rustplus/` Ports (`ports.ts`) und echte Umsetzung gegen Facepunch/FCM/Expo (`facepunch.ts`) und Relay (`relay.ts`)
- `drizzle/` Migrationen (eingecheckt) · `proto/` Rust+-Protobuf · `vendor/` `@piscord/bot`-Tarball · `deploy/` systemd-Vorlage, `install.sh` und Installationsanleitung (englisch) · `scripts/` Hilfsskripte · `spikes/`, `tools/` Experimente (nicht in Lint/Format/tsc)

## Specs

- Präfix: `RCP`
- Ordner: `docs/specs`
