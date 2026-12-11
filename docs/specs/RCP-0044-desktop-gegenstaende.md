---
id: RCP-0044
title: Desktop-App, Namen der Gegenstände im Storage Monitor
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 3
depends_on: [RCP-0031]
created: 2026-12-11
---

# RCP-0044: Desktop-App, Namen der Gegenstände im Storage Monitor

## Nutzer

Der Storage Monitor (RCP-0031) zeigt Gegenstände bisher als „ID -151838493“ mit Menge. Wer auf den Tool Cupboard oder eine Kiste schaut, will „Holz 4.200“ lesen. RCP-0031 hielt als offen fest: „Eine Item-Liste braucht eine Quelle mit geklärter Lizenz“. Diese Spec klärt die Herkunft und baut die Auflösung. Sie ist ohne Rückfrage entstanden; Festlegungen stehen unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Herkunft belegt:** Für jede Zeile der Tabelle ist nachvollziehbar, woher ID, Kurzname und Anzeigename stammen (siehe „Herkunft der Daten“). Nichts ist aus RustPlusPlus, `rustplus-desktop`, RustLabs, Battlemetrics oder einem Wiki kopiert.
- **Hash:** `itemHash(shortname)` rechnet die `itemId` aus dem Kurznamen. Ein Test prüft bekannte Paare und für jede Zeile der Tabelle, dass ID und Kurzname zusammenpassen.
- **Tabelle:** `apps/desktop/src/shared/items.ts`, klein (unter 20 kB Quelltext), ohne Importe, mit Kopfkommentar zu Herkunft und Stand. Keine doppelten IDs, Kurznamen oder Namen; alle IDs im int32-Bereich.
- **Name statt ID:** „Geräte & Kameras“ zeigt im Storage Monitor den Namen. Unbekannte IDs bleiben ehrlich „ID <nr>“ (kein Raten). Blaupausen stehen als „Blaupause: <Name>“ bzw. „Blaupause: ID <nr>“.
- **Hinweis:** Der Satz „Namen der Gegenstände kennt die App noch nicht“ entfällt. Gibt es Einträge ohne Namen, steht dort „1 unbekannter Gegenstand“ bzw. „<n> unbekannte Gegenstände“.
- **Reihenfolge:** wie bisher größte Menge zuerst. Nur bei einem Tool Cupboard stehen Holz, Steine, Metallfragmente und hochwertiges Metall in dieser festen Reihenfolge vorn.
- **Probe-Daten:** Der Probe-TC enthält belegte IDs, eine Blaupause und eine unbekannte ID; der Rauchtest prüft die angezeigten Zeilen.
- **Der Bot verhält sich unverändert;** der Kern ändert sich nicht. Keine Migration, keine neue Abhängigkeit.

## Nicht-Ziele

- Icons (Urheberrecht Facepunch), Preise, Stapelgrößen, Rezepte, Upkeep-Rechner, Regeln auf Inhalte.
- Vollständige Liste aller rund 1300 Gegenstände, englische Namen aus dem Spiel, andere Sprachen.
- Namen im Bot (Piscord).

## Notizen

### Herkunft der Daten (geprüft 2026-12-11)

**a) Lässt sich die ID aus dem Kurznamen berechnen? Ja, mit wenigen Ausnahmen.**

- Die `itemId` ist der Wert von `String.GetHashCode()` über den Kurznamen, in der Fassung von Mono bzw. dem .NET Framework für 64 Bit ohne Zufallsanteil: zwei Teilhashes ab 5381 (`h = ((h << 5) + h) ^ c`) abwechselnd über die Zeichen, Ergebnis `h1 + h2 * 1566083941` als int32.
- Beschreibung der Rechnung mit klarer Lizenz: `microsoft/referencesource`, Datei `mscorlib/system/string.cs`, Methode `GetHashCode()` (Zweig ohne `WIN32`), Commit `3b1eaf5203992df69de44c783a3eda37d3d4cd10` vom 2018-05-15, Lizenz MIT (`LICENSE.txt` des Repos gelesen: „The MIT License (MIT), Copyright (c) Microsoft Corporation“). `itemHash` ist eine eigene Umsetzung in TypeScript (sieben Zeilen), keine Übernahme von Code; ein Lizenztext liegt deshalb nicht bei.
- Dass Rust genau diese Rechnung nimmt, ist **nicht** durch eine Aussage von Facepunch belegt (gesucht, nicht gefunden), sondern durch Nachrechnen an zwei voneinander unabhängigen Listen:
  - Liste A: `bobosneefdev/rust-items-json`, `data/items.json`, Commit `1204329518584db8e7f242e0f5671edeebf9d18e` (Spielstand Build 25824447, Daten vom 2026-10-10; laut README mit eigenem Werkzeug aus den Spieldateien gelesen). 1307 Gegenstände, bei 1300 passt der Hash.
  - Liste B: Tabelle auf `corrosionhour.com/rust-item-list/` (Stand der Seite 2026-11-05). 1329 Zeilen, bei 1320 passt der Hash.
  - Beide Listen haben 1304 Kurznamen gemeinsam; bei allen 1304 stimmt die ID überein.
  - Ausnahmen (ID passt nicht zum Hash, vermutlich nachträglich umbenannt): `2module.car`, `3module.car`, `4module.car` samt `.chassis` (in beiden Listen), `advancedblueprintfragment` (A) bzw. `blueprintbook`, `blueprintfragment`, `minifridge` (B). Keiner davon steht in der Tabelle.
- Andere geprüfte Rechnungen passen nicht: MD5 des Kurznamens (erste vier Byte, beide Byte-Reihenfolgen) und die 32-Bit-Fassung von `GetHashCode()`.
- Folge: Der Hash ist als **Prüfung** einer Zeile tauglich, nicht als Ersatz für eine Liste. Aus einer ID lässt sich der Kurzname nicht zurückrechnen.

**b) Gibt es eine Liste der Kurznamen und englischen Anzeigenamen unter MIT/Apache/BSD/CC0/CC-BY? Nein, keine saubere.**

- `bobosneefdev/rust-items-json`: Die Lizenzdatei ist MIT, das README schränkt aber ausdrücklich ein: „The extraction code and npm package are MIT. The data and icons are from Rust and belong to Facepunch Studios.“ Die Daten stehen also nicht unter MIT. Nicht übernommen; nur zum Nachprüfen gelesen.
- `corrosionhour.com`: redaktionelle Seite mit Urhebervermerk („© 2026 Corrosion Hour“), keine freie Lizenz. Nicht übernommen; nur zum Nachprüfen gelesen.
- `olijeffers0n/RustItems`: ohne Lizenz und nach eigener Beschreibung von RustLabs abgegriffen. Ausgeschlossen.
- `CarbonCommunity/Carbon.Documentation` (MIT): enthält keine Item-Liste im Repo (die Seite lädt sie zur Laufzeit). `CarbonCommunity/Carbon` ist GPL-3.0. `OxideMod/Oxide.Rust` (MIT) enthält keine Item-Liste.
- Wiki von Facepunch (`wiki.facepunch.com/rust`): keine Lizenzangabe auf der Seite gefunden. Nicht übernommen.
- Weitere Treffer der Suche (`Ryan-J-D/Rust-Item-IDs`, `Zyiisty/Rust-Items-Shortname-Array`, `Dalton-West/Rust-Labs-Item-Scraper`): ohne Lizenz, veraltet oder von RustLabs abgegriffen.
- Grundsätzlich: Die englischen Namen sind Texte von Facepunch. Ein Dritter kann sie nicht unter eine freie Lizenz stellen; die ehrlichste gefundene Quelle (A) sagt das selbst.

**c) Was deshalb im Repo liegt:** eine kleine, eigene Tabelle mit 168 Gegenständen.

- **Kurzname:** technischer Bezeichner aus dem Spiel (Tatsache). Die Auswahl ist eine eigene (Upkeep, Raid-Vorbereitung, Bauteile, Munition, gängige Waffen und Werkzeuge, Türen, Öfen, Schlüsselkarten). Aufgenommen ist ein Kurzname nur, wenn er mit derselben ID in Liste A **und** in Liste B steht **und** die ID zum Hash passt. Das ist strenger als nötig („Hash oder zwei Quellen“).
- **ID:** mit `itemHash` gerechnet, nicht abgeschrieben.
- **Anzeigename:** eigene deutsche Benennung für diese App (z. B. „Treibstoff (Low Grade)“, „C4 (Zeitbombe)“, „Satchel (Sprengtasche)“). Sie ist weder die deutsche Übersetzung aus dem Spiel noch aus einer Liste übernommen und kann von der Anzeige im Spiel abweichen. Eigennamen von Waffen (M249, SKS, Thompson) sind Bezeichnungen, keine übernommenen Texte.
- **Nicht belegt und deshalb weggelassen:** `basicblueprintfragment` (nur in Liste A; Liste B führt den Gegenstand unter anderem Kurznamen).

## Umsetzung

- `apps/desktop/src/shared/items.ts`: `itemHash`, Tabelle `ITEMS` (`[itemId, Kurzname, Anzeigename]`, 168 Zeilen, rund 12 kB Quelltext), `knownItem`, `itemLabel`, `UPKEEP_ITEMS`, `orderItems`, `unknownItems`.
- `apps/desktop/src/renderer/views/DevicesView.tsx`: Zeilen des Storage Monitors über `orderItems`/`itemLabel`; unbekannte Einträge gedämpft; als Tooltip Kurzname und ID; Hinweiszeile mit der Zahl unbekannter Einträge (`data-testid="device-item"`, `device-items-note`).
- `apps/desktop/src/renderer/styles.css`: Spalten der Gegenstände 180 statt 150 px, lange Namen mit Auslassungspunkten.
- `apps/desktop/src/main/fake.ts`: Probe-TC zusätzlich mit einer Blaupause (Garagentor) und der unbekannten ID 123456789 (7 statt 5 belegte Plätze).
- `apps/desktop/src/shared/api.ts`: nur der Kommentar an `StorageSummary.items`.
- **Abweichungen und Festlegungen:**
  - **Auflösung in `shared`, Anzeige in der Oberfläche; `devices.ts` bleibt unverändert.** Namen sind kein Zustand: Die Brücke liefert weiter `itemId`, Menge und `blueprint`, und die Oberfläche schlägt den Namen nach. So wächst die Antwort von `rc:devices` (alle 5 s) nicht, und bestehende Tests der Geräte bleiben gültig. Weil die Tabelle in `shared` liegt und keine Importe hat, kann der Hauptprozess sie später für Regeln („Schwefel unter X“) genauso nutzen; solche Regeln sollten auf ID oder Kurzname arbeiten, nicht auf dem Anzeigenamen.
  - **Kleine eigene Tabelle statt einer vollständigen Liste** (Begründung oben unter b). Alles, was nicht in der Tabelle steht, bleibt „ID <nr>“.
  - **Deutsche Namen sind eigene Benennungen** und können vom Spiel abweichen. Wo der englische Begriff unter Spielern üblicher ist, steht er im Namen oder in Klammern (Low Grade, C4, Satchel, Tech Trash).
  - **Reihenfolge am Tool Cupboard:** Holz, Steine, Metallfragmente, hochwertiges Metall in fester Reihenfolge vorn (Blaupausen nicht), danach wie geliefert. Die Zeile springt damit nicht, wenn sich Mengen zwischen zwei Abrufen überholen. Andere Behälter bleiben bei „größte Menge zuerst“.
  - **„Unbekannt“ zählt Einträge, nicht Stück**, und nur unter den angezeigten (der Hauptprozess liefert höchstens 100 Einträge, RCP-0031).
  - **Die Übersicht zeigt keine Gegenstände** (nur den Zustand je Gerät, RCP-0031) und ist deshalb unverändert.
  - **Kein Lizenztext beigelegt**, weil nichts übernommen ist; die Fundstellen stehen oben und im Kopf der Datei.
- **Tests:** `test/rcp-0044-desktop-gegenstaende.test.ts` (9 Tests): Hash an 15 bekannten Paaren und an Randfällen; jede Zeile der Tabelle (ID = Hash des Kurznamens, int32, keine Doppelten bei ID, Kurzname, Name); Pflichtgegenstände für Upkeep und Raid; Größe und fehlende Importe der Datei; Anzeige (bekannt, unbekannt, Blaupause); Zählung; Reihenfolge am Tool Cupboard ohne Änderung der Eingabe; Zusammenspiel mit `parseEntity`. Rauchtest `rcp-0028-desktop-smoke` (Zeilen des Probe-TC samt Blaupause und unbekannter ID, Hinweis „1 unbekannter Gegenstand“), `rcp-0031` (Plätze des Probe-TC).
- **Prüfweg der Tabelle (einmalig, von Hand angestoßen, Skripte nicht im Repo):** eigene Liste Kurzname → Name gegen Liste A und Liste B abgeglichen und mit dem Hash nachgerechnet; 168 von 169 Zeilen belegt, die eine unbelegte entfernt. Der Test im Repo prüft dauerhaft nur den Hash je Zeile, nicht die beiden Listen (die liegen bewusst nicht im Repo).
- **Geprüft (2026-12-11, Linux):** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 76 Dateien bestanden, 8 übersprungen, 1749 Tests bestanden, 29 übersprungen (ohne Piscord-Lauf, ohne gepackte App). Bildschirmfotos aus dem Rauchtest angesehen: „Geräte & Kameras“ hell und dunkel (Namen, gedämpfte unbekannte ID, Blaupause, Hinweiszeile), Übersicht hell (unverändert).
- **Offen / nicht geprüft:**
  - **Am echten Server nicht geprüft.** Dass Rust+ im Storage Monitor genau diese IDs liefert, stützt sich auf die beiden Listen und die bisherigen Probe-Werte, nicht auf einen eigenen Abruf.
  - **Keine Aussage von Facepunch** zur Rechnung der ID gefunden; sie ist empirisch belegt (über 99 Prozent beider Listen). Neue Gegenstände können Ausnahmen sein; deshalb wird nie aus dem Hash auf einen Namen geschlossen.
  - **Stand der Listen:** Oktober/November 2026. Was Facepunch später ändert, sieht die Tabelle nicht; ein Gegenstand mit neuer ID erschiene als „ID <nr>“.
  - **Vollständigkeit:** 168 von rund 1300 Gegenständen. Kleidung, Nahrung, Elektrik, Deko und Fahrzeugteile fehlen. Eine vollständige Liste bräuchte entweder eine Freigabe von Facepunch oder eigene Benennungen für alle Gegenstände.
  - **Rechtliche Einschätzung** (Kurznamen als Tatsachen, eigene Benennungen) ist die eines Entwicklers, keine Rechtsberatung.
