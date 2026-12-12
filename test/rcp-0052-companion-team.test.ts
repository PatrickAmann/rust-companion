// RCP-0052 C: Team-Meldung, Team-Beziehung (gegenseitig, gleiche Relay-ID, 30 Tage), HMAC statt Klartext-SteamIDs,
// der Bot als Teilnehmer (Team des Haupt-Accounts aus dem Kern) und die Zugriffsregel für die Trackerliste.
import { mkdtempSync } from 'node:fs';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NullChat } from '../apps/bot/src/null-chat.js';
import { BOT_STAND_MAX_MS, createTeams, loadTeamKey, TEAM_VALID_MS, type BotStand } from '../apps/bot/src/teams.js';
import { createApp } from '../packages/core/src/app.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, apiTeamReports, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import { ALICE, BOB, CARL, DORA, harness, RELAY, signIn, T0, type Harness } from './helpers/companion-login.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const OTHER_RELAY = 'relay-anderer-server';
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});
async function setup(o: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  const h = await harness(o);
  open.push(h);
  return h;
}
const bearer = (token: string) => `Bearer ${token}`;
const NAMES: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CARL]: 'Carl', [DORA]: 'Dora' };
const body = (ids: string[], o: { relay?: string; leader?: string; server?: string } = {}) => ({
  server: { relay: o.relay ?? RELAY, name: o.server ?? 'Mein Rust-Server' },
  members: ids.map((steamId) => ({ steamId, name: NAMES[steamId] ?? 'Fremder' })),
  ...(o.leader !== undefined && { leader: o.leader }),
});
const report = (h: Harness, token: string, ids: string[], o: Parameters<typeof body>[1] = {}) =>
  h.call('PUT', '/api/v1/team', { auth: bearer(token), body: body(ids, o) });
const mates = async (h: Harness, token: string, relay = RELAY) =>
  (
    (await h.call('GET', `/api/v1/team?relay=${encodeURIComponent(relay)}`, { auth: bearer(token) })).json!
      .teammates as {
      steamId: string;
    }[]
  ).map((m) => m.steamId);

describe('RCP-0052 C: Team-Meldung', () => {
  it('[AK C] PUT /api/v1/team speichert die letzte Meldung; Antwort wie GET; Prüfungen und Grenzen', async () => {
    const h = await setup({ limits: { teamReportsPerUser: { burst: 12, perSec: 1 / 30 } } });
    const alice = await signIn(h, ALICE);
    const ok = await report(h, alice, [ALICE, BOB], { leader: ALICE });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({
      server: 'Mein Rust-Server',
      report: { at: T0, ageMs: 0, valid: true, members: 2 },
      validDays: 30,
      teammates: [],
    });
    // die Relay-ID steht in keiner Antwort
    expect(ok.text).not.toContain(RELAY);
    // eigene SteamID fehlt: anderer Account in der App gekoppelt
    const wrong = await report(h, alice, [BOB, CARL]);
    expect([wrong.status, wrong.json!.error]).toEqual([422, 'wrong_account']);
    const bad = async (b: unknown) => (await h.call('PUT', '/api/v1/team', { auth: bearer(alice), body: b })).status;
    const many = Array.from({ length: 65 }, (_, i) => `7656119800000${String(1000 + i)}`);
    expect(await bad({ ...body([ALICE]), members: [] })).toBe(400);
    expect(await bad(body([ALICE, ...many.slice(0, 64)]))).toBe(400);
    expect(await bad(body([ALICE, ALICE]))).toBe(400);
    expect(await bad(body([ALICE, '123']))).toBe(400);
    expect(await bad(body([ALICE], { leader: BOB }))).toBe(400);
    expect(await bad({ members: body([ALICE]).members })).toBe(400);
    expect(await bad(body([ALICE], { relay: 'mit leerzeichen' }))).toBe(400);
    expect(await bad({ ...body([ALICE]), members: [{ steamId: ALICE, name: 5 }] })).toBe(400);
    // 64 Mitglieder mit langen Namen passen (Rumpf bis 16 KiB), darüber 413
    expect(
      (
        await h.call('PUT', '/api/v1/team', {
          auth: bearer(alice),
          body: {
            ...body([]),
            members: [ALICE, ...many.slice(0, 63)].map((steamId) => ({ steamId, name: 'N'.repeat(64) })),
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (await h.call('PUT', '/api/v1/team', { auth: bearer(alice), raw: `{"x":"${'a'.repeat(17_000)}"}` })).status,
    ).toBe(413);
    // Grenze je Nutzer (Test: 12 Meldungen Vorrat)
    let status = 200;
    for (let i = 0; i < 12 && status !== 429; i++) status = (await report(h, alice, [ALICE])).status;
    expect(status).toBe(429);
    // Token der Kommandozeile hat keinen Steam-Account
    const cli = await report(h, h.cli, [ALICE]);
    expect([cli.status, cli.json!.error]).toEqual([403, 'no_user']);
    expect((await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(h.cli) })).status).toBe(403);
    expect((await h.call('GET', '/api/v1/team', { auth: bearer(alice) })).status).toBe(400);
    expect(h.db.select().from(apiTeamReports).all()).toHaveLength(1);
  });

  it('[AK C] SteamIDs Fremder nur als HMAC, keine fremden Namen; ein später angemeldeter Nutzer wird erkannt', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    // Carl und Dora nutzen den Server (noch) nicht
    expect((await report(h, alice, [ALICE, CARL, DORA], { leader: CARL })).status).toBe(200);
    const dump = JSON.stringify(h.db.select().from(apiTeamReports).all());
    expect(dump).not.toContain(CARL);
    expect(dump).not.toContain(DORA);
    expect(dump).not.toContain('Carl');
    expect(dump).not.toContain('Dora');
    expect(dump).toContain('Alice');
    expect(dump).not.toMatch(/7656\d{13}/);
    const row = h.db.select().from(apiTeamReports).get()!;
    expect(row.members).toHaveLength(3);
    for (const m of row.members) expect(m).toMatch(/^[0-9a-f]{64}$/);
    // Carl meldet sich erst danach an und meldet sein Team: die alte Meldung von Alice enthält ihn
    h.time.t += 3 * DAY;
    const carl = await signIn(h, CARL);
    await report(h, carl, [CARL, ALICE]);
    expect(await mates(h, alice)).toEqual([CARL]);
    const view = (await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(alice) })).json!;
    expect(view.teammates).toEqual([{ steamId: CARL, name: 'Carl', lastSeen: h.time.t, bot: false, leader: true }]);
    expect(view.report).toEqual({ at: T0, ageMs: 3 * DAY, valid: true, members: 3 });
    // derselbe Schlüssel ergibt dieselben HMACs: eine neue Fassung des Moduls über dieselbe Datenbank erkennt sie
    const again = createTeams({ db: h.db, key: h.key, now: () => h.time.t });
    expect(again.teammates(1, RELAY).map((m) => m.steamId)).toEqual([CARL]);
    // ein anderer Schlüssel erkennt nichts
    const wrongKey = createTeams({ db: h.db, key: Buffer.alloc(32, 7), now: () => h.time.t });
    expect(wrongKey.teammates(1, RELAY)).toEqual([]);
  });

  it('[AK C] Schlüssel im Datenordner: 32 Byte, 0600, beim zweiten Mal derselbe', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0052-key-'));
    const key = loadTeamKey(dir);
    expect(key).toHaveLength(32);
    expect(statSync(path.join(dir, 'team.key')).mode & 0o777).toBe(0o600);
    expect(loadTeamKey(dir).equals(key)).toBe(true);
  });
});

describe('RCP-0052 C: Team-Beziehung', () => {
  it('[AK C] einseitig nie, beidseitig ja, andere Relay-ID nein, über 30 Tage nein, nach Austritt nein, gesperrt nein', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    const bob = await signIn(h, BOB);
    const carl = await signIn(h, CARL);
    // einseitig: Alice behauptet Bob
    await report(h, alice, [ALICE, BOB]);
    expect(await mates(h, alice)).toEqual([]);
    expect(await mates(h, bob)).toEqual([]);
    // Bob meldet nur sich: keine Beziehung
    await report(h, bob, [BOB]);
    expect(await mates(h, alice)).toEqual([]);
    // beidseitig
    await report(h, bob, [BOB, ALICE]);
    expect(await mates(h, alice)).toEqual([BOB]);
    expect(await mates(h, bob)).toEqual([ALICE]);
    // Carl behauptet Alice und Bob; niemand meldet Carl: Carl sieht niemanden und keiner sieht ihn
    await report(h, carl, [CARL, ALICE, BOB]);
    expect(await mates(h, carl)).toEqual([]);
    const aliceView = await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(alice) });
    expect(aliceView.text).not.toContain(CARL);
    expect(aliceView.text).not.toContain('Carl');
    // andere Relay-ID: dort keine Beziehung
    await report(h, alice, [ALICE, BOB], { relay: OTHER_RELAY });
    expect(await mates(h, alice, OTHER_RELAY)).toEqual([]);
    await report(h, bob, [BOB, ALICE], { relay: OTHER_RELAY });
    expect(await mates(h, alice, OTHER_RELAY)).toEqual([BOB]);
    // über 30 Tage alt: Bobs Meldung verfällt
    h.time.t += TEAM_VALID_MS - 1;
    await report(h, alice, [ALICE, BOB]);
    expect(await mates(h, alice)).toEqual([BOB]);
    h.time.t += 1;
    expect(await mates(h, alice)).toEqual([]);
    const own = await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(bob) });
    expect(own.json!.report).toMatchObject({ valid: false, ageMs: TEAM_VALID_MS });
    // erneut gemeldet: wieder da; dann Austritt (Bob meldet ohne Alice)
    await report(h, bob, [BOB, ALICE]);
    expect(await mates(h, alice)).toEqual([BOB]);
    await report(h, bob, [BOB]);
    expect(await mates(h, alice)).toEqual([]);
    await report(h, bob, [BOB, ALICE]);
    // gesperrt: weder sichtbar noch selbst mit Beziehungen
    h.users.block(BOB);
    expect(await mates(h, alice)).toEqual([]);
    expect(h.teams.teammates(2, RELAY)).toEqual([]);
  });

  it('[AK C] GET /api/v1/me nennt die eigenen Meldungen je Server samt Zahl der Teamkollegen, ohne Relay-ID', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    const bob = await signIn(h, BOB);
    await report(h, alice, [ALICE, BOB]);
    h.time.t += MIN;
    await report(h, alice, [ALICE], { relay: OTHER_RELAY, server: 'Zweiter Server' });
    await report(h, bob, [BOB, ALICE]);
    const me = await h.call('GET', '/api/v1/me', { auth: bearer(alice) });
    expect(me.json!.teams).toEqual([
      { server: 'Zweiter Server', reportedAt: T0 + MIN, ageMs: 0, valid: true, members: 1, teammates: 0 },
      { server: 'Mein Rust-Server', reportedAt: T0, ageMs: MIN, valid: true, members: 2, teammates: 1 },
    ]);
    expect(me.text).not.toContain(RELAY);
    expect(me.text).not.toContain(OTHER_RELAY);
  });
});

describe('RCP-0052 C: der Bot als Teilnehmer und die Trackerliste', () => {
  const stand = (members: string[], at: number, o: Partial<BotStand> = {}): BotStand => ({
    relayId: RELAY,
    serverName: 'Mein Rust-Server',
    steamId: DORA,
    at,
    leader: DORA,
    members: members.map((steamId) => ({ steamId, name: NAMES[steamId]! })),
    ...o,
  });

  it('[AK C] Steam-Geräte nur mit Team-Beziehung zum Haupt-Account auf dem aktiven Server; sonst 403 no_team; CLI wie bisher', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    const paths: [string, string, unknown?][] = [
      ['GET', '/api/v1/tracker'],
      ['GET', '/api/v1/tracker/1001/history'],
      ['POST', '/api/v1/tracker', { ref: '1001' }],
      ['PATCH', '/api/v1/tracker/1001', { group: 'x' }],
      ['DELETE', '/api/v1/tracker/1001'],
    ];
    const statuses = async (token: string) => {
      const out: number[] = [];
      for (const [m, p, b] of paths) out.push((await h.call(m, p, { auth: bearer(token), body: b })).status);
      return out;
    };
    // ohne Rust+-Account des Bots
    const denied = await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) });
    expect([denied.status, denied.json!.error]).toEqual([403, 'no_team']);
    expect(new Set(await statuses(alice))).toEqual(new Set([403]));
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(alice) })).status).toBe(200);
    // Token der Kommandozeile: wie RCP-0051
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(h.cli) })).status).toBe(200);
    // Bot hat Alice im Team, Alice hat den Bot (Dora) nicht gemeldet: einseitig
    h.bot.stand = stand([DORA, ALICE], h.time.t);
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) })).status).toBe(403);
    await report(h, alice, [ALICE, DORA]);
    const allowed = await statuses(alice);
    expect(allowed[0]).toBe(200);
    expect(allowed).not.toContain(403);
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(alice) })).json!.tracker).toEqual({ allowed: true });
    // GET /api/v1/team zeigt den Bot
    expect((await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(alice) })).json!.teammates).toEqual([
      { steamId: DORA, name: 'Dora', lastSeen: h.time.t, bot: true, leader: false },
    ]);
    // Alice meldet den Bot auf einem anderen Server: zählt nicht für dessen aktiven Server
    await report(h, alice, [ALICE], { relay: RELAY });
    await report(h, alice, [ALICE, DORA], { relay: OTHER_RELAY });
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) })).status).toBe(403);
    await report(h, alice, [ALICE, DORA]);
    // Stand des Bots älter als 2 min (keine Verbindung): Beziehung endet
    h.time.t += BOT_STAND_MAX_MS + 1;
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) })).status).toBe(403);
    // frischer Stand ohne Alice (aus dem Team entfernt): endet sofort
    h.bot.stand = stand([DORA], h.time.t);
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(alice) })).status).toBe(403);
    // der Haupt-Account selbst, per Steam angemeldet, darf immer
    const dora = await signIn(h, DORA);
    expect((await h.call('GET', '/api/v1/tracker', { auth: bearer(dora) })).status).toBe(200);
    expect((await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(dora) })).json!.teammates).toEqual([]);
  });

  it('[AK C] Bot-Teilnehmer und angemeldeter Nutzer mit derselben SteamID erscheinen einmal', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    const dora = await signIn(h, DORA);
    await report(h, alice, [ALICE, DORA]);
    await report(h, dora, [DORA, ALICE]);
    h.bot.stand = stand([DORA, ALICE], h.time.t);
    const view = (await h.call('GET', `/api/v1/team?relay=${RELAY}`, { auth: bearer(alice) })).json!;
    expect(view.teammates).toEqual([{ steamId: DORA, name: 'Dora', lastSeen: h.time.t, bot: true, leader: false }]);
  });

  it('[AK C] der Kern liefert das Team des Haupt-Accounts (getTeamInfo), auch ohne Piscord; nach Serverwechsel nicht mehr', async () => {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0052-bot-')), 'rc.sqlite'));
    const time = { t: T0 };
    db.insert(servers).values({ relayId: RELAY, name: 'Mein Rust-Server' }).run();
    db.insert(servers).values({ relayId: OTHER_RELAY, name: 'Zweiter Server' }).run();
    db.insert(rustState).values({ key: 'activeServer', value: RELAY }).run();
    db.insert(accounts)
      .values({
        fingerprint: 'aa:01',
        steamId: DORA,
        steamName: 'Dora',
        token: 'RUST-TOKEN',
        expiresAt: T0 + 10 * DAY,
        push: {},
        status: 'active',
        linkedAt: T0 - DAY,
      })
      .run();
    db.insert(serverPlayers).values({ fingerprint: 'aa:01', relayId: RELAY, playerId: DORA, playerToken: '-1' }).run();
    const requests: string[] = [];
    const team = {
      leaderSteamId: DORA,
      members: [DORA, ALICE].map((steamId) => ({
        steamId,
        name: NAMES[steamId],
        x: 0,
        y: 0,
        isOnline: true,
        isAlive: true,
        spawnTime: 0,
        deathTime: 0,
      })),
    };
    const chat = new NullChat();
    const app = createApp({
      chat,
      db,
      auth: { loginUrl: () => '', exchange: async () => ({}), steamName: async () => '', history: async () => [] },
      push: { register: async () => ({}), unregister: async () => {}, listen: async () => ({ stop: async () => {} }) },
      relay: {
        connect: (_o: unknown, events: { status(s: string): void }) => {
          queueMicrotask(() => events.status('connected'));
          return {
            request: async (b: Record<string, unknown>) => {
              requests.push(Object.keys(b)[0]!);
              if ('getInfo' in b) return { info: { name: 'x', mapSize: 3000 } };
              if ('getTeamInfo' in b) return { teamInfo: structuredClone(team) };
              throw new Error('nicht unterstützt');
            },
            close: () => {},
          };
        },
      },
      version: '1',
      now: () => time.t,
      log: () => {},
      withoutChat: true,
    } as never);
    expect(app.team.current()).toBeUndefined();
    await app.start();
    await new Promise((r) => setTimeout(r, 20));
    await app.teamTick();
    const current = app.team.current();
    expect(current).toEqual({
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: DORA,
      at: T0,
      leader: DORA,
      members: [
        { steamId: DORA, name: 'Dora' },
        { steamId: ALICE, name: 'Alice' },
      ],
    });
    expect(requests).toContain('getTeamInfo');
    // in die Team-Beziehung übernommen
    const teams = createTeams({ db, key: Buffer.alloc(32, 1), now: () => time.t, bot: () => app.team.current() });
    expect(teams.botStand()).toEqual(current);
    time.t += BOT_STAND_MAX_MS + 1;
    expect(teams.botStand()).toBeUndefined();
    // Serverwechsel: der Stand gehört nicht mehr zum aktiven Server
    db.update(rustState).set({ value: OTHER_RELAY }).run();
    expect(app.team.current()).toBeUndefined();
    await app.stop();
    db.$client.close();
  });
});
