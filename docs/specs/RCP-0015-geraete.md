---
id: RCP-0015
title: Geräte-Kanal mit Karten und Buttons
status: done
type: feature
priority: 2
depends_on: [RCP-0010]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0015: Geräte-Kanal mit Karten und Buttons

## Nutzer

Plane weitere Bot-Specs

(2026-12-07, Antworten auf Rückfragen:) Reihenfolge und Schnitt: „So, alle 6 planen“ – (1) Karten und Alarm-Priorität, (2) Info-Kanal, (3) Team, (4) Teamchat-Brücke, (5) Events-Kanal, (6) Geräte mit Buttons. A2S: „nur mit BM-Adresse“. Teamchat: „[Piscord-Name] Text“. Piscord-Seite: „Piscord-Specs sind in der Umsetzung laut deiner Mockups“ (PSC-0015 Karten, PSC-0016 Alarm-Nachrichten, PSC-0017 Buttons).

Zielbild: `docs/mockups/`.

## Akzeptanzkriterien

- Im Kanal der Rolle `geraete` gibt es je gekoppeltem Gerät des aktiven Servers (RCP-0003) eine Karte, die der Bot aktuell hält.
  - Smart Switch: Name, Zustand an oder aus, Buttons „Einschalten“ bzw. „Ausschalten“.
  - Smart Alarm: Name, Zustand (ausgelöst oder bereit), Zeitpunkt der letzten Auslösung.
  - Storage Monitor: Name, Füllstand bzw. Inhalt, soweit Rust+ ihn liefert, und bei einem Werkzeugschrank, wie lange der Schutz noch hält.
- Ändert sich ein Gerät im Spiel, aktualisiert der Bot die Karte innerhalb weniger Sekunden.
- Drückt ein Mitglied, das den Kanal sieht, einen Schalt-Button, schaltet der Bot das Gerät über den Haupt-Account. Der Drückende bekommt eine kurze Rückmeldung (geschaltet oder Grund des Fehlers), die Karte zeigt den neuen Zustand.
- Ein Button „Umbenennen“ bzw. der Befehl `!rust geraet <Nummer> name <Name>` (Admins, Moderatoren) gibt einem Gerät einen Namen im Bot.
- Ist ein Gerät nicht mehr erreichbar (abgebaut, kein Zugriff), zeigt die Karte das und sperrt die Buttons. `!rust geraet <Nummer> entfernen` (Admins, Moderatoren) entfernt es samt Karte.
- Ohne Verbindung zum Spiel sind die Buttons gesperrt und die Karte nennt den Grund.

## Nicht-Ziele

- Gruppen von Schaltern und Zeitsteuerung.
- Kameras.
- Geräte anderer als des aktiven Servers.

## Notizen

- Rust+ `getEntityInfo`, `setEntityValue`, die Nachricht `entityChanged`, `setSubscription` (`proto/rustplus.proto`). Live geprüft (RCP-0003): `getEntityInfo` für beide Smart Alarms auf RustForNoobs.
- Buttons: PSC-0017 (`buttons` an `message.send`/`message.edit`, Ereignis `interaction.created`, `interaction.respond`, Antwort innerhalb von 10 s). Zum Zeitpunkt der Planung war PSC-0017 `in-progress`. Diese Spec startet erst, wenn PSC-0017 erledigt ist.

## Schnittstelle RCP-0015-geraete

**Chat (`src/chat.ts`, `src/piscord-chat.ts`, `src/cards.ts`)**

- `interface Button { id: string; label: string; style?: 'normal' | 'primary' | 'danger'; icon?: string; disabled?: true }` (wie `ButtonDto` aus PSC-0017).
- `ChatPort.send(channelId, content, extra?: { cards?; alarm?; buttons?: Button[][] })`, `ChatPort.edit(messageId, content, extra?: { cards?; buttons?: Button[][] | null })` (`null` entfernt die Buttons, fehlt = bleiben).
- Neu: `ChatPort.delete(messageId: number): Promise<void>` (`message.delete`; Fehler wie bei `edit` mit `code`).
- Neu, optional: `ChatPort.onInteraction?(cb: (i: { id: string; messageId: number; channelId: number; buttonId: string; user: string }) => void): void` und `ChatPort.respond?(id: string, text?: string): Promise<void>` (`interaction.created`/`interaction.respond`).
- `cardModes(chat)` liefert zusätzlich `buttons: boolean` (Fähigkeit `buttons`). Buttons gehen nur mit `buttons` und nur an Karten oder Text, nie allein.

**Datenbank (`src/db/schema.ts`, neue Migration)**

- `devices` bekommt nullbare Spalten `alias` (Name im Bot), `last_triggered` (ms, letzte Auslösung eines Smart Alarms), `channel_id`, `message_id`, `display` (gemerkter Darstellungsmodus der Karte, z. B. `cards+buttons`, `cards`, `text`). Eine neue Kopplung desselben Geräts (Upsert in `servers.ts`) lässt diese Spalten unverändert.
- Nummer eines Geräts: Position (1-basiert) unter den Geräten des aktiven Servers in der Reihenfolge der Kopplung (`rowid`).

**Geräte-Modul (`src/devices.ts`, neu; `App.devicesTick(): Promise<void>`)**

- `main.ts` ruft `devicesTick` alle 60 s auf; die App ruft es außerdem nach `connected`, nach einem Wechsel des aktiven Servers und nach dem Speichern einer Geräte-Kopplung. Ticks, Broadcasts und Auffrischungen laufen nacheinander.
- Ohne Kanal `geraete` (`app.channelFor('geraete')`) tut das Modul nichts.
- Ist der Server verbunden, holt der Tick für jedes Gerät des aktiven Servers `servers.request({ entityId: Number(entityId), getEntityInfo: {} })` → `{ entityInfo: { type, payload: { value?, items?, capacity?, hasProtection?, protectionExpiry? } } }` (fehlende Felder: `false`/`0`/`[]`). Ein Fehler mit `Relay-Fehler` in der Meldung (Fehlerantwort des Servers, z. B. `not_found`) macht das Gerät „nicht erreichbar“. Andere Fehler (Zeitüberschreitung, Verbindung) lassen den letzten Stand stehen.
- Broadcast `{ entityChanged: { entityId, payload } }` (über `onBroadcast`, wie RCP-0012) aktualisiert den Stand des Geräts und die Karte sofort, ohne eigene Anfrage. Ein Smart Alarm, dessen `value` von `false` auf `true` wechselt, setzt `last_triggered = now()`.
- Raid-Alarm-Push (RCP-0005): Die App ruft `devices.alarmed(relayId, name, at)`. Ein Smart Alarm dieses Servers mit diesem Kopplungsnamen (`name`, nicht `alias`) bekommt `last_triggered = at`, seine Karte wird aufgefrischt.
- Je Gerät des aktiven Servers eine Nachricht im Kanal `geraete`, gemerkt in `devices.channel_id/message_id/display`. Bearbeiten, Neusenden (gemerkte fehlt: `NOT_FOUND`/`FORBIDDEN`, anderer Kanal, anderer Modus) und Fehler wie bei `infoMessage` (RCP-0011). Bearbeitet wird nur, wenn sich der Inhalt (Text, Karte oder Buttons) ändert.
- Nachrichten von Geräten, die nicht zum aktiven Server gehören, löscht der Bot beim nächsten Tick (`chat.delete`, `NOT_FOUND` gilt als gelöscht) und vergisst sie.
- **Karte** (mit `cards`), Titel `<Name>` (`alias ?? name`, `neutral(…, 100)`), Fußzeile `Gerät <Nummer>`:
  - Smart Switch: Felder `Typ: Smart Switch`, `Zustand: an` bzw. `aus`; `tone` `success` bei an, sonst `neutral`.
  - Smart Alarm: `Typ: Smart Alarm`, `Zustand: ausgelöst` (value true) bzw. `bereit`, `Zuletzt ausgelöst: DD.MM. HH:MM` (Zeitzone der App) bzw. `noch nie`; `tone` `danger` bei ausgelöst, sonst `neutral`.
  - Storage Monitor: `Typ: Storage Monitor`, `Füllstand: <Anzahl items>/<capacity> Plätze`, `Inhalt: <Summe quantity> Gegenstände` (Tausenderpunkt); nur bei `protectionExpiry > 0` zusätzlich `Schutz: noch <dauer>` (`formatDuration`) bzw. `Schutz: abgelaufen`; `tone` `neutral`.
  - Noch kein Stand: `Zustand: unbekannt`.
  - Nicht erreichbar: `Zustand: nicht erreichbar`, `tone` `warning`, alle Buttons `disabled`.
  - Ohne Verbindung: letzter Stand bzw. `Zustand: unbekannt`, dazu Feld `Rust+: <Grund aus statusLines()>`, `tone` `warning`, alle Buttons `disabled`.
- **Ohne Karten:** derselbe Inhalt als Text (Titel, je Feld `<Name>: <Wert>`, Fußzeile).
- **Buttons** (nur mit `buttons`), eine Reihe:
  - Smart Switch: bei aus `{ id: 'geraet:<entityId>:an', label: 'Einschalten', style: 'primary', icon: 'power' }`, bei an `{ id: 'geraet:<entityId>:aus', label: 'Ausschalten', style: 'danger', icon: 'power' }`, bei unbekanntem Zustand beide; dann `{ id: 'geraet:<entityId>:name', label: 'Umbenennen', icon: 'edit' }`.
  - Smart Alarm und Storage Monitor: nur `Umbenennen`.
- **Druck** (`onInteraction`), wird ohne Warten auf die Warteschlange bearbeitet und immer mit `respond` beantwortet:
  - `geraet:<entityId>:an`/`aus`: ohne Verbindung `Nicht geschaltet: <Grund>`. Sonst `servers.request({ entityId: Number(entityId), setEntityValue: { value: true|false } })`; Erfolg: `<Name> ist an.` bzw. `<Name> ist aus.`, danach wird der Stand neu geholt und die Karte bearbeitet. Fehler mit `Relay-Fehler`: `Nicht geschaltet: Gerät nicht erreichbar`; sonst und nach 8 s ohne Antwort (Uhr der App): `Nicht geschaltet: Server antwortet nicht`.
  - `geraet:<entityId>:name`: `Umbenennen mit !rust geraet <Nummer> name <Name> (Admins und Moderatoren).`
  - Gerät unbekannt oder nicht vom aktiven Server: `Gerät unbekannt.`
  - Andere Button-IDs: ignorieren (nicht beantworten).

**Befehle (`src/app.ts`)**

- `!rust geraete` (alle): `<Nummer>. <Typ> <Name>` je Gerät des aktiven Servers, ohne Geräte `Keine Geräte gekoppelt.`
- `!rust geraet <Nummer> name <Name>` (Admins, Moderatoren): Name = Rest der Nachricht, `printable(…, 50)`, leer → `Name fehlt.`; Erfolg `Gerät <Nummer> heißt jetzt <Name>`, die Karte wird aufgefrischt.
- `!rust geraet <Nummer> entfernen` (Admins, Moderatoren): löscht das Gerät und seine Nachricht (`NOT_FOUND` gilt als gelöscht); Antwort `Gerät <Nummer> (<Name>) entfernt`.
- Andere Mitglieder: `Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.` Unbekannte Nummer: `Gerät unbekannt. Die Nummern stehen in \`!rust geraete\`.`

**Klarstellungen nach dem Review (2026-12-07)**

- Button „Umbenennen“: In der Antwort steht die Nummer des Geräts, `<Name>` bleibt wörtlich, z. B. `Umbenennen mit !rust geraet 2 name <Name> (Admins und Moderatoren).`
- Wird eine Karte wegen anderem Kanal oder anderem Modus neu gesendet, löscht der Bot danach die alte Nachricht (`NOT_FOUND`/`FORBIDDEN` gelten als gelöscht, andere Fehler nur loggen). Je Gerät steht damit nur eine Karte.
- Ein Druck zählt nur auf der aktuellen Karte des Geräts: `messageId` muss die gemerkte `message_id` sein und `channelId` der Kanal `geraete`. Sonst `Gerät unbekannt.` ohne Schalten.
- Nach einem Neustart kennt der Bot den Inhalt der gemerkten Nachrichten nicht; je gemerkter Nachricht ist ein Bearbeiten erlaubt, neu gesendet wird nichts.
- `!rust geraet …`: Die Rechte werden vor der Befehlsform geprüft.

**Tests**

- Einheit mit Fake-Relay (`getEntityInfo`, `setEntityValue`, Broadcast `entityChanged`, Fehlerantworten), Fake-Chat mit/ohne `cards`/`buttons`, `delete`, Interaktionen, steuerbarer Uhr, echter SQLite. Abzudecken:
  - je Gerätetyp Karte und Text, mit und ohne Buttons; Storage Monitor mit und ohne Schutz;
  - `entityChanged` aktualisiert ohne Anfrage; Alarm `false → true` setzt die Auslösezeit; Alarm-Push setzt sie;
  - Schalten über Button (Erfolg, nicht erreichbar, ohne Verbindung, keine Antwort 8 s), Umbenennen-Button, unbekanntes Gerät;
  - nicht erreichbar sperrt Buttons; ohne Verbindung sperrt Buttons mit Grund;
  - Bearbeiten nur bei Änderung, Neustart mit gemerkter Nachricht, Kanalwechsel, gelöschte Nachricht, Modus-Wechsel;
  - Serverwechsel löscht Karten des alten Servers;
  - Befehle `geraete`, `name`, `entfernen` mit Rechten und Fehlern; Alias bleibt bei neuer Kopplung;
  - ohne Kanal `geraete`.
- `PiscordChat` gegen echtes Piscord (wie `test/rcp-0010-karten-piscord.test.ts`, nur mit `RC_TEST_PISCORD_REPO`): Buttons senden/entfernen, `delete`, Interaktion bis `respond`.
- Live (Orchestrator): Text-Karten auf piscord-test (0.28.0 ohne `buttons`); Buttons erst mit einem Piscord-Release mit PSC-0017.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Vorarbeit: `@piscord/bot` aus Piscord-main 67cdff8 (PSC-0017) eingebunden (5d75dcf).
- Einheit `RCP-0015-geraete`:
  - `src/chat.ts`/`src/piscord-chat.ts`/`src/cards.ts`: Buttons, `delete`, Interaktionen, `cardModes().buttons`.
  - `src/db/schema.ts`, Migration `drizzle/0006_*`: Spalten `alias`, `last_triggered`, `channel_id`, `message_id`, `display` an `devices`.
  - `src/devices.ts` (neu): Karten je Gerät, `entityChanged`, Auslösezeit aus Broadcast und Alarm-Push, Schalten per Button mit 8-s-Frist, Löschen fremder und ersetzter Karten.
  - `src/app.ts`: `App.devicesTick`, Befehle `!rust geraete`, `!rust geraet <n> name|entfernen`; `src/main.ts`: Takt 60 s.
- Tests: Tester `test/rcp-0015-geraete.test.ts` (66) und `test/rcp-0015-piscord.test.ts` (7, gegen echtes Piscord); Implementierer `test/rcp-0015-impl-devices.test.ts` (5). Bestehende Fake-Chats um `delete` ergänzt (rcp-0001 bis rcp-0005), laut Review nicht abschwächend.
- Review (opus):
  - Runde 1: REQUEST_CHANGES. Fünf Tests falsch (Uhr, Wiederverbinden, Neustart, Feld `messageId` von `message.deleted`). Echte Fehler: wörtliches `<Nummer>` in der Umbenennen-Antwort; beim Neusenden blieb die alte Karte samt Buttons stehen; Sicherheit: Druck auf alten Karten bzw. aus einem anderen Kanal schaltete weiter. Dazu Rechte vor der Befehlsform. Klarstellungen in der Spec.
  - Gegenprobe: die sieben neuen bzw. geänderten Tests rot auf dem Stand vor dem Fix.
  - Runde 2 (Delta): keine Befunde an der Implementierung; ein Testfehler im Fake-Chat (gelöschte Nachrichten blieben gelistet), dazu zwei kleine Testergänzungen (höchstens ein Edit je Nachricht nach Neustart, Druck nach Neustart).
  - Abweichung vom Ablauf: Statt nach dem zweiten REQUEST_CHANGES zu blockieren, wurde nur der Test gezielt korrigiert (Implementierung unverändert), danach 79/79 grün.
- Offen (nit): `remove` entfernt das Gerät auch, wenn das Löschen der Nachricht mit einem anderen Fehler scheitert (verwaiste Karte antwortet „Gerät unbekannt.“).
- Auf `ship/RCP-0015`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=<Piscord-main 67cdff8> pnpm test` 835/835 grün.
- Live: Buttons erst mit einem Piscord-Release mit PSC-0017 auf piscord-test.
