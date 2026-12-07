---
id: RCP-0006
title: Google-Check-in-Antwort wird falsch gelesen, Push-Registrierung scheitert
status: ready
type: bug
priority: 1
depends_on: []
created: 2026-12-07
---

# RCP-0006: Google-Check-in-Antwort wird falsch gelesen, Push-Registrierung scheitert

## Nutzer

ich gehe schlafen, arbeite die Specs entsprechend deiner Reihenfolge ab und fahre Fix-Runden, wie du vorschlägst.

piscord-test ist am laufen und über `ssh piscord-test` zu erreichen. Verifiziere die Implementierungen hierauf.

(2026-12-07, Orchestrator: Fehler bei der Verifikation von RCP-0002 gefunden. Da RCP-0002 abgeschlossen ist, als eigene Bug-Spec; im Rahmen des Auftrags oben ohne gesonderte Freigabe auf `ready` gesetzt.)

## Akzeptanzkriterien

- Die Push-Registrierung eines gekoppelten Rust+-Accounts gelingt mit den echten Antworten von Google: Eine Check-in-Antwort mit Feldern mit Längenangabe (z. B. `version_info`, Feld 11, und Feld 12) vor oder nach `android_id`/`security_token` liefert die richtigen Werte.
- Alle Stellen, die Protobuf mit Längenangaben von Hand lesen, springen korrekt über die Länge (gleicher Fehler nirgends sonst).
- Die echte Registrierung (Google, Expo, Facepunch), der Empfang und die Abmeldung laufen mit einem gültigen Rust+-Token durch (Live-Prüfung).

## Reproduktion

- Schritte: `FacepunchPush.register(token)` mit gültigem Rust+-Token (z. B. per Skript gegen `dist/rustplus/facepunch.js`), oder `parseCheckinResponse` mit einer echten Antwort von `https://android.clients.google.com/checkin` auf `checkinRequestBody()`.
- Ist: `RustPlusError('UNAVAILABLE', 'FCM-Registrierung: Check-in-Antwort: unbekannter Feldtyp')`. Echte Antwort (310 Byte) hat die Felder 1, 3, 7 (fixed64), 8 (fixed64), 11 (Länge 31), 12 (Länge 247); der Leser landet nach Feld 11 eine Stelle zu früh und liest „Feld 13, Wiretyp 7“.
- Soll: `androidId` und `securityToken` aus Feld 7 und 8; Registrierung läuft durch.
- Ursache (gemessen): `src/rustplus/fcm.ts` in `parseCheckinResponse`: `pos += readVarint()` – JavaScript liest `pos` vor dem Aufruf, der `pos` hinter das Längenfeld schiebt; der Sprung landet um die Länge des Längenfelds zu früh.

## Nicht-Ziele

- Weitere Änderungen an der Registrierung oder am Empfang.

## Notizen

- Gefunden bei der Verifikation auf piscord-test / gegen die echten Dienste am 2026-12-07; Unit-Tests nutzten nur Antworten ohne Felder mit Längenangabe.
