---
id: RCP-0069
title: Kopplung schont Facepunch, Sperre nach Ablehnung und Gerät wiederverwenden
status: done
started: 2026-12-16
finished: 2026-12-16
type: fix
priority: 1
depends_on: [RCP-0002, RCP-0029, RCP-0057]
created: 2026-12-16
---

# RCP-0069: Kopplung schont Facepunch

## Anlass

Am 2026-12-14 lehnte Facepunch frisch ausgestellte Token eines Accounts mit HTTP 403 ab (Relay, Verlauf, Abmeldung). In den 45 Minuten danach wurde derselbe Steam-Account fünfmal neu registriert (dreimal in der Desktop-App, zweimal am Companion-Server). Am 2026-12-15 antwortete `api/push/register` zweimal mit **HTTP 423**; auch die offizielle Rust+-App konnte die Push-Benachrichtigungen nicht aktivieren. Am 2026-12-16 ließ sich die Handy-App wieder koppeln; ein einzelner Kopplungsversuch der Desktop-App danach endete erneut mit 423, und die Handy-App war wieder „entkoppelt“. Was Facepunch mit 423 meint und welche Grenze gilt, ist nicht bekannt. Vermutung, nicht belegt: Facepunch duldet je Steam-Account nur noch eine Anmeldung (siehe „Offene Fragen“ in `docs/PLAN.md`).

Zwei Dinge an unserem Ablauf machen es schlimmer:

1. Jede Kopplung und jedes Erneuern legt ein neues Gerät bei Google (FCM), Expo und Facepunch an, auch wenn der Account schon eines hat, und auch dann, wenn Facepunch am Ende ablehnt.
2. Nach einer Ablehnung sagt die App „Bitte noch einmal koppeln“ und nimmt sofort den nächsten Versuch an.

## Nutzer

Patrick (2026-12-16): Spec anlegen und umsetzen, für „Sperre nach Ablehnung“ und „Gerät wiederverwenden“.

## Akzeptanzkriterien

- **AK Wiederverwenden:** Erneuert jemand die Kopplung desselben Steam-Accounts (Desktop-App und Kern/Companion-Server), meldet der Ablauf das bestehende Gerät (gleiche `DeviceId`, gleicher Push-Token) mit dem neuen Token bei Facepunch an. Es gibt dabei keine Anfrage an Google und keine an Expo.
- **AK Wiederverwenden, Folgen:** Wurde das Gerät wiederverwendet, wird das bisherige nicht abgemeldet (es ist dasselbe), und die gemerkten Push-IDs bleiben (sonst stellte Google alte Pushes erneut zu).
- **AK Ausweichen:** Lehnt Facepunch das wiederverwendete Gerät als solches ab (HTTP 400, 404, 409, 410, 422), legt der Ablauf einmal ein neues an. Bei jeder anderen Ablehnung (403, 423, 429, 5xx, Netz) nicht.
- **AK Vorrat:** Scheitert die Anmeldung eines neu angelegten Geräts bei Facepunch, ohne dass das Gerät selbst abgelehnt wurde, behält der Prozess das Gerät im Speicher (höchstens 24 h) und nimmt es beim nächsten Versuch, statt Google und Expo erneut zu fragen.
- **AK Sperre:** Antwortet Facepunch beim Einlösen des Logins oder bei der Registrierung mit HTTP 423 oder 429, nimmt die Kopplung eine Zeit lang keinen Versuch an: 30 min, bei jeder weiteren Ablehnung in Folge das Doppelte, höchstens 6 h; nennt Facepunch `Retry-After`, gilt der größere Wert, höchstens 24 h. Eine gelungene Kopplung setzt die Folge zurück.
- **AK Sperre, vor allem anderen:** Während der Sperre öffnet die Desktop-App kein Anmeldefenster und stellt keine Anfrage; der Kern löst den Code nicht ein. Die Antwort nennt die Wartezeit.
- **AK Sperre, Neustart:** Die Sperre steht in `rust_state` und gilt nach einem Neustart weiter.
- **AK Texte:** Bei 423/429 steht nirgends mehr „Bitte noch einmal koppeln“; der Text sagt, dass Facepunch gerade keine Registrierung annimmt, wann der nächste Versuch möglich ist und dass weitere Versuche die Sperre verlängern können. Das Log nennt Statuscode und Wartezeit, nie Antworttext, Token oder Zugangsdaten.
- **AK API:** `POST /api/v1/setup/accounts` antwortet während der Sperre und bei einer frischen Ablehnung mit `423 link_locked` und `Retry-After` (nicht 429: das ordnet die App als allgemeine Anfragegrenze ein und liest dann keine Fehlerkennung).

## Nicht-Ziele

- Den Grund für 423 klären (dafür `tools/facepunch-push-diag.mjs`).
- Den Hinweis „Kopplung erneuern“ bei HTTP 403 am Relay ändern.
- Das Mit-Erneuern des Server-Accounts beim Erneuern in der App (RCP-0060) ändern; die Sperre des Servers greift dort von selbst.
- Ein Gerät über verschiedene Steam-Accounts hinweg wiederverwenden.
- Den Vorrat über einen Neustart retten (er enthält Geheimnisse und ist noch an keinen Account gebunden).

## Umsetzung

- **`packages/core/src/rustplus/ports.ts`:** `RustPlusError` trägt optional `info` (`status`, `retryAfterMs`). `RustPlusPush.register(token, reuse?)`: `reuse` sind die Zugangsdaten des bestehenden Geräts. `sameDevice(a, b)` vergleicht die `deviceId`.
- **`packages/core/src/rustplus/facepunch.ts`:** `postJson` füllt `info` (`Retry-After` als Sekunden oder Datum). `FacepunchPush.register` wie in den Kriterien; der Vorrat ist ein Feld der Instanz (je Prozess gibt es eine).
- **`packages/core/src/rustplus/linklock.ts`:** `createLinkLock({ now, load, save })` mit `until()`, `rejected(error)`, `cleared()`; `lockText(ms)` für die Antwort.
- **Desktop-App `main/core.ts`:** Sperre in `rust_state` `desktopLinkLock`; `link()` prüft sie vor dem Fenster, `doLink` übergibt beim Erneuern die bestehenden Zugangsdaten. `LinkResult` bekommt den Grund `locked`.
- **Kern `app.ts`:** Sperre in `rust_state` `linkLock`; `linkAccount` prüft sie vor dem Einlösen und liefert `{ code: 'locked', until }`.
- **`apps/bot/src/api.ts`:** `locked` → `423 link_locked` mit `Retry-After`. **`main/companion-setup.ts`:** eigener Text dafür.

## Festlegungen

- Ob Facepunch dieselbe `DeviceId` mit neuem Token annimmt, ist am echten Dienst nicht erprobt (die offizielle App meldet sich nach einem neuen Login auch mit demselben Gerät an). Deshalb das Ausweichen auf ein neues Gerät.
- Die Sperre gilt je Installation (App) bzw. je Dienst (Server), nicht je Steam-Account: Vor dem Einlösen des Codes ist der Account nicht bekannt, und das Einlösen ist schon eine Anfrage.
- HTTP 403 löst keine Sperre aus: 403 ist auch die Antwort auf ein schlicht ungültiges Token.

## Offen

- **Löst das Problem vom 2026-12-16 nicht:** Dürfen Handy, App und Server nicht denselben Account nutzen, hilft weder die Sperre noch das Wiederverwenden; beides verhindert nur, dass wir es verschlimmern. Am echten Facepunch ist nichts davon erprobt.
- Ob 423 an der Zahl der Geräte, an der Zahl der Anfragen oder an etwas anderem hängt.
- Ob eine Sperre auch für das Entfernen einer Kopplung gelten soll (es meldet bei Facepunch ab; bisher nein).
