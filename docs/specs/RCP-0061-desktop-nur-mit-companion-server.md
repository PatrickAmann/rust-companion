---
id: RCP-0061
title: Desktop-App nur noch mit Companion-Server (fester Assistent, ohne eigene Token, Aufräumen des Bestands)
status: done
started: 2026-12-14
type: feature
priority: 1
depends_on: [RCP-0041, RCP-0046, RCP-0047, RCP-0051, RCP-0052, RCP-0053, RCP-0057, RCP-0058, RCP-0059, RCP-0060]
created: 2026-12-14
---

# RCP-0061: Desktop-App nur noch mit Companion-Server

## Nutzer

Patrick (2026-12-14): Die App benutzen nur er und seine Freunde, immer mit seinem Companion-Server. Der Betrieb der App **ohne** Companion-Server als eigene Nutzungsart entfällt. Entschieden (auch in `docs/PLAN.md` als „Geändert 2026-12-14“):

1. **Keine Wegwahl mehr im Einrichtungs-Assistenten.** Fester Ablauf: (1) Rust+-Account koppeln, (2) Adresse des Companion-Servers eintragen und mit Steam anmelden, (3) **nur wenn der Server den Nutzer als Betreiber meldet:** „Piscord“ (Rust+-Account für den Server mit dem Ein-Klick-Angebot aus RCP-0060, Bot-Code, Schalter), (4) Log des Rust-Clients (freiwillig), (5) Zusammenfassung. Ob Betreiber, entscheidet allein der Server (nach der Anmeldung per Steam); die App fragt nicht danach.
2. **Aus der App entfernen:** eigener Battlemetrics-Token samt lokaler Trackerliste und lokalem Abruf (RCP-0041, RCP-0046), eigener Steam-Web-API-Schlüssel (RCP-0047), Namensabfrage bei der Steam-Community für den Tracker (RCP-0046; die Namensabfrage beim Koppeln des Rust+-Accounts bleibt), Geräte-Token von Hand („Erweitert“, RCP-0051) und „Lokale Liste übernehmen“ (RCP-0053).
3. **Die App bleibt benutzbar, wenn der Companion-Server nicht erreichbar ist oder „Kein Zugang“ meldet:** alles, was direkt über Rust+ läuft (Übersicht, Karte, Minimap, Geräte, Kameras, Alarme und Timer, Statistik, Kämpfe, private Marker und private Basen), funktioniert weiter. „Spieler & Tracker“ und die geteilten Daten zeigen ihren letzten Stand mit Alter und Grund bzw. eine klare Erklärung.

## Ziel

Eine App mit genau einem Weg: koppeln, am Companion-Server anmelden, fertig. Kein zweiter Tracker, keine eigenen Token, keine Netzziele zu Battlemetrics und zur Steam Web API in der App; der Bestand älterer Fassungen wird beim ersten Start sauber gelöscht.

## Akzeptanzkriterien

### A. Entfallen in der App

- Eigener Battlemetrics-Token, lokale Trackerliste, lokaler Abruf, lokaler Verlauf, Zuordnung je Server (RCP-0041, RCP-0046) samt Abgleich per SteamID (`players/match`) und Namenssuche bei Battlemetrics.
- Eigener Steam-Web-API-Schlüssel (RCP-0047) und die Namensabfrage bei der Steam-Community für den Tracker (RCP-0046).
- Geräte-Token von Hand (RCP-0051, „Erweitert“) und „Lokale Liste übernehmen“ (RCP-0053).
- Einstellungen: Abschnitte „Battlemetrics“ und „Steam“; Links im Standardbrowser auf `battlemetrics.com/developers` und `steamcommunity.com/dev/apikey`.
- Brücke und Preload: `setCompanion`, `adoptTrackerList`, `dismissTrackerAdopt`, `setBmToken`, `removeBmToken`, `openBmTokens`, `steamKey`, `setSteamKey`, `removeSteamKey`, `openSteamKeys`; Typen `SteamKeyState`, `TrackerAdoptState`; Probe-Auslöser `bm`, `bmHistory`, `steamLimit` und die Zähler `bmRequests`, `steamRequests`, `steamApiRequests`.
- Server und Kern bleiben, soweit der Bot sie nutzt, unverändert (`token add` der Kommandozeile gibt es weiter).

### B. Bestand beim ersten Start

- Die App löscht `rust_state` `desktopBmToken`, `desktopSteamKey`, `desktopTrackerSteamIds` und ein `desktopServerToken` ohne `via: 'steam'` (samt `desktopServerCache`) mit `secure_delete` und geleertem WAL; eine Logzeile mit festem Text, nie ein Wert.
- Die lokale Trackerliste wird ebenfalls gelöscht (siehe Festlegung 1).
- Eine Anmeldung per Steam bleibt samt letztem Stand.

### C. „Spieler & Tracker“

- Nur die Liste des Servers (per Steam, RCP-0053). Ohne Anmeldung: Erklärung („Melde dich am Companion-Server an“, nach Ablehnung „Kein Zugang“) mit den Knöpfen „Zu den Einstellungen“ und „Einrichtung durchgehen“.
- „Spieler hinzufügen“ wie per Steam bisher; Kämpfe („Tracken“, „Zuweisen …“) nutzen nur die Liste des Servers.
- Nicht erreichbar: letzter Stand mit Alter und Grund; der Rest der App läuft weiter.

### D. Assistent

- Fester Ablauf wie oben; „Piscord“ nur, wenn der Server nach der Anmeldung die Rolle Betreiber meldet. Der Zustand `desktopOnboarding.path` entfällt; alte Einträge stören nicht.

## Umsetzung

- **Aufräumen:** `apps/desktop/src/main/retire.ts` (`retireLocalTracker`, `RETIRED_KEYS`), aufgerufen in `index.ts` nach `secureDelete` und vor dem Aufbau der Module; scheitert es, startet die App trotzdem (Logzeile mit Art des Fehlers).
- **Companion-Server:** `companion.ts` kennt nur noch die Anmeldung per Steam (`config()` nimmt nur `via: 'steam'` mit gültiger SteamID; ein Token von Hand gilt als nicht angemeldet). `trackerState(open, viewing)` baut den ganzen Stand (`TrackerState.remote` `null` ohne Anmeldung, neu `refusal`); `set`, `remote`, `mode`, `offered`, `adopt`, `dismissAdopt`, Optionen `local`/`sleep` und `trackerBridge` entfallen. `remove()` bleibt als „Nur in der App entfernen“ (Server dauerhaft weg), in den Einstellungen unter „Erweitert: Server dauerhaft nicht erreichbar“.
- **Brücke:** alle Tracker-Kanäle hängen an `deps.companion`; `rc:tracker-track` nimmt nur eine BM-Spieler-ID, `rc:tracker-untrack` entfernt am Server aus allen Gruppen, `rc:tracker-move` setzt die Gruppe.
- **Kern der App:** `core.ts` ohne `tracker`, `steamKey`, `trackerView` und ohne die Optionen `battlemetrics`, `steamNames`, `steamApi`. Alarm-Zeilen nur aus `companion.alarmLines`; Kämpfe: `trackable` = angemeldet, `tracked` = Liste des Servers.
- **Gelöscht:** `main/steamkey.ts`, `main/steamweb.ts`, `main/steamname.ts`. `main/tracker.ts` enthält nur noch `aggregate` (Wochenrechnung für den Verlauf vom Server), `Offset`, `TrackerEvent`, `KEEP_DAYS`, `HISTORY_WEEKS`. `main/trackerinput.ts` bleibt (Eingabe für „Spieler hinzufügen“ am Server).
- **Kern (`packages/core`):** `Battlemetrics.matchSteamId` und `BmPlayerMatch` entfernt (nur die App nutzte sie); Kommentare in `bm.ts`, `bmhistory.ts`, `battlemetrics/api.ts` berichtigt. `LOCAL_SCOPE`, `onSnapshot`, `bmhistory.ts` bleiben (Bot).
- **Assistent:** `shared/onboarding.ts` (`onboardingSteps(operator)`, ohne Wege), `main/onboarding.ts` (`{v: 2, status}`), `OnboardingWizard.tsx` (lädt `companion()` und `autoServer()`, `serverSetup()` nur angemeldet; Schritt nach Kennung statt Index). Bausteine `Battlemetrics` und `Steam` aus `SettingsView.tsx` entfernt.
- **Oberfläche:** `TrackerView.tsx` (`SignedOut`, `RemoteTracker` ohne Zweig „Token von Hand“, ohne `Adopt`), `SettingsView.tsx`, `App.tsx` (kein Sprung zum Abschnitt „Steam“; Tracker öffnet den Assistenten), Stile `.tbl tr.hassub`, `.tbl tr.sub`, `.wpath*` entfernt.
- **Probe-Modus:** `fake.ts` ohne unechtes Battlemetrics und Steam; der unechte Companion-Server nimmt nur Geräte-Token aus der gestellten Anmeldung an.

## Tests

- Neu `test/rcp-0061-desktop-nur-companion.test.ts`: Aufräumen (samt Datei und WAL ohne Klartext, Log mit festem Text, zweiter Start ohne Wirkung, Anmeldung per Steam bleibt, unlesbarer Zugang), Tracker ohne Anmeldung und nach „Kein Zugang“, Brücke ohne die entfernten Kanäle, App benutzbar bei nicht erreichbarem Server (Geräte, Übersicht, letzter Stand des Trackers), Assistent mit festem Ablauf, keine Netzziele zu Battlemetrics/Steam im Quelltext.
- Rauchtest `[RCP-0061]` (Bestand vor dem Start, Aufräumen, Einstellungen ohne Token, Tracker ohne Anmeldung, fester Assistent, Anmeldung, Ausfall, Geräte über Rust+, „Kein Zugang“) mit Bildschirmfotos; `[RCP-0041]`, `[RCP-0047]`, `[RCP-0051]` entfallen; `[AK Start]`, `[AK Server]`, `[RCP-0048]`, `[RCP-0052]`, `[RCP-0053]`, `[RCP-0057]`, `[RCP-0058]`, `[RCP-0059]` angepasst.
- Gekürzt bzw. umgestellt: RCP-0041 (nur `aggregate` und die Regeln des Verlaufs direkt am Kern `createBmHistory`), RCP-0046 (`classifyInput`, `searchPlayers` des Kerns), RCP-0047 (`parseVanity`), RCP-0051/0052/0053 (App per Steam angemeldet; der Port gegen den echten Server unverändert), RCP-0045, 0048, 0050, 0057, 0058, 0059, 0060.

## Festlegungen (zu bestätigen)

1. **Lokale Trackerliste wird gelöscht**, nicht liegen gelassen: `bm_tracked`, `bm_observed` und `bm_servers` der App (dort gab es nur die lokale Sicht) werden beim ersten Start sicher gelöscht. Grund: Es gibt keine Anzeige und keinen Weg zum Übernehmen mehr; die Zeilen sind Angaben über Dritte (Namen, Spielzeiten) ohne Zweck. Wer seine Liste noch nicht übernommen hat, verliert sie (Patrick hat seine übernommen).
2. **Das Aufräumen läuft bei jedem Start** und tut nur etwas, solange etwas da ist (kein eigener Merker); die Logzeile erscheint nur, wenn etwas gelöscht wurde.
3. **Was als Token von Hand gilt:** jeder gespeicherte Zugang ohne `via: 'steam'`, ohne gültige SteamID oder unlesbar; er geht samt `desktopServerCache`.
4. **„Nur in der App entfernen“ bleibt** (Kanal `rc:companion-remove`), nur angemeldet, unter „Erweitert: Server dauerhaft nicht erreichbar“: für einen Server, der dauerhaft weg ist und bei dem „Abmelden“ deshalb scheitert.
5. **Rolle im Assistenten** aus `GET /api/v1/setup` (wie „Piscord“ in den Einstellungen), erst nach der Anmeldung gefragt; meldet der Server die Rolle nicht mehr, während der Schritt offen ist, geht es beim Rust-Client weiter. Der Assistent beginnt immer bei „Rust+-Account“.
6. **Ältere Einträge** `desktopOnboarding.path` und `desktopTrackerRemote.adoptDismissed` werden nur nicht mehr gelesen (keine Geheimnisse, nicht gelöscht); `desktopOnboarding` schreibt ab jetzt `{v: 2, status}`.
7. **Port `companion-api.ts` bleibt unverändert** (Aufrufe ohne `relay` gibt es dort weiter, weil der Server sie für Token der Kommandozeile anbietet); die App ruft sie nicht mehr.
8. **`Battlemetrics.matchSteamId` im Kern entfernt** (nur die App nutzte es); `searchPlayers` bleibt (Kandidaten des Companion-Servers).
9. **„Tracken“ aus der Online-Liste** (`rc:tracker-track`) nimmt nur noch eine BM-Spieler-ID; Namen, Adressen und SteamIDs gehen nur über „Spieler hinzufügen“.
10. **Benachrichtigung „Getrackter Spieler kommt online oder geht offline“** bleibt und gilt für die Liste des Servers.

## Offen / nicht geprüft

- Nicht am echten Windows-Rechner angesehen; Bildschirmfotos nur aus dem Rauchtest unter Xvfb.
- Das Aufräumen ist an erfundenen Beständen geprüft, nicht an einem echten Datenordner einer älteren Fassung.
