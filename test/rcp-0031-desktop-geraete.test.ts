// RCP-0031: Geräte der Desktop-App (Zustand, Schalten, Umbenennen, Entfernen) mit Fake-Relay und eigener Uhr.
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { DEVICE_MS, parseEntity, SWITCH_WAIT_MS } from '../apps/desktop/src/main/devices.js';
import { createFakePorts, FAKE_DEVICES } from '../apps/desktop/src/main/fake.js';
import { CHANNELS, type DeviceSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { devices } from '../packages/core/src/db/schema.js';
import {
  RustPlusError,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 3_600_000;
const CODE = 'code-aaaaaaaaaaaaaaaaaaaaaaaa';
const STEAM = '76561190000000011';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}
const relayError = () => new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');

type Events = {
  status(s: 'connecting' | 'connected' | 'closed', reason?: string): void;
  broadcast(b: Record<string, unknown>): void;
};

/** Relay mit Geräten je Server; Antworten lassen sich je Gerät ersetzen oder anhalten */
class FakeRelay implements RustPlusRelay {
  /** `<serverId> <art> <entityId>` */
  requests: string[] = [];
  /** Payload je `<serverId>:<entityId>`; fehlt der Eintrag, antwortet das Relay mit einem Fehler */
  entities = new Map<string, Record<string, unknown>>();
  /** Ersetzt die Antwort auf `getEntityInfo`/`setEntityValue` */
  override:
    ((serverId: string, kind: string, entityId: number) => Promise<Record<string, unknown>> | undefined) | undefined;
  current: { serverId: string; events: Events } | undefined;
  connect(opts: { serverId: string }, events: Events): RelayConnection {
    let closed = false;
    this.current = { serverId: opts.serverId, events };
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => {
        if (closed) throw new RustPlusError('UNAVAILABLE', 'geschlossen');
        const kind = Object.keys(body).find((k) => k !== 'entityId')!;
        if (kind === 'getInfo') return { info: { players: 1, maxPlayers: 10 } };
        if (kind !== 'getEntityInfo' && kind !== 'setEntityValue') return {};
        const entityId = Number(body.entityId);
        this.requests.push(`${opts.serverId} ${kind} ${entityId}`);
        const replaced = this.override?.(opts.serverId, kind, entityId);
        if (replaced) return replaced;
        const key = `${opts.serverId}:${entityId}`;
        const payload = this.entities.get(key);
        if (!payload) throw relayError();
        if (kind === 'setEntityValue') {
          payload.value = (body.setEntityValue as { value: boolean }).value;
          return { success: {} };
        }
        return { entityInfo: { type: 1, payload: { ...payload } } };
      },
      close: () => void (closed = true),
    };
  }
  count(kind: string, entityId?: number) {
    return this.requests.filter(
      (r) => r.includes(` ${kind} `) && (entityId === undefined || r.endsWith(` ${entityId}`)),
    ).length;
  }
  broadcast(entityId: number, payload: Record<string, unknown>) {
    this.current!.events.broadcast({ entityChanged: { entityId, payload } });
  }
}

const TC = {
  value: false,
  capacity: 24,
  hasProtection: true,
  protectionExpiry: (T0 + 7 * 3_600_000) / 1000,
  items: [
    { itemId: 10, quantity: 1000, itemIsBlueprint: false },
    { itemId: 20, quantity: 5, itemIsBlueprint: false },
    { itemId: 10, quantity: 500, itemIsBlueprint: false },
  ],
};

async function setup() {
  const time = { t: T0 };
  const now = () => time.t;
  const db = openDb(':memory:');
  const relay = new FakeRelay();
  relay.entities.set('relay-1:1', { value: true });
  relay.entities.set('relay-1:2', { value: false });
  relay.entities.set('relay-1:3', structuredClone(TC));
  let onPush!: (p: PushNotification) => void;
  const auth: RustPlusAuth = {
    loginUrl: () => 'https://login.example/',
    exchange: async () => ({ steamId: STEAM, token: 'token', expiresAt: now() + 30 * DAY }),
    steamName: async () => 'Alice',
    history: async () => [],
  };
  const push: RustPlusPush = {
    register: async () => ({}),
    unregister: async () => {},
    listen: async (_c, _o, cb) => ((onPush = cb), { stop: async () => {} }),
  };
  const logs: string[] = [];
  let changes = 0;
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    now,
    log: (a, t) => logs.push(`${a}: ${t}`),
    onChange: () => void changes++,
    // ohne den Abstand der Geräterunde (RCP-0045, dort eigens geprüft): die Tests hier warten in echter Zeit
    sleep: () => Promise.resolve(),
  });
  let pushes = 0;
  const send = (channel: string, title: string, body: Record<string, unknown>) =>
    onPush({ id: `p${pushes++}`, channel, title, message: '', body });
  const pairServer = (relayId: string, name: string) =>
    send('pairing', name, { id: relayId, type: 'server', name, playerId: STEAM, playerToken: '1' });
  const pairDevice = (relayId: string, entityId: number, entityType: number, entityName: string) =>
    send('pairing', entityName, { id: relayId, type: 'entity', entityId: String(entityId), entityType, entityName });
  await core.link(async () => CODE);
  pairServer('relay-1', 'Server Eins');
  pairDevice('relay-1', 1, 1, 'Licht');
  pairDevice('relay-1', 2, 2, 'Alarm Kern');
  pairDevice('relay-1', 3, 3, 'Haupt-TC');
  await until(() => core.state().connection.connected, 'verbunden');
  const list = () => core.devices().devices;
  const device = (entityId: number) => list().find((d) => d.entityId === String(entityId))!;
  /** alle Geräte haben einen Stand oder sind „nicht erreichbar“ */
  const settled = () =>
    until(() => list().every((d) => d.state === 'ok' || d.state === 'unreachable'), 'Geräte gelesen');
  return { time, db, relay, core, logs, send, pairServer, pairDevice, list, device, settled, changes: () => changes };
}

describe('RCP-0031 Antwort lesen', () => {
  it('[AK Storage] Gegenstände zusammengezählt und nach Menge sortiert, Plätze, Tool Cupboard mit Ablauf in ms', () => {
    expect(parseEntity(TC)).toEqual({
      value: false,
      storage: {
        items: [
          { itemId: 10, quantity: 1500, blueprint: false },
          { itemId: 20, quantity: 5, blueprint: false },
        ],
        slots: 3,
        capacity: 24,
        cupboard: true,
        protectionExpiry: T0 + 7 * 3_600_000,
      },
    });
  });

  it('[AK Storage] Blaupausen getrennt, kaputte Einträge und fehlende Felder ohne Absturz; TC ohne Upkeep', () => {
    const parsed = parseEntity({
      value: 'ja',
      hasProtection: true,
      items: [null, 'x', { itemId: 7, quantity: 'viel' }, { itemId: 7, quantity: 2, itemIsBlueprint: true }],
    });
    expect(parsed.value).toBe(false);
    expect(parsed.storage).toEqual({
      items: [
        { itemId: 7, quantity: 2, blueprint: true },
        { itemId: 7, quantity: 0, blueprint: false },
      ],
      slots: 4,
      capacity: 0,
      cupboard: true,
      protectionExpiry: 0,
    });
    expect(parseEntity(undefined)).toEqual({
      value: false,
      storage: { items: [], slots: 0, capacity: 0, cupboard: false, protectionExpiry: 0 },
    });
  });
});

describe('RCP-0031 Zustand', () => {
  it('[AK Zustand] ohne aktiven Server: leer, keine Anfrage', async () => {
    const db = openDb(':memory:');
    const relay = new FakeRelay();
    const core = createDesktopCore({
      db,
      auth: {} as RustPlusAuth,
      push: {} as RustPlusPush,
      relay,
      log: () => {},
      onChange: () => {},
    });
    expect(core.devices()).toEqual({
      server: null,
      relayId: null,
      connection: { connected: false, text: 'kein Server gekoppelt' },
      devices: [],
    });
    expect(relay.requests).toEqual([]);
  });

  it('[AK Zustand] nach dem Verbinden liest die App jedes Gerät einmal: Schalter, Alarm, Storage Monitor', async () => {
    const s = await setup();
    await s.settled();
    expect(s.core.devices()).toMatchObject({
      server: 'Server Eins',
      relayId: 'relay-1',
      connection: { connected: true },
    });
    expect(s.list()).toEqual<DeviceSummary[]>([
      {
        entityId: '1',
        name: 'Licht',
        pairedName: 'Licht',
        type: 'Smart Switch',
        kind: 'switch',
        state: 'ok',
        on: true,
        at: T0,
        lastTriggered: null,
        storage: null,
        busy: false,
      },
      {
        entityId: '2',
        name: 'Alarm Kern',
        pairedName: 'Alarm Kern',
        type: 'Smart Alarm',
        kind: 'alarm',
        state: 'ok',
        on: false,
        at: T0,
        lastTriggered: null,
        storage: null,
        busy: false,
      },
      {
        entityId: '3',
        name: 'Haupt-TC',
        pairedName: 'Haupt-TC',
        type: 'Storage Monitor',
        kind: 'storage',
        state: 'ok',
        on: null,
        at: T0,
        lastTriggered: null,
        storage: parseEntity(TC).storage,
        busy: false,
      },
    ]);
    expect(s.relay.count('getEntityInfo', 1)).toBe(1);
    expect(s.relay.count('getEntityInfo', 2)).toBe(1);
    expect(s.relay.count('getEntityInfo', 3)).toBe(1);
  });

  it('[AK Takt] höchstens eine Abfrage je Gerät in 60 s, auch bei vielen gleichzeitigen Aufrufen', async () => {
    const s = await setup();
    await s.settled();
    for (let i = 0; i < 20; i++) s.core.devices();
    s.time.t += DEVICE_MS - 1;
    s.core.devices();
    await sleep(20);
    expect(s.relay.count('getEntityInfo')).toBe(3);
    s.time.t += 1;
    s.relay.entities.get('relay-1:1')!.value = false;
    for (let i = 0; i < 20; i++) s.core.devices();
    await until(() => s.device(1).on === false, 'neuer Stand');
    await until(() => s.relay.count('getEntityInfo') === 6, 'zweite Runde');
    await sleep(20);
    expect(s.relay.count('getEntityInfo')).toBe(6);
  });

  it('[AK zerstört] Fehlerantwort von Rust+: „nicht erreichbar“, die übrigen Geräte bleiben bedienbar', async () => {
    const s = await setup();
    await s.settled();
    s.relay.entities.delete('relay-1:2');
    s.pairDevice('relay-1', 9, 1, 'Tor');
    s.time.t += DEVICE_MS;
    s.core.devices();
    await until(() => s.device(9).state === 'unreachable' && s.device(2).state === 'unreachable', 'nicht erreichbar');
    expect(s.device(9)).toMatchObject({ on: null });
    // der letzte bekannte Wert bleibt stehen
    expect(s.device(2)).toMatchObject({ on: false, at: T0 });
    expect(s.device(1)).toMatchObject({ state: 'ok', on: true });
    expect(await s.core.switchDevice('relay-1', '9', true)).toEqual({
      ok: false,
      text: 'Nicht geschaltet: Gerät nicht erreichbar (zerstört oder im Spiel entkoppelt?).',
    });
    expect(await s.core.switchDevice('relay-1', '1', false)).toEqual({ ok: true });
    // wieder da (z. B. neu gebaut und gekoppelt): der nächste Abruf hebt „nicht erreichbar“ auf
    s.relay.entities.set('relay-1:9', { value: true });
    s.time.t += DEVICE_MS;
    s.core.devices();
    await until(() => s.device(9).state === 'ok', 'wieder erreichbar');
  });

  it('[AK Fehler] keine Antwort (kein Relay-Fehler): der letzte Stand bleibt, Eintrag im Log', async () => {
    const s = await setup();
    await s.settled();
    s.relay.override = () => Promise.reject(new RustPlusError('UNAVAILABLE', 'keine Antwort'));
    s.time.t += DEVICE_MS;
    s.core.devices();
    await until(() => s.logs.filter((l) => l.includes('getEntityInfo')).length === 3, 'Fehler im Log');
    expect(s.device(1)).toMatchObject({ state: 'ok', on: true, at: T0 });
  });

  it('[AK Broadcast] entityChanged ändert den Stand sofort und ohne Anfrage; fremde Geräte werden ignoriert', async () => {
    const s = await setup();
    await s.settled();
    const before = s.changes();
    s.time.t += 1000;
    s.relay.broadcast(1, { value: false });
    s.relay.broadcast(999, { value: true });
    expect(s.device(1)).toMatchObject({ on: false, at: T0 + 1000 });
    // neuer Stand und (RCP-0032) der Eintrag im Ereignisprotokoll
    expect(s.changes()).toBe(before + 2);
    expect(s.relay.count('getEntityInfo')).toBe(3);
  });

  it('[AK Broadcast] Storage Monitor: ein Broadcast ohne Inhalt lässt den Stand stehen, einer mit Inhalt ersetzt ihn', async () => {
    const s = await setup();
    await s.settled();
    s.relay.broadcast(3, { value: true });
    expect(s.device(3).storage?.items).toHaveLength(2);
    s.relay.broadcast(3, { ...TC, items: [{ itemId: 30, quantity: 1, itemIsBlueprint: false }] });
    expect(s.device(3).storage?.items).toEqual([{ itemId: 30, quantity: 1, blueprint: false }]);
  });

  it('[AK Alarm] Broadcast „ausgelöst“ setzt „zuletzt ausgelöst“ einmal je Auslösung', async () => {
    const s = await setup();
    await s.settled();
    s.time.t += 5000;
    s.relay.broadcast(2, { value: true });
    expect(s.device(2)).toMatchObject({ on: true, lastTriggered: T0 + 5000 });
    s.time.t += 5000;
    s.relay.broadcast(2, { value: true });
    expect(s.device(2).lastTriggered).toBe(T0 + 5000);
    s.relay.broadcast(2, { value: false });
    s.time.t += 5000;
    s.relay.broadcast(2, { value: true });
    expect(s.device(2).lastTriggered).toBe(T0 + 15_000);
    // nur Smart Alarms führen den Zeitpunkt
    expect(s.db.select().from(devices).where(eq(devices.entityId, '1')).get()?.lastTriggered).toBeNull();
  });

  it('[AK Alarm] Alarm-Push setzt „zuletzt ausgelöst“ für den Smart Alarm mit diesem Kopplungsnamen auf diesem Server', async () => {
    const s = await setup();
    await s.settled();
    s.pairServer('relay-2', 'Server Zwei');
    s.pairDevice('relay-2', 2, 2, 'Alarm Kern');
    s.core.renameDevice('relay-1', '2', 'Kern');
    s.time.t += 60_000;
    s.send('alarm', 'Alarm Kern', { id: 'relay-1', type: 'alarm' });
    expect(s.device(2)).toMatchObject({ name: 'Kern', lastTriggered: T0 + 60_000 });
    s.send('alarm', 'Licht', { id: 'relay-1', type: 'alarm' });
    s.send('alarm', 'Alarm Kern', { type: 'alarm' });
    const rows = s.db.select().from(devices).all();
    expect(rows.filter((r) => r.lastTriggered !== null).map((r) => `${r.relayId}:${r.entityId}`)).toEqual([
      'relay-1:2',
    ]);
  });

  it('[AK Kopplung] ein neu gekoppeltes Gerät wird sofort gelesen, ohne die anderen erneut zu fragen', async () => {
    const s = await setup();
    await s.settled();
    s.relay.entities.set('relay-1:4', { value: true });
    s.pairDevice('relay-1', 4, 1, 'Turrets <b>Dach</b>');
    await until(() => s.device(4)?.state === 'ok', 'neues Gerät gelesen');
    expect(s.device(4)).toMatchObject({ name: 'Turrets <b>Dach</b>', on: true });
    expect(s.relay.count('getEntityInfo')).toBe(4);
  });
});

describe('RCP-0031 Server und Verbindung', () => {
  it('[AK Serverwechsel] kein Stand des alten Servers bei Geräten des neuen, auch bei gleicher Entity-ID', async () => {
    const s = await setup();
    await s.settled();
    s.pairServer('relay-2', 'Server Zwei');
    s.pairDevice('relay-2', 1, 1, 'Licht Zwei');
    // der neue Server antwortet erst später
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.relay.override = (serverId, kind) =>
      serverId === 'relay-2' && kind === 'getEntityInfo'
        ? gate.then(() => ({ entityInfo: { payload: { value: false } } }))
        : undefined;
    expect(s.core.useServer(s.core.state().servers[1]!.id)).toBe(true);
    expect(s.core.devices()).toMatchObject({ relayId: 'relay-2', devices: [{ name: 'Licht Zwei', on: null }] });
    await until(() => s.core.state().connection.connected, 'Server Zwei verbunden');
    await until(() => s.relay.count('getEntityInfo', 1) === 2, 'Anfrage an Server Zwei');
    expect(s.core.devices().devices).toMatchObject([{ state: 'pending', on: null, at: null }]);
    // Aktionen mit der Kennung des alten Servers werden abgelehnt
    expect(await s.core.switchDevice('relay-1', '1', false)).toMatchObject({ ok: false, text: /unbekannt/ });
    expect(s.core.renameDevice('relay-1', '1', 'x')).toMatchObject({ ok: false });
    expect(s.core.removeDevice('relay-1', '1')).toMatchObject({ ok: false });
    release();
    await until(() => s.core.devices().devices[0]!.state === 'ok', 'Stand von Server Zwei');
    expect(s.core.devices().devices[0]).toMatchObject({ on: false });
  });

  it('[AK Serverwechsel] eine späte Antwort des alten Servers wird verworfen', async () => {
    const s = await setup();
    await s.settled();
    s.pairServer('relay-2', 'Server Zwei');
    s.pairDevice('relay-2', 1, 1, 'Licht Zwei');
    s.relay.entities.set('relay-2:1', { value: false });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.relay.override = (serverId, kind) =>
      serverId === 'relay-1' && kind === 'getEntityInfo'
        ? gate.then(() => ({ entityInfo: { payload: { value: true } } }))
        : undefined;
    s.time.t += DEVICE_MS;
    s.core.devices();
    await until(() => s.relay.count('getEntityInfo', 1) === 2, 'Anfrage an Server Eins läuft');
    s.core.useServer(s.core.state().servers[1]!.id);
    await until(() => s.core.devices().devices[0]?.state === 'ok', 'Stand von Server Zwei');
    release();
    await sleep(20);
    expect(s.core.devices().devices).toMatchObject([{ name: 'Licht Zwei', on: false }]);
  });

  it('[AK Neuverbindung] ohne Verbindung letzter Stand und kein Schalten; nach dem Verbinden wird alles neu gelesen', async () => {
    const s = await setup();
    await s.settled();
    s.relay.current!.events.status('closed', 'Netz weg');
    const offline = s.core.devices();
    expect(offline.connection).toEqual({ connected: false, text: 'nicht verbunden: Netz weg' });
    expect(offline.devices[0]).toMatchObject({ state: 'ok', on: true });
    expect(await s.core.switchDevice('relay-1', '1', false)).toEqual({
      ok: false,
      text: 'Nicht geschaltet: nicht verbunden: Netz weg',
    });
    expect(s.relay.count('getEntityInfo')).toBe(3);
    expect(s.relay.count('setEntityValue')).toBe(0);
  });

  it('[AK Neuverbindung] eine neue Verbindung fragt jedes Gerät sofort wieder ab (auch vor Ablauf der 60 s)', async () => {
    const s = await setup();
    // RCP-0056: Teamchat-Befehle sind standardmäßig an; ihre Anmeldung (`getTeamChat` je Verbindung) kostet Vorrat der
    // Drossel, der bei stehender Uhr des Tests nicht nachwächst. Hier geht es nur um die Geräterunde.
    s.core.activity.setSettings({ teamChat: false });
    await s.settled();
    s.relay.entities.get('relay-1:1')!.value = false;
    // Wechsel hin und zurück erzwingt eine neue Verbindung
    s.pairServer('relay-2', 'Server Zwei');
    const [one, two] = s.core.state().servers;
    s.core.useServer(two!.id);
    await until(() => s.core.state().connection.connected, 'Server Zwei');
    s.core.useServer(one!.id);
    expect(s.device(1)).toMatchObject({ on: null });
    await s.settled();
    expect(s.device(1)).toMatchObject({ on: false });
    expect(s.relay.count('getEntityInfo')).toBe(6);
  });
});

describe('RCP-0031 Schalten', () => {
  it('[AK Schalten] schaltet, liest den Zustand nach und meldet Erfolg; währenddessen ist das Gerät gesperrt', async () => {
    const s = await setup();
    await s.settled();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.relay.override = (_s, kind) =>
      kind === 'setEntityValue'
        ? gate.then(() => ((s.relay.entities.get('relay-1:1')!.value = false), { success: {} }))
        : undefined;
    const first = s.core.switchDevice('relay-1', '1', false);
    expect(s.device(1)).toMatchObject({ busy: true, on: true });
    // gleichzeitiger zweiter Aufruf: abgelehnt, keine zweite Anfrage
    expect(await s.core.switchDevice('relay-1', '1', true)).toEqual({
      ok: false,
      text: 'Das Gerät wird gerade geschaltet.',
    });
    release();
    expect(await first).toEqual({ ok: true });
    expect(s.device(1)).toMatchObject({ busy: false, on: false, state: 'ok' });
    expect(s.relay.requests.slice(-2)).toEqual(['relay-1 setEntityValue 1', 'relay-1 getEntityInfo 1']);
    expect(s.relay.count('setEntityValue')).toBe(1);
  });

  it('[AK Schalten] die Karte zeigt den tatsächlichen Zustand: meldet das Gerät weiter „an“, ist das ein Fehler', async () => {
    const s = await setup();
    await s.settled();
    s.relay.override = (_s, kind) => (kind === 'setEntityValue' ? Promise.resolve({ success: {} }) : undefined);
    expect(await s.core.switchDevice('relay-1', '1', false)).toEqual({
      ok: false,
      text: 'Geschaltet, aber das Gerät meldet weiter „an“.',
    });
    expect(s.device(1)).toMatchObject({ on: true, busy: false });
  });

  it('[AK Frist] ohne Antwort nach 8 s (Uhr der App): verständlicher Fehler, Gerät wieder frei', async () => {
    const s = await setup();
    await s.settled();
    s.relay.override = (_s, kind) => (kind === 'setEntityValue' ? new Promise(() => {}) : undefined);
    const pending = s.core.switchDevice('relay-1', '1', false);
    s.time.t += SWITCH_WAIT_MS;
    expect(await pending).toEqual({ ok: false, text: 'Nicht geschaltet: Der Server antwortet nicht.' });
    expect(s.device(1)).toMatchObject({ busy: false, on: true, state: 'ok' });
  });

  it('[AK Frist] geschaltet, aber das Nachlesen bleibt aus: Erfolg ohne bestätigten Zustand', async () => {
    const s = await setup();
    await s.settled();
    s.relay.override = (_s, kind) => (kind === 'getEntityInfo' ? new Promise(() => {}) : undefined);
    const pending = s.core.switchDevice('relay-1', '1', false);
    await until(() => s.relay.count('getEntityInfo', 1) === 2, 'Nachlesen läuft');
    s.time.t += SWITCH_WAIT_MS;
    expect(await pending).toEqual({ ok: true, text: 'Geschaltet; der neue Zustand ist noch nicht bestätigt.' });
    expect(s.device(1)).toMatchObject({ busy: false });
  });

  it('[AK Schalten] nur Smart Switches des aktiven Servers; Alarm und Storage Monitor werden abgelehnt', async () => {
    const s = await setup();
    await s.settled();
    for (const id of ['2', '3']) {
      expect(await s.core.switchDevice('relay-1', id, true)).toEqual({
        ok: false,
        text: 'Nur Smart Switches lassen sich schalten.',
      });
    }
    expect(await s.core.switchDevice('relay-1', '77', true)).toMatchObject({ ok: false, text: /unbekannt/ });
    expect(await s.core.switchDevice('relay-9', '1', true)).toMatchObject({ ok: false, text: /unbekannt/ });
    expect(s.relay.count('setEntityValue')).toBe(0);
  });
});

describe('RCP-0031 Umbenennen und Entfernen', () => {
  it('[AK Umbenennen] eigener Name als eine druckbare Zeile, höchstens 50 Zeichen; der Kopplungsname bleibt', async () => {
    const s = await setup();
    await s.settled();
    expect(s.core.renameDevice('relay-1', '1', '  Licht\n<b>Dach</b>\u0007 ')).toEqual({ ok: true });
    expect(s.device(1)).toMatchObject({ name: 'Licht <b>Dach</b>', pairedName: 'Licht', on: true });
    expect(s.core.renameDevice('relay-1', '1', 'x'.repeat(50))).toEqual({ ok: true });
    expect(s.core.renameDevice('relay-1', '1', 'x'.repeat(51))).toEqual({
      ok: false,
      text: 'Name zu lang (höchstens 50 Zeichen).',
    });
    expect(s.core.renameDevice('relay-1', '1', ' \n ')).toEqual({ ok: false, text: 'Name fehlt.' });
    expect(s.core.renameDevice('relay-1', '77', 'Tor')).toMatchObject({ ok: false });
    expect(s.db.select().from(devices).where(eq(devices.entityId, '1')).get()).toMatchObject({
      name: 'Licht',
      alias: 'x'.repeat(50),
    });
  });

  it('[AK Entfernen] löscht Gerät und Stand; ein erneutes Koppeln beginnt ohne alten Stand', async () => {
    const s = await setup();
    await s.settled();
    expect(s.core.removeDevice('relay-1', '1')).toEqual({ ok: true });
    expect(s.list().map((d) => d.entityId)).toEqual(['2', '3']);
    expect(s.core.removeDevice('relay-1', '1')).toMatchObject({ ok: false });
    expect(s.core.state().servers[0]).toMatchObject({ devices: 2 });
    s.relay.entities.get('relay-1:1')!.value = false;
    s.pairDevice('relay-1', 1, 1, 'Licht');
    expect(s.device(1)).toMatchObject({ on: null, state: 'pending' });
    await s.settled();
    expect(s.device(1)).toMatchObject({ on: false });
  });

  it('[AK Entfernen] während einer laufenden Abfrage entfernt: die Antwort legt keinen Stand mehr an', async () => {
    const s = await setup();
    await s.settled();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    s.relay.override = (_s, kind, id) =>
      kind === 'getEntityInfo' && id === 1
        ? gate.then(() => ({ entityInfo: { payload: { value: true } } }))
        : undefined;
    s.time.t += DEVICE_MS;
    s.core.devices();
    await until(() => s.relay.count('getEntityInfo', 1) === 2, 'Abfrage läuft');
    s.core.removeDevice('relay-1', '1');
    release();
    await until(() => s.relay.count('getEntityInfo', 3) === 2, 'Runde fertig');
    s.pairDevice('relay-1', 1, 1, 'Licht');
    expect(s.device(1)).toMatchObject({ on: null });
  });
});

describe('RCP-0031 Brücke', () => {
  function setup2() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => (calls.push([name, ...args]), { ok: true as const });
    registerBridge(
      { handle: (channel, listener) => void handlers.set(channel, listener) },
      {
        info: () => ({ version: '1', dataDir: '/d', platform: 'win32', fake: false }),
        state: () => ({ account: null, servers: [], connection: { connected: false, text: '' }, linking: false }),
        link: async () => ({ ok: false, reason: 'cancelled', text: '' }),
        unlink: async () => true,
        useServer: () => true,
        overview: async () => ({}) as never,
        devices: () => ({ server: null, relayId: null, connection: { connected: false, text: '' }, devices: [] }),
        switchDevice: async (...a) => record('switch')(...a),
        renameDevice: record('rename'),
        removeDevice: record('remove'),
        activity: {} as never,
        // RCP-0033: die Aufrufe selbst prüft rcp-0033
        map: {} as never,
        // RCP-0034: die Aufrufe selbst prüft rcp-0034
        minimap: {} as never,
        // RCP-0035: die Aufrufe selbst prüft rcp-0035
        stats: {} as never,
        // RCP-0036: die Aufrufe selbst prüft rcp-0036
        cameras: {} as never,
        // RCP-0037, RCP-0038: die Aufrufe selbst prüfen rcp-0037 und rcp-0038
        autoServer: {} as never,
        update: {} as never,
        // RCP-0042: die Aufrufe selbst prüft rcp-0042
        automation: {} as never,
        openRelease: () => false,
        viewer: () => 'main',
        trusted: () => true,
      },
    );
    return { handlers, calls };
  }
  const bad = { ok: false, text: 'Ungültige Eingabe.' };

  it('[AK Brücke] gültige Eingaben gehen durch', async () => {
    const { handlers, calls } = setup2();
    expect(await handlers.get(CHANNELS.switchDevice)!({}, 'relay-1', '4711', true)).toEqual({ ok: true });
    expect(handlers.get(CHANNELS.renameDevice)!({}, 'relay-1', '4711', 'Tor')).toEqual({ ok: true });
    expect(handlers.get(CHANNELS.removeDevice)!({}, 'relay-1', '4711')).toEqual({ ok: true });
    expect(calls).toEqual([
      ['switch', 'relay-1', '4711', true],
      ['rename', 'relay-1', '4711', 'Tor'],
      ['remove', 'relay-1', '4711'],
    ]);
  });

  it('[AK Brücke] falsche Typen, Entity-IDs und überlange Namen werden abgelehnt, bevor etwas geschieht', async () => {
    const { handlers, calls } = setup2();
    const sw = handlers.get(CHANNELS.switchDevice)!;
    for (const args of [
      ['relay-1', 4711, true],
      ['relay-1', '47 11', true],
      ['relay-1', '-1', true],
      ['relay-1', '1'.repeat(21), true],
      ['relay-1', '4711', 'true'],
      ['relay-1', '4711', 1],
      ['', '4711', true],
      [null, '4711', true],
      ['x'.repeat(201), '4711', true],
      [],
    ]) {
      expect(await sw({}, ...args)).toEqual(bad);
    }
    const rename = handlers.get(CHANNELS.renameDevice)!;
    for (const args of [
      ['relay-1', '4711', 7],
      ['relay-1', '4711', undefined],
      ['relay-1', '4711', 'x'.repeat(201)],
      ['relay-1', {}, 'Tor'],
    ]) {
      expect(rename({}, ...args)).toEqual(bad);
    }
    expect(handlers.get(CHANNELS.removeDevice)!({}, 'relay-1', '1; drop')).toEqual(bad);
    expect(handlers.get(CHANNELS.removeDevice)!({}, 7, '1')).toEqual(bad);
    expect(calls).toEqual([]);
  });
});

describe('RCP-0031 Probe-Daten', () => {
  it('[AK Probemodus] Schalter, Alarm, Tool Cupboard und ein zerstörtes Gerät; Schalten schickt den Broadcast', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const db = openDb(':memory:');
      let changes = 0;
      const core = createDesktopCore({ db, ...fake, log: () => {}, onChange: () => void changes++ });
      const back = `${fake.returnUrl}#code=probe-code-0123456789-abcdef`;
      expect(await core.link(async () => back)).toMatchObject({ ok: true });
      await until(() => core.state().connection.connected, 'Probe verbunden');
      const relayId = core.devices().relayId!;
      await until(
        () =>
          core.devices().devices.length === FAKE_DEVICES.length &&
          core.devices().devices.every((d) => d.state !== 'pending'),
        'Probe-Geräte gelesen',
      );
      expect(core.devices().devices.map((d) => [d.name, d.kind, d.state, d.on])).toEqual([
        ['Licht Base', 'switch', 'ok', false],
        ['Alarm Kern', 'alarm', 'ok', false],
        ['Haupt-TC', 'storage', 'ok', null],
        ['Tor alt', 'switch', 'unreachable', null],
      ]);
      const tc = core.devices().devices[2]!.storage!;
      expect(tc).toMatchObject({ cupboard: true, slots: 7, capacity: 24 });
      expect(tc.items[0]).toEqual({ itemId: -2099697608, quantity: 9800, blueprint: false });
      expect(tc.protectionExpiry - Date.now()).toBeGreaterThan(7 * 3_600_000);
      expect(tc.protectionExpiry - Date.now()).toBeLessThan(8 * 3_600_000);

      expect(await core.switchDevice(relayId, '4711', true)).toEqual({ ok: true });
      expect(core.devices().devices[0]).toMatchObject({ on: true, busy: false });
      // der Broadcast der Probe kommt kurz danach und meldet denselben Zustand
      const before = changes;
      await until(() => changes > before, 'Broadcast');
      expect(core.devices().devices[0]).toMatchObject({ on: true });
      expect(await core.switchDevice(relayId, '4714', true)).toMatchObject({ ok: false, text: /nicht erreichbar/ });
      await core.stop();
    } finally {
      fake.stop();
    }
  });
});
