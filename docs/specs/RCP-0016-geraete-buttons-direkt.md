---
id: RCP-0016
title: Geräte per Button umbenennen und entfernen
status: done
type: feature
priority: 2
depends_on: [RCP-0015]
created: 2026-12-07
started: 2026-12-07
finished: 2026-12-07
---

# RCP-0016: Geräte per Button umbenennen und entfernen

## Nutzer

Button hat den Hinweis gezeigt – das ist ziemlich räudig so. Können wir bei solchen Buttons stattdessen ein Text-Input einbauen, welches dann den neuen Namen empfängt und den entsprechenden Command im Hintergrund ausführt? Bei anderen Buttons ebenfalls die Aktion im Hintergrund ausführen.

(2026-12-07, nach dem Live-Test von RCP-0015 auf piscord-test. Antworten auf Rückfragen: Die Piscord-Seite plant der Orchestrator selbst als PSC-0018; eine Bestätigungs-Rückfrage und ein Button „Entfernen“ an den Geräte-Karten kommen mit hinein.)

## Akzeptanzkriterien

- Der Button „Umbenennen“ an einer Geräte-Karte fragt den neuen Namen ab, vorausgefüllt mit dem aktuellen Namen. Nach dem Abschicken benennt der Bot das Gerät um, wie `!rust geraet <Nummer> name <Name>`, und der Drückende bekommt eine kurze Rückmeldung mit dem neuen Namen. Die Karte zeigt den neuen Namen.
- Ein neuer Button „Entfernen“ an jeder Geräte-Karte fragt vorher nach („<Name> wirklich entfernen?“). Nach Bestätigen entfernt der Bot das Gerät samt Karte, wie `!rust geraet <Nummer> entfernen`.
- Umbenennen und Entfernen per Button dürfen nur Admins und Moderatoren. Andere bekommen als Rückmeldung den Grund, es ändert sich nichts.
- Kein Button an den Karten des Bots verweist mehr nur auf einen Befehl; jeder führt seine Aktion selbst aus.
- Kann der Piscord-Server keine Eingabe bzw. Bestätigung an Buttons, zeigt der Bot die Buttons „Umbenennen“ und „Entfernen“ nicht; die Befehle bleiben.
- Die Befehle `!rust geraete` und `!rust geraet <Nummer> name|entfernen` bleiben unverändert.

## Nicht-Ziele

- Änderungen in Piscord (PSC-0018).
- Weitere Aktionen an Geräten (Gruppen, Zeitsteuerung).
- Buttons an anderen Karten (Raid-Alarm, Info, Team).

## Notizen

- Braucht Piscord PSC-0018 (Texteingabe und Bestätigung an Bot-Buttons) und ein Piscord-Release damit; danach `@piscord/bot` neu einbinden (`scripts/update-piscord-bot.sh`). Die Abhängigkeit steht hier, weil `depends_on` nur Specs dieses Repos kennt.
- Ausgangslage: RCP-0015, Button `geraet:<entityId>:name` antwortet mit einem Hinweis auf den Befehl (Live-Test 2026-12-07).

## Schnittstelle RCP-0016-buttons

**Chat (`src/chat.ts`, `src/piscord-chat.ts`, `src/cards.ts`)**

- `Button` bekommt `input?: { label: string; placeholder?: string; maxLength: number; value?: string }` und `confirm?: { text: string; label?: string }` (wie `ButtonDto` aus PSC-0018, höchstens eines).
- `Interaction` bekommt `value?: string` (aus `interaction.created`).
- `PiscordChat` reicht `input`/`confirm` beim Senden und Bearbeiten und `value` beim Druck unverändert durch.
- `cardModes(chat)` liefert zusätzlich `buttonInputs: boolean` (Fähigkeit `buttonInputs`).

**Geräte (`src/devices.ts`)**

- `createDevices` bekommt die Option `isStaff: (fingerprint: string) => boolean` (in `app.ts` dieselbe Prüfung wie für die Befehle).
- Buttons (nur mit `buttons`), eine Reihe:
  - Smart Switch wie bisher `Einschalten`/`Ausschalten` (gesperrt bei „nicht erreichbar“ und ohne Verbindung).
  - Nur mit `buttonInputs` zusätzlich bei jedem Gerät, nicht gesperrt (Umbenennen und Entfernen brauchen keine Verbindung zum Spiel):
    - `{ id: 'geraet:<entityId>:name', label: 'Umbenennen', icon: 'edit', input: { label: 'Neuer Name', maxLength: 50, value: <aktueller Name, höchstens 50 Zeichen> } }`
    - `{ id: 'geraet:<entityId>:entfernen', label: 'Entfernen', style: 'danger', icon: 'trash', confirm: { text: '<Name> wirklich entfernen?', label: 'Entfernen' } }`
  - Ohne `buttonInputs` gibt es weder `Umbenennen` noch `Entfernen`. Bleibt die Reihe leer, hat die Nachricht keine Buttons.
  - `<Name>` ist `alias ?? name` (wie der Kartentitel).
- Druck (weiter ohne Warten auf die Warteschlange beantwortet, dieselbe Prüfung „aktuelle Karte im Kanal `geraete`“ wie bisher, sonst `Gerät unbekannt.`):
  - `geraet:<entityId>:name`: Nicht-Staff → `Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.` Sonst Name = `printable(value ?? '', 50)`; leer → `Name fehlt.` Sonst umbenennen wie `!rust geraet <Nummer> name <Name>` und `Gerät <Nummer> heißt jetzt <Name>`; die Karte zeigt den neuen Namen.
  - `geraet:<entityId>:entfernen`: Nicht-Staff → dieselbe Rechte-Antwort. Sonst entfernen wie `!rust geraet <Nummer> entfernen` (Gerät und Karte) und `Gerät <Nummer> (<Name>) entfernt`.
  - Kein Button verweist mehr nur auf einen Befehl (die bisherige Antwort „Umbenennen mit !rust geraet …“ entfällt).
- Befehle `!rust geraete`, `!rust geraet <Nummer> name|entfernen` unverändert.

**Klarstellungen nach dem Review (2026-12-07)**

- Umbenennen und Entfernen per Druck wirken auf das gedrückte Gerät (`relayId` + `entityId` der Karte), nicht auf eine Nummer, und sofort im Druck, ohne Warten auf die Warteschlange. Die Antwort kommt danach. Beim Umbenennen wird die Karte über die Warteschlange aufgefrischt; beim Entfernen löscht der Druck die Karte direkt (nicht über die Warteschlange) und antwortet danach (Delta-Review: hängt so nicht an einem laufenden Tick). Ein zweiter Druck auf eine schon entfernte Karte antwortet `Gerät unbekannt.`.
- Die Vorbelegung ist `printable(alias ?? name)` (nicht neutralisiert, unverändertes Abschicken ergibt denselben Namen), gekürzt auf höchstens 50 UTF-16-Einheiten, ohne ein Surrogatpaar zu teilen (Piscord zählt `.length`).
- Wird eine Karte bearbeitet und hat sie im Button-Modus keine Buttons mehr, schickt der Bot `buttons: null`, damit alte Buttons verschwinden.

**Tests**

- Einheit wie `test/rcp-0015-geraete.test.ts` (Fake-Chat mit `buttons` und `buttonInputs`, Interaktionen mit `value`): Buttons mit und ohne `buttonInputs` (je Gerätetyp, auch leere Reihe), Umbenennen und Entfernen nicht gesperrt bei „nicht erreichbar“ und ohne Verbindung, Umbenennen per Druck (Staff, Nicht-Staff, leerer/fehlender Wert, 50 Zeichen, Neutralisierung), Entfernen per Druck (Staff, Nicht-Staff, Karte gelöscht), alte Karte/anderer Kanal, Befehle unverändert.
- `PiscordChat` gegen echtes Piscord (nur mit `RC_TEST_PISCORD_REPO`, Piscord mit PSC-0018): Button mit `input`, Druck mit Wert kommt als `Interaction.value` an; Button mit `confirm`.
- Live (Orchestrator): nach Piscord 0.30.0 auf piscord-test Umbenennen und Entfernen per Button.

## Umsetzung

**2026-12-07 – abgeschlossen**

- Vorarbeit: `@piscord/bot` 0.29.0 aus Piscord-main 7a130e7 (PSC-0018) eingebunden (51000f1).
- Einheit `RCP-0016-buttons`:
  - `src/chat.ts`/`src/cards.ts`: `Button.input`/`confirm`, `Interaction.value`, `cardModes().buttonInputs`; `src/piscord-chat.ts` reicht schon alles durch.
  - `src/devices.ts`: Buttons „Umbenennen“ (Eingabe, vorausgefüllt) und „Entfernen“ (Bestätigung), nie gesperrt, nur mit `buttonInputs`; Druck wirkt sofort auf das gedrückte Gerät (`renameEntity`/`removeEntity`, auch von den Befehlen genutzt); leere Reihe beim Bearbeiten als `buttons: null`.
  - `src/rustplus/ports.ts`: `clipUnits`; `printable` kürzt damit ohne Surrogatpaare zu teilen.
  - `src/app.ts`: `isStaff` an `createDevices`.
- Tests: Tester `test/rcp-0016-geraete-buttons.test.ts` (43), `test/rcp-0016-piscord.test.ts` (5, gegen Piscord mit PSC-0018); Implementierer `test/rcp-0016-impl-buttons.test.ts`. Angepasst an die gewollte Änderung (laut Review nicht abschwächend): `test/rcp-0015-geraete.test.ts`, `test/rcp-0015-impl-devices.test.ts`.
- Review (opus):
  - Runde 1: REQUEST_CHANGES. Echte Fehler: alte Buttons blieben beim Wegfall von `buttonInputs` stehen; Druck wartete auf die Warteschlange und wirkte über die Nummer (Doppelklick oder Serverwechsel hätte ein anderes Gerät entfernt); Vorbelegung mit Emoji über 50 UTF-16-Einheiten (Piscord lehnt die Karte ab); Vorbelegung neutralisiert. Klarstellungen in der Spec.
  - Gegenprobe: die fünf neuen Tests rot auf dem Stand vor dem Fix.
  - Runde 2 (Delta): APPROVE. Klarstellung: Entfernen löscht die Karte direkt im Druck. Offen (nit): `fetchState` kann nach dem Entfernen einen Stand wieder anlegen; doppeltes `clipUnits` bei der Vorbelegung.
- Auf `ship/RCP-0016`: Format, Lint und Typecheck Exit 0; `RC_TEST_PISCORD_REPO=<Piscord-main 7a130e7> pnpm test` 886/886 grün.
- Live auf piscord-test (Piscord 0.30.0, Bot 0.3.0 aus dem Release):
  - Gerät 2 per Button umbenannt („Main Base“), Gerät 1 (nicht erreichbar) per Button mit Rückfrage entfernt; Karte gelöscht.
  - Mit einem Client vor 0.30.0 lehnt der Server den Druck ab („Das hat nicht geklappt.“), wie in PSC-0018 vorgesehen; nach dem Client-Update funktioniert es.
