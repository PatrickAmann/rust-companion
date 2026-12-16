---
id: RCP-0070
title: Desktop-App, „Jetzt suchen“ für neue Versionen
status: done
started: 2026-12-16
finished: 2026-12-16
type: feature
priority: 2
depends_on: [RCP-0038, RCP-0062]
created: 2026-12-16
---

# RCP-0070: Desktop-App, „Jetzt suchen“ für neue Versionen

## Anlass

Die App sucht höchstens einmal in 24 h nach einer neuen Version (RCP-0038), auch über Neustarts. Nach dem Release 0.7.1 am 2026-12-16 zeigte die laufende 0.7.0 deshalb keinen Hinweis: Sie hatte am Vorabend zuletzt gesucht. Wer weiß, dass es ein Release gibt, kann die Suche nicht anstoßen.

## Nutzer

Patrick (2026-12-16): ein Knopf für die Suche von Hand.

## Akzeptanzkriterien

- **AK Sofort:** In den Einstellungen unter dem Schalter „Nach neuer Version suchen“ steht „Jetzt suchen“. Ein Klick fragt sofort, unabhängig von der Frist von 24 h. Danach steht das Ergebnis daneben: „Version X ist verfügbar.“ (der Hinweis mit „Jetzt aktualisieren“ erscheint wie bisher) oder „Du hast die neueste Version (X).“.
- **AK Grenze:** Von Hand höchstens eine Suche je Minute (auch gleich nach einer Suche des Takts) und nie zwei zugleich; sonst ein fester Text ohne Anfrage. Die Suche von Hand zählt für die Frist des Takts.
- **AK Ausgeblendet:** Eine mit „Für diese Version nicht mehr anzeigen“ ausgeblendete Version erscheint nach einer gelungenen Suche von Hand wieder.
- **AK Fehler:** Scheitert die Anfrage, steht ein fester Text da und eine gekürzte Zeile im Log; Stand und Ausblenden bleiben.
- **AK Aus:** Mit ausgeschaltetem Schalter ist der Knopf gesperrt, ohne Quelle (ungepackt ohne `RC_DESKTOP_UPDATE_CHECK=1`) antwortet er mit einem festen Text. In beiden Fällen keine Anfrage.
- **AK Brücke:** Kanal `rc:update-check`, nur Hauptfenster, ohne Argumente; Adresse und Auswertung bleiben allein im Hauptprozess.

## Nicht-Ziele

- Ein anderes Netzziel oder andere Daten als in RCP-0038 (weiter anonym `api.github.com/repos/<repo>/releases/latest`).
- Die Frist des Takts ändern oder beim Start immer suchen.
- Herunterladen ohne Klick auf „Jetzt aktualisieren“.

## Umsetzung

- `apps/desktop/src/main/update.ts`: `check()` neben `tick()`, beide über `ask()`; `MANUAL_EVERY_MS` (60 s).
- `main/bridge.ts`, `preload/index.ts`, `shared/api.ts`: `checkUpdate` / `rc:update-check`.
- `renderer/views/SettingsView.tsx` (`Update`): Knopf `update-check`, Ergebnis `update-check-result`; der Hinweis am Schalter nennt die Suche von Hand.
- Tests `test/rcp-0070-desktop-update-suchen.test.ts`.

## Festlegungen

- Der Hinweis in RCP-0038 „höchstens eine Anfrage in 24 h“ gilt damit nur noch für die Suche von selbst.
- GitHub erlaubt ohne Konto 60 Anfragen je Stunde und Adresse; eine je Minute bleibt darunter.
