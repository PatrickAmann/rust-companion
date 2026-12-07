---
id: RCP-0008
title: Battlemetrics-Modul – Online-Spieler und Tracker
status: ready
type: feature
priority: 1
depends_on: [RCP-0004]
created: 2026-12-07
---

# RCP-0008: Battlemetrics-Modul – Online-Spieler und Tracker

## Nutzer

Erst BM-Modul

(Antworten auf Rückfragen, 2026-12-07:)

- BM-Token: „Habe ich / besorge ich“
- Aufteilung: „1 und 2 zusammen“ (Grundlage mit Spielerliste und Tracker in einer Spec, Raid-Alarm mit Gegnern getrennt)
- Login/Logout und Namenswechsel: „Nur getrackte Spieler“

Aus `docs/PLAN.md` (Patrick, 2026-12-04/06): „BM-Modul (Pflicht, ‚das A und O‘): Online-Spielerliste mit echten Namen und Spielzeit, Login/Logout, Namenswechsel, Tracker. Eigener API-Token (Basic-Abo), nur offizielle API.“

## Akzeptanzkriterien

**Ein- und Ausschalten**

- Das Modul ist aktiv, wenn der Betreiber einen Battlemetrics-API-Token konfiguriert (Umgebungsvariable `RC_BM_TOKEN`); ohne Token verhält sich der Bot wie bisher, BM-Befehle antworten mit „Battlemetrics ist nicht eingerichtet“.
- Der Token erscheint nie in Chat, Log oder Fehlermeldungen.
- Der Bot spricht Battlemetrics nur über die offizielle API an, nie über die Website.

**Server bei Battlemetrics zuordnen**

- Für den aktiven Rust-Server sucht der Bot den Battlemetrics-Server selbst über den Servernamen und übernimmt ihn bei genau einem exakten Namenstreffer.
- Admins und Moderatoren setzen die Zuordnung mit `!rust bm <BM-Server-ID oder BM-Server-URL>` von Hand; Antwort mit dem BM-Servernamen. Andere bekommen „nur Admins und Moderatoren“; eine unbekannte ID oder URL wird mit „unbekannt“ abgelehnt.
- `!rust bm` zeigt die Zuordnung des aktiven Servers oder, dass keine besteht und wie man sie setzt.
- Die Zuordnung gilt je Rust-Server und bleibt über Neustarts erhalten; ein Wechsel des aktiven Servers nutzt dessen Zuordnung.

**Online-Spieler**

- `!rust players` (jeder) listet die Spieler, die laut Battlemetrics gerade auf dem zugeordneten Server online sind: Name und Dauer der aktuellen Sitzung, absteigend nach Dauer, getrackte Spieler markiert. Ist die Liste länger als eine Nachricht sinnvoll fasst, endet sie mit „… n weitere“.
- Ist der Beginn einer Sitzung unbekannt (der Spieler war schon online, als der Bot ihn zuerst sah, und Battlemetrics liefert keinen Beginn), wird die Dauer als Mindestwert gekennzeichnet („mind. …“).
- Die Daten sind höchstens etwa 2 Minuten alt; der Bot fragt Battlemetrics dafür regelmäßig ab.
- `!rust status` ergänzt eine Zeile zu Battlemetrics: zugeordneter Server, Anzahl online und Alter der letzten Abfrage, oder der Grund, warum keine Daten da sind (nicht eingerichtet, kein Server zugeordnet, Token abgelehnt, Limit erreicht, nicht erreichbar).

**Tracker**

- `!rust track <Name oder Nummer aus !rust players oder BM-Spieler-ID oder BM-Spieler-URL> [<Gruppe>]` (jedes Mitglied) nimmt einen Spieler in eine Tracker-Gruppe auf (ohne Gruppe: „Allgemein“); Antwort mit Name und Gruppe. Ist ein Name nicht eindeutig, nennt der Bot die Treffer und trackt nichts.
- `!rust untrack <Name oder Nummer aus !rust tracked oder BM-Spieler-ID>` entfernt ihn; `!rust untrack <Gruppe>` mit dem Zusatz `alle` entfernt die ganze Gruppe.
- `!rust tracked` zeigt je Gruppe „x von y online“ und je Spieler: online mit Sitzungsdauer oder offline seit (soweit bekannt).
- Getrackt wird über die Battlemetrics-Spieler-ID: Ein Namenswechsel beendet das Tracking nicht.
- Für getrackte Spieler meldet der Bot im Kanal der Rolle `events` (RCP-0004):
  - Login auf dem zugeordneten Server mit Name und Gruppe,
  - Logout mit Sitzungsdauer,
  - Namenswechsel mit altem und neuem Namen.
- Für nicht getrackte Spieler gibt es keine Meldungen.
- Spieler, die beim Start des Bots oder beim ersten Abruf nach einer Zuordnung schon online sind, lösen keine Login-Meldung aus.
- Tracker-Gruppen und ihre Spieler bleiben über Neustarts erhalten.

**Fehler**

- Lehnt Battlemetrics den Token ab, ist das Limit erreicht oder ist die API nicht erreichbar, läuft der Bot weiter. Er wartet bei einem Limit so lange wie angegeben bzw. mit wachsender Pause, meldet den Zustand in `!rust status` und schreibt dazu höchstens eine Log-Zeile je Zustandswechsel.

## Nicht-Ziele

- Gegner im Raid-Alarm (eigene Spec danach).
- Login/Logout oder Namenswechsel nicht getrackter Spieler als Nachricht; Verlauf aller Logins.
- Nachmelden von Logins/Logouts, die in eine Zeit fallen, in der der Bot nicht lief.
- Tracking auf anderen Servern als dem zugeordneten; Tracking über die Steam Web API (Phase 3).
- Karten, Buttons, Live-Bearbeitung (brauchen Piscord-Specs; bis dahin Text).
- Spielzeit-Ranglisten, Streamer-Mode-Erkennung, Serverdaten aus Battlemetrics (kommen aus Rust+/A2S).
- Ein eigener Token je Mitglied.

## Notizen

- Recherche 2026-12-07 (Researcher, BM-Doku und Abo-Seite lieferten dem Werkzeug 403, daher vor allem über RustPlusPlus belegt):
  - PROVEN: Token im BM-Konto unter „Developers“ erzeugen (beginnt mit `eyJ`), Übergabe als `Authorization: Bearer <token>`; für Lesen von Servern und Spielern keine RCON- oder Organisationsrechte anhaken (rustplusplus-credentials.netlify.app/guides/battlemetrics-api-key-for-rust).
  - PROVEN: RustPlusPlus sucht den Server mit `GET /servers?filter[search]=<name>&filter[game]=rust` und nimmt nur einen exakten Namenstreffer; Online-Spieler über `GET /servers/<id>?include=player` (`included[]` mit `type: player`, `id`, `attributes.name`, `meta.metadata[]`); Login/Logout/Namenswechsel als Diff zweier Abfragen, Intervall 60 s; 429 wird dort nicht behandelt (`src/structures/Battlemetrics.js`, `src/discordEvents/ready.js`).
  - PROVEN: Namensverlauf über `GET /players/<id>?include=identifier` (Identifier `type: name`).
  - UNPROVEN, mit Token zu klären: Limits mit Basic (alte Doku: 60/min, 15/s; Header `X-Rate-Limit-*`), ob ein Sitzungsbeginn geliefert wird (`meta.metadata`, `/players/<id>/relationships/sessions`), ob die Namenssuche für RustForNoobs eindeutig trifft, ob BM dort echte Namen liefert (Website zeigt sie laut Patrick).
- Live-Prüfung auf piscord-test mit Patricks Token in `/etc/rust-companion/test.env` (nur lesen, nie ausgeben).
