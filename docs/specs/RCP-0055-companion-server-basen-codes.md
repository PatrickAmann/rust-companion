---
id: RCP-0055
title: Companion-Server, Basen und Türcodes privat oder geteilt
status: done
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
- **Wipe und Austritt:** Wipe je Besitzer wie in RCP-0054: Meldet der Besitzer für den Rust-Server eine andere Wipe-Kennung als die seiner Basen, löscht der Server deren Codes **sofort**; Basen (Name, Notiz) früherer Wipes nach 30 Tagen. (Ersetzt am 2026-12-13 auf Weisung „zwei verschiedene Meldungen bestätigen den Wipe“: Eine Bestätigung durch zwei Meldungen ließe sich von zwei Nutzern mit erfundener Kennung gegen fremde Codes auslösen; je Besitzer trifft eine falsche Kennung nur eigene Daten, und die App schickt nur eine bestätigte Kennung, siehe „Umsetzung“.) Sperrt der Betreiber einen Nutzer (`user block`), werden dessen geteilte Codes gelöscht und seine Basen für andere ausgeblendet.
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

## API: Antworten (Stand der Umsetzung)

Form wie RCP-0054: JSON, Zeiten in ms seit Epoche, IDs als Zeichenketten, Fehler immer `{ "error": "<kennung>", "text": "<deutscher Text>" }`. Nur Geräte per Steam angemeldeter Nutzer (Token der Kommandozeile: 403 `no_user`; ohne Anmeldung per Steam gibt es die Wege nicht, 404). `relay` und `wipe` wie in RCP-0054. Voraussetzung für alles außer `DELETE /api/v1/me/bases`: gültige eigene Team-Meldung für `relay` (sonst 403 `no_report`). Die Codes in den Beispielen sind Platzhalter.

**`GET /api/v1/bases?relay=<relay>&wipe=<wipe>`** → 200

```json
{
  "bases": [
    {
      "id": "5",
      "name": "Hauptbasis",
      "note": "Eingang im Norden",
      "markerId": "17",
      "owner": "Alice",
      "writable": true,
      "createdAt": 1797069600000,
      "updatedAt": 1797070200000,
      "updatedBy": "self",
      "codes": [
        {
          "id": "9",
          "label": "Haupttor",
          "createdAt": 1797069600000,
          "updatedAt": 1797069600000,
          "updatedBy": "Alice",
          "lastViewed": { "by": "self", "at": 1797071000000 }
        }
      ]
    }
  ],
  "own": { "count": 0, "max": 20 },
  "codes": { "readable": true, "max": 12 }
}
```

- Codes nur mit Bezeichnung, nie mit Wert. `owner`, `writable`, `updatedBy` wie in RCP-0054; `writable` heißt hier auch „Codes abrufbar“ (eigene Basis oder frische Beziehung zum Besitzer).
- `markerId`: geteilter Karteneintrag (RCP-0054), nur wenn er für den Abfragenden sichtbar ist, sonst `null`.
- `lastViewed`: letzter Abruf im Klartext durch dich (`self`) oder ein Teammitglied deiner Sicht; Abrufe anderer bleiben offen (`null`).
- `codes.readable`: `false`, wenn der Server keinen Schlüssel hat (dann 503 `codes_unavailable` beim Abrufen und Anlegen).

**`POST /api/v1/bases`** mit `{ "relay", "wipe", "name", "note", "markerId" }` (`markerId` Zeichenkette oder `null`) → 201 `{ "result": "created", "base": { … wie oben … } }`.

**`PATCH /api/v1/bases/<id>?relay=&wipe=`** mit `{ "name", "note", "markerId"?, "updatedAt" }` → 200 `{ "result": "updated", "base": { … } }`. Fehlt `markerId`, bleibt der Marker (ein Teammitglied, das ihn nicht sieht, löst ihn so nicht). Veralteter Stand: 409 `{ "error": "changed", "text": "…", "base": { … aktueller Stand … } }`.

**`DELETE /api/v1/bases/<id>?relay=&wipe=[&updatedAt=]`** → 200 `{ "result": "deleted", "id": "5" }` (Codes und ihre Abrufe gehen mit).

**`POST /api/v1/bases/<id>/codes?relay=&wipe=`** mit `{ "label", "code": "<4 bis 8 Ziffern>" }` → 201 `{ "result": "created", "code": { "id": "9", "label": "Haupttor", "createdAt": …, "updatedAt": …, "updatedBy": "self", "lastViewed": null } }` (ohne Wert).

**`PATCH /api/v1/bases/<id>/codes/<code-id>?relay=&wipe=`** mit `{ "label", "code"? }` (ohne `code` bleibt der Wert) → 200 `{ "result": "updated", "code": { … } }`.

**`DELETE /api/v1/bases/<id>/codes/<code-id>?relay=&wipe=`** → 200 `{ "result": "deleted", "id": "9" }`.

**`GET /api/v1/bases/<id>/codes/<code-id>?relay=&wipe=`** → 200 `{ "code": "<Wert>" }` mit `Cache-Control: no-store`. Nur mit frischer Beziehung zum Besitzer (beide Meldungen höchstens 24 h alt) oder als Besitzer; vermerkt den Abruf.

**`DELETE /api/v1/me/bases`** → 200 `{ "result": "deleted", "bases": 2, "codes": 3 }` (alle eigenen geteilten Basen auf allen Rust-Servern; ohne Team-Meldung).

Fehler:

| Status | `error` | Wann |
| --- | --- | --- |
| 400 | `bad_request` | Eingabe ungültig (Text nennt das Feld, nie einen Wert) |
| 403 | `no_user` | Token der Kommandozeile |
| 403 | `no_report` | keine gültige eigene Team-Meldung für `relay` |
| 403 | `stale_team` | sichtbar, aber Beziehung nicht frisch: fremde Basis ändern, Code anlegen, ändern, löschen oder abrufen |
| 404 | `not_found` | unbekannt oder nicht sichtbar (gleiche Antwort) |
| 409 | `changed` | veralteter Stand beim Ändern einer Basis |
| 409 | `name_taken` | eigene geteilte Basis gleichen Namens in diesem Wipe |
| 409 | `too_many` / `too_many_servers` | Grenzen (20 je Wipe, 60 insgesamt, 3 Rust-Server, 12 Codes je Basis) |
| 429 | `rate_limited` | Grenzen je Nutzer und je Code, mit `Retry-After` |
| 503 | `codes_unavailable` | Schlüssel fehlt oder passt nicht |

## Umsetzung

Stand 2026-12-13, auf dem Branch `claude/desktop-app`. Server: `apps/bot/src/sharedbases.ts` (`createSharedBases`, `parseBaseFields`, `parseCodeFields`, `dropCodesOf`), `apps/bot/src/codekey.ts` (`loadCodeKey`, `sealCode`, `openCode`), Wege in `apps/bot/src/api.ts` (`baseRoute`), `users.ts` (`block`), `config.ts` (`RC_API_CODE_KEY_FILE`), `service.ts` (`codeKey`), Tabellen `api_bases`, `api_base_codes`, `api_base_code_views` und Spalte `bases.remote_id` (Migration 0019, nur additiv). App: `apps/desktop/src/main/sharedbases.ts` (`createSharedBases`), `bases.ts` (Anker, `handOver`, `insertCode`, `copyFrom`), `companion-api.ts` (Wege, `parseBase`, `parseBaseList`, `parseBaseCode`), `core.ts`, `bridge.ts`, `preload/index.ts`, `shared/api.ts`, `shared/bases.ts` (`SHARE_CODE_WARNING`, `BaseShared`, `BasesTeamState`), `fake-teambase.ts` (Probe), `fake.ts`, Oberfläche `renderer/views/BasesView.tsx`, `SettingsView.tsx`, `styles.css`. Festlegungen mit Begründung:

- **Zugriff:** über `SharedMap.access` aus RCP-0054 (eine Prüfung für Karte und Basen). Lesen mit Team-Beziehung (30 Tage, Veto, gesperrte Nutzer weder Teilnehmer noch sichtbar); Ändern und Löschen fremder Basen und Codes, Anlegen von Codes an fremden Basen und jeder Abruf im Klartext nur mit frischer Beziehung; der Besitzer braucht nur seine eigene gültige Meldung. `stale_team` ist hier 403 (Weisung), bei der Karte bleibt 409. Fremde und unbekannte IDs laufen denselben Weg (Eingabe, Meldung, dann Basis) und antworten Wort für Wort gleich; der Eimer je Code wird erst nach bestandener Prüfung belastet, Versuche mit fremden IDs zählen nicht gegen den Code.
- **Codes gehören zur Basis:** Ein Teammitglied kann an einer fremden Basis Codes anlegen; sie gehören dem Besitzer der Basis (Sperre, Wipe, „am Server löschen“ richten sich nach ihm), `updatedBy` nennt, wer sie geändert hat.
- **Verschlüsselung:** AES-256-GCM aus `node:crypto`, je Code 12 Byte Zufalls-Nonce, zusätzliche Daten `rust-companion/base-code/v1:<code-id>:<basis-id>`. Gespeichert wird `Nonce | Prüfwert | Geheimtext` in einer Spalte. Beim Anlegen entsteht erst die Zeile mit leerem Geheimtext (für die ID), dann in derselben Transaktion der Geheimtext; nie ein Klartext. Puffer mit Klartext werden nach dem Ver- und Entschlüsseln genullt; die Zeichenkette aus dem JSON-Rumpf und die Antwort lassen sich in JavaScript nicht nullen und leben bis zur Speicherbereinigung.
- **Schlüsseldatei:** `codes.key` im Datenordner (32 Byte, 0600) oder `RC_API_CODE_KEY_FILE` (absoluter Pfad, nur mit `RC_API_LISTEN`). Angelegt nur, wenn noch kein Code gespeichert ist. Fehlt sie bei gespeicherten Codes oder hat sie nicht 32 Byte, läuft der Dienst weiter: Basen gehen, Codes sind weder lesbar noch anlegbar (503 `codes_unavailable`, `codes.readable: false`), das Log nennt den Grund ohne Inhalt; ein neuer Schlüssel wird nie still angelegt. Passt der Schlüssel nicht, scheitert die Prüfung von GCM: 503 und eine Log-Zeile mit der Nummer des Codes. Bezeichnungen ändern und Codes löschen geht ohne Schlüssel.
- **Löschen am Server:** `secure_delete` gilt für die ganze Verbindung des Dienstes (beim Anlegen des Moduls gesetzt), damit auch Löschungen über Fremdschlüssel (Basis samt Codes und Abrufen) und überschriebene Geheimtexte und Notizen erfasst sind; danach `wal_checkpoint(TRUNCATE)` ohne Wartezeit, bei belegtem WAL beim nächsten Schreiben oder Aufräumen wieder. `user block` (eigene Verbindung der Kommandozeile) setzt `secure_delete` selbst und leert das WAL, wenn der Dienst es nicht gerade hält (sonst beim nächsten stündlichen Aufräumen des Dienstes).
- **Wipe:** gemeinsam mit RCP-0054 über `api_map_wipes` (zuletzt gemeldete Kennung je Nutzer und Rust-Server). Codes früherer Wipes löscht der Server erst nach bestätigtem Wipe (neu gefasst im Nachtrag unten; die erste Fassung löschte sofort nach jeder Meldung, auch über die Karte). Basen früherer Wipes werden 30 Tage nach dem Wechsel gelöscht, Basen ohne Merker ihres Besitzers (90 Tage ohne Abruf, RCP-0054 räumt den Merker ab) beim nächsten Aufräumen (höchstens stündlich). Begründung für die Abweichung von „zwei verschiedene Meldungen“: siehe Akzeptanzkriterium B. Berichtigt (Nacharbeit): Die erste Fassung schickte entgegen diesem Satz auch Kennungen aus dem Stand `last` und über die Karte unbestätigte Kennungen, und die Bestätigung der App griff nur bei lokalen Codes; siehe Nachtrag.
- **Abruf-Protokoll:** `api_base_code_views` (Code, Nutzer, Zeit, nie der Wert), je Code die letzten 20; die Liste zeigt je Code den letzten Abruf aus der eigenen Sicht. Das Log vermerkt jeden Abruf mit Nummern (`Nutzer #n (Gerät #m): Türcode #c (Basis #b) abgerufen`).
- **Grenzen:** 20 Basen je Nutzer, Server und Wipe; 60 insgesamt und 3 Rust-Server je Nutzer (wie RCP-0054 gegen erfundene Relay-IDs); 12 Codes je Basis; Name 40, Notiz 2000, Bezeichnung 40 Zeichen, Code 4 bis 8 Ziffern (gleich `shared/bases.ts`, ein Test hält beide gleich); Name je Besitzer, Server und Wipe eindeutig. Abrufe im Klartext 30 je Nutzer auf Vorrat, Nachschub 30 je 10 min; 10 je Code auf Vorrat, Nachschub 10 je 10 min; Änderungen 30 je Nutzer auf Vorrat, 1 je 2 s. Rumpf beim Anlegen und Ändern einer Basis höchstens 16 KiB (Notiz mit 2000 Zeichen).
- **`user block`** löscht die geteilten Codes des Nutzers (auch die, die andere an seinen Basen angelegt haben), blendet seine Basen aus (wie RCP-0054), `unblock` zeigt sie ohne Codes wieder.
- **App, Anker:** Eine eigene geteilte Basis behält in `bases` eine Zeile als Anker (`remote_id`, `visibility = 'team'`): Name (letzter bekannter), Geräte, Kameras und die privaten Codes der Basis (sonst hätten private Codes einer geteilten Basis keinen Ort). Notiz und Marker werden beim Teilen dort gelöscht (`secure_delete`, WAL geleert) und stehen nur am Server. Anker zählen nicht zu den lokalen Basen (Grenze, Namen, Übernehmen). Eigene geteilte Basen ohne Anker (von einem anderen Gerät) bekommen beim ersten privaten Code einen. Kennt der Server eine eigene geteilte Basis nicht mehr (der Abruf begann nach dem Anker), zeigt die App sie mit „Als private Basis behalten“ (Name, Geräte, Kameras, private Codes; ohne Notiz) oder „Löschen“.
- **App, Wechsel der Sichtbarkeit:** „privat“ → „geteilt“ (Basis): am Server anlegen, dann zum Anker machen; scheitert das Anlegen, bleibt alles lokal; scheitert der Anker, wird die neue Basis am Server wieder gelöscht. Codes bleiben dabei privat. „privat“ → „geteilt“ (Code): `bases.handOver` gibt den Wert einmal an die Anfrage an den Server und löscht ihn lokal erst danach (sicher); scheitert die Anfrage, bleibt er lokal. „geteilt“ → „privat“ (Code): Wert holen, lokal anlegen, am Server löschen; scheitert das, wird die lokale Kopie sicher gelöscht. „geteilt“ → „privat“ (Basis): erst alle Werte holen (scheitert einer, ändert sich nichts), lokal anlegen (Anker wird private Basis mit Name, Notiz, Marker, Codes), am Server löschen; scheitert das, wird der Anker wiederhergestellt und die eingefügten Codes sicher gelöscht. Nur eigene Basen und Codes lassen sich auf „privat“ stellen.
- **App, Marker:** Eine geteilte Basis zeigt nur auf geteilte Marker. Zeigt eine private Basis beim Teilen auf einen privaten Marker, fragt die App: „Marker mitteilen“ (die App stellt den Marker über RCP-0054 auf „Team“; scheitert das, wird die Basis nicht geteilt) oder „Verknüpfung lösen“. Beim Anlegen mit „Geteilt“ wird ein gewählter privater Marker mitgeteilt. Beim Zurückholen bleibt die Verknüpfung, wenn der Team-Marker in der lokalen Kopie der Karte steht (eine private Basis darf auf einen Team-Marker zeigen, RCP-0054).
- **App, nichts lokal:** Der Stand der geteilten Basen (Name, Notiz, Bezeichnungen) liegt nur im Speicher, nicht in `rust_state` (kein Betrieb ohne Server wie bei der Karte; ohne Verbindung zeigt die Ansicht eigene Anker und lokale Basen, geteilte Codes sind nicht verfügbar). Anzeigen und Kopieren fragen je Aufruf den Server (`fetchCode`, einzige Stelle); Anzeigen 30 s, Zwischenablage über `bases.copyFrom` mit derselben Frist und Prüfung wie private Codes. `store` nimmt nur `desktopBasesShowTeam` und `desktopBasesShareAck` auf.
- **App, Rückfrage:** Beim ersten Teilen eines Codes (Code teilen oder neuer geteilter Code) lehnt der Hauptprozess ohne Bestätigung ab (`ask: 'confirm'`, Text `SHARE_CODE_WARNING`); bestätigt, merkt er das (`desktopBasesShareAck`) und fragt nicht wieder.
- **App, Abruf:** höchstens alle 15 s, solange die Ansicht „Basen“ den Stand fragt, nach eigener Änderung und nach jedem Anzeigen sofort; aktuell bis 45 s nach dem letzten Abruf (sonst nur lesen). Nach `no_report` stößt die App wie bei der Karte eine Team-Meldung an.
- **App, Oberfläche:** Kennzeichen „geteilt“ / „von <Name>“ in der Liste, Besitzer und letzter Bearbeiter im Kopf, „Mit dem Team teilen“ / „Privat machen“ an der Basis, „Teilen“ / „Privat machen“ und „privat“/„geteilt“ je Code, „zuletzt angezeigt von <Name>, <Zeit>“, „Sichtbar für: Privat | Geteilt“ beim Anlegen (Standard „Privat“) und beim neuen Code an eigenen geteilten Basen, Schalter „Basen von Teammitgliedern zeigen“ (Standard an), nur lesbare Basen mit Grund (`stale_team`: „Der Code gehört <Name>; dessen App war seit über einem Tag nicht am Companion-Server …“). Einstellungen „Companion-Server“: Hinweis und „Meine geteilten Basen und Codes am Server löschen“ (danach werden Anker private Basen ohne Notiz); Hinweise bei „Abmelden“ und „Kopplung entfernen“. Die Kennzeichen auf der Karte nennen auch geteilte Basen an Team-Markern.
- **Was hinausgeht:** Relay-ID, Wipe-Kennung, Name, Notiz und Server-ID des geteilten Markers einer Basis; Bezeichnung und Wert geteilter Codes beim Anlegen und Ändern. Nie Geräte, Kameras, IDs der App, private Codes (außer beim ausdrücklichen Teilen eines Codes).

Angepasste bestehende Tests: `rcp-0043-desktop-basen` (Quelltext: `secretOf` wird zusätzlich von `handOver` gerufen; `BaseCodeSecret` zusätzlich in `main/sharedbases.ts`), `rcp-0027-kern` (neue Dateien `codekey.ts`, `sharedbases.ts` im Bot), Rauchtest `[RCP-0043]` (Untertitel der Ansicht ohne „kommt mit dem Companion-Server“). Neue Tests: `test/rcp-0055-companion-server-basen.test.ts` (Server), `test/rcp-0055-desktop-basen.test.ts` (App, Brücke, Quelltext, echte Umsetzung gegen den echten Server), Rauchtest `[RCP-0055]` mit Bildschirmfotos `basen-team`, `basen-teilen-rueckfrage`, `basen-geteilt`, `basen-stale`, `einstellungen-basen`.

## Offen / nicht geprüft

- Kein Test gegen einen echten Server mit HTTPS und Reverse-Proxy; Zeitverhalten über Team-Grenzen nicht gemessen.
- „Übernehmen“ nach einem Wipe gilt nur für private Basen; geteilte Basen früherer Wipes sind am Server ausgeblendet und werden nach 30 Tagen gelöscht.
- „Meine geteilten Basen am Server löschen“ macht Anker zu privaten Basen, auch wenn dann mehr als 20 private Basen oder doppelte Namen entstehen (nur beim Speichern geprüft).
- Ein ausgetretenes Mitglied behält seine geteilten Basen; ihre Codes kann das alte Team nicht mehr abrufen (keine Beziehung). Übergabe an ein anderes Mitglied gibt es nicht.
- Die Codes, die ein Teammitglied an einer fremden Basis angelegt hat, gehen mit der Sperre des Besitzers verloren.

## Nachtrag: Nacharbeit nach Review

Stand 2026-12-14. Befunde eines unabhängigen Reviews, behoben:

1. **Wipe-Regel (neu gefasst):** Die gemerkte Kennung eines Nutzers je Rust-Server (`api_map_wipes`, gemeinsam mit RCP-0054) ersetzt nur eine **vollständige** Kennung (Seed, Größe, Wipe-Zeit ungleich 0) mit **größerer Wipe-Zeit**; ältere oder unvollständige Meldungen ändern nichts, auch nicht das Ausliefern (alte Basen und Einträge werden dadurch nicht wieder sichtbar; Anlegen einer Basis nur im zuletzt gemeldeten Wipe, sonst 400). Codes früherer Wipes löscht der Server nur, wenn der Besitzer **dieselbe neue Kennung zweimal über die Basen** gemeldet hat, mindestens 60 s auseinander (`api_map_wipes.bases_first`, `reported`), und nur Codes von Basen mit **kleinerer Wipe-Zeit**. Der Weg der Karte (`map.seen`) löst kein Löschen mehr aus; Dritte können nichts auslösen. Mit `peek=1` liest eine Anfrage nur (Karte und Basen, auch Ändern der Karte): keine Meldung, keine Bestätigung. Die App meldet für Karte und Basen nur die Kennung der bestehenden, bestätigten Verbindung (`bases.liveWipe`, `known` `live`); im Stand `last` liest sie mit `peek`, Ändern geteilter Basen geht dann nicht. `hasOlderCodes` zählt Anker eigener geteilter Basen früherer Wipes mit, damit auch nur geteilte Codes die Zwei-Schritt-Bestätigung der App auslösen. Begründung: Eine einzelne unbestätigte oder veraltete Kennung (zweites Gerät, unvollständige Serverinfo, Karte) durfte Codes nicht endgültig löschen.
2. **Mehrdeutige Netzfehler** (`unreachable`, `timeout`): Beim Zurückholen (Basis und Code, ebenso Marker „Team → nur ich“ in `map.ts` über `SharedMap.check`) behält die App die lokale Kopie, fragt den Stand neu und entscheidet dann: am Server noch da → Vorgang fehlgeschlagen, lokale Kopie sicher zurückgenommen; weg → Erfolg; nicht feststellbar → die lokale Kopie bleibt (doppelt ist besser als weg), mit Hinweis. Beim Teilen: nach einem mehrdeutigen Fehler Stand neu; eine eigene, noch unverankerte Basis gleichen Namens bzw. ein neuer Code gleicher Bezeichnung gilt als angekommen (Anker gesetzt bzw. lokaler Code gelöscht), sonst bleibt alles lokal. Die Karte ruft nach einem solchen Fehler den Stand neu ab.
3. **Anker je Zugang:** `bases.remote_key` (Migration 0021, additiv) hält den Zugang (Hash aus Adresse und angemeldeter SteamID, `companion.mapAccess().owner`); zugeordnet wird nur bei Gleichheit. Anker eines anderen Zugangs zeigt die Ansicht als „gehört zu einem anderen Companion-Zugang“ mit „Als private Basis behalten“ (`setBaseVisibility(ctx, 'local', anker, 'own')`); „Löschen“ an solchen Ankern entfällt (es hätte über die ID eine fremde Basis treffen können). Altzeilen ohne Zugang: gehört die Basis am Server dem Nutzer, einmal zugeordnet; sonst (frischer Stand ohne sie) als private Basis gezeigt, nichts gelöscht. „Meine geteilten Basen am Server löschen“ löst nur Anker dieses Zugangs und ohne Zugang.
4. **Abruf-Protokoll:** Der Besitzer einer Basis sieht jeden Abruf der Codes seiner Basen, auch von Nutzern außerhalb seiner Sicht (`lastViewed.by` = „ehemaliges Teammitglied“, ohne Namen und SteamID); andere sehen weiter nur Abrufe sichtbarer Nutzer.
5. **Eimer je Code** gilt je Code und Nutzer (`codeRevealsPerCode`, 10, dann 1 je 60 s): fremde Abrufe sperren den Besitzer nie.
6. **Kleinigkeiten:** (a) Beim Start öffnet der Server einen gespeicherten Code probeweise; scheitert das (ersetzter Schlüssel), sind Codes weder lesbar noch anlegbar (503 `codes_unavailable`, `keyState() = 'mismatch'`, Log-Zeile), kein Gemisch alter und neuer Codes. (b) Am Notizfeld geteilter Basen (und beim Anlegen mit „Geteilt“): „Keine Codes in die Notiz schreiben: Notizen sind für das Team bis zu 30 Tage sichtbar und liegen unverschlüsselt am Server“. (c) `desktopSharedMap` wird beim Abmelden und Entfernen des Servers sofort geleert (`companion` `onForget` → `sharedMap.forget()`).

Tests: `test/rcp-0055-companion-server-basen.test.ts` (Wipe: Karte, Dritte, unvollständige Kennungen, einmalige Meldung, zweite Meldung nach 60 s, `peek`; ältere Kennung; Protokoll für den Besitzer; Eimer je Code und Nutzer; ersetzter Schlüssel), `test/rcp-0055-desktop-basen.test.ts` (Nacharbeit N1 bis N3: `peek` im Stand `last` und für die Karte, Leeren beim Abmelden, Anker als Codes früherer Wipes, mehrdeutige Fehler in beiden Richtungen samt Karte, Anker je Zugang, Altzeilen). Angepasst: `rcp-0054-companion-server-marker` (Abfragen mit anderer Kennung nehmen jetzt eine ältere, weil eine neuere die gemerkte Kennung ersetzt), `rcp-0054-desktop-marker` (nach dem Netzfehler beim Zurückholen fragt die App nach; der Stand ist danach aktuell).
