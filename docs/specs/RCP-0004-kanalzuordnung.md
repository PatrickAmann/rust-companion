---
id: RCP-0004
title: Kanäle durch Admins zuordnen
status: ready
type: feature
priority: 1
depends_on: [RCP-0001]
created: 2026-12-06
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
