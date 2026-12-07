---
id: RCP-0006
title: Google-Check-in-Antwort wird falsch gelesen, Push-Registrierung scheitert
status: in-progress
type: bug
priority: 1
depends_on: []
created: 2026-12-07
started: 2026-12-07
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

## Schnittstelle RCP-0006-checkin

- Unverändert: `parseCheckinResponse(buf: Uint8Array): { androidId: string; securityToken: string }` in `src/rustplus/fcm.ts` (Dezimalstrings der fixed64-Felder 7 und 8, vorzeichenlos); Fehler als `Error` bei abgeschnittener Antwort oder fehlenden Feldern 7/8.
- Testdaten: nachgebaute Antworten im Aufbau der echten (Felder 1 varint, 3 varint, 7 fixed64, 8 fixed64, 11 string Länge 31, 12 bytes Länge ≥ 128, also mit zweibytiger Längenangabe), keine echten Zugangsdaten im Repo.
- Abmeldung (gemessen 2026-12-07: `POST /api/push/unregister` → HTTP 405): `FacepunchPush.unregister(token, creds)` schickt wie die Rust+-Web-App `DELETE https://companion-rust.facepunch.com/api/push/unregister` mit JSON-Body `{ AuthToken, DeviceId }` (dieselbe `DeviceId` wie bei der Registrierung, aus `creds`), Header `Accept`/`Content-Type: application/json`. Prüfbar ohne Netz über einen ersetzten `fetch`.
