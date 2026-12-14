// RCP-0053 (Serverseite, A bis E): eine Trackerliste am Companion-Server, Einträge je Nutzer und Rust-Server, sichtbar
// für die aktuellen Teammitglieder. Echte API (`createApiServer`) und echter Kern (`createApp`) an 127.0.0.1, Steam
// (Anmeldung und Web API) und Battlemetrics sind Ports im Speicher: keine Anfrage nach außen.
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { BattlemetricsError } from '../packages/core/src/battlemetrics/ports.js';
import type {
  Battlemetrics,
  BmOnlinePlayer,
  BmPlayerFound,
  BmPlayerStatus,
  BmServer,
} from '../packages/core/src/battlemetrics/ports.js';
import { BM_SERVERS_MAX } from '../packages/core/src/bm.js';
import { apiUsers, bmServers, bmTracked, servers } from '../packages/core/src/db/schema.js';
import type { SteamLookup } from '../apps/bot/src/steamweb.js';
import { parseSteamInput } from '../apps/bot/src/steamweb.js';
import { ALICE, BOB, CARL, DORA, harness, RELAY, signIn, T0, type Harness } from './helpers/companion-login.js';

const MAIN = '76561198000000009';
const BMID = '32425690';
const OTHER_RELAY = 'relay-anderer-server';
const SEC = 1000;
const MIN = 60_000;
const bearer = (t: string) => `Bearer ${t}`;
const LIMITS = {
  perToken: { burst: 10_000, perSec: 1000 },
  writesPerToken: { burst: 10_000, perSec: 1000 },
  teamReportsPerUser: { burst: 10_000, perSec: 1000 },
};

/** Battlemetrics im Speicher: Welt je Server, Aufrufprotokoll, steuerbare Fehler */
class FakeBm implements Battlemetrics {
  calls: string[] = [];
  worlds: Record<string, { server: BmServer; players: BmOnlinePlayer[] }> = {};
  statuses: Record<string, BmPlayerStatus> = {};
  found: BmPlayerFound[] = [];
  serverList: BmServer[] = [];
  fail: BattlemetricsError | null = null;
  failFor: Record<string, BattlemetricsError> = {};
  async searchServers(q: string) {
    this.calls.push(`search:${q}`);
    if (this.fail) throw this.fail;
    return this.serverList.filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  }
  async server(id: string) {
    this.calls.push(`server:${id}`);
    if (this.fail) throw this.fail;
    if (this.failFor[id]) throw this.failFor[id];
    const w = this.worlds[id];
    if (!w) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return structuredClone(w);
  }
  async player(id: string) {
    this.calls.push(`player:${id}`);
    const s = this.statuses[id];
    if (!s) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return s;
  }
  async searchPlayers(name: string) {
    this.calls.push(`players:${name}`);
    return this.found;
  }
  world(id: string, name: string, players: BmOnlinePlayer[] = []) {
    this.worlds[id] = { server: { id, name, players: players.length, maxPlayers: 100 }, players };
    return this.worlds[id];
  }
  serverCalls(id?: string) {
    return this.calls.filter((c) => (id ? c === `server:${id}` : c.startsWith('server:')));
  }
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(o: { main?: string | null; steam?: SteamLookup; bm?: FakeBm } = {}) {
  const bm = o.bm ?? new FakeBm();
  bm.world(BMID, 'Probe-Server BM', [
    { id: '1001', name: 'Anna', sessionStart: T0 - 90 * MIN },
    { id: '1002', name: 'Bernd', sessionStart: T0 - 30 * MIN },
    { id: '1003', name: 'Berta', sessionStart: null },
  ]);
  for (const [id, name] of [
    ['1001', 'Anna'],
    ['1002', 'Bernd'],
    ['1004', 'Dieter'],
    ['1005', 'Emil'],
  ] as const) {
    bm.statuses[id] = { id, name, online: false, lastSeen: T0 - 3_600_000 };
  }
  const h = await harness({
    limits: LIMITS,
    bm,
    ...(o.main !== null && { main: o.main ?? MAIN }),
    ...(o.steam && { steamLookup: o.steam }),
  });
  closers.push(() => h.close());
  return { h, bm };
}

/** Team-Meldung eines Nutzers: `members` samt sich selbst */
async function report(
  h: Harness,
  token: string,
  members: [string, string][],
  relay = RELAY,
  name = 'Mein Rust-Server',
) {
  const r = await h.call('PUT', '/api/v1/team', {
    auth: bearer(token),
    body: { server: { relay, name }, members: members.map(([steamId, n]) => ({ steamId, name: n })) },
  });
  expect(r.status, r.text).toBe(200);
}

const q = (relay = RELAY) => `?relay=${encodeURIComponent(relay)}`;
const list = (h: Harness, token: string, relay: string | null = RELAY) =>
  h.call('GET', `/api/v1/tracker${relay === null ? '' : q(relay)}`, { auth: bearer(token) });
const track = (h: Harness, token: string, ref: string, group = '', relay: string | null = RELAY) =>
  h.call('POST', '/api/v1/tracker', {
    auth: bearer(token),
    body: { ref, group, ...(relay !== null && { relay }) },
  });
/* eslint-disable @typescript-eslint/no-explicit-any */
const members = (json: any): any[] => json.groups.flatMap((g: any) => g.members);
const ids = (json: any): string[] => members(json).map((m) => m.id);

/** Alice und Bob in einem Team auf RELAY (gegenseitige Meldung), Carl in einem anderen Team auf demselben Server */
async function teams(h: Harness) {
  const alice = await signIn(h, ALICE, { device: 'Alice-PC' });
  const bob = await signIn(h, BOB, { device: 'Bob-PC' });
  const carl = await signIn(h, CARL, { device: 'Carl-PC' });
  await report(h, alice, [
    [ALICE, 'Alice'],
    [BOB, 'Bob'],
  ]);
  await report(h, bob, [
    [BOB, 'Bob'],
    [ALICE, 'Alice'],
  ]);
  await report(h, carl, [[CARL, 'Carl']]);
  return { alice, bob, carl };
}

describe('RCP-0053 A Sichtbarkeit', () => {
  it('[AK A] eigene und Einträge der Teammitglieder; Besitzer und Herkunft; anderes Team und anderer Server nie', async () => {
    const { h } = await setup();
    const { alice, bob, carl } = await teams(h);
    const added = await track(h, alice, '1004', 'Raid');
    expect([added.status, added.json!.result]).toEqual([201, 'tracked']);
    const a = (await list(h, alice)).json!;
    expect(members(a)).toMatchObject([{ id: '1004', owner: 'self', owners: ['self'], origin: 'app' }]);
    const b = (await list(h, bob)).json!;
    expect(members(b)).toMatchObject([{ id: '1004', owner: 'Alice', owners: ['Alice'], origin: 'app' }]);
    const c = (await list(h, carl)).json!;
    expect([c.groups, c.entries]).toEqual([[], 0]);
    // Alice auf einem anderen Rust-Server: eigene Liste dort leer
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Anderer');
    expect((await list(h, alice, OTHER_RELAY)).json!.entries).toBe(0);
  });

  it('[AK A] nach dem Austritt sieht keiner mehr die Einträge des anderen; im neuen Team sieht das neue Team sie', async () => {
    const { h } = await setup();
    const { alice, bob, carl } = await teams(h);
    await track(h, alice, '1004', 'Raid');
    await track(h, bob, '1005', 'Nachbarn');
    expect(ids((await list(h, bob)).json)).toEqual(['1004', '1005']);
    // Bob verlässt das Team (meldet sich allein), tritt Carls Team bei
    await report(h, bob, [
      [BOB, 'Bob'],
      [CARL, 'Carl'],
    ]);
    await report(h, carl, [
      [CARL, 'Carl'],
      [BOB, 'Bob'],
    ]);
    expect(ids((await list(h, bob)).json)).toEqual(['1005']);
    expect(ids((await list(h, alice)).json)).toEqual(['1004']);
    const forCarl = (await list(h, carl)).json!;
    expect(members(forCarl)).toMatchObject([{ id: '1005', owner: 'Bob' }]);
    // Bobs Eintrag bleibt seiner
    const row = h.db.select().from(bmTracked).where(eq(bmTracked.bmPlayerId, '1005')).get()!;
    expect(row.ownerId).toBe(h.users.bySteamId(BOB)!.id);
  });

  it('[AK D] ohne gültige eigene Team-Meldung für `relay`: 403 no_report (lesen, tracken, Zuordnung, Online-Liste)', async () => {
    const { h } = await setup();
    const dora = await signIn(h, DORA);
    for (const [method, p, body] of [
      ['GET', `/api/v1/tracker${q()}`],
      ['POST', '/api/v1/tracker', { ref: '1004', relay: RELAY }],
      ['DELETE', `/api/v1/tracker/1004${q()}`],
      ['PATCH', `/api/v1/tracker/1004${q()}`, { group: 'x' }],
      ['GET', `/api/v1/tracker/1004/history${q()}`],
      ['PATCH', `/api/v1/tracker/groups/raid${q()}`, { name: 'x' }],
      ['DELETE', `/api/v1/tracker/groups/raid${q()}`],
      ['GET', `/api/v1/servers/${RELAY}/bm`],
      ['PUT', `/api/v1/servers/${RELAY}/bm`, { id: BMID }],
      ['GET', `/api/v1/servers/${RELAY}/bm/search?q=x`],
      ['GET', `/api/v1/servers/${RELAY}/players`],
      ['POST', '/api/v1/tracker/resolve', { relay: RELAY, input: ALICE }],
    ] as [string, string, unknown?][]) {
      const r = await h.call(method, p, { auth: bearer(dora), ...(body !== undefined && { body }) });
      expect([p, r.status, r.json!.error]).toEqual([p, 403, 'no_report']);
    }
    // eine abgelaufene Meldung (30 Tage) gilt nicht
    await report(h, dora, [[DORA, 'Dora']]);
    expect((await list(h, dora)).status).toBe(200);
    h.time.t += 31 * 24 * 3_600_000;
    expect((await list(h, dora)).json!.error).toBe('no_report');
  });

  it('[AK A] Ändern und Entfernen fremder sichtbarer Einträge; außerhalb des Teams 404', async () => {
    const { h } = await setup();
    const { alice, bob, carl } = await teams(h);
    await track(h, alice, '1004', 'Raid');
    const foreign = await h.call('PATCH', `/api/v1/tracker/1004${q()}`, { auth: bearer(carl), body: { group: 'x' } });
    expect([foreign.status, foreign.json!.error]).toEqual([404, 'not_found']);
    expect((await h.call('DELETE', `/api/v1/tracker/1004${q()}`, { auth: bearer(carl) })).status).toBe(404);
    const moved = await h.call('PATCH', `/api/v1/tracker/1004${q()}`, { auth: bearer(bob), body: { group: 'Feinde' } });
    expect([moved.status, moved.json!.result, moved.json!.player.group]).toEqual([200, 'regrouped', 'Feinde']);
    expect((await list(h, alice)).json!.groups.map((g: any) => g.name)).toEqual(['Feinde']);
    const gone = await h.call('DELETE', `/api/v1/tracker/1004${q()}`, { auth: bearer(bob) });
    expect([gone.status, gone.json!.result]).toEqual([200, 'untracked']);
    expect((await list(h, alice)).json!.entries).toBe(0);
  });

  it('[AK A] gleicher Spieler von zwei Teammitgliedern: einmal sichtbar, Entfernen entfernt alle; Gruppen ohne Groß/Klein zusammen', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    const bob = await signIn(h, BOB);
    // beide tracken vor der Team-Beziehung (jeder für sich)
    await report(h, alice, [[ALICE, 'Alice']]);
    await report(h, bob, [[BOB, 'Bob']]);
    await track(h, alice, '1004', 'Raid');
    await track(h, bob, '1004', 'RAID');
    await track(h, bob, '1005', 'raid');
    await report(h, alice, [
      [ALICE, 'Alice'],
      [BOB, 'Bob'],
    ]);
    await report(h, bob, [
      [BOB, 'Bob'],
      [ALICE, 'Alice'],
    ]);
    const a = (await list(h, alice)).json!;
    expect(a.groups).toHaveLength(1);
    expect(a.groups[0]).toMatchObject({ key: 'raid', name: 'Raid', total: 2 });
    expect(members(a)).toMatchObject([
      { id: '1004', owner: 'self', owners: ['self', 'Bob'] },
      { id: '1005', owner: 'Bob', owners: ['Bob'] },
    ]);
    // schon sichtbar: kein zweiter Eintrag
    expect((await track(h, alice, '1005', 'Raid')).json!.result).toBe('already');
    expect(h.db.select().from(bmTracked).all()).toHaveLength(3);
    expect((await h.call('DELETE', `/api/v1/tracker/1004${q()}`, { auth: bearer(alice) })).status).toBe(200);
    expect(
      h.db
        .select()
        .from(bmTracked)
        .all()
        .map((r) => r.bmPlayerId),
    ).toEqual(['1005']);
  });

  it('[AK D] Gruppen umbenennen und entfernen in allen sichtbaren Einträgen, nie bei anderen Teams', async () => {
    const { h } = await setup();
    const { alice, bob, carl } = await teams(h);
    await track(h, alice, '1004', 'Raid');
    await track(h, bob, '1005', 'Raid');
    await track(h, carl, '1004', 'Raid');
    const renamed = await h.call('PATCH', `/api/v1/tracker/groups/raid${q()}`, {
      auth: bearer(bob),
      body: { name: 'Nachbarn Süd' },
    });
    expect([renamed.status, renamed.json!.result, renamed.json!.group]).toEqual([
      200,
      'renamed',
      { key: 'nachbarn süd', name: 'Nachbarn Süd', players: 2 },
    ]);
    expect((await list(h, alice)).json!.groups.map((g: any) => g.name)).toEqual(['Nachbarn Süd']);
    expect((await list(h, carl)).json!.groups.map((g: any) => g.name)).toEqual(['Raid']);
    const key = encodeURIComponent('nachbarn süd');
    const removed = await h.call('DELETE', `/api/v1/tracker/groups/${key}${q()}`, { auth: bearer(alice) });
    expect([removed.status, removed.json!.result, removed.json!.group.players]).toEqual([200, 'removed', 2]);
    expect((await list(h, bob)).json!.entries).toBe(0);
    expect((await list(h, carl)).json!.entries).toBe(1);
    // Carl kennt die Gruppe der anderen nicht
    expect((await h.call('DELETE', `/api/v1/tracker/groups/raid${q()}`, { auth: bearer(alice) })).status).toBe(404);
  });

  it('[AK A] Grenze 200 Einträge je Nutzer und Rust-Server', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    const owner = h.users.bySteamId(ALICE)!.id;
    for (let i = 0; i < 200; i++) {
      h.db
        .insert(bmTracked)
        .values({
          bmPlayerId: String(5000 + i),
          groupKey: 'g',
          groupName: 'G',
          name: `S${i}`,
          ownerId: owner,
          relayId: RELAY,
          origin: 'app',
        })
        .run();
    }
    const r = await track(h, alice, '1004', 'G');
    expect([r.status, r.json!.error]).toEqual([409, 'too_many']);
    // auf einem anderen Server gilt die Grenze getrennt
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Anderer');
    h.db.insert(bmServers).values({ relayId: OTHER_RELAY, bmId: '777', name: 'Anderer BM' }).run();
    expect((await track(h, alice, '1004', 'G', OTHER_RELAY)).status).toBe(201);
  });
});

describe('RCP-0053 A Übernahme der bisherigen Liste', () => {
  const legacy = (h: Harness) => {
    for (const [id, g] of [
      ['1001', 'Raid'],
      ['1002', 'Raid'],
    ]) {
      h.db
        .insert(bmTracked)
        .values({ bmPlayerId: id!, groupKey: g!.toLowerCase(), groupName: g!, name: `Alt ${id}` })
        .run();
    }
  };

  it('[AK A] sofort: Haupt-Account und aktiver Server bekannt, Zeilen gehen über (Herkunft bot)', async () => {
    const { h } = await setup();
    legacy(h);
    const r = await list(h, h.cli, RELAY);
    expect(ids(r.json)).toEqual(['1001', '1002']);
    expect(members(r.json)).toMatchObject([
      { owner: 'self', origin: 'bot' },
      { owner: 'self', origin: 'bot' },
    ]);
    const main = h.users.bySteamId(MAIN)!;
    expect(
      h.db
        .select()
        .from(bmTracked)
        .all()
        .every((x) => x.ownerId === main.id && x.relayId === RELAY),
    ).toBe(true);
    expect(h.logs.some((l) => l.includes('2 Einträge der bisherigen Liste übernommen'))).toBe(true);
    expect(h.logs.join('\n')).not.toContain(MAIN);
  });

  it('[AK A] ohne Haupt-Account: unsichtbar, nicht verloren; sobald er gekoppelt ist, übernommen', async () => {
    const { h } = await setup({ main: null });
    legacy(h);
    const before = await list(h, h.cli, null);
    expect([before.status, before.json!.entries, before.json!.reason]).toEqual([200, 0, 'kein Server gekoppelt']);
    expect((await track(h, h.cli, '1004', '', null)).json!.error).toBe('no_server');
    expect(h.db.select().from(bmTracked).all()).toHaveLength(2);
    expect(h.db.select().from(apiUsers).all()).toHaveLength(0);
    // Kopplung kommt später (wie im Betrieb über `!rust link` und Pairing)
    const { accounts, serverPlayers } = await import('../packages/core/src/db/schema.js');
    h.db
      .insert(accounts)
      .values({
        fingerprint: 'fp:spaet',
        steamId: MAIN,
        steamName: 'Haupt',
        token: 'TOKEN-GEHEIM',
        expiresAt: T0 + 86_400_000 * 100,
        push: {},
        status: 'active',
        pushIds: [],
        reminded: false,
        linkedAt: T0,
      })
      .run();
    h.db
      .insert(serverPlayers)
      .values({ fingerprint: 'fp:spaet', relayId: RELAY, playerId: MAIN, playerToken: '-1' })
      .run();
    expect(ids((await list(h, h.cli, null)).json)).toEqual(['1001', '1002']);
  });

  it('[AK A] ohne aktiven Server: unsichtbar, nicht verloren', async () => {
    const { h } = await setup();
    legacy(h);
    h.db.delete(servers).run();
    expect((await list(h, h.cli, null)).json!.entries).toBe(0);
    expect(
      h.db
        .select()
        .from(bmTracked)
        .all()
        .map((r) => r.ownerId),
    ).toEqual([0, 0]);
  });

  it('[AK A] der Haupt-Account ist ohne weitere Prüfung zugelassen', async () => {
    const { h } = await setup();
    await list(h, h.cli);
    expect(h.users.bySteamId(MAIN)).toBeDefined();
    // Anmeldung per Steam gelingt ohne weitere Prüfung (bestehender Nutzer)
    const token = await signIn(h, MAIN, { admit: false });
    expect(token).toMatch(/^rc_/);
  });
});

describe('RCP-0053 F Token der Kommandozeile und Haupt-Account', () => {
  it('[AK F] CLI handelt als Haupt-Account auf dem aktiven Server; dessen Teammitglieder sehen die Einträge', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    expect((await track(h, h.cli, '1004', 'Raid', null)).status).toBe(201);
    expect(members((await list(h, h.cli)).json)).toMatchObject([{ id: '1004', owner: 'self', origin: 'cli' }]);
    // Team-Beziehung Alice ↔ Haupt-Account (Stand des Bots)
    h.bot.stand = {
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: MAIN,
      at: h.time.t,
      leader: MAIN,
      members: [
        { steamId: MAIN, name: 'Haupt' },
        { steamId: ALICE, name: 'Alice' },
      ],
    };
    await report(h, alice, [
      [ALICE, 'Alice'],
      [MAIN, 'Haupt'],
    ]);
    expect(members((await list(h, alice)).json)).toMatchObject([{ id: '1004', owner: 'Haupt' }]);
    await track(h, alice, '1005', 'Raid');
    expect(members((await list(h, h.cli)).json)).toMatchObject([
      { id: '1004', owner: 'self' },
      { id: '1005', owner: 'Alice' },
    ]);
    // `relay` eines anderen Servers gibt es für die Kommandozeile nicht
    expect((await list(h, h.cli, OTHER_RELAY)).json!.error).toBe('no_report');
  });

  // RCP-0056: Der Übergang ohne `relay` (Team-Beziehung zum Bot, dessen aktiver Server) ist entfallen
  it('[RCP-0056] Nutzer ohne `relay`: 400 bad_request, auch mit Team-Beziehung zum Bot', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    h.bot.stand = {
      relayId: RELAY,
      serverName: 'S',
      steamId: MAIN,
      at: h.time.t,
      leader: MAIN,
      members: [
        { steamId: MAIN, name: 'Haupt' },
        { steamId: ALICE, name: 'Alice' },
      ],
    };
    await report(h, alice, [
      [ALICE, 'Alice'],
      [MAIN, 'Haupt'],
    ]);
    const denied = await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) });
    expect([denied.status, denied.json!.error]).toEqual([400, 'bad_request']);
    expect(String(denied.json!.text)).toContain('relay');
    expect((await h.call('GET', `/api/v1/tracker?relay=${RELAY}`, { auth: bearer(alice) })).status).toBe(200);
  });
});

describe('RCP-0053 B Zuordnung', () => {
  it('[AK B] fehlt sie, sucht der erste Track nach dem gemeldeten Namen; genau ein Treffer gilt', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Zweiter Server');
    bm.world('555', 'Zweiter Server');
    bm.statuses['1004'] = { id: '1004', name: 'Dieter', online: false, lastSeen: null };
    bm.serverList = [
      { id: '555', name: 'Zweiter Server', players: 1, maxPlayers: 10 },
      { id: '556', name: 'Zweiter Server EU', players: 1, maxPlayers: 10 },
    ];
    expect((await track(h, alice, '1004', '', OTHER_RELAY)).status).toBe(201);
    expect(h.db.select().from(bmServers).where(eq(bmServers.relayId, OTHER_RELAY)).get()?.bmId).toBe('555');
  });

  it('[AK B] mehrere Treffer: 409 no_mapping; Suche liefert Kandidaten, Setzen prüft die ID und loggt', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Zweiter Server');
    bm.serverList = [
      { id: '555', name: 'Zweiter Server', players: 1, maxPlayers: 10 },
      { id: '556', name: 'Zweiter Server', players: 2, maxPlayers: 10 },
    ];
    const first = await track(h, alice, '1004', '', OTHER_RELAY);
    expect([first.status, first.json!.error]).toEqual([409, 'no_mapping']);
    const enc = encodeURIComponent(OTHER_RELAY);
    const found = await h.call('GET', `/api/v1/servers/${enc}/bm/search`, { auth: bearer(alice) });
    expect(found.json!.servers.map((s: any) => s.id)).toEqual(['555', '556']);
    expect(bm.calls).toContain('search:Zweiter Server');
    const unknown = await h.call('PUT', `/api/v1/servers/${enc}/bm`, { auth: bearer(alice), body: { id: '999' } });
    expect([unknown.status, unknown.json!.error]).toEqual([404, 'not_found']);
    bm.world('556', 'Zweiter Server');
    const set = await h.call('PUT', `/api/v1/servers/${enc}/bm`, {
      auth: bearer(alice),
      body: { id: 'https://www.battlemetrics.com/servers/rust/556' },
    });
    expect([set.status, set.json]).toEqual([200, { result: 'mapped', server: { id: '556', name: 'Zweiter Server' } }]);
    expect(h.logs.some((l) => /Battlemetrics-Zuordnung für Zweiter Server: 556/.test(l))).toBe(true);
    expect(h.logs.join('\n')).not.toContain(OTHER_RELAY);
    const get = await h.call('GET', `/api/v1/servers/${enc}/bm`, { auth: bearer(alice) });
    expect(get.json!.server).toEqual({ id: '556', name: 'Zweiter Server' });
    // die Zuordnung gilt für alle, die diesen Server melden
    const bob = await signIn(h, BOB);
    await report(h, bob, [[BOB, 'Bob']], OTHER_RELAY, 'Zweiter Server');
    expect((await h.call('GET', `/api/v1/servers/${enc}/bm`, { auth: bearer(bob) })).json!.server.id).toBe('556');
  });
});

describe('RCP-0053 C Beobachtung', () => {
  /**
   * n Rust-Server mit je einem Eintrag und eigener Zuordnung; je Server ein eigener Nutzer mit gültiger Meldung
   * (Nacharbeit RCP-0053: nur solche Server werden beobachtet; je Nutzer höchstens 3 Server)
   */
  function manyServers(h: Harness, bm: FakeBm, n: number, _owner?: number) {
    for (let i = 0; i < n; i++) {
      const relay = `relay-x-${i}`;
      const steamId = `765611980001${String(10000 + i).slice(-5)}`;
      const owner = h.users.admit(steamId, 'team').id;
      h.teams.report(owner, steamId, {
        relayId: relay,
        serverName: `Server ${i}`,
        members: [{ steamId, name: `S${i}` }],
        leader: null,
      });
      const bmId = String(9000 + i);
      bm.world(bmId, `Server ${i}`, [{ id: '1001', name: 'Anna', sessionStart: T0 - MIN }]);
      h.db
        .insert(bmServers)
        .values({ relayId: relay, bmId, name: `Server ${i}` })
        .run();
      h.db
        .insert(bmTracked)
        .values({
          bmPlayerId: '1001',
          groupKey: 'g',
          groupName: 'G',
          name: 'Anna',
          ownerId: owner,
          relayId: relay,
          origin: 'app',
        })
        .run();
    }
  }

  it('[AK C] ein Abruf je Battlemetrics-Server und Minute, über die Minute verteilt; Verlauf je Server', async () => {
    const { h, bm } = await setup();
    const owner = h.users.admit(ALICE, 'team').id;
    manyServers(h, bm, 3, owner);
    // 2-s-Takt über 3 Minuten
    const at: Record<string, number[]> = {};
    for (let s = 0; s < 180; s += 2) {
      const before = bm.calls.length;
      await h.app.bmTick();
      for (const c of bm.calls.slice(before)) (at[c] ??= []).push(s);
      h.time.t += 2 * SEC;
    }
    // aktiver Server (32425690) und drei weitere: je dreimal, nie zwei Abrufe desselben Servers binnen 60 s
    for (const id of [BMID, '9000', '9001', '9002']) {
      const times = at[`server:${id}`]!;
      expect(times, id).toHaveLength(3);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(60);
    }
    // je Takt höchstens ein Abruf
    expect(new Set(Object.values(at).flat()).size).toBe(Object.values(at).flat().length);
    const { bmObserved } = await import('../packages/core/src/db/schema.js');
    const observed = h.db.select().from(bmObserved).all();
    expect(new Set(observed.map((o) => o.bmId))).toEqual(new Set(['9000', '9001', '9002']));
  });

  it('[AK C] höchstens 30 Server; ein weiterer Server lehnt das Tracken ab; ohne Einträge wird nicht mehr abgefragt', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    const owner = h.users.bySteamId(ALICE)!.id;
    manyServers(h, bm, BM_SERVERS_MAX - 1, owner);
    expect(h.app.tracker.servers.observed()).toHaveLength(BM_SERVERS_MAX);
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Noch einer');
    h.db.insert(bmServers).values({ relayId: OTHER_RELAY, bmId: '8888', name: 'Noch einer' }).run();
    const r = await track(h, alice, '1004', '', OTHER_RELAY);
    expect([r.status, r.json!.error]).toEqual([409, 'too_many_servers']);
    expect(r.json!.text).toContain('30');
    // Einträge eines Servers entfernt: er fällt aus der Beobachtung
    h.db.delete(bmTracked).where(eq(bmTracked.relayId, 'relay-x-0')).run();
    expect(h.app.tracker.servers.observed()).not.toContain('9000');
    expect((await track(h, alice, '1004', '', OTHER_RELAY)).status).toBe(201);
  });

  it('[AK C] 429 pausiert alle Abrufe (Retry-After), ein unbekannter Server nur sich selbst', async () => {
    const { h, bm } = await setup();
    const owner = h.users.admit(ALICE, 'team').id;
    manyServers(h, bm, 2, owner);
    bm.failFor['9000'] = new BattlemetricsError('NOT_FOUND', 'weg');
    for (let i = 0; i < 3; i++) {
      await h.app.bmTick();
      h.time.t += 2 * SEC;
    }
    expect(bm.serverCalls()).toEqual([`server:${BMID}`, 'server:9000', 'server:9001']);
    bm.fail = new BattlemetricsError('RATE_LIMITED', 'zu viele', 120_000);
    h.time.t += 60 * SEC;
    await h.app.bmTick();
    const after429 = bm.calls.length;
    for (let s = 0; s < 110; s += 2) {
      await h.app.bmTick();
      h.time.t += 2 * SEC;
    }
    expect(bm.calls.length).toBe(after429);
    bm.fail = null;
    for (let s = 0; s < 20; s += 2) {
      await h.app.bmTick();
      h.time.t += 2 * SEC;
    }
    expect(bm.calls.length).toBeGreaterThan(after429);
  });
});

describe('RCP-0053 D Liste, Online-Liste und Verlauf', () => {
  it('[AK D] lastLogin und weekMs je Mitglied aus dem Verlauf; Online-Liste mit Gruppen der Sicht', async () => {
    const { h } = await setup();
    const { alice, carl } = await teams(h);
    await track(h, alice, '1001', 'Raid');
    await track(h, alice, '1004', 'Raid');
    // zwei Abrufe im Abstand einer Minute: Anna online seit 90 min
    await h.app.bmTick();
    h.time.t += 60 * SEC;
    await h.app.bmTick();
    const r = (await list(h, alice)).json!;
    expect(r.server).toEqual({ name: 'Mein Rust-Server' });
    expect(typeof r.weekStart).toBe('number');
    const anna = members(r).find((m) => m.id === '1001');
    expect(anna).toMatchObject({ online: true, lastLogin: T0 - 90 * MIN });
    expect(anna.weekMs).toBe(60 * SEC);
    expect(members(r).find((m) => m.id === '1004')).toMatchObject({ online: false, lastLogin: null, weekMs: 0 });
    const players = await h.call('GET', `/api/v1/servers/${RELAY}/players`, { auth: bearer(alice) });
    expect(players.status).toBe(200);
    expect(players.json!.players.map((p: any) => [p.id, p.groups])).toEqual([
      ['1001', ['Raid']],
      ['1002', []],
      ['1003', []],
    ]);
    // Carl sieht die Online-Liste, aber keine Gruppen fremder Teams
    const forCarl = await h.call('GET', `/api/v1/servers/${RELAY}/players`, { auth: bearer(carl) });
    expect(forCarl.json!.players.every((p: any) => p.groups.length === 0)).toBe(true);
    // Verlauf nur für sichtbare Spieler
    const hist = await h.call('GET', `/api/v1/tracker/1001/history${q()}`, { auth: bearer(alice) });
    expect([hist.status, hist.json!.sections.length]).toEqual([200, 1]);
    expect((await h.call('GET', `/api/v1/tracker/1001/history${q()}`, { auth: bearer(carl) })).status).toBe(404);
  });

  it('[AK D] Online-Liste eines nicht beobachteten Servers: ein Abruf, höchstens einer je Minute', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']], OTHER_RELAY, 'Anderer');
    h.db.insert(bmServers).values({ relayId: OTHER_RELAY, bmId: '777', name: 'Anderer BM' }).run();
    bm.world('777', 'Anderer BM', [{ id: '2001', name: 'Zora', sessionStart: T0 - MIN }]);
    const path = `/api/v1/servers/${OTHER_RELAY}/players`;
    expect((await h.call('GET', path, { auth: bearer(alice) })).json!.players.map((p: any) => p.name)).toEqual([
      'Zora',
    ]);
    await h.call('GET', path, { auth: bearer(alice) });
    h.time.t += 30 * SEC;
    await h.call('GET', path, { auth: bearer(alice) });
    expect(bm.serverCalls('777')).toHaveLength(1);
    h.time.t += 31 * SEC;
    await h.call('GET', path, { auth: bearer(alice) });
    expect(bm.serverCalls('777')).toHaveLength(2);
  });
});

describe('RCP-0053 E Suche und Auflösung', () => {
  it('[AK E] Name: ein Online-Treffer trackt, mehrere liefern Kandidaten, sonst die Suche bei Battlemetrics', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    expect((await track(h, alice, 'anna')).json).toMatchObject({ result: 'tracked', player: { id: '1001' } });
    const amb = await track(h, alice, 'Ber');
    expect([amb.status, amb.json!.error]).toEqual([409, 'ambiguous']);
    expect(amb.json!.candidates).toEqual([
      { id: '1002', name: 'Bernd', online: true },
      { id: '1003', name: 'Berta', online: true },
    ]);
    bm.found = [{ id: '3001', name: 'Xaver', online: false, lastSeen: null }];
    const off = await track(h, alice, 'Xav');
    expect([off.status, off.json!.candidates]).toEqual([409, [{ id: '3001', name: 'Xaver', online: false }]]);
    bm.found = [];
    expect((await track(h, alice, 'Niemand')).json!.error).toBe('not_found');
    // nie von selbst getrackt
    expect(ids((await list(h, alice)).json)).toEqual(['1001']);
  });

  it('[AK E] Suchen je Nutzer begrenzt (10 je Minute)', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    for (let i = 0; i < 10; i++) expect((await track(h, alice, 'Ber')).status).toBe(409);
    const limited = await track(h, alice, 'Ber');
    expect([limited.status, limited.json!.error]).toEqual([429, 'rate_limited']);
    // IDs zählen nicht als Suche
    expect((await track(h, alice, '1004')).status).toBe(201);
  });

  class FakeSteamWeb implements SteamLookup {
    calls: string[] = [];
    names: Record<string, string> = { [CARL]: 'Bernd' };
    vanities: Record<string, string> = { bernd: CARL };
    rejected = false;
    async summary(steamId: string) {
      this.calls.push(`summary:${steamId}`);
      if (this.rejected) return { ok: false as const, why: 'rejected' as const, detail: 'HTTP 403' };
      const name = this.names[steamId];
      return name ? { ok: true as const, name } : { ok: false as const, why: 'unknown' as const };
    }
    async vanity(name: string) {
      this.calls.push(`vanity:${name}`);
      const steamId = this.vanities[name];
      return steamId ? { ok: true as const, steamId } : { ok: false as const, why: 'unknown' as const };
    }
  }

  it('[AK E] resolve: SteamID64, …/profiles/<id>, …/id/<name> → Kandidaten; SteamID nie in DB oder Log', async () => {
    const steam = new FakeSteamWeb();
    const { h } = await setup({ steam });
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    for (const input of [
      CARL,
      `https://steamcommunity.com/profiles/${CARL}`,
      `steamcommunity.com/profiles/${CARL}/`,
      'https://steamcommunity.com/id/bernd/',
    ]) {
      const r = await h.call('POST', '/api/v1/tracker/resolve', { auth: bearer(alice), body: { relay: RELAY, input } });
      expect([input, r.status, r.json!.name, r.json!.candidates]).toEqual([
        input,
        200,
        'Bernd',
        [{ id: '1002', name: 'Bernd', online: true }],
      ]);
    }
    expect(steam.calls).toContain('vanity:bernd');
    for (const input of ['76561198', 'https://example.org/profiles/1', 'steamcommunity.com/id/a b']) {
      const r = await h.call('POST', '/api/v1/tracker/resolve', { auth: bearer(alice), body: { relay: RELAY, input } });
      expect(r.status).toBe(400);
    }
    const unknown = await h.call('POST', '/api/v1/tracker/resolve', {
      auth: bearer(alice),
      body: { relay: RELAY, input: DORA },
    });
    expect([unknown.status, unknown.json!.error]).toEqual([404, 'not_found']);
    // nichts getrackt, SteamID nirgends gespeichert oder geloggt
    expect(h.db.select().from(bmTracked).all()).toHaveLength(0);
    const file = readFileSync(`${h.dir}/rc.sqlite`);
    expect(file.includes(Buffer.from(CARL))).toBe(false);
    expect(h.logs.join('\n')).not.toContain(CARL);
    expect(h.logs.join('\n')).not.toContain(DORA);
  });

  it('[AK E] resolve ohne Schlüssel am Server: 409 no_steam_key; abgelehnter Schlüssel: 502, Log ohne Schlüssel', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    const r = await h.call('POST', '/api/v1/tracker/resolve', {
      auth: bearer(alice),
      body: { relay: RELAY, input: CARL },
    });
    expect([r.status, r.json!.error]).toEqual([409, 'no_steam_key']);
    const steam = new FakeSteamWeb();
    steam.rejected = true;
    const s2 = await setup({ steam });
    const alice2 = await signIn(s2.h, ALICE);
    await report(s2.h, alice2, [[ALICE, 'Alice']]);
    const rej = await s2.h.call('POST', '/api/v1/tracker/resolve', {
      auth: bearer(alice2),
      body: { relay: RELAY, input: CARL },
    });
    expect([rej.status, rej.json!.error]).toEqual([502, 'steam_error']);
    expect(s2.h.logs.filter((l) => l.includes('Schlüssel abgelehnt'))).toHaveLength(1);
  });

  it('[AK E] Eingabeformen der Auflösung', () => {
    expect(parseSteamInput(CARL)).toEqual({ steamId: CARL });
    expect(parseSteamInput(`http://www.steamcommunity.com/profiles/${CARL}?x=1`)).toEqual({ steamId: CARL });
    expect(parseSteamInput('https://steamcommunity.com/id/Some_Name-1')).toEqual({ vanity: 'Some_Name-1' });
    expect(parseSteamInput('https://steamcommunity.com/profiles/123')).toBeUndefined();
    expect(parseSteamInput('https://steamcommunity.com.evil.org/id/x1')).toBeUndefined();
    expect(parseSteamInput('Bernd')).toBeUndefined();
  });
});

describe('RCP-0053 Grenzen: kein Leck über Team-Grenzen', () => {
  it('[Grenze] andere Teams erfahren nichts: gleiche Antworten für fremde und unbekannte Spieler und Gruppen', async () => {
    const { h } = await setup();
    const { alice, carl } = await teams(h);
    await track(h, alice, '1004', 'Geheim');
    const a = await h.call('DELETE', `/api/v1/tracker/1004${q()}`, { auth: bearer(carl) });
    const b = await h.call('DELETE', `/api/v1/tracker/1999${q()}`, { auth: bearer(carl) });
    expect([a.status, a.text]).toEqual([b.status, b.text]);
    const g1 = await h.call('DELETE', `/api/v1/tracker/groups/geheim${q()}`, { auth: bearer(carl) });
    const g2 = await h.call('DELETE', `/api/v1/tracker/groups/unbekannt${q()}`, { auth: bearer(carl) });
    expect([g1.status, g1.text]).toEqual([g2.status, g2.text]);
    const h1 = await h.call('GET', `/api/v1/tracker/1004/history${q()}`, { auth: bearer(carl) });
    const h2 = await h.call('GET', `/api/v1/tracker/1999/history${q()}`, { auth: bearer(carl) });
    expect([h1.status, h1.text]).toEqual([h2.status, h2.text]);
    // Carl trackt denselben Spieler: eigener Eintrag, keine „schon getrackt“-Antwort aus Alices Liste
    const own = await track(h, carl, '1004', 'Geheim');
    expect([own.status, own.json!.result]).toEqual([201, 'tracked']);
    const forCarl = (await list(h, carl)).json!;
    expect([forCarl.entries, members(forCarl)[0].owners]).toEqual([1, ['self']]);
    expect(JSON.stringify(forCarl)).not.toContain('Alice');
  });
});
