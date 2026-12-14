---
id: RCP-0046
title: Desktop-App, Spieler per SteamID oder Namen tracken
status: done
started: 2026-12-11
finished: 2026-12-11
type: feature
priority: 2
depends_on: [RCP-0008, RCP-0041]
created: 2026-12-11
---

# RCP-0046: Desktop-App, Spieler per SteamID oder Namen tracken

## Nutzer

Patrick hat die App unter Windows getestet: „Beim Tracken von Spielern mit hinterlegtem BM-Token muss ich die BM-ID angeben und kann keine Ingame-UserID angeben. Das sollte unbedingt funktionieren.“ Die Ingame-UserID in Rust ist die SteamID64 (17 Ziffern, beginnt mit 7656119). Wer einen Gegner im Spiel sieht (Konsole, Todesanzeige, Steam-Profil), hat dessen SteamID oder Namen, nicht dessen Battlemetrics-ID.

## Akzeptanzkriterien

- **Eine Eingabezeile „Spieler hinzufügen“** (Platzhalter „SteamID, Name oder Battlemetrics-ID“, dazu das Gruppenfeld wie bisher) erkennt selbst, was eingegeben wurde: SteamID64, Steam-Profiladresse `…/profiles/<SteamID64>`, Battlemetrics-ID, Battlemetrics-Adresse `…/players/<ID>`, sonst ein Name. Adressen werden nur gelesen, nie aufgerufen. Vanity-Adressen `steamcommunity.com/id/<name>` löst die App nicht auf; sie lehnt sie mit Hinweis auf die 17-stellige ID ab.
- **SteamID, direkter Abgleich:** `POST /players/match` der Battlemetrics-API (neue, optionale Methode `matchSteamId` im Port des Kerns). Genau ein Treffer: der Spieler wird mit dem Namen von Battlemetrics getrackt. Mehrere Treffer: Auswahl.
- **SteamID, Ausweichweg:** Liefert der Abgleich nichts oder hat der Token dafür keinen Zugriff, holt die App den öffentlichen Steam-Profilnamen und sucht damit bei Battlemetrics unter den Spielern des zugeordneten Servers. Die Treffer stehen als Kandidatenliste da (Name, online/offline, zuletzt gesehen, soweit geliefert); der Nutzer wählt. Über den Namen wird **nie von selbst getrackt**, auch nicht bei genau einem Treffer. Hinweis: „Battlemetrics verrät zu Spielern keine SteamID. Gefunden über den Steam-Namen „…“; bitte den richtigen Spieler wählen.“ Kein Treffer: Meldung mit den möglichen Gründen (nie auf diesem Server gesehen, heißt im Spiel anders, Suche nach Namen probieren).
- **„Mit diesem Token nicht möglich“ wird gemerkt** (bis zum Token-Wechsel oder Neustart der App), damit nicht jede weitere Eingabe erneut scheitert.
- **Namenssuche:** Eingabe eines Namens sucht auf dem zugeordneten Battlemetrics-Server (auch Offline-Spieler); Kandidatenliste, der Nutzer wählt. Mindestens 3 Zeichen, Mindestabstand zwischen zwei Suchen 2 s, höchstens 20 Kandidaten.
- **Die eingegebene SteamID wird am getrackten Spieler gemerkt** und in der Trackerliste als „SteamID (eigene Angabe)“ gezeigt; nur, wenn der Nutzer sie selbst eingegeben hat. Sie steht nie im Log.
- **Kandidaten** lassen sich nur aus der zuletzt gelieferten Liste tracken; Name und Stand des getrackten Spielers kommen dabei erneut von Battlemetrics (Anfrage über die BM-ID), nie aus der Oberfläche.
- **Der Bot verhält sich unverändert;** der Kern ändert sich nur additiv. Keine echte Anfrage an Battlemetrics oder Steam in Tests, Rauchtest und Probe-Modus.

## Grenzen (hart)

- **Keine Verknüpfung mit Rust+-Daten.** SteamIDs aus dem Team, aus der Kopplung oder sonst aus Rust+ werden nicht eingesetzt und nicht vorgeschlagen; es zählt allein, was der Nutzer selbst in die Zeile schreibt. Facepunch hat das Verfolgen von Spielern außerhalb des Teams über Rust+ beanstandet (PLAN, „Ideengeber rustplus-desktop“); hier bleiben es öffentliche Battlemetrics-Daten über die offizielle API mit dem Token des Nutzers, dazu der öffentliche Steam-Profilname. `tracker.ts`, `trackerinput.ts` und `steamname.ts` importieren nichts aus Übersicht, Team, Karte, Konto oder Relay (Test prüft die Importe).
- **Neues Netzziel dieser Funktion:** `steamcommunity.com/profiles/<SteamID64>/?xml=1` für den Profilnamen (bisher nur beim Koppeln für das eigene Konto), jetzt zusätzlich auf Nutzeraktion im Tracker: genau eine Abfrage je Eingabe einer SteamID und nur, wenn der Abgleich bei Battlemetrics nichts ergab. Ohne Zugangsdaten und ohne Cookies, 10 s Zeitlimit, Weiterleitungen nur auf `https://steamcommunity.com` (höchstens drei). Steam sieht dabei die IP des Nutzers und die abgefragte SteamID.
- **Battlemetrics** weiter nur über die offizielle API; die Website wird nie abgerufen.

## Nicht-Ziele

- Vanity-Adressen auflösen (bräuchte die Steam Web API mit eigenem Schlüssel oder das Auslesen der Profilseite).
- SteamID zu einem schon getrackten Spieler nachtragen oder ändern (entfernen und per SteamID neu hinzufügen).
- Früherer Namensverlauf, „gleiche Person“ über mehrere Server, Suche außerhalb des zugeordneten Servers.
- Dieselbe Suche im Bot (`!rust track` bleibt, wie es ist).

## Notizen

- **Was belegt ist und was nicht:** Die offizielle Dokumentation (`https://www.battlemetrics.com/developers/documentation`) ließ sich auch in dieser Arbeit nicht abrufen (HTTP 403 für automatische Abrufe, ein Versuch). Form von `POST /players/match` (Körper `{ data: [{ type: 'identifier', attributes: { type: 'steamID', identifier } }] }`, Antwort mit `relationships.player.data.id`) und der Spielersuche (`GET /players?filter[search]=…&filter[servers]=…`, Stand je Server in `relationships.servers.data[].meta`) stammen aus öffentlichen Client-Bibliotheken bzw. aus der Form, die der Kern für `players/<id>?include=server` schon nutzt. **Nichts davon ist gegen die echte API gelaufen** (kein Token vorhanden, Auftrag: keine Anfrage). Die App ist deshalb so gebaut, dass beide Ausgänge des Abgleichs (Treffer oder kein Zugriff) und eine Suchantwort ohne Stand sauber behandelt werden; siehe „Am echten Token zu prüfen“.
- **Last:** je Eingabe einer SteamID höchstens ein Abgleich, dazu entweder ein Abruf `player(id)` (ein Treffer; bei mehreren je Treffer einer, höchstens 5) oder ein Steam-Abruf und eine Namenssuche; lehnt Battlemetrics die Suche mit `include=server` ab (HTTP 400), folgt einmal dieselbe Suche ohne. Nach gemerkter Sperre entfällt der Abgleich. Tracken eines Kandidaten: eine Anfrage `player(id)`, keine, wenn er in der Online-Liste steht.

## Umsetzung

- 2026-12-11, ohne Rückfrage umgesetzt, im Arbeitsverzeichnis des Branches `claude/desktop-app` (nicht committet).
- **Kern (additiv):** `packages/core/src/battlemetrics/ports.ts`: optionale Methoden `matchSteamId?(steamId)` und `searchPlayers?(name, serverId)` am Port `Battlemetrics`, Typen `BmPlayerMatch`, `BmPlayerFound`. `packages/core/src/battlemetrics/api.ts`: beide Methoden in `BattlemetricsApi`; `request` kann jetzt einen JSON-Körper senden (`POST`), `GET`-Anfragen sehen aus wie bisher (Test). Fehlerbehandlung, Zeitlimit und Limit wie bei den übrigen Aufrufen; weder Token noch SteamID stehen in Fehlertexten. Der Bot ruft die Methoden nicht (Test), seine Nachbildungen des Ports in `test/` bleiben unverändert gültig, weil die Methoden optional sind. Keine Migration.
- **App:** `main/trackerinput.ts` (`classifyInput`: Erkennen der Eingabe), `main/steamname.ts` (`steamProfiles`, `parseSteamProfile`: eigener kleiner Abruf des Profilnamens hinter dem Port `SteamNames`), `main/tracker.ts` (`add`, `pick`, gemerkte SteamIDs, Sperre des Abgleichs), `main/core.ts` (Option `steamNames`), `main/index.ts` (echter Abruf bzw. unechter im Probe-Modus; `probe('state').steamRequests`), `main/fake.ts` (`createFakeBm` um Abgleich und Namenssuche erweitert, `createFakeSteamNames`, `FAKE_STEAM`, `FAKE_BM_NAMESAKE`), `main/bridge.ts` (`rc:tracker-add`, `rc:tracker-pick`), `shared/api.ts` (`TrackerAddResult`, `TrackerLookup`, `TrackerCandidate`, `TrackerMember.steamId`), `preload/index.ts`, `renderer/views/TrackerView.tsx` (Panel „Spieler hinzufügen“ mit Kandidatenliste, Zeile „SteamID (eigene Angabe)“), `renderer/styles.css`.
- **Abweichungen und Festlegungen:**
  - **Eingabe erkennen:** 17 Ziffern mit Anfang 7656119 sind eine SteamID; 1 bis 12 Ziffern eine Battlemetrics-ID; andere reine Ziffernfolgen werden abgelehnt (keine Namenssuche nach Zahlen mit 13 und mehr Stellen). **Ein Name, der nur aus höchstens 12 Ziffern besteht, lässt sich darüber nicht suchen** (er gilt als BM-ID). Die älteren Schreibweisen `STEAM_0:…` und `[U:1:…]` werden mit Hinweis auf die SteamID64 abgelehnt statt als Name gesucht. Steam-Adressen gelten mit und ohne `https://` und `www.`; fremde Adressen (auch `steamcommunity.com.<irgendwas>`) werden abgelehnt.
  - **Der Bereich echter SteamIDs wird nicht geprüft**, nur Länge und Anfang; so bleiben erfundene IDs unterhalb des echten Bereichs für Tests und Probe-Modus gültig (`7656119000…`).
  - **Wann der Abgleich als „nicht möglich“ gilt:** sofort bei HTTP 401/403 (`UNAUTHORIZED`) oder 400/404 (`NOT_FOUND`) auf `players/match`; außerdem nach **drei leeren Antworten in Folge, solange der Token noch nie einen Treffer geliefert hat** (`MATCH_EMPTY_MAX`). Grund: Eine leere Liste kann „Spieler unbekannt“ heißen oder „dieser Token sieht keine Kennungen“; das lässt sich an einer Antwort nicht unterscheiden. Hat der Token einmal einen Treffer geliefert, sperren leere Antworten nicht mehr. Limit (429) und Ausfall sperren nicht. Die Sperre steht nur im Speicher (Token-Wechsel oder Neustart hebt sie auf) und einmal als Zeile im Log (ohne SteamID).
  - **401/403 beim Abgleich gilt nicht als „Token abgelehnt“:** Die App geht zum Ausweichweg über; ist der Token wirklich ungültig, meldet das die Namenssuche direkt danach („Battlemetrics lehnt den Token ab“) und der nächste Minuten-Abruf.
  - **Mehrere Treffer des Abgleichs** werden nie von selbst getrackt, auch wenn Battlemetrics nur zu einem davon einen Namen liefert. Nachgefragt werden höchstens 5 (`MATCH_MAX`).
  - **Eigener Steam-Abruf statt `RustPlusAuth.steamName` des Kerns:** Die Kern-Funktion folgt Weiterleitungen beliebig und unterscheidet „unbekannt“ nicht von „nicht erreichbar“; sie zu ändern träfe den Bot. `steamname.ts` fragt dieselbe Adresse (`?xml=1`), folgt Weiterleitungen von Hand nur auf demselben Host über https und liest höchstens 200 000 Zeichen. Annahme, nicht geprüft: Steam leitet Profile mit eigener Adresse von `/profiles/<id>` auf `/id/<name>` um und nennt den Profilnamen (`<steamID>`) auch bei privaten Profilen.
  - **Der Steam-Name ist fremde Eingabe:** mit `printable` auf eine Zeile und 64 Zeichen gekürzt, bevor er an Battlemetrics und in den Hinweis geht; unter 2 Zeichen wird nicht gesucht.
  - **Kandidaten:** Die Reihenfolge ist die von Battlemetrics. „online“ stammt aus dem letzten Minuten-Abruf der App, wenn der Spieler dort steht, sonst aus der Suchantwort; sagt sie nichts, steht „Status unbekannt“. Die Liste gilt 15 Minuten (`LOOKUP_KEEP_MS`) und bis zur nächsten Suche, zum Token-Wechsel oder Entfernen des Tokens. `pick` nimmt nur IDs aus dieser Liste und trackt über denselben Weg wie „per BM-ID“ (der Kern fragt `player(id)`): Ein Name aus der Suchantwort oder aus der Oberfläche landet nie in `bm_tracked`.
  - **Ablage der SteamID:** `rust_state`, Schlüssel `desktopTrackerSteamIds`, JSON `{ <BM-Spieler-ID>: <SteamID64> }`, höchstens 50 Einträge, beim Lesen geprüft (Unlesbares fällt weg). Keine Migration. Gemerkt wird erst beim Tracken (eine Suche allein merkt nichts); entfernt der Nutzer den Spieler aus allen Gruppen, fällt die SteamID weg. Sie geht über die Brücke an die Oberfläche zurück (`TrackerMember.steamId`): eigene Angabe des Nutzers, kein Geheimnis. Sie ist **ungeprüft**: Über den Ausweichweg wählt der Nutzer den Spieler nach dem Namen; die App kann nicht bestätigen, dass SteamID und Battlemetrics-Spieler dieselbe Person sind (steht als Hinweis an der Zeile).
  - **Schon getrackt:** Wählt der Nutzer per SteamID einen Spieler, der in der Gruppe schon steht, bleibt die Meldung „Schon getrackt: …“, die SteamID wird trotzdem gemerkt.
  - **Mindestabstand:** Suchen (Name, SteamID) teilen sich einen eigenen Abstand von 2 s (`USER_MIN_MS`); eine laufende Suche sperrt die nächste. Eingabe einer BM-ID läuft wie bisher über „Tracken per ID“ (eigener Abstand). Das Tracken eines Kandidaten und des einen direkten Treffers hat keinen Abstand (es folgt unmittelbar auf die Suche), beachtet aber die Pause nach „Limit erreicht“.
  - **Oberfläche:** Das Panel „Spieler hinzufügen“ steht immer oben links; der Knopf „Spieler tracken“ in der Kopfzeile und das alte Formular „BM-Spieler-ID oder Adresse“ entfallen (die Zeile nimmt beides weiter an). Meldungen zur Eingabe stehen im Panel, die Erfolgsmeldung wie bisher oben. Die Kandidatenliste bleibt nach „Tracken“ offen (die Zeile zeigt dann die Gruppe) und lässt sich schließen. `channel` `rc:tracker-track` bleibt für die Online-Liste.
  - **Probe-Modus:** Der gewöhnliche Probe-Token (`probe-…`) darf nicht abgleichen (403), `probe-rcon-…` darf es; vier erfundene SteamIDs (`FAKE_STEAM`), ein Offline-Namensvetter „noxx_tv“.
  - Angepasste Desktop-Tests: Rauchtest (Liste der Aufrufe von `window.rc`; „tracken per ID“ über die neue Zeile). `test/rcp-0041-desktop-tracker.test.ts` und alle Bot-Tests sind unverändert.
- **Tests:** `test/rcp-0046-desktop-tracker-steamid.test.ts` (30 Tests): Eingabe erkennen (alle Formen, Vanity, falsche IDs, fremde Adressen), Steam-Profilname (XML, Weiterleitung nur gleicher Host, Fehler, Zeitlimit, keine Anfrage ohne gültige ID), API des Kerns (Körper und Kopfzeilen des Abgleichs, Fehlercodes ohne Token und SteamID im Text, Suchadresse, Stand je Server, zweite Anfrage nach 400, `GET` unverändert, Bot ruft nichts davon), Hinzufügen per SteamID (ein Treffer, mehrere, Ausweichweg, gemerkte Sperre nach Ablehnung und nach drei leeren Antworten, kein Steam-Name, Steam nicht erreichbar, kein Kandidat, Limit, SteamID nicht im Log und nur am getrackten Spieler in der Datenbank, Neustart, unlesbare Ablage), Namenssuche und Kandidaten (Stand, Obergrenze, Mindestabstand, laufende Suche, Kandidat nicht aus der Liste, Verfall, Token-Wechsel während der Suche, ohne Zuordnung), Brücke, Grenzen im Quelltext, Probe-Daten. Rauchtest `[RCP-0041]` erweitert: BM-Adresse über die neue Zeile, Vanity-Adresse abgelehnt ohne Anfrage, SteamID → Kandidatenliste über den Ausweichweg → Spieler wählen → getrackt mit SteamID-Zeile, fremder Kandidat über die Brücke abgelehnt, zweite Suche ohne erneuten Abgleich, SteamID nicht im Log.
- **Geprüft:** `pnpm format:check && pnpm lint && pnpm typecheck` grün; `pnpm build`, `pnpm --filter @rust-companion/desktop build`; `pnpm test`: 79 Dateien bestanden, 8 übersprungen, 1857 Tests bestanden, 30 übersprungen; mit `RC_TEST_PISCORD_REPO`: 86 Dateien bestanden, 1 übersprungen, 1884 Tests bestanden, 3 übersprungen. Der Rauchtest lief mit (Xvfb, ungepackt). Bildschirmfotos der Ansicht mit Kandidatenliste und mit getracktem Spieler samt SteamID-Zeile angesehen (hell und dunkel). Nicht ausgeführt: `dist:win`/`dist:linux`, Rauchtest der gepackten App, jede Anfrage an das echte Battlemetrics oder Steam.

## Am echten Token zu prüfen

Nichts hiervon ist gelaufen; Patrick prüft es mit seinem Token (Einstellungen → Battlemetrics, dann „Spieler hinzufügen“). Das Log `data/rust-companion.log` nennt beim ersten gescheiterten Abgleich den Fehlercode.

1. **Liefert `POST /players/match` mit einem gewöhnlichen Token Treffer?** Eine SteamID eines Spielers eingeben, der sicher auf dem zugeordneten Server war. Erwartet entweder „Getrackt: …“ (Zugriff vorhanden) oder die Kandidatenliste mit dem Hinweis auf den Steam-Namen (kein Zugriff).
2. **Genauer Fehlercode ohne Zugriff:** Im Log steht `Abgleich per SteamID mit diesem Token nicht möglich (UNAUTHORIZED|NOT_FOUND)` (401/403 bzw. 400/404) oder, nach drei Eingaben, `… liefert mit diesem Token nichts` (leere Liste). Kommt stattdessen „Battlemetrics ist nicht erreichbar“ (z. B. HTTP 405/415/422/5xx), behandelt die App das heute als Ausfall und geht **nicht** zum Ausweichweg über: dann den Code melden, die Zuordnung in `matchSteam` ist eine Zeile.
3. **Form der Antwort von `players/match`:** Stehen die Spieler unter `data[].relationships.player.data.id`? Wenn nicht, findet die App trotz Zugriff nichts (leere Liste, Ausweichweg).
4. **Form der Suchantwort:** Nimmt `GET /players` `filter[search]`, `filter[servers]`, `page[size]=20` und `include=server&fields[server]=name` an, und stehen `online`/`lastSeen` unter `relationships.servers.data[].meta`? Sichtbar daran, ob die Kandidaten „online/offline · zuletzt gesehen …“ zeigen oder „Status unbekannt“. Zeigt jede Suche „Status unbekannt“, kostet sie womöglich zwei Anfragen (erste mit `include` abgelehnt).
5. **Trifft die Suche auch Offline-Spieler des Servers** und ist die Reihenfolge brauchbar (bester Treffer oben)?
6. **Steam:** Kommt für ein Profil mit eigener Adresse und für ein privates Profil ein Name zurück (Annahmen oben)? Funktioniert `fetch` mit `redirect: 'manual'` im Hauptprozess unter Windows wie unter Linux?

## Offen / nicht geprüft

- Alles unter „Am echten Token zu prüfen“. Gegen das echte Battlemetrics und das echte Steam ist nichts gelaufen.
- **Kopplung im Kern:** `packages/core/src/battlemetrics/api.ts` ruft `fetch` weiter ohne `redirect: 'error'` (siehe RCP-0041, offen); das gilt jetzt auch für die `POST`-Anfrage mit der SteamID im Körper.
- Die Tabelle der getrackten Spieler bekommt bei schmaler linker Spalte und einem Offline-Spieler mit Wochenwert einen waagerechten Rollbalken (lange Statusspalte „offline · seit …“); das war vor dieser Spec so und ist nicht angefasst.
- Namen mit Sonderzeichen, die Battlemetrics in der Suche besonders behandelt (Anführungszeichen, Platzhalter), sind nicht ausprobiert; die App schickt den Text URL-kodiert.
- Unter Windows nicht angesehen; `dist:win` und der Rauchtest der gepackten App sind nicht gelaufen.

## Nachtrag 2026-12-11: Name genügt

Rückmeldung von Patrick nach dem ersten Blick: Der Weg über die SteamID sei zu umständlich; im Bot reiche `!rust track .psY`.

- Die Eingabezeile ist auf den Namen ausgerichtet (Platzhalter „Name im Spiel, z. B. .psY“). Wer gerade online ist und als Einziger genau so heißt (Groß-/Kleinschreibung egal), wird sofort getrackt, ohne Anfrage an Battlemetrics. Teiltreffer und mehrdeutige Namen gehen wie bisher in die Auswahl, in der auch Offline-Spieler stehen. Abweichung vom Bot: der Bot trackt auch bei eindeutigem Teiltreffer in der Online-Liste; die App fragt dann nach, weil ihre Suche zusätzlich Offline-Spieler kennt.
- Namenswechsel: Getrackt wird immer die Battlemetrics-Spieler-ID, nicht der Name. Ein getrackter Spieler bleibt nach einer Umbenennung getrackt, und der Wechsel steht im Protokoll (wie im Bot). Die SteamID ist dafür nicht nötig; sie bleibt eine Ergänzung.
- Test: `[Nachtrag] Name eines Online-Spielers …` in `test/rcp-0046-desktop-tracker-steamid.test.ts`.

## Nachtrag 2026-12-11: Steam Web API (RCP-0047)

Im Test mit echtem Token lieferte der Abgleich nichts, und Steam beantwortete die Abfrage der Profilseite mit HTTP 429. RCP-0047 ergänzt deshalb einen eigenen Steam-Web-API-Schlüssel: Mit Schlüssel kommt der Profilname von der Web API statt von der Profilseite, und Adressen `…/id/<Name>` (oben Nicht-Ziel) werden aufgelöst. Ohne Schlüssel gilt diese Spec unverändert, bis auf die Meldungen beim Limit und bei solchen Adressen (Verweis auf den Schlüssel).

## Nachtrag 2026-12-14: entfallen mit RCP-0061

Entfallen mit RCP-0061: das Hinzufügen per SteamID mit eigenem Battlemetrics-Token (Abgleich `players/match`, im Kern samt `matchSteamId` entfernt), die Namenssuche bei Battlemetrics aus der App, die Namensabfrage bei der Steam-Community (`steamname.ts`) und die gemerkten SteamIDs (`desktopTrackerSteamIds`, beim ersten Start gelöscht). Es bleibt die Erkennung der Eingabe (`trackerinput.ts`); „Spieler hinzufügen“ geht an den Companion-Server (RCP-0053). Die Namensabfrage beim Koppeln des Rust+-Accounts ist davon nicht betroffen.
