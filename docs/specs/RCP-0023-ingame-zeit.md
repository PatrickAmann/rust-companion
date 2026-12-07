---
id: RCP-0023
title: "`!time`: Uhrzeit im Spiel und Zeit bis zum nächsten Tag-/Nacht-Wechsel"
status: done
type: feature
priority: 2
depends_on: []
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0023: `!time` – Uhrzeit im Spiel und Zeit bis zum nächsten Tag-/Nacht-Wechsel

## Nutzer

Außerdem !time implementieren, um die aktuelle Ingame-Zeit anzuzeigen. Dazu bitte den Tag/Nacht-Intervall tracken und auswerten. Sobald bekannt, wie lange ein Zyklus geht, bei der Ausgabe hinzufügen, wann der nächste Wechsel stattfindet (in realen Minuten). Also z. B.: 04:43 - 5 Minuten bis Tag. Oder 15:43 - 43 Minuten bis Nacht.

## Akzeptanzkriterien

- `!time` (im Kanal und per DM) antwortet mit der aktuellen Uhrzeit im Spiel des aktiven Servers, z. B. `04:43`.
- Der Bot misst laufend, wie schnell Tag und Nacht im Spiel in echter Zeit vergehen, getrennt für Tag und Nacht, und merkt sich das je Server über einen Neustart hinweg.
- Ist die Dauer für die laufende Phase bekannt, steht hinter der Uhrzeit, wann der nächste Wechsel kommt, in echten Minuten: `04:43 – 5 Minuten bis Tag` bzw. `15:43 – 43 Minuten bis Nacht`.
- Ist die Dauer noch nicht bekannt, steht nur die Uhrzeit mit dem Hinweis, dass die Tag-/Nacht-Länge noch gemessen wird.
- Ohne Verbindung zum Spiel antwortet `!time` mit dem Grund (wie `!rust status`).
- `!time` steht in `!rust help`.

## Nicht-Ziele

- Befehle im Spielchat.
- Benachrichtigung vor dem Wechsel.

## Schnittstelle RCP-0023-zeit

- Neues Modul `src/gametime.ts` (`createGameTime`), `App.timeTick(): Promise<void>`; `main.ts` ruft `timeTick` alle 30 s. Ohne aktiven Server oder ohne Verbindung tut der Tick nichts.
- **Messung:** Jeder Tick und jedes `!time` fragt `servers.request({ getTime: {} })` → `{ time: { time, sunrise, sunset, dayLengthMinutes, timeScale } }` (Stunden als Kommazahl, fehlende Felder 0).
  - Phase: Tag, wenn `sunrise <= time < sunset`, sonst Nacht (wie RCP-0011).
  - Zwei aufeinanderfolgende Proben desselben Servers in derselben Phase, höchstens 5 min Echtzeit auseinander, ergeben eine Messung: Spielstunden (über 24 → 0 hinweg gerechnet) je echter Minute. Je Phase werden die Messungen zu einem Mittel über die gemessene Echtzeit zusammengefasst.
  - Die Phase gilt als bekannt, sobald mindestens 5 echte Minuten in ihr gemessen sind.
  - Gemerkt in `rust_state`, Schlüssel `gameTime`, JSON `{ [relayId]: { day?: { rate: number; minutes: number }; night?: { rate: number; minutes: number } } }`; nach einem Neustart weiter gültig; ein Wechsel der Verbindung verwirft nur die letzte Probe.
- **Befehl** `!time` (genau so, auch mit Text dahinter nicht; Groß-/Kleinschreibung egal; Kanal und DM):
  - Ohne Verbindung: `Keine Zeit: <Grund>` (Zeile `Rust+: …` aus `statusLines()`); Fehler der Anfrage: `Keine Zeit: Server antwortet nicht`.
  - Uhrzeit `HH:MM` aus `time` (Stunden, Minuten abgerundet).
  - Bekannte Phase: `HH:MM – <n> Minuten bis Tag` (in der Nacht) bzw. `… bis Nacht` (am Tag), `<n>` = Spielstunden bis zum Wechsel (`sunrise` bzw. `sunset`) geteilt durch die gemessene Rate, aufgerundet, mindestens 1; bei 1 `1 Minute`.
  - Unbekannte Phase: `HH:MM (Tag-/Nacht-Länge wird noch gemessen)`.
- `!rust help` nennt `!time` (Gruppe Server, „Uhrzeit im Spiel und Zeit bis Tag/Nacht“).

**Tests**

- Einheit mit Fake-Relay (`getTime` mit steuerbarer Spielzeit), steuerbarer Uhr, echter SQLite: Phase Tag/Nacht und Grenzen; Messung über mehrere Ticks, Wechsel über Mitternacht, Lücken > 5 min verworfen, Phasenwechsel zwischen Proben verworfen; bekannt erst ab 5 min; Ausgabeformate (Minuten, „1 Minute“, gemessen wird noch); ohne Verbindung und Fehler; Speicherung über Neustart; je Server getrennt; `!time` in Kanal und DM; `!timex` ohne Antwort; Hilfe enthält `!time`.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0023-zeit`: `src/gametime.ts` (Messung je Phase, `rust_state.gameTime` je Server, `!time`), `src/servers.ts` (`ServerLink.reason()`), `src/app.ts` (Befehl, `App.timeTick`), `src/main.ts` (30-s-Takt), `src/help.ts` (`!time` in Gruppe Server).
- Festlegungen: Ein Wechsel der Verbindung verwirft nur die letzte Probe; eine Rate von 0 gilt als unbekannt; ein Rückschritt der Spielzeit (außer über Mitternacht in der Nacht) und Messungen länger als die Phase werden verworfen.
- Tests: Tester `test/rcp-0023-zeit.test.ts` (27); `test/rcp-0017-hilfe.test.ts` um `!time` ergänzt (gewollte Änderung, nicht abgeschwächt).
- Review (opus): Runde 1 REQUEST_CHANGES – Gleitkommafehler bei den Minuten (17:23 statt 17:24), Zeitsprünge hätten die gespeicherte Rate dauerhaft verfälscht; dazu `reason()` statt Zerlegen der Statuszeile. Runde 2 (Delta) APPROVE. Offen (nit): doppelte Prüfung in `statusLines()`; fehlende sunrise/sunset verwerfen die Probe über Mitternacht.
- Auf `ship/RCP-0023` (Konflikt in `CLAUDE.md` gelöst): Format, Lint und Typecheck Exit 0; `RC_TEST_RELEASE=1 RC_TEST_PISCORD_REPO=… pnpm test` 1142/1142 grün.
