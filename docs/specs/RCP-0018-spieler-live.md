---
id: RCP-0018
title: Spielerliste als Live-Karte im Info-Kanal
status: done
type: feature
priority: 2
depends_on: []
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0018: Spielerliste als Live-Karte im Info-Kanal

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, Antworten auf Rückfragen: „Alle drei planen, danach prod“; Spielerliste: „Alle Spieler mit Spielzeit“.)

## Akzeptanzkriterien

- Ist das Battlemetrics-Modul eingerichtet und dem aktiven Server zugeordnet, hält der Bot im Kanal der Rolle `info` eine eigene Nachricht „Spieler online“ aktuell, neben den Karten „Server“ und „Team“.
  - Sie listet alle online Spieler mit Namen und Spielzeit (wie `!rust players`), die längste Spielzeit zuerst.
  - Getrackte Spieler (RCP-0008) sind mit ihrer Tracker-Gruppe markiert.
  - Passt die Liste nicht in die Grenzen einer Nachricht, wird sie gekürzt und endet mit „… und <n> weitere“.
  - Die Überschrift nennt die Anzahl online und die Zeit des letzten Battlemetrics-Abrufs.
- Die Nachricht wird nach jedem Battlemetrics-Abruf aktualisiert, wenn sich etwas geändert hat.
- Sind die Battlemetrics-Daten veraltet oder fehlen sie, zeigt die Nachricht den letzten Stand mit Hinweis bzw. den Grund.
- Für Neustart, Kanalwechsel, gelöschte Nachricht und den Wechsel zwischen Karte und Text gelten dieselben Regeln wie bei der Karte „Server“ (RCP-0011).
- Ohne Battlemetrics-Modul, ohne Zuordnung oder ohne Kanal `info` gibt es diese Nachricht nicht.

## Nicht-Ziele

- Spielerliste ohne Battlemetrics (A2S liefert keine echten Namen).
- Buttons an der Liste (z. B. „Tracken“).
- Änderungen an `!rust players`.

## Schnittstelle RCP-0018-spieler

**Battlemetrics (`src/bm.ts`)**

- Neu: `BmModule.onlineList(): { serverName: string; at: number; players: { name: string; duration: string; groups: string[] }[] } | undefined` – letzter Stand des aktiven, zugeordneten Servers ohne neue Anfrage (wie `players()`), Reihenfolge wie `!rust players` (längste Sitzung zuerst), `duration` wie dort (`formatDuration`, ggf. `mind. …`), `groups` die Tracker-Gruppen des Spielers (leer, wenn nicht getrackt). `undefined` ohne Modul, ohne Zuordnung oder ohne Abruf.
- Neu: `BmModule.listReason(): string` – Grund wie in `players()` ohne Daten (z. B. `kein Server zugeordnet`, `noch keine Daten`, Pause wegen Limit/Ausfall).

**Spieler-Karte (`src/players.ts`, neu; `App.playersTick(): Promise<void>`)**

- `app.ts` ruft `playersTick` nach jedem `bmPoll()` (auch bei Fehler) sowie nach `connected`, Serverwechsel und `!rust bm` auf; Ticks laufen nacheinander. Ohne BM-Modul (`opts.bm` fehlt) oder ohne Kanal `info` tut der Tick nichts.
- Nachricht gemerkt in `rust_state`, Schlüssel `playersMessage`, JSON `{ channelId, messageId, relayId, cards }`; Neusenden/Bearbeiten/Fehler genau wie `infoMessage` (RCP-0011 samt Klarstellungen). Bearbeitet wird nur, wenn sich der Inhalt ändert.
- Gibt es keine Zuordnung für den aktiven Server (und es gab nie eine Liste), sendet der Tick nichts; eine schon vorhandene Nachricht zeigt dann den Grund.
- **Mit Karten**, eine Karte:
  - `title`: `Spieler online: <n> · <serverName>`.
  - `text`: je Spieler eine Zeile `<name> – <duration>`, getrackte mit ` (getrackt: <Gruppe>, <Gruppe>)`. Namen und Gruppen durch `neutral()`. Passt die nächste Zeile nicht mehr in 3800 Zeichen, endet der Text mit `… und <rest> weitere`.
  - `footer`: `Battlemetrics <HH:MM>` (Zeit `at`, Zeitzone der App). Ist der Stand älter als 5 min: `Letzter Stand <HH:MM>` und `tone: 'warning'`, sonst `tone: 'info'`.
  - Ohne Liste (Grund): `title` `Spieler online`, `text` = `listReason()`, `tone: 'warning'`, kein Footer.
- **Ohne Karten:** derselbe Inhalt als Text (Titel, Zeilen, Fußzeile).
- Leere Liste (0 online): `text` `Niemand online.`

**Tests**

- Einheit mit Fake-`Battlemetrics`, Fake-Chat mit/ohne `cards`, steuerbarer Uhr, echter SQLite: Karte und Text; Reihenfolge und Markierung getrackter Spieler; Kürzung mit `… und n weitere`; veralteter Stand; ohne Zuordnung/Grund; Bearbeiten nur bei Änderung; Neustart mit gemerkter Nachricht; Kanalwechsel; gelöschte Nachricht; ohne Modul und ohne Kanal `info`; Neutralisierung; Tick nach `bmPoll` auch bei Fehler.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0018-spieler`: `src/bm.ts` (`onlineList`, `listReason` – prüft zuerst die Zuordnung), `src/players.ts` (Karte „Spieler online“, `rust_state.playersMessage`), `src/app.ts` (`playersTick` nach jedem `bmPoll`, auch bei Fehler, sowie nach `connected`, Serverwechsel und `!rust bm`).
- Tests: Tester `test/rcp-0018-spieler.test.ts` (38). Keine bestehenden Tests geändert.
- Review (opus): Runde 1 REQUEST_CHANGES – doppelte Neutralisierung (`<@` wurde zu `< @`), Nachricht trotz fehlender Zuordnung bei Fehler der Server-Suche, Kürzung in O(n²); ein Testfehler (Spielzeit). Gegenprobe: zwei neue Tests rot auf dem Stand vor dem Fix. Runde 2 (Delta) APPROVE. Offen: gemeinsamer Helfer für gemerkte Nachrichten (info/team/players).
- Auslegung: Bei Zuordnung ohne Daten zeigt die Nachricht den Grund („noch keine Daten“).
- Auf `ship/RCP-0018`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 959/959 grün.
