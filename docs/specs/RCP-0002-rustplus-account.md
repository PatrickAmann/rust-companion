---
id: RCP-0002
title: Rust+-Account per DM koppeln
status: ready
type: feature
priority: 1
depends_on: [RCP-0001]
created: 2026-12-06
---

# RCP-0002: Rust+-Account per DM koppeln

## Nutzer

Erst mit Rust-companion weitermachen.

2026-12-06 (Rückfragen): Kopplung per DM an den Bot: `!rust link` in einem Bot-Kanal → Bot schickt per DM den Login-Link → Nutzer fügt die app.playrust.com-Adresse in die DM ein.

## Akzeptanzkriterien

- Schreibt ein Mitglied `!rust link` in einem Kanal, den der Bot sieht, schickt der Bot ihm eine Direktnachricht mit dem Facepunch-Login-Link und einer kurzen Anleitung und bestätigt im Kanal nur „Link per DM geschickt“.
- Fügt das Mitglied danach die Adresse von `app.playrust.com` mit `#code=…` (oder nur den Code) in die DM ein, koppelt der Bot den Rust+-Account mit diesem Piscord-Mitglied und antwortet mit Steam-Name, SteamID und Ablaufdatum der Kopplung.
- Ein ungültiger, abgelaufener oder schon benutzter Code führt zu einer verständlichen Fehlermeldung in der DM; nichts wird gespeichert.
- Nach erfolgreicher Kopplung empfängt der Bot die Rust+-Pushes dieses Accounts (z. B. das nächste Server-Pairing); die Rust+-App auf dem Handy des Mitglieds bekommt sie weiterhin.
- Koppelt ein Mitglied erneut, ersetzt die neue Kopplung die alte (Erneuerung).
- Ein Steam-Account gehört höchstens zu einem Piscord-Mitglied; versucht ein anderes Mitglied ihn zu koppeln, lehnt der Bot mit Hinweis ab.
- `!rust unlink` entfernt die eigene Kopplung, meldet den Push-Empfang bei Facepunch ab und bestätigt das.
- `!rust accounts` zeigt die gekoppelten Mitglieder mit Steam-Name und Ablaufdatum, ohne Geheimnisse.
- Drei Tage vor Ablauf erinnert der Bot das Mitglied per DM mit neuem Login-Link; nach Ablauf gilt die Kopplung als inaktiv und das Mitglied bekommt eine DM.
- Rust+-Token und Push-Zugangsdaten stehen nur im Datenordner, nie in Chat-Nachrichten oder im Log.
- Kopplungen bleiben über Neustarts erhalten; nach einem Neustart empfängt der Bot die Pushes aller aktiven Kopplungen wieder.

## Nicht-Ziele

- Login-Fenster im Piscord-Desktop-Client (eigene Piscord-Spec, später).
- Server- und Geräte-Pairing (RCP-0003).
- Battlemetrics- und Steam-API-Schlüssel.

## Notizen

- Login ohne Browser-Erweiterung, im Spike geprüft (`spikes/rustplus/README.md`): `companion-rust.facepunch.com/login-direct?returnUrl=<Pfad auf app.playrust.com>` → Steam → Rücksprung mit `#code=…` → `POST /login/exchange { code }` liefert SteamID und Token (14 Tage). Facepunch erlaubt als Rücksprung nur `app.playrust.com`, dort jeden Pfad; der Spike nutzt eine statische Datei, damit die Web-App den Code nicht selbst einlöst.
- Push: Firebase/GCM als Rust+-Android-App (`@liamcottle/push-receiver`), Expo-Token, `POST /api/push/register` (PushKind 3); Abmelden laut Web-App über `/api/push/unregister`.
- Der Spike lief als Proof of Concept; der Code wird nicht übernommen, nur das Wissen.
