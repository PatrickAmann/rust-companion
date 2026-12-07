---
id: RCP-0009
title: Raid-Alarm mit getrackten Gegnern
status: done
type: feature
priority: 1
depends_on: [RCP-0008]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0009: Raid-Alarm mit getrackten Gegnern

## Nutzer

Erst BM-Modul

(Antwort auf Rückfrage, 2026-12-07: Aufteilung „1 und 2 zusammen“, der Raid-Alarm mit Gegnern als eigene Spec.)

Aus `docs/PLAN.md`: „Raid-Alarm aufs Handy … Kontext anhängen: welches Alarm-Gerät, wer aus dem Team online ist, welche getrackten Gegner online sind (BM).“ Zielbild: `docs/mockups/01-piscord-rust-bot.html`, `docs/mockups/02-rust-info-ohne-und-mit-bm.html` („Raid-Alarm ‚Kern‘ mit Kontext“).

## Akzeptanzkriterien

- Ist das BM-Modul eingerichtet und dem aktiven Server zugeordnet, enthält jede Raid-Alarm-Nachricht (auch `!rust alarm test`) eine Zeile „Getrackte Gegner online“: je Tracker-Gruppe mit Online-Spielern die Gruppe, „x von y“ und die Namen mit Sitzungsdauer, oder „keine“.
- Hat sich ein getrackter Spieler in den 30 Minuten vor dem Alarm eingeloggt, nennt die Nachricht ihn zusätzlich mit Uhrzeit („Zuletzt eingeloggt“).
- Wird eine Alarm-Nachricht wegen erneuter Auslösung ergänzt (RCP-0005), werden die Gegner-Angaben dabei aktualisiert.
- Ohne BM-Modul, ohne Zuordnung oder ohne aktuelle BM-Daten (älter als etwa 5 Minuten) fehlt die Zeile bzw. steht dort der Grund („Battlemetrics: keine aktuellen Daten“); der Alarm wird dadurch nie verzögert oder verhindert.
- Die Meldung verpasster Alarme (RCP-0005) bleibt ohne Gegner-Angaben.

## Nicht-Ziele

- Neue BM-Abfragen beim Alarm (es gelten die Daten aus RCP-0008).
- Nicht getrackte Spieler im Alarm; Karten und Buttons („Wer ist online?“) – brauchen Piscord-Specs.
- Alarm-Priorität (Push an alle ohne Erwähnung) – Piscord-Spec.

## Schnittstelle RCP-0009-alarm

**BM-Modul (`src/bm.ts`)**

- Neu: `BmModule.alarmLines(relayId: string, at: number, hhmm: (ms: number) => string): string[]`. Die Methode löst keine Abfrage aus, sie liest nur den letzten Stand aus RCP-0008.
  - Leeres Array, wenn
    - das Modul nicht eingerichtet ist (in `app.ts` gibt es kein `bm`; dann wird die Methode gar nicht aufgerufen bzw. liefert `[]`),
    - `relayId` nicht der aktive Server ist,
    - oder der aktive Server keine BM-Zuordnung hat.
  - `['Battlemetrics: keine aktuellen Daten']`, wenn es noch keinen erfolgreichen Abruf gibt oder der letzte älter als 5 min ist (Bezug ist `now()`).
  - Sonst als erste Zeile `Getrackte Gegner online: <teil>; <teil>; …`. Je Tracker-Gruppe mit mindestens einem Online-Spieler ist `<teil>` gleich `<Gruppe> <x> von <y>: <name> (<dauer>), <name> (<dauer>)`.
    - Gruppen erscheinen in der Reihenfolge von `!rust tracked`, Spieler innerhalb einer Gruppe absteigend nach Dauer.
    - Die Dauer wird wie in `!rust players` gebildet (`formatDuration`, bei unbekanntem Beginn `mind. <dauer>` seit dem ersten Sehen).
    - Ist kein getrackter Spieler online, oder gibt es keine Tracker: `Getrackte Gegner online: keine`.
  - Optional als zweite Zeile `Zuletzt eingeloggt: <name> <hhmm(sessionStart)>, …`. Sie listet die getrackten Online-Spieler mit bekanntem `sessionStart` in `[at − 30 min, at]`, neueste zuerst, jeden Spieler nur einmal. Gibt es keinen, entfällt die Zeile.
  - Namen und Gruppen laufen durch `neutral()`.

**Alarm (`src/alarms.ts`)**

- `createAlarms` bekommt die Option `enemies?: (relayId: string, at: number, hhmm: (ms: number) => string) => string[]`. `app.ts` verdrahtet sie mit `battlemetrics.alarmLines`, falls `bm` gesetzt ist.
- Die Zeilen von `enemies` stehen direkt nach `Online im Spiel: …`:
  - in jeder neuen Raid-Alarm-Nachricht mit `at` = Zeitpunkt des Pushes;
  - in `!rust alarm test` mit `at` = `now()`.
- Bei einer Ergänzung (`Ausgelöst: <n>×, zuletzt …`) wird die ganze Nachricht neu aufgebaut, mit frischen `enemies`-Zeilen für den Zeitpunkt der letzten Auslösung. Die übrigen Zeilen bleiben wie in der ersten Nachricht.
- Wirft `enemies`, wird der Fehler protokolliert (`alarm`), und der Alarm geht ohne diese Zeilen raus.
- `reportMissed` (verpasste Alarme) bleibt ohne Gegner-Zeilen.

**Tests**

- Einheit wie `test/rcp-0005-alarm.test.ts` und `test/rcp-0008-bm.test.ts`: Fake-Chat, Fake-Rust+, Fake-`Battlemetrics`, steuerbare Uhr, echte SQLite. Abzudecken sind:
  - Alarm mit Gegnern (mehrere Gruppen, keine, keine Tracker);
  - „Zuletzt eingeloggt“ (innerhalb und außerhalb von 30 min, unbekannter Beginn);
  - Ergänzung mit aktualisierten Gegnern;
  - veraltete Daten;
  - Alarm eines anderen Servers als des aktiven;
  - ohne BM-Modul;
  - `enemies` wirft;
  - Test-Alarm;
  - verpasste Alarme ohne Gegner;
  - Neutralisierung.
- Live (Orchestrator): `!rust alarm test` auf piscord-test mit getracktem .psY.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0009-alarm`:
  - `BmModule.alarmLines` in `src/bm.ts`;
  - Option `enemies` in `src/alarms.ts`: Gegnerzeilen nach „Online im Spiel“, Ergänzung baut die Nachricht mit frischen Zeilen neu;
  - Verdrahtung in `src/app.ts`.
- Tests:
  - Tester: `test/rcp-0009-alarm-gegner.test.ts` (27).
  - Implementierer: `test/rcp-0009-impl-alarm-namen.test.ts`.
  - Ein Tester-Test erwartete `mind. 20 min` statt `19 min`, weil der Testaufbau die Uhr um 2 s vorstellt; laut Review korrigiert.
  - Gegenprobe des Namens-Tests auf dem alten Stand: rot.
- Review (opus):
  - Runde 1: REQUEST_CHANGES nur wegen dieses Tests.
  - Behoben: Test für `enemies` wirft über Push und Ergänzung, doppelte Neutralisierung von Namen im Alarm.
  - Runde 2: APPROVE ohne Befunde.
- Auf `ship/RCP-0009`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 447/447 grün.
- Live auf piscord-test:
  - `!rust alarm test` in `#rust-alarme` mit `Getrackte Gegner online: Team 1 von 1: .psY (24 min)` und `Zuletzt eingeloggt: .psY 11:41`.
  - Ein echter Smart-Alarm mit Gegnern wurde nicht ausgelöst.

