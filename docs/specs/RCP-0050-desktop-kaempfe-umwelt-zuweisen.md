---
id: RCP-0050
title: Desktop-App, Kämpfe: Fallen, Tiere, NPCs und Zuweisen von Spielern
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0048, RCP-0041]
created: 2026-12-11
---

# RCP-0050: Desktop-App, Kämpfe: Fallen, Tiere, NPCs und Zuweisen von Spielern

## Nutzer

Patrick hat die Ansicht „Kämpfe“ (RCP-0048) am echten Server getestet und wünscht (wörtlich):

1. „Schaden durch Fallen, Tiere und NPCs auch auswerten.“
2. „Außerdem eine Zuweisung ermöglichen, falls sinnvoll: Wenn ich Schaden nehme durch einen Spieler, steht dort ‚unbekannt‘. Ist die Spieler-ID im Combatlog immer dieselbe beim selben Spieler? Falls ja, könnte ich in der Kämpfe-Ansicht dem Eintrag einen Spieler zuweisen, damit die Statistik besser wird.“

## Was über die Kennung bekannt ist und was nicht

- Das Kampf-Log nennt andere Spieler nur als `player_<Zahl>`. Die Zahl ist **nicht** die SteamID.
- **Belegt** (echtes Log des Nutzers, 2026-12-11, vom Auftraggeber geprüft): Kennungen traten jeweils nur wenige Minuten auf; nur in **einem** Fall ließ sich eine Kennung per Todesmeldung einem Spieler zuordnen. Ob dieselbe Kennung später wieder denselben Spieler meint, ist damit **nicht belegt**, und auch nicht das Gegenteil.
- **Vermutung (nicht geprüft):** Die Zahl ist die Netzwerk-ID der Spielerfigur auf dem Server. Sie bliebe dann, solange die Figur besteht (vermutlich über Tod und Wiedereinstieg hinweg, bis zum Wipe oder bis die Figur gelöscht und neu angelegt wird, etwa wenn ein Schläfer getötet wird), und würde danach nicht wieder vergeben.
- Deshalb baut die App nichts auf der Vermutung auf: Sie **sammelt Belege selbst** (jede Todesmeldung, die eine Kennung eindeutig einer SteamID zuordnet) und sagt in der Ansicht, was sie bisher gesehen hat. Erst Belege über mehrere Verbindungen hinweg erweitern die automatische Zuordnung; ein Widerspruch nimmt sie zurück.

## Akzeptanzkriterien

### A. Fallen, Tiere, NPCs, Feuer

- **Gespeichert** werden zusätzlich Zeilen des Kampf-Logs, an denen `you` beteiligt ist und deren Gegenseite kein Spieler ist, aber eine **Umweltquelle**: Falle/Geschütz, Tier, NPC/Fahrzeug, Feuer, Sonstiges. Der Gegner steht in `fight_hits.opponent` als `e:<Bezeichnung des Spiels>`.
- **Tabelle** `shared/fights.ts` (`envSource`, `ENV_SOURCES`): nur die am echten Log belegten Bezeichner haben einen eigenen Namen und eine feste Kategorie (`autoturret_deployed` „Geschützturm“, `industrial_autoturret_deployed` „Industrie-Geschützturm“, `guntrap.deployed` „Selbstschussanlage“: Falle; `wolf2` „Wolf“: Tier; `bradleyapc` „Bradley“, `scientistnpc_bradley` „Wissenschaftler (Bradley)“: NPC; `oilfireballsmall` „Feuer (Öl)“, `fireball_small_shotgun` „Feuer (Brandschrot)“: Feuer). Muster für Unbekanntes: Präfix `scientistnpc` → NPC „Wissenschaftler“; Wortteil `fire` → Feuer „Feuer“. Sonst Kategorie „Sonstiges“ mit dem bereinigten Rohnamen. Keine Tierliste aus dem Gedächtnis.
- **Bauteile und Objekte zählen nicht** (Regel `isObject`, siehe Festlegungen): Bezeichner, die wie Bauteile beginnen (`wall`, `roof`, `floor`, `foundation`, `door`, `stairs`, `ramp`, `window`), nie; ein unbekanntes Ziel eigener Treffer nicht, wenn eine seiner Zeilen im selben Kampf-Log Lebenspunkte von 100 oder mehr zeigt. Zeilen mit `info` `you died first …` zählen nie. `N/A` ist nie ein Gegner.
- **Kampfbildung** wie bei Spielern: Treffer mit derselben Quelle in derselben Verbindung, höchstens 30 s auseinander, sind ein Kampf. Mehrere Geschütze derselben Art sind eine Quelle.
- **Tode durch Umwelt:** `You died: killed by GunTrap` gehört zur Quelle „Selbstschussanlage“, `You died: killed by entity` heißt „Objekt/Tier/NPC (nicht näher benannt)“. Steht höchstens 5 s daneben genau ein Umwelt-Kampf mit tödlichem Treffer auf mich und kein zweiter Tod, werden Meldung und Kampf ein Kampf mit einem Tod (bei `killed by GunTrap` nur, wenn der Kampf zur Selbstschussanlage gehört).
- **Umschalter „Spieler | Umwelt | Alle“** für Liste und Kennzahlen, **Standard „Spieler“**: zeigt mit denselben Daten dasselbe wie RCP-0048, nur ohne Tode, die die App jetzt einer Umweltquelle zuordnet. „Umwelt“: Tode, Erlegt, Schaden kassiert, Schaden ausgeteilt; Liste der Begegnungen mit Abzeichen je Kategorie; Tabelle „Quellen“ (kassiert/ausgeteilt, Tode, Erlegt, zuletzt). „Alle“: alles zusammen, mit Gegnern, Quellen, Waffen und Zonen.
- **Vorhandene Daten bleiben gültig.** Nach dem Update liest die App beim nächsten Start das laufende Log ohnehin neu (höchstens 4 MB, RCP-0037); Treffer mit Spielern sind schon gespeichert und werden entdoppelt, Umwelt-Treffer kommen dazu.

### B. Zuweisen von Spielern

- **„Zuweisen …“** an jedem unbekannten oder von Hand benannten Gegner, in der Gegnerliste und am Kampf. Auswahl: (1) bekannte Gegner dieses Servers (Namen aus Todesmeldungen), (2) getrackte Spieler aus „Spieler & Tracker“ (nur Namen; nur mit eingerichtetem Modul), (3) freier Name (gekürzt auf 32 Zeichen, Steuerzeichen entfernt). Ändern und Aufheben. Zugewiesene Namen tragen das Abzeichen „von dir zugewiesen“.
- **Geltung:** für diese Kennung auf diesem Server im laufenden Wipe, rückwirkend und künftig, bis zum Aufheben oder bis ein Widerspruch auftaucht. Zwei Kennungen mit demselben bekannten Gegner, demselben getrackten Spieler oder demselben freien Namen (Groß-/Kleinschreibung egal) stehen in **einer** Zeile der Gegnerliste.
- **Belege:** Jede Todesmeldung, die das Kampf-Log eindeutig einer Kennung zuordnet (RCP-0048, „Namen zu Kennungen“), ist ein Beleg Kennung ↔ SteamID mit Zeitpunkt.
  - **Stabile Kennung:** mindestens zwei Belege, alle mit derselben SteamID, aus mindestens zwei verschiedenen Verbindungen des Clients und mindestens 30 Minuten auseinander, ohne Widerspruch. Dann gilt der Name für diese Kennung im ganzen Wipe (statt dieselbe Verbindung und ±6 h), Abzeichen „Kennung bisher stabil“, Tooltip mit Zahl der Belege und Verbindungen.
  - **Widerspruch:** Ein Beleg nennt eine andere SteamID als der vorige derselben Kennung. Für diese Kennung gilt wieder nur die enge Regel; eine Zuweisung von Hand gilt nur im Abschnitt zwischen den Widersprüchen, in dem sie gesetzt wurde, und trägt dort „unsicher: die Kennung gehörte später jemand anderem“ (bzw. „früher“); außerhalb ist sie ausgesetzt. Die Ansicht sagt dann, dass Kennungen auf diesem Server offenbar neu vergeben werden.
  - **Vorrang:** Ein Name aus einer Todesmeldung (eigener Tod des Kampfes, enge Regel, stabile Kennung) geht einer Zuweisung von Hand vor. Die Ansicht zeigt das am Kampf („deine Zuweisung: X gilt hier nicht“), statt still zu überschreiben.
  - **Auskunft:** im Hinweiskasten und im Zuweisen-Feld: was die Kennung ist, dass die App nicht sicher weiß, wie lange sie gilt, und die Zahlen dieses Servers in diesem Wipe (belegte Paarungen, Kennungen mit mehreren Belegen, stabile Kennungen, Widersprüche) sowie die Belege der gewählten Kennung.
- **„Tracken“** an einem nur von Hand benannten Gegner (freier Name) übergibt den **Namen** an „Spieler hinzufügen“; an einem bekannten Gegner wie bisher dessen SteamID; an einem getrackten Spieler gibt es nichts zu tracken.
- **Kampf-Daten löschen** löscht auch alle Zuweisungen; Belege sind die gespeicherten Todesmeldungen selbst und gehen mit ihnen.

## Grenzen (hart)

- Namen und SteamIDs anderer Spieler nur in der Datenbank, nie im Log der App. Die Auswahl „getrackte Spieler“ gibt nur Namen und die BM-Spieler-ID an die Oberfläche, keine SteamIDs; die Auswahl „bekannte Gegner“ nur Namen und einen Schlüssel `n<Nummer des Todes>`.
- Keine Verknüpfung mit Rust+-Daten: kein Vorschlag aus Team, Karte oder Kamera.
- Eine Zuweisung speichert einen Namen und optional einen Verweis (SteamID eines bekannten Gegners aus `fight_deaths` oder BM-Spieler-ID), sie erfindet keine SteamID.
- Brücke: neue Kanäle `rc:fight-assign-info`, `rc:fight-assign`, `rc:fight-unassign` nur für das Hauptfenster; der Hauptprozess prüft Schlüssel (gehört zum aktiven Server), Namen (Länge, Zeichen) und Verweise (es gibt sie). Je Aktion eine Meldung `rc:changed`.
- Kein neues Netzziel, keine neue Abhängigkeit. Der Bot verhält sich unverändert; der Kern bekommt nur die Tabelle `fight_assignments` (Migration 0013, additiv).

## Nicht-Ziele

- Erraten von Namen aus anderen Quellen (Rust+, Battlemetrics-Spielerliste, Ähnlichkeit von Waffen).
- Namen für Tiere/NPCs außerhalb der belegten Liste; Auswertung von Bauteil-Schaden (Raids).
- Korrektur einzelner Kämpfe (nur je Kennung).

## Umsetzung

- 2026-12-11, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet).
- **Neu:** Migration `packages/core/drizzle/0013_slim_genesis.sql` (Tabelle `fight_assignments`, additiv; Schema in `packages/core/src/db/schema.ts`) · `test/rcp-0050-desktop-kaempfe-umwelt.test.ts`.
- **Geändert:** `apps/desktop/src/shared/fights.ts` (`ENV_SOURCES`, `ENV_CATEGORY_LABELS`, `envSource`, `causeSource`, `isBuildingPart`, `causeLabel` für `killed by entity`) · `main/fights.ts` (Umwelt-Treffer `e:<Bezeichnung>`, Regel für Objekte, Kampfbildung und Zusammenführen mit Umwelt-Toden, Auswertung je Umschalter, Belege, stabile Kennungen, Widersprüche, Zuweisungen samt `assignInfo`/`assign`/`unassign`, Aufräumen, Löschen) · `main/core.ts` (getrackte Spieler nur als ID und Name) · `main/bridge.ts`, `preload/index.ts`, `shared/api.ts` (Kanäle `rc:fight-assign-info`, `rc:fight-assign`, `rc:fight-unassign`; neue Felder in `FightsState`, `FightSummary`, `FightOpponent`) · `main/fake.ts`, `main/index.ts` (Probe `fight` mit `env` und `reuse`) · `renderer/views/FightsView.tsx`, `renderer/styles.css` · Tests `rcp-0048` (eine Erwartung: `killed by GunTrap` steht jetzt unter „Umwelt“) und Rauchtest.

### Abweichungen und Festlegungen (zur Bestätigung)

1. **Speicherung der Umwelt-Treffer** in der vorhandenen Tabelle `fight_hits` mit `opponent` = `e:<Bezeichnung>` (Spieler: nur Ziffern; Deckung: leer). Keine neue Spalte; Entdoppeln, Aufbewahrung (90 Tage, 50 000 Treffer je Server) und Löschen gelten unverändert für beide. Umwelt-Treffer zählen damit in die Obergrenze von 50 000 mit.
2. **Regel für Objekte (`OBJECT_HP` = 100):** Bauteile (Präfix `wall`, `roof`, `floor`, `foundation`, `door`, `stairs`, `ramp`, `window`, gefolgt von Ende, `.`, `_` oder `-`) zählen nie. Ein unbekanntes Ziel **eigener** Treffer (Kategorie „Sonstiges“) zählt nicht, wenn irgendeine seiner Zeilen **im selben Kampf-Log** 100 Lebenspunkte oder mehr zeigt (Spieler haben höchstens 100; die Entscheidung gilt je Kampf-Log für alle Zeilen dieses Ziels, damit ein Ziel nicht halb zählt). Bekannte Quellen und Muster (Bradley mit 1000) zählen immer. Ein unbekanntes Ziel, das mich trifft, zählt immer als „Sonstiges“ (es hat mir geschadet). Folge: ein unbekanntes Tier mit mehr als 99 Lebenspunkten (etwa ein Bär, falls er so heißt) fehlt, bis es in der Tabelle steht.
3. **„Spieler“ bleibt wie bisher** bis auf zwei Todesarten: `killed by GunTrap` und `killed by entity` stehen jetzt unter „Umwelt“ (vorher als „Tod: …“ unter den Kämpfen und in K/D). Andere, unbekannte Todesarten (`fell from a great height`, „Selbsttötung“) bleiben unter „Spieler“, weil die App sie keiner Quelle zuordnen kann; so ändern sich die bisherigen Zahlen nicht.
4. **Zusammenführen mit Umwelt-Toden:** wie bei Spielern (±5 s, genau ein passender Kampf, kein zweiter Tod im Fenster); `killed by GunTrap` nur mit `guntrap.deployed`, `killed by entity` mit jeder Umweltquelle. Steht neben einem Umwelt-Kampf mit tödlichem Treffer eine andere Todesmeldung (±5 s), zählt der Tod dort, nicht doppelt.
5. **Erneutes Lesen:** Nach dem Update liest die App das laufende Log beim nächsten Start wie immer neu (höchstens 4 MB). Spieler-Treffer werden dabei entdoppelt (wie in RCP-0048), Umwelt-Treffer kommen dazu; geprüft im Test „[AK Bestand]“. Was vor dem Ausschnitt lag oder vom Spiel schon überschrieben ist, bleibt ohne Umwelt.
6. **Belege ohne eigene Tabelle:** Ein Beleg ist eine Zeile in `fight_deaths` mit `opponent` und `steam_id` (die eindeutige Zuordnung aus RCP-0048). Gezählt wird ab der Wipe-Zeit des Servers (ohne bekannte Wipe-Zeit: alles Gespeicherte). Die eindeutigen Paare aus „Fund 2“ von RCP-0048 (Tod und Kampf über verschiedene Verbindungen, erst in der Auswertung verbunden) zählen **nicht** als Beleg (weniger sicher). Aufbewahrung und Löschen folgen damit den Todesmeldungen.
7. **Schwelle „stabile Kennung“:** mindestens 2 Belege, alle dieselbe SteamID, aus mindestens 2 verschiedenen Verbindungen des Clients, erster und letzter mindestens 30 Minuten auseinander, kein Widerspruch. Begründung: Ein Beleg sagt nichts über die Lebensdauer; zwei Belege in derselben Verbindung bestätigen nur, was die enge Regel ohnehin annimmt. Erst dieselbe Zuordnung nach einem Neuverbinden zeigt, dass die Kennung das überdauert, und dass ein anderer Spieler zufällig dieselbe Zahl bekommt und denselben Spieler meint, ist ausgeschlossen (die SteamID muss passen). 30 Minuten verhindern, dass ein kurzes Neuverbinden allein reicht. Der Name gilt dann für Kämpfe dieser Kennung im ganzen Wipe, auch vor dem ersten und nach dem letzten Beleg (Ausdehnung über den belegten Zeitraum hinaus: siehe „Offen“).
8. **Widerspruch und Abschnitte:** Nennt ein Beleg eine andere SteamID als der vorige derselben Kennung, beginnt direkt nach dem vorigen Beleg ein neuer Abschnitt (die Zeit dazwischen kann schon dem neuen Spieler gehören). Eine Zuweisung von Hand gilt nur in dem Abschnitt, in dem der Kampf liegt, an dem zugewiesen wurde (`anchor_at`); je Kennung und Abschnitt höchstens eine. Gibt es für die Kennung einen Widerspruch, tragen alle ihre Zuweisungen „unsicher“; außerhalb ihres Abschnitts heißen sie „ausgesetzt“. „Aufheben“ an einem Kampf entfernt die Zuweisung seines Abschnitts, sonst alle dieser Kennung.
9. **Vorrang:** eigener Tod des Kampfes, dann enge Regel (RCP-0048), dann stabile Kennung, dann Zuweisung. Wo ein Name aus einer Todesmeldung gilt und eine Zuweisung dieselbe Kennung betrifft, zeigt der Kampf „gilt hier nicht“ (anderer Spieler) bzw. „bestätigt“ (Zuweisung auf denselben bekannten Gegner). „Zuweisen …“ bleibt dort erreichbar, um die Zuweisung zu ändern oder aufzuheben.
10. **Wipe:** Eine Zuweisung trägt die Wipe-Zeit beim Setzen (`wipe_at`; ohne bekannte Wipe-Zeit gilt der Zeitpunkt des Setzens). Meldet der Server eine andere Wipe-Zeit, gilt sie nicht mehr; das stündliche Aufräumen löscht sie. Sie gilt nur für Kämpfe ab der Wipe-Zeit (unter „Heute“ oder „Diese Sitzung“ stehen ältere Kämpfe ohne sie).
11. **Gegnerliste:** Zuweisung auf einen bekannten Gegner → dessen Zeile (`n<Nummer>`, „Tracken“ mit seiner SteamID wie bisher); auf einen getrackten Spieler → Zeile `t<BM-ID>` ohne „Tracken“ (er ist schon getrackt); freier Name → Zeile `a<Nummer>`, eine Zeile je Name ohne Rücksicht auf Groß-/Kleinschreibung, „Tracken“ übergibt den Namen. Der Name einer Zuweisung auf einen bekannten Gegner folgt dessen jüngstem Namen; auf einen getrackten Spieler bleibt der Name beim Zuweisen stehen.
12. **Grenzen:** freier Name höchstens 32 Zeichen (Rohtext höchstens 200, sonst abgelehnt), höchstens 500 Zuweisungen je Server, Auswahl höchstens 50 bekannte Gegner und 100 getrackte Spieler.
13. **Probe-Modus:** `probe('fight', 'env')` schreibt ein Kampf-Log mit Geschützturm, Wolf, einem Bauteil und einem unbekannten Spieler (`player_9001`), `probe('fight', 'reuse')` eine Todesmeldung mit anderer SteamID für die Kennung des Probe-Gegners (Widerspruch).

### Tests

- `test/rcp-0050-desktop-kaempfe-umwelt.test.ts` (19 Tests): Tabelle und Muster, Regel für Bauteile und Objekte, Kampfbildung mit Umwelt-Gegnern, Zusammenführen `killed by GunTrap`/`killed by entity` (passend, unpassend), Regression „Spieler“ mit den Daten aus RCP-0048, erneutes Lesen ohne Doppel, Zuweisen/Ändern/Aufheben samt „Tracken“, zwei Kennungen → eine Zeile, Schwelle (erreicht, eine Verbindung, zu kurz), Widerspruch (unsicher, ausgesetzt, neue Zuweisung im späteren Abschnitt), Vorrang der Todesmeldung (gilt nicht, bestätigt), Wipe-Grenze samt Aufräumen, Löschen, Eingaben (leer, zu lang, unbekannte Verweise, anderer Server, Modul aus), Datenschutz (App-Log, Stand, Quelltext), Brücke (Hauptfenster, Minimap, fremder Absender), Probe-Log.
- `test/rcp-0048-desktop-kaempfe.test.ts`: die Erwartung zu `killed by GunTrap` liest jetzt „Alle“ (Festlegung 3); sonst unverändert grün.
- Rauchtest `[RCP-0048]` in `test/rcp-0028-desktop-smoke.test.ts` erweitert: Probe-Umwelt → „Spieler“ ohne Umwelt → „Umwelt“ mit Liste, Quellen, Kacheln → „Alle“ → „Zuweisen …“ am Unbekannten mit freiem Namen → Name und Abzeichen in Liste und Gegnerliste → Aufheben über die Gegnerliste → Widerspruch per Probe → Hinweis; Name, SteamIDs und Kennung nie im App-Log. Liste der Brückenfunktionen um die drei neuen ergänzt.

### Geprüft

Siehe Abschlussbericht des Auftrags (Format, Lint, Typen, Build, volle Suite, Suite gegen das Piscord-Repo, Bildschirmfotos hell und dunkel: „Umwelt“, Zuweisen-Feld, zugewiesen, Widerspruch).

## Am echten Log zu prüfen

- Ob Umwelt-Zeilen außer den belegten so aussehen wie angenommen (`attacker` bzw. `target` als Bezeichner, `you` auf der anderen Seite) und welche Bezeichner Tiere und NPCs sonst tragen (Bär, Eber, Hai, Scientists an Monumenten, Heli, Minen, Barrikaden). Jeder weitere Name gehört nach Ansicht des echten Logs in `ENV_SOURCES`.
- Ob ein Tod durch ein Tier oder einen NPC `killed by entity` oder etwas anderes schreibt, und ob der tödliche Treffer dann im Kampf-Log mit `killed` steht.
- Ob die Regel für Objekte (≥ 100 Lebenspunkte im selben Kampf-Log) echte Tiere mit mehr Lebenspunkten aussortiert.
- **Lebensdauer der Kennung:** Wie oft am echten Server Belege derselben Kennung über Verbindungen hinweg auftreten, ob es Widersprüche gibt. Die Ansicht zeigt die Zahlen dafür (Hinweis unter „Gegner“ und im Zuweisen-Feld).

## Offen / nicht geprüft

- **Lebensdauer der Kennung:** weiterhin nicht belegt (siehe oben). Die Ausdehnung auf den Wipe (Festlegung 7) reicht auch vor den ersten und nach dem letzten Beleg; wird eine Kennung nach dem letzten Beleg neu vergeben, ohne dass eine Todesmeldung das zeigt, trägt ein späterer Kampf einen falschen Namen. Dagegen hilft nur ein Widerspruch (dann gilt wieder die enge Regel).
- **Nur eine Seite des Widerspruchs:** Ohne Todesmeldung merkt die App eine neu vergebene Kennung nicht; auch eine Zuweisung von Hand gilt dann weiter.
- **Umwelt-Treffer in alten Daten:** was die App vor dem Update gelesen hat und nicht mehr im Log steht, bleibt ohne Umwelt (Festlegung 5).
- **Kills an Tieren und NPCs** zählen nur, wenn das Kampf-Log `killed` an meinem Treffer zeigt; ob das Spiel das für Tiere und NPCs schreibt, ist nicht geprüft.
- Die Ansicht und der Rauchtest liefen nur unter Linux (Xvfb), nicht unter Windows.

## Nachtrag 2026-12-12: Umwelt nur noch NPCs, Fallen und Geschütze

Auftrag des Nutzers: „Bei Umwelt bitte lediglich behalten: Jegliche Art von NPCs wie Bradley/Heli/Cargoheli/Scientists, Shotgun Traps, Auto Turrets, Sam Sites, Outpost etc turrets. Tiere und jegliche anderen Entities entfernen.“

Das ersetzt Abschnitt A, Festlegung 2 und die Punkte zu Tieren, Feuer und „Sonstiges“ oben:

- `envSource` kennt nur noch die Kategorien Falle (`trap`: Geschützturm, Selbstschussanlage, SAM-Stellung, Geschütze der Monumente) und NPC (`npc`: Bradley, Hubschrauber, Chinook, Wissenschaftler, Tunnelbewohner, sonstige NPCs). Alles andere ist keine Umweltquelle und wird nicht gespeichert: Tiere, Feuer (auch `fireball_…` mit einem Verursacher im Namen), unbekannte Bezeichner.
- Belegt am echten Log sind weiter nur `autoturret_deployed`, `industrial_autoturret_deployed`, `guntrap.deployed`, `bradleyapc`, `scientistnpc_bradley`. Für den Rest gelten Muster (`ENV_PATTERNS` in `shared/fights.ts`: `autoturret`, `guntrap`, `sam_site`/`samsite`, `sentry`, `bradley`, `patrolheli`/`patrol_heli`, `ch47`, `scientist`, `dweller`, `npc` als eigener Wortteil). **Diese Muster sind nach den Prefab-Namen des Spiels angesetzt und am Kampf-Log nicht belegt**; passt ein echter Bezeichner nicht, fehlt die Quelle, bis er eingetragen ist.
- Die Regel für Objekte (`OBJECT_HP`) entfällt: ohne „Sonstiges“ gibt es nichts mehr, was sie aussortieren müsste.
- Bestand: Treffer von Tieren und Feuer, die vor dieser Änderung gespeichert wurden, bleiben in `fight_hits` liegen, erscheinen aber nicht mehr (beim Lesen übersprungen); „Kampf-Daten löschen“ und die Aufbewahrung räumen sie ab.
- Unverändert: `You died: killed by entity` bleibt ein Tod unter „Umwelt“ (das Spiel nennt die Quelle nicht; steht ein passender Kampf mit einer Falle oder einem NPC daneben, wird er zugeordnet). Darunter fällt auch ein Tod durch ein Tier, falls das Spiel ihn so meldet (nicht geprüft).
- Probe-Modus: `probe('fight', 'env')` schreibt Geschützturm, Wissenschaftler (Bradley), einen Wolf (zählt nicht), ein Bauteil und einen unbekannten Spieler.

## Nachtrag 2026-12-12: Nacharbeit nach Review

Behoben:

- **Verworfene Kampf-Logs sind sichtbar.** Lässt sich die Verbindung des Clients keinem gekoppelten Server zuordnen, verwarf die App Kampf-Logs und Todesmeldungen still, und der Kopf der Ansicht zeigte trotzdem „letzter Kampf-Log vor …“. Jetzt zählt `lastLogAt` nur zugeordnete Logs; `FightsState.droppedAt` trägt den Zeitpunkt der jüngsten verworfenen Zeile (nur, wenn sie beim Lesen höchstens 15 min alt war), und die Ansicht sagt „Kampf-Log … nicht gezählt: die Verbindung des Spiels gehört zu keinem gekoppelten Server“.
- `parseMenuData`: bei mehreren passenden Feldnamen im selben Eintrag gilt der Vorrang der Namen (`ConnectionPort` vor `Port`, `Address` vor `IP`), nicht die Reihenfolge im JSON.
- Muster der Umweltquellen ohne Rücksicht auf Groß-/Kleinschreibung; zusätzlich `sam_static`, `bandit_guard`, `scarecrow`, `murderer`, `zombie` (weiter nicht am Log belegt).

Offen geblieben (bekannt, nicht behoben):

- **Gemerkte Verbindung ohne Server:** Eine Verbindung, die beim ersten Lesen keinem Server zuzuordnen war, steht mit `relay: null` in `desktopFights.log`. Liegt ihre `Connecting:`-Zeile nach einem Neustart außerhalb des gelesenen Ausschnitts (Log über 4 MiB), bleibt sie bis zur nächsten Verbindung des Clients ohne Server. Seit dieser Nacharbeit sagt die Ansicht das wenigstens.
- **Zuweisung von Hand gilt sofort im ganzen Wipe** für die Kennung, auch über Verbindungen hinweg (Festlegung 7/8); die Oberfläche nennt die Zahl der betroffenen Kämpfe beim Zuweisen nicht.
- **Aufheben an einem ausgesetzten Kampf** löscht alle Zuweisungen der Kennung, auch die eines anderen Abschnitts (Festlegung 8).
- **Verweis auf einen bekannten Gegner** (`fight_assignments.ref_id`) kann die zugehörige Todesmeldung überleben (Aufbewahrung); „Tracken“ an so einer Zeile lehnt dann ab.
- **Wipe-Zeit** lernt die App nur für den aktiven, verbundenen Server; bis dahin gelten Zuweisungen des alten Wipes weiter.
