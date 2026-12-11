---
id: RCP-0033
title: Desktop-App, interaktive Karte mit eigenen Markern und Zonen
status: done
started: 2026-12-10
finished: 2026-12-10
type: feature
priority: 2
depends_on: [RCP-0032]
created: 2026-12-10
---

# RCP-0033: Desktop-App, interaktive Karte mit eigenen Markern und Zonen

## Nutzer

Nächster Schritt der Desktop-App nach Alarmen und Timern (Patrick, 2026-12-10; PLAN Phase 4, Punkt 3, soweit Rust+ es noch hergibt). Zielbild ist die Ansicht „Karte“ aus `docs/mockups/04-desktop-app.html`. Diese Spec ist ohne Rückfrage entstanden; was dabei festgelegt wurde, steht unter „Abweichungen und Festlegungen“.

## Akzeptanzkriterien

- **Kartenbild:** Die Ansicht „Karte“ zeigt das Kartenbild des aktiven Servers aus `getMap`. Das Bild wird je Server und Wipe einmal geladen und im Datenordner gemerkt; ein neues Öffnen der Ansicht und ein Neustart der App fragen `getMap` nicht erneut. Neu geladen wird bei geändertem Wipe-Zeitpunkt, Seed oder geänderter Kartengröße und per Knopf.
- **Tempo und Speicher:** Das Bild geht einmal je Karte als Bytes über die Brücke; der regelmäßige Abruf des Stands trägt nur kleine Daten.
- **Anzeige:** verschieben (Ziehen) und zoomen (Mausrad zur Mausposition, Doppelklick, Knöpfe, „Ganze Karte“, „Auf mich zentrieren“), flüssig auch bei großem Bild. Keine Kacheln und keine Quellen aus dem Netz; die CSP wird nicht weiter geöffnet als nötig.
- **Ebenen**, einzeln ein- und ausschaltbar, Zustand gemerkt:
  - Raster mit Beschriftung, das exakt zu `gridLabel` des Kerns passt (per Test abgesichert);
  - Monumente mit lesbaren Namen (unbekannte Tokens bereinigt);
  - Team live (Position, Name, online, tot) aus dem Team-Stand der Übersicht, ohne zweite Abfrage von `getTeamInfo`;
  - Todesorte des Teams seit dem Wipe aus dem Ereignisprotokoll (*später geändert:* seit RCP-0035 aus `stats_deaths`);
  - Marker von Rust+ (`getMapMarkers`): höchstens alle 15 s und nur bei offener Karte; bekannte Arten generisch, unbekannte Arten nicht; keine Event- oder Automaten-Funktionen;
  - eigene Marker und Zonen.
- **Eigene Marker und Zonen**, dauerhaft, je Server und Wipe (Einträge früherer Wipes bleiben gespeichert, werden aber nicht gezeigt):
  - Marker anlegen per Rechtsklick oder Werkzeug, mit Name, Notiz, Farbe (feste Palette) und Symbol (feste Auswahl); verschieben per Ziehen; bearbeiten; löschen mit Rückfrage.
  - Zonen als Kreis (Mittelpunkt und Radius in Metern) und Rechteck, mit Name, Farbe, Notiz.
  - Das Datenmodell kennt die Sichtbarkeit „nur ich“ / „Team“; „Team“ hat ohne Companion-Server keine Wirkung und ist in der Oberfläche so gekennzeichnet.
  - Liste aller eigenen Einträge neben der Karte mit Sprung zur Position.
- Planquadrat und Koordinaten unter dem Mauszeiger; Entfernung zwischen zwei Punkten messen.
- **Koordinaten:** Spielkoordinaten (Meter, Ursprung unten links, `mapSize`) ↔ Bildpixel (mit `oceanMargin`) als reine, getestete Funktionen in `src/shared/`, genutzt von Hauptprozess und Oberfläche.
- **Serverwechsel und Wipe:** nie Bild, Marker oder Einträge des alten Servers oder Wipes auf der neuen Karte.
- **Eingabeprüfung im Hauptprozess:** Koordinaten im Kartenbereich, Längen von Name und Notiz, Farbe und Symbol nur aus der festen Auswahl, Radius- und Größengrenzen, Obergrenze der Anzahl; die Änderung muss zur gerade gezeigten Karte gehören.
- **Bedienung:** ruhige Oberfläche, klare Werkzeuge, Esc bricht Anlegen, Zeichnen und Messen ab; hell und dunkel.
- Namen (Spieler, Marker aus Rust+, eigene Einträge) erscheinen als Text. Inhalte eigener Marker stehen nicht im Log.
- Bot und Kern verhalten sich unverändert (Kern: eine neue Tabelle per Migration).
- **Probe-Modus:** `getMap` liefert ein zur Laufzeit gerechnetes, kleines gültiges Bild und Monumente, dazu das Probe-Team. Der Rauchtest öffnet die Karte, prüft Bild und Team-Marker, legt einen Marker an, benennt ihn um, löscht ihn und blendet eine Ebene aus.

## Nicht-Ziele

- Verlauf zum Zurückspulen, Wege des Teams, Heatmap (kommt mit der Session-Statistik).
- Automaten-Suche, Event-Ebenen und Event-Routen (bei Rust+ weggefallen, siehe PLAN).
- Abgleich von Markern mit dem Team (Companion-Server), Geräte und Kameras auf der Karte, Basen mit Türcodes.
- Minimap als eigenes Fenster (RCP-0034).

## Notizen

- Vorbild im Kern: `packages/core/src/map.ts` (liest `getMap`: `jpgImage`, `width`, `height`, `oceanMargin`, `monuments`) und `apps/bot/src/mapimage.ts` (Quellpixel je Meter = `(width − 2·oceanMargin) / mapSize`, y im Bild nach unten). `gridLabel` in `packages/core/src/team.ts` (Raster `floor(mapSize / 146.3)`, Zeile 0 oben).
- Der Kern hat keine Zuordnung Token → Monument-Name (nur die beiden Oil Rigs in `events.ts`).
- `AppMarkerType` im Protokoll: `Player`, `Explosion`, `VendingMachine`, `CH47`, `CargoShip`, `Crate`, `GenericRadius`, `PatrolHelicopter`; der Relay-Leser liefert die Art als Text, unbekannte Nummern als Zahl.
- Die CSP in `src/renderer/index.html` erlaubt seit RCP-0028 `img-src 'self' data: blob:`.

## Umsetzung

- 2026-12-10, ohne Rückfrage umgesetzt. **Nicht committet, nicht gemergt, nicht gepusht** (Branch `claude/desktop-app`).
- `apps/desktop/src/shared/mapgeo.ts`: `worldToPixel`, `pixelToWorld`, `pixelsPerMeter`, `gridCount`, `gridCell`, `columnName`, `gridLabel`, `insideMap`, `clampToMap`, `distance`, `validGeo`. `src/shared/mapitems.ts`: Palette (8 Farben), 10 Symbole, Grenzen, `parseItemInput` (Prüfung der Eingaben), `cleanText`, `itemCenter`. `src/shared/monuments.ts`: Tabelle Token → Name, `monumentName`.
- `apps/desktop/src/main/map.ts`: `createMap({ db, servers, now, log, overview, self, store, cache, onChange, link })` mit `read()` (Stand ohne Bild), `image(id)`, `reload()`, `saveItem`, `deleteItem`, `layers`/`setLayers`; dazu `fileMapCache` (Ordner `maps` im Datenordner), `parseMap`, `parseMarkers`, `imageType`, `wipeKey`. `src/main/mapitems.ts`: `createMapItems` auf der neuen Tabelle. `src/main/probe-image.ts`: gerechnetes PNG für den Probe-Modus.
- Verdrahtung: `core.ts` (`DesktopCore.map`, Option `mapCache`), `bridge.ts` (`rc:map`, `rc:map-image`, `rc:map-reload`, `rc:map-item-save`, `rc:map-item-delete`, `rc:map-layers`), `preload/index.ts`, `shared/api.ts` (`MapState`, `MapInfo`, `MapImage`, `MapTeamMember`, `MapDeath`, `MapRustMarker`, `MapLayers`, `MapContext`, `MapViewport`, `MapItemResult`), `paths.ts` (`maps`), `index.ts`.
- `overview.ts`/`shared/api.ts`: `TeamMemberSummary` trägt zusätzlich `x`/`y` (`null` bei 0/0). `teamwatch.ts`/`activity.ts`: ein Tod trägt seinen Ort (`x`, `y`) in die Daten des Ereignisses.
- Oberfläche: `src/renderer/map/MapCanvas.tsx` (Karte mit Ebenen, Werkzeugen und Formular; dieselbe Komponente ist für die Minimap gedacht, Schalter `compact`), `map/ItemEditor.tsx`, `map/useMap.ts` (Stand alle 5 s und bei `rc:changed`, Bild einmal je Karte als Blob), `map/icons.ts`, `views/MapView.tsx` (Kopf, Ebenen, Liste), Stile in `styles.css`.
- Kern: Tabelle `map_items` (`packages/core/src/db/schema.ts`, Migration `packages/core/drizzle/0008_silent_beast.sql`), sonst keine Änderung.
- Probe-Daten (`fake.ts`): `getMap` (800 × 800 Pixel, 100 Pixel Meer, sieben Monumente, eines mit unbekanntem Token), `getMapMarkers` (ein Spieler, ein Automat, eine unbekannte Art), Auslöser `death` (der Probe-Spieler stirbt bzw. respawnt).
- **Abweichungen und Festlegungen:**
  - **Eigene Lösung statt Leaflet.** Die Karte ist ein einzelnes Bild ohne Kacheln; gebraucht werden Verschieben, Zoomen und ein paar hundert Elemente. Das Bild bewegt ein CSS-Transform (Verschieben am Rahmen, Zoom am Bild), die Ebenen liegen als SVG (Raster, Zonen) und HTML (Beschriftungen, Marker) darüber und werden nur beim Zoomen und bei neuen Daten neu gerechnet, nicht beim Verschieben. Leaflet hätte eine Laufzeit-Abhängigkeit samt eigenem Stylesheet gebracht, und Zeichnen und Ziehen eigener Zonen, das Formular und die Anbindung an React wären trotzdem eigener Code gewesen. Rund 600 Zeilen, keine neue Abhängigkeit, keine Änderung an der CSP.
  - **CSP unverändert:** `img-src blob:` war schon erlaubt. Das Bild kommt als Bytes über die Brücke und wird in der Oberfläche zu einer Blob-Adresse; es gibt kein eigenes Protokoll und keinen Dateizugriff der Oberfläche.
  - **Wipe-Kennung** = `Seed:Kartengröße:Wipe-Zeitpunkt in Sekunden` aus `getInfo` (über die Übersicht). Eigene Marker und Zonen und das gemerkte Bild hängen daran. Meldet ein Server nach einem Neustart einen anderen Wipe-Zeitpunkt, ohne gewipt zu haben, erscheinen die Einträge nicht mehr (sie bleiben in der Datenbank); siehe „Offen“.
  - **Zwischenspeicher:** ein Bild je Server in `data/maps/<Hash der Relay-ID>.img` mit `.json` (Maße, Monumente, Wipe-Kennung, Ladezeit); ein neuer Wipe überschreibt es. Ohne Verbindung zeigt die App das gemerkte Bild als „nicht abgeglichen“ mit den Einträgen dieses Wipes, aber ohne Team und Marker. Im Speicher hält der Hauptprozess nur das Bild des aktiven Servers.
  - **Laden:** `map()` wartet nicht auf `getMap`; solange das Bild lädt, kommt `status: loading`, danach `rc:changed`. Ein gescheitertes `getMap` wird frühestens nach 60 s wiederholt; „Bild neu laden“ geht frühestens 30 s nach dem letzten Versuch und nur mit Verbindung.
  - **Bildformat:** Angenommen werden nur JPEG und PNG (am Inhalt erkannt), höchstens 30 MB und 20 000 Pixel Kantenlänge. Rust+ liefert JPEG; die Probe liefert PNG, weil Node kein JPEG schreiben kann.
  - **Marker von Rust+:** gezeigt werden `Explosion`, `VendingMachine` („Automat“, mit Name), `CH47`, `CargoShip`, `Crate`, `GenericRadius` (als Kreis) und `PatrolHelicopter` als einfache beschriftete Punkte, höchstens 300. `Player` fällt weg (das Team kommt aus `getTeamInfo`), unbekannte Arten ebenso. Abgefragt wird nur, wenn eine Oberfläche `map()` ruft (Ansicht „Karte“ offen), höchstens alle 15 s.
  - **Team:** aus `Overview.team` (die Übersicht bleibt die einzige Quelle für `getTeamInfo`, 15 s). Mitglieder ohne Position (0/0) und alle ohne Verbindung erscheinen nicht. Keine weiche Bewegung zwischen zwei Ständen.
  - **Todesorte:** aus dem Ereignisprotokoll (`event_log`, Art `team`, `type: death` mit `x`/`y`), nur dieser Server, seit dem Wipe-Zeitpunkt, höchstens die letzten 100. *Später geändert:* Seit RCP-0035 kommen die Todesorte der Karte aus der Tabelle `stats_deaths` der Session-Statistik (Ebene „Todesorte & Heatmap“), nicht mehr aus dem Ereignisprotokoll. Der Ort ist wie beim Planquadrat die Position des Toten, bei schon erfolgtem Respawn die letzte Position davor. Tode aus der Zeit vor dieser Spec haben keinen Ort und fehlen; es gilt weiter, dass der erste Stand je Verbindung nur übernommen wird.
  - **Monumente:** eigene Tabelle der bekannten Tokens mit den englischen Namen aus dem Spiel (aus dem Gedächtnis zusammengestellt, kein fremder Code); unbekannte Tokens erscheinen bereinigt (`some_place_display_name` → „Some Place“). Kleine Einträge (Tunnel-Eingänge, Umspannwerke, Brunnen) sind erst ab 0,35 Bildschirmpixeln je Meter beschriftet.
  - **Raster:** Linien und Namen rechnet `shared/mapgeo.ts` (eigene Fassung von `gridLabel`, weil die Oberfläche den Kern nicht einbinden kann; `team.ts` zieht die Datenbank nach). Buchstaben stehen über, Zahlen links neben der Spielwelt; ab 72 Bildschirmpixeln je Zelle trägt jede Zelle ihren Namen.
  - **Eigene Einträge:** Tabelle `map_items` (Art `marker`/`circle`/`rect`, Name höchstens 40, Notiz höchstens 300 Zeichen, Farbe und Symbol als Schlüssel, `x`/`y`, `x2`/`y2` fürs Rechteck, `radius` für den Kreis, `visibility`). Grenzen: Radius 10 bis 2000 m, Rechteck mindestens 10 × 10 m, höchstens 200 Einträge je Server und Wipe. Die Art eines Eintrags lässt sich nicht ändern.
  - **Sichtbarkeit:** Die Spalte gibt es (`own`/`team`), die Oberfläche bietet die Wahl nicht an und zeigt stattdessen „Nur für dich sichtbar. Teilen mit dem Team kommt mit dem Companion-Server.“
  - **Bedienung:** Rechtsklick legt an der Stelle einen Marker an (Formular öffnet sich). Werkzeuge links auf der Karte: Marker, Kreis, Rechteck, Messen, Zoom, „Ganze Karte“, „Auf mich zentrieren“. Kreis und Rechteck entstehen durch Ziehen (ein Klick ohne Ziehen: Kreis mit 100 m bzw. Quadrat mit 200 m). Zonen fasst man am Rand oder an ihrem Namen an; die Fläche bleibt frei, damit sich die Karte darunter verschieben lässt. Radius bzw. Breite und Höhe sind Zahlenfelder im Formular (keine Anfasser). Ein Klick auf einen Eintrag öffnet das Formular, Ziehen verschiebt ihn und speichert sofort. Esc schließt der Reihe nach Formular, Zeichnung, Werkzeug, Messung.
  - **Brücke:** Jede Änderung trägt Relay-ID und Wipe-Kennung der Karte, auf der sie entstand; passt das nicht zur gerade gezeigten Karte, lehnt der Hauptprozess ab („Die Karte hat gewechselt“).
  - **Ebenen** des Hauptfensters stehen in `rust_state` (`desktopMapLayers`). Zoom und Ausschnitt merkt sich die Karte im Hauptfenster nur, solange die App läuft.
  - Angepasste Desktop-Tests: `rcp-0028-desktop.test.ts` (Kanäle der Brücke, `dataPaths`), `rcp-0031`/`rcp-0032` (Brücke braucht `map`, Team-Stand mit `x`/`y`), Rauchtest (Aufrufe von `window.rc`; der Platzhalter-Test nimmt „Session-Statistik“ statt „Karte“). `test/helpers/desktop.ts`: echte Maus- und Tasteneingaben über CDP (`mouse`, `click`, `drag`, `key`).
- **Tests:** `test/rcp-0033-desktop-karte.test.ts` (26 Tests: Raster gegen `gridLabel` des Kerns für elf Kartengrößen samt Rändern und Zellnamen, Koordinaten hin und zurück und gegen die Rechnung des Bots, Eingabeprüfung, Einträge je Server und Wipe samt Obergrenze, Bild einmal je Wipe, Zwischenspeicher über einen Neustart und ohne Verbindung, neuer Wipe, Serverwechsel, Fehler und Wiederholung, Bildformat, Neu laden, Monumente, Team ohne eigene Abfrage, Marker-Takt und unbekannte Arten, Todesorte, Ebenen, Brücke, Probe-Daten). Rauchtest `[RCP-0033 Karte]`: Bild geladen (Blob, 800 Pixel), Team, Monumente, Raster, Marker von Rust+, Anzeige unter dem Mauszeiger, Marker anlegen (Werkzeug, Esc, Formular, Farbe, Symbol), in Liste und Karte, umbenennen, per Ziehen verschieben, Rechtsklick und Esc, Kreis-Zone, Messen, Todesort, Ebenen aus und an, Zoom mit Mausrad und Knöpfen, Löschen mit Rückfrage, Ablehnung der Brücke, Log ohne Marker-Inhalte.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm test` nach `pnpm --filter @rust-companion/desktop build`: 63 Dateien bestanden, 8 übersprungen, 1368 Tests bestanden, 29 übersprungen (Stand nur RCP-0033, ohne `RC_TEST_PISCORD_REPO`); der Rauchtest lief mit (Xvfb). Zusammen mit RCP-0034 und `RC_TEST_PISCORD_REPO`: 71 Dateien bestanden, 1 übersprungen, 1408 Tests bestanden, 2 übersprungen. Bildschirmfotos der Karte (mit Marker-Formular, mit Zone und Messung, nah herangezoomt) hell und dunkel im Xvfb angesehen; dabei behoben: Symbole in Markern lagen neben dem Kreis. Nicht ausgeführt: `dist:linux` und der Rauchtest der gepackten App (keine neue Laufzeit-Abhängigkeit; der Probe-Modus läuft gepackt ohnehin nicht).
- **Nacharbeit nach Review (2026-12-10):**
  - **M1 (Ziehen bei offenem Formular):** Wird der Eintrag gezogen, der im Formular offen ist, wandert er sichtbar mit und die neue Lage gehört zu den ungespeicherten Angaben des Formulars; gespeichert wird erst mit „Speichern“. Jede Änderung trägt den Stand (`updatedAt`), den die Oberfläche bearbeitet hat; weicht er ab (im anderen Fenster verschoben oder geändert), lehnt der Hauptprozess ab („inzwischen geändert“), und das Formular zeigt den neuen Stand. `updatedAt` steigt bei jeder Änderung, auch innerhalb derselben Millisekunde.
  - **M2/M3 (Mitlaufen, unnötige Arbeit):** Die Karte rechnet mit den Maßen als festen Werten statt mit dem bei jedem Abruf neuen Objekt. „Mitlaufen“ zentriert nur noch, wenn sich die eigene Position ändert oder es eingeschaltet wird. Der `ResizeObserver` wird nicht mehr alle 5 s neu angelegt, ein gleicher Ausschnitt wird nicht neu gesetzt, und der Ausschnitt wird nur gemeldet, wenn er sich gegenüber dem zuletzt gemeldeten geändert hat (der erste Ausschnitt nach dem Öffnen gilt als gemeldet).
  - **N1 (Wipe und Neuverbindung):** Die Übersicht fragt die Serverinfo bei jeder neuen Verbindung sofort neu (`infoCurrent()` sagt, ob sie aus der bestehenden Verbindung stammt). Die Karte bildet die Wipe-Kennung nur aus der Serverinfo der bestehenden Verbindung; bis dahin gilt ein gemerktes Bild als „nicht abgeglichen“, und „Bild neu laden“ antwortet „Die Serverinfo fehlt noch“.
  - **N2 (Zwischenspeicher):** Die Angaben zum Bild werden beim Lesen vollständig geprüft und in Form gebracht (`cleanMeta`: Maße als Zahlen und in den Grenzen, Monumente wie aus `getMap`, Wipe-Kennung, Bildformat). Die `.json` trägt Länge und SHA-256 des Bilds; passt das Bild nicht dazu (abgeschnitten, ersetzt), gilt nichts als gemerkt. Dateigrößen werden vor dem Lesen begrenzt. Alles Unlesbare führt zum Neuladen, nie zu einem scheiternden Abruf.
  - **N3 (Marker):** `read()` wartet nicht mehr auf `getMapMarkers`; es liefert den letzten Stand, ein geänderter Stand meldet sich über `rc:changed`. Der Takt von 15 s hängt am Server, nicht an der Verbindung; neben einer hängenden Abfrage läuft keine zweite.
  - **N6:** Ein Rechtsklick lässt ein Formular mit ungespeicherten Änderungen stehen (ebenso ein Klick auf einen anderen Eintrag); Esc bricht ein laufendes Ziehen eines Eintrags ab.
  - **N7 (große Karten):** Die Ebenen zeichnen nur den sichtbaren Ausschnitt plus Rand (in Stufen von 256 Pixeln, damit sie beim Verschieben selten neu rechnen): Rasterlinien, Zellnamen, Beschriftungen, Marker und Zonen außerhalb entfallen, die SVG-Ebene ist so groß wie dieser Ausschnitt statt wie das skalierte Bild. Das Mausrad wird je Bild (`requestAnimationFrame`) zusammengefasst. Neu: `src/renderer/map/MapLayers.tsx`. Probe-Modus mit großer Karte: `RC_DESKTOP_FAKE_MAP=6000` (Bild 3000 × 3000 Pixel). Gemessen im Rauchtest bei jedem Zoomschritt bis 4 Pixel je Meter: unter 700 Knoten in der Karte, unter 400 Zellnamen, SVG-Ebene unter 2400 Pixel.
  - **N8:** `monumentName` nutzt `Object.hasOwn` (Tokens wie `constructor`); Marker von Rust+ ohne eigene Nummer haben eindeutige Schlüssel; ein gescheiterter Abruf des Bilds wird nach 5 s wiederholt; ein am Kartenrand begonnenes Rechteck bekommt die Mindestgröße nach innen; `parseItemInput` misst die Mindestgröße auch nach dem Runden.
  - **Raster bei genau `y = 0`:** `gridLabel` des Kerns nennt dort die Zeile `n` (bei 25 Zeilen „A25“), die es im Raster nicht gibt. Die App rechnet bewusst genauso (Test), damit App und Bot dasselbe sagen; das Verhalten des Kerns ist nicht geändert. Ob der Kern das ändern soll, ist offen.
  - Neue Tests (jetzt 39 in `rcp-0033-desktop-karte.test.ts`): Serverwechsel während `getMap`, gleichzeitige Abrufe, hängende Marker-Abfrage, unbestätigte Verbindung, fehlende Serverinfo mit gemerktem Bild, Wipe mit Neuverbindung, Serverinfo je Verbindung, kaputte Dateien im Zwischenspeicher, werfender Zwischenspeicher, Stand beim Ändern, weitere Eingaben (`NaN`, `Infinity`, Rand, Runden), `y = 0`, `isOwnSender`/`sendToWindows`. Rauchtest: Ziehen im offenen Formular, Rechtsklick und Esc dabei, Ablehnung über zwei Fenster, große Karte.
  - Geprüft nach der Nacharbeit: `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 64 Dateien bestanden, 8 übersprungen, 1398 Tests bestanden, 29 übersprungen; mit `RC_TEST_PISCORD_REPO`: 71 Dateien bestanden, 1 übersprungen, 1425 Tests bestanden, 2 übersprungen. Bildschirmfotos der Karte (hell, dunkel, nah, große Karte bei größtem Zoom) und der Minimap neu angesehen.
- **Offen / nicht geprüft:**
  - **Am echten Server zu prüfen:** was `getMapMarkers` seit August 2026 noch liefert (Arten, Namen, Radius); die Tokens der Monumente und ob die Tabelle der Namen stimmt; ob `wipeTime` aus `getInfo` über Neustarts des Servers gleich bleibt (sonst verschwinden eigene Einträge scheinbar; die Wipe-Kennung müsste dann ohne Zeitpunkt auskommen); Größe und Ladezeit echter Kartenbilder; ob die Lage von Markern auf dem echten Bild stimmt (die Rechnung ist die des Bots).
  - Darstellung unter Windows, sehr große Karten (6000) und viele Marker auf einmal sind nur im Xvfb mit der Probe-Karte angesehen.
  - Überlappende Beschriftungen (Monument, Team, eigener Marker am selben Ort) werden nicht entzerrt.
  - Anfasser zum Ändern von Radius und Rechteck direkt auf der Karte fehlen (Zahlenfelder im Formular).
  - Alte Kartenbilder entfernter Server bleiben im Ordner `maps` liegen (ein Bild je Server).
