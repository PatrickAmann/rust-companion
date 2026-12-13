---
id: RCP-0057
title: Companion-Server über die App einrichten (Rust+-Account koppeln, aktiven Server wählen)
status: active
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0052, RCP-0056]
created: 2026-12-13
---

# RCP-0057: Companion-Server über die App einrichten

## Nutzer

Patrick (2026-12-13): „Lass uns das Einrichten der folgenden Punkte über die App bestimmen: Rust+-Account koppeln, aktiven Server wählen. Das Einrichten der Kanäle kann tatsächlich in Piscord bleiben, da dies auch Piscord-spezifisch ist.“ Auf die Frage, wer das darf: **nur Betreiber**.

Stand: Der Companion-Server koppelt Rust+-Accounts nur per DM in Piscord (`!rust link`, `!rust unlink`), den aktiven Server wählt `!rust server use <n>`, den Haupt-Account `!rust main`. Ein Server, der nie an Piscord hing, lässt sich nicht einrichten.

## Akzeptanzkriterien

### A. Betreiber

- Betreiber sind per Steam angemeldete Nutzer, die der Mensch am Host dazu macht: `node dist/main.js user operator <SteamID>` und `user operator <SteamID> off`; `user list` zeigt die Rolle. Es gibt sonst weiter keine Rollen.
- Erleichterung für den ersten Start: `RC_API_OPERATORS=<SteamID>[,<SteamID>…]` (Umgebungsvariable) macht diese Accounts beim Anmelden zu Betreibern, ohne Kommandozeile.
- Alle Wege unten antworten Nicht-Betreibern mit 403 `not_operator` (gleich, ob etwas eingerichtet ist oder nicht); Token von der Kommandozeile gelten als Betreiber.

### B. Rust+-Account am Server koppeln

- Die App öffnet für einen Betreiber das Facepunch-Anmeldefenster (dasselbe wie bei der eigenen Kopplung der App, RCP-0029: eigene Sitzung nur im Speicher, Sandbox, kein Preload) und übergibt das Ergebnis der Anmeldung an den Server: `POST /api/v1/setup/accounts` mit dem, was der Server zum Koppeln braucht (dasselbe, was heute `!rust link` per DM bekommt). Der Server koppelt wie bei `!rust link`: Token prüfen, Push registrieren, Verlauf lesen, Server und Geräte übernehmen.
- **Das ist eine zweite, eigene Anmeldung für den Server.** Die App verwendet dafür nie ihr eigenes gespeichertes Rust+-Token, und was sie dem Server übergibt, speichert sie nicht. Vor dem Fenster sagt die App ausdrücklich: Der Companion-Server kann danach für diesen Account über Rust+ lesen (Team, Alarme, Geräte, Karte) und zeigt das in Piscord an; er schaltet nichts (RCP-0056).
- Gekoppelt wird der Account, mit dem sich der Betreiber im Fenster anmeldet. Der Server lehnt ab, wenn dessen SteamID nicht die des angemeldeten Betreibers ist (kein Koppeln fremder Accounts), es sei denn, der Betreiber bestätigt in der App ausdrücklich „anderen Account koppeln“ (z. B. ein Zweit-Account für den Server).
- `GET /api/v1/setup`: gekoppelte Accounts (Steam-Name, SteamID nur für Betreiber, gültig bis, Haupt-Account ja/nein), Server je Account, aktiver Server, Stand der Verbindung. `DELETE /api/v1/setup/accounts/<id>` entkoppelt (wie `!rust unlink`: Token, Spieler-Token, Push abmelden). `PUT /api/v1/setup/main` setzt den Haupt-Account.
- Der Übergabeweg ist ein Geheimnis-Transport: nur über die hinterlegte Adresse (HTTPS), Rumpf nie im Log (Server und App), eigene enge Grenze, Antwort ohne das Geheimnis.

### C. Aktiven Server wählen

- `PUT /api/v1/setup/server` mit der Kennung eines Servers aus `GET /api/v1/setup` setzt den aktiven Server (wie `!rust server use`). Die App zeigt die Liste mit Namen und „zuletzt gekoppelt“ und den aktiven hervorgehoben.
- Die Wahl bestimmt, was Piscord anzeigt und welches Team als das des Servers gilt; die App sagt das beim Wechsel.

### D. Piscord

- Es entfallen `!rust link`, `!rust unlink`, `!rust server use`, `!rust main` (fester Antwortsatz: geschieht jetzt in der App durch einen Betreiber; Hilfe ohne sie). Es bleiben als Anzeige `!rust accounts`, `!rust server`, `!rust status`, und als Einrichtung von Piscord selbst `!rust setup` und der Test-Alarm.
- Die Erinnerung vor Ablauf einer Kopplung und die Meldung „Kopplung abgelaufen“ gehen weiter per DM an das Piscord-Mitglied, das früher per `!rust link` gekoppelt hat, sofern es eines gibt; für über die App gekoppelte Accounts zeigt die App des Betreibers den Ablauf (Hinweis in den Einstellungen, 7 Tage vorher) und bietet „Erneuern“ an.
- Bestehende Kopplungen aus Piscord bleiben gültig und erscheinen in `GET /api/v1/setup`.

### E. App

- Einstellungen „Companion-Server“, neuer Abschnitt **„Server einrichten“**, nur für Betreiber sichtbar: gekoppelte Accounts (koppeln, erneuern, entkoppeln mit Bestätigung, Haupt-Account wählen), Serverliste mit „aktiv setzen“, Stand der Verbindung des Servers zu Rust+. Nicht-Betreiber sehen nur „eingerichtet von einem Betreiber“ und den aktiven Server ihres Teams, soweit er sie betrifft.
- Probe-Modus und Rauchtest decken den Ablauf ab (Koppeln ohne echtes Facepunch), Bildschirmfotos.

## Grenzen (hart)

- Das eigene Rust+-Token der App verlässt die App nie. Was beim Koppeln für den Server entsteht, geht einmal an den Server und wird in der App nicht gespeichert, nicht geloggt und nicht über die Brücke an die Oberfläche gegeben.
- Kein Nutzer ohne Betreiber-Rolle kann koppeln, entkoppeln, den Haupt-Account oder den aktiven Server ändern.
- Der Server schaltet über Rust+ weiter nichts (RCP-0056).
- Der echte Facepunch-Weg ist nicht automatisiert testbar; Tests laufen mit gestelltem Facepunch.

## Offen

- Ob die Übergabe an den Server genau das trägt, was `!rust link` heute per DM bekommt, oder ob der Server besser selbst den Anmeldeweg öffnet (Rücksprung an den Server statt an die App): Die Umsetzung prüft beide Wege am Code (`packages/core/src/rustplus/facepunch.ts`, `apps/desktop/src/main/login.ts`) und begründet die Wahl; maßgeblich ist, dass kein Geheimnis in einer Adresse steht und die App nichts speichert.
