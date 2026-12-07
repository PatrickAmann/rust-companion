---
id: RCP-0016
title: Geräte per Button umbenennen und entfernen
status: ready
type: feature
priority: 2
depends_on: [RCP-0015]
created: 2026-12-07
---

# RCP-0016: Geräte per Button umbenennen und entfernen

## Nutzer

Button hat den Hinweis gezeigt – das ist ziemlich räudig so. Können wir bei solchen Buttons stattdessen ein Text-Input einbauen, welches dann den neuen Namen empfängt und den entsprechenden Command im Hintergrund ausführt? Bei anderen Buttons ebenfalls die Aktion im Hintergrund ausführen.

(2026-12-07, nach dem Live-Test von RCP-0015 auf piscord-test. Antworten auf Rückfragen: Die Piscord-Seite plant der Orchestrator selbst als PSC-0018; eine Bestätigungs-Rückfrage und ein Button „Entfernen“ an den Geräte-Karten kommen mit hinein.)

## Akzeptanzkriterien

- Der Button „Umbenennen“ an einer Geräte-Karte fragt den neuen Namen ab, vorausgefüllt mit dem aktuellen Namen. Nach dem Abschicken benennt der Bot das Gerät um, wie `!rust geraet <Nummer> name <Name>`, und der Drückende bekommt eine kurze Rückmeldung mit dem neuen Namen. Die Karte zeigt den neuen Namen.
- Ein neuer Button „Entfernen“ an jeder Geräte-Karte fragt vorher nach („<Name> wirklich entfernen?“). Nach Bestätigen entfernt der Bot das Gerät samt Karte, wie `!rust geraet <Nummer> entfernen`.
- Umbenennen und Entfernen per Button dürfen nur Admins und Moderatoren. Andere bekommen als Rückmeldung den Grund, es ändert sich nichts.
- Kein Button an den Karten des Bots verweist mehr nur auf einen Befehl; jeder führt seine Aktion selbst aus.
- Kann der Piscord-Server keine Eingabe bzw. Bestätigung an Buttons, zeigt der Bot die Buttons „Umbenennen“ und „Entfernen“ nicht; die Befehle bleiben.
- Die Befehle `!rust geraete` und `!rust geraet <Nummer> name|entfernen` bleiben unverändert.

## Nicht-Ziele

- Änderungen in Piscord (PSC-0018).
- Weitere Aktionen an Geräten (Gruppen, Zeitsteuerung).
- Buttons an anderen Karten (Raid-Alarm, Info, Team).

## Notizen

- Braucht Piscord PSC-0018 (Texteingabe und Bestätigung an Bot-Buttons) und ein Piscord-Release damit; danach `@piscord/bot` neu einbinden (`scripts/update-piscord-bot.sh`). Die Abhängigkeit steht hier, weil `depends_on` nur Specs dieses Repos kennt.
- Ausgangslage: RCP-0015, Button `geraet:<entityId>:name` antwortet mit einem Hinweis auf den Befehl (Live-Test 2026-12-07).
