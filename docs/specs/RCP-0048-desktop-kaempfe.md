---
id: RCP-0048
title: Desktop-App, Ansicht „Kämpfe“ aus dem Log des Rust-Clients
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0035, RCP-0037, RCP-0046]
created: 2026-12-11
---

# RCP-0048: Desktop-App, Ansicht „Kämpfe“ aus dem Log des Rust-Clients

## Nutzer

Patrick will nach einem Kampf sehen, gegen wen er gekämpft hat, wie viel Schaden in beide Richtungen ging, mit welchen Waffen und wohin er trifft. Die Daten stehen in `<Rust>\output_log.txt`: Tode immer, Treffer und Kills nur, wenn er im Spiel `combatlog` in die Konsole tippt (Befund vom 2026-12-11 in `docs/PLAN.md`, Phase 4). Zielbild: `docs/mockups/06-desktop-kaempfe.html`. Dazu zwei Wünsche zum Rust-Ordner: Steam liegt bei ihm unter `D:\Steam` und wird nicht gefunden; der Ordner soll sich außerdem über die Ordnerauswahl des Systems wählen lassen.

## Akzeptanzkriterien

- **Ein Leser, zwei Abnehmer.** Der Leser aus RCP-0037 (`createLogTail`) liest `output_log.txt` wie bisher nur lesend, inkrementell, asynchron und nur von lokalen Laufwerkspfaden. Er bedient die Server-Erkennung und, nur bei eingeschalteter Auswertung, die Kämpfe. Die Datei wird nie doppelt gelesen.
- **Todesmeldung** `…|You died: killed by <Name> (<SteamID64>)`: immer erfasst, auch ohne Kampf-Log. Der Name darf Leerzeichen, Klammern und beliebige Zeichen enthalten. Jede andere Fassung (`You died: <Text>`) erscheint als „Tod: <Text>“ ohne Gegner.
- **Kampf-Log** (Kopfzeile mit Zeitstempel, danach Datenzeilen ohne): Spalten nach den Stellen der eigenen Kopfzeile (die Breiten wechseln je Aufruf), leere Spalte `info` bleibt leer. Zeitpunkt eines Treffers = Zeitstempel der Kopfzeile minus „Sekunden her“.
- **Entdoppeln:** Überlappende Kampf-Logs zählen jeden Treffer einmal (gleicher Angreifer, Ziel, Waffe, Zone, `old_hp`, `new_hp`, `info`, Zeitpunkte höchstens 2 s auseinander). Gleiche Zeilen innerhalb eines Logs sind verschiedene Treffer (Schrot).
- **Kämpfe:** Treffer zwischen mir und derselben Kennung `player_<Zahl>`, höchstens 30 s auseinander, sind ein Kampf mit Beginn, Dauer, Schaden in beide Richtungen, Treffern, Waffe, Distanz, Zone und Ausgang (Kill, Tod, sonst „überlebt“). Treffer auf Bauteile, Objekte und `N/A` zählen nicht; `projectile_los_detailed` wird am zeitlich passenden Kampf als „durch Deckung“ vermerkt; `wounded` wird gezählt.
- **Tod und Kampf-Log zusammenführen:** Enthält ein späteres Kampf-Log den tödlichen Treffer zu einer Todesmeldung, ist es ein Kampf und ein Tod.
- **Namen zu Kennungen:** Steht zur Zeit einer Todesmeldung (±5 s) genau eine Kennung mit einem tödlichen Treffer auf mich im Kampf-Log und gibt es im selben Fenster keinen zweiten Tod, gilt Name und SteamID für diese Kennung: innerhalb derselben Verbindung des Clients und höchstens sechs Stunden davor und danach. Solche Kämpfe tragen „Name aus früherem Tod“. Alle anderen Gegner heißen „Unbekannt #n“.
- **Auswertungen** für „Dieser Wipe“, „Heute“, „Diese Sitzung“: Kills, Tode, K/D („nur erfasste Kämpfe“), Schaden ausgeteilt und kassiert, Kopftreffer-Anteil; Gegnerliste; eigene Waffen; Trefferzonen in beide Richtungen.
- **Einstellung, Standard aus:** Hauptschalter „Log des Rust-Clients lesen“, darunter „Aktiven Server automatisch erkennen“ und „Kämpfe auswerten“. Wer RCP-0037 eingeschaltet hatte, behält die Erkennung; „Kämpfe auswerten“ ist aus, bis der Nutzer es einschaltet. Aus heißt: kein Dateizugriff für diesen Zweck und keine neuen Daten; vorhandene Kampf-Daten bleiben, bis „Kampf-Daten löschen“ (mit Bestätigung) sie entfernt.
- **Ansicht „Kämpfe“** zwischen „Session-Statistik“ und „Spieler & Tracker“, nach dem Mockup: Zustand der Quelle im Kopf, Hinweis (Tode von selbst, Treffer nur nach `combatlog`, Tipp `bind f6 combatlog` als Text, 30 Einträge, rund 15 s Verzögerung), Kennzahlen, „Letzte Kämpfe“ (aufklappbar bis zum Treffer, „Mehr laden“), „Gegner“, „Deine Waffen“, „Wo du triffst und getroffen wirst“. Leerer Zustand ruhig und erklärend; hell und dunkel; Platzhalter beim Laden.
- **„Tracken“** an einem Gegner mit bekanntem Namen, nur mit eingerichtetem Battlemetrics-Modul: öffnet „Spieler & Tracker“ mit vorausgefüllter Zeile „Spieler hinzufügen“. Gesucht und getrackt wird erst, wenn der Nutzer dort „Suchen“ drückt.
- **„Auf der Karte“** an einem Tod, wenn die Session-Statistik zur selben Zeit (±120 s) einen eigenen Todesort im laufenden Wipe kennt; sonst kein Knopf. Für Kills gibt es keinen Ort.
- **Rust-Ordner finden:** Die Suche findet Steam auch an festen Stellen auf anderen Laufwerken (`D:\Steam` u. a.), ohne Registry.
- **Rust-Ordner wählen:** Knopf „Ordner wählen …“ neben dem Eingabefeld öffnet die Ordnerauswahl des Systems. Die Oberfläche löst nur aus; den Pfad liefert der Dialog im Hauptprozess. Nur das Hauptfenster, nie zwei Dialoge zugleich, Abbrechen ändert nichts. Das Ergebnis läuft durch dieselbe Prüfung wie das Textfeld. Geht auch bei ausgeschalteter Einstellung.
- **Der Bot verhält sich unverändert.** `packages/core` bekommt nur drei neue Tabellen (Migration 0012).

## Grenzen (hart)

- **Easy Anti-Cheat:** Die App liest nur. Sie tippt `combatlog` nie selbst, belegt dafür keine Taste, startet keinen Prozess und blendet nichts ins Spiel ein. Den Befehl gibt oder bindet der Nutzer selbst; die App nennt ihn nur als Text.
- **Angaben über Dritte:** Name und SteamID64 des Spielers aus der Todesmeldung stehen nur in der Datenbank im Datenordner (`fight_deaths`). Nie im Log der App, nie in Benachrichtigungen, nie im Protokoll. Der Stand an die Oberfläche trägt den Namen, aber keine SteamID. Die SteamID geht nur über den Kanal `rc:fight-track` hinaus, auf Klick auf „Tracken“, und nur an das Hauptfenster.
- **Sonst gelangt nichts aus dem Log in Datenbank oder App-Log:** keine anderen Zeilen, keine Adressen (die Adresse einer Verbindung hält `fights.ts` nur im Speicher), nicht der eigene Name. Technische Bezeichnungen aus dem Kampf-Log (Waffe, Munition, Zone, `info`) nur aus `[A-Za-z0-9_.-/]`, höchstens 48 Zeichen.
- **Kein Bezug zu Rust+:** Die Kämpfe nutzen keine Rust+-Daten über andere Spieler. Einzige Verbindung ist der eigene Todesort aus der Session-Statistik (`stats_deaths` des gekoppelten Accounts) für „Auf der Karte“.
- **Kein neues Netzziel**, keine neue Abhängigkeit.

## Nicht-Ziele

- Trefferquote (Fehlschüsse stehen nicht im Log), Kills von Teamkollegen, Statistik fürs Team über einen Companion-Server.
- Automatisches Auslösen von `combatlog`; Auswertung anderer Zeilen des Logs (Chat, Verbindungen außer für RCP-0037).
- Neue Benachrichtigungen oder Protokolleinträge aus dem Log (der Tod der eigenen Person steht weiter nur einmal im Protokoll, aus Rust+).
- Registry-Zugriff für den Steam-Pfad (siehe „Offen“).

## Notizen

- **Format (am echten Log des Nutzers vom 2026-12-11 geprüft, hier und in den Tests mit erfundenen Namen und IDs nachgestellt):** Jede Zeile beginnt mit `<ISO-Zeit>Z|0x<thread>|<Text>`, Folgezeilen einer mehrzeiligen Ausgabe ohne dieses Präfix. Kopfzeile `time attacker target weapon ammo area distance old_hp new_hp info hits integrity travel mismatch desync`, höchstens 30 Datenzeilen (beobachtet 12, 24, 30), danach Unity-Stackzeilen. `attacker`/`target`: `you`, `player_<Zahl>`, Bauteile, Sonstiges, `N/A`.
- **Nebenbefund zu RCP-0037:** `parseConnecting` verlangte `Connecting:` am Zeilenanfang. Trägt jede Zeile das Zeitstempel-Präfix, passte das nie. Der Parser nimmt jetzt beide Fassungen (mit und ohne Präfix). Ob die `Connecting:`-Zeile im echten Log das Präfix trägt, ist nicht an einer echten Datei nachgesehen (Auftrag: keine echten Dateien lesen); siehe „Am echten Log zu prüfen“.
- **Waffennamen:** Das Kampf-Log nennt den Namen des Prefabs (`mp5.entity`), `shared/items.ts` (RCP-0044) kennt Kurznamen der Gegenstände (`smg.mp5`). Die Tabelle passt nicht, und ein Abbilden von einem aufs andere wäre geraten. `shared/fights.ts` hat deshalb eine eigene, kleine Tabelle nur mit den Bezeichnungen aus dem geprüften Log.

## Umsetzung

- 2026-12-11, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet).
- **Neu:** `main/combatlog.ts` (Zerlegen: `splitStamp`, `parseDeath`, `parseCombatHeader`, `parseCombatRow`) · `main/fights.ts` (`createFights`: Ablage, Entdoppeln, Kämpfe, Namen, Auswertungen, Aufbewahrung, Löschen) · `shared/fights.ts` (Namen für Waffen, Munition, Zonen) · `renderer/views/FightsView.tsx` · Migration `packages/core/drizzle/0012_milky_gauntlet.sql` (Tabellen `fight_hits`, `fight_deaths`, `fight_opponents`) · `test/rcp-0048-desktop-kaempfe.test.ts`.
- **Geändert:** `main/rustclient.ts` (Leser liefert auf Wunsch `entries`, `recreated`, `startedAt`; `parseConnecting` mit Präfix; `findRustDir` mit Laufwerken) · `main/autoserver.ts` (Hauptschalter, `detect`, `fights`; reicht jeden Durchgang an `opts.fights.feed`; `choose()` für die Ordnerauswahl) · `main/core.ts`, `main/bridge.ts` (Kanäle `rc:fights`, `rc:fight-hits`, `rc:fight-track`, `rc:fights-clear`, `rc:auto-server-pick`), `main/index.ts` (echter Dialog, Probe), `main/fake.ts` (`createFakeRustLog`), `main/tracker.ts` (`hasToken`), `shared/api.ts`, `preload/index.ts`, `renderer/App.tsx`, `renderer/views/SettingsView.tsx`, `renderer/views/TrackerView.tsx` (Vorgabe der Eingabezeile), `renderer/styles.css` · `packages/core/src/db/schema.ts` (drei Tabellen, additiv) · Tests `rcp-0037` und Rauchtest (neue Felder des Zustands, `stat` auf Laufwerke).

### Festlegungen zur Bestätigung (Patrick)

1. **Die App speichert Name und SteamID von Spielern, die den Nutzer getötet haben** (Quelle: eigenes Client-Log). Kein Bezug zu Rust+. Nur in der Datenbank im Datenordner, höchstens 90 Tage, löschbar über „Kampf-Daten löschen“. Die Einstellung sagt das vor dem Einschalten.
2. **„Tracken“ übergibt diese SteamID an „Spieler & Tracker“** als Vorgabe der Eingabezeile. Erst „Suchen“ dort löst Anfragen aus (Battlemetrics, je nach Einstellung Steam, wie in RCP-0046/0047). Die SteamID steht dann sichtbar im Eingabefeld.
3. **Welcher Server:** Mit eingeschalteter Erkennung der gekoppelte Server, den die Serverliste des Clients der Adresse der Verbindung zuordnet (auch wenn gerade ein anderer aktiv ist). Sonst der beim Einlesen aktive Server, aber nur für Zeilen aus Verbindungen auf dieselbe Adresse wie die jüngste Verbindung im Log; Zeilen aus Verbindungen auf eine andere Adresse werden verworfen. Ohne aktiven Server wird verworfen: Die Ansicht zeigt immer einen Server, und ein späteres Zuordnen wäre geraten. Folge ohne Erkennung: Ist in der App ein anderer Server aktiv als der, auf dem gespielt wird, landen die Kämpfe beim falschen Server. Die erste Zuordnung bleibt (entdoppelt wird über alle Server).
4. **„Dieser Wipe“ ist eine Zeitgrenze**, keine Wipe-Kennung: alles seit der Wipe-Zeit, die der Server über Rust+ nennt (gemerkt in `rust_state` `desktopFights`, je Server). Die Tabellen tragen deshalb keine Wipe-Spalte. Kennt die App die Wipe-Zeit noch nicht, zeigt „Dieser Wipe“ alles Gespeicherte und sagt das.
5. **„Diese Sitzung“** beginnt mit dem Zeitstempel der ersten Zeile des Logs (ein Lesezugriff auf die ersten 96 Byte je Datei). Ohne gelesenes Log ist sie leer.
6. **Kennung und Name:** Grenze „dieselbe Verbindung des Clients“ (von einer `Connecting:`-Zeile bis zur nächsten bzw. zum neuen Log) und höchstens sechs Stunden vor und nach dem Tod. Nennt ein späterer Tod für dieselbe Kennung eine andere Person, gilt je Kampf der zeitlich nächste Tod. Kämpfe derselben SteamID stehen in der Gegnerliste in einer Zeile, mit dem jüngsten Namen.
7. **„Unbekannt #n“** zählt je Server fortlaufend (Tabelle `fight_opponents`), je Kennung und Verbindung eine Nummer. Die Zahl wächst über Wipes hinweg; „Kampf-Daten löschen“ beginnt neu.
8. **Was gespeichert wird:** nur Zeilen zwischen `you` und `player_<Zahl>` sowie eigene Schüsse „durch Deckung“. Treffer auf Bauteile und Objekte und Schaden durch Nicht-Spieler (Feuer, Tiere, NPCs) werden nicht gespeichert.
9. **Kill-Zählung:** Tödliche eigene Treffer auf dieselbe Kennung binnen 2 s sind ein Kill (mehrere Kugeln eines Schusses).
10. **Aufbewahrung:** 90 Tage, dazu höchstens 50 000 Treffer und 5 000 Tode je Server (die ältesten fallen weg, Aufräumen stündlich). Rechnung: je Aufruf höchstens 30 Zeilen; bei 40 Aufrufen an einem Abend 1 200 Zeilen, gewöhnlich wenige hundert; 90 Tage mit 300 Zeilen am Tag sind 27 000 Zeilen, rund 3 MB. Geschrieben wird je Durchgang des Lesers in einer Transaktion (höchstens alle 10 s und nur bei neuen Zeilen).
11. **„Kampf-Daten löschen“** löscht alles für alle Server (`secure_delete`, WAL geleert) und merkt den Zeitpunkt: Was davor im Log steht, liest die App nach einem Neustart nicht wieder ein.
12. **Einschalten liest das vorhandene Log** (höchstens die letzten 4 MB, wie bei RCP-0037): Tode und Kampf-Logs der laufenden Sitzung erscheinen sofort.
13. **Beide Zwecke aus bei eingeschaltetem Hauptschalter:** kein Dateizugriff, Hinweis in den Einstellungen.
14. **Suche nach dem Rust-Ordner:** nach `%ProgramFiles(x86)%\Steam` und `%ProgramFiles%\Steam` je vorhandenem Laufwerk C bis Z die Stellen `\Steam`, `\SteamLibrary`, `\Program Files (x86)\Steam`, `\Program Files\Steam`: ein `stat` je Laufwerk, je Stelle und je `steamapps`, sonst nichts; wie bisher höchstens alle 5 Minuten ohne Fund und nur bei eingeschalteter Einstellung. Ein verbundenes Netzlaufwerk hat einen Laufwerksbuchstaben und wird wie ein Laufwerk behandelt (das gilt seit RCP-0037 auch für das Eingabefeld); UNC-Pfade bleiben ausgeschlossen.
15. **Ordner wählen, falscher Ordner:** Enthält der gewählte Ordner den Rust-Ordner an fester Stelle darunter (`steamapps\common\Rust`, `common\Rust`, `Rust`) oder ist er ein Unterordner davon (höchstens drei Ebenen), **übernimmt** die App den Rust-Ordner und nennt ihn („Rust-Ordner übernommen: <Pfad>“). Sonst: „Bitte den Ordner ‚Rust‘ wählen, der RustClient.exe enthält“. Kein Durchsuchen von Ordnern, nur diese Kandidaten. Netzwerkpfade werden vor jedem Zugriff mit der Meldung des Textfelds abgelehnt.
16. **„Kopplung entfernen“ lässt die Kampf-Daten liegen** (wie Statistik und Protokoll); sie hängen am Server, nicht am Account. Löschen nur über „Kampf-Daten löschen“.
17. **Probe-Modus:** Die App schreibt das Probe-Log nach `<Datenordner>/probe-rust/output_log.txt` und setzt dafür im Probe-Modus `RC_DESKTOP_RUST_DIR` auf diesen Ordner, wenn die Variable nicht von außen gesetzt ist. Sie schreibt nie in einen Ordner des Spiels. Die Ordnerauswahl ist im Probe-Modus nie ein Systemdialog.

### Tests

- `test/rcp-0048-desktop-kaempfe.test.ts` (52 Tests): Parser (beide Spaltenbreiten, leere `info`, verrutschte, kaputte, abgeschnittene, überlange Zeilen, unbekannte Kopfzeile, Namen mit Klammern, Leerzeichen, Unicode), Leser (ein Durchgang für beide Abnehmer, Kampf-Log über zwei Takte, Lesefehler, neu angelegtes Log), Zeitrechnung, Entdoppeln, Kampfbildung (Schrot-Flut, zwei Gegner, Pause über 30 s), Zusammenführen, Namen (eindeutig, mehrdeutig, über die Grenzen nicht), Zeiträume, Zuordnung zum Server, Einstellung aus, Aufbewahrung, Löschen, Format unbekannt, Datenschutz (Log der App, Datenbank, Quelltext), „Tracken“, „Auf der Karte“, Suche auf Laufwerken, Ordnerauswahl (gültig, abgebrochen, Netzwerkpfad, falscher Ordner, Steam-Ordner, zwei Aufrufe), Brücke (Hauptfenster, Minimap, fremder Absender), Probe-Log.
- Rauchtest `[RCP-0048]` in `test/rcp-0028-desktop-smoke.test.ts`: aus → Einstellungen → Ordner wählen (abgebrochen, falsch, richtig) → einschalten → leer → Probe-Tod mit Namen → Probe-Kampf-Log mit Balken, Gegnerliste, Waffen, Zonen → aufklappen → „Tracken“ springt zum Tracker → nichts im App-Log → löschen.
- Angepasst: `test/rcp-0037-desktop-autoserver.test.ts` (Zustand mit `detect`/`fights`, `recreated` im Ergebnis des Lesers, `stat` auf Laufwerke bei der Suche) und die Liste der Brückenfunktionen im Rauchtest.

### Geprüft

Siehe Abschlussbericht des Auftrags (Format, Lint, Typen, Build, volle Suite, Suite gegen das Piscord-Repo, gepackte App unter Linux, Bildschirmfotos hell und dunkel gegen das Mockup).

## Am echten Log zu prüfen

- Ob die Zeile `Connecting: <ip>:<port>` das Zeitstempel-Präfix trägt (dann ging RCP-0037 an Patricks Rechner bisher nicht, und geht jetzt).
- Ob ein Tod, ein Kampf-Log und ein Kill an einem echten Abend so erscheinen wie erwartet; ob die Toleranzen passen (2 s beim Entdoppeln, 5 s zwischen Todesmeldung und tödlichem Treffer).
- Ob `D:\Steam` von selbst gefunden wird und der Systemdialog unter Windows beim eingetragenen Ordner beginnt.

## Offen / nicht geprüft

- **Lebensdauer der Kennung `player_<Zahl>`:** unbekannt (Sitzung des Spielers, Verbindung, Tod und Respawn?). Die Grenzen aus Festlegung 6 sind vorsichtig gewählt, nicht belegt. Zeigt sich, dass die Kennung sich öfter ändert, entstehen mehr „Unbekannte“, aber keine falschen Namen; bleibt sie über Verbindungen gleich, gehen Namen verloren.
- **Andere Todesarten** (Sturz, Tier, NPC, Selbstmord, Kälte, Tod durch Fahrzeug): im geprüften Log nicht gesehen. Die App übernimmt den Text ungedeutet.
- **`combatlog <n>` für mehr als 30 Zeilen:** nicht geprüft und nicht behauptet. Die App nimmt je Kopfzeile bis zu 64 Datenzeilen.
- **Weitere Werte für `area`, `info`, Waffen, Munition:** nur die beobachteten haben eigene Namen; `zoneOf` kennt zusätzlich `chest` und `foot` als Vermutung (wirkt nur, wenn das Log sie so nennt).
- **Registry (`HKCU\Software\Valve\Steam\SteamPath`):** Node und Electron bieten dafür keine eigene Schnittstelle; es bliebe ein Prozessstart (`reg query`) oder ein natives Modul. Beides ist nicht gebaut.
- **Zuordnung zum Server ohne Erkennung** ist eine Annahme (Festlegung 3). Eine Korrektur von Hand („diese Kämpfe gehören zu Server X“) gibt es nicht.
- **Uhren:** Zeitstempel des Logs sind die Uhr des PCs, `stats_deaths` trägt die Zeit des Servers. Der Abgleich für „Auf der Karte“ nimmt ±120 s; größere Abweichungen ergeben keinen Knopf.
- **Echter Systemdialog** (`dialog.showOpenDialog`) und die App unter Windows: nicht ausgeführt.
- **Sehr großes Log** (über 4 MB beim ersten Lesen): der Anfang wird übersprungen wie in RCP-0037; die erste Verbindung fehlt dann, die Zuordnung zum Server folgt Festlegung 3 ohne Adresse.
