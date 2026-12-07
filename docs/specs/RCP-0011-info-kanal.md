---
id: RCP-0011
title: Info-Kanal mit Live-Karte „Server“
status: done
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0011: Info-Kanal mit Live-Karte „Server“

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `info` hält der Bot eine Karte „Server“ für den aktiven Server aktuell, indem er seine eigene Nachricht bearbeitet. Inhalt:
  - Name;
  - Spieler / max. Spieler und Queue;
  - letzter Wipe mit Datum und „vor <Dauer>“;
  - Uhrzeit im Spiel mit „Tag in …“ bzw. „Nacht in …“;
  - Kartengröße und Seed;
  - Zeitpunkt der letzten Aktualisierung.
- Die Karte wird mindestens jede Minute aktualisiert, solange die Verbindung zum Server steht. Ohne Verbindung zeigt sie den Grund (wie `!rust status`) und den letzten bekannten Stand.
- Mit Battlemetrics-Modul und Zuordnung (RCP-0008) zeigt die Karte zusätzlich FPS und Anzahl der Entities aus der Steam-Server-Abfrage (A2S). IP und Query-Port kommen dabei von Battlemetrics. Ohne Modul, ohne Zuordnung oder ohne Antwort fehlen diese Zeilen.
- Nach einem Neustart bearbeitet der Bot dieselbe Karte weiter, statt eine neue zu senden. Fehlt die Nachricht oder ist der Kanal ein anderer, sendet er eine neue.
- Wechselt der aktive Server, zeigt die Karte den neuen.
- Ohne Kanal `info` gibt es keine Karte. Den Hinweis auf fehlende Kanäle gibt es schon (RCP-0004).

## Nicht-Ziele

- Vorhersage des nächsten Wipes.
- Serverbeschreibung und Bilder.
- Server-Änderungslog.
- Anonyme Statistik der Sitzungsdauern aus A2S (Mockup 02, später).

## Notizen

- Rust+ `getInfo` liefert `name`, `map`, `mapSize`, `wipeTime` (s), `players`, `maxPlayers`, `queuedPlayers`, `seed`, `salt` (`proto/rustplus.proto`, `AppInfo`). `getTime` liefert `dayLengthMinutes`, `timeScale`, `sunrise`, `sunset`, `time` (`AppTime`).
- A2S: `tools/a2s_probe.py`; FPS und Entities stehen in `A2S_RULES` (`fps`, `ent_cnt`, siehe `docs/RESEARCH-datenquellen.md`). Battlemetrics liefert `ip`, `port` und `portQuery` (Live-Befund RCP-0008).

## Live-Befunde (2026-12-07)

- Battlemetrics liefert für RustForNoobs `ip` 168.100.161.54, `port` 28019 und `portQuery` 28020.
- A2S gegen `168.100.161.54:28020` (`tools/a2s_probe.py`):
  - INFO enthält `name`, `players` 99 und `max` 150.
  - RULES enthält `fps` „105“, `fps_avg` „106“ und `ent_cnt` „209000“.
  - RULES braucht eine Challenge, Antworten können geteilt ankommen (Split-Pakete im Source-Format).

## Schnittstelle RCP-0011-info

**Rust+ (`src/servers.ts`)**

- `ServerLink.request(body: Record<string, unknown>): Promise<Record<string, unknown>>` schickt über die bestehende Verbindung zum aktiven Server und liefert die Antwort, z. B. `{ getInfo: {} }` → `{ info: {...} }` bzw. `{ getTime: {} }` → `{ time: {...} }`. Ohne Verbindung wirft sie `RustPlusError('UNAVAILABLE')`.

**A2S (`src/a2s.ts`, Port; echte Umsetzung mit `node:dgram`, im Test ein Fake)**

- `interface A2s { rules(host: string, port: number): Promise<Record<string, string>> }`.
  - Challenge und Split-Pakete wie in `tools/a2s_probe.py`.
  - Nach 3 s Abbruch mit Fehler.
- `AppOptions.a2s?: A2s`. `main.ts` übergibt die echte Umsetzung.

**Battlemetrics (`src/battlemetrics`, `src/bm.ts`)**

- `BmServer` bekommt `ip?: string` und `queryPort?: number` (aus `attributes.ip` und `attributes.portQuery`).
- `BmModule.address(relayId: string): { ip: string; queryPort: number } | undefined` gibt die Adresse aus dem letzten erfolgreichen Abruf zurück. Sie gilt nur für den aktiven Server mit Zuordnung, ohne neue Anfrage.

**Info-Karte (`src/info.ts`, neu; `App.infoTick(): Promise<void>`)**

- `main.ts` ruft `infoTick` nach dem Start und danach alle 60 s auf. Die App ruft es außerdem nach `connected` und nach jedem Wechsel des aktiven Servers.
- Ein Tick ohne Kanal `info` oder ohne aktiven Server tut nichts.
- Ist der Server verbunden, holt der Tick `getInfo` und `getTime`. Mit `a2s` und `bm.address(...)` kommt `a2s.rules(ip, queryPort)` dazu; ein Fehler dabei lässt nur diese Zeile weg und wird höchstens einmal je Zustandswechsel protokolliert (`info`).
- Ohne Verbindung gilt der letzte Stand im Speicher, dazu der Grund aus `statusLines()` (Zeile `Rust+: …`).
- Die Nachricht wird über `rust_state` (Schlüssel `infoMessage`, JSON `{ channelId, messageId, relayId }`) gemerkt:
  - Gleicher Kanal: Der Tick bearbeitet die Nachricht.
  - Wirft das Bearbeiten, oder ist der Kanal ein anderer: Er sendet eine neue Nachricht und merkt sie sich.
- **Mit Karten** (`capabilities` enthält `cards`), eine Karte:
  - `title`: `Server: <Name>`.
  - Felder:
    - `Spieler`: `<players>/<maxPlayers> · Queue <queuedPlayers>`
    - `Wipe`: `<DD.MM. HH:MM> (vor <dauer>)`
    - `Im Spiel`: `<HH:MM> · Tag in <dauer>` bzw. `Nacht in <dauer>`
    - `Karte`: `<mapSize> · Seed <seed>`
    - nur mit A2S: `Leistung`: `<fps> FPS · <ent_cnt> Entities`
  - `<dauer>` ist `formatDuration`.
  - Die Echtzeit bis Sonnenaufgang bzw. -untergang ist `(Spielstunden bis dahin) × dayLengthMinutes / 24` Minuten. „Tag in“ gilt, wenn die Uhrzeit zwischen `sunset` und `sunrise` liegt (Nacht), sonst „Nacht in“.
  - `footer`: `Aktualisiert HH:MM`. Ohne Verbindung stattdessen `Letzter Stand HH:MM`, dazu ein Feld `Rust+` mit dem Grund und `tone: 'warning'`, sonst `tone: 'info'`.
  - Zeitzone wie die Alarme (`AppOptions.timeZone`); Zahlen mit Tausenderpunkt (`de-DE`).
- **Ohne Karten:** derselbe Inhalt als Text, erste Zeile `Server: <Name>`, danach je Feld `<Name>: <Wert>`, zuletzt die Fußzeile.
- Werte aus Rust+ und A2S laufen durch `neutral()`.


**Klarstellungen nach dem Review (2026-12-07)**

- `Letzter Stand HH:MM` nennt die Zeit des gezeigten Stands, nicht die des Ticks. Gibt es noch keinen Stand, lautet die Fußzeile `Letzter Stand: keiner`.
- Eine neue Nachricht wird nur gesendet, wenn die gemerkte fehlt. Das ist der Fall bei einem Piscord-Fehler `NOT_FOUND` oder `FORBIDDEN` beim Bearbeiten, wenn der Kanal ein anderer ist, oder wenn die Darstellung wechselt (Karte ↔ Text; der Modus wird in `infoMessage` als `cards: boolean` gemerkt). Andere Fehler beim Bearbeiten (z. B. Zeitüberschreitung, Rate-Limit) brechen den Tick ab. Der nächste Tick bearbeitet erneut.
- Grenzen von Tag und Nacht: Genau bei `sunrise` gilt Tag („Nacht in …“ bis `sunset`), genau bei `sunset` Nacht („Tag in …“ bis `sunrise`).
- `Wipe … (vor <dauer>)` wird bei jedem Aufbau der Karte aus der gespeicherten `wipeTime` neu berechnet, auch ohne Verbindung.
- Live-Befund: Kartengröße und Seed stehen ohne Tausenderpunkt (`Karte: 3750 · Seed 7950`); der Tausenderpunkt gilt nur für Mengen (Spieler, Entities).
- A2S nimmt nur Antworten von der abgefragten Adresse an. Komprimierte Split-Antworten werden mit einem Fehler abgelehnt; die Zeile `Leistung` entfällt dann.

**Tests**

- Einheit mit Fake-Relay (Antworten für `getInfo`/`getTime`), Fake-`A2s`, Fake-`Battlemetrics`, Fake-Chat mit und ohne `cards`, steuerbarer Uhr und echter SQLite. Abzudecken:
  - Karte und Text;
  - Bearbeiten statt neu senden;
  - Neustart mit gemerkter Nachricht;
  - Kanalwechsel;
  - gelöschte Nachricht (Bearbeiten wirft);
  - ohne Verbindung;
  - mit und ohne A2S, A2S-Fehler;
  - Wechsel des aktiven Servers;
  - die Rechnung für Tag und Nacht;
  - kein Kanal `info`.
- A2S-Parser ohne Netz: RULES-Antwort, Challenge, Split-Pakete, Timeout (mit Fake-Socket oder lokalem UDP-Server).
- Live (Orchestrator): Karte auf piscord-test im Kanal `info`, mit A2S von RustForNoobs.

## Umsetzung

**2026-12-07 – abgeschlossen**

- **Einheit `RCP-0011-info`:**
  - `src/info.ts` (neu): Karte bzw. Text, gemerkte Nachricht mit Modus, Ticks nacheinander.
  - `src/a2s.ts` (neu): verbundener UDP-Socket, Challenge, Split-Pakete, Kompression wird abgelehnt, 3-s-Timeout.
  - `ServerLink.request` und `onConnected`; `BmServer.ip`/`queryPort` (nur gemeinsam und gültig); `BmModule.address`.
  - `App.infoTick`, Takt 60 s in `main.ts`.
- **Tests:**
  - Tester: `test/rcp-0011-info.test.ts`, `-a2s`, `-bm-address`.
  - Implementierer: `test/rcp-0011-impl-*.test.ts`.
  - Drei Testfehler korrigiert: die Bestätigung von `!rust setup` wurde mitgezählt, ebenso das `getInfo` aus RCP-0003.
  - Gegenproben der Fix-Runden waren auf dem alten Stand rot (19 bzw. 6, Absturz).
- **Review (opus):**
  - Runde 1: REQUEST_CHANGES. „Letzter Stand“ mit der Zeit des Ticks; Ersatzname nicht neutralisiert; A2S nahm fremde Absender an; doppeltes `finish`; Split-Prüfungen; Neusenden bei jedem Fehler; Moduswechsel.
  - Runde 2: REQUEST_CHANGES. Prozessabsturz in `src/a2s.ts`: Der Callback von `connect` ignorierte Fehler (EACCES, ENETUNREACH), danach warf `send` ungefangen.
  - **Abweichung vom Ablauf:** Statt die Spec zu blockieren, gab es eine gezielte Korrektur und ein drittes, eng begrenztes Review. Grund: Der Befund war eindeutig und klein.
  - Runde 3: APPROVE. Alle Verbindungsfehler nachgestellt, kein Absturz mehr. Synchroner `connect`-Fehler danach ebenfalls abgefangen.
- **Auf `ship/RCP-0011`:** Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 633/633 grün.
- **Live auf piscord-test** (Text, da Piscord 0.28.0 ohne Karten):
  - `#rust-info` zeigt Server, Spieler/Queue, Wipe, Uhrzeit im Spiel, Karte/Seed und `Leistung` per A2S (89–105 FPS, 209.000 Entities).
  - Nach einem Neustart wird dieselbe Nachricht weiter bearbeitet.
  - Live-Befund behoben: Kartengröße und Seed standen mit Tausenderpunkt da.
- **Offen:**
  - Als Karte live prüfen, sobald Piscord mit PSC-0015 dort läuft. Bis dahin zeigt Piscord 0.28.0 bei Bearbeitungen von Bots noch „(bearbeitet)“.
  - Nach einem Kanalwechsel bleibt die alte Nachricht stehen (optionaler Befund, nicht umgesetzt).

