---
id: RCP-0010
title: Karten und Alarm-Priorität aus Piscord übernehmen
status: done
type: feature
priority: 1
depends_on: [RCP-0009]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0010: Karten und Alarm-Priorität aus Piscord übernehmen

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Der Raid-Alarm kommt als Karte mit der Tonfarbe `danger`. Titel: Alarmname und Server. Felder: Text des Alarms, Uhrzeit, Team online, getrackte Gegner (RCP-0009), zuletzt eingeloggt. Die Erwähnungen des Teams bleiben im Nachrichtentext.
- Der Raid-Alarm geht als Alarm-Nachricht (Piscord-Priorität `alarm`) in den Kanal der Rolle `alarme`. Damit bekommt jedes Mitglied, das den Kanal sieht, die Benachrichtigung, auch ohne Erwähnung. Das gilt für den echten Alarm und für `!rust alarm test`. Der Test-Alarm ist als Test erkennbar (Titel und Tonfarbe `info`).
- Die Ergänzung bei erneuter Auslösung (RCP-0005, RCP-0009) bearbeitet die Karte und schickt keine neue Nachricht. Ein „(bearbeitet)“ erscheint dabei nicht.
- Verpasste Alarme (RCP-0005) kommen als Karte mit der Tonfarbe `warning`, ohne Alarm-Priorität.
- Geht der Alarm per DM, weil kein Kanal `alarme` zugeordnet ist, erscheint er dort als Karte ohne Alarm-Priorität. Die Erwähnung entfällt in diesem Fall.
- `!rust status`, `!rust players` und `!rust tracked` antworten mit Karten. Den Inhalt behalten sie (RCP-0001 bis RCP-0008), lange Listen werden auf mehrere Felder bzw. Karten verteilt, innerhalb der Grenzen von Piscord.
- Login, Logout und Namenswechsel getrackter Spieler (RCP-0008) bleiben kurze Textnachrichten.
- Der Bot nutzt das aktuelle `@piscord/bot` mit Karten und Alarm-Priorität. Kann der Piscord-Server keine Karten oder Alarm-Nachrichten, sendet der Bot den bisherigen Text, damit der Alarm nie verloren geht.

## Nicht-Ziele

- Buttons (Geräte-Spec, nach PSC-0017).
- Neue Inhalte; es ändert sich nur die Darstellung.
- Bilder in Karten.

## Notizen

- Piscord, gelesen am 2026-12-07 im Piscord-Repo:
  - PSC-0015 Karten: `CardDto { title, text?, fields?, image?, footer?, timestamp?, tone? }`, Grenzen: 10 Karten, 25 Felder, Feldwert 1024 Zeichen, gesamt 12 000. Bots bearbeiten ohne Hinweis und mit eigenem Limit für Bearbeitungen.
  - PSC-0016 Alarm: `message.send { priority: 'alarm' }`, nur für Bots.
  - Beide sind `done`, ein Piscord-Release damit steht aus. piscord-test und piscord-prod brauchen eine Piscord-Version mit diesen Specs.
- Das Tarball von `@piscord/bot` wird mit `scripts/update-piscord-bot.sh` aktualisiert.

## Schnittstelle RCP-0010-karten

**Abhängigkeit:** `vendor/piscord-bot-0.28.0.tgz` wurde aus Piscord-`main` gebaut (Commit 7472fbd, enthält PSC-0015/16). Die Version heißt noch 0.28.0, das Release steht aus. piscord-test läuft mit Piscord 0.28.0 **ohne** Karten. Dort greift der Rückfall auf Text.

**ChatPort (`src/chat.ts`)**

- Typen:
  - `CardField = { name: string; value: string; wide?: true }`
  - `CardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'`
  - `Card = { title: string; text?: string; fields?: CardField[]; footer?: string; timestamp?: number; tone?: CardTone }`
- `send(channelId: number, content: string, extra?: { cards?: Card[]; alarm?: boolean }): Promise<number>`
- `edit(messageId: number, content: string, extra?: { cards?: Card[] }): Promise<void>`
  - `cards` ersetzt die Karten; fehlt `extra`, bleiben vorhandene Karten unverändert.
  - `content` darf neben Karten leer sein.
- Optional `capabilities?(): ReadonlySet<string>`: die Fähigkeiten des Piscord-Servers aus dem Welcome (`capabilities`). Fehlt die Methode, gilt die Menge als leer.
- Die Fakes der bestehenden Tests haben keine `capabilities`. Für sie bleibt alles beim bisherigen Text, die bestehenden Tests bleiben unverändert.
- `PiscordChat` (`src/piscord-chat.ts`):
  - merkt sich `capabilities` je Welcome;
  - reicht `cards` und `priority: 'alarm'` an `message.send`/`message.edit` durch;
  - wirft nicht, wenn `extra` fehlt.

**Regel (App-weit)**

- Liefert `capabilities()` den Wert `cards`, senden bzw. bearbeiten die unten genannten Stellen Karten. Sonst senden sie den bisherigen Text, Zeichen für Zeichen wie heute.
- `alarm: true` wird nur gesetzt, wenn `capabilities()` den Wert `alarms` enthält. Mit `alarms`, aber ohne `cards`, geht der bisherige Text mit Alarm-Priorität raus.
- Karten werden vor dem Senden auf die Grenzen von Piscord gekürzt: 10 Karten, Titel 256 Zeichen, Text 4000, 25 Felder, Feldname 256, Feldwert 1024, Fußzeile 256, gesamt 12 000 Zeichen. Gekürzte Werte enden mit `…`. Dafür gibt es einen reinen Helfer `fitCards(cards: Card[]): Card[]` in `src/cards.ts` (exportiert).

**Raid-Alarm (`src/alarms.ts`), wenn Karten gehen**

- **Raid-Alarm (Push):**
  - `content`: die Erwähnungen `<@fp> …`, durch Leerzeichen getrennt, oder `''`.
  - Karte:
    - `title`: `Raid-Alarm: <Alarmname> auf <Server>`
    - `text`: der Alarmtext
    - `tone: 'danger'`, `timestamp: <Push-Zeit>`
    - Felder in dieser Reihenfolge: `Uhrzeit` (`HH:MM`), `Online im Spiel`, dann je Zeile aus `enemies` ein Feld. Feldname ist der Teil vor dem ersten `: `, der Rest der Wert, `wide: true`.
  - Im Kanal `alarme` mit `alarm` (siehe Regel).
- **Ergänzung:**
  - bearbeitet `content` und Karten;
  - zusätzliches Feld `Ausgelöst` mit dem Wert `<n>×, zuletzt HH:MM`;
  - frische `enemies`-Felder wie in RCP-0009.
- **`!rust alarm test`:** wie der Raid-Alarm, mit diesen Abweichungen:
  - `title`: `TEST – Raid-Alarm auf <Server>`
  - `text`: `Das ist ein Test, kein Angriff.`
  - `tone: 'info'`
  - Im Kanal mit `alarm`.
- **Verpasste Alarme:**
  - eine Karte mit `title` `Verpasste Alarme (Bot lief nicht)`, `tone: 'warning'`, kein `alarm`;
  - `text`: die bisherigen Zeilen `HH:MM <Titel> auf <Server>: <Text>`, durch Zeilenumbrüche getrennt.
- **DM (kein Kanal `alarme`):** dieselbe Karte, `content` `''`, kein `alarm`.

**Befehle (`src/app.ts`, `src/bm.ts`), wenn Karten gehen**

- `!rust status`: eine Karte mit `title` `rust-companion <version>`.
  - Jede bisherige Zeile der Form `<Name>: <Wert>` wird ein Feld.
  - Die übrigen Teile der ersten Zeile (Laufzeit, Piscord-Status) werden Felder `Laufzeit` und `Piscord`.
  - `tone`: `success` bei bestehender Verbindung zum Rust-Server, `warning` ohne, `neutral` ohne Server.
- `!rust players`:
  - eine Karte mit `title` `Online (Battlemetrics): <n> auf <BM-Name>`;
  - `text`: die bisherigen nummerierten Zeilen;
  - `footer`: `… <n> weitere` und/oder `Stand vor <dauer>`, falls vorhanden.
  - Bisherige Antworten ohne Liste („Battlemetrics ist nicht eingerichtet“, „noch keine Daten“ usw.) bleiben Text.
- `!rust tracked`:
  - je Gruppe eine Karte mit `title` `Tracker „<g>“: <x> von <y> online` und `text` mit den nummerierten Zeilen; die Nummerierung bleibt fortlaufend;
  - `tone`: `warning`, wenn jemand online ist, sonst `neutral`;
  - Hinweise wie `Stand vor …` oder `Battlemetrics: <Grund>` stehen in der Fußzeile der ersten Karte;
  - mehr als 10 Gruppen: Die 10. Karte heißt `… und <n> weitere Gruppen`.
  - „keine Spieler getrackt“ bleibt Text.
- Alle übrigen Antworten und Meldungen bleiben Text, darunter Login, Logout und Namenswechsel.

**Tests**

- Einheit mit Fake-Chat, der `capabilities` steuerbar anbietet und `extra` (Karten, `alarm`) aufzeichnet, steuerbarer Uhr und echter SQLite.
- Abzudecken:
  - Raid-Alarm, Ergänzung, Test-Alarm, verpasste Alarme, DM;
  - `status`, `players`, `tracked` als Karten;
  - die Rückfälle: ohne `cards`, mit `alarms` und ohne `cards`, ohne beides (Text Zeichen für Zeichen wie bisher);
  - `fitCards`-Grenzen;
  - Neutralisierung in Karten.
- `PiscordChat`: Durchreichen von `cards` und `priority` per Fake-`PiscordBot`, falls ohne Netz möglich, sonst im Integrationstest gegen ein Piscord aus `RC_TEST_PISCORD_REPO`, das auf `main` Karten kann.
- Live (Orchestrator):
  - auf piscord-test (Piscord 0.28.0, ohne Karten) der Rückfall auf Text;
  - Karten und Alarm-Priorität, sobald dort ein Piscord mit PSC-0015/16 läuft.

## Umsetzung

**2026-12-07 – abgeschlossen**

- **Einheit `RCP-0010-karten`:**
  - `src/chat.ts`: Typen `Card`, `extra`, `capabilities?`.
  - `src/piscord-chat.ts`: Fähigkeiten aus dem Welcome; `cards` und `priority` werden durchgereicht.
  - `src/cards.ts`: `fitCards` liefert nur für Piscord gültige Karten und kürzt an Graphem-Grenzen.
  - `src/alarms.ts`:
    - Raid-, Test- und verpasster Alarm als Karte.
    - `alarm` nur im Kanal.
    - Rückfall auf den bisherigen Text bei `BAD_REQUEST`.
    - Die Ergänzung behält den Modus, in dem gesendet wurde.
  - `src/app.ts` und `src/bm.ts`: Karten für status, players und tracked.
  - `src/servers.ts`: `connected()`.
  - `vendor/piscord-bot-0.28.0.tgz` aus Piscord-`main` (PSC-0015/16).
- **Tests:**
  - Tester: `test/rcp-0010-karten.test.ts`, `-fitcards`, `-piscord`.
  - Implementierer: `test/rcp-0010-impl-*.test.ts`.
  - Angepasst: `test/rcp-0001-geruest-integration.test.ts` liest die Karte; der alte Text-Zweig bleibt.
  - Gegenproben der Fix-Runden auf dem alten Stand rot: 10 bzw. 6 bzw. 1.
- **Review (opus):**
  - Runde 1: REQUEST_CHANGES. Ein leerer Alarmtext bzw. ein leerer Online-Name hätte zu BAD_REQUEST geführt und den Alarm verloren; `fitCards` erzeugte leere Teile; Rückfall auf Text bei Ablehnung gefordert.
  - Runde 2: APPROVE. Danach umgesetzt:
    - Der Text bleibt bei leeren Namen Zeichen für Zeichen wie bisher.
    - Eine Karte mit leerem Titel verwirft keine folgenden.
    - Rückfall auch für verpasste Alarme.
    - Die Ergänzung folgt dem Sendemodus.
- **Testlauf auf `ship/RCP-0010`:** Format, Lint, Typecheck mit Exit 0. `RC_TEST_PISCORD_REPO=… pnpm test` 549/549 grün, mit Integrationstests gegen Piscord-`main` mit Karten.
- **Live auf piscord-test (Piscord 0.28.0 ohne `cards`/`alarms`):** `!rust status`, `!rust tracked` und `!rust alarm test` antworten mit dem bisherigen Text, ohne Karten und ohne Priorität. Der Rückfall wirkt also.
- **Offen:**
  - Live-Prüfung von Karten und Alarm-Push, sobald ein Piscord-Release mit PSC-0015/16 auf piscord-test läuft.
  - `@piscord/bot` nach diesem Release neu einbinden (Versionsname).
  - nit aus dem Review: Eine Karte, die nur aus dem Titel `…` besteht, ist bei 1–2 Zeichen Restbudget möglich (gültig).

