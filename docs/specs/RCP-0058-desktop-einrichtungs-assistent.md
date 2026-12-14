---
id: RCP-0058
title: Desktop-App, Einrichtungs-Assistent je Nutzungsart
status: done
started: 2026-12-14
type: feature
priority: 2
depends_on: [RCP-0029, RCP-0037, RCP-0041, RCP-0047, RCP-0048, RCP-0052, RCP-0057]
created: 2026-12-14
---

# RCP-0058: Desktop-App, Einrichtungs-Assistent

## Nutzer

Patrick (2026-12-14): Neue Nutzer sollen je nach Nutzungsart durch die nötigen Einstellungen geführt werden. Entschieden sind die drei Wege, die Schritte je Weg und wann der Assistent erscheint (unten, und in `docs/PLAN.md` als „Geändert 2026-12-14“).

Stand vorher: Nach dem ersten Start zeigt die App die Ansicht „Server“ mit „Mit Steam anmelden“. Companion-Server, Server einrichten, Battlemetrics-Token, Steam-Schlüssel und „Log des Rust-Clients lesen“ stehen verstreut in den Einstellungen; wer welche braucht, sagt die App nicht.

## Ziel

Ein Assistent im Hauptfenster, der nach der Wahl der Nutzungsart nur die dafür nötigen Einstellungen der Reihe nach zeigt. Er ist nur Führung: Er nutzt dieselben Bausteine und Brücken-Aufrufe wie die Einstellungen und richtet nichts selbst ein.

## Akzeptanzkriterien

### A. Wege

- Am Anfang drei Wege zur Wahl:
  - **„Nur für mich“**: ohne Companion-Server.
  - **„Mit meinem Team“**: mit Companion-Server; Adresse und Beitrittscode kommen vom Betreiber.
  - **„Ich betreibe den Server“**: wie „Mit meinem Team“, danach „Server einrichten“ (RCP-0057: Rust+-Account für den Server koppeln, aktiver Server). Der Schritt sagt, dass das nur für die Anzeige in Piscord nötig ist und dass der Betreiber die Rolle auf dem Host bekommt (`user operator <SteamID>` bzw. `RC_API_OPERATORS`). Ist man kein Betreiber, erklärt der Schritt das und lässt sich überspringen.

### B. Schritte

| Schritt | Nur für mich | Mit meinem Team | Betreiber |
|---|---|---|---|
| Rust+-Account koppeln (eigene Kopplung der App, RCP-0029), mit Hinweis „Esc → Rust+ → Pair with Server“, solange kein Server da ist | ja | ja | ja |
| Companion-Server: Adresse, „Mit Steam anmelden“, Beitrittscode beim ersten Mal (RCP-0052), kurzer Hinweis, was an den Server geht | – | ja | ja |
| Server einrichten (RCP-0057) | – | – | ja |
| Eigene Token für den Tracker: Battlemetrics-Token (RCP-0041), Steam-Web-API-Schlüssel (RCP-0047) | ja | – | – |
| „Log des Rust-Clients lesen“ (RCP-0037/0048: Hauptschalter, Erkennung, Kämpfe auswerten, Ordnerwahl); Standard bleibt aus, nur angeboten | ja | ja | ja |
| Zusammenfassung: was eingerichtet ist, was übersprungen wurde | ja | ja | ja |

- Nicht im Assistenten: Teamchat-Befehle, Minimap, Updates.
- Jeder Schritt zeigt seinen Stand aus dem echten Zustand („gekoppelt als …“, „angemeldet als …“, „Betreiber, aktiver Rust-Server …“); ein erledigter Schritt ist als erledigt markiert. Jeder Schritt ist überspringbar, der ganze Assistent mit „Später“ abbrechbar.

### C. Anzeige

- Von selbst nur, solange keine Rust+-Kopplung besteht und der Assistent weder beendet („Fertig“) noch übersprungen („Später“) wurde.
- Jederzeit neu startbar über „Einrichtung erneut durchgehen“ in den Einstellungen; beim erneuten Durchgehen wird nichts zurückgesetzt (gewählter Weg vorgewählt, Erledigtes als erledigt).
- Kein neues Fenster: eine Überlagerung im Hauptfenster (Regeln für Fenster RCP-0034).

### D. Grenzen

- Keine zweite Logik im Hauptprozess, keine neuen Netzziele. Was der Assistent zeigt, sind die Bausteine der Einstellungen (herausgelöst bzw. exportiert, nicht kopiert).
- Zustand (gewählter Weg, beendet/übersprungen) in `rust_state` unter einem Schlüssel `desktop…` über `main/settings.ts`, keine Migration. Über die Brücke gehen keine Geheimnisse; Eingabefelder für Token, Schlüssel und Beitrittscode sind dieselben wie in den Einstellungen.
- Probe-Modus und Rauchtest durchlaufen den Assistenten ganz; die übrigen Tests werden nicht gestört.

## Nicht-Ziele

- Kein Assistent für Teamchat-Befehle, Minimap, Benachrichtigungen, Updates.
- Kein Zurücksetzen von Einstellungen und kein „Alle Daten löschen“ (offen seit RCP-0045).
- Keine Einrichtung des Companion-Servers auf dem Host (Rolle Betreiber, Beitrittscode, Reverse-Proxy): der Assistent nennt nur die Befehle.
- Kein Geräte-Token von Hand im Assistenten (bleibt unter Einstellungen „Companion-Server“ → „Erweitert“).

## Umsetzung

**Zustand (`apps/desktop/src/main/onboarding.ts`, `createOnboarding`):** Schlüssel `desktopOnboarding` in `rust_state` über den `Store` aus `main/settings.ts`, Inhalt genau `{ v: 1, path: 'solo'|'team'|'operator'|null, status: 'open'|'finished'|'skipped' }`. `state()` liefert `OnboardingState` (`path`, `status`, `auto`), `set(patch)` übernimmt nur einen bekannten Weg und `finished`/`skipped` (alles andere wird verworfen, ein kaputter Eintrag gilt als erster Start), `reset()` nur für den Probe-Modus. Das Modul hat weder Netz noch Log und kennt nur seinen Schlüssel (Test am Quelltext). `auto` = `status === 'open'` und keine Kopplung (`desktop.state().account`, auch eine abgelaufene gilt als Kopplung).

**Gemeinsame Regeln (`apps/desktop/src/shared/onboarding.ts`, ohne Importe):** `onboardingSteps(path)` (Schrittfolge je Weg, Tabelle oben), `onboardingAuto`, `nextOnboardingStatus` (ein beendeter Assistent bleibt beendet), Bezeichnungen der Wege und Schritte.

**Brücke:** `window.rc.onboarding()` (`rc:onboarding`) und `window.rc.setOnboarding(patch)` (`rc:onboarding-set`), beide nur aus dem Hauptfenster (sonst „Aufruf nicht erlaubt“). Probe-Auslöser `window.rc.probe('onboarding', 'reset')` (zurück auf „offen, ohne Weg“; ohne Argument nur der Stand).

**Oberfläche:**

- `renderer/views/OnboardingWizard.tsx`: Überlagerung `.wlayer` unter der Titelleiste über Navigation und Inhalt (`data-testid="onboarding"`, `data-step`, `data-path`), Schrittleiste, Stand des Schritts (`onboarding-step-status`), „Zurück“, „Weiter“ bzw. „Überspringen“ (je nachdem, ob der Schritt erledigt ist), „Später“, in der Zusammenfassung „Fertig“. Der Assistent hat keine eigenen Eingabefelder und ruft außer seinem Zustand nur lesende Kanäle (`companion`, `serverSetup`, `tracker`, `steamKey`, `autoServer`) für den Stand der Schritte (Test am Quelltext). Er lädt nur, was der Weg braucht; `serverSetup()` nur auf dem Weg „Betreiber“, weil es den Hauptprozess den Server fragen lässt (höchstens alle 30 s, wie in den Einstellungen).
- Bausteine aus `renderer/views/SettingsView.tsx`, dort exportiert und in beiden benutzt: `RustAccount` (neu herausgelöst aus dem Abschnitt „Rust+-Account“; `compact` ohne „Entfernen“), `Companion` (`compact` ohne Geräte, Team, geteilte Basen und „Erweitert“), `ServerSetup`, `Battlemetrics`, `Steam`, `RustClient` unverändert. Die Knöpfe zum Koppeln im Abschnitt „Rust+-Account“ tragen jetzt `data-testid="account-link"`.
- `renderer/App.tsx`: fragt beim Start einmal `onboarding()` und öffnet den Assistenten bei `auto`; „Einrichtung erneut durchgehen“ (`data-testid="onboarding-restart"`) im Kopf der Einstellungen öffnet ihn mit dem gemerkten Weg. Die Wahl des Wegs wird sofort gespeichert.
- Erledigt heißt je Schritt: Kopplung besteht und ist nicht abgelaufen; per Steam am Companion-Server angemeldet und nicht mit einem anderen Steam-Account; Betreiber mit mindestens einem gültig gekoppelten Account am Server und einem aktiven Rust-Server; Battlemetrics-Token oder Steam-Schlüssel hinterlegt; Hauptschalter „Log des Rust-Clients lesen“ an. Nicht erledigte Schritte stehen in der Zusammenfassung als „übersprungen“.

**Tests:** Die übrigen Desktop-Tests starten ohne Kopplung und erwarten die Ansicht „Server“ ohne Überlagerung. Der Testhelfer `test/helpers/desktop.ts` setzt deshalb immer `RC_DESKTOP_NO_ONBOARDING=1` (wie `RC_DESKTOP_NO_UPDATE_CHECK`), außer mit `launchDesktop({ onboarding: true })`. Die Variable unterdrückt nur das Erscheinen von selbst (gepackt wie ungepackt, damit auch der Rauchtest der gepackten App ungestört bleibt); von Hand bleibt der Assistent startbar. So ändert sich an den bestehenden Tests nichts außer der Liste der Brücken-Aufrufe in `[AK Start]`.

- `test/rcp-0058-desktop-einrichtung.test.ts`: Schrittfolge je Weg, Anzeige von selbst, Zustand und Neustart, „Später“ nach „Fertig“, Verwerfen unbekannter Eingaben, Brücke nur im Hauptfenster, Quelltext (keine eigenen Eingabefelder, nur lesende Kanäle, Modul ohne Netz und Log).
- Rauchtest `[RCP-0058]` (Probe-Modus): erscheint beim ersten Start ohne Kopplung; Weg „Ich betreibe den Server“ ganz (Koppeln im Probe-Fenster, Companion-Server mit Beitrittscode, Server einrichten, kurz als Nicht-Betreiber, Rust-Client übersprungen, Zusammenfassung, „Fertig“), „Einrichtung erneut durchgehen“ (Weg vorgewählt, Erledigtes erledigt, „Später“ lässt „beendet“ stehen), Beitrittscode weder im Log noch in `rust_state`; zweiter Datenordner: Weg „Nur für mich“ bis zu den Token, „Später“, nach dem Neustart kein Assistent. Bildschirmfotos `einrichtung-weg`, `-koppeln`, `-companion`, `-server`, `-nicht-betreiber`, `-client`, `-zusammenfassung`, `-einstellungen`, `-tracker` (hell und dunkel).

**Festlegungen (zu bestätigen):**

1. Von selbst erscheint der Assistent höchstens einmal je Start der App (beim Start gefragt). Koppelt man im Assistenten, bleibt er offen, bis man ihn schließt; wird eine Kopplung später entfernt und der Assistent war nie beendet oder übersprungen, erscheint er beim nächsten Start wieder.
2. „Später“ bei einem erneuten Durchgang lässt einen schon beendeten Assistenten „beendet“ (nichts wird zurückgesetzt); einen Weg zurück auf „offen“ gibt es nur über die Probe.
3. Eine abgelaufene Kopplung gilt als Kopplung (der Assistent erscheint nicht von selbst; die Ansicht „Server“ bietet „Neu koppeln“ an).
4. `RC_DESKTOP_NO_ONBOARDING=1` wirkt gepackt wie ungepackt (wie `RC_DESKTOP_NO_UPDATE_CHECK`) und unterdrückt nur das Erscheinen von selbst.
5. Im Assistenten kompakte Fassungen: „Rust+-Account“ ohne „Entfernen“, „Companion-Server“ ohne Geräte, Team, geteilte Basen und Geräte-Token von Hand.
6. „Erledigt“ je Schritt wie oben; „Tracker“ ist erledigt, sobald einer der beiden Token hinterlegt ist, „Rust-Client“, sobald der Hauptschalter an ist (auch mit beiden Zwecken aus, dann mit Hinweis im Stand).
7. Der Knopf „Einrichtung erneut durchgehen“ steht im Kopf der Einstellungen (nicht als eigener Abschnitt).

## Offen / nicht geprüft

- Der echte Steam-/Facepunch-Weg im Assistenten ist derselbe wie in Ansicht „Server“ und Einstellungen und wie dort nicht automatisiert testbar.
- Nicht am echten Windows-Rechner angesehen; Bildschirmfotos nur aus dem Rauchtest unter Xvfb.

## Nachtrag 2026-12-14: geändert mit RCP-0061

Entfallen mit RCP-0061: die Wahl des Wegs („Nur für mich“, „Mit meinem Team“, „Ich betreibe den Server“), der Schritt „Tracker“ mit eigenen Token (Bausteine `Battlemetrics`, `Steam`) und das Feld `path` im Zustand. Fester Ablauf: Rust+-Account, Companion-Server, „Piscord“ nur, wenn der Server dich nach der Anmeldung als Betreiber meldet, Rust-Client, Zusammenfassung (`onboardingSteps(operator)`). Gespeichert wird `{v: 2, status}`; ein `path` älterer Einträge wird ignoriert.
