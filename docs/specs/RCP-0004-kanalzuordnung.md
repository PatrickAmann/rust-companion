---
id: RCP-0004
title: Kanäle durch Admins zuordnen
status: done
type: feature
priority: 1
depends_on: [RCP-0001]
created: 2026-12-06
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0004: Kanäle durch Admins zuordnen

## Nutzer

Variante B.

(Zur Frage „Für den Bot: erstellt dieser seine eigenen Channels im Server? Oder werden dem Bot Channels zugewiesen?“ – Variante B: Admin legt die Kanäle an und weist sie dem Bot zu.)

## Akzeptanzkriterien

- Der Bot kennt die Kanalrollen `info`, `alarme`, `events`, `geraete` und `team`.
- Schreibt ein Admin oder Moderator in einem Kanal, den der Bot sieht, `!rust setup <rolle> [<rolle> …]`, ordnet der Bot diesen Kanal den Rollen zu und bestätigt das; ein Kanal kann mehrere Rollen haben, jede Rolle hat höchstens einen Kanal (eine neue Zuordnung ersetzt die alte).
- Andere Mitglieder bekommen auf `!rust setup …` eine Absage; unbekannte Rollen führen zu einem Hinweis mit den gültigen Rollen.
- `!rust setup` ohne Rolle zeigt, welche Rolle welchem Kanal zugeordnet ist und welche fehlen.
- Ist eine Rolle nicht ausdrücklich zugeordnet, nutzt der Bot einen sichtbaren Kanal mit dem Namen `rust-<rolle>` (z. B. `rust-alarme`).
- Fehlen nach dem Start Rollen ohne Zuordnung und ohne passenden Kanal, weist der Bot einmal im ersten Kanal, den er sieht, darauf hin.
- Wird ein zugeordneter Kanal gelöscht oder verliert der Bot den Zugang, fällt die Zuordnung weg; der Bot weist im Kanal mit `!rust setup`-Hinweis bzw. beim nächsten `!rust setup` darauf hin.
- Zuordnungen bleiben über Neustarts erhalten.

## Nicht-Ziele

- Der Bot legt keine Kanäle an und braucht dafür kein Recht.
- Button „Fehlende Kanäle anlegen?“ (später mit Piscords Buttons).
- Inhalte der Kanäle außer den Hinweisen dieser Spec.

## Notizen

- Entscheidung Variante B: `docs/PLAN.md` → „Kanäle weist ein Admin zu“.
- Rollen in Piscord: `admin`, `moderator`, `user`, `guest` (`MemberDto.role`); private Kanäle über Zugangslisten, der Bot sieht nur Kanäle, in deren Publikum er ist.

## Schnittstelle RCP-0004-kanaele

**Chat (`src/chat.ts`, erweitert)**

- `ChatChannel = { id: number; name: string; kind: 'text' | 'voice' }`.
- `ChatPort.channels(): ChatChannel[]` – vom Bot sichtbare Kanäle ohne DMs, in der Reihenfolge der Kanalliste (Piscord-`position`, dann ID), auch nach `channels.reordered` und nach neu sichtbar gewordenen Kanälen.
- `ChatPort.onChannels(cb: () => void)` – nach jedem Welcome und bei `channel.created`/`channel.updated`/`channel.deleted`/`channels.reordered` (Piscord meldet verlorenen Zugang als `channel.deleted`).
- `ChatPort.memberRole(fingerprint: string): 'admin' | 'moderator' | 'user' | 'guest' | undefined`.

**App**

- Rollen: `info`, `alarme`, `events`, `geraete`, `team`. Tabelle `channel_roles` (Rolle → Kanal-ID). `createApp(…)` liefert zusätzlich `channelFor(role: ChannelRole): number | undefined` (ausdrückliche Zuordnung, solange der Kanal sichtbar ist bzw. vor dem ersten Welcome; sonst sichtbarer Kanal mit Namen `rust-<rolle>`, bei mehreren der Textkanal vor dem Sprachkanal; sonst `undefined`) für spätere Specs; Typ `ChannelRole` exportiert aus `src/channels.ts`.
- `!rust setup <rolle> [<rolle> …]` in einem Kanal (wie die anderen Befehle: am Anfang, Groß/Klein/Rand egal):
  - Absender Admin oder Moderator, alle Rollen gültig, Kanal für den Bot sichtbar → Zuordnung (ersetzt eine frühere Zuordnung der Rolle), Antwort im Kanal mit „zugeordnet“ und den Rollen.
  - Andere Rolle → Antwort mit „nur Admins und Moderatoren“, nichts geändert.
  - Unbekannte Rolle → Antwort mit „unbekannte Rolle“ und allen gültigen Rollen, nichts geändert.
  - In einer DM → Antwort mit „nur in einem Kanal“.
- `!rust setup` ohne Rolle (jeder darf) → eine Zeile je Rolle: `<rolle>: #<kanal>`, bei Namens-Ersatz zusätzlich „(über Namen)“, sonst `<rolle>: fehlt`.
- Nach dem ersten Welcome eines Prozesses: fehlen Rollen ohne Zuordnung und ohne `rust-<rolle>`-Kanal, schreibt der Bot einmal in den ersten sichtbaren Textkanal einen Hinweis mit „fehlt“, den fehlenden Rollen und `!rust setup`.
- Verschwindet ein zugeordneter Kanal (`channels()` enthält ihn nach `onChannels` nicht mehr), wird die Zuordnung gelöscht und der Bot schreibt in den ersten sichtbaren Textkanal einen Hinweis mit der Rolle und `!rust setup <rolle>`. Je Prüfung höchstens eine Nachricht (alle betroffenen Rollen zusammen); Rollen aus diesem Hinweis stehen nicht zusätzlich im Hinweis auf fehlende Rollen.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Einheit `RCP-0004-kanaele`: `src/channels.ts` (Rollen, Namens-Ersatz mit Text vor Sprache), `ChatPort` um `channels`/`onChannels`/`memberRole` erweitert (`PiscordChat` sortiert nach Piscord-`position`, behandelt `channels.reordered`), Tabelle `channel_roles` (Migration `0002`), `!rust setup`, `channelFor`, Hinweise auf fehlende/verschwundene Kanäle (höchstens eine Nachricht je Prüfung).
- Tests: `test/rcp-0004-kanaele.test.ts` (39), `test/rcp-0004-kanaele-integration.test.ts` (2, gegen echtes Piscord: Admin-Recht, Absage, reorder + delete).
- Review 1 (opus): REQUEST_CHANGES (Kanalreihenfolge, PiscordChat ungetestet, Text vor Sprache, nits) → Schnittstelle präzisiert (`ed94640`), Fix-Runde, Mini-Korrektur „eine Nachricht“; Gegenprobe gegen `0bbd6d0`: 5 neue Tests rot. Review 2 (opus): APPROVE.
- Auf `ship/RCP-0004`: Format, Lint, Typecheck, Build Exit 0; `RC_TEST_PISCORD_REPO=… pnpm test` grün.
- Offen: nit – Antwort „nicht sichtbar“ bei `!rust setup` (kommt praktisch nie an) durch Logzeile ersetzen. Folgepunkt Projekt: drei Testdateien bauen in `beforeAll` parallel `dist/` neu (wackeliger Prozesstest) → einmal per Vitest-`globalSetup` bauen.

