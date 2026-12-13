// RCP-0054, App: Team-Einträge der Karte (Abruf, lokale Kopie, Wechsel der Sichtbarkeit, Ebene, was hinausgeht) und
// die echte Umsetzung gegen den echten Companion-Server an 127.0.0.1.
import { afterEach, describe, expect, it } from 'vitest';
import {
  companionApi,
  CompanionError,
  parseMapList,
  type CompanionAccountApi,
  type CompanionMapFields,
  type CompanionMapItem,
} from '../apps/desktop/src/main/companion-api.js';
import { createBases } from '../apps/desktop/src/main/bases.js';
import { cleanLayers, createMap, DEFAULT_LAYERS, wipeKey } from '../apps/desktop/src/main/map.js';
import { createMapItems } from '../apps/desktop/src/main/mapitems.js';
import { parseTeam } from '../apps/desktop/src/main/overview.js';
import { probeMapImage } from '../apps/desktop/src/main/probe-image.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createSharedMap, SHARED_POLL_MS } from '../apps/desktop/src/main/sharedmap.js';
import { MAP_LAYERS, type MapState, type Overview } from '../apps/desktop/src/shared/api.js';
import type { MapItemInput } from '../apps/desktop/src/shared/mapitems.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';
import { ALICE, BOB, CARL, harness, RELAY, signIn } from './helpers/companion-login.js';

const T0 = Date.parse('2026-12-13T12:00:00Z');
const DAY = 24 * 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INFO = { players: 1, maxPlayers: 10, queued: 0, mapSize: 3750, seed: 42, wipeAt: T0 - 5 * DAY };
const WIPE = wipeKey(INFO);
const MARKER: MapItemInput = {
  kind: 'marker',
  name: 'Basis',
  note: 'Airlock Nord',
  color: 'red',
  icon: 'home',
  x: 1800,
  y: 2300,
  x2: null,
  y2: null,
  radius: null,
  visibility: 'own',
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** Companion-Server im Speicher mit Schaltern für Fehler; zählt Aufrufe */
function stubServer(now: () => number) {
  const s = {
    rows: [] as CompanionMapItem[],
    next: 100,
    calls: [] as string[],
    down: false,
    failCreate: false,
    failDelete: false,
    noReport: false,
    /** Einträge anderer änderbar (frische Team-Beziehung) */
    fresh: true,
    sent: [] as unknown[],
  };
  const gate = (what: string) => {
    s.calls.push(what);
    if (s.down) throw new CompanionError('unreachable');
    if (s.noReport) throw new CompanionError('refused', { status: 403, code: 'no_report', text: 'keine Meldung' });
  };
  const rev = () => `r${JSON.stringify(s.rows).length}-${s.rows.map((r) => r.updatedAt).join('.')}`;
  const view = (r: CompanionMapItem): CompanionMapItem => ({ ...r, writable: r.owner === 'self' || s.fresh });
  const api: CompanionAccountApi = {
    me: async () => {
      throw new Error('nicht erwartet');
    },
    revokeDevice: async () => {
      throw new Error('nicht erwartet');
    },
    reportTeam: async () => {
      throw new Error('nicht erwartet');
    },
    team: async () => {
      throw new Error('nicht erwartet');
    },
    async mapItems(_relay, _wipe, r) {
      gate('list');
      const current = rev();
      if (r === current) return { rev: current, unchanged: true };
      return { rev: current, unchanged: false, items: s.rows.map(view), own: { count: 0, max: 200 } };
    },
    async createMapItem(_relay, _wipe, fields: CompanionMapFields) {
      gate('create');
      s.sent.push(fields);
      if (s.failCreate) throw new CompanionError('refused', { status: 409, code: 'too_many', text: 'zu viele' });
      const row: CompanionMapItem = {
        ...fields,
        id: s.next++,
        owner: 'self',
        writable: true,
        createdAt: now(),
        updatedAt: now(),
        updatedBy: 'self',
      };
      s.rows.push(row);
      return row;
    },
    async updateMapItem(_relay, _wipe, id, fields, updatedAt) {
      gate('update');
      const r = s.rows.find((x) => x.id === id);
      if (!r) throw new CompanionError('refused', { status: 404, code: 'not_found', text: 'Eintrag nicht gefunden' });
      if (r.owner !== 'self' && !s.fresh) {
        throw new CompanionError('refused', { status: 409, code: 'stale_team', text: 'Nur lesen: gehört Dresh' });
      }
      if (r.updatedAt !== updatedAt) {
        throw new CompanionError('refused', { status: 409, code: 'changed', text: 'geändert', item: view(r) });
      }
      Object.assign(r, fields, { updatedAt: r.updatedAt + 1, updatedBy: 'self' });
      return view(r);
    },
    async deleteMapItem(_relay, _wipe, id, updatedAt) {
      gate('delete');
      if (s.failDelete) throw new CompanionError('unreachable');
      const r = s.rows.find((x) => x.id === id);
      if (!r || r.updatedAt !== updatedAt) throw new CompanionError('refused', { status: 404, code: 'not_found' });
      s.rows.splice(s.rows.indexOf(r), 1);
    },
  };
  return { s, api };
}

/** Rust+-Verbindung, wie `createMap` sie braucht (Bild, Serverinfo, keine Marker) */
function fakeServers(): ServerLink {
  return {
    active: () => ({ relayId: 'relay-1', name: 'Server Eins' }),
    connected: () => true,
    connectionId: () => 1,
    reason: () => '',
    async request(body: Record<string, unknown>) {
      if ('getMap' in body) {
        return { map: { width: 400, height: 400, oceanMargin: 50, jpgImage: new Uint8Array(probeMapImage(8, 1)) } };
      }
      return { mapMarkers: { markers: [] } };
    },
  } as unknown as ServerLink;
}

function setup(o: { db?: Db; access?: boolean; stub?: ReturnType<typeof stubServer>; time?: { t: number } } = {}) {
  const time = o.time ?? { t: T0 };
  const now = () => time.t;
  const db = o.db ?? openDb(':memory:');
  const stub = o.stub ?? stubServer(now);
  const access = { on: o.access ?? true, key: 'anmeldung-1' };
  const reports: string[] = [];
  const logs: string[] = [];
  const relinks: [number, number][] = [];
  const shared = createSharedMap({
    store: createStore(db),
    now,
    log: (area, text) => logs.push(`${area}: ${text}`),
    access: () => (access.on ? { api: stub.api, key: access.key } : undefined),
    noReport: (relay) => reports.push(relay),
    blocker: () => 'Keine Verbindung zu Rust+.',
    onChange: () => {},
  });
  const team = parseTeam(
    { leaderSteamId: '1', members: [{ steamId: '1', name: 'Ich', x: 1, y: 1, isOnline: true }] },
    3750,
  );
  const map = createMap({
    db,
    servers: fakeServers(),
    now,
    log: () => {},
    overview: async () =>
      ({
        server: 'Server Eins',
        connection: { connected: true, text: 'verbunden' },
        at: null,
        info: INFO,
        time: null,
        team,
        devices: [],
      }) as unknown as Overview,
    self: () => '1',
    store: createStore(db),
    onChange: () => {},
    shared,
    relinkBase: (_r, _w, from, to) => relinks.push([from, to]),
  });
  const ctx = { relayId: 'relay-1', wipe: WIPE };
  /** liest, bis Karte und ein Abruf der Team-Einträge durch sind */
  const loaded = async (): Promise<MapState> => {
    for (let i = 0; i < 200; i++) {
      const r = await map.read();
      if (r.status === 'ok') {
        await sleep(3);
        return map.read();
      }
      await sleep(3);
    }
    throw new Error('Karte nicht geladen');
  };
  return { map, shared, stub, db, time, access, reports, logs, relinks, ctx, loaded };
}

const dresh = (id: number, t: number): CompanionMapItem => ({
  id,
  kind: 'marker',
  name: 'Dreshs Kiste',
  note: 'Schwefel',
  color: 'yellow',
  icon: 'box',
  x: 1500,
  y: 2000,
  x2: null,
  y2: null,
  radius: null,
  owner: 'Dresh',
  writable: true,
  createdAt: t,
  updatedAt: t,
  updatedBy: 'Dresh',
});

describe('RCP-0054 App: ohne Server wie bisher', () => {
  it('[AK ohne Server] ohne Anmeldung per Steam: keine Team-Einträge, keine Anfrage, „Team“ abgelehnt', async () => {
    const s = setup({ access: false });
    const state = await s.loaded();
    expect(state.shared).toBeNull();
    expect((await s.map.saveItem(s.ctx, null, MARKER)).ok).toBe(true);
    const team = await s.map.saveItem(s.ctx, null, { ...MARKER, visibility: 'team' });
    expect(team).toMatchObject({ ok: false, text: expect.stringContaining('per Steam') });
    expect((await s.map.read()).items.map((i) => [i.id > 0, i.visibility])).toEqual([[true, 'own']]);
    expect(s.stub.s.calls).toEqual([]);
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .filter((r) => r.key === 'desktopSharedMap' && r.value !== 'null'),
    ).toEqual([]);
    // auch ganz ohne Modul (Tests einzelner Module, App ohne Companion-Server)
    const plain = createMap({
      db: openDb(':memory:'),
      servers: fakeServers(),
      now: () => T0,
      log: () => {},
      overview: async () => ({ connection: { connected: false, text: 'x' } }) as unknown as Overview,
      self: () => undefined,
      store: createStore(openDb(':memory:')),
      onChange: () => {},
    });
    expect(await plain.saveItem(s.ctx, -5, MARKER)).toMatchObject({ ok: false });
  });
});

describe('RCP-0054 App: Abruf und Anzeige', () => {
  it('[AK Abruf] beim Lesen der Karte, dann höchstens alle 15 s mit `rev`; fremde mit Besitzer, negative IDs', async () => {
    const s = setup();
    s.stub.s.rows.push(dresh(7, T0 - 1000));
    const state = await s.loaded();
    expect(s.stub.s.calls).toEqual(['list']);
    expect(state.shared).toMatchObject({ live: true, text: null, own: 0 });
    expect(state.items).toMatchObject([
      { id: -7, name: 'Dreshs Kiste', visibility: 'team', team: { owner: 'Dresh', readOnly: null } },
    ]);
    await s.map.read();
    expect(s.stub.s.calls).toEqual(['list']);
    s.time.t += SHARED_POLL_MS;
    await s.map.read();
    await sleep(3);
    expect(s.stub.s.calls).toEqual(['list', 'list']);
    // ohne offene Karte (kein `read`) fragt die App nicht
    s.time.t += 10 * SHARED_POLL_MS;
    await sleep(10);
    expect(s.stub.s.calls).toHaveLength(2);
  });

  it('[AK Ebene] „Einträge von Teammitgliedern“: Standard an, gemerkt, auch für die Minimap', async () => {
    expect(MAP_LAYERS).toContain('shared');
    expect(DEFAULT_LAYERS.shared).toBe(true);
    expect(cleanLayers({ shared: false, x: true })).toEqual({ shared: false });
    const s = setup();
    await s.loaded();
    expect(s.map.setLayers({ shared: false }).shared).toBe(false);
    expect(s.map.layers().shared).toBe(false);
    // die Einträge bleiben im Stand; ausgeblendet wird in der Oberfläche (Karte und Minimap haben eigene Ebenen)
    s.stub.s.rows.push(dresh(8, T0));
    s.time.t += SHARED_POLL_MS;
    await s.map.read();
    await sleep(3);
    expect((await s.map.read()).items.map((i) => i.team?.owner)).toEqual(['Dresh']);
  });
});

describe('RCP-0054 App: Wechsel der Sichtbarkeit', () => {
  it('[AK Wechsel] „nur ich“ → „Team“: erst am Server anlegen, dann lokal löschen; Basis-Verknüpfung folgt', async () => {
    const s = setup();
    await s.loaded();
    const local = await s.map.saveItem(s.ctx, null, MARKER);
    if (!local.ok) throw new Error(local.text);
    // Fehler am Ziel: die Quelle bleibt
    s.stub.s.failCreate = true;
    const failed = await s.map.saveItem(s.ctx, local.item.id, { ...MARKER, visibility: 'team' }, local.item.updatedAt);
    expect(failed).toMatchObject({ ok: false, text: 'Zu viele.' });
    expect((await s.map.read()).items.map((i) => i.id)).toEqual([local.item.id]);
    expect(s.relinks).toEqual([]);
    s.stub.s.failCreate = false;
    const moved = await s.map.saveItem(
      s.ctx,
      local.item.id,
      { ...MARKER, name: 'Geteilt', visibility: 'team' },
      local.item.updatedAt,
    );
    if (!moved.ok) throw new Error(moved.text);
    expect(moved.item).toMatchObject({ id: -100, name: 'Geteilt', visibility: 'team', team: { owner: null } });
    expect(s.relinks).toEqual([[local.item.id, -100]]);
    expect(createMapItems({ db: s.db, now: () => T0 }).list({ relayId: 'relay-1', wipe: WIPE, mapSize: 3750 })).toEqual(
      [],
    );
    // gesendet: genau die Felder des Eintrags, keine Sichtbarkeit, keine ID der App
    expect(Object.keys(s.stub.s.sent.at(-1) as object).sort()).toEqual(
      ['color', 'icon', 'kind', 'name', 'note', 'radius', 'x', 'x2', 'y', 'y2'].sort(),
    );
    await sleep(3);
    expect((await s.map.read()).items.map((i) => [i.id, i.name])).toEqual([[-100, 'Geteilt']]);
  });

  it('[AK Wechsel] „Team“ → „nur ich“ (nur eigene): lokal anlegen, dann am Server löschen; scheitert das, bleibt die Quelle', async () => {
    const s = setup();
    s.stub.s.rows.push(dresh(7, T0 - 1000));
    await s.loaded();
    const made = await s.map.saveItem(s.ctx, null, { ...MARKER, visibility: 'team' });
    if (!made.ok) throw new Error(made.text);
    expect(made.item.id).toBe(-100);
    // Löschen am Server scheitert: die lokale Kopie wird zurückgenommen, der Team-Eintrag bleibt
    s.stub.s.failDelete = true;
    const failed = await s.map.saveItem(s.ctx, -100, { ...MARKER, visibility: 'own' }, made.item.updatedAt);
    expect(failed.ok).toBe(false);
    const after = createMapItems({ db: s.db, now: () => T0 }).list({ relayId: 'relay-1', wipe: WIPE, mapSize: 3750 });
    expect(after).toEqual([]);
    expect(s.stub.s.rows.map((r) => r.id)).toEqual([7, 100]);
    expect(s.relinks).toEqual([]);
    // Nacharbeit RCP-0055: nach dem Netzfehler hat die App nachgesehen (Eintrag noch da) und den Stand neu
    expect(s.stub.s.calls.lastIndexOf('list')).toBeGreaterThan(s.stub.s.calls.lastIndexOf('delete'));
    expect((await s.map.read()).shared).toMatchObject({ live: true });
    s.stub.s.failDelete = false;
    s.time.t += SHARED_POLL_MS;
    await s.map.read();
    await sleep(3);
    expect((await s.map.read()).shared!.live).toBe(true);
    const back = await s.map.saveItem(
      s.ctx,
      -100,
      { ...MARKER, name: 'Zurück', visibility: 'own' },
      made.item.updatedAt,
    );
    if (!back.ok) throw new Error(back.text);
    expect(back.item).toMatchObject({ name: 'Zurück', visibility: 'own' });
    expect(back.item.id).toBeGreaterThan(0);
    expect(s.relinks).toEqual([[-100, back.item.id]]);
    expect(s.stub.s.rows.map((r) => r.id)).toEqual([7]);
    // fremde Einträge lassen sich nicht auf „nur ich“ stellen
    const foreign = await s.map.saveItem(s.ctx, -7, { ...MARKER, visibility: 'own' }, T0 - 1000);
    expect(foreign).toMatchObject({ ok: false, text: expect.stringContaining('Nur eigene') });
    expect(s.stub.s.rows.map((r) => r.id)).toEqual([7]);
  });

  it('[AK Ändern] fremde mit frischer Beziehung ja, sonst nur lesen; `changed` zeigt den neuen Stand', async () => {
    const s = setup();
    s.stub.s.rows.push(dresh(7, T0 - 1000));
    await s.loaded();
    const ok = await s.map.saveItem(s.ctx, -7, { ...dreshInput(), name: 'Kiste 2', visibility: 'team' }, T0 - 1000);
    expect(ok).toMatchObject({ ok: true, item: { name: 'Kiste 2', team: { owner: 'Dresh' } } });
    // inzwischen geändert (vom Server gemeldet): abgelehnt, Kopie mit dem Stand des Servers
    s.stub.s.rows[0]!.updatedAt += 5;
    s.stub.s.rows[0]!.name = 'Von Dresh geändert';
    const stale = await s.map.saveItem(s.ctx, -7, { ...dreshInput(), visibility: 'team' }, T0 - 999);
    expect(stale).toMatchObject({ ok: false, stale: true });
    expect((await s.map.read()).items[0]).toMatchObject({ name: 'Von Dresh geändert' });
    // keine frische Beziehung mehr: nur lesen, mit Grund
    s.stub.s.fresh = false;
    s.time.t += SHARED_POLL_MS;
    await s.map.read();
    await sleep(3);
    const item = (await s.map.read()).items[0]!;
    expect(item.team?.readOnly).toContain('24 Stunden');
    const refused = await s.map.saveItem(s.ctx, -7, { ...dreshInput(), visibility: 'team' }, item.updatedAt);
    expect(refused).toMatchObject({ ok: false, text: 'Nur lesen: gehört Dresh.' });
  });
});

describe('RCP-0054 App: Basen und Team-Marker', () => {
  it('[AK Basen] eine lokale Basis kann auf einen Team-Marker zeigen; der Wechsel hängt die Verknüpfung um', () => {
    const db = openDb(':memory:');
    const team = [{ id: -7, name: 'Dreshs Kiste', grid: 'K12', x: 1500, y: 2000 }];
    const bases = createBases({
      db,
      store: createStore(db),
      now: () => T0,
      log: () => {},
      active: () => ({ relayId: 'relay-1', name: 'Server Eins' }),
      wipe: () => ({ key: WIPE, mapSize: 3750, complete: true, askedAt: T0 }),
      connected: () => true,
      sharedMarkers: () => team,
      onChange: () => {},
    });
    const ctx = { relayId: 'relay-1', wipe: WIPE };
    expect(bases.state().choices.markers).toEqual(team);
    const made = bases.save(ctx, null, { name: 'Haus', note: '', markerId: -7, devices: [], cameras: [] });
    if (!made.ok) throw new Error(made.text);
    expect(bases.state().bases[0]!.marker).toMatchObject({ id: -7, name: 'Dreshs Kiste' });
    expect(bases.markerNames('relay-1', WIPE)).toEqual(new Map([[-7, 'Haus']]));
    // Team → nur ich: die Basis zeigt auf den neuen lokalen Marker
    bases.relinkMarker('relay-1', WIPE, -7, 12);
    expect(bases.markerNames('relay-1', WIPE)).toEqual(new Map([[12, 'Haus']]));
    // ein Marker, den es nicht gibt, gilt als nicht verknüpft (wie bisher)
    expect(bases.state().bases[0]!.marker).toBeNull();
    expect(bases.save(ctx, null, { name: 'X', note: '', markerId: 0, devices: [], cameras: [] }).ok).toBe(false);
  });
});

const dreshInput = (): MapItemInput => ({
  ...MARKER,
  name: 'Dreshs Kiste',
  color: 'yellow',
  icon: 'box',
  x: 1500,
  y: 2000,
});

describe('RCP-0054 App: ohne Verbindung zum Companion-Server', () => {
  it('[AK Kopie] letzter Stand gekennzeichnet, nur lesen, übersteht den Neustart; abgemeldet: verworfen', async () => {
    const db = openDb(':memory:');
    const time = { t: T0 };
    const stub = stubServer(() => time.t);
    stub.s.rows.push(dresh(7, T0 - 1000));
    const s = setup({ db, stub, time });
    await s.loaded();
    stub.s.down = true;
    s.time.t += SHARED_POLL_MS;
    await s.map.read();
    await sleep(3);
    const offline = await s.map.read();
    expect(offline.shared).toMatchObject({ live: false, at: T0, text: 'Der Companion-Server ist nicht erreichbar.' });
    expect(offline.items[0]!.team?.readOnly).toContain('Ohne Verbindung');
    const calls = stub.s.calls.length;
    const refused = await s.map.saveItem(s.ctx, -7, { ...dreshInput(), visibility: 'team' }, T0 - 1000);
    expect(refused).toMatchObject({ ok: false, text: expect.stringContaining('Ohne Verbindung') });
    expect(await s.map.deleteItem(s.ctx, -7, T0 - 1000)).toMatchObject({ ok: false });
    expect(stub.s.calls.length).toBe(calls);
    expect(s.logs.filter((l) => l.includes('Team-Einträge'))).toEqual([
      'companion: Team-Einträge der Karte: Abruf fehlgeschlagen (unreachable)',
    ]);
    // Neustart der App ohne Server: die Kopie zeigt den letzten Stand
    const again = setup({ db, stub, time });
    const restarted = await again.loaded();
    expect(restarted.items.map((i) => i.name)).toEqual(['Dreshs Kiste']);
    expect(restarted.shared).toMatchObject({ live: false, at: T0 });
    // abgemeldet: keine Team-Einträge, Kopie gelöscht
    again.access.on = false;
    const out = await again.map.read();
    expect(out.shared).toBeNull();
    expect(out.items).toEqual([]);
    expect(
      db
        .select()
        .from(rustState)
        .all()
        .find((r) => r.key === 'desktopSharedMap')?.value,
    ).toBe('null');
    // eine andere Anmeldung sieht die Kopie der früheren nie
    again.access.on = true;
    again.access.key = 'anmeldung-2';
    stub.s.down = true;
    expect((await again.map.read()).items).toEqual([]);
  });

  it('[AK no_report] 403 `no_report`: Team-Meldung anstoßen, Erklärung mit Grund', async () => {
    const s = setup();
    s.stub.s.noReport = true;
    const state = await s.loaded();
    expect(s.reports).toEqual(['relay-1']);
    expect(state.shared!.text).toBe(
      'Der Companion-Server kennt noch keine Team-Meldung von dir für diesen Server. Keine Verbindung zu Rust+.',
    );
  });
});

describe('RCP-0054 App: was hinausgeht', () => {
  it('[AK Rümpfe] genau Relay-ID, Wipe-Kennung und die Felder des Eintrags; strenge Prüfung der Antworten', async () => {
    const seen: { method: string; url: string; body: unknown }[] = [];
    const item = { ...dresh(9, T0), id: '9' };
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const answer =
        init.method === 'GET'
          ? { rev: 'abc', unchanged: false, items: [item], own: { count: 0, max: 200 } }
          : init.method === 'DELETE'
            ? { result: 'deleted', id: '9' }
            : { result: init.method === 'POST' ? 'created' : 'updated', item };
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    const api = companionApi('https://companion.example.org', 'rc_token-0123456789abcdef', fetchImpl);
    const fields = { ...MARKER, visibility: 'team', id: -3, team: { owner: null } } as unknown as CompanionMapFields;
    await api.mapItems!('relay/x', WIPE, 'rev1');
    await api.createMapItem!('relay/x', WIPE, fields);
    await api.updateMapItem!('relay/x', WIPE, 9, fields, 1234);
    await api.deleteMapItem!('relay/x', WIPE, 9, 1234);
    const w = encodeURIComponent(WIPE);
    expect(seen.map((r) => `${r.method} ${r.url.replace('https://companion.example.org', '')}`)).toEqual([
      `GET /api/v1/map/items?relay=relay%2Fx&wipe=${w}&rev=rev1`,
      'POST /api/v1/map/items',
      `PATCH /api/v1/map/items/9?relay=relay%2Fx&wipe=${w}`,
      `DELETE /api/v1/map/items/9?relay=relay%2Fx&wipe=${w}&updatedAt=1234`,
    ]);
    const keys = ['color', 'icon', 'kind', 'name', 'note', 'radius', 'x', 'x2', 'y', 'y2'];
    expect(Object.keys(seen[1]!.body as object).sort()).toEqual([...keys, 'relay', 'wipe'].sort());
    expect(Object.keys(seen[2]!.body as object).sort()).toEqual([...keys, 'updatedAt'].sort());
    // keine ungeprüfte Wipe-Kennung, keine ID außerhalb
    await expect(api.mapItems!('r', 'kein wipe')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(api.deleteMapItem!('r', WIPE, -1, 1)).rejects.toMatchObject({ kind: 'invalid' });
    expect(seen).toHaveLength(4);
    // Antworten streng: unbekannte Farbe, fehlendes Feld, zu viele Einträge
    expect(() =>
      parseMapList({ rev: 'a', unchanged: false, items: [{ ...item, color: 'pink' }], own: { count: 0, max: 1 } }),
    ).toThrow();
    expect(() =>
      parseMapList({
        rev: 'a',
        unchanged: false,
        items: [{ ...item, writable: undefined }],
        own: { count: 0, max: 1 },
      }),
    ).toThrow();
    expect(parseMapList({ rev: 'a', unchanged: true })).toEqual({ rev: 'a', unchanged: true });
  });
});

describe('RCP-0054 App gegen den echten Companion-Server', () => {
  it('[AK Ende zu Ende] Alice und Bob im Team teilen Einträge, Carl sieht nichts; Bob ändert, Alice sieht es', async () => {
    const h = await harness({
      limits: {
        perToken: { burst: 10_000, perSec: 1000 },
        writesPerToken: { burst: 10_000, perSec: 1000 },
        teamReportsPerUser: { burst: 10_000, perSec: 1000 },
      },
    });
    closers.push(() => h.close());
    const names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CARL]: 'Carl' };
    const app = async (steamId: string, team: string[]) => {
      const token = await signIn(h, steamId);
      const api = companionApi(h.base, token);
      await api.reportTeam({
        server: { relay: RELAY, name: 'Mein Rust-Server' },
        members: [steamId, ...team].map((id) => ({ steamId: id, name: names[id]! })),
        leader: null,
      });
      const db = openDb(':memory:');
      const time = { t: Date.now() };
      const shared = createSharedMap({
        store: createStore(db),
        now: () => time.t,
        log: () => {},
        access: () => ({ api, key: token.slice(0, 12) }),
        noReport: () => {},
        blocker: () => undefined,
        onChange: () => {},
      });
      /** Abruf anstoßen und warten, bis die Kopie den Stand des Servers hat */
      const read = async () => {
        time.t += SHARED_POLL_MS;
        shared.read(RELAY, WIPE, 3750);
        for (let i = 0; i < 100; i++) {
          await sleep(5);
          const r = shared.read(RELAY, WIPE, 3750)!;
          if (r.state.at !== null && r.state.at >= time.t) return r;
        }
        throw new Error('kein Abruf');
      };
      return { shared, read };
    };
    const alice = await app(ALICE, [BOB]);
    const bob = await app(BOB, [ALICE]);
    const carl = await app(CARL, []);
    await alice.read();
    const made = await alice.shared.create(RELAY, WIPE, 3750, { ...MARKER, visibility: 'team' });
    if (!made.ok) throw new Error(made.text);
    expect(made.item.id).toBeLessThan(0);
    const seen = await bob.read();
    expect(seen.items).toMatchObject([
      { id: made.item.id, name: 'Basis', note: 'Airlock Nord', team: { owner: 'Alice' } },
    ]);
    expect((await carl.read()).items).toEqual([]);
    const changed = await bob.shared.update(
      RELAY,
      WIPE,
      3750,
      -made.item.id,
      { ...MARKER, name: 'Von Bob' },
      made.item.updatedAt,
    );
    expect(changed).toMatchObject({ ok: true, item: { name: 'Von Bob', team: { owner: 'Alice' } } });
    const back = await alice.read();
    expect(back.items).toMatchObject([{ name: 'Von Bob', team: { owner: null, updatedBy: 'Bob' } }]);
    // Alice änderte mit altem Stand: `changed`, die Kopie zeigt Bobs Fassung
    const late = await alice.shared.update(RELAY, WIPE, 3750, -made.item.id, MARKER, made.item.updatedAt);
    expect(late).toMatchObject({ ok: false, stale: true });
    // Carl kann weder ändern noch löschen (wie unbekannt)
    expect(await carl.shared.remove(RELAY, WIPE, -made.item.id, made.item.updatedAt)).toMatchObject({ ok: false });
    expect((await bob.read()).items).toHaveLength(1);
    expect(h.logs.join('\n')).not.toContain('Von Bob');
  });
});
