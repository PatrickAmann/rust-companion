---
id: RCP-0055
title: Companion-Server, Basen und Türcodes privat oder geteilt
status: active
started: 2026-12-13
type: feature
priority: 1
depends_on: [RCP-0043, RCP-0052, RCP-0054]
created: 2026-12-13
---

# RCP-0055: Companion-Server, Basen und Türcodes privat oder geteilt

## Nutzer

Patrick (2026-12-13): „Base sowie Türcodes beim Anlegen als privat und shared deklarierbar machen (auch nachträglich änderbar).“ Auf die Frage, was geteilt wird, ausdrücklich auch: Türcodes.

Stand: Basen mit Name, Notiz, verknüpftem Marker und Türcodes liegen je Server und Wipe nur lokal (`bases`, `base_codes`, RCP-0043). Türcodes sind Geheimnisse: Klartext nur in der Datenbank der App, nie im Log, nie in Antworten der Brücke außer beim ausdrücklichen Anzeigen oder Kopieren eines Codes.

## Akzeptanzkriterien

### A. Sichtbarkeit je Base und je Türcode

- Jede Base ist **privat** oder **geteilt**; jeder Türcode ist **privat** oder **geteilt**. Wählbar beim Anlegen, nachträglich änderbar. Standard: **privat** (auch per Steam angemeldet), weil ein versehentlich geteilter Code nicht zurückzuholen ist.
- Ein geteilter Türcode setzt eine geteilte Base voraus. Wird eine Base privat, werden ihre geteilten Codes privat (und am Server gelöscht).
- Geteilte Basen sehen und ändern die aktuellen Teammitglieder auf diesem Rust-Server und Wipe (Team-Beziehung, RCP-0052; keine Rollen). Die Oberfläche nennt den Besitzer.
- Private Basen und Codes bleiben wie heute nur auf dem eigenen PC.

### B. Server

- Geteilte Basen (`api_bases`: Besitzer, Relay-ID, Wipe-Kennung, Name, Notiz, verknüpfter geteilter Marker aus RCP-0054) und geteilte Codes (`api_base_codes`: Base, Bezeichnung, Code, geändert am/von). Grenzen wie in der App (20 Basen, 12 Codes je Base, 4 bis 8 Ziffern).
- Endpunkte: `GET /api/v1/bases?relay=&wipe=` liefert Basen und **nur die Bezeichnungen** der Codes; `GET /api/v1/bases/<id>/codes/<code-id>` liefert genau einen Code im Klartext (eine Anfrage je Anzeigen/Kopieren, eng begrenzt je Nutzer); `POST`/`PATCH`/`DELETE` für Basen und Codes. Voraussetzung überall: gültige eigene Team-Meldung für diesen Rust-Server (403 `no_report`).
- **Strengere Regel für Türcodes als für alles andere Geteilte:** Einen geteilten Code liefert der Server nur aus, wenn die Team-Beziehung zum Besitzer **frisch** ist: Die letzte Team-Meldung des Besitzers und die des Abfragenden sind beide höchstens 24 h alt (oder der Abfragende ist der Besitzer). Sonst 403 `stale_team`: Die App sagt, dass der Besitzer seine App starten muss. Damit bekommt ein entferntes Mitglied Codes längstens 24 h nach der letzten Meldung des Besitzers, nicht 30 Tage.
- **Schutz am Server:** Codes liegen verschlüsselt in der Datenbank (AES-256-GCM, Schlüssel in einer eigenen Datei im Datenordner oder an `RC_API_CODE_KEY_FILE`, wie `team.key`). Das schützt, wenn die Datenbank allein abfließt, nicht gegen den Betreiber und nicht, wenn der ganze Datenordner abfließt; `deploy/README.md` sagt das. Codes und Notizen stehen nie im Log; Löschen mit `secure_delete`.
- **Wipe und Austritt:** Codes früherer Wipes löscht der Server, sobald für den Rust-Server ein neuer Wipe von zwei verschiedenen Meldungen bestätigt ist oder 30 Tage vergangen sind. Sperrt der Betreiber einen Nutzer (`user block`), werden dessen geteilte Basen und Codes gelöscht.
- Jeder Abruf eines Codes im Klartext wird am Server gezählt (wer, wann, welcher Code; ohne den Code); die Base zeigt „zuletzt angezeigt von <Name>, <Zeit>“.

### C. App

- Ansicht „Basen“: Schalter „privat/geteilt“ an Base und Code, Besitzer und „geteilt“-Kennzeichen, Schalter **„Basen von Teammitgliedern zeigen“** (Standard an).
- Beim ersten Teilen eines Codes eine Rückfrage, die sagt: Der Code liegt dann auf dem Companion-Server und ist für alle aktuellen Teammitglieder abrufbar; wer den Server betreibt, kann ihn lesen; ein entferntes Mitglied kann ihn noch bis zu 24 h abrufen und kennt ihn ohnehin, wenn es ihn je angezeigt hat. Empfehlung in der Rückfrage: Codes nach einem Austritt im Spiel ändern.
- Geteilte Codes hält die App **nicht** lokal vor: Anzeigen und Kopieren fragen jedes Mal den Server (ohne Verbindung: nicht verfügbar). Anzeigen 30 s, Zwischenablage nach 30 s geleert, Verdecken beim Verlassen, wie bisher.
- „Geteilt“ → „privat“ (nur eigene): holt Base bzw. Code zurück in die lokale Datenbank und löscht am Server. „Privat“ → „geteilt“: legt am Server an und löscht lokal (mit `secure_delete`).
- „Kopplung entfernen“ und „Abmelden“ ändern nichts an geteilten Basen am Server; die Oberfläche sagt das und bietet „Meine geteilten Basen und Codes am Server löschen“ an.
- Mit Token von Hand gibt es keine geteilten Basen.

## Grenzen (hart)

- Türcodes: nie im Log (App und Server), nie in einer Listenantwort, nie in Benachrichtigungen oder Protokoll, am Server nie im Klartext in der Datenbank. Die Quelltext-Regeln aus RCP-0043 gelten weiter und sinngemäß für die neuen Module (Test am Quelltext).
- Kein Nutzer erfährt etwas über Basen oder Codes außerhalb seiner Team-Beziehungen.
- Die App ohne Companion-Server verhält sich wie bisher.

## Bekannte Grenzen

- Ein Teammitglied, das einen Code einmal angezeigt hat, kennt ihn. Teilen ist nicht rückholbar.
- Der Betreiber des Companion-Servers kann geteilte Codes lesen (er hat Datenbank und Schlüssel).
