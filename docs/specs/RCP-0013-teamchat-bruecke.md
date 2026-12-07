---
id: RCP-0013
title: Teamchat-Brücke zwischen #rust-team und dem Spiel
status: done
type: feature
priority: 2
depends_on: [RCP-0012]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0013: Teamchat-Brücke zwischen #rust-team und dem Spiel

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Nachrichten aus dem Teamchat im Spiel erscheinen im Kanal der Rolle `team` als `<Spielername>: <Text>`.
- Nachrichten von Mitgliedern im Kanal `team` gehen über den Haupt-Account (RCP-0003) in den Teamchat im Spiel, und zwar als `[<Piscord-Name>] <Text>`.
  - Ausgenommen sind Befehle mit `!` und Nachrichten von Bots.
  - Ist der Text länger als im Spiel erlaubt, wird er gekürzt.
  - Ohne Verbindung zum Spiel antwortet der Bot mit dem Grund (wie `!rust status`), ohne Nachricht im Spiel.
- Nachrichten, die der Bot selbst ins Spiel geschickt hat, kommen nicht als Echo zurück in den Kanal.
- Erwähnungen und Steuerzeichen aus dem Spiel werden neutralisiert (wie in RCP-0005).

## Nicht-Ziele

- Befehle im Spielchat (`!pop` usw., eigene Spec).
- Clan-Chat.
- Anhänge und Bilder.
- Nachholen von Nachrichten aus der Zeit, in der der Bot nicht lief.

## Notizen

- Rust+ `sendTeamMessage` (`AppSendMessage`) und die Nachricht `teamMessage` (`AppNewTeamMessage`), `getTeamChat` (`proto/rustplus.proto`). Die Längengrenze im Spiel prüft der Orchestrator live.

## Schnittstelle RCP-0013-chat

**Chat (`src/chat.ts`, `src/piscord-chat.ts`)**

- `ChatMessage` bekommt `bot?: true`. Es ist gesetzt, wenn der Absender in Piscord ein Bot ist (`MemberDto.bot`, aus Welcome und `member.updated`). Eigene Nachrichten des Bots kommen wie bisher gar nicht an.

**Rust+ (`src/servers.ts`)**

- Broadcasts kommen weiter über `onBroadcast` (RCP-0012). `app.ts` gibt sie an Team-Modul und Brücke weiter.
- Neu: `ServerLink.playerId(): string | undefined` liefert die SteamID (`playerId`) des Accounts der bestehenden Verbindung zum aktiven Server, ohne Verbindung `undefined`.

**Brücke (`src/teamchat.ts`, neu)**

- Spiel → Piscord:
  - Ein Broadcast `{ teamMessage: { message: { steamId, name, message, color, time } } }` geht als Textnachricht `<Name>: <Text>` in den Kanal `team` (`app.channelFor('team')`). Name: `neutral(name, 50)`, Text: `neutral(message, 500)`. Ist der Text danach leer, wird nichts gesendet.
  - Ohne Kanal `team` wird nichts gesendet. Fehler beim Senden werden protokolliert (`teamchat`).
  - Nach jeder neuen Verbindung (`connected`) ruft die Brücke einmal `servers.request({ getTeamChat: {} })` auf (damit der Server Teamchat-Broadcasts schickt). Die Antwort wird nicht in den Kanal übernommen (kein Nachholen). Ein Fehler dabei wird protokolliert.
- Piscord → Spiel:
  - Betroffen sind Nachrichten im Kanal `team`, nicht in DMs, ohne `bot`, deren Inhalt nach `trim()` nicht leer ist und nicht mit `!` beginnt. Befehle (`!rust …`) laufen unverändert über die bisherigen Befehle.
  - Text im Spiel: `[<Piscord-Name>] <Text>`. Name: `chat.memberName(author)`, ohne Namen die ersten 8 Zeichen des Fingerprints. Text und Name laufen durch `printable(…)` (eine Zeile).
  - Höchstens 128 Zeichen (Unicode-Codepunkte). Ist der Text länger, wird er auf 127 Zeichen gekürzt und `…` angehängt.
  - Gesendet wird mit `servers.request({ sendTeamMessage: { message } })`.
  - Ist `servers.connected()` falsch, antwortet der Bot im Kanal `team` mit `Nicht ins Spiel gesendet: <Grund>`. Grund: die Zeile `Rust+: …` aus `statusLines()` ohne `Rust+: `, sonst `nicht verbunden`. Es geht keine Anfrage raus.
  - Wirft `request`, antwortet der Bot mit `Nicht ins Spiel gesendet: Server antwortet nicht` und protokolliert den Fehler.
  - Mehrere Nachrichten gehen in der Reihenfolge ihres Eintreffens ins Spiel.
- Kein Echo:
  - Die Brücke merkt sich jeden ins Spiel gesendeten Text mit der SteamID aus `servers.playerId()` und dem Zeitpunkt.
  - Ein Broadcast `teamMessage` mit derselben SteamID und genau diesem Text innerhalb von 60 s danach geht nicht in den Kanal; der gemerkte Eintrag wird dabei verbraucht (je gesendetem Text höchstens ein Broadcast unterdrückt).
  - Andere Nachrichten desselben Spielers (er tippt selbst im Spiel) gehen normal in den Kanal.

**Tests**

- Einheit mit Fake-Relay (Broadcasts `teamMessage`, Antworten auf `sendTeamMessage`/`getTeamChat`), Fake-Chat (mit `bot`), steuerbarer Uhr, echter SQLite. Abzudecken:
  - Spiel → Kanal mit Neutralisierung (`<@`, Steuerzeichen, Zeilenumbrüche), ohne Kanal `team`, leerer Text;
  - `getTeamChat` nach `connected`, Verlauf wird nicht nachgeholt;
  - Kanal → Spiel mit Piscord-Name, ohne Namen, Kürzung auf 128, mehrzeiliger Text;
  - ausgenommen: Befehle, Bots, DMs, andere Kanäle, leerer Text;
  - ohne Verbindung (Antwort mit Grund, keine Anfrage), `request` wirft;
  - Echo unterdrückt, gleicher Text zweimal gesendet (zwei Echos unterdrückt, das dritte nicht), nach 60 s nicht mehr unterdrückt, eigene Nachricht desselben Spielers im Spiel kommt durch, gleicher Text von anderer SteamID kommt durch;
  - Reihenfolge mehrerer Nachrichten.
- Live (Orchestrator): Nachrichten in beide Richtungen auf piscord-test; Längengrenze im Spiel prüfen.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0013-chat`:
  - `src/teamchat.ts` (neu): Brücke in beide Richtungen, Kürzung auf 128 Codepunkte, Antworten ohne Verbindung, Echo-Unterdrückung (Eintrag vor der Anfrage gemerkt, bei Fehler entfernt, abgelaufene Einträge beim Senden und beim Broadcast entfernt).
  - `src/chat.ts`/`src/piscord-chat.ts`: `ChatMessage.bot` aus dem Bot-Flag der Mitglieder.
  - `src/servers.ts`: `playerId()`.
  - `src/app.ts`: Broadcasts an Team und Brücke, Kanalnachrichten an die Brücke vor den Befehlen, `getTeamChat` nach jedem `connected`.
- Tests: Tester `test/rcp-0013-teamchat.test.ts` (27). Keine bestehenden Tests geändert.
- Review (opus): APPROVE ohne must-fix. Umgesetzt: should-fix (Echo-Liste auch beim Senden bereinigen). Offen:
  - Tests fehlen für `getTeamChat` nach Wiederverbinden, `!rust …` im Kanal `team` mit Antwort, Echo vor der Antwort auf `sendTeamMessage`, Bot-Flag im echten `PiscordChat`.
  - Live prüfen, ob Rust das Echo unverändert zurückgibt (128 Zeichen, Emoji, `<3`, `<b>x</b>`). Weicht es ab, legt die Spec den Vergleich neu fest.
  - nit: Piscord-Name begrenzen, leeren Namen durch Fingerprint ersetzen; `channelFor()` erst nach der Inhaltsprüfung.
  - Hinweis für eine Folge-Spec: Begrenzung von `sendTeamMessage` gegen Spam (Rust+-Tokens des Haupt-Accounts).
- Auf `ship/RCP-0013`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 718/718 grün.
- Live auf piscord-test:
  - Piscord → Spiel: „Test der Teamchat-Brücke, bitte ignorieren“ kam im Spiel als `[Prüfer] …` an; kein Echo in `#rust-team`.
  - Spiel → Piscord: `test` im Spiel erschien als `.psY: test`.
  - Noch nicht live: Längengrenze (128), Echo mit Emoji/`<…>`.
