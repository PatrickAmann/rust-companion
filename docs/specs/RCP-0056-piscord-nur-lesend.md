---
id: RCP-0056
title: Piscord zeigt nur an, Befehle im Teamchat beantwortet die App
status: done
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

## Umsetzung

Stand 2026-12-13, auf dem Branch `claude/desktop-app`, nicht committet.

**Bot (A):**

- `packages/core/src/devices.ts`: nur Anzeige. Karten und Texte ohne Buttons; Schalten (`setEntityValue`, Frist, Nachlesen), Umbenennen, Entfernen und die Rechteprüfung sind entfernt (`rename`, `remove`, Option `isStaff`). `press(i, text)` beantwortet jede Button-ID der Form `geraet:<id>:an|aus|name|entfernen` mit dem übergebenen Satz und schaltet nichts; andere Button-IDs bleiben unbeantwortet wie bisher.
- `packages/core/src/app.ts`: Satz `DEVICES_IN_APP` („Geräte schalten, umbenennen und entfernen geschieht jetzt in der App (Geräte & Kameras); Piscord zeigt sie nur an.“) für `!rust geraet …` (jede Form, jede Rolle, ohne Rechteprüfung: es wird ja nichts geändert) und für Buttons alter Karten. `!rust geraete` und `!time` in Piscord bleiben.
- `packages/core/src/teamchat.ts`: nur noch Spiel → Kanal samt `getTeamChat` nach der Verbindung. Entfernt: Kanal → Spiel, Antwort „Nicht ins Spiel gesendet …“, Echo-Unterdrückung, Antwort auf `!time` im Teamchat (RCP-0025), Option `commands`.
- `packages/core/src/help.ts`: Gruppe „Geräte“ nur mit `!rust geraete` und dem Satz „Schalten, Umbenennen und Entfernen geschehen in der App (Geräte & Kameras).“; Kanal `team`: „Team-Ereignisse und Teamchat aus dem Spiel“.
- Die Desktop-App nutzt weder `teamchat.ts` noch `devices.ts` des Kerns (eigene Fassungen in `apps/desktop/src/main/`); nichts davon fehlt ihr.
- `apps/bot/src/api.ts` (Rest aus RCP-0053): per Steam angemeldete Geräte ohne `relay` bekommen an allen Tracker-Wegen 400 `bad_request` („„relay“ fehlt (Relay-ID des Rust-Servers)“); der Übergang über die Team-Beziehung zum Bot (403 `no_team`) ist entfernt. Token der Kommandozeile ohne `relay` wie bisher. `me().tracker.allowed` bleibt in der Antwort, weil die App das Feld streng prüft (`companion-api.ts` wirft ohne es); es hat für die Trackerliste keine Bedeutung mehr.
- `deploy/README.md` (Abschnitt „Piscord only displays“), `CLAUDE.md`.

**App (B):**

- `apps/desktop/src/main/settings.ts`: `teamChat` standardmäßig an. Bisher schrieb `set` den vollen Stand samt aller Standardwerte, „nie gesetzt“ und „aus gesetzt“ waren also nicht zu unterscheiden. Ohne Migration: Der Eintrag `desktopSettings` trägt ab jetzt `v: 2` und nur die Schalter, die der Nutzer selbst gesetzt hat; fehlt einer, gilt der Standard. In älteren Einträgen (ohne `v`) bleibt `teamChat: true` an, `teamChat: false` gilt als nie gesetzt und wird an. Grund: dort ist die Wahl nicht erkennbar; bis RCP-0056 war „aus“ der Standard und stand in jedem Eintrag, sobald irgendein Schalter geändert wurde.
- `apps/desktop/src/main/chatcommands.ts`: vor jeder Antwort wartet die App zufällig 0,3 bis 1,5 s (`ANSWER_DELAY_MIN_MS`/`MAX_MS`, Option `delay`, Tests 0). Steht in dieser Zeit eine Antwort auf dieselbe Frage im Teamchat (`isAnswer`, unabhängig vom Absender), antwortet sie nicht (Log nur „schon von einer anderen App beantwortet“). Erkannte Formen: `!time` `HH:MM – <n> Minute(n) bis Tag|Nacht` und `HH:MM (Tag-/Nacht-Länge wird noch gemessen)` (die zweite Form gibt `gametime.ts` aus, solange gemessen wird); `!timer` alle Formen, die `activity.ts` schreibt (`Timer: …`, `Timer „…“ läuft: <n> min`, `Keine Timer. Anlegen: …`, `Aufruf: !timer …`). „Keine Zeit: …“ zählt nicht: eine App ohne Antwort soll eine mit Antwort nicht stumm machen. Die Prüfung läuft nach der Wartezeit und noch einmal nach dem Bauen der Antwort; ausgeschaltet während der Wartezeit: keine Antwort. Die Antwort auf `!time` ist `gameTime.command` des Kerns wie beim Bot.
- `!timer <Name> <Minuten>` legt den Timer in jeder App sofort an (jede App merkt ihn sich und benachrichtigt), nur die Antwort unterliegt der Abstimmung. `!time` fragt den Server erst nach der Wartezeit und nur, wenn die App antwortet.
- **Die App schreibt nur Antworten** (harte Grenze): Die bisherige Ansage „Timer „…“ ist abgelaufen“ gilt nur noch für Timer aus `!timer`, deren Anlegen diese App selbst bestätigt hat (eine späte Antwort auf den Befehl, gemerkt im Speicher; nach einem Neustart keine Ansage, abgebrochen keine Ansage). Timer aus der App und die Vorwarnungen des Oil-Rig-Timers (RCP-0042) gehen nicht mehr in den Teamchat, nur als Benachrichtigung und Ereignis (`ChatCommands.say`, `Activity.say` und die Option `say` der Automation sind entfernt). Grund: mit der Einstellung standardmäßig an hätte die App sonst von selbst geschrieben, und mehrere Apps hätten jeden Ablauf mehrfach angesagt.
- Bestehende Grenzen bleiben: 3 s Abklingzeit je Befehl, eine offene Antwort je Befehl, höchstens 5 Timer aus dem Chat, 128 Zeichen.
- `SettingsView.tsx`: Erklärtext „Die App schreibt dann im Namen deines Accounts in den Teamchat, und zwar nur als Antwort auf „!time“, „!timer <Name> <Minuten>“ und „!timer“ (dazu die Ansage, wenn ein so angelegter Timer abläuft). Nutzen mehrere im Team die App, antwortet nur eine: jede wartet kurz und schweigt, wenn schon eine Antwort im Chat steht.“

**Tests:**

- Neu: `test/rcp-0056-piscord-nur-lesend.test.ts` (Quelltext von `packages/core/src` und `apps/bot/src` ohne `setEntityValue`/`sendTeamMessage`, Hilfe, Satz).
- Ersetzt (Verhalten gestrichen): `rcp-0013-teamchat` „Piscord → Spiel“, „Fehler beim Senden“, „Echo“ durch „RCP-0056 Piscord → Spiel entfällt“ (keine Anfrage, keine Antwort, auch ohne Verbindung; kein Echo-Schutz mehr); `rcp-0025-spielbefehl` (Antwort auf `!time` im Spiel, `createTeamChat` mit Befehlen) durch „keine Antwort, keine Zeitabfrage, Nachricht im Kanal“, „`!time` in Piscord bleibt“ und „`createTeamChat` nur Weitergabe“; `rcp-0015-geraete` „Schalten“ durch „RCP-0056 Buttons alter Karten“ (fester Satz für alle Aktionen, alte Nachrichten, andere Kanäle, ohne Verbindung, ohne Warten auf hängenden Tick), Button-Erwartungen der Karten durch „keine Buttons“, Befehle `name`/`entfernen` durch einen Test mit allen Formen und Rollen, neu „Karten mit Buttons früherer Fassungen werden bearbeitet, nicht neu gesendet“; `rcp-0015-impl-devices` „Schalten“ und „entfernen“; `rcp-0016-geraete-buttons` und `rcp-0016-impl-buttons` gelöscht (nur Umbenennen/Entfernen per Button); `rcp-0017-hilfe` ohne die beiden Befehle; `rcp-0052-companion-team` [AK C], `rcp-0052-server-nacharbeit` (`user block`) und `rcp-0053-companion-tracker-team` „Übergang“ auf `relay`/400 umgestellt; `rcp-0032-desktop-alarme` Standardwert, „ausgeschaltet“, „Ansage“, Verdrahtung im Kern, dazu neu: Einstellung nie gesetzt/aus gesetzt/alter Eintrag, Schweigen bei fremder Antwort, Wartezeit und Ausschalten während der Wartezeit, Form der Antworten; `rcp-0042-desktop-szenen-regeln` Oil Rig ohne Teamchat; `rcp-0031-desktop-geraete` „Neuverbindung“ schaltet die Teamchat-Befehle aus (ihre Anmeldung je Verbindung kostet Vorrat der Drossel, der bei stehender Uhr des Tests nicht nachwächst); Rauchtest `[RCP-0032]` Einstellung an, aus = keine Antwort, an = Antwort, vorher nichts im Teamchat.
- Unverändert: `rcp-0015-piscord` und `rcp-0016-piscord` prüfen `PiscordChat` gegen echtes Piscord (Buttons senden, `buttons: null` entfernt sie, Interaktion beantworten). Der Bot braucht das weiter: Entfernen der Buttons alter Karten und Antwort auf deren Druck.

## Offen / nicht geprüft

- Zwei Apps können im selben Augenblick antworten, wenn beide zufällig fast gleich lang warten und der Broadcast der ersten Antwort die zweite nicht rechtzeitig erreicht. Dann stehen zwei gleiche Antworten im Chat; das ist hingenommen.
- Nicht an einem echten Server geprüft: wie schnell der Broadcast einer Antwort bei den anderen Apps ankommt (0,3 bis 1,5 s sind geschätzt).
- Ein von Hand eingetragenes Token eines per Steam angemeldeten Geräts (statt eines Tokens der Kommandozeile) bekommt an den Tracker-Wegen jetzt 400, weil die App mit Token von Hand kein `relay` schickt. Vorgesehen ist dort ein Token der Kommandozeile.
- Wer die Einstellung vor RCP-0056 von Hand ein- und wieder ausgeschaltet hat, bekommt sie einmal wieder an (siehe Umsetzung).
- Die Ansage abgelaufener Chat-Timer gilt nur bis zum Neustart der App, die das Anlegen bestätigt hat.
