---
id: RCP-0020
title: Spielerliste in Spalten, höchstens 50 Spieler
status: done
type: feature
priority: 1
depends_on: [RCP-0018]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0020: Spielerliste in Spalten, höchstens 50 Spieler

## Nutzer

Bitte die Spielerliste mehrzeilig machen und auf ggf. 50 Spieler begrenzen.

(2026-12-07, Antwort auf Rückfrage: „Mehrere Spalten“ – bis zu 50 Spieler in 2–3 Spalten nebeneinander, längste Spielzeit zuerst, danach „… und n weitere“.)

## Akzeptanzkriterien

- Die Karte „Spieler online“ (RCP-0018) zeigt höchstens 50 Spieler, die längste Spielzeit zuerst; sind mehr online, steht darunter „… und <n> weitere“.
- Mit Karten stehen die Spieler in mehreren Spalten nebeneinander (Kartenfelder), höchstens 3 Spalten, gleichmäßig verteilt in der Reihenfolge der Liste (erst die erste Spalte von oben nach unten, dann die nächste); im mobilen Layout rücken die Spalten untereinander (Verhalten von Piscord).
- Getrackte Spieler bleiben markiert; Titel, Fußzeile, veralteter Stand und Grund bleiben wie in RCP-0018.
- Ohne Karten (Text) bleibt es bei einer Zeile je Spieler, ebenfalls höchstens 50 und „… und <n> weitere“.

## Nicht-Ziele

- Sortierung oder Filter auf Wunsch, Seiten blättern.
- Änderungen an `!rust players`.

## Schnittstelle RCP-0020-spalten

- Nur `src/players.ts` (Karte „Spieler online“, RCP-0018); Titel, Fußzeile, Ton, Grund, gemerkte Nachricht unverändert.
- Gezeigt werden die ersten höchstens 50 Spieler aus `onlineList()` (Reihenfolge wie bisher). Zeile je Spieler wie bisher: `<name> – <duration>` bzw. mit ` (getrackt: <Gruppen>)`.
- **Mit Karten:** kein `text` mit Spielern mehr, sondern Felder:
  - Spaltenzahl `k = min(3, ceil(n / 17))` für `n` gezeigte Spieler (mindestens 1 bei `n ≥ 1`); je Spalte `ceil(n / k)` Spieler der Reihe nach (Spalte 1 die ersten, dann Spalte 2 …).
  - Feld `name`: Platzbereich `<von>–<bis>` (1-basiert, z. B. `1–17`), bei einem Spieler `<von>`; `value`: die Zeilen mit `\n`.
  - Passt eine Spalte nicht in 1024 Zeichen, fallen ihre letzten Zeilen weg und zählen zu den weiteren; der Platzbereich nennt dann die tatsächlich gezeigten Plätze.
  - Gibt es weitere (über 50 online oder weggefallene Zeilen), steht im `text` der Karte `… und <rest> weitere`.
  - 0 online: `text` `Niemand online.` (wie bisher), keine Felder.
- **Ohne Karten:** eine Zeile je Spieler (höchstens 50), danach ggf. `… und <rest> weitere`; die bisherige 3800-Zeichen-Grenze gilt weiter.

**Tests**

- Anpassung der RCP-0018-Tests an die gewollte Änderung (Felder statt Text, Grenze 50) ohne Abschwächung; neu: Spaltenzahl bei 1, 17, 18, 35, 50, 118 Spielern, Reihenfolge über die Spalten, Platzbereiche, 1024-Grenze einer Spalte, „… und n weitere“, Textmodus mit 50.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0020-spalten`: nur `src/players.ts` (höchstens 50 Spieler, bis zu 3 Spalten als Kartenfelder mit Platzbereich, 1024-Grenze je Spalte, Rest als `… und n weitere`; Text mit höchstens 50 Zeilen).
- Tests: Tester `test/rcp-0020-spalten.test.ts`; `test/rcp-0018-spieler.test.ts` an die gewollte Änderung angepasst (Felder statt Text, Grenze 50), laut Review nicht abgeschwächt.
- Review (opus): Code ohne Befund; REQUEST_CHANGES nur wegen `CLAUDE.md` (Satz zur Spielerliste stand auch bei Team und Geräte). Behoben samt nit. Abweichung: Das kleine Delta (zwei Doku-Zeilen, eine Variable) hat der Orchestrator selbst gegengeprüft statt eines zweiten Reviews.
- Auf `ship/RCP-0020`: Format, Lint und Typecheck Exit 0; `pnpm test` 1044/1044 grün (1 übersprungen: Release-Test ohne `RC_TEST_RELEASE`).
