---
id: RCP-0002
title: Rust+-Account per DM koppeln
status: done
type: feature
priority: 1
depends_on: [RCP-0001]
created: 2026-12-06
started: 2026-12-06
finished: 2026-12-07
---

# RCP-0002: Rust+-Account per DM koppeln

## Nutzer

Erst mit Rust-companion weitermachen.

2026-12-06 (Rückfragen): Kopplung per DM an den Bot: `!rust link` in einem Bot-Kanal → Bot schickt per DM den Login-Link → Nutzer fügt die app.playrust.com-Adresse in die DM ein.

## Akzeptanzkriterien

- Schreibt ein Mitglied `!rust link` in einem Kanal, den der Bot sieht, schickt der Bot ihm eine Direktnachricht mit dem Facepunch-Login-Link und einer kurzen Anleitung und bestätigt im Kanal nur „Link per DM geschickt“.
- Fügt das Mitglied danach die Adresse von `app.playrust.com` mit `#code=…` (oder nur den Code) in die DM ein, koppelt der Bot den Rust+-Account mit diesem Piscord-Mitglied und antwortet mit Steam-Name, SteamID und Ablaufdatum der Kopplung.
- Ein ungültiger, abgelaufener oder schon benutzter Code führt zu einer verständlichen Fehlermeldung in der DM; nichts wird gespeichert.
- Nach erfolgreicher Kopplung empfängt der Bot die Rust+-Pushes dieses Accounts (z. B. das nächste Server-Pairing); die Rust+-App auf dem Handy des Mitglieds bekommt sie weiterhin.
- Koppelt ein Mitglied erneut, ersetzt die neue Kopplung die alte (Erneuerung).
- Ein Steam-Account gehört höchstens zu einem Piscord-Mitglied; versucht ein anderes Mitglied ihn zu koppeln, lehnt der Bot mit Hinweis ab.
- `!rust unlink` entfernt die eigene Kopplung, meldet den Push-Empfang bei Facepunch ab und bestätigt das.
- `!rust accounts` zeigt die gekoppelten Mitglieder mit Steam-Name und Ablaufdatum, ohne Geheimnisse.
- Drei Tage vor Ablauf erinnert der Bot das Mitglied per DM mit neuem Login-Link; nach Ablauf gilt die Kopplung als inaktiv und das Mitglied bekommt eine DM.
- Rust+-Token und Push-Zugangsdaten stehen nur im Datenordner, nie in Chat-Nachrichten oder im Log.
- Kopplungen bleiben über Neustarts erhalten; nach einem Neustart empfängt der Bot die Pushes aller aktiven Kopplungen wieder.

## Nicht-Ziele

- Login-Fenster im Piscord-Desktop-Client (eigene Piscord-Spec, später).
- Server- und Geräte-Pairing (RCP-0003).
- Battlemetrics- und Steam-API-Schlüssel.

## Notizen

- Login ohne Browser-Erweiterung, im Spike geprüft (`spikes/rustplus/README.md`): `companion-rust.facepunch.com/login-direct?returnUrl=<Pfad auf app.playrust.com>` → Steam → Rücksprung mit `#code=…` → `POST /login/exchange { code }` liefert SteamID und Token (14 Tage). Facepunch erlaubt als Rücksprung nur `app.playrust.com`, dort jeden Pfad; der Spike nutzt eine statische Datei, damit die Web-App den Code nicht selbst einlöst.
- Push: Firebase/GCM als Rust+-Android-App (`@liamcottle/push-receiver`), Expo-Token, `POST /api/push/register` (PushKind 3); Abmelden laut Web-App über `/api/push/unregister`.
- Der Spike lief als Proof of Concept; der Code wird nicht übernommen, nur das Wissen.

## Schnittstelle RCP-0002-account

**Chat (`src/chat.ts`, erweitert)**

- `ChatMessage` bekommt `dm: boolean` (Nachricht in einer Direktnachricht an den Bot).
- `ChatPort` bekommt `openDm(fingerprint: string): Promise<number>` (Kanal-ID der DM, legt sie bei Bedarf an) und `memberName(fingerprint: string): string | undefined` (aktueller Piscord-Nickname). `PiscordChat` setzt beides mit `dm.open` bzw. den Mitgliedern aus Welcome/`member.updated` um.

**Rust+-Ports (`src/rustplus/ports.ts`; echte Umsetzung in `src/rustplus/facepunch.ts`, im Test Fakes)**

- `RustPlusAuth`:
  - `loginUrl(): string` – Facepunch-Login mit Rücksprung auf eine statische Datei von `app.playrust.com` (wie im Spike).
  - `exchange(input: string): Promise<{ steamId: string; token: string; expiresAt: number }>` – `input` ist eine Adresse mit `#code=`/`?code=` oder der Code selbst; Fehler als `RustPlusError` mit `code: 'CODE_INVALID' | 'UNAVAILABLE'`.
  - `steamName(steamId: string): Promise<string | null>` – Steam-Anzeigename (öffentliche Profil-XML, ohne Key).
- `RustPlusPush`:
  - `register(token: string): Promise<PushCredentials>` – Push-Empfänger anlegen (FCM/Expo) und bei Facepunch registrieren; `PushCredentials` ist ein JSON-serialisierbares Objekt. Bleibt die Registrierung hängen, wird sie nach spätestens 60 s mit `RustPlusError('UNAVAILABLE')` abgebrochen. Die drei Registrierungsschritte bei Google (Firebase-Installation, GCM-Check-in, `c2dm/register3`) setzt das Projekt selbst mit `fetch` und Abbruch um (Entscheidung Patrick, 2026-12-07); nach einem Abbruch läuft nichts im Hintergrund weiter. Nur der Empfang (MCS-Verbindung) nutzt weiter `@liamcottle/push-receiver`.
  - `unregister(token: string, creds: PushCredentials): Promise<void>` – bei Facepunch abmelden.
  - `listen(creds: PushCredentials, opts: { persistentIds: string[] }, onPush: (p: PushNotification) => void): Promise<{ stop(): Promise<void> }>` mit `PushNotification = { id: string; channel: string; title: string; message: string; body: Record<string, unknown> }` (`id` = Push-ID von Google; Rohdaten für RCP-0003/RCP-0005). `listen` kehrt sofort zurück und verbindet im Hintergrund (die Verbindung zu Google kann lange dauern); nach `stop()` wird nichts mehr empfangen. `persistentIds` sind die schon zugestellten IDs, damit Google sie nach einem Neustart nicht erneut zustellt.

**App (`src/app.ts`)**

- `createApp` bekommt zusätzlich `db` (aus `openDb`), `auth: RustPlusAuth`, `push: RustPlusPush` und liefert zusätzlich `tick(): Promise<void>` (Prüfung der Abläufe; `main.ts` ruft sie alle 10 min auf).
- Tabelle `accounts`: je gekoppeltem Steam-Account Piscord-Fingerprint (eindeutig), SteamID (eindeutig), Steam-Name, Token, Ablauf, Push-Zugangsdaten, Status aktiv/abgelaufen, Erinnerung verschickt.
- Befehle (wie `!rust status`: am Nachrichtenanfang, Groß/Klein und Rand-Leerzeichen egal, Zusatztext danach erlaubt):
  - `!rust link` in einem Kanal → DM an den Absender mit `loginUrl()` und Anleitung; im Kanal Antwort mit „Link per DM geschickt“. In einer DM → Link direkt dort.
  - In einer DM: Nachricht mit `code=` oder nur ein Code (`[A-Za-z0-9_-]{20,}`) → `exchange`; Erfolg → DM-Antwort mit Steam-Name, SteamID und „gültig bis <TT.MM.JJJJ>“; `CODE_INVALID` → Antwort mit „ungültig“; `UNAVAILABLE` → Antwort mit „nicht erreichbar“; in beiden Fehlerfällen wird nichts gespeichert. Gehört die SteamID schon einem anderen Mitglied → Antwort mit „bereits“, nichts gespeichert, kein `register`. Gleiches Mitglied → alte Kopplung (inkl. Push) wird ersetzt.
  - `!rust unlink` → `unregister` und Löschen der eigenen Kopplung, Antwort mit „entfernt“; ohne Kopplung Antwort mit „nicht gekoppelt“.
  - `!rust accounts` → eine Zeile je Kopplung: Piscord-Name, Steam-Name, „gültig bis <TT.MM.JJJJ>“ bzw. „abgelaufen“; keine Kopplung → „keine“.
- `stop()`: nimmt keine neuen Befehle mehr an und wartet laufende Kopplungen höchstens 5 s ab, bevor die Datenbank geschlossen wird.
- `tick()`: läuft eine aktive Kopplung in ≤ 3 Tagen ab und wurde noch nicht erinnert → DM mit `loginUrl()` und Ablaufdatum (einmal); ist sie abgelaufen → Status abgelaufen, `listen` gestoppt, DM mit „abgelaufen“ (einmal).
- Beim Start: `listen` für jede aktive, noch nicht abgelaufene Kopplung (mit ihren gespeicherten Push-IDs), danach sofort einmal `tick()`. Die App speichert je Kopplung die IDs der letzten 200 empfangenen Pushes. Ein hängender oder langsamer Port (`exchange`, `register`, `unregister`, `steamName`, `listen`, `stop`) blockiert keine Befehle anderer Mitglieder und keine Befehle ohne Port-Aufruf (z. B. `!rust accounts`, `!rust status`); die Befehle eines Mitglieds laufen in ihrer Reihenfolge; `tick()` läuft in derselben Reihenfolge wie die Befehle. Ein Code, der nicht `[A-Za-z0-9_-]{20,}` entspricht, wird ohne Facepunch-Aufruf mit „ungültig“ beantwortet. Log-Zeilen `rustplus: …` ohne Token, Code oder Push-Zugangsdaten.

**Tests**

- Einheit mit Fake-`ChatPort`, Fake-`RustPlusAuth`, Fake-`RustPlusPush`, steuerbarer Uhr und echter SQLite-Datenbank in einem Temp-Ordner.
- `facepunch.ts`: nur reine Teile testbar ohne Netz (Code aus Adresse lesen, Token-Ablauf lesen); der echte Weg wird nach dem Merge live mit Patricks Account geprüft.

## Umsetzung

**2026-12-07 – blockiert in Schritt 5 (Review nach der Fix-Runde)**

- Einheit `RCP-0002-account`, Branch `worktree-agent-aad1391066ff29487` (HEAD `3aa47bc`, Worktree `.claude/worktrees/agent-aad1391066ff29487`); Tester-HEAD `3ae4ac1`. Tests (gemessen): 63/64, typecheck/lint/format Exit 0.
- Review 1 (opus): REQUEST_CHANGES – must-fix: hängende Aufrufe von `@liamcottle/push-receiver` (unbegrenzte Wiederholung) blockierten die Befehls-Warteschlange; should-fix: Push-IDs, Wettlauf `tick`, abgelaufene Kopplungen beim Start, `exchange` enger als der Spike; nits. Schnittstelle präzisiert (`8ee9436`), eine Fix-Runde.
- Review 2 (opus): REQUEST_CHANGES. Behoben: `listen` blockiert nicht mehr, Push-IDs (Spalte `push_ids`, letzte 200), `tick` in der Warteschlange, Start nur mit gültigen Kopplungen + sofort `tick`, SteamID/`exp` robust, alle nits. Offen:
  - must-fix 1: `exchange`, `register`, `steamName`, `unregister` und `handle.stop()` laufen weiter in der globalen Warteschlange (nur auf 60 s begrenzt) → ein hängender Aufruf blockiert alle Befehle aller Mitglieder bis zu 60 s; Test `[AK hängender Port] hängendes register blockiert andere Befehle` rot (Test korrekt). Vorschlag: Netzphasen je Mitglied in einer eigenen Kette, globale Warteschlange nur für synchrone DB-Phasen und `tick`; Besitzer der SteamID in der DB-Phase neu prüfen; Test auch für hängendes `unregister`/`exchange`.
  - should-fix 2 (Entscheidung nötig): Ein nach 60 s abgebrochenes `AndroidFCM.register` läuft in der Bibliothek als Endlosschleife (alle 15 s, `console.error` ohne Zeitstempel) bis zum Prozessende; ähnlich `stop()` während `checkIn`. Optionen: die drei FCM-Schritte selbst mit `fetch` + `AbortSignal` umsetzen, oder das Leck dokumentiert hinnehmen.
  - nit 3: `stop()` wartet laufende Kopplungen nicht ab, `main` schließt danach die Datenbank (verwaiste Push-Registrierung möglich).

**2026-12-07 – fortgesetzt** (Patrick: „Selbst bauen“ für die Google-Registrierung). Schnittstelle ergänzt: eigene FCM-Registrierung mit Abbruch, keine Blockade durch Port-Aufrufe, Reihenfolge je Mitglied, `stop()` wartet laufende Kopplungen ab.

**2026-12-07 – abgeschlossen**

- Fix-Runde 2: Kette je Mitglied für Befehle mit Netzaufrufen, globale Warteschlange nur für synchrone DB-Phasen und `tick`; eigene FCM-Registrierung (`src/rustplus/fcm.ts`: Firebase-Installation, GCM-Check-in mit von Hand kodiertem Protobuf, `c2dm/register3`) mit gemeinsamer 60-s-Grenze und Abbruch, `@liamcottle/push-receiver` nur noch für den Empfang; `stop()` wartet laufende Kopplungen höchstens 5 s ab. Tester: `test/rcp-0002-account-concurrency.test.ts` (8); Gegenprobe gegen `3aa47bc`: 5 rot, 3 schon grün (Reihenfolge, SteamID-Gleichzeitigkeit, stop bei hängender Kopplung).
- Review 3 (opus): APPROVE.
- **Auslegung (Orchestrator, Patrick bitte bestätigen):** `!rust accounts` und `!rust status` lesen nur und laufen außerhalb der Kette des Mitglieds – sie werden auch während einer laufenden Kopplung desselben Mitglieds sofort beantwortet und können deren Antwort überholen (Spec-Sätze „blockiert keine Befehle ohne Port-Aufruf“ vs. „Befehle eines Mitglieds in ihrer Reihenfolge“). `!rust link` bleibt in der Kette.
- Auf `ship/RCP-0002`: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` Exit 0; `RC_TEST_PISCORD_REPO=/home/debian/projects/private/piscord pnpm test` → 80/80.
- Offen (nits aus Review 3): `!rust link` außerhalb der Kette führen (wartet sonst hinter hängendem `exchange` desselben Mitglieds); `res.text()` in `facepunch.ts:96` in den try-Block (Abbruch sonst als `DOMException`); `global()` in `app.ts:71` umbenennen; `void unregister(row)` im SteamID-Konflikt abwarten. Echter Google/Facepunch-Weg: Live-Test ausstehend.

