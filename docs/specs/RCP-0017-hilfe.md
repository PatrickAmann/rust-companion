---
id: RCP-0017
title: Befehlsübersicht `!rust help`
status: done
type: feature
priority: 2
depends_on: []
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0017: Befehlsübersicht `!rust help`

## Nutzer

Wo finde ich: Die Karte, die Playerliste und die anderen Features?

(2026-12-07, nach der Übersicht der Kanäle und Befehle: „Alle drei planen, danach prod“ – gemeint sind Kartenbild, Spielerliste als Live-Karte und `!rust help`.)

## Akzeptanzkriterien

- `!rust help` (auch `!rust hilfe` und `!rust` allein) antwortet mit einer Übersicht aller Befehle des Bots, je Befehl eine kurze Beschreibung, gruppiert (z. B. Kopplung, Server, Battlemetrics, Geräte, Alarm, Einrichtung).
- Die Übersicht nennt außerdem, welche Kanäle der Bot von selbst füllt (Rollen `info`, `alarme`, `events`, `geraete`, `team`) und welchem Kanal jede Rolle gerade zugeordnet ist bzw. dass sie fehlt.
- Befehle, die nur Admins und Moderatoren dürfen, sind als solche gekennzeichnet.
- Ohne Battlemetrics-Modul fehlen dessen Befehle in der Übersicht, mit einem Satz, dass es abgeschaltet ist.
- Mit Karten kommt die Übersicht als Karte(n), sonst als Text; sie funktioniert im Kanal und per DM.

## Nicht-Ziele

- Hilfe zu einzelnen Befehlen (`!rust help <befehl>`).
- Neue Befehle oder geänderte Befehle.

## Schnittstelle RCP-0017-hilfe

- Befehl: `/^!rust(?:\s+(?:help|hilfe))?\s*$/i` – also `!rust`, `!rust help`, `!rust hilfe` (Groß-/Kleinschreibung egal, nichts dahinter). Andere `!rust …`-Befehle bleiben unverändert; unbekannte Unterbefehle (`!rust foo`) bleiben wie bisher ohne Antwort.
- Neues Modul `src/help.ts`: `helpCards(opts: { bm: boolean; channels: { role: ChannelRole; name: string | undefined }[] }): Card[]` und `helpText(opts): string` (gleiche Inhalte). `app.ts` ruft sie mit `bm = opts.bm !== undefined` und je Rolle `info`, `alarme`, `events`, `geraete`, `team` dem Namen des zugeordneten Kanals (`channelFor(role)` → Name aus `chat.channels()`) bzw. `undefined`.
- Inhalt, Gruppen in dieser Reihenfolge (Kartentitel bzw. Abschnittsüberschrift im Text):
  - `Kopplung` (nur per DM): `!rust link`, `!rust unlink`, `!rust accounts`.
  - `Server`: `!rust status`, `!rust server`, `!rust server use <n>` (Admins/Mods), `!rust main @Mitglied` (Admins/Mods).
  - `Battlemetrics`: `!rust bm [<id|url>]` (Zuordnung setzen: Admins/Mods), `!rust players`, `!rust track <nr|url> [<Gruppe>]`, `!rust untrack <nr|url>|<Gruppe> alle`, `!rust tracked`. Ohne Modul statt der Befehle der Satz `Battlemetrics ist nicht eingerichtet (RC_BM_TOKEN fehlt).`
  - `Geräte`: `!rust geraete`, `!rust geraet <n> name <Name>` (Admins/Mods), `!rust geraet <n> entfernen` (Admins/Mods).
  - `Alarm`: `!rust alarm test` (Admins/Mods).
  - `Einrichtung`: `!rust setup [<rolle> …]` (Admins/Mods), `!rust help`.
  - `Kanäle`: je Rolle eine Zeile `<rolle>: #<name>` bzw. `<rolle>: fehlt (Kanal rust-<rolle> anlegen oder !rust setup <rolle>)`, mit einem Satz, was der Bot dort selbst schreibt (info: Server, Team; alarme: Raid-Alarme; events: Kartenereignisse, Login/Logout getrackter Spieler; geraete: Geräte-Karten; team: Team-Ereignisse und Teamchat).
- Jeder Befehl steht als `` `<befehl>` – <Beschreibung> ``; Admin-Befehle tragen am Ende `(Admins/Mods)`.
- Mit `cards`: die Karten aus `helpCards` (je Gruppe eine Karte, `tone: 'info'`, Befehle als `text`), passend über `fitCards`; ohne `cards`: `helpText`. Antwort im Kanal bzw. in der DM, in der der Befehl steht.

**Tests**

- Einheit: `helpCards`/`helpText` mit und ohne BM, mit fehlenden und zugeordneten Kanälen; jeder Befehl genau einmal, Admin-Markierung an den richtigen Befehlen; App: `!rust`, `!rust help`, `!rust HILFE` im Kanal und per DM, Karte und Text; `!rust foo` ohne Antwort; Grenzen der Karten eingehalten.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0017-hilfe`: `src/help.ts` (`helpCards`/`helpText`), Befehl in `src/app.ts` (`handleHelp`, Kanalnamen über `neutral(name, 64)`).
- Tests: Tester `test/rcp-0017-hilfe.test.ts`; Implementierer `test/rcp-0017-impl-help.test.ts`; `test/rcp-0001-geruest.test.ts` an die gewollte Änderung angepasst (`!rust`/`!rust help` antworten jetzt; geprüft wird die Stille bei `!rust foo`/`!rust help me`).
- Review (opus): Runde 1 REQUEST_CHANGES (Format-Check rot, Kanalnamen ungefiltert, missverständliche Zeile zu `!rust bm`); Runde 2 (Delta) APPROVE. Offen (nit): Test für zugeordneten, aber unsichtbaren Kanal; Sammelsatz „Der Bot schreibt dort selbst“.
- Auf `ship/RCP-0017`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` 921/921 grün.
