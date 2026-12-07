---
id: RCP-0011
title: Info-Kanal mit Live-Karte „Server“
status: ready
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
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
