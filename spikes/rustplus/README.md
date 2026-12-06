# Spike: Rust+-Kopplung über das Relay

Wegwerf-Code für Phase 0.1 aus `docs/PLAN.md`. Prüft, ob wir ohne Browser-Erweiterung an den Rust+-Token kommen, Pushes empfangen und über das Facepunch-Relay mit einem Server sprechen. Geheimnisse liegen nur in `data/` (gitignored, Rechte 0600).

```bash
export PATH=$HOME/.local/node22/bin:$PATH
corepack pnpm install
corepack pnpm auth                 # Login-Adresse ausgeben
corepack pnpm auth '<Adresse>'     # Einmal-Code gegen Rust+-Token tauschen
corepack pnpm register             # FCM + Expo + Registrierung bei Facepunch
corepack pnpm listen               # Pushes empfangen; im Spiel ESC → Rust+ → Pair with server
corepack pnpm query                # Relay: getInfo, getTime, getTeamInfo, getMapMarkers, Geräte
corepack pnpm query --say "Test"   # zusätzlich Teamchat senden
```

`pnpm login` ist in pnpm belegt, deshalb heißt der Schritt `auth`.

## Ablauf

1. **Login:** `companion-rust.facepunch.com/login-direct?returnUrl=…` → Steam → Rücksprung nach `app.playrust.com/…#code=…`. Facepunch erlaubt als `returnUrl` nur `app.playrust.com` (andere Hosts → Umleitung auf `/login`), dort aber jeden Pfad. Wir zielen auf eine statische Datei, damit die Web-App den Code nicht selbst einlöst. `POST /login/exchange { code }` liefert SteamID und Token.
2. **Push:** Firebase-Installation + GCM-Check-in als Rust+-Android-App (`@liamcottle/push-receiver`), Expo-Token, `POST /api/push/register` mit dem Rust+-Token.
3. **Relay:** `wss://companion-rust.facepunch.com/socket/<id>?v=<ms>`, Subprotokolle `rustplus.auth.v1` + Base64url(Token), Origin `https://app.playrust.com`; Nachrichten wie bisher als Protobuf (`rustplus.proto` aus rustplus.js, MIT).

## Ergebnisse (2026-12-06, RustForNoobs Solo/Duo Monthly EU)

| Schritt | Ergebnis |
|---|---|
| Login per Einmal-Code (`login-direct` → `#code=` → `login/exchange`) | ✅ Token mit SteamID, 14 Tage gültig. Ohne Browser-Erweiterung, in jedem Browser |
| FCM/Expo-Registrierung, `api/push/register` (PushKind 3 = ExpoV2) | ✅ |
| Pairing-Push | ✅ kam mit 1–2 min Verzögerung; enthält **keine IP/Port** mehr, nur die Relay-ID (`id`), Name, Beschreibung, Bilder, `playerId`, `playerToken` |
| Relay-Verbindung | ✅ mit Rust+-Token als Subprotokoll und Origin `app.playrust.com` |
| `getInfo` | ✅ Name, Map, Größe, Seed, Wipe-Zeit, Spieler/Max (Queue-Feld fehlt, wenn leer) |
| `getTime` | ✅ Tageslänge, Sonnenauf-/-untergang, Uhrzeit |
| `getTeamInfo` | ✅ Mitglieder mit Name, SteamID, Position, online, lebt, Spawn-/Todeszeit, Leader, Kartennotizen |
| `getMapMarkers` | ✅ aber nur 2 Spieler-Marker (kein Event, keine Vending Machines zu dem Zeitpunkt) |
| `getEntityInfo` (2 Smart Alarms) | ✅ Typ Alarm |
| `getMap` (`pnpm map`, `pnpm map-render`) | ✅ JPEG 2875×2875 px (698 KB, 0,74 s) mit 500 px Meeresrand und 64 Monumenten (Typ + Position). Mit `sharp` lassen sich Raster, Monumente und Positionen darüberlegen |
| `sendTeamMessage` | ✅ erscheint im Teamchat **unter dem Namen des gekoppelten Spielers** (.psY), nicht als Bot; das Relay schickt die eigene Nachricht als `teamMessage`-Broadcast zurück |

Weitere Funde:

- **`rustplus.proto` ist veraltet:** Facepunch lässt proto2-`required`-Felder weg (z. B. `AppInfo.queuedPlayers`). Der Spike liest alle Felder als `optional`.
- **Benachrichtigungsverlauf `POST /api/history/read { AuthToken }`** (`pnpm history`): alle Pushes des Accounts der letzten Tage (hier 21 seit 01.12.) mit vollem `data`-Block, also auch Server- und Geräte-Pairings inkl. `playerToken`, Alarme („Your base is under attack!“), Team-Logins und Tode. Der Bot kann damit verpasste Alarme nachholen und bestehende Kopplungen übernehmen, ohne neu zu koppeln.
- Weitere Endpunkte der Web-App: `/api/syncData`, `/api/channel/…`, `/api/playerAuth/rustCompanion`, `/api/steamProfile`, `/api/push/unregister`, `/api/auth/invalidate` (nicht untersucht).

- **Handy-App läuft parallel:** Patricks Rust+-App hat die Pairing-Benachrichtigung um 18:42 ebenfalls bekommen. Der Bot ist ein zusätzlicher Empfänger und verdrängt die App nicht.

- **Karten-Raster:** `map-render` rechnet Planquadrate mit ~146,3 m je Feld (25×25 bei 3750). Gegen die Anzeige im Spiel noch abgleichen (Spike sagt L18, frühere Schätzung L19). Monumente bei (0,0) wie `DungeonBase` ausblenden, Namen bei gleicher Position zusammenfassen.

Offen: warum `getMapMarkers` keine Vending Machines liefert (Zeitpunkt oder Änderung bei Facepunch).
