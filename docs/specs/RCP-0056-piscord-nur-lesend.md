---
id: RCP-0056
title: Piscord zeigt nur an, Befehle im Teamchat beantwortet die App
status: active
started: 2026-12-13
type: feature
priority: 2
depends_on: [RCP-0053]
created: 2026-12-13
---

# RCP-0056: Piscord zeigt nur an, Befehle im Teamchat beantwortet die App

## Nutzer

Patrick (2026-12-13): „Keine ‚schreibenden‘ Befehle vom Piscord-Bot (auch nicht ingame) anbieten, sondern lediglich lesend arbeiten lassen.“ Auf die Rückfrage, was neben den Tracker-Befehlen wegfällt: Geräte schalten und verwalten, Teamchat Piscord → Spiel. „`!time` soll jedoch ingame weiterhin die Zeit wie bisher anzeigen. Können wir diese Funktionalität dann auf die App auslagern? Damit der Bot hier auch raus ist?“ – „Passt so, Einstellung standardmäßig ein, damit `!time` funktioniert als Default.“

Die eine Regel: Alles Ändernde geschieht in der App; Piscord und der Bot zeigen nur an. Die Tracker-Befehle streicht schon RCP-0053.

## Akzeptanzkriterien

### A. Bot

- **Geräte:** Die Karten im Kanal `geraete` bleiben als Anzeige, ohne Buttons (An/Aus, Umbenennen, Entfernen). `!rust geraet <n> name …` und `!rust geraet <n> entfernen` entfallen mit einem festen Antwortsatz (geschieht jetzt in der App); `!rust geraete` bleibt als Liste. Ein Druck auf einen Button einer alten, noch nicht erneuerten Karte wird mit demselben Satz beantwortet und schaltet nichts.
- **Teamchat-Brücke:** Spiel → Kanal `team` bleibt. Die Richtung Kanal → Spiel entfällt: Nachrichten im Kanal `team` gehen nicht mehr in den Teamchat (keine Antwort darauf, damit der Kanal nicht vollläuft).
- **`!time` im Spiel:** Der Bot antwortet im Teamchat nicht mehr. `!time` in Piscord (Kanal, DM) bleibt, weil es nur anzeigt.
- Der Bot sendet über Rust+ damit nichts mehr, was das Spiel verändert: kein `setEntityValue`, kein `sendTeamMessage`. Ein Test prüft das am Quelltext des Kerns bzw. an den Anfragen eines gestellten Relays.
- **Es bleiben vorerst** die Einrichtungsbefehle: `!rust link`/`unlink`/`accounts`, `!rust server use`, `!rust main`, `!rust setup`, der Test-Alarm. Sie fallen weg, sobald die App die Einrichtung am Companion-Server kann (eigene Spec).
- Hilfe (`help.ts`), `deploy/README.md` und `CLAUDE.md` folgen.

### B. App: Befehle im Teamchat

- Die Einstellung „Befehle im Teamchat beantworten“ ist **standardmäßig an** (bisher aus). Wer sie schon von Hand gesetzt hat, behält seine Wahl; wer nie etwas gesetzt hat, bekommt „an“. Die Einstellungen sagen, dass die App dann im Namen des eigenen Accounts in den Teamchat schreibt, und zwar nur als Antwort auf `!time` und `!timer`.
- **Nur eine Antwort je Frage, auch mit mehreren Apps im Team:** Jede App wartet nach einem `!time`/`!timer` eine kurze, zufällige Zeit (0,3 bis 1,5 s) und antwortet nicht, wenn in dieser Zeit schon eine Antwort auf dieselbe Frage im Teamchat steht (erkannt an der Form der Antwort, unabhängig vom Absender). Das braucht keinen Companion-Server und gilt auch, wenn nur ein Teil des Teams die App nutzt.
- Die Antwort auf `!time` hat dieselbe Form wie bisher beim Bot (`HH:MM – <n> Minuten bis Tag|Nacht`).
- Die bestehenden Grenzen bleiben (3 s Abklingzeit je Befehl, höchstens 5 Timer aus dem Chat).

## Grenzen (hart)

- Die App schreibt in den Teamchat nur als Antwort auf einen dort getippten Befehl, nie von selbst, und nur über Rust+ (`sendTeamMessage`). Keine automatisierten Eingaben ins Spiel.
- Was Piscord anzeigt, bleibt unverändert.

## Bekannte Folgen

- `!time` im Spiel wird nur beantwortet, solange die App eines Teammitglieds läuft; der Bot antwortete rund um die Uhr.
- Schalten von Geräten und Schreiben in den Teamchat aus Piscord gibt es nicht mehr; beides geht in der App (Geräte) bzw. im Spiel.

## Offen

- Zwei Apps können im selben Augenblick antworten, wenn beide zufällig fast gleich lang warten und der Broadcast der ersten Antwort die zweite nicht rechtzeitig erreicht. Dann stehen zwei gleiche Antworten im Chat; das ist hingenommen.
