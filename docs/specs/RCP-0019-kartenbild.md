---
id: RCP-0019
title: Kartenbild mit Raster, Team und Events
status: done
type: feature
priority: 2
depends_on: []
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0019: Kartenbild mit Raster, Team und Events

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, Antworten auf Rückfragen: „Alle drei planen, danach prod“; Kartenbild: „Befehl + Live in #rust-info“.)

## Akzeptanzkriterien

- `!rust karte` schickt ein Bild der Karte des aktiven Servers in den Kanal, in dem der Befehl steht (auch per DM).
- Im Kanal der Rolle `info` hält der Bot ein Kartenbild aktuell und erneuert es etwa alle 5 Minuten; dort steht immer nur ein Kartenbild des Bots.
- Auf dem Bild sind eingezeichnet:
  - das Raster mit Beschriftung wie im Spiel (Planquadrate wie RCP-0012);
  - die Team-Mitglieder mit Namen, online und offline unterscheidbar, tote Mitglieder erkennbar;
  - Cargo Ship, Patrol Helicopter, Chinook und verschlossene Kisten an den Oil Rigs (wie RCP-0014).
- Dazu steht die Uhrzeit des Stands; mit Karten als Karte mit dem Bild, sonst als Text mit dem Bild als Anhang.
- Ohne Verbindung zum Spiel antwortet `!rust karte` mit dem Grund (wie `!rust status`); das Bild im Kanal `info` bleibt beim letzten Stand und nennt den Grund.

## Nicht-Ziele

- Verkaufsautomaten, Spieler außerhalb des Teams, Explosionen und Monumentnamen auf dem Bild.
- Zoom, Ausschnitte oder interaktive Karte.
- Kartenbild auf anderen Servern als dem aktiven.

## Notizen

- Rust+ `getMap` liefert `jpgImage`, `width`/`height`, `oceanMargin` und `monuments` (`proto/rustplus.proto`); Marker aus `getMapMarkers`, Team aus `getTeamInfo`. Live gemessen 2026-12-07 (RustForNoobs): Bild 2875 × 2875, `oceanMargin` 500, `mapSize` 3750.
- `@piscord/bot`: `bot.upload(channelId, { name, mime, data })` liefert eine Anhang-ID für `message.send { attachments }`; Karten können ein Bild aus einem Upload zeigen (PSC-0015). Ob Bots Anhänge beim Bearbeiten ersetzen können und wie alte Uploads aufgeräumt werden, klärt die Umsetzung (sonst neu senden und die alte Nachricht löschen).
- Das Zeichnen auf das Bild braucht eine Bildbibliothek; die Wahl (Abhängigkeit, Lizenz, native Teile im Release-Tarball) ist eine Architekturentscheidung der Umsetzung und wird vorher mit Patrick geklärt.

## Schnittstelle RCP-0019-karte

**Entscheidungen (2026-12-07):** Bildbibliothek `@napi-rs/canvas` (MIT, fertige Binärdatei für Linux x64, mit Patrick abgestimmt), exakt gepinnt auf `1.2.1`. Schrift `assets/fonts/DejaVuSans-Bold.ttf` mit Lizenztext `assets/fonts/LICENSE-DejaVu.txt` (aus Debian `fonts-dejavu-core`), registriert über `GlobalFonts`. Piscord-Befund: `message.edit` kann keine Anhänge ändern; ein Kartenbild in einer Karte muss ein Anhang derselben Nachricht sein (`CardDto.image`). Das Löschen einer Nachricht löscht ihre Dateien (`deleteForMessage`).

**Chat (`src/chat.ts`, `src/piscord-chat.ts`)**

- Neu: `ChatPort.upload(channelId: number, file: { name: string; mime: string; data: Uint8Array }): Promise<string>` (über `bot.upload`, liefert die Anhang-ID).
- `send(…, extra?: { …; attachments?: string[] })`; `Card.image?: string` (Anhang-ID derselben Nachricht).

**Bild (`src/mapimage.ts`, neu)**

- `renderMap(input: { jpg: Uint8Array; width: number; height: number; oceanMargin: number; mapSize: number; team: { name: string; x: number; y: number; online: boolean; alive: boolean }[]; markers: { kind: 'cargo' | 'heli' | 'chinook' | 'crate'; x: number; y: number }[] }): Promise<Uint8Array>` – JPEG, Qualität 80, längste Seite höchstens 2048 px (verkleinert, wenn das Rust+-Bild größer ist).
- Weltkoordinaten → Bild: `px = oceanMargin' + x · (W − 2·oceanMargin') / mapSize`, `py = H − (oceanMargin' + y · (H − 2·oceanMargin') / mapSize)`, `W`/`H`/`oceanMargin'` nach der Verkleinerung.
- Raster: dieselben Zellen wie `gridLabel` (RCP-0012), dünne Linien, Beschriftung `<Buchstabe><Zahl>` oben links in jeder Zelle.
- Team: Punkt mit Namen (`printable(name, 32)`); online gefüllt, offline hohl; tot mit Kreuz.
- Marker: eigenes Symbol mit kurzer Beschriftung (`Cargo`, `Heli`, `Chinook`, `Kiste`). Kisten nur an Oil Rigs (wie RCP-0014, ≤ 200 m).

**Karten-Modul (`src/map.ts`, neu; `App.mapTick(): Promise<void>`)**

- Daten je Verbindung gemerkt (wie RCP-0014, `connectionId`): `getMap` (Bild, Monumente), `getInfo` (`mapSize`); je Bild frisch `getTeamInfo` und `getMapMarkers`.
- `!rust karte` (alle, Kanal oder DM): ohne Verbindung `Keine Karte: <Grund>` (Zeile `Rust+: …` aus `statusLines()`), bei Fehler `Keine Karte: Server antwortet nicht`. Sonst Bild hochladen und eine Nachricht im selben Kanal senden.
- Kanal `info`: `main.ts` ruft `mapTick` alle 5 min, die App zusätzlich nach `connected` und Serverwechsel. Gemerkt in `rust_state`, Schlüssel `mapMessage`, JSON `{ channelId, messageId, relayId, cards }`.
  - Verbunden: Bild hochladen, neue Nachricht senden, dann die gemerkte alte löschen (`NOT_FOUND`/`FORBIDDEN` gelten als gelöscht) und die neue merken.
  - Ohne Verbindung: kein neues Bild; die gemerkte Nachricht wird bearbeitet (Karte mit demselben `image` und Feld `Rust+: <Grund>`, `tone: 'warning'`; ohne Karten Text mit Grund). Gibt es noch keine, passiert nichts.
  - Ohne Kanal `info` nichts.
- Nachricht mit Karten: eine Karte `title` `Karte: <Servername>`, `image` = Anhang-ID, `footer` `Stand HH:MM` (Zeitzone der App), `tone: 'info'`; die Anhang-ID steht auch in `attachments`. Ohne Karten: Text `Karte: <Servername> · Stand HH:MM` mit dem Bild als Anhang.
- Dateiname `karte-<HHMM>.jpg`, MIME `image/jpeg`.

**Release (`scripts/build-release.sh`)**

- `assets/` kommt mit in den Tarball; von `@napi-rs/canvas` bleibt nur das Paket für `linux-x64-gnu`. Der Smoke-Test im Skript lädt `@napi-rs/canvas` einmal.

**Klarstellungen nach dem Review (2026-12-07)**

- `!rust karte` steht in `!rust help` (Gruppe Server).
- Kann die alte Kartennachricht im Kanal `info` nicht gelöscht werden (anderer Fehler als `NOT_FOUND`/`FORBIDDEN`), merkt der Bot sie und versucht es bei jedem Tick erneut, bis sie weg ist; es bleibt am Ende genau ein Kartenbild.
- `!rust karte` und der Tick laufen nacheinander (eine Warteschlange, immer nur ein Bild gleichzeitig in Arbeit).
- `!rust karte` im Kanal `info` sendet kein zweites Bild, sondern erneuert dort das Kartenbild (wie ein Tick).
- Ohne aktiven Server wird die gemerkte Kartennachricht wie ohne Verbindung mit dem Grund bearbeitet; ohne Verbindung wird nur bearbeitet, wenn sich der Grund ändert.
- Scheitert Hochladen oder Senden bei `!rust karte`, antwortet der Bot `Keine Karte: Hochladen fehlgeschlagen`.

**Tests**

- `renderMap` mit kleinem synthetischem JPEG: Ergebnis ist ein gültiges JPEG mit erwarteter Größe; an der Position eines Team-Mitglieds bzw. Markers unterscheidet sich die Farbe vom Hintergrund; Verkleinerung über 2048 px.
- Modul mit Fake-Relay (`getMap` mit kleinem JPEG, `getInfo`, `getTeamInfo`, `getMapMarkers`) und Fake-Chat mit `upload`: `!rust karte` (Kanal, DM, ohne Verbindung, Fehler), Info-Kanal (neu senden + alte löschen, ohne Verbindung bearbeiten, Neustart mit gemerkter Nachricht, ohne Kanal), Karte und Text.
- `PiscordChat` gegen echtes Piscord (nur mit `RC_TEST_PISCORD_REPO`): `upload` + `send` mit Anhang und Karte mit `image`.
- Release: `scripts/build-release.sh` baut, der Tarball enthält die Schrift und lädt `@napi-rs/canvas`.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0019-karte`:
  - Abhängigkeit `@napi-rs/canvas` 1.2.1 (exakt), Schrift `assets/fonts/DejaVuSans-Bold.ttf` mit Lizenz.
  - `src/chat.ts`/`src/piscord-chat.ts`: `upload`, `attachments`, `Card.image`.
  - `src/mapimage.ts` (`renderMap`), `src/map.ts` (`!rust karte`, Kartenbild im Kanal `info`, `rust_state.mapMessage` mit `stale`/`why`), `src/app.ts`, `src/main.ts` (5 min), `src/help.ts` (`!rust karte`).
  - `scripts/build-release.sh`: `assets/` im Tarball, nur `canvas-linux-x64-gnu`, Smoke-Test rendert ein Bild. Tarball ~29 MB (vorher ~14 MB).
- Tests: Tester `test/rcp-0019-mapimage.test.ts`, `test/rcp-0019-karte.test.ts`, `test/rcp-0019-piscord.test.ts`, `test/rcp-0019-release.test.ts` (nur mit `RC_TEST_RELEASE=1`); Implementierer `test/rcp-0019-impl-mapimage.test.ts`. Bestehende Fake-Chats um `upload` ergänzt; `test/rcp-0017-hilfe.test.ts` um `!rust karte` in der Befehlsliste (gewollte Änderung).
- Review (opus):
  - Runde 1: REQUEST_CHANGES – `!rust karte` fehlte in der Hilfe; nach einem Löschfehler blieben zwei Kartenbilder; wirkungslose Zeile im Release-Skript; `!rust karte` lief parallel zum Tick; ohne aktiven Server keine Bearbeitung. Dazu Testlücken (Fehlerpfade, Release). Klarstellungen in der Spec.
  - Gegenprobe: 10 der 16 neuen Tests rot auf dem Stand vor dem Fix; die 6 grünen sichern vorher schon richtiges Verhalten, jeder Befund hat einen vorher roten Test.
  - Runde 2 (Delta): keine Befunde an der Implementierung; ein Testfehler (`getMap` wird je Verbindung gemerkt).
  - Abweichung vom Ablauf: Statt zu blockieren wurde nur dieser Test gezielt korrigiert (wie RCP-0011/RCP-0015).
  - Offen (nit): `getMap` wird von Events und Karte je Verbindung getrennt geholt.
- Auf `ship/RCP-0019`: Format, Lint und Typecheck Exit 0; `RC_TEST_RELEASE=1 RC_TEST_PISCORD_REPO=… pnpm test` 1025/1025 grün (inkl. Release-Test).
