// RCP-0053, Nacharbeit nach Review der Zugriffsrechte: je Befund ein Test. Echte API und echter Kern an 127.0.0.1,
// Steam und Battlemetrics im Speicher.
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { BattlemetricsError } from '../packages/core/src/battlemetrics/ports.js';
import type {
  Battlemetrics,
  BmOnlinePlayer,
  BmPlayerStatus,
  BmServer,
} from '../packages/core/src/battlemetrics/ports.js';
import {
  accounts,
  apiTokens,
  apiUsers,
  bmObserved,
  bmServers,
  bmTracked,
  rustState,
  serverPlayers,
} from '../packages/core/src/db/schema.js';
import { runBmCli } from '../apps/bot/src/bmcli.js';
import { createUserStore, runUserCli } from '../apps/bot/src/users.js';
import type { SteamLookup } from '../apps/bot/src/steamweb.js';
import {
  ALICE,
  back,
  BOB,
  CARL,
  DORA,
  harness,
  redeem,
  RELAY,
  signIn,
  start,
  T0,
  type Harness,
} from './helpers/companion-login.js';

const MAIN = '76561198000000009';
const MAIN2 = '76561198000000008';
const BMID = '32425690';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const bearer = (t: string) => `Bearer ${t}`;
const LIMITS = {
  perToken: { burst: 10_000, perSec: 1000 },
  writesPerToken: { burst: 10_000, perSec: 1000 },
  teamReportsPerUser: { burst: 10_000, perSec: 1000 },
};

class FakeBm implements Battlemetrics {
  calls: string[] = [];
  worlds: Record<string, { server: BmServer; players: BmOnlinePlayer[] }> = {};
  statuses: Record<string, BmPlayerStatus> = {};
  async searchServers() {
    return [];
  }
  async server(id: string) {
    this.calls.push(`server:${id}`);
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
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(o: { main?: string | null; limits?: object; steam?: SteamLookup } = {}) {
  const bm = new FakeBm();
  bm.worlds[BMID] = {
    server: { id: BMID, name: 'Probe-Server BM', players: 1, maxPlayers: 100 },
    players: [{ id: '1001', name: 'Anna', sessionStart: T0 - 10 * MIN }],
  };
  for (const id of ['1001', '1004', '1005']) bm.statuses[id] = { id, name: `S${id}`, online: false, lastSeen: null };
  const h = await harness({
    limits: { ...LIMITS, ...o.limits },
    bm,
    ...(o.main !== null && { main: o.main ?? MAIN }),
    ...(o.steam && { steamLookup: o.steam }),
  });
  closers.push(() => h.close());
  return { h, bm };
}

async function report(h: Harness, token: string, members: [string, string][], relay = RELAY) {
  const r = await h.call('PUT', '/api/v1/team', {
    auth: bearer(token),
    body: {
      server: { relay, name: 'Mein Rust-Server' },
      members: members.map(([steamId, name]) => ({ steamId, name })),
    },
  });
  expect(r.status, r.text).toBe(200);
}
const q = (relay = RELAY) => `?relay=${encodeURIComponent(relay)}`;
const list = (h: Harness, t: string) => h.call('GET', `/api/v1/tracker${q()}`, { auth: bearer(t) });
const track = (h: Harness, t: string, ref: string, group = '', relay = RELAY) =>
  h.call('POST', '/api/v1/tracker', { auth: bearer(t), body: { ref, group, relay } });
/* eslint-disable @typescript-eslint/no-explicit-any */
const members = (json: any): any[] => json.groups.flatMap((g: any) => g.members);

describe('RCP-0053 Nacharbeit: Rechte', () => {
  it('[1] Verlauf, lastLogin und weekMs erst ab dem frühesten sichtbaren Eintrag', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    const carl = await signIn(h, CARL);
    await report(h, alice, [[ALICE, 'Alice']]);
    await report(h, carl, [[CARL, 'Carl']]);
    // Carl trackt 1004 seit Tagen; der Verlauf dazu liegt vor
    await track(h, carl, '1004');
    h.db
      .update(bmTracked)
      .set({ createdAt: T0 - 5 * DAY })
      .run();
    h.db
      .insert(bmObserved)
      .values({ bmId: BMID, bmPlayerId: '1004', online: true, start: T0 - 4 * DAY, end: T0 - 4 * DAY + HOUR })
      .run();
    h.time.t += 10 * MIN;
    await track(h, alice, '1004');
    const m = members((await list(h, alice)).json)[0];
    expect([m.lastLogin, m.weekMs]).toEqual([null, 0]);
    const hist = (await h.call('GET', `/api/v1/tracker/1004/history${q()}`, { auth: bearer(alice) })).json!;
    expect([hist.from, hist.sections]).toEqual([h.time.t, []]);
    // Carl selbst sieht seinen Verlauf
    expect(members((await list(h, carl)).json)[0].lastLogin).toBe(T0 - 4 * DAY);
  });

  it('[2] `observed` und Alter der Online-Liste nur aus der eigenen Sicht', async () => {
    const { h, bm } = await setup();
    const alice = await signIn(h, ALICE);
    const carl = await signIn(h, CARL);
    const other = 'relay-zwei';
    h.db.insert(bmServers).values({ relayId: other, bmId: '777', name: 'Zwei' }).run();
    bm.worlds['777'] = { server: { id: '777', name: 'Zwei', players: 0, maxPlayers: 10 }, players: [] };
    await report(h, alice, [[ALICE, 'Alice']], other);
    await report(h, carl, [[CARL, 'Carl']], other);
    await track(h, carl, '1004', '', other);
    await h.app.bmTick();
    await h.app.bmTick();
    expect(h.app.tracker.servers.observed()).toContain('777');
    const bmView = await h.call('GET', `/api/v1/servers/${other}/bm`, { auth: bearer(alice) });
    expect(bmView.json!.observed).toBe(false);
    expect((await h.call('GET', `/api/v1/servers/${other}/bm`, { auth: bearer(carl) })).json!.observed).toBe(true);
    // Alice ohne eigene Einträge: eigener Abruf, Alter 0, binnen 1 min aus ihrem Zwischenspeicher
    h.time.t += 50_000;
    const before = bm.calls.length;
    const p1 = await h.call('GET', `/api/v1/servers/${other}/players`, { auth: bearer(alice) });
    expect([p1.json!.ageMs, bm.calls.length - before]).toEqual([0, 1]);
    h.time.t += 30_000;
    await h.call('GET', `/api/v1/servers/${other}/players`, { auth: bearer(alice) });
    expect(bm.calls.length - before).toBe(1);
  });

  it('[3] beobachtet nur mit gültiger Meldung eines Besitzers; je Nutzer höchstens 3 Server; user list/block', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    for (let i = 0; i < 4; i++) {
      const relay = `relay-a-${i}`;
      h.db
        .insert(bmServers)
        .values({ relayId: relay, bmId: String(800 + i), name: `A${i}` })
        .run();
      await report(h, alice, [[ALICE, 'Alice']], relay);
    }
    for (let i = 0; i < 3; i++) expect((await track(h, alice, '1004', '', `relay-a-${i}`)).status).toBe(201);
    const fourth = await track(h, alice, '1004', '', 'relay-a-3');
    expect([fourth.status, fourth.json!.error]).toEqual([409, 'too_many_servers']);
    expect(fourth.json!.text).toContain('3 Rust-Servern');
    expect(h.app.tracker.servers.observed()).toEqual([BMID, '800', '801', '802']);
    // Meldung abgelaufen: keine Beobachtung mehr
    h.time.t += 31 * DAY;
    expect(h.app.tracker.servers.observed()).toEqual([BMID]);
    h.time.t -= 31 * DAY;
    const out: string[] = [];
    const store = createUserStore(h.db, () => h.time.t);
    expect(
      runUserCli(
        ['list'],
        store,
        (l) => out.push(l),
        () => {},
      ),
    ).toBe(0);
    expect(out.find((l) => l.startsWith(ALICE))).toContain('Mein Rust-Server: 1');
    runUserCli(
      ['block', ALICE],
      store,
      () => {},
      () => {},
    );
    expect(h.app.tracker.servers.observed()).toEqual([BMID]);
  });

  it('[4] bestehende Zuordnung nur mit allen Besitzern im Team (sonst mapping_locked); Kommandozeile bm set/list', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    const bob = await signIn(h, BOB);
    const carl = await signIn(h, CARL);
    await report(h, alice, [
      [ALICE, 'Alice'],
      [BOB, 'Bob'],
    ]);
    await report(h, bob, [
      [BOB, 'Bob'],
      [ALICE, 'Alice'],
    ]);
    await report(h, carl, [[CARL, 'Carl']]);
    const put = (t: string) => h.call('PUT', `/api/v1/servers/${RELAY}/bm`, { auth: bearer(t), body: { id: BMID } });
    // aktiver Server: der Haupt-Account zählt als Besitzer, Alice ist nicht mit ihm im Team
    expect((await put(alice)).json!.error).toBe('mapping_locked');
    const other = 'relay-frei';
    h.db.insert(bmServers).values({ relayId: other, bmId: BMID, name: 'BM' }).run();
    for (const [t, m] of [
      [
        alice,
        [
          [ALICE, 'Alice'],
          [BOB, 'Bob'],
        ],
      ],
      [
        bob,
        [
          [BOB, 'Bob'],
          [ALICE, 'Alice'],
        ],
      ],
      [carl, [[CARL, 'Carl']]],
    ] as [string, [string, string][]][])
      await report(h, t, m, other);
    await track(h, alice, '1004', '', other);
    const putO = (t: string) => h.call('PUT', `/api/v1/servers/${other}/bm`, { auth: bearer(t), body: { id: BMID } });
    expect((await putO(bob)).status).toBe(200);
    await track(h, carl, '1005', '', other);
    const locked = await putO(bob);
    expect([locked.status, locked.json!.error]).toEqual([403, 'mapping_locked']);
    // Betreiber
    const out: string[] = [];
    const err: string[] = [];
    expect(
      runBmCli(
        ['list'],
        h.db,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(out.some((l) => l.startsWith(`${RELAY} (aktiv)`))).toBe(true);
    expect(
      runBmCli(
        ['set', 'aktiv', '555'],
        h.db,
        () => {},
        (l) => err.push(l),
        { bmId: '555', name: 'Neu' },
      ),
    ).toBe(0);
    expect(h.db.select().from(bmServers).where(eq(bmServers.relayId, RELAY)).get()?.bmId).toBe('555');
  });

  it('[5] Veto durch Dritte; fremde Einträge ändern nur mit frischer Beziehung (skipped, stale_team)', async () => {
    const { h } = await setup();
    const alice = await signIn(h, ALICE);
    const bob = await signIn(h, BOB);
    const carl = await signIn(h, CARL);
    const team: [string, string][] = [
      [ALICE, 'Alice'],
      [BOB, 'Bob'],
      [CARL, 'Carl'],
    ];
    await report(h, alice, team);
    await report(h, carl, team);
    await report(h, bob, team);
    await track(h, carl, '1005');
    await track(h, alice, '1004');
    // Carl wird gekickt: Bob meldet neu ohne ihn; Alice war seitdem nicht am Server
    h.time.t += MIN;
    await report(h, bob, [
      [BOB, 'Bob'],
      [ALICE, 'Alice'],
    ]);
    expect(members((await list(h, carl)).json).map((m) => m.id)).toEqual(['1005']);
    expect(members((await list(h, alice)).json).map((m) => m.id)).toEqual(['1004']);
    expect((await h.call('DELETE', `/api/v1/tracker/1004${q()}`, { auth: bearer(carl) })).status).toBe(404);
    // Bobs Meldung 2 Tage alt: Alice liest seine Einträge, ändert sie aber nicht
    await track(h, bob, '1001', 'Raid');
    await track(h, alice, '1001', 'Eigene');
    h.time.t += 2 * DAY;
    await report(h, alice, [
      [ALICE, 'Alice'],
      [BOB, 'Bob'],
    ]);
    expect(members((await list(h, alice)).json).map((m) => m.id)).toContain('1001');
    const mixed = await h.call('DELETE', `/api/v1/tracker/1001${q()}`, { auth: bearer(alice) });
    expect([mixed.status, mixed.json!.result, mixed.json!.skipped]).toEqual([
      200,
      'untracked',
      { entries: 1, owners: ['Bob'] },
    ]);
    expect(mixed.json!.text).toContain('dessen App war seit über einem Tag nicht am Server');
    const stale = await h.call('DELETE', `/api/v1/tracker/groups/raid${q()}`, { auth: bearer(alice) });
    expect([stale.status, stale.json!.error]).toEqual([409, 'stale_team']);
    expect(h.db.select().from(bmTracked).where(eq(bmTracked.bmPlayerId, '1001')).all()).toHaveLength(1);
  });

  it('[6] schon sichtbar: `already` ohne Anfrage bei Battlemetrics; Grenze je Nutzer über alle Geräte', async () => {
    const { h, bm } = await setup({ limits: { bmPerUser: { burst: 3, perSec: 0.0001 } } });
    const a1 = await signIn(h, ALICE, { device: 'A1' });
    const a2 = await signIn(h, ALICE, { device: 'A2' });
    await report(h, a1, [[ALICE, 'Alice']]);
    await track(h, a1, '1004');
    const calls = bm.calls.length;
    expect((await track(h, a2, '1004')).json!.result).toBe('already');
    expect(bm.calls.length).toBe(calls);
    await track(h, a2, '1005');
    const limited = await track(h, a1, '1001');
    expect([limited.status, limited.json!.error]).toEqual([429, 'rate_limited']);
  });

  it('[7] Haupt-Account: Zulassung nur gültig gekoppelt, gekennzeichnet, beim Wechsel zurückgenommen', async () => {
    const { h } = await setup();
    h.app.tracker.mainUser();
    expect(h.users.bySteamId(MAIN)?.admittedBy).toBe('main');
    const token = await signIn(h, MAIN, { admit: false });
    // zweiter Account wird Haupt-Account
    h.db
      .insert(accounts)
      .values({
        fingerprint: 'fp:zwei',
        steamId: MAIN2,
        steamName: 'Zwei',
        token: 'T2',
        expiresAt: T0 + 30 * DAY,
        push: {},
        linkedAt: T0,
      })
      .run();
    h.db
      .insert(serverPlayers)
      .values({ fingerprint: 'fp:zwei', relayId: RELAY, playerId: MAIN2, playerToken: '-2' })
      .run();
    h.db.insert(rustState).values({ key: 'mainAccount', value: 'fp:zwei' }).run();
    h.app.tracker.mainUser();
    expect(h.users.bySteamId(MAIN)?.admittedBy).toBe('revoked');
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(token) })).status).toBe(401);
    expect(
      h.db
        .select()
        .from(apiTokens)
        .all()
        .every((t) => t.userId !== h.users.bySteamId(MAIN)!.id || t.revokedAt !== null),
    ).toBe(true);
    const s = await start(h);
    await back(h, s, MAIN);
    // RCP-0060: ein früherer Haupt-Account braucht eine neue Zulassung (über das Team); es gibt einen Betreiber, sonst
    // würde er als erster Nutzer zugelassen
    h.users.setOperator(CARL, true, true);
    expect((await redeem(h, s, {})).json!.error).toBe('no_access');
    h.bot.stand = {
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: MAIN2,
      at: h.time.t,
      leader: MAIN2,
      members: [
        { steamId: MAIN2, name: 'Zwei' },
        { steamId: MAIN, name: 'Haupt' },
      ],
    };
    const s2 = await start(h);
    await back(h, s2, MAIN);
    expect((await redeem(h, s2, {})).status).toBe(200);
    expect(h.users.bySteamId(MAIN)?.admittedBy).toBe('team');
    // nur abgelaufene Kopplung, nie zugelassen: keine Zulassung
    const e = await setup({ main: null });
    e.h.db
      .insert(accounts)
      .values({
        fingerprint: 'fp:alt',
        steamId: DORA,
        steamName: 'Alt',
        token: 'T',
        expiresAt: T0 - DAY,
        push: {},
        status: 'expired',
        linkedAt: T0,
      })
      .run();
    e.h.db
      .insert(serverPlayers)
      .values({ fingerprint: 'fp:alt', relayId: RELAY, playerId: DORA, playerToken: '-3' })
      .run();
    expect(e.h.app.tracker.mainUser()).toBeUndefined();
    expect(e.h.db.select().from(apiUsers).all()).toHaveLength(0);
  });

  it('[9] Tagesgrenze je Nutzer für Auflösungen per Steam', async () => {
    const steam: SteamLookup = {
      summary: async () => ({ ok: true, name: 'Bernd' }),
      vanity: async () => ({ ok: false, why: 'unknown' }),
    };
    const { h } = await setup({ steam, limits: { resolvesPerUserDay: { burst: 2, perSec: 2 / 86_400 } } });
    const alice = await signIn(h, ALICE);
    await report(h, alice, [[ALICE, 'Alice']]);
    const r = () =>
      h.call('POST', '/api/v1/tracker/resolve', { auth: bearer(alice), body: { relay: RELAY, input: CARL } });
    expect((await r()).status).toBe(200);
    expect((await r()).status).toBe(200);
    const third = await r();
    expect([third.status, third.json!.error]).toEqual([429, 'rate_limited']);
    expect(third.json!.text).toContain('Tagesgrenze');
  });
});
