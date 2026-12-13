// RCP-0042: Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer der Desktop-App, mit gestellten Geräten und eigener Uhr.
// Die Zeitzone steht fest, bevor ein Datum entsteht (Zeitpläne über die Sommerzeit).
process.env.TZ = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import {
  ALARM_DEDUPE_MS,
  createAutomation,
  GRACE_MS,
  HOTKEY_COOLDOWN_MS,
  HOTKEY_RETRY_MS,
  PAUSE_MS,
  QUEUE_WAIT_MS,
  RULES_PER_MINUTE,
  SCENE_GAP_MS,
  STAND_FRESH_MS,
  SWITCHES_PER_MINUTE,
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
  createPushGate,
  lastOccurrence,
  nearest,
  presenceStep,
  PUSH_HOLD_MS,
  QUIET_WINDOW_MS,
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
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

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
  const timers: { id: number; relayId: string; name: string; endsAt: number }[] = [];
  /** Zurückgestellte Aufrufe (gehaltener Push, wartende Szene): laufen erst mit `elapse` */
  const laters: { fn: () => void; ms: number; open: boolean }[] = [];
  /** Lässt die offenen Fristen ablaufen */
  const elapse = () => {
    for (const l of laters.splice(0)) if (l.open) l.fn();
  };
  /** Alle Gerätestände gelten als eben gelesen */
  const refresh = () => {
    for (const d of env.devices) d.at = time.t;
  };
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
      Object.assign(
        env.devices.find((d) => d.entityId === entityId)!,
        { on, at: time.t },
      );
      return { ok: true };
    },
    markers: () => env.markers,
    record: (e) => void events.push(e),
    notify: (n) => void notes.push(n),
    silent: () => env.silent,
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
    later(fn, ms) {
      const entry = { fn, ms, open: true };
      laters.push(entry);
      return () => void (entry.open = false);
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
    timers,
    port,
    laters,
    elapse,
    refresh,
    scene,
    rule,
    started,
    ruleEvents,
    changes: () => changes,
  };
}

describe('RCP-0042 Tastenkombinationen', () => {
  it('[AK Hotkeys] nur was beim Spielen und Tippen nicht von selbst entsteht, in fester Form', () => {
    expect(parseHotkey('Ctrl+Alt+Shift+K')).toEqual({ ok: true, hotkey: 'Ctrl+Alt+Shift+K' });
    // Reihenfolge der Modifikatoren wird vereinheitlicht
    expect(parseHotkey('Shift+Alt+Ctrl+7')).toEqual({ ok: true, hotkey: 'Ctrl+Alt+Shift+7' });
    expect(parseHotkey('Ctrl+F9')).toEqual({ ok: true, hotkey: 'Ctrl+F9' });
    expect(parseHotkey('Shift+Ctrl+F1')).toEqual({ ok: true, hotkey: 'Ctrl+Shift+F1' });
    expect(parseHotkey('Ctrl+Alt+F4')).toEqual({ ok: true, hotkey: 'Ctrl+Alt+F4' });
    expect(parseHotkey('F13')).toEqual({ ok: true, hotkey: 'F13' });
    expect(parseHotkey('Shift+F24')).toEqual({ ok: true, hotkey: 'Shift+F24' });
    for (const bad of [
      'K', // einzelne Taste: würde dem Spiel fehlen
      'Shift+K', // Großbuchstabe im Chat
      'Ctrl+C',
      'Alt+1',
      'Alt+Shift+W', // Laufen mit gedrückter Alt- und Umschalttaste
      'Ctrl+Shift+W', // Ducken und Sprinten zugleich
      'Ctrl+Shift+A',
      'Ctrl+Alt+Q', // AltGr+Q ist auf deutscher Tastatur das @
      'Ctrl+Alt+E',
      'Ctrl+Alt+7',
      'F5',
      'Alt+F1',
      'Shift+F1',
      'Alt+Shift+F2',
      'Alt+F4',
      'F25',
      'F0',
      'Ctrl+Alt+Shift+Space',
      'Ctrl+Alt+Shift+Tab',
      'Ctrl+Ctrl+Alt+Shift+K',
      'Super+Alt+Shift+K',
      'CommandOrControl+Alt+Shift+K',
      'ctrl+alt+shift+k',
      'Ctrl+Alt+Shift+',
      'Ctrl+Alt+Shift+KK',
      'Ctrl + Alt + Shift + K',
      '',
      'x'.repeat(41),
      null,
      7,
      ['Ctrl+Alt+Shift+K'],
    ]) {
      expect(parseHotkey(bad), String(bad)).toMatchObject({ ok: false });
    }
    expect(hotkeyLabel('Ctrl+Shift+F9')).toBe('Strg + Umschalt + F9');
  });

  it('[AK Hotkeys] Aufnahme in der Oberfläche: Buchstabe nach dem Zeichen, Ziffern und F-Tasten nach der Lage', () => {
    const ev = (o: Partial<Parameters<typeof hotkeyFromEvent>[0]>) =>
      hotkeyFromEvent({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, key: '', code: '', ...o });
    expect(ev({ ctrlKey: true, altKey: true, key: 'k', code: 'KeyK' })).toBe('Ctrl+Alt+K');
    expect(ev({ ctrlKey: true, altKey: true, shiftKey: true, key: 'K', code: 'KeyK' })).toBe('Ctrl+Alt+Shift+K');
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
    const port = memoryHotkeys(['Ctrl+Alt+Shift+X']);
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
        ['Ctrl+Alt+Shift+K', 1],
        ['Ctrl+Alt+Shift+X', 2],
      ]),
    );
    expect(keys.state('Ctrl+Alt+Shift+K')).toBe('active');
    expect(keys.state('Ctrl+Alt+Shift+X')).toBe('failed');
    expect(keys.state('F13')).toBe('none');
    expect(port.registered()).toEqual(['Ctrl+Alt+Shift+K']);
    port.press('Ctrl+Alt+Shift+K');
    port.press('Ctrl+Alt+Shift+K');
    time.t += 2_999;
    port.press('Ctrl+Alt+Shift+K');
    expect(pressed).toEqual([1]);
    time.t += 1;
    port.press('Ctrl+Alt+Shift+K');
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
        hotkeyLost: false,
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
      [{ name: 'Neu', steps: [step], hotkey: 'K' }, expect.stringContaining('Strg, Alt und Umschalt zusammen')],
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
      // beim Beenden schreibt die App nichts mehr (die Datenbank kann schon zu sein)
      if (what === 'beendet') expect(s.events).toEqual([]);
      else expect(s.events.at(-1)!.text, what).toBe(`Szene „Alle“: ${text}`);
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
    expect(s.api.state().rules[1]!.problem).toContain('Den Schalter gibt es in der App nicht mehr');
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

  it('[AK Regeln] bestimmter Alarm nur per Broadcast, irgendein Alarm auch per Push; ausgeschaltete Regel', async () => {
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
    // Push mit dem Namen eines Smart Alarms: der Titel sagt nicht, welches Gerät es war; die Regel für
    // „Alarm Kern“ läuft nicht
    s.time.t += 61_000;
    s.env.devices[1]!.on = false;
    s.auto.pushAlarm(R1, 'Alarm Kern');
    await until(() => s.ruleEvents().length === 2, 'Push');
    expect(s.ruleEvents()[1]).toBe('Regel (Alarm): Tor eingeschaltet');
    expect(s.calls).toEqual([`${R1} 2 an`, `${R1} 2 an`]);
    // erst der Broadcast von „Alarm Kern“ löst dessen Regel aus
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 3, 'Alarm Kern');
    expect(s.ruleEvents()[2]).toBe('Regel (Alarm „Alarm Kern“): Licht eingeschaltet');
    // Push und Broadcast eines anderen Servers: nichts
    s.time.t += 61_000;
    s.auto.pushAlarm('relay-2', 'Alarm Kern');
    s.auto.alarm('relay-2', '10');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(3);
    // passt der Zustand schon (frischer Stand), wird nicht geschaltet
    s.refresh();
    s.auto.pushAlarm(R1, 'Jemand an der Tür');
    await until(() => s.ruleEvents().length === 4, 'freier Titel');
    expect(s.ruleEvents()[3]).toBe('Regel (Alarm): Tor war schon an');
    expect(s.calls).toHaveLength(3);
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
      s.auto.gameTime({
        ...sample(s.time.t, time),
        connectionId: 1,
        phase: time >= 7 && time < 20 ? 'day' : 'night',
        complete: true,
      });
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
    // fällt die Uhrzeit in die Schonzeit, bleibt sie vorgemerkt und läuft gleich danach (höchstens 90 s später)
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
    expect(grace.api.state().rules[0]!.last).toBeNull();
    grace.time.t = at - 10_000 + GRACE_MS;
    grace.auto.tick();
    await until(() => grace.ruleEvents().length === 1, 'nach der Schonzeit');
    expect(grace.calls).toEqual([`${R1} 1 an`]);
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
    const s = setup({ taken: ['Ctrl+Alt+Shift+X'] });
    s.auto.start();
    const a = s.scene('A', [['1', true]]);
    expect(s.port.registered()).toEqual([]);
    expect(s.api.state()).toMatchObject({ hotkeys: true, scenes: [{ hotkey: null, hotkeyState: 'none' }] });
    const step = [{ entityId: '1', on: true }];
    expect(s.api.saveScene(R1, a, { name: 'A', steps: step, hotkey: 'Shift+Alt+Ctrl+K' })).toEqual({ ok: true });
    expect(s.port.registered()).toEqual(['Ctrl+Alt+Shift+K']);
    expect(s.api.state().scenes[0]).toMatchObject({ hotkey: 'Ctrl+Alt+Shift+K', hotkeyState: 'active' });
    // dieselbe Kombination für eine zweite Szene
    expect(s.api.saveScene(R1, null, { name: 'B', steps: step, hotkey: 'Ctrl+Alt+Shift+K' })).toEqual({
      ok: false,
      text: 'Die Tastenkombination gehört schon zur Szene „A“.',
    });
    // vom System abgelehnt: gespeichert, aber als fehlgeschlagen gezeigt
    expect(s.api.saveScene(R1, null, { name: 'B', steps: step, hotkey: 'Ctrl+Alt+Shift+X' })).toEqual({
      ok: true,
      text: expect.stringContaining('Die Tastenkombination ließ sich nicht anmelden'),
    });
    expect(s.api.state().scenes[1]).toMatchObject({ hotkey: 'Ctrl+Alt+Shift+X', hotkeyState: 'failed' });
    for (const bad of ['K', 'Ctrl+C', 'F5', 'Ctrl+Alt+K', 'Ctrl+Alt+Shift+Enter', 7]) {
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
    s.scene('Tor zu', [['2', true]], 'Ctrl+Alt+Shift+K');
    expect(s.port.press('Ctrl+Alt+Shift+K')).toBe(true);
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
    s.port.press('Ctrl+Alt+Shift+K');
    s.time.t += HOTKEY_COOLDOWN_MS - 1;
    s.port.press('Ctrl+Alt+Shift+K');
    await sleep(20);
    expect(s.calls).toHaveLength(1);
    s.time.t += 1;
    expect(s.api.setOptions({ hotkeySound: true })).toMatchObject({ hotkeyNotify: true, hotkeySound: true });
    s.port.press('Ctrl+Alt+Shift+K');
    await until(() => s.notes.length === 2, 'zweite Rückmeldung');
    expect(s.notes[1]!.silent).toBe(false);
    // ohne Verbindung: die Rückmeldung sagt es
    s.time.t += HOTKEY_COOLDOWN_MS;
    s.env.connected = false;
    s.port.press('Ctrl+Alt+Shift+K');
    await until(() => s.notes.length === 3, 'dritte Rückmeldung');
    expect(s.notes[2]!.body).toBe('Nicht ausgeführt: Relay nicht erreichbar.');
    // Rückmeldung aus
    s.env.connected = true;
    s.time.t += HOTKEY_COOLDOWN_MS;
    s.api.setOptions({ hotkeyNotify: false });
    s.env.devices[1]!.on = false;
    s.port.press('Ctrl+Alt+Shift+K');
    await until(() => s.calls.length === 3, 'dritte Schaltung');
    await sleep(10);
    expect(s.notes).toHaveLength(3);
  });

  it('[AK Hotkeys] angemeldet sind nur die Hotkeys des aktiven Servers; `stop()` meldet alle ab', () => {
    const s = setup();
    s.auto.start();
    s.scene('A', [['1', true]], 'Ctrl+Alt+Shift+K');
    expect(s.port.registered()).toEqual(['Ctrl+Alt+Shift+K']);
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.auto.tick();
    expect(s.port.registered()).toEqual([]);
    s.env.active = { relayId: R1, name: 'Server Eins' };
    s.auto.tick();
    expect(s.port.registered()).toEqual(['Ctrl+Alt+Shift+K']);
    s.auto.stop();
    expect(s.port.registered()).toEqual([]);
    // nach dem Ende tut ein Druck nichts mehr
    expect(s.port.press('Ctrl+Alt+Shift+K')).toBe(false);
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
    expect(s.events.at(-1)).toEqual({
      relayId: R1,
      kind: 'timer',
      text: 'Oil Rig (groß): Kiste in 10 min offen',
      data: { type: 'oilrig', minutes: 10 },
    });
    s.time.t += 5 * 60_000;
    s.auto.tick();
    // RCP-0056: Vorwarnungen nur als Benachrichtigung und Ereignis, nie im Teamchat (die Automation kennt ihn nicht)
    expect(s.notes.map((n) => n.title)).toEqual([
      'Oil Rig (groß): Kiste in 10 min offen',
      'Oil Rig (groß): Kiste in 5 min offen',
    ]);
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
    const sceneId = s.scene('Abend', [['1', true]], 'Ctrl+Alt+Shift+K');
    s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'scene', sceneId } });
    s.api.setOilRig(R1, '11', 'small');
    s.api.setOptions({ oilMinutes: 12 });
    const again = setup({ db: s.db });
    expect(again.api.state()).toMatchObject({
      scenes: [{ id: sceneId, name: 'Abend', hotkey: 'Ctrl+Alt+Shift+K' }],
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
      // der unerlaubte Hotkey fällt weg, die Szene bleibt (mit Hinweis)
      scenes: [
        { id: 3, name: 'Gut', hotkey: null, hotkeyLost: true },
        { id: 4, name: 'Ok', hotkeyLost: false, last: { at: 1, ok: true, text: 'x' } },
      ],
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
      const alarmOn = () => core.devices().devices.find((d) => d.entityId === '4712')!.on;
      /** Eine Minute später hat die App den Smart Alarm neu gelesen (wieder „bereit“): der nächste Broadcast zählt */
      const alarmReady = async () => {
        offset.ms += 61_000;
        core.watch();
        await until(() => core.state().connection.connected && alarmOn() === false, 'Alarm wieder bereit');
      };
      // 4711 schaltbar, 4714 im Spiel zerstört
      expect(
        auto.saveScene(relayId, null, {
          name: 'Abend',
          steps: [
            { entityId: '4711', on: true },
            { entityId: '4714', on: true },
          ],
          hotkey: 'Ctrl+Alt+Shift+K',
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
      await alarmReady();
      expect(ports.probe.alarm()).toBe(true);
      await until(() => auto.state().rules[0]!.last?.ok === true, 'Regel lief');
      expect(auto.state().rules[0]!.last!.text).toBe('Licht Base ausgeschaltet');
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(false);
      expect(shown.some((n) => n.title === 'Regel: Alarm „Alarm Kern“')).toBe(true);

      // Hotkey (Probe-Port): führt die Szene aus
      offset.ms += 61_000;
      expect(keys.press('Ctrl+Alt+Shift+K')).toBe(true);
      await until(() => shown.some((n) => n.title === 'Szene „Abend“'), 'Rückmeldung des Hotkeys');
      expect(core.devices().devices.find((d) => d.entityId === '4711')!.on).toBe(true);

      // Oil-Rig-Markierung: der nächste Alarm startet den Timer
      const raids = () => core.activity.events({ kinds: ['alarm'], limit: 50 }).events.length;
      const before = raids();
      expect(before).toBeGreaterThan(0);
      // die Regel für genau diesen Alarm bliebe wirksam; hier ist sie aus, damit nur der Timer zählt
      expect(auto.setRuleEnabled(relayId, auto.state().rules[0]!.id, false)).toEqual({ ok: true });
      expect(auto.setOilRig(relayId, '4712', 'large')).toEqual({ ok: true });
      await alarmReady();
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

describe('RCP-0042 Nacharbeit nach Review', () => {
  const anyRule = (s: ReturnType<typeof setup>, entityId = '2', cooldownSec = 10) =>
    s.rule({ trigger: { type: 'alarm', entityId: null }, action: { type: 'switch', entityId, on: true }, cooldownSec });

  it('[Fund 1/3] Tor für Pushes: still nur mit Broadcast eines stillen Empfängers in den 10 s davor oder 2 s danach', () => {
    const time = { t: T0 };
    const laters: { fn: () => void; ms: number; open: boolean }[] = [];
    const gate = createPushGate({
      now: () => time.t,
      later(fn, ms) {
        const entry = { fn, ms, open: true };
        laters.push(entry);
        return () => void (entry.open = false);
      },
    });
    const out: boolean[] = [];
    const decide = (quiet: boolean) => void out.push(quiet);
    // ohne Broadcast und ohne Zurückhalten (keine Verbindung, kein Empfänger): sofort ein Raid-Alarm
    gate.push(R1, false, decide);
    expect(out).toEqual([false]);
    // Broadcast, dann Push: still; jeder Broadcast deckt genau einen Push
    gate.broadcast(R1);
    time.t += QUIET_WINDOW_MS;
    gate.push(R1, true, decide);
    gate.push(R1, false, decide);
    expect(out).toEqual([false, true, false]);
    // Broadcast zu alt: kein stiller Push
    gate.broadcast(R1);
    time.t += QUIET_WINDOW_MS + 1;
    gate.push(R1, false, decide);
    expect(out).toEqual([false, true, false, false]);
    // Broadcast eines anderen Servers zählt nicht
    gate.broadcast('relay-2');
    gate.push(R1, false, decide);
    expect(out.at(-1)).toBe(false);
    // Push vor Broadcast: zurückgehalten, der Broadcast macht ihn still
    gate.push(R1, true, decide);
    expect(out).toHaveLength(5);
    expect(laters.at(-1)).toMatchObject({ ms: PUSH_HOLD_MS, open: true });
    gate.broadcast(R1);
    expect(out).toEqual([false, true, false, false, false, true]);
    expect(laters.at(-1)!.open).toBe(false);
    // dieser Broadcast ist damit verbraucht
    gate.push(R1, false, decide);
    expect(out.at(-1)).toBe(false);
    // zurückgehalten und kein Broadcast: nach 2 s ein Raid-Alarm
    gate.push(R1, true, decide);
    expect(out).toHaveLength(7);
    laters.at(-1)!.fn();
    expect(out.at(-1)).toBe(false);
    expect(out).toHaveLength(8);
    // beim Beenden wird nichts verschluckt
    gate.push(R1, true, decide);
    gate.stop();
    expect(out).toHaveLength(9);
    expect(out.at(-1)).toBe(false);
  });

  it('[Fund 2] Push bei zwei gleichnamigen Alarmen: die Regel des einen Geräts läuft nur bei dessen Broadcast', async () => {
    const s = setup();
    s.env.devices.push(device('12', 'Alarm Kern', 'alarm'));
    s.rule({ trigger: { type: 'alarm', entityId: '12' }, action: { type: 'switch', entityId: '2', on: true } });
    s.started();
    s.auto.pushAlarm(R1, 'Alarm Kern');
    s.elapse();
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.calls).toEqual([]);
    expect(s.api.state().rules[0]!.last).toBeNull();
    s.auto.alarm(R1, '12');
    await until(() => s.ruleEvents().length === 1, 'Broadcast des Sensors');
    expect(s.calls).toEqual([`${R1} 2 an`]);
  });

  it('[Fund 1/3] Oil Rig: Timer nur per Broadcast; der Push dazu (auch mit freiem Titel) ist kein „irgendein Alarm“', async () => {
    const s = setup();
    anyRule(s);
    s.api.setOilRig(R1, '11', 'large');
    s.started();
    // Push mit dem Namen des Empfängers, aber ohne dessen Broadcast: kein Timer, und nach 2 s gilt er als Alarm
    s.auto.pushAlarm(R1, 'Funk Oil');
    expect(s.laters.at(-1)).toMatchObject({ ms: PUSH_HOLD_MS, open: true });
    await sleep(10);
    expect(s.calls).toEqual([]);
    s.elapse();
    await until(() => s.ruleEvents().length === 1, 'Push ohne Broadcast');
    expect(s.timers).toEqual([]);
    // Broadcast des Empfängers, dann Push mit frei gewähltem Titel: Timer genau einmal, keine Regel
    s.time.t += 61_000;
    s.auto.alarm(R1, '11');
    s.time.t += 3_000;
    s.auto.pushAlarm(R1, 'Kiste!');
    s.elapse();
    await sleep(20);
    expect(s.timers).toHaveLength(1);
    expect(s.ruleEvents()).toHaveLength(1);
    // Push vor Broadcast: zurückgehalten, dann still
    s.timers.length = 0;
    s.auto.tick();
    s.time.t += 61_000;
    s.auto.pushAlarm(R1, 'Kiste!');
    s.time.t += 500;
    s.auto.alarm(R1, '11');
    s.elapse();
    await sleep(20);
    expect(s.timers).toHaveLength(1);
    expect(s.ruleEvents()).toHaveLength(1);
    // trägt der Push den Namen eines gewöhnlichen Smart Alarms, wartet er nicht auf einen Broadcast
    const held = s.laters.length;
    s.time.t += 61_000;
    s.auto.pushAlarm(R1, 'Alarm Kern');
    expect(s.laters).toHaveLength(held);
    await until(() => s.ruleEvents().length === 2, 'benannter Push');
    // ohne Verbindung kann kein Broadcast kommen: der Push wird nicht zurückgehalten
    const before = s.laters.length;
    s.env.connected = false;
    s.time.t += 61_000;
    s.auto.pushAlarm(R1, 'Funk Oil');
    expect(s.laters).toHaveLength(before);
    expect(s.api.state().rules[0]!.last!.text).toBe('Nicht ausgeführt: keine Verbindung.');
  });

  it('[Fund 7] Broadcast und Push desselben Alarms zählen einmal, auch nach Ablauf der Abklingzeit', async () => {
    const s = setup();
    anyRule(s);
    s.started();
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 1, 'Broadcast');
    // der Push kommt erst nach der Abklingzeit (10 s) an
    s.time.t += 15_000;
    s.env.devices[1]!.on = false;
    s.auto.pushAlarm(R1, 'Alarm Kern');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(1);
    // umgekehrt: Push zuerst, Broadcast 15 s später
    s.time.t += ALARM_DEDUPE_MS + 1;
    s.auto.pushAlarm(R1, 'Alarm Kern');
    await until(() => s.ruleEvents().length === 2, 'Push');
    s.time.t += 15_000;
    s.env.devices[1]!.on = false;
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(2);
    // ein neuer Alarm über eine Minute später zählt wieder
    s.time.t += ALARM_DEDUPE_MS + 1;
    s.auto.pushAlarm(R1, 'Alarm Kern');
    await until(() => s.ruleEvents().length === 3, 'neuer Alarm');
  });

  it('[Fund 4] Szene einer Regel wartet, wenn eine andere Szene läuft, und läuft danach; nach 30 s verfällt sie', async () => {
    const s = setup();
    const a = s.scene('Lang', [['1', true]]);
    const b = s.scene('Lockdown', [['3', true]]);
    const id = s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'scene', sceneId: b } });
    s.started();
    let release!: () => void;
    s.env.onSwitch = (entityId) =>
      entityId === '1' ? new Promise<undefined>((r) => (release = () => r(undefined))) : undefined;
    const first = s.api.runScene(R1, a);
    await until(() => s.calls.length === 1, 'erste Szene läuft');
    s.auto.alarm(R1, '10');
    expect(s.api.state().rules[0]!.last).toMatchObject({ text: 'Wartet: Es läuft gerade eine andere Szene.' });
    // derselbe Auslöser noch einmal: kein zweiter Platz
    s.time.t += 61_000;
    s.auto.alarm(R1, '10');
    expect(s.laters.filter((l) => l.open && l.ms === QUEUE_WAIT_MS)).toHaveLength(1);
    release();
    await first;
    await until(() => s.ruleEvents().length === 1, 'Lockdown lief');
    expect(s.ruleEvents()).toEqual(['Regel (Alarm „Alarm Kern“): Szene „Lockdown“: 1 von 1 geschaltet']);
    expect(s.calls).toEqual([`${R1} 1 an`, `${R1} 3 an`]);

    // die andere Szene läuft länger als 30 s: verworfen, mit Ereignis; die Abklingzeit zählt ab da
    s.env.devices[0]!.on = false;
    s.env.devices[2]!.on = false;
    s.time.t += 61_000;
    const second = s.api.runScene(R1, a);
    await until(() => s.calls.length === 3, 'Szene läuft wieder');
    s.auto.alarm(R1, '10');
    s.time.t += QUEUE_WAIT_MS;
    s.elapse();
    await until(() => s.ruleEvents().length === 2, 'verworfen');
    expect(s.ruleEvents()[1]).toBe('Regel (Alarm „Alarm Kern“): Verworfen: 30 s lang lief eine andere Szene.');
    expect(s.api.state().rules.find((r) => r.id === id)!.last).toMatchObject({ ok: false });
    release();
    await second;
    s.auto.alarm(R1, '10');
    await sleep(20);
    expect(s.calls).toHaveLength(3);
    s.time.t += 60_000;
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 3, 'nach der Abklingzeit');
  });

  it('[Fund 6] Zeitplan täglich mit langer Abklingzeit: läuft an jedem Tag, auch wenn der Tick früher kommt', async () => {
    const s = setup();
    const at = new Date(2026, 11, 10, 18, 30).getTime();
    s.rule({
      trigger: { type: 'clock', minute: 18 * 60 + 30, days: [0, 1, 2, 3, 4, 5, 6] },
      action: { type: 'switch', entityId: '1', on: true },
      cooldownSec: 86_400,
    });
    s.time.t = at - 60_000;
    s.started();
    s.time.t = at + 4_000;
    s.auto.tick();
    await until(() => s.ruleEvents().length === 1, 'erster Tag');
    // am zweiten Tag kommt der Tick 3 s früher: noch keine 24 h seit der letzten Ausführung
    s.env.devices[0]!.on = false;
    s.time.t = at + 24 * 3_600_000 - 4_000;
    s.auto.tick();
    s.time.t = at + 24 * 3_600_000 + 1_000;
    s.auto.tick();
    await until(() => s.ruleEvents().length === 2, 'zweiter Tag');
    expect(s.calls).toEqual([`${R1} 1 an`, `${R1} 1 an`]);
    // derselbe Zeitpunkt läuft nie zweimal
    s.time.t += 5_000;
    s.auto.tick();
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(2);
  });

  it('[Fund 11] Zeitplan fällig während einer Trennung: bis 90 s nach der Uhrzeit nachgeholt, danach verworfen', async () => {
    const at = new Date(2026, 11, 10, 18, 30).getTime();
    const make = () => {
      const s = setup();
      s.rule({
        trigger: { type: 'clock', minute: 18 * 60 + 30, days: [4] },
        action: { type: 'switch', entityId: '1', on: true },
      });
      s.time.t = at - 60_000;
      s.started();
      s.env.connected = false;
      s.time.t = at + 2_000;
      s.auto.tick();
      return s;
    };
    const s = make();
    expect(s.api.state().rules[0]!.last).toBeNull();
    s.time.t = at + 40_000;
    s.auto.tick();
    s.env.connected = true;
    s.time.t = at + 45_000;
    s.auto.tick();
    await until(() => s.ruleEvents().length === 1, 'nachgeholt');
    expect(s.calls).toEqual([`${R1} 1 an`]);
    s.time.t = at + 50_000;
    s.auto.tick();
    await sleep(20);
    expect(s.ruleEvents()).toHaveLength(1);

    const late = make();
    late.time.t = at + 90_001;
    late.env.connected = true;
    late.auto.tick();
    await sleep(20);
    expect(late.calls).toEqual([]);
    expect(late.api.state().rules[0]!.last).toMatchObject({
      ok: false,
      text: 'Verworfen: 90 s lang keine Verbindung.',
    });
  });

  it('[Fund 11] Tag/Nacht: ein ausgefallener Tick verliert den Wechsel nicht; ohne Verbindung bleibt er 90 s vorgemerkt', async () => {
    const s = setup();
    s.rule({ trigger: { type: 'night' }, action: { type: 'switch', entityId: '1', on: true } });
    s.started();
    const feed = (time: number, dt = 30_000) => {
      s.time.t += dt;
      s.auto.gameTime({
        relayId: R1,
        connectionId: 1,
        at: s.time.t,
        time,
        sunrise: 7,
        sunset: 20,
        phase: time >= 7 && time < 20 ? 'day' : 'night',
        complete: true,
      });
    };
    feed(19.8);
    // eine Probe fällt aus (60 s Abstand): der Wechsel zählt trotzdem
    s.env.connected = false;
    feed(20.2, 60_000);
    await sleep(10);
    expect(s.calls).toEqual([]);
    s.env.connected = true;
    s.time.t += 20_000;
    s.auto.tick();
    await until(() => s.ruleEvents().length === 1, 'Nacht nachgeholt');
    expect(s.calls).toEqual([`${R1} 1 an`]);
  });

  it('[Fund 12] Probe ohne Uhrzeit ist kein Mitternacht: kein „Nacht beginnt“', () => {
    const w = createPhaseWatch();
    const base = { relayId: R1, sunrise: 7, sunset: 20 };
    expect(w.feed({ ...base, at: 0, time: 12 })).toBeNull();
    // das Feld fehlte in der Antwort (stünde als 0 da)
    expect(w.feed({ ...base, at: 30_000, time: 0, complete: false })).toBeNull();
    expect(w.feed({ ...base, at: 60_000, time: 12.5 })).toBeNull();
    // auch ohne den Hinweis: genau 0 gilt nicht als Uhrzeit
    expect(w.feed({ ...base, at: 90_000, time: 0 })).toBeNull();
    expect(w.feed({ ...base, at: 120_000, time: 13 })).toBeNull();
    // unvollständig mit plausibler Zahl: ebenfalls verworfen
    expect(w.feed({ ...base, at: 150_000, time: 21, complete: false })).toBeNull();
    expect(w.feed({ ...base, at: 180_000, time: 21 })).toBeNull();
    expect(w.feed({ ...base, at: 210_000, time: 8 })).toBe('day');
  });

  it('[Fund 8] „passt schon“ nur bei frischem Stand aus der bestehenden Verbindung, sonst wird geschaltet', async () => {
    const s = setup();
    s.env.devices[0]!.on = true;
    const id = s.scene('Licht an', [['1', true]]);
    expect(await s.api.runScene(R1, id)).toEqual({ ok: true, text: 'Nichts zu schalten, alle Schalter passen schon' });
    // neue Verbindung: der Stand stammt von vorher
    s.time.t += 10_000;
    s.env.connection = 2;
    expect(await s.api.runScene(R1, id)).toEqual({ ok: true, text: '1 von 1 geschaltet' });
    expect(s.calls).toEqual([`${R1} 1 an`]);
    // danach ist er frisch
    expect((await s.api.runScene(R1, id)).text).toBe('Nichts zu schalten, alle Schalter passen schon');
    // über 90 s alt: schalten
    s.time.t += STAND_FRESH_MS + 1;
    expect((await s.api.runScene(R1, id)).text).toBe('1 von 1 geschaltet');
    expect(s.calls).toHaveLength(2);
    // dasselbe gilt für den einzelnen Schalter einer Regel
    s.rule({ trigger: { type: 'alarm', entityId: '10' }, action: { type: 'switch', entityId: '1', on: true } });
    s.started();
    s.time.t += STAND_FRESH_MS + 1;
    s.auto.alarm(R1, '10');
    await until(() => s.ruleEvents().length === 1, 'Regel');
    expect(s.ruleEvents()).toEqual(['Regel (Alarm „Alarm Kern“): Licht eingeschaltet']);
  });

  it('[Fund 9] höchstens 40 Schaltungen je Minute, davon 30 für Regeln und Hotkeys; immer mit Abstand', async () => {
    const s = setup();
    s.env.devices = Array.from({ length: 20 }, (_, i) => device(String(100 + i), `S${i}`, 'switch'));
    const steps = (on: boolean) => s.env.devices.map((d): [string, boolean] => [d.entityId, on]);
    const on = s.scene('Alle an', steps(true), 'F13');
    const off = s.scene('Alle aus', steps(false));
    s.auto.start();
    expect((await s.api.runScene(R1, on)).text).toBe('20 von 20 geschaltet');
    // Hotkey: nach 30 Schaltungen in dieser Minute ist für Hotkeys und Regeln Schluss
    s.api.saveScene(R1, on, {
      name: 'Alle an',
      steps: steps(false).map(([entityId, v]) => ({ entityId, on: v })),
      hotkey: 'F13',
    });
    s.port.press('F13');
    await until(() => s.notes.length === 1, 'Rückmeldung');
    expect(s.notes[0]!.body).toBe(
      '10 von 20 geschaltet, abgebrochen: zu viele Schaltungen in einer Minute (Limit von Rust+)',
    );
    // der Klick des Nutzers hat noch 10 frei, dann eine klare Meldung
    for (const d of s.env.devices) d.on = true;
    expect((await s.api.runScene(R1, off)).text).toBe(
      '10 von 20 geschaltet, abgebrochen: höchstens 40 Schaltungen je Minute (Limit von Rust+), bitte kurz warten',
    );
    expect(s.calls).toHaveLength(SWITCHES_PER_MINUTE);
    // zwischen je zwei Anfragen lag der Abstand
    expect(s.sleeps).toEqual(Array.from({ length: SWITCHES_PER_MINUTE + 1 }, () => SCENE_GAP_MS));
    // schlimmster Fall je Minute: 40 Schaltungen sind 80 Anfragen, weit unter den 180, die nachkommen
    expect(SWITCHES_PER_MINUTE * 2).toBeLessThan(180 - 60);
    expect((2 * 1000) / SCENE_GAP_MS).toBeLessThan(3);
    // eine Minute später geht es weiter
    s.time.t += 60_000;
    for (const d of s.env.devices) d.on = true;
    s.refresh();
    expect((await s.api.runScene(R1, off)).text).toBe('20 von 20 geschaltet');
  });

  it('[Fund 10] entferntes Gerät: Oil-Rig-Markierung fällt weg; Szene und Regel zeigen „fehlt“ und binden sich nicht an ein neues Gerät gleicher ID', async () => {
    const s = setup();
    const id = s.scene('Tor zu', [['2', true]]);
    s.rule({ trigger: { type: 'alarm', entityId: '11' }, action: { type: 'switch', entityId: '2', on: true } });
    s.api.setOilRig(R1, '11', 'large');
    s.started();
    expect(s.auto.isOilRig(R1, '11')).toBe(true);
    // nur für den aktiven Server und nur für vorhandene Smart Alarms
    expect(s.auto.isOilRig('relay-2', '11')).toBe(false);
    expect(s.auto.isOilRig(R1, '10')).toBe(false);
    const alarm = s.env.devices.find((d) => d.entityId === '11')!;
    const gate = s.env.devices.find((d) => d.entityId === '2')!;
    s.env.devices = s.env.devices.filter((d) => d !== alarm && d !== gate);
    s.auto.tick();
    expect(s.api.state().oilRigs).toEqual([]);
    // später wird unter denselben Entity-IDs neu gekoppelt (gleiche Namen)
    s.env.devices.push(alarm, gate);
    s.auto.tick();
    expect(s.auto.isOilRig(R1, '11')).toBe(false);
    expect(s.api.state().oilRigs).toEqual([]);
    expect(s.api.state().scenes[0]!.steps).toEqual([{ entityId: '2', on: true, name: 'Gerät 2', missing: true }]);
    expect(s.api.state().rules[0]!.problem).toContain('Den Smart Alarm gibt es in der App nicht mehr');
    expect(await s.api.runScene(R1, id)).toEqual({ ok: false, text: '0 von 1 geschaltet, Gerät 2: fehlt' });
    s.auto.alarm(R1, '11');
    await sleep(20);
    expect(s.calls).toEqual([]);
    expect(s.timers).toEqual([]);
    // der Broadcast des neuen Geräts ist ein gewöhnlicher Alarm, kein stiller
    // neu speichern bindet an das jetzige Gerät
    expect(s.api.saveScene(R1, id, { name: 'Tor zu', steps: [{ entityId: '2', on: true }], hotkey: null })).toEqual({
      ok: true,
    });
    expect(s.api.state().scenes[0]!.steps[0]).toMatchObject({ name: 'Tor', missing: false });
    expect((await s.api.runScene(R1, id)).text).toBe('1 von 1 geschaltet');

    // anderes Gerät unter derselben ID (anderer Name aus der Kopplung), ohne dass es zwischendurch fehlte
    const t = setup();
    const scene = t.scene('Licht', [['1', true]]);
    t.api.setOilRig(R1, '11', 'small');
    t.env.devices.find((d) => d.entityId === '1')!.pairedName = 'Switch';
    t.env.devices.find((d) => d.entityId === '11')!.pairedName = 'Smart Alarm';
    expect(t.auto.isOilRig(R1, '11')).toBe(false);
    expect(t.api.state().scenes[0]!.steps[0]!.missing).toBe(true);
    expect((await t.api.runScene(R1, scene)).text).toBe('0 von 1 geschaltet, Gerät 1: fehlt');
    // ein eigener Name in der App (Umbenennen) ändert die Bindung nicht
    const u = setup();
    u.scene('Licht', [['1', true]]);
    u.env.devices.find((d) => d.entityId === '1')!.name = 'Flutlicht';
    expect(u.api.state().scenes[0]!.steps[0]).toMatchObject({ name: 'Flutlicht', missing: false });
  });

  it('[Fund 13] verschobener Marker: die Anwesenheit beginnt neu, „alle weg“ löst nicht aus', async () => {
    const s = setup();
    s.rule({
      trigger: { type: 'away', markerId: 5, radius: 80 },
      action: { type: 'switch', entityId: '3', on: true },
      cooldownSec: 10,
    });
    s.started();
    const team = () => {
      s.time.t += 15_000;
      s.auto.team(R1, [member('1', 1010, 1010)]);
    };
    team();
    team();
    // der Nutzer zieht den Marker an einen anderen Ort: dort ist niemand
    s.env.markers = [{ id: 5, name: 'Basis', grid: 'K9', x: 3000, y: 3000 }];
    for (let i = 0; i < 8; i++) team();
    await sleep(20);
    expect(s.calls).toEqual([]);
    expect(s.api.state().rules[0]!.last).toBeNull();
  });

  it('[Fund 5/14] Hotkeys: unerlaubter gespeicherter Hotkey fällt beim Laden weg (mit Hinweis); abgelehnte Anmeldung wird erneut versucht; Serverwechsel', () => {
    const db = openDb(':memory:');
    createStore(db).write('desktopAutomation', {
      nextId: 3,
      scenes: [
        { id: 1, relayId: R1, name: 'Alt', steps: [{ entityId: '1', on: true }], hotkey: 'Ctrl+Alt+K' },
        { id: 2, relayId: R1, name: 'Neu', steps: [{ entityId: '1', on: true }], hotkey: 'Ctrl+Alt+Shift+X' },
      ],
    });
    const taken = ['Ctrl+Alt+Shift+X'];
    const s = setup({ db, taken });
    s.auto.start();
    expect(s.api.state().scenes).toMatchObject([
      { name: 'Alt', hotkey: null, hotkeyState: 'none', hotkeyLost: true },
      { name: 'Neu', hotkey: 'Ctrl+Alt+Shift+X', hotkeyState: 'failed', hotkeyLost: false },
    ]);
    expect(s.port.registered()).toEqual([]);
    // der Hinweis bleibt über Neustarts, bis die Szene neu gespeichert wird
    s.api.setOptions({});
    expect(setup({ db }).api.state().scenes[0]!.hotkeyLost).toBe(true);
    s.api.saveScene(R1, 1, { name: 'Alt', steps: [{ entityId: '1', on: true }], hotkey: null });
    expect(s.api.state().scenes[0]!.hotkeyLost).toBe(false);
    // das andere Programm gibt die Kombination frei: nach 5 Minuten ist sie angemeldet
    taken.length = 0;
    s.time.t += HOTKEY_RETRY_MS - 1;
    s.auto.tick();
    expect(s.api.state().scenes[1]!.hotkeyState).toBe('failed');
    s.time.t += 1;
    s.auto.tick();
    expect(s.api.state().scenes[1]!.hotkeyState).toBe('active');
    expect(s.port.registered()).toEqual(['Ctrl+Alt+Shift+X']);
    // Serverwechsel: ein Druck vor dem nächsten Tick schaltet nichts und meldet ab
    s.env.active = { relayId: 'relay-2', name: 'Server Zwei' };
    expect(s.port.press('Ctrl+Alt+Shift+X')).toBe(true);
    expect(s.calls).toEqual([]);
    expect(s.port.registered()).toEqual([]);
  });

  it('[Fund 14] Beenden mit laufender Szene: danach wird nichts mehr gespeichert, auch bei geschlossener Datenbank kein Fehler', async () => {
    const s = setup();
    const id = s.scene('Zwei', [
      ['1', true],
      ['2', true],
    ]);
    let release!: () => void;
    s.env.onSwitch = () => new Promise<undefined>((r) => (release = () => r(undefined)));
    const running = s.api.runScene(R1, id);
    await until(() => s.calls.length === 1, 'Szene läuft');
    s.auto.stop();
    s.db.$client.close();
    release();
    expect(await running).toEqual({ ok: false, text: '1 von 2 geschaltet, abgebrochen: die App wird beendet' });
    expect(s.events).toEqual([]);
    // eine geschlossene Datenbank ohne `stop()` (Fehler beim Schreiben) wirft ebenfalls nicht
    const t = setup();
    const scene = t.scene('Eins', [['1', true]]);
    t.db.$client.close();
    expect((await t.api.runScene(R1, scene)).text).toBe('1 von 1 geschaltet');
  });

  it('[Fund 14] Server, die lange nicht aktiv waren, weichen, wenn der Platz über alle Server knapp wird', () => {
    const db = openDb(':memory:');
    const step = [{ entityId: '1', on: true }];
    createStore(db).write('desktopAutomation', {
      nextId: 200,
      scenes: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        relayId: `alt-${i % 5}`,
        name: `Szene ${i}`,
        steps: step,
        hotkey: null,
      })),
      seen: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`alt-${i}`, T0 - 31 * 24 * 3_600_000])),
    });
    const s = setup({ db });
    expect(s.api.saveScene(R1, null, { name: 'Neu', steps: step, hotkey: null })).toEqual({ ok: true });
    expect(s.api.state().scenes).toHaveLength(1);
    // Server, die vor Kurzem aktiv waren, bleiben
    const db2 = openDb(':memory:');
    createStore(db2).write('desktopAutomation', {
      scenes: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        relayId: `neu-${i % 5}`,
        name: `Szene ${i}`,
        steps: step,
        hotkey: null,
      })),
      seen: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`neu-${i}`, T0 - 24 * 3_600_000])),
    });
    expect(setup({ db: db2 }).api.saveScene(R1, null, { name: 'Neu', steps: step, hotkey: null })).toEqual({
      ok: false,
      text: 'Zu viele Szenen.',
    });
  });

  it('[Fund 1/3] im Kern der App: Raid-Push bei gleichnamigem Oil-Rig-Empfänger erscheint; Broadcast des Empfängers bleibt still', async () => {
    const ports = await createFakePorts({ pushDelayMs: 5 });
    const db = openDb(':memory:');
    let onPush!: (p: PushNotification) => void;
    let events!: { broadcast(b: Record<string, unknown>): void };
    const core = createDesktopCore({
      db,
      auth: ports.auth,
      push: { ...ports.push, listen: (c, o, cb) => ((onPush = cb), ports.push.listen(c, o, cb)) },
      relay: { connect: (o, e) => ((events = e), ports.relay.connect(o, e)) },
      log: () => {},
      onChange: () => {},
    });
    try {
      core.start();
      expect((await core.link(async () => FAKE_CODE)).ok).toBe(true);
      await until(() => core.state().connection.connected && core.devices().devices.length === 4, 'verbunden');
      await until(() => core.devices().devices.every((d) => d.state !== 'pending'), 'Geräte gelesen');
      const relayId = core.devices().relayId!;
      const auto = core.automation;
      expect(auto.setOilRig(relayId, '4712', 'large')).toEqual({ ok: true });
      const raids = () => core.activity.events({ kinds: ['alarm'], limit: 50 }).events.map((e) => e.text);
      let n = 0;
      const push = (title: string) =>
        onPush({ id: `raid-${++n}`, channel: 'alarm', title, message: 'Raid!', body: { id: relayId, type: 'alarm' } });
      const rig = (value: boolean) => events.broadcast({ entityChanged: { entityId: 4712, payload: { value } } });

      // Push eines anderen, in der App nicht gekoppelten Alarms mit demselben Titel wie der Empfänger:
      // kein Broadcast des Empfängers, also ein Raid-Alarm (höchstens 2 s verzögert) und kein Oil-Rig-Timer
      push('Alarm Kern');
      expect(raids()).toEqual([]);
      const t0 = Date.now();
      await until(() => raids().length === 1, 'Raid-Alarm');
      expect(Date.now() - t0).toBeLessThan(PUSH_HOLD_MS + 500);
      expect(raids()).toEqual(['Raid-Alarm „Alarm Kern“']);
      expect(core.activity.state().timers).toEqual([]);

      // Broadcast des Empfängers, dann sein Push mit frei gewähltem Titel: still, Timer genau einmal
      rig(true);
      await until(() => core.activity.state().timers.length === 1, 'Oil-Rig-Timer');
      push('Kiste wird gehackt');
      await sleep(PUSH_HOLD_MS + 300);
      expect(raids()).toHaveLength(1);
      expect(core.activity.state().timers).toHaveLength(1);

      // Push vor dem Broadcast: zurückgehalten und dann still
      rig(false);
      push('Kiste wird gehackt');
      await sleep(300);
      rig(true);
      await sleep(PUSH_HOLD_MS + 300);
      expect(raids()).toHaveLength(1);
      expect(core.activity.state().timers).toHaveLength(1);

      // ein weiterer Push ohne Broadcast ist wieder ein Raid-Alarm
      push('Basis Nord');
      await until(() => raids().length === 2, 'zweiter Raid-Alarm');
    } finally {
      await core.stop();
      ports.stop();
    }
  }, 20_000);
});
