// RCP-0042: Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer der Desktop-App, mit gestellten Geräten und eigener Uhr.
// Die Zeitzone steht fest, bevor ein Datum entsteht (Zeitpläne über die Sommerzeit).
process.env.TZ = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import {
  createAutomation,
  GRACE_MS,
  HOTKEY_COOLDOWN_MS,
  PAUSE_MS,
  RULES_PER_MINUTE,
  SCENE_GAP_MS,
} from '../apps/desktop/src/main/automation.js';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { createFakePorts, FAKE_CODE } from '../apps/desktop/src/main/fake.js';
import { createHotkeys, memoryHotkeys } from '../apps/desktop/src/main/hotkeys.js';
import type { Notice } from '../apps/desktop/src/main/notify.js';
import {
  AWAY_DWELL_MS,
  clockDue,
  createPhaseWatch,
  lastOccurrence,
  nearest,
  presenceStep,
  type Presence,
} from '../apps/desktop/src/main/rules.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import {
  CHANNELS,
  type DeviceResult,
  type DeviceSummary,
  type TeamMemberSummary,
} from '../apps/desktop/src/shared/api.js';
import {
  hotkeyFromEvent,
  hotkeyLabel,
  parseHotkey,
  RULES_MAX,
  SCENE_STEPS_MAX,
  SCENES_MAX,
  type RuleInput,
} from '../apps/desktop/src/shared/automation.js';
import { openDb } from '../packages/core/src/db/index.js';

const T0 = Date.parse('2026-12-10T12:00:00Z');
const R1 = 'relay-1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(2);
  }
}

const device = (entityId: string, name: string, kind: 'switch' | 'alarm', on = false): DeviceSummary => ({
  entityId,
  name,
  pairedName: name,
  type: kind === 'switch' ? 'Smart Switch' : 'Smart Alarm',
  kind,
  state: 'ok',
  on,
  at: T0,
  lastTriggered: null,
  storage: null,
  busy: false,
});
const member = (
  steamId: string,
  x: number | null,
  y: number | null,
  online = true,
  alive = true,
): TeamMemberSummary => ({
  steamId,
  name: `Spieler ${steamId}`,
  online,
  alive,
  leader: false,
  grid: null,
  x,
  y,
  deathAt: 0,
  spawnAt: 0,
});

function setup(o: { taken?: string[]; noHotkeys?: boolean; db?: ReturnType<typeof openDb> } = {}) {
  const time = { t: T0 };
  const db = o.db ?? openDb(':memory:');
  const env = {
    active: { relayId: R1, name: 'Server Eins' } as { relayId: string; name: string } | undefined,
    connected: true,
    connection: 1,
    silent: false,
    devices: [
      device('1', 'Licht', 'switch'),
      device('2', 'Tor', 'switch'),
      device('3', 'Turret', 'switch'),
      device('10', 'Alarm Kern', 'alarm'),
      device('11', 'Funk Oil', 'alarm'),
    ],
    markers: [{ id: 5, name: 'Basis', grid: 'D4', x: 1000, y: 1000 }] as
      { id: number; name: string; grid: string | null; x: number; y: number }[] | undefined,
    /** Ersetzt das Ergebnis des Schaltens */
    onSwitch: undefined as
      ((entityId: string, on: boolean) => Promise<DeviceResult | undefined> | DeviceResult | undefined) | undefined,
    onSleep: undefined as (() => void | Promise<void>) | undefined,
    timerFail: undefined as string | undefined,
  };
  const calls: string[] = [];
  const sleeps: number[] = [];
  const events: { relayId: string; kind: string; text: string; data: Record<string, unknown> }[] = [];
  const notes: Notice[] = [];
  const said: string[] = [];
  const timers: { id: number; relayId: string; name: string; endsAt: number }[] = [];
  const port = memoryHotkeys(o.taken);
  let changes = 0;
  const auto = createAutomation({
    store: createStore(db),
    now: () => time.t,
    log: () => {},
    onChange: () => void changes++,
    active: () => env.active,
    link: { connected: () => env.connected, text: () => (env.connected ? 'verbunden' : 'Relay nicht erreichbar') },
    connectionId: () => (env.connected ? env.connection : undefined),
    devices: () => (env.active?.relayId === R1 ? env.devices : []),
    async setSwitch(relayId, entityId, on) {
      calls.push(`${relayId} ${entityId} ${on ? 'an' : 'aus'}`);
      const replaced = await env.onSwitch?.(entityId, on);
      if (replaced) return replaced;
      env.devices.find((d) => d.entityId === entityId)!.on = on;
      return { ok: true };
    },
    markers: () => env.markers,
    record: (e) => void events.push(e),
    notify: (n) => void notes.push(n),
    silent: () => env.silent,
    say: (text) => void said.push(text),
    startTimer(name, ms) {
      if (env.timerFail) return { ok: false, text: env.timerFail };
      timers.push({ id: timers.length + 1, relayId: env.active!.relayId, name, endsAt: time.t + ms });
      return { ok: true };
    },
    timers: () => timers,
    hotkeys: o.noHotkeys ? undefined : port,
    async sleep(ms) {
      sleeps.push(ms);
      await env.onSleep?.();
    },
  });
  const api = auto.api;
  /** Legt eine Szene an und liefert ihre ID */
  const scene = (name: string, steps: [string, boolean][], hotkey: string | null = null) => {
    const r = api.saveScene(R1, null, { name, steps: steps.map(([entityId, on]) => ({ entityId, on })), hotkey });
    if (!r.ok) throw new Error(r.text);
    return api.state().scenes.at(-1)!.id;
  };
  const rule = (input: Partial<RuleInput> & Pick<RuleInput, 'trigger' | 'action'>) => {
    const r = api.saveRule(R1, null, { notify: false, cooldownSec: 60, ...input });
    if (!r.ok) throw new Error(r.text);
    return api.state().rules.at(-1)!.id;
  };
  /** Start der App samt abgelaufener Schonzeit */
  const started = () => {
    auto.start();
    time.t += GRACE_MS;
  };
  const ruleEvents = () => events.filter((e) => e.data.type === 'rule').map((e) => e.text);
  return {
    time,
    db,
    env,
    auto,
    api,
    calls,
    sleeps,
    events,
    notes,
    said,
    timers,
    port,
    scene,
    rule,
    started,
    ruleEvents,
    changes: () => changes,
  };
}

describe('RCP-0042 Tastenkombinationen', () => {
  it('[AK Hotkeys] nur Kombinationen mit Modifikator bzw. F13–F24, in fester Form', () => {
    expect(parseHotkey('Ctrl+Alt+K')).toEqual({ ok: true, hotkey: 'Ctrl+Alt+K' });
    // Reihenfolge der Modifikatoren wird vereinheitlicht
    expect(parseHotkey('Shift+Ctrl+7')).toEqual({ ok: true, hotkey: 'Ctrl+Shift+7' });
    expect(parseHotkey('Alt+F9')).toEqual({ ok: true, hotkey: 'Alt+F9' });
    expect(parseHotkey('F13')).toEqual({ ok: true, hotkey: 'F13' });
    expect(parseHotkey('F24')).toEqual({ ok: true, hotkey: 'F24' });
    for (const bad of [
      'K', // einzelne Taste: würde dem Spiel fehlen
      'Shift+K', // Großbuchstabe im Chat
      'Ctrl+C', // ein Modifikator reicht bei Buchstaben nicht
      'Alt+1',
      'F5', // F1–F12 nur mit Modifikator
      'Alt+F4',
      'F25',
      'F0',
      'Ctrl+Alt+Space',
      'Ctrl+Alt+Tab',
      'Ctrl+Ctrl+K',
      'Super+Alt+K',
      'CommandOrControl+Alt+K',
      'ctrl+alt+k',
      'Ctrl+Alt+',
      'Ctrl+Alt+KK',
      'Ctrl + Alt + K',
      '',
      'x'.repeat(41),
      null,
      7,
      ['Ctrl+Alt+K'],
    ]) {
      expect(parseHotkey(bad), String(bad)).toMatchObject({ ok: false });
    }
    expect(hotkeyLabel('Ctrl+Shift+F9')).toBe('Strg + Umschalt + F9');
  });

  it('[AK Hotkeys] Aufnahme in der Oberfläche: Buchstabe nach dem Zeichen, Ziffern und F-Tasten nach der Lage', () => {
    const ev = (o: Partial<Parameters<typeof hotkeyFromEvent>[0]>) =>
      hotkeyFromEvent({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, key: '', code: '', ...o });
    expect(ev({ ctrlKey: true, altKey: true, key: 'k', code: 'KeyK' })).toBe('Ctrl+Alt+K');
    // deutsche Tastatur: die Taste an der Stelle von „Y“ trägt das Z
    expect(ev({ ctrlKey: true, shiftKey: true, key: 'Z', code: 'KeyY' })).toBe('Ctrl+Shift+Z');
    expect(ev({ ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' })).toBe('Ctrl+Shift+1');
    expect(ev({ key: 'F13', code: 'F13' })).toBe('F13');
    // nur Modifikatoren, Windows-Taste, andere Tasten: nichts
    expect(ev({ ctrlKey: true, key: 'Control', code: 'ControlLeft' })).toBeNull();
    expect(ev({ ctrlKey: true, altKey: true, metaKey: true, key: 'k', code: 'KeyK' })).toBeNull();
    expect(ev({ ctrlKey: true, altKey: true, key: ' ', code: 'Space' })).toBeNull();
    // was die Aufnahme liefert, prüft der Hauptprozess trotzdem
    expect(parseHotkey(ev({ key: 'k', code: 'KeyK' }))).toMatchObject({ ok: false });
  });

  it('[AK Hotkeys] Port: Abklingzeit je Kombination, abgelehnte Anmeldung, Abmelden', () => {
    const time = { t: T0 };
    const port = memoryHotkeys(['Ctrl+Alt+X']);
    const pressed: number[] = [];
    const keys = createHotkeys({
      port,
      now: () => time.t,
      cooldownMs: 3_000,
      onPress: (id) => void pressed.push(id),
      onError: () => {},
    });
    keys.sync(
      new Map([
        ['Ctrl+Alt+K', 1],
        ['Ctrl+Alt+X', 2],
      ]),
    );
    expect(keys.state('Ctrl+Alt+K')).toBe('active');
    expect(keys.state('Ctrl+Alt+X')).toBe('failed');
    expect(keys.state('F13')).toBe('none');
    expect(port.registered()).toEqual(['Ctrl+Alt+K']);
    port.press('Ctrl+Alt+K');
    port.press('Ctrl+Alt+K');
    time.t += 2_999;
    port.press('Ctrl+Alt+K');
    expect(pressed).toEqual([1]);
    time.t += 1;
    port.press('Ctrl+Alt+K');
    expect(pressed).toEqual([1, 1]);
    // andere Zuordnung: alte Kombination ab, neue an
    keys.sync(new Map([['F13', 3]]));
    expect(port.registered()).toEqual(['F13']);
    keys.stop();
    expect(port.registered()).toEqual([]);
    // nach dem Ende meldet nichts mehr an
    keys.sync(new Map([['F14', 4]]));
    expect(port.registered()).toEqual([]);
  });
});

describe('RCP-0042 Szenen', () => {
  it('[AK Szenen] anlegen, ändern, löschen; Eingaben werden geprüft', () => {
    const s = setup();
    const id = s.scene('Abend', [
      ['1', true],
      ['2', false],
    ]);
    expect(s.api.state().scenes).toEqual([
      {
        id,
        name: 'Abend',
        steps: [
          { entityId: '1', on: true, name: 'Licht', missing: false },
          { entityId: '2', on: false, name: 'Tor', missing: false },
        ],
        hotkey: null,
        hotkeyState: 'none',
        last: null,
        running: false,
      },
    ]);
    const step = { entityId: '1', on: true };
    const save = (input: unknown, sceneId: number | null = null, relayId = R1) =>
      s.api.saveScene(relayId, sceneId, input);
    expect(save({ name: 'Abend 2', steps: [step], hotkey: null }, id)).toEqual({ ok: true });
    expect(s.api.state().scenes[0]).toMatchObject({ id, name: 'Abend 2', steps: [{ entityId: '1' }] });
    for (const [input, text] of [
      [null, 'Ungültige Eingabe.'],
      [{ name: 7, steps: [step] }, 'Ungültige Eingabe.'],
      [{ name: '  ', steps: [step] }, 'Bitte einen Namen angeben.'],
      [{ name: 'x'.repeat(41), steps: [step] }, 'Name zu lang (höchstens 40 Zeichen).'],
      [{ name: 'Neu', steps: [] }, 'Bitte mindestens einen Schalter wählen.'],
      [{ name: 'Neu', steps: 'alle' }, `Höchstens ${SCENE_STEPS_MAX} Schalter je Szene.`],
      [{ name: 'Neu', steps: [step, step] }, 'Jeder Schalter nur einmal je Szene.'],
      [{ name: 'Neu', steps: [{ entityId: '1; drop', on: true }] }, 'Ungültige Eingabe.'],
      [{ name: 'Neu', steps: [{ entityId: '1', on: 'ja' }] }, 'Ungültige Eingabe.'],
      // nur Smart Switches des aktiven Servers: kein Alarm, kein fremdes Gerät
      [{ name: 'Neu', steps: [{ entityId: '10', on: true }] }, 'Gerät 10 ist kein Smart Switch dieses Servers.'],
      [{ name: 'Neu', steps: [{ entityId: '99', on: true }] }, 'Gerät 99 ist kein Smart Switch dieses Servers.'],
      [{ name: 'abend 2', steps: [step] }, 'Eine Szene mit diesem Namen gibt es schon.'],
      [{ name: 'Neu', steps: [step], hotkey: 'K' }, expect.stringContaining('mindestens zwei')],
    ] as const) {
      expect(save(input), JSON.stringify(input)).toEqual({ ok: false, text });
    }
    const many = Array.from({ length: SCENE_STEPS_MAX + 1 }, (_, i) => ({ entityId: String(100 + i), on: true }));
    expect(save({ name: 'Viele', steps: many })).toMatchObject({ ok: false });
    // nur für den aktiven Server; unbekannte Szene
    expect(save({ name: 'Neu', steps: [step] }, null, 'relay-2')).toEqual({
      ok: false,
      text: 'Das geht nur für den aktiven Server.',
    });
    expect(save({ name: 'Neu', steps: [step] }, 999)).toEqual({ ok: false, text: 'Die Szene gibt es nicht mehr.' });
    expect(s.api.deleteScene('relay-2', id)).toMatchObject({ ok: false });
    expect(s.api.deleteScene(R1, id)).toEqual({ ok: true });
    expect(s.api.deleteScene(R1, id)).toEqual({ ok: false, text: 'Die Szene gibt es nicht mehr.' });
    expect(s.api.state().scenes).toEqual([]);
    // Steuerzeichen im Namen fallen weg
    s.scene('Nacht\u0000\n modus', [['1', false]]);
    expect(s.api.state().scenes[0]!.name).toBe('Nacht modus');
  });

  it('[AK Szenen] höchstens 20 Szenen je Server', () => {
    const s = setup();
    for (let i = 0; i < SCENES_MAX; i++) s.scene(`Szene ${i}`, [['1', true]]);
    expect(
      s.api.saveScene(R1, null, { name: 'Eine mehr', steps: [{ entityId: '1', on: true }], hotkey: null }),
    ).toEqual({
      ok: false,
      text: `Höchstens ${SCENES_MAX} Szenen je Server.`,
    });
  });

  it('[AK Szenen] ausführen: nacheinander mit Abstand, Passendes übersprungen, Fehler je Schalter, Gesamtergebnis, Ereignis', async () => {
    const s = setup();
    s.env.devices[0]!.on = true; // Licht ist schon an
    s.env.onSwitch = (entityId) =>
      entityId === '2'
        ? { ok: false, text: 'Nicht geschaltet: Gerät nicht erreichbar (zerstört oder im Spiel entkoppelt?).' }
        : undefined;
    const id = s.scene('Abend', [
      ['1', true],
      ['2', true],
      ['3', true],
    ]);
    const result = await s.api.runScene(R1, id);
    expect(result).toEqual({
      ok: false,
      text: '1 von 2 geschaltet, 1 passte schon, Tor: Gerät nicht erreichbar',
    });
    // das passende Licht bekam keine Anfrage; zwischen Tor und Turret lag der Abstand
    expect(s.calls).toEqual([`${R1} 2 an`, `${R1} 3 an`]);
    expect(s.sleeps).toEqual([SCENE_GAP_MS]);
    expect(s.events).toEqual([
      {
        relayId: R1,
        kind: 'device',
        text: 'Szene „Abend“: 1 von 2 geschaltet, 1 passte schon, Tor: Gerät nicht erreichbar',
        data: { type: 'scene', sceneId: id, origin: 'user', ok: false },
      },
    ]);
    expect(s.api.state().scenes[0]!.last).toEqual({ at: T0, ok: false, text: result.text });

    // alles passt schon: keine Anfrage
    s.env.onSwitch = undefined;
    s.env.devices[1]!.on = true;
    s.calls.length = 0;
    expect(await s.api.runScene(R1, id)).toEqual({ ok: true, text: 'Nichts zu schalten, alle Schalter passen schon' });
    expect(s.calls).toEqual([]);
    // unbekannter Zustand wird geschaltet, ein entferntes Gerät gemeldet
    s.env.devices[2]!.state = 'unknown';
    s.env.devices.splice(1, 1);
    expect(await s.api.runScene(R1, id)).toEqual({
      ok: false,
      text: '1 von 2 geschaltet, 1 passte schon, Gerät 2: fehlt',
    });
    expect(s.api.state().scenes[0]!.steps[1]).toEqual({ entityId: '2', on: true, name: 'Gerät 2', missing: true });
    expect(await s.api.runScene(R1, 999)).toEqual({ ok: false, text: 'Die Szene gibt es nicht mehr.' });
  });

  it('[AK Szenen] nie zwei Szenen gleichzeitig; ohne Verbindung und für einen anderen Server gar nicht', async () => {
    const s = setup();
    const a = s.scene('A', [['1', true]]);
    const b = s.scene('B', [['2', true]]);
    let release!: () => void;
    s.env.onSwitch = () => new Promise<undefined>((r) => (release = () => r(undefined)));
    const first = s.api.runScene(R1, a);
    await until(() => s.calls.length === 1, 'erste Anfrage');
    expect(s.api.state().scenes.map((x) => x.running)).toEqual([true, false]);
    expect(await s.api.runScene(R1, a)).toEqual({ ok: false, text: 'Nicht ausgeführt: Es läuft bereits eine Szene.' });
    expect(await s.api.runScene(R1, b)).toEqual({ ok: false, text: 'Nicht ausgeführt: Es läuft bereits eine Szene.' });
    // eine laufende Szene lässt sich weder ändern noch löschen
    expect(s.api.deleteScene(R1, a)).toEqual({ ok: false, text: 'Die Szene läuft gerade.' });
    release();
    expect(await first).toEqual({ ok: true, text: '1 von 1 geschaltet' });
    expect(s.calls).toHaveLength(1);

    s.env.onSwitch = undefined;
    s.env.connected = false;
    expect(await s.api.runScene(R1, b)).toEqual({ ok: false, text: 'Nicht ausgeführt: Relay nicht erreichbar.' });
    s.env.connected = true;
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    expect(await s.api.runScene(R1, b)).toEqual({
      ok: false,
      text: 'Nicht ausgeführt: der Server ist nicht mehr der aktive.',
    });
    expect(s.calls).toHaveLength(1);
  });

  it('[AK Szenen] Verbindungsabbruch, neue Verbindung, Serverwechsel und Beenden brechen vor dem nächsten Schalter ab', async () => {
    for (const [what, text] of [
      ['getrennt', '1 von 3 geschaltet, abgebrochen: Relay nicht erreichbar'],
      ['neu verbunden', '1 von 3 geschaltet, abgebrochen: die Verbindung wurde neu aufgebaut'],
      ['Serverwechsel', '1 von 3 geschaltet, abgebrochen: der Server ist nicht mehr der aktive'],
      ['beendet', '1 von 3 geschaltet, abgebrochen: die App wird beendet'],
    ] as const) {
      const s = setup();
      const id = s.scene('Alle', [
        ['1', true],
        ['2', true],
        ['3', true],
      ]);
      // während des Abstands nach dem ersten Schalter
      s.env.onSleep = () => {
        if (what === 'getrennt') s.env.connected = false;
        if (what === 'neu verbunden') s.env.connection = 2;
        if (what === 'Serverwechsel') s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
        if (what === 'beendet') s.auto.stop();
      };
      expect(await s.api.runScene(R1, id), what).toEqual({ ok: false, text });
      // nach dem Abbruch ging keine Anfrage mehr hinaus, schon gar nicht an den anderen Server
      expect(s.calls, what).toEqual([`${R1} 1 an`]);
      expect(s.events.at(-1)!.text, what).toBe(`Szene „Alle“: ${text}`);
    }
  });
});

describe('RCP-0042 Regeln', () => {
  const alarmRule = (s: ReturnType<typeof setup>, entityId: string | null = '10', extra: Partial<RuleInput> = {}) => {
    const sceneId = s.scene('Abwehr', [
      ['3', true],
      ['1', true],
    ]);
    return s.rule({ trigger: { type: 'alarm', entityId }, action: { type: 'scene', sceneId }, ...extra });
  };

  it('[AK Regeln] anlegen als Satz, an/aus, löschen; Eingaben werden geprüft', () => {
    const s = setup();
    const sceneId = s.scene('Abwehr', [['3', true]]);
    const id = s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'scene', sceneId } });
    s.rule({ trigger: { type: 'alarm', entityId: null }, action: { type: 'switch', entityId: '1', on: true } });
    s.rule({ trigger: { type: 'night' }, action: { type: 'switch', entityId: '1', on: true } });
    s.rule({ trigger: { type: 'day' }, action: { type: 'switch', entityId: '1', on: false } });
    s.rule({
      trigger: { type: 'clock', minute: 18 * 60 + 30, days: [5, 1, 2, 3, 4] },
      action: { type: 'scene', sceneId },
    });
    s.rule({ trigger: { type: 'away', markerId: 5, radius: 80 }, action: { type: 'switch', entityId: '3', on: true } });
    s.rule({
      trigger: { type: 'back', markerId: 5, radius: 80 },
      action: { type: 'switch', entityId: '3', on: false },
    });
    expect(s.api.state().rules.map((r) => r.text)).toEqual([
      'Wenn der Alarm „Alarm Kern“ auslöst, dann Szene „Abwehr“ ausführen',
      'Wenn irgendein Alarm auslöst, dann „Licht“ einschalten',
      'Wenn im Spiel die Nacht beginnt, dann „Licht“ einschalten',
      'Wenn im Spiel der Tag beginnt, dann „Licht“ ausschalten',
      'Um 18:30 Uhr (Mo–Fr), dann Szene „Abwehr“ ausführen',
      'Wenn niemand vom Team mehr näher als 80 m an „Basis“ ist, dann „Turret“ einschalten',
      'Wenn wieder jemand vom Team näher als 80 m an „Basis“ ist, dann „Turret“ ausschalten',
    ]);
    expect(s.api.state().rules[0]).toMatchObject({ id, enabled: true, problem: null, last: null, cooldownSec: 60 });
    expect(s.api.state().markers).toEqual([{ id: 5, name: 'Basis', grid: 'D4' }]);

    const ok = {
      trigger: { type: 'day' },
      action: { type: 'switch', entityId: '1', on: true },
      notify: false,
      cooldownSec: 60,
    };
    const bad = (patch: Record<string, unknown>) => s.api.saveRule(R1, null, { ...ok, ...patch });
    for (const patch of [
      { trigger: { type: 'switch', entityId: '1' } }, // Schalterwechsel ist kein Auslöser (keine Schleifen)
      { trigger: { type: 'alarm', entityId: '1' } }, // kein Smart Alarm
      { trigger: { type: 'alarm', entityId: '99' } },
      { trigger: { type: 'alarm' } },
      { trigger: { type: 'clock', minute: 1440, days: [1] } },
      { trigger: { type: 'clock', minute: 60.5, days: [1] } },
      { trigger: { type: 'clock', minute: 60, days: [] } },
      { trigger: { type: 'clock', minute: 60, days: [7] } },
      { trigger: { type: 'clock', minute: 60, days: [1, 1] } },
      { trigger: { type: 'away', markerId: 6, radius: 80 } }, // Marker unbekannt
      { trigger: { type: 'away', markerId: 5, radius: 5 } },
      { trigger: { type: 'back', markerId: 5, radius: 1001 } },
      { action: { type: 'scene', sceneId: 999 } },
      { action: { type: 'switch', entityId: '10', on: true } }, // Alarm ist kein Schalter
      { action: { type: 'switch', entityId: '1' } },
      { action: { type: 'camera', id: 'CAM1' } },
      { action: { type: 'chat', text: 'hi' } },
      { notify: 'ja' },
      { cooldownSec: 9 },
      { cooldownSec: 86_401 },
    ]) {
      expect(bad(patch), JSON.stringify(patch)).toMatchObject({ ok: false });
    }
    expect(s.api.saveRule('relay-2', null, ok)).toEqual({ ok: false, text: 'Das geht nur für den aktiven Server.' });
    expect(s.api.state().rules).toHaveLength(7);

    expect(s.api.setRuleEnabled(R1, id, false)).toEqual({ ok: true });
    expect(s.api.state().rules[0]!.enabled).toBe(false);
    expect(s.api.setRuleEnabled(R1, 999, true)).toMatchObject({ ok: false });
    // fehlt etwas, sagt die Regel es
    s.api.deleteScene(R1, sceneId);
    expect(s.api.state().rules[0]!.problem).toBe('Die Szene gibt es nicht mehr.');
    s.env.markers = [];
    expect(s.api.state().rules[5]!.problem).toBe('Den Marker gibt es nicht mehr (gelöscht oder neuer Wipe).');
    s.env.devices = s.env.devices.filter((d) => d.entityId !== '1');
    expect(s.api.state().rules[1]!.problem).toBe('Den Schalter gibt es in der App nicht mehr.');
    expect(s.api.deleteRule(R1, id)).toEqual({ ok: true });
    expect(s.api.deleteRule(R1, id)).toMatchObject({ ok: false });
    expect(s.api.state().rules).toHaveLength(6);
  });

  it('[AK Regeln] höchstens 30 Regeln je Server', () => {
    const s = setup();
    for (let i = 0; i < RULES_MAX; i++)
      s.rule({ trigger: { type: 'day' }, action: { type: 'switch', entityId: '1', on: true } });
    expect(
      s.api.saveRule(R1, null, {
        trigger: { type: 'day' },
        action: { type: 'switch', entityId: '1', on: true },
        notify: false,
        cooldownSec: 60,
      }),
    ).toEqual({ ok: false, text: `Höchstens ${RULES_MAX} Regeln je Server.` });
  });

  it('[AK Regeln] Alarm löst die Szene aus: Ereignis, Ergebnis an der Regel, Benachrichtigung; Abklingzeit', async () => {
    const s = setup();
    const id = alarmRule(s, '10', { notify: true });
    s.started();
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 1, 'Regel lief');
    expect(s.calls).toEqual([`${R1} 3 an`, `${R1} 1 an`]);
    expect(s.events).toEqual([
      {
        relayId: R1,
        kind: 'device',
        text: 'Regel (Alarm „Alarm Kern“): Szene „Abwehr“: 2 von 2 geschaltet',
        data: { type: 'rule', ruleId: id, ok: true },
      },
    ]);
    expect(s.notes).toEqual([
      { title: 'Regel: Alarm „Alarm Kern“', body: 'Szene „Abwehr“: 2 von 2 geschaltet · Server Eins', silent: false },
    ]);
    expect(s.api.state().rules[0]!.last).toEqual({
      at: s.time.t,
      ok: true,
      text: 'Szene „Abwehr“: 2 von 2 geschaltet',
    });

    // Push und Broadcast desselben Alarms, wiederholtes Auslösen: innerhalb der Abklingzeit nichts
    s.env.devices[2]!.on = false;
    s.auto.alarm(R1, '10');
    s.time.t += 59_999;
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(1);
    s.time.t += 1;
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 2, 'nach der Abklingzeit');
    expect(s.calls).toEqual([`${R1} 3 an`, `${R1} 1 an`, `${R1} 3 an`]);
  });

  it('[AK Regeln] bestimmter Alarm, irgendein Alarm, Push nach Namen; ausgeschaltete Regel', async () => {
    const s = setup();
    s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'switch', entityId: '1', on: true } });
    s.rule({ trigger: { type: 'alarm', entityId: null }, action: { type: 'switch', entityId: '2', on: true } });
    const off = s.rule({
      trigger: { type: 'alarm', entityId: null },
      action: { type: 'switch', entityId: '3', on: true },
    });
    s.api.setRuleEnabled(R1, off, false);
    s.started();
    // ein anderer Alarm: nur „irgendein Alarm“
    s.auto.alarm(R1, '11');
    await until(() => s.ruleEvents().length === 1, 'irgendein Alarm');
    expect(s.calls).toEqual([`${R1} 2 an`]);
    expect(s.ruleEvents()).toEqual(['Regel (Alarm): Tor eingeschaltet']);
    // Push mit dem Namen des Smart Alarms
    s.auto.pushAlarm(R1, 'Alarm Kern');
    await until(() => s.ruleEvents().length === 2, 'Alarm Kern');
    expect(s.calls).toEqual([`${R1} 2 an`, `${R1} 1 an`]);
    // Push eines anderen Servers: nichts
    s.time.t += 61_000;
    s.auto.pushAlarm('relay-2', 'Alarm Kern');
    s.auto.alarm('relay-2', '10');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(2);
    // Push mit frei gewähltem Titel: nur „irgendein Alarm“; passt der Zustand schon, wird nicht geschaltet
    s.auto.pushAlarm(R1, 'Jemand an der Tür');
    await until(() => s.ruleEvents().length === 3, 'freier Titel');
    expect(s.ruleEvents()[2]).toBe('Regel (Alarm): Tor war schon an');
    expect(s.calls).toHaveLength(2);
  });

  it('[AK Sicherheitsnetz] Schonzeit nach dem Start, keine Verbindung, anderer Server, vor dem Start: nichts wird geschaltet', async () => {
    const s = setup();
    alarmRule(s);
    // vor `start()` läuft nie eine Regel
    s.auto.alarm(R1, '10');
    expect(s.api.state().rules[0]!.last).toMatchObject({
      ok: false,
      text: 'Nicht ausgeführt: Schonzeit nach dem Start der App.',
    });
    s.auto.start();
    expect(s.api.state().graceUntil).toBe(T0 + GRACE_MS);
    s.time.t += GRACE_MS - 1;
    s.auto.alarm(R1, '10');
    expect(s.api.state().rules[0]!.last!.text).toBe('Nicht ausgeführt: Schonzeit nach dem Start der App.');
    s.time.t += 1;
    expect(s.api.state().graceUntil).toBeNull();
    s.env.connected = false;
    s.auto.alarm(R1, '10');
    expect(s.api.state().rules[0]!.last!.text).toBe('Nicht ausgeführt: keine Verbindung.');
    s.env.connected = true;
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.calls).toEqual([]);
    expect(s.events).toEqual([]);
    // erst jetzt, mit Verbindung zum eigenen Server
    s.env.active = { relayId: R1, name: 'Server Eins' };
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 1, 'Regel lief');
    expect(s.calls).toHaveLength(2);
  });

  it('[AK Sicherheitsnetz] globale Bremse: nach 6 Ausführungen in einer Minute Pause mit Ereignis; fortsetzen', async () => {
    const s = setup();
    for (let i = 0; i < RULES_PER_MINUTE + 2; i++) {
      s.rule({
        trigger: { type: 'alarm', entityId: null },
        action: { type: 'switch', entityId: '1', on: true },
        cooldownSec: 10,
      });
    }
    s.env.devices[0]!.on = true; // nichts zu schalten: es zählt die Ausführung
    s.started();
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === RULES_PER_MINUTE, 'sechs Regeln');
    expect(s.events.filter((e) => e.data.type === 'rules-paused').map((e) => e.text)).toEqual([
      'Regeln pausiert: mehr als 6 Ausführungen in einer Minute',
    ]);
    expect(s.notes.map((n) => n.title)).toEqual(['Regeln pausiert']);
    expect(s.api.state().paused).toEqual({ until: s.time.t + PAUSE_MS });
    expect(s.api.state().rules.map((r) => r.last?.text)).toEqual([
      ...Array.from({ length: RULES_PER_MINUTE }, () => 'Licht war schon an'),
      'Nicht ausgeführt: Regeln sind pausiert.',
      'Nicht ausgeführt: Regeln sind pausiert.',
    ]);
    // während der Pause läuft nichts
    s.time.t += 61_000;
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(RULES_PER_MINUTE);
    // von Hand fortsetzen
    expect(s.api.resumeRules()).toEqual({ ok: true });
    expect(s.api.state().paused).toBeNull();
    expect(s.events.at(-1)!.text).toBe('Regeln laufen wieder');
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 2 * RULES_PER_MINUTE, 'wieder sechs');
    // die Pause endet nach 10 Minuten von selbst
    expect(s.api.state().paused).not.toBeNull();
    s.time.t += PAUSE_MS;
    s.auto.tick();
    expect(s.api.state().paused).toBeNull();
    expect(s.events.filter((e) => e.data.type === 'rules-resumed')).toHaveLength(2);
  });

  it('[AK Sicherheitsnetz] scheitert die Aktion, steht der Grund an der Regel; fehlende Szene', async () => {
    const s = setup();
    const id = alarmRule(s);
    s.rule({ trigger: { type: 'alarm', entityId: '11' }, action: { type: 'switch', entityId: '2', on: true } });
    s.started();
    s.env.onSwitch = () => ({ ok: false, text: 'Nicht geschaltet: Der Server antwortet nicht.' });
    s.auto.alarm(R1, '11');
    await until(() => s.ruleEvents().length === 1, 'gescheitert');
    expect(s.api.state().rules[1]!.last).toMatchObject({ ok: false, text: 'Tor: Der Server antwortet nicht' });
    s.api.deleteScene(R1, s.api.state().scenes[0]!.id);
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 2, 'Szene fehlt');
    expect(s.api.state().rules.find((r) => r.id === id)!.last).toMatchObject({
      ok: false,
      text: 'Die Szene gibt es nicht mehr.',
    });
  });
});

describe('RCP-0042 Tag und Nacht', () => {
  const sample = (at: number, time: number, relayId = R1) => ({ relayId, at, time, sunrise: 7, sunset: 20 });

  it('[AK Tag/Nacht] Übergang genau einmal; der erste Stand, eine Lücke und ein anderer Server werden nur übernommen', () => {
    const w = createPhaseWatch();
    // Start mitten in der Nacht: nichts nachholen
    expect(w.feed(sample(0, 22))).toBeNull();
    expect(w.feed(sample(30_000, 23.5))).toBeNull();
    expect(w.feed(sample(60_000, 6.9))).toBeNull();
    expect(w.feed(sample(90_000, 7.1))).toBe('day');
    expect(w.feed(sample(120_000, 7.4))).toBeNull();
    expect(w.feed(sample(150_000, 20))).toBe('night');
    // alte Probe (über 2 min): der Wechsel in der Lücke löst nichts aus
    expect(w.feed(sample(150_000 + 120_001, 8))).toBeNull();
    expect(w.feed(sample(300_000, 21))).toBe('night');
    // anderer Server: nur übernehmen
    expect(w.feed(sample(330_000, 9, 'relay-2'))).toBeNull();
    expect(w.feed(sample(360_000, 21, 'relay-2'))).toBe('night');
    // unsinnige Werte verwerfen den Stand
    expect(w.feed({ relayId: 'relay-2', at: 390_000, time: 9, sunrise: 20, sunset: 7 })).toBeNull();
    expect(w.feed(sample(420_000, 9, 'relay-2'))).toBeNull();
    expect(w.feed({ relayId: 'relay-2', at: 450_000, time: Number.NaN, sunrise: 7, sunset: 20 })).toBeNull();
  });

  it('[AK Tag/Nacht] die Regeln schalten beim Wechsel', async () => {
    const s = setup();
    s.rule({ trigger: { type: 'night' }, action: { type: 'switch', entityId: '1', on: true } });
    s.rule({ trigger: { type: 'day' }, action: { type: 'switch', entityId: '1', on: false } });
    s.started();
    const feed = (time: number) => {
      s.time.t += 30_000;
      s.auto.gameTime({ ...sample(s.time.t, time), connectionId: 1, phase: time >= 7 && time < 20 ? 'day' : 'night' });
    };
    feed(19.5);
    feed(19.9);
    await sleep(10);
    expect(s.calls).toEqual([]);
    feed(20.1);
    await until(() => s.ruleEvents().length === 1, 'Nacht');
    expect(s.ruleEvents()).toEqual(['Regel (Nacht beginnt): Licht eingeschaltet']);
    feed(20.5);
    feed(6.5);
    feed(7.2);
    await until(() => s.ruleEvents().length === 2, 'Tag');
    expect(s.calls).toEqual([`${R1} 1 an`, `${R1} 1 aus`]);
  });
});

describe('RCP-0042 Zeitpläne', () => {
  const local = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).getTime();

  it('[AK Zeitpläne] fällig genau einmal je Tag, nur an den gewählten Wochentagen, nicht nachgeholt', () => {
    // Donnerstag, 10.12.2026
    const at = local(2026, 12, 10, 18, 30);
    const minute = 18 * 60 + 30;
    const all = [0, 1, 2, 3, 4, 5, 6];
    expect(lastOccurrence(at + 1_000, minute)).toEqual({ at, day: 4 });
    expect(lastOccurrence(at - 1_000, minute)).toEqual({ at: at - 24 * 3_600_000, day: 3 });
    expect(clockDue(at - 5_000, at - 1, minute, all)).toBe(false);
    expect(clockDue(at - 5_000, at, minute, all)).toBe(true);
    expect(clockDue(at - 5_000, at + 2_000, minute, all)).toBe(true);
    // schon geprüft: kein zweites Mal
    expect(clockDue(at + 2_000, at + 7_000, minute, all)).toBe(false);
    // falscher Wochentag
    expect(clockDue(at - 5_000, at, minute, [1, 2, 3, 5])).toBe(false);
    expect(clockDue(at - 5_000, at, minute, [4])).toBe(true);
    // die App hing oder der PC schlief länger als 90 s: nicht nachholen
    expect(clockDue(at - 3_600_000, at + 90_000, minute, all)).toBe(true);
    expect(clockDue(at - 3_600_000, at + 90_001, minute, all)).toBe(false);
  });

  it('[AK Zeitpläne] Sommerzeit: fehlende Stunde fällt auf den ersten Zeitpunkt danach, doppelte Stunde zählt einmal', () => {
    const all = [0, 1, 2, 3, 4, 5, 6];
    const minute = 2 * 60 + 30;
    // 29.03.2026: 02:00 → 03:00 (MEZ → MESZ); 02:30 gibt es nicht
    const spring = Date.parse('2026-03-29T01:00:00Z'); // 03:00 MESZ, der Augenblick nach dem Sprung
    expect(clockDue(spring - 5_000, spring, minute, all)).toBe(false);
    const moved = Date.parse('2026-03-29T01:30:00Z'); // 03:30 MESZ
    expect(lastOccurrence(moved, minute)).toEqual({ at: moved, day: 0 });
    expect(clockDue(moved - 5_000, moved, minute, all)).toBe(true);
    // am Tag danach wieder um 02:30
    const next = local(2026, 3, 30, 2, 30);
    expect(next).toBe(Date.parse('2026-03-30T00:30:00Z'));
    expect(clockDue(next - 5_000, next, minute, all)).toBe(true);

    // 25.10.2026: 03:00 → 02:00 (MESZ → MEZ); 02:30 gibt es zweimal
    const first = Date.parse('2026-10-25T00:30:00Z'); // 02:30 MESZ
    const second = Date.parse('2026-10-25T01:30:00Z'); // 02:30 MEZ
    expect(clockDue(first - 5_000, first, minute, all)).toBe(true);
    expect(clockDue(second - 5_000, second, minute, all)).toBe(false);
    // 18:30 bleibt 18:30 Ortszeit, vor und nach der Umstellung
    expect(lastOccurrence(Date.parse('2026-10-24T20:00:00Z'), 18 * 60 + 30).at).toBe(
      Date.parse('2026-10-24T16:30:00Z'),
    );
    expect(lastOccurrence(Date.parse('2026-10-25T20:00:00Z'), 18 * 60 + 30).at).toBe(
      Date.parse('2026-10-25T17:30:00Z'),
    );
  });

  it('[AK Zeitpläne] die Regel läuft über `tick()`; ein Start nach der Uhrzeit holt nichts nach', async () => {
    const s = setup();
    const at = local(2026, 12, 10, 18, 30);
    s.rule({
      trigger: { type: 'clock', minute: 18 * 60 + 30, days: [4] },
      action: { type: 'switch', entityId: '1', on: true },
    });
    s.time.t = at - 60_000;
    s.started();
    for (let i = 0; i < 4; i++) {
      s.time.t += 5_000;
      s.auto.tick();
    }
    await sleep(10);
    expect(s.calls).toEqual([]);
    s.time.t = at + 2_000;
    s.auto.tick();
    s.time.t += 5_000;
    s.auto.tick();
    await until(() => s.ruleEvents().length === 1, 'Zeitplan');
    expect(s.ruleEvents()).toEqual(['Regel (18:30 Uhr, Do): Licht eingeschaltet']);
    expect(s.calls).toEqual([`${R1} 1 an`]);

    // App startet eine Minute nach der Uhrzeit: nichts
    const late = setup();
    late.rule({
      trigger: { type: 'clock', minute: 18 * 60 + 30, days: [4] },
      action: { type: 'switch', entityId: '1', on: true },
    });
    late.time.t = at + 10_000;
    late.auto.start();
    late.time.t += GRACE_MS;
    late.auto.tick();
    await sleep(10);
    expect(late.calls).toEqual([]);
    expect(late.api.state().rules[0]!.last).toBeNull();
    // fällt die Uhrzeit in die Schonzeit, schaltet die Regel nicht
    const grace = setup();
    grace.rule({
      trigger: { type: 'clock', minute: 18 * 60 + 30, days: [4] },
      action: { type: 'switch', entityId: '1', on: true },
    });
    grace.time.t = at - 10_000;
    grace.auto.start();
    grace.time.t = at + 1_000;
    grace.auto.tick();
    await sleep(10);
    expect(grace.calls).toEqual([]);
    expect(grace.api.state().rules[0]!.last!.text).toBe('Nicht ausgeführt: Schonzeit nach dem Start der App.');
  });
});

describe('RCP-0042 Spielernähe', () => {
  it('[AK Spielernähe] nur wer online und am Leben ist, zählt; ohne Position taugt der Stand nicht', () => {
    expect(nearest([member('1', 1000, 1030), member('2', 1400, 1000)], 1000, 1000)).toBe(30);
    expect(nearest([member('1', 1000, 1030, false), member('2', 1000, 1010, true, false)], 1000, 1000)).toBeNull();
    expect(nearest([], 1000, 1000)).toBeNull();
    expect(nearest([member('1', 1000, 1030), member('2', null, null)], 1000, 1000)).toBeUndefined();
    // offline ohne Position stört nicht
    expect(nearest([member('1', 1000, 1030), member('2', null, null, false)], 1000, 1000)).toBe(30);
  });

  it('[AK Spielernähe] Hysterese und Mindestdauer: kein Flattern am Rand, „alle weg“ erst nach 60 s, „zurück“ sofort', () => {
    let state: Presence | undefined;
    let t = 0;
    const step = (distance: number | null, dt = 15_000) => {
      t += dt;
      const r = presenceStep(state, t, distance, 80);
      state = r.state;
      return r.event;
    };
    // erster Stand: nur übernehmen
    expect(step(20)).toBeNull();
    expect(state!.status).toBe('present');
    // am Rand hin und her (Umkreis 80 m, „weg“ erst über 100 m): nichts
    for (const d of [85, 79, 99, 81, 100]) expect(step(d)).toBeNull();
    // draußen, aber kürzer als 60 s, dann wieder da
    expect(step(150)).toBeNull();
    expect(step(150)).toBeNull();
    expect(step(90)).toBeNull();
    // draußen: die 60 s beginnen neu
    expect(step(150)).toBeNull();
    expect(step(null)).toBeNull();
    expect(step(300)).toBeNull();
    expect(step(300)).toBeNull();
    expect(step(300)).toBe('away');
    expect(t - 0).toBeGreaterThanOrEqual(AWAY_DWELL_MS);
    expect(step(300)).toBeNull();
    // zwischen Umkreis und Hysterese gilt weiter „weg“
    expect(step(90)).toBeNull();
    expect(step(80)).toBe('back');
    expect(step(60)).toBeNull();
    // Lücke über 60 s (keine frischen Daten): der Stand wird nur übernommen, auch wenn inzwischen alle weg sind
    expect(step(500, 60_001)).toBeNull();
    expect(state!.status).toBe('away');
    expect(step(500)).toBeNull();
    expect(step(10)).toBe('back');
  });

  it('[AK Spielernähe] die Regeln schalten bei „alle weg“ und „jemand zurück“; ohne Marker oder brauchbaren Stand nichts', async () => {
    const s = setup();
    s.rule({
      trigger: { type: 'away', markerId: 5, radius: 80 },
      action: { type: 'switch', entityId: '3', on: true },
      cooldownSec: 10,
    });
    s.rule({
      trigger: { type: 'back', markerId: 5, radius: 80 },
      action: { type: 'switch', entityId: '3', on: false },
      cooldownSec: 10,
    });
    s.started();
    const team = (...members: TeamMemberSummary[]) => {
      s.time.t += 15_000;
      s.auto.team(R1, members);
    };
    const home = member('1', 1010, 1010);
    const far = member('1', 2000, 2000);
    team(home, member('2', 1900, 1900));
    team(far, member('2', 1900, 1900));
    // ein Stand ohne Position eines Anwesenden zählt nicht
    team(far, member('2', null, null));
    team(far);
    team(far);
    await sleep(10);
    expect(s.calls).toEqual([]);
    // 60 s nach dem ersten leeren Stand
    team(far);
    await until(() => s.ruleEvents().length === 1, 'alle weg');
    expect(s.ruleEvents()).toEqual(['Regel (alle weg von „Basis“): Turret eingeschaltet']);
    // tot in der Basis zählt nicht als anwesend; offline auch nicht
    team(member('1', 1010, 1010, true, false), member('2', 1005, 1005, false));
    await sleep(10);
    expect(s.calls).toHaveLength(1);
    team(home);
    await until(() => s.ruleEvents().length === 2, 'jemand zurück');
    expect(s.calls).toEqual([`${R1} 3 an`, `${R1} 3 aus`]);

    // Marker gelöscht (oder neuer Wipe): nichts, und danach beginnt die Anwesenheit neu
    s.env.markers = [];
    for (let i = 0; i < 8; i++) team(far);
    s.env.markers = [{ id: 5, name: 'Basis', grid: 'D4', x: 1000, y: 1000 }];
    team(far);
    team(far);
    // Team-Stand eines anderen Servers: nichts
    s.auto.team('relay-2', [home]);
    await sleep(10);
    expect(s.calls).toHaveLength(2);
    // Karte noch nicht bekannt: eine neue Regel lässt sich nicht anlegen
    s.env.markers = undefined;
    expect(
      s.api.saveRule(R1, null, {
        trigger: { type: 'away', markerId: 5, radius: 80 },
        action: { type: 'switch', entityId: '3', on: true },
        notify: false,
        cooldownSec: 60,
      }),
    ).toEqual({ ok: false, text: 'Die Karte dieses Servers ist noch nicht bekannt (keine Verbindung).' });
    expect(s.api.state().markers).toBeNull();
  });
});

describe('RCP-0042 Globale Hotkeys', () => {
  it('[AK Hotkeys] Standard: keine; zuweisen meldet an, Konflikt und fremd belegte Kombination werden gemeldet', () => {
    const s = setup({ taken: ['Ctrl+Alt+X'] });
    s.auto.start();
    const a = s.scene('A', [['1', true]]);
    expect(s.port.registered()).toEqual([]);
    expect(s.api.state()).toMatchObject({ hotkeys: true, scenes: [{ hotkey: null, hotkeyState: 'none' }] });
    const step = [{ entityId: '1', on: true }];
    expect(s.api.saveScene(R1, a, { name: 'A', steps: step, hotkey: 'Alt+Ctrl+K' })).toEqual({ ok: true });
    expect(s.port.registered()).toEqual(['Ctrl+Alt+K']);
    expect(s.api.state().scenes[0]).toMatchObject({ hotkey: 'Ctrl+Alt+K', hotkeyState: 'active' });
    // dieselbe Kombination für eine zweite Szene
    expect(s.api.saveScene(R1, null, { name: 'B', steps: step, hotkey: 'Ctrl+Alt+K' })).toEqual({
      ok: false,
      text: 'Die Tastenkombination gehört schon zur Szene „A“.',
    });
    // vom System abgelehnt: gespeichert, aber als fehlgeschlagen gezeigt
    expect(s.api.saveScene(R1, null, { name: 'B', steps: step, hotkey: 'Ctrl+Alt+X' })).toEqual({
      ok: true,
      text: 'Gespeichert. Die Tastenkombination ließ sich nicht anmelden (von einem anderen Programm belegt?).',
    });
    expect(s.api.state().scenes[1]).toMatchObject({ hotkey: 'Ctrl+Alt+X', hotkeyState: 'failed' });
    for (const bad of ['K', 'Ctrl+C', 'F5', 'Ctrl+Alt+Enter', 7]) {
      expect(s.api.saveScene(R1, null, { name: 'C', steps: step, hotkey: bad })).toMatchObject({ ok: false });
    }
    // Hotkey entfernen bzw. Szene löschen meldet ab
    expect(s.api.saveScene(R1, a, { name: 'A', steps: step, hotkey: null })).toEqual({ ok: true });
    expect(s.port.registered()).toEqual([]);
    s.api.saveScene(R1, a, { name: 'A', steps: step, hotkey: 'F13' });
    expect(s.port.registered()).toEqual(['F13']);
    s.api.deleteScene(R1, a);
    expect(s.port.registered()).toEqual([]);
  });

  it('[AK Hotkeys] Druck führt die Szene aus und meldet das Ergebnis; Abklingzeit; Ton einstellbar', async () => {
    const s = setup();
    s.auto.start();
    s.scene('Tor zu', [['2', true]], 'Ctrl+Alt+K');
    expect(s.port.press('Ctrl+Alt+K')).toBe(true);
    await until(() => s.notes.length === 1, 'Rückmeldung');
    expect(s.calls).toEqual([`${R1} 2 an`]);
    // Standard: Benachrichtigung ohne Ton
    expect(s.notes).toEqual([{ title: 'Szene „Tor zu“', body: '1 von 1 geschaltet', silent: true }]);
    expect(s.events.at(-1)).toMatchObject({
      text: 'Szene „Tor zu“ (Hotkey): 1 von 1 geschaltet',
      data: { origin: 'hotkey' },
    });
    // gehaltene Taste: innerhalb der Abklingzeit nichts
    s.env.devices[1]!.on = false;
    s.port.press('Ctrl+Alt+K');
    s.time.t += HOTKEY_COOLDOWN_MS - 1;
    s.port.press('Ctrl+Alt+K');
    await sleep(20);
    expect(s.calls).toHaveLength(1);
    s.time.t += 1;
    expect(s.api.setOptions({ hotkeySound: true })).toMatchObject({ hotkeyNotify: true, hotkeySound: true });
    s.port.press('Ctrl+Alt+K');
    await until(() => s.notes.length === 2, 'zweite Rückmeldung');
    expect(s.notes[1]!.silent).toBe(false);
    // ohne Verbindung: die Rückmeldung sagt es
    s.time.t += HOTKEY_COOLDOWN_MS;
    s.env.connected = false;
    s.port.press('Ctrl+Alt+K');
    await until(() => s.notes.length === 3, 'dritte Rückmeldung');
    expect(s.notes[2]!.body).toBe('Nicht ausgeführt: Relay nicht erreichbar.');
    // Rückmeldung aus
    s.env.connected = true;
    s.time.t += HOTKEY_COOLDOWN_MS;
    s.api.setOptions({ hotkeyNotify: false });
    s.env.devices[1]!.on = false;
    s.port.press('Ctrl+Alt+K');
    await until(() => s.calls.length === 3, 'dritte Schaltung');
    await sleep(10);
    expect(s.notes).toHaveLength(3);
  });

  it('[AK Hotkeys] angemeldet sind nur die Hotkeys des aktiven Servers; `stop()` meldet alle ab', () => {
    const s = setup();
    s.auto.start();
    s.scene('A', [['1', true]], 'Ctrl+Alt+K');
    expect(s.port.registered()).toEqual(['Ctrl+Alt+K']);
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.auto.tick();
    expect(s.port.registered()).toEqual([]);
    s.env.active = { relayId: R1, name: 'Server Eins' };
    s.auto.tick();
    expect(s.port.registered()).toEqual(['Ctrl+Alt+K']);
    s.auto.stop();
    expect(s.port.registered()).toEqual([]);
    // nach dem Ende tut ein Druck nichts mehr
    expect(s.port.press('Ctrl+Alt+K')).toBe(false);
    expect(s.calls).toEqual([]);
  });

  it('[AK Hotkeys] ohne Port gibt es keine Hotkeys', () => {
    const s = setup({ noHotkeys: true });
    expect(s.api.state().hotkeys).toBe(false);
    expect(s.api.saveScene(R1, null, { name: 'A', steps: [{ entityId: '1', on: true }], hotkey: 'F13' })).toEqual({
      ok: false,
      text: 'Hotkeys stehen hier nicht zur Verfügung.',
    });
  });
});

describe('RCP-0042 Oil-Rig-Timer', () => {
  it('[AK Oil Rig] markierter Smart Alarm startet den Countdown mit Vorwarnungen; Mehrfachauslösung startet keinen zweiten', () => {
    const s = setup();
    s.started();
    expect(s.api.setOilRig(R1, '1', 'large')).toEqual({
      ok: false,
      text: 'Das Gerät ist kein Smart Alarm dieses Servers.',
    });
    expect(s.api.setOilRig(R1, '11', 'riesig')).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    expect(s.api.setOilRig('relay-2', '11', 'large')).toMatchObject({ ok: false });
    expect(s.api.setOilRig(R1, '11', 'large')).toEqual({ ok: true });
    expect(s.api.state().oilRigs).toEqual([{ entityId: '11', kind: 'large' }]);
    expect(s.api.state().options).toMatchObject({ oilMinutes: 15, oilWarn: [10, 5] });
    // ein anderer Alarm startet nichts
    s.auto.alarm(R1, '10');
    expect(s.timers).toEqual([]);
    s.auto.alarm(R1, '11');
    expect(s.timers).toEqual([{ id: 1, relayId: R1, name: 'Oil Rig (groß)', endsAt: s.time.t + 15 * 60_000 }]);
    // Push und Broadcast, erneutes Auslösen während des Countdowns: kein zweiter Timer
    s.auto.pushAlarm(R1, 'Funk Oil');
    s.time.t += 3 * 60_000;
    s.auto.alarm(R1, '11');
    expect(s.timers).toHaveLength(1);
    s.auto.tick();
    expect(s.notes).toEqual([]);
    // 10 Minuten vor Ablauf
    s.time.t += 2 * 60_000 + 1_000;
    s.auto.tick();
    s.auto.tick();
    expect(s.notes).toEqual([{ title: 'Oil Rig (groß): Kiste in 10 min offen', body: '', silent: false }]);
    expect(s.said).toEqual(['Oil Rig (groß): Kiste in 10 min offen']);
    expect(s.events.at(-1)).toEqual({
      relayId: R1,
      kind: 'timer',
      text: 'Oil Rig (groß): Kiste in 10 min offen',
      data: { type: 'oilrig', minutes: 10 },
    });
    s.time.t += 5 * 60_000;
    s.auto.tick();
    expect(s.said).toEqual(['Oil Rig (groß): Kiste in 10 min offen', 'Oil Rig (groß): Kiste in 5 min offen']);
    // abgelaufen (den Ablauf meldet der Timer selbst): danach startet die nächste Auslösung wieder
    s.time.t += 5 * 60_000;
    s.timers.length = 0;
    s.auto.tick();
    s.auto.alarm(R1, '11');
    expect(s.timers).toHaveLength(1);
    expect(s.notes).toHaveLength(2);
  });

  it('[AK Oil Rig] Dauer und Vorwarnungen einstellbar; abgebrochener Timer warnt nicht; verspätete Vorwarnung entfällt', () => {
    const s = setup();
    s.started();
    s.api.setOilRig(R1, '11', 'small');
    // Vorwarnungen liegen vor dem Ablauf, absteigend, höchstens drei
    expect(s.api.setOptions({ oilMinutes: 8, oilWarn: [3, 9, 6, 3, 1, 2] })).toMatchObject({
      oilMinutes: 8,
      oilWarn: [6, 3, 2],
    });
    for (const bad of [
      { oilMinutes: 0 },
      { oilMinutes: 61 },
      { oilMinutes: 2.5 },
      { oilWarn: ['5'] },
      { oilWarn: 5 },
      null,
      'x',
    ]) {
      expect(s.api.setOptions(bad)).toMatchObject({ oilMinutes: 8, oilWarn: [6, 3, 2] });
    }
    s.auto.alarm(R1, '11');
    expect(s.timers[0]).toMatchObject({ name: 'Oil Rig (klein)', endsAt: s.time.t + 8 * 60_000 });
    // die App hing: die 6-Minuten-Warnung käme über eine Minute zu spät und entfällt, die für 3 Minuten kommt
    s.time.t += 5 * 60_000 + 1_000;
    s.auto.tick();
    expect(s.notes.map((n) => n.title)).toEqual(['Oil Rig (klein): Kiste in 3 min offen']);
    // vom Nutzer abgebrochen: keine weitere Vorwarnung
    s.timers.length = 0;
    s.time.t += 60_000;
    s.auto.tick();
    expect(s.notes).toHaveLength(1);
    // Markierung aufheben: der Alarm startet nichts mehr
    expect(s.api.setOilRig(R1, '11', null)).toEqual({ ok: true });
    s.auto.alarm(R1, '11');
    expect(s.timers).toEqual([]);
  });

  it('[AK Oil Rig] kein Raid: „irgendein Alarm“ meint den Empfänger nicht; scheitert der Timer, steht es im Protokoll', async () => {
    const s = setup();
    s.rule({ trigger: { type: 'alarm', entityId: null }, action: { type: 'switch', entityId: '3', on: true } });
    s.api.setOilRig(R1, '11', 'large');
    s.started();
    s.env.timerFail = 'Höchstens 20 Timer gleichzeitig.';
    s.auto.alarm(R1, '11');
    await sleep(20);
    expect(s.calls).toEqual([]);
    expect(s.events.map((e) => e.text)).toEqual([
      'Oil Rig (groß): Timer nicht gestartet (Höchstens 20 Timer gleichzeitig)',
    ]);
    // Alarm eines anderen Servers (Push): kein Timer
    s.env.timerFail = undefined;
    s.auto.alarm('relay-2', '11');
    expect(s.timers).toEqual([]);
  });
});

describe('RCP-0042 Speicher und Brücke', () => {
  it('[AK Speicher] Szenen, Regeln und Einstellungen überstehen den Neustart; Unlesbares fällt weg', () => {
    const s = setup();
    const sceneId = s.scene('Abend', [['1', true]], 'Ctrl+Alt+K');
    s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'scene', sceneId } });
    s.api.setOilRig(R1, '11', 'small');
    s.api.setOptions({ oilMinutes: 12 });
    const again = setup({ db: s.db });
    expect(again.api.state()).toMatchObject({
      scenes: [{ id: sceneId, name: 'Abend', hotkey: 'Ctrl+Alt+K' }],
      rules: [{ text: 'Wenn der Alarm „Alarm Kern“ auslöst, dann Szene „Abend“ ausführen', enabled: true }],
      oilRigs: [{ entityId: '11', kind: 'small' }],
      options: { oilMinutes: 12, oilWarn: [10, 5] },
    });
    // neue IDs kollidieren nicht mit alten
    expect(again.scene('Neu', [['2', true]])).toBeGreaterThan(sceneId + 1);

    // fremde Hand an der Datenbank: nur was der Form entspricht, bleibt
    const store = createStore(s.db);
    store.write('desktopAutomation', {
      nextId: 'x',
      scenes: [
        { id: 3, relayId: R1, name: 'Gut', steps: [{ entityId: '1', on: true }], hotkey: 'K' },
        {
          id: 4,
          relayId: R1,
          name: 'Ok',
          steps: [{ entityId: '1', on: true }],
          hotkey: null,
          last: { at: 1, ok: true, text: 'x' },
        },
        { id: 'x', relayId: R1, name: 'Ohne ID', steps: [{ entityId: '1', on: true }], hotkey: null },
        'Müll',
        null,
      ],
      rules: [
        {
          id: 5,
          relayId: R1,
          trigger: { type: 'reboot' },
          action: { type: 'scene', sceneId: 4 },
          notify: false,
          cooldownSec: 60,
        },
      ],
      oilRigs: [{ relayId: R1, entityId: '11', kind: 'riesig' }],
      options: { oilMinutes: 999, hotkeySound: 'ja' },
    });
    const cleaned = setup({ db: s.db });
    expect(cleaned.api.state()).toMatchObject({
      scenes: [{ id: 4, name: 'Ok', last: { at: 1, ok: true, text: 'x' } }],
      rules: [],
      oilRigs: [],
      options: { hotkeyNotify: true, hotkeySound: false, oilMinutes: 15, oilWarn: [10, 5] },
    });
    expect(cleaned.scene('Danach', [['1', true]])).toBe(5);
    store.write('desktopAutomation', 'kaputt');
    expect(setup({ db: s.db }).api.state().scenes).toEqual([]);
  });

  it('[AK Zustand] ohne aktiven Server leer; Szenen eines anderen Servers erscheinen nicht', () => {
    const s = setup();
    s.scene('Abend', [['1', true]]);
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    expect(s.api.state()).toMatchObject({ server: 'Server Zwei', relayId: 'relay-2', scenes: [], rules: [] });
    s.env.active = undefined;
    expect(s.api.state()).toMatchObject({
      server: null,
      relayId: null,
      scenes: [],
      rules: [],
      markers: null,
      oilRigs: [],
    });
  });

  it('[AK Brücke] prüft Kennungen und Typen, bevor etwas den Kern der App erreicht', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const rec =
      (name: string) =>
      (...args: unknown[]) => (calls.push([name, ...args]), { ok: true as const });
    const automation = {
      state: rec('state'),
      saveScene: rec('saveScene'),
      deleteScene: rec('deleteScene'),
      runScene: rec('runScene'),
      saveRule: rec('saveRule'),
      deleteRule: rec('deleteRule'),
      setRuleEnabled: rec('setRuleEnabled'),
      setOilRig: rec('setOilRig'),
      setOptions: rec('setOptions'),
      resumeRules: rec('resumeRules'),
    };
    let trusted = true;
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, { automation, trusted: () => trusted } as never);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    const bad = { ok: false, text: 'Ungültige Eingabe.' };
    expect(call(CHANNELS.saveScene, R1, null, { name: 'A' })).toEqual({ ok: true });
    expect(call(CHANNELS.saveScene, R1, 3, { name: 'A' })).toEqual({ ok: true });
    expect(call(CHANNELS.runScene, R1, 3)).toEqual({ ok: true });
    expect(call(CHANNELS.setRuleEnabled, R1, 3, false)).toEqual({ ok: true });
    expect(call(CHANNELS.setOilRig, R1, '11', 'large')).toEqual({ ok: true });
    expect(call(CHANNELS.setOilRig, R1, '11', null)).toEqual({ ok: true });
    expect(calls).toHaveLength(6);
    for (const args of [
      [CHANNELS.saveScene, '', null, {}],
      [CHANNELS.saveScene, R1, '3', {}],
      [CHANNELS.saveScene, R1, 0, {}],
      [CHANNELS.saveScene, R1, null, 'Szene'],
      [CHANNELS.saveScene, R1, null, [1]],
      [CHANNELS.saveScene, R1, null, null],
      [CHANNELS.deleteScene, R1, 1.5],
      [CHANNELS.deleteScene, 7, 1],
      [CHANNELS.runScene, R1, -1],
      [CHANNELS.runScene, R1],
      [CHANNELS.saveRule, R1, null, undefined],
      [CHANNELS.saveRule, 'x'.repeat(201), null, {}],
      [CHANNELS.deleteRule, R1, '1'],
      [CHANNELS.setRuleEnabled, R1, 1, 'an'],
      [CHANNELS.setOilRig, R1, '11; drop', 'large'],
      [CHANNELS.setOilRig, R1, 11, 'large'],
      [CHANNELS.setOilRig, R1, '11', 'riesig'],
    ] as const) {
      expect(call(...(args as unknown as [string])), JSON.stringify(args)).toEqual(bad);
    }
    expect(calls).toHaveLength(6);
    // nur das eigene Fenster
    trusted = false;
    for (const channel of [CHANNELS.automation, CHANNELS.runScene, CHANNELS.saveRule, CHANNELS.resumeRules]) {
      expect(() => call(channel, R1, 1, {})).toThrow('Aufruf nicht erlaubt');
    }
    expect(calls).toHaveLength(6);
  });
});

describe('RCP-0042 im Kern der App (Probe-Relay)', () => {
  it('[AK Ablauf] Szene schaltet über Rust+; Alarm löst die Regel aus; Oil-Rig-Alarm startet den Timer; Ereignisse im Protokoll', async () => {
    const offset = { ms: 0 };
    const now = () => Date.now() + offset.ms;
    const ports = await createFakePorts({ now, pushDelayMs: 5 });
    const db = openDb(':memory:');
    const shown: Notice[] = [];
    const keys = memoryHotkeys();
    const core = createDesktopCore({
      db,
      auth: ports.auth,
      push: ports.push,
      relay: ports.relay,
      now,
      log: () => {},
      onChange: () => {},
      notifier: { show: (n) => void shown.push(n) },
      hotkeys: keys,
    });
    try {
      core.start();
      expect((await core.link(async () => FAKE_CODE)).ok).toBe(true);
      await until(() => core.state().connection.connected && core.devices().devices.length === 4, 'verbunden');
      const relayId = core.devices().relayId!;
      await until(() => core.devices().devices.every((d) => d.state !== 'pending'), 'Geräte gelesen');
      const auto = core.automation;
      // 4711 schaltbar, 4714 im Spiel zerstört
      expect(
        auto.saveScene(relayId, null, {
          name: 'Abend',
          steps: [
            { entityId: '4711', on: true },
            { entityId: '4714', on: true },
          ],
          hotkey: 'Ctrl+Alt+K',
        }),
      ).toEqual({ ok: true });
      const scene = auto.state().scenes[0]!;
      expect(await auto.runScene(relayId, scene.id)).toEqual({
        ok: false,
        text: '1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar',
      });
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(true);

      // Regel „bei Alarm → Licht aus“ und Oil-Rig-Markierung desselben Alarms geht nicht zugleich: zwei Schritte
      expect(
        auto.saveRule(relayId, null, {
          trigger: { type: 'alarm', entityId: '4712' },
          action: { type: 'switch', entityId: '4711', on: false },
          notify: true,
          cooldownSec: 60,
        }),
      ).toEqual({ ok: true });
      // in der Schonzeit schaltet der Alarm nichts
      expect(ports.probe.alarm()).toBe(true);
      await sleep(50);
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(true);
      expect(auto.state().rules[0]!.last!.text).toBe('Nicht ausgeführt: Schonzeit nach dem Start der App.');
      offset.ms += 61_000;
      core.watch();
      await until(() => core.state().connection.connected, 'weiter verbunden');
      expect(ports.probe.alarm()).toBe(true);
      await until(() => auto.state().rules[0]!.last?.ok === true, 'Regel lief');
      expect(auto.state().rules[0]!.last!.text).toBe('Licht Base ausgeschaltet');
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(false);
      expect(shown.some((n) => n.title === 'Regel: Alarm „Alarm Kern“')).toBe(true);

      // Hotkey (Probe-Port): führt die Szene aus
      offset.ms += 61_000;
      expect(keys.press('Ctrl+Alt+K')).toBe(true);
      await until(() => shown.some((n) => n.title === 'Szene „Abend“'), 'Rückmeldung des Hotkeys');
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(true);

      // Oil-Rig-Markierung: der nächste Alarm startet den Timer
      const raids = () => core.activity.events({ kinds: ['alarm'], limit: 50 }).events.length;
      const before = raids();
      expect(before).toBeGreaterThan(0);
      // die Regel für genau diesen Alarm bliebe wirksam; hier ist sie aus, damit nur der Timer zählt
      expect(auto.setRuleEnabled(relayId, auto.state().rules[0]!.id, false)).toEqual({ ok: true });
      expect(auto.setOilRig(relayId, '4712', 'large')).toEqual({ ok: true });
      expect(ports.probe.alarm()).toBe(true);
      await until(() => core.activity.state().timers.length === 1, 'Oil-Rig-Timer');
      // der Empfänger ist kein Raid-Alarm: kein neuer Eintrag in der Zeitleiste, keine Raid-Benachrichtigung
      await sleep(50);
      expect(raids()).toBe(before);
      expect(core.activity.state().timers[0]).toMatchObject({ name: 'Oil Rig (groß)', relayId });
      const texts = core.activity.events({ limit: 50 }).events.map((e) => e.text);
      expect(texts).toContain('Szene „Abend“: 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar');
      expect(texts).toContain('Regel (Alarm „Alarm Kern“): Licht Base ausgeschaltet');
      expect(texts.some((t) => t.startsWith('Szene „Abend“ (Hotkey): '))).toBe(true);
      expect(texts.some((t) => t.startsWith('Timer „Oil Rig (groß)“ gestartet'))).toBe(true);
      // von der Regel ausgelöste Schaltung steht als Schalterwechsel im Protokoll, löst aber selbst nichts aus
      expect(texts.filter((t) => t.startsWith('Regel ('))).toHaveLength(1);
    } finally {
      await core.stop();
      ports.stop();
      expect(keys.registered()).toEqual([]);
    }
  }, 20_000);
});
