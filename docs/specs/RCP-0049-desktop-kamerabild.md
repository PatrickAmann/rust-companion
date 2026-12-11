---
id: RCP-0049
title: Desktop-App, lesbareres Kamerabild
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0036, RCP-0040]
created: 2026-12-11
---

# RCP-0049: Desktop-App, lesbareres Kamerabild

## Nutzer

Patrick hat am echten Server eigene Kameras geöffnet (RCP-0040 funktioniert, ein Bild kommt): „sehr niedrig auflösend … bringt relativ wenig. Können wir hier etwas daraus machen?“ Seine Bildschirmfotos (bei Nacht): eine Kamera im Kern der Base zeigt große lachsrote Flächen vor tiefschwarzem Grund, schwarz auch dort, wo Wände und Decke sein müssten; ein Teamkamerad erscheint als rote Kapsel vor ebenfalls rötlichen Bauteilen. Eine Kamera nach draußen zeigt hellblauen Himmel, gut lesbare graue Mauern, aber einen breiten schwarzen Geländestreifen. Er will sehen, **was vor und in seiner Base los ist**: Gelände, Gebäude, Öffnungen, vor allem Spieler.

## Akzeptanzkriterien

- **Darstellung „Klar“ (Standard), „Original“ bleibt wählbar:** Umschalter in der Live-Ansicht; die Wahl wird ohne Migration gemerkt (`rust_state` `desktopCameraView`). „Original“ ist Byte für Byte das bisherige Bild (Golden-Bilder aus RCP-0040).
- **Nichts säuft mehr ab:** Flächen mit Ausrichtung 0 (im Original schwarz) bleiben über Materialfarbe und Entfernung sichtbar. Die Helligkeit hängt nicht mehr an der Ausrichtung; sie ist nur noch eine leichte Schattierung.
- **Tiefe sichtbar:** nah kräftig, fern blass (Dunst), abgestimmt je Bild über Perzentile (ein einzelner ferner Punkt ändert nichts), mit Mindestspanne (eine flache Wand wird nicht aufgebläht) und über die Bilder geglättet (kein Pumpen). Gilt für Innenräume (0,5 bis 15 m) wie für Landschaft.
- **Konturen** an Tiefensprüngen (nur wenn der Sprung deutlich größer ist als das Gefälle der Flächen: ein schräg gesehener Boden bekommt keine Linien), an Materialgrenzen und an Knicken von Bauteilen. Strukturen von einem Bildpunkt Breite (Pfähle, ferne Stämme) behalten ihre Farbe und bekommen nur einen blassen Umriss.
- **Palette:** ruhige, gut unterscheidbare Farben je Material; Bauteile und Metall nicht mehr rötlich; **Spieler in einer Signalfarbe (Magenta), die sonst nirgends vorkommt.**
- **Himmel** als ruhiger Verlauf, bei Nacht dunkel (aus `timeOfDay`); die Szene selbst ist bei Nacht so hell wie bei Tag.
- **Vergrößern:** das Bild wird in der Oberfläche auf rund 960 Bildpunkte Breite gerechnet (höchstens vierfach), Farben innerhalb einer Fläche weich, über Kanten nie; Konturen entstehen erst in der Zielauflösung.
- **Spieler hervorheben:** zusammenhängende Bildpunkte mit Material „player“ bekommen einen Rahmen und die Entfernung („Spieler · 6 m“). Der Zähler „n Spieler im Blickfeld“ bleibt. **Keine Namen**, nichts über Spieler wird gespeichert.
- **Legende und Bedienung:** Legende der Materialfarben (je Darstellung), „Unter dem Mauszeiger: 12 m · Metall“, Vollbild der Live-Ansicht im Fenster der App (kein eigenes Fenster).
- **Leistung:** Aufbereitung eines ganzen Bildes in wenigen Millisekunden; weiterhin höchstens eine offene Frage nach dem Bild.
- **Schutzregeln unverändert:** `cameraInput` immer `buttons: 0`, Positivliste fürs Schwenken, ein Abo, Version 1. Alle Tests aus RCP-0036 und RCP-0040 bleiben unverändert grün.

## Nicht-Ziele

- Kamera-Protokoll Version 2 (`AppCameraView`): laut Quelle nur für Rust+-Premium; nicht angefordert, nicht selbst geprüft.
- Mehr Auflösung oder Bildrate: bestimmt der Server; Version 1 hat keinen Parameter dafür.
- Sub-Pixel-Auflösung über `sampleJitter` (die Zufallsfolge des Servers ist nicht bekannt).
- Bäume aus `cameraTrees` ins Bild zeichnen (siehe „Möglicher nächster Schritt“).
- Aufzeichnen, Bewegungsalarm, Benachrichtigung, Zoom.

## Was die Daten hergeben (Befund)

Untersucht an den vier Aufzeichnungen aus RustPlusApi im Repo (`test/fixtures/rustplusapi-camera`, echter Server, 320 × 180) und, nur lokal und ohne Übernahme ins Repo, an den beiden Aufzeichnungen der Quelle mit einem schlafenden Spieler (`ptz01-sleeper*`: dort sind Lage der Kamera und des Spielers bekannt).

**Warum das Original schwarz ist.** Kein Fehler im Port (das Original-Bild stimmt Byte für Byte mit den Golden-Bildern der Quelle), kein Himmel (der ist hellblau, auch bei Nacht) und keine Nacht (die Strahlen messen Geometrie). Schwarz ist **Ausrichtung 0**: Farbe = Palette × Ausrichtung. Die Ausrichtung ist nicht der Winkel zum einzelnen Strahl, sondern je ebener Fläche gleich, und passt zu „wie sehr die Fläche der **Blickrichtung der Kamera** entgegensteht“: In den Aufzeichnungen mit bekannter Neigung der Kamera (0,272 rad nach unten) hat der Boden fast durchgehend Ausrichtung 17; erwartet `sin(0,272) × 63 = 16,9`. Flächen längs zur Blickrichtung (Seitenwände, Decke, der Boden vor einer waagrecht blickenden Kamera, flach einfallendes Gelände) bekommen 0 und sind im Original schwarz. Anteil der getroffenen Bildpunkte mit Ausrichtung 0: Drohne auf Metallboden 77 %, feste Kamera über Gelände 47 %, Geschütz 31 %, PTZ von oben 2 %. Das ist das Bild der Innenkamera (Wände und Decke schwarz) und der schwarze Geländestreifen der Außenkamera.

**Material.** 0 bis 7 = default, terrain, water, rock, stones, wood, metal, player. Das Lachsrot des Originals ist Metall (`[1, 0.4, 0.4]`), das Rot des Spielers `[1, 0.1, 0.1]`: daher kaum zu unterscheiden.

**Entfernung.** 10 Bit, gleichmäßig über die Reichweite der Kamera (`AppCameraInfo.farPlane`). Der schlafende Spieler der Quelle lag 6,0 m vor der Kamera und kam in den Stufen 23 bis 25 an: das passt zu 250 m Reichweite (Stufe 24 = 5,87 m); eine Stufe ist dann rund 0,24 m. Im Innenraum liegen also nur wenige Dutzend Stufen: Tiefe ist dort grob gestuft. `AppCameraRays.distance` ist laut Quelle **nicht** die Reichweite, sondern der Abstand der eigenen Spielfigur zur Kamera als Anteil; die App nutzt es nicht.

**Himmel** ist genau der Strahl ohne Treffer (Entfernung 1023, Ausrichtung 0, Material 0). **`timeOfDay`** (0 Nacht, 1 Tag) fehlt in den Aufzeichnungen der Quelle (dort Tag); die App nimmt ohne Angabe Tag an.

**Bildaufbau.** Je Broadcast kommen 3000 Strahlen, ein ganzes Bild 320 × 180 braucht gut 19 Broadcasts. Ein Spieler in Bewegung franst deshalb aus und zieht einzelne Bildpunkte nach; das liegt an den Daten.

**Spieler als Objekte (`entities`).** Die Lage steht im Koordinatensystem der Kamera (Meter; x rechts, y oben, z vorn). Projiziert (Formel aus `CameraProjection.cs` der Quelle) trifft sie den Fleck des schlafenden Spielers waagrecht, liegt aber rund 15 Bildpunkte (0,6 m) unter ihm, und die gemeldete Größe (1 × 1,8 × 1) passt nicht zum liegenden Körper. Zwei Aufzeichnungen desselben Schläfers belegen keine Projektion für stehende Spieler: **nicht gebaut.** Die Flecken aus Material 7 sind direkt und ohne Annahmen.

Vorher/Nachher (im Repo, einfache Größe; „Vorher“ sind die Golden-Bilder der Quelle):

| Szene | Original | Klar |
| --- | --- | --- |
| Drohne auf Metallboden | ![](../../test/fixtures/rustplusapi-camera/drone01-golden.png) | ![](../../test/fixtures/rcp-0049-kamerabild/drone01-klar.png) |
| feste Kamera | ![](../../test/fixtures/rustplusapi-camera/cam01-golden.png) | ![](../../test/fixtures/rcp-0049-kamerabild/cam01-klar.png) |
| Geschütz | ![](../../test/fixtures/rustplusapi-camera/turret01-golden.png) | ![](../../test/fixtures/rcp-0049-kamerabild/turret01-klar.png) |
| PTZ | ![](../../test/fixtures/rustplusapi-camera/ptz01-golden.png) | ![](../../test/fixtures/rcp-0049-kamerabild/ptz01-klar.png) |
| gestellter Innenraum mit Spieler (Nacht) | ![](../../test/fixtures/rcp-0049-kamerabild/innenraum-original.png) | ![](../../test/fixtures/rcp-0049-kamerabild/innenraum-klar.png) |

## Umsetzung

- `apps/desktop/src/shared/camera-paint.ts` (ohne Importe; Oberfläche, Hauptprozess, Tests): `paintClear` (Klar), `paintOriginal` (wie `applyRays`), `findPlayers`, `probeAt`, `metresOf`/`metresText`, `depthRange`, `clearScale`, Palette `CAMERA_MATERIALS`.
- `main/camera-rays.ts`: `applyRays` legt auf Wunsch (neuer optionaler Parameter) zusätzlich die Strahlen ab, 3 Bytes je Bildpunkt. Das RGBA-Bild „Original“ entsteht unverändert.
- `main/cameras.ts`: je Abo die Strahlen, die Reichweite (`farPlane`) und die Tageszeit; `frame(viewer, since, view)` liefert mit Darstellung die Strahlen statt des Bildes und merkt die Darstellung; `read().view`; Vorschaubilder in der gemerkten Darstellung. Die Reichweite steht im Log („Kamera abonniert (… Reichweite 250 m)“).
- `main/camera-scene.ts`: gestellte Innenraum-Szene (Raum aus Metall, Türöffnung, Holzkiste, Spieler als Kapsel in 3 m, Ausrichtung nach dem Befund oben); die feste Probe-Kamera `PROBE1` zeigt sie bei Nacht.
- Oberfläche: `renderer/cameras.tsx` (zeichnet aus den Strahlen, Spieler-Marken, Anzeige unter dem Mauszeiger), `views/CamerasSection.tsx` (Umschalter, Vollbild, Marken, Legende), `styles.css` (eigener Block).
- Gemeinsame Dateien, jeweils wenige Zeilen: `shared/api.ts` (`cameraFrame(since, view?)`, `CamerasState.view`, `CameraLive.rays`, `CameraRays`), `main/bridge.ts` (ein Handler), `preload/index.ts` (eine Zeile), `views/DevicesView.tsx` (ein Prop), `main/fake.ts` (Probe-Szene), `test/rcp-0028-desktop-smoke.test.ts` (Kamera-Abschnitt), `test/helpers/png.ts` (`writePng`). Keine Migration, kein neuer Kanal, keine neue Abhängigkeit, `packages/core` unberührt.

### Abweichungen und Festlegungen

- **Wo gezeichnet wird:** dekodiert wird im Hauptprozess, gezeichnet in der Oberfläche. Über die Brücke gehen die Strahlen mit 3 statt bisher 4 Bytes je Bildpunkt (320 × 180: 173 statt 230 kB); das vergrößerte Bild (960 × 540, 2 MB) entsteht erst in der Oberfläche. Auch „Original“ zeichnet die Oberfläche aus den Strahlen (ein Test hält es Byte für Byte gleich mit `applyRays`), damit die Anzeige unter dem Mauszeiger in beiden Darstellungen geht.
- **Kein eigener Kanal für den Umschalter:** die Oberfläche nennt die Darstellung mit jeder Frage nach dem Bild (`cameraFrame(since, view)`); der Hauptprozess merkt sie, wenn sie sich ändert. Grund: die Brücke und die Liste der Aufrufe im Rauchtest ändert gleichzeitig ein anderer Auftrag. Ohne `view` verhält sich `frame` wie vor RCP-0049.
- **Vorschaubilder** folgen der gemerkten Darstellung; ohne gemerkte (vor dem ersten Öffnen einer Live-Ansicht) bleibt es beim Original. Schon abgelegte Vorschaubilder bleiben, bis die Kamera wieder läuft.
- **Meter:** `Stufen / 1023 × farPlane` des Servers. Unter 10 m auf halbe Meter gerundet, darüber auf ganze. Belegt nur über den einen Spieler der Quelle unter der Annahme 250 m; nennt der Server des Nutzers eine andere Reichweite, rechnet die App mit seiner (siehe „Offen“).
- **Spieler-Marken:** Flecken ab 2 Bildpunkten; Flecken, deren Umrisse höchstens `Breite / 40` Bildpunkte auseinander liegen, gelten als einer (Ausfransen bei Bewegung); höchstens 8 Marken. Material 7 kann auch NPCs meinen (nicht geprüft); die Marke sagt „Spieler“. Marken gibt es nur in „Klar“.
- **Knicke** (Wechsel der Ausrichtung um mindestens 7) nur an Bauteil, Holz, Metall: Gelände und Fels bestehen aus vielen Facetten, Linien dort wären Rauschen. Grenzen zwischen Gelände, Fels und Steinen bekommen keine Linie (die Farbe trennt).
- **Verworfen nach Versuch:** Knicke zwischen zwei Flächen mit Ausrichtung 0 (Wand an Decke) aus der Krümmung der Tiefe zu lesen. Bei 0,24 m je Stufe brachte das im Innenraum kaum Linien und an echten Aufzeichnungen Rauschen. Solche Ecken zeigt nur der Verlauf der Tiefe.
- **Bewegung hervorheben:** nicht gebaut. Der Server versetzt jeden Strahl zufällig innerhalb seines Bildpunkts (`sampleJitter`), an jeder Kante flackern deshalb Entfernungen von Bild zu Bild; ein robuster Vergleich wäre ein eigener Auftrag.
- **Objekte (`entities`) als Rahmen:** nicht gebaut (Befund oben).
- **Vollbild:** die Live-Ansicht füllt das Fenster der App (`position: fixed`), Esc verkleinert zuerst, schließt dann.
- **Himmel:** senkrechter Verlauf über die Bildhöhe, nicht am wirklichen Horizont ausgerichtet.

### Leistung

Median auf dem Entwicklungsrechner (Node 25, während andere Tests liefen; `RC_TEST_TIMES=1 pnpm exec vitest run rcp-0049 -t Leistung`): Klar 320 × 180 → 960 × 540 **5 bis 12 ms**, Spieler suchen 0,2 ms, Original 0,3 bis 0,5 ms; Höchstgröße 320 × 320 → 960 × 960 **14 bis 22 ms**. Die Oberfläche fragt höchstens zehnmal je Sekunde und nie überlappend. In Electron selbst nicht gemessen.

### Tests

`test/rcp-0049-desktop-kamerabild.test.ts` (37 Tests): Ablage der Strahlen, Meter, Anzeige unter dem Mauszeiger; „Original“ aus den Strahlen = `applyRays` = Golden der Quelle; Befund (Anteil Ausrichtung 0, Original säuft ab, Klar nicht; Innenraum); Tiefe (Perzentile, Mindestspanne, Glättung), Konturen (Sprung, Materialgrenze, Knick, Gefälle ohne Linie, dünne Strukturen), Vergrößern (weich innerhalb, hart an Kanten, Maße, Höchstgröße), Nacht, leere Bilder, Palette; Spieler (Fleck, Entfernung, mehrere, Ausfransen, keine Namen im Quelltext); Golden-Bilder „Klar“ für die vier Aufzeichnungen und den Innenraum (`test/fixtures/rcp-0049-kamerabild`, zusammen 96 kB; neu schreiben mit `RC_UPDATE_GOLDEN=1`); Zeitgrenze; Hauptprozess (Übergabe, gemerkte Darstellung, Vorschaubild, Brücke, Probe-Kamera). Rauchtest: Klar als Standard, Bild 640 × 360 ganz und kaum dunkel, Spieler-Marke mit Entfernung, Legende, Vollbild, Umschalten auf Original (160 × 90, über 40 % schwarz, keine Marke, gemerkt) und zurück.

### Geprüft

- `pnpm format:check && pnpm lint && pnpm typecheck`, `pnpm build`, `pnpm --filter @rust-companion/desktop build`, `pnpm test` (Zahlen im Abschlussbericht des Auftrags).
- Vorher/Nachher-Bilder aller vier Aufzeichnungen, der beiden Schläfer-Aufzeichnungen der Quelle (nur lokal) und des Innenraums angesehen; Bildschirmfotos der Live-Ansicht (Klar, Original, Vollbild; hell und dunkel) aus dem Rauchtest angesehen.

## Möglicher nächster Schritt: Bäume

`cameraTrees` liefert je Zelle des Weltgitters (100 m) die Bäume im Umkreis von 500 m, laut Quelle 9 Bytes je Baum (das Protobuf der App überspringt sie bisher: Felder 3 bis 6 von `Cell`). Um sie ins Bild zu setzen, braucht es je Baum die Weltlage, dazu `cameraPosition`/`cameraRotation`/`verticalFov` aus demselben Broadcast (Projektion wie `CameraProjection.cs` der Quelle) und einen Vergleich mit der Entfernung des Strahls an der Stelle (Verdeckung). Nicht belegt: das Format der 9 Bytes, Höhe und Breite je Art (`prefabIds`), und ob die Projektion für Weltpunkte stimmt (die Aufzeichnungen im Repo tragen keine Lage der Kamera). Ohne Aufzeichnung vom eigenen Server mit Lage und Bäumen nicht sicher baubar.

## Offen / nicht geprüft

- **Nichts davon lief an einem echten Server.** Zu prüfen von Patrick: Innenkamera und Außenkamera in „Klar“; ob die Entfernung unter dem Mauszeiger zu bekannten Abständen passt; welche Reichweite das Log nennt („Reichweite … m“). Weicht sie von 250 ab und stimmen die Meter nicht, ist die Annahme „Stufen über `farPlane`“ falsch.
- Ob Bauteile aus Stein als „Steine“ oder „Bauteil, sonstiges“ kommen, und ob Material 7 auch NPCs und Tiere meint.
- Die Deutung der Ausrichtung ist aus den Aufzeichnungen erschlossen, nicht aus dem Server-Code.
- `timeOfDay` bei Nacht: nur am Probe-Relay gesehen.
- Kamera-Protokoll Version 2 nur für Premium: Angabe der Quelle, nicht selbst geprüft.
- Wie schnell ein echter Server die Broadcasts schickt (und damit, wie stark Spieler in Bewegung ausfransen).

## Nachtrag 2026-12-12: Nacharbeit nach Review

- Die gemerkte Darstellung meldet der Hauptprozess sofort (`onChange` in `setView`): eine gleich danach geöffnete Live-Ansicht startete sonst mit dem veralteten Wert und überschrieb die Wahl.
- `findPlayers` fasst Flecken nur noch bei ähnlicher Entfernung zusammen (Mediane höchstens 12 Stufen oder 20 % auseinander): zwei Spieler hintereinander bekommen je eine Marke.
- Das Bild wird ohne zusätzliche Kopie auf die Zeichenfläche gelegt; die Legende zeigt den Himmel in der Farbe der Tageszeit des Bildes.
- Offen: Bei mehr als 64 Flecken (stark verrauschtes Bild) kürzt `findPlayers` vor dem Zusammenfassen; die Zeichenzeit je Bild (gemessen bis etwa 31 ms bei Rauschen) ist nicht weiter gesenkt.
