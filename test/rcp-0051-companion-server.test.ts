// RCP-0051: Companion-Server, erster Schritt. Verlauf im Bot (Kern `bmhistory.ts`), API (`apps/bot/src/api.ts`),
// Geräte-Token (`apps/bot/src/tokens.ts`), Konfiguration ohne Piscord, leerer Chat. Eigene Uhr, unechtes
// Battlemetrics, echte SQLite; die API lauscht nur auf 127.0.0.1 an Port 0, kein Netz nach außen.
import { mkdtempSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiServer, type ApiLimits } from '../apps/bot/src/api.js';
import { trackAsApp } from './helpers/tracker.js';
import { ConfigError, loadConfig, parseListen } from '../apps/bot/src/config.js';
import { NullChat } from '../apps/bot/src/null-chat.js';
import { createTokenStore, runTokenCli, type TokenStore } from '../apps/bot/src/tokens.js';
import { createApp, TRACK_IN_APP } from '../packages/core/src/app.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
  type BmPlayerStatus,
} from '../packages/core/src/battlemetrics/ports.js';
import { GAP_MS, KEEP_DAYS } from '../packages/core/src/bmhistory.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import {
  accounts,
  apiTokens,
  bmObserved,
  bmServers,
  bmTracked,
  rustState,
  serverPlayers,
  servers,
} from '../packages/core/src/db/schema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-12T10:00:00Z');
const RELAY = 'relay-geheim-1';
const BMID = '32425690';
const BMNAME = 'Probe-Server BM';
const CH = 7;
const STEAM_ID = '76561198000000042';
const RUST_TOKEN = 'RUSTPLUS-TOKEN-GEHEIM';
const PLAYER_TOKEN = '-987654321';
const BM_TOKEN = 'bm-token-geheim-0123456789';

class FakeBm implements Battlemetrics {
  players: BmOnlinePlayer[] = [];
  statuses: Record<string, BmPlayerStatus> = {};
  fail: BattlemetricsError | null = null;
  playerCalls: string[] = [];
  serverCalls = 0;
  async searchServers() {
    return [];
  }
  async server(id: string) {
    this.serverCalls++;
    if (this.fail) throw this.fail;
    return {
      server: { id, name: BMNAME, players: this.players.length, maxPlayers: 100, ip: '192.0.2.1', queryPort: 28015 },
      players: structuredClone(this.players),
    };
  }
  async player(id: string) {
    this.playerCalls.push(id);
    const s = this.statuses[id];
    if (!s) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return s;
  }
}

/** Chat zum Mitlesen der Antworten (wie in den Bot-Tests), ohne Kanäle */
class FakeChat {
  sent: { channelId: number; content: string }[] = [];
  private cbs: ((m: ChatMessage) => void)[] = [];
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async edit() {}
  async delete() {}
  async upload() {
    return 'u';
  }
  async openDm() {
    return 99;
  }
  memberName() {
    return undefined;
  }
  memberRole() {
    return 'admin' as const;
  }
  channels() {
    return [];
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.cbs.push(cb);
  }
  onStatus() {}
  async say(content: string): Promise<string> {
    const before = this.sent.length;
    for (const cb of this.cbs) cb({ channelId: CH, messageId: 1, author: 'aa:01', content, dm: false });
    for (let i = 0; i < 100 && this.sent.length === before; i++) await new Promise((r) => setTimeout(r, 5));
    return this.sent
      .slice(before)
      .map((s) => s.content)
      .join('\n');
  }
}

const never = () => {
  throw new Error('nicht erwartet');
};

interface Env {
  db: Db;
  bm: FakeBm;
  chat: FakeChat;
  time: { t: number };
  app: ReturnType<typeof createApp>;
  logs: string[];
}

/** Bot mit aktivem Server und zugeordnetem BM-Server, ohne Kopplung (keine Relay-Verbindung) */
function boot(o: { noBm?: boolean; noMapping?: boolean; noServer?: boolean } = {}): Env {
  const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-')), 'rc.sqlite'));
  if (!o.noServer) {
    db.insert(servers).values({ relayId: RELAY, name: 'Mein Rust-Server' }).run();
    db.insert(rustState).values({ key: 'activeServer', value: RELAY }).run();
  }
  if (!o.noMapping && !o.noServer) db.insert(bmServers).values({ relayId: RELAY, bmId: BMID, name: BMNAME }).run();
  // Geheimnisse in der Datenbank, die nie in einer Antwort stehen dürfen
  db.insert(accounts)
    .values({
      fingerprint: 'aa:01',
      steamId: STEAM_ID,
      steamName: 'Ich',
      token: RUST_TOKEN,
      // Nacharbeit RCP-0053: nur ein gültig gekoppelter Haupt-Account wird ohne Beitrittscode Nutzer
      expiresAt: T0 + 30 * DAY,
      push: { secret: 'PUSH-GEHEIM' },
      status: 'active',
      linkedAt: T0 - 10 * DAY,
    })
    .run();
  db.insert(serverPlayers)
    .values({ fingerprint: 'aa:01', relayId: RELAY, playerId: STEAM_ID, playerToken: PLAYER_TOKEN })
    .run();
  const bm = new FakeBm();
  const chat = new FakeChat();
  const time = { t: T0 };
  const logs: string[] = [];
  const app = createApp({
    chat,
    db,
    auth: { loginUrl: () => 'https://example.invalid', exchange: never, steamName: never, history: async () => [] },
    push: { register: never, unregister: never, listen: never },
    relay: { connect: never },
    ...(o.noBm ? {} : { bm }),
    version: '9.9.9',
    now: () => time.t,
    log: (l: string) => logs.push(l),
  } as never);
  return { db, bm, chat, time, app, logs };
}

const online = (id: string, name: string, minutesAgo: number | null, t: number): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: minutesAgo === null ? null : t - minutesAgo * MIN,
});
const of = (db: Db, id: string) =>
  db
    .select()
    .from(bmObserved)
    .all()
    .filter((r) => r.bmPlayerId === id)
    .sort((a, b) => a.start - b.start)
    .map((r) => ({ online: r.online, start: r.start, end: r.end }));

describe('RCP-0051 A: der Bot zeichnet den Verlauf auf', () => {
  it('[AK A] jeder erfolgreiche Abruf schreibt Abschnitte; Lücke über 5 min unterbricht; Fehler schreiben nichts', async () => {
    const env = boot();
    const { db, bm, time, app } = env;
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    bm.statuses['1002'] = { id: '1002', name: 'Beta', online: false, lastSeen: null };
    expect((await app.tracker.track('1001', 'Gegner')).code).toBe('tracked');
    expect((await app.tracker.track('1002', '')).code).toBe('tracked');
    bm.players = [online('1001', 'Alpha', 30, time.t)];
    await app.bmPoll();
    expect(of(db, '1001')).toEqual([{ online: true, start: T0, end: T0 }]);
    expect(of(db, '1002')).toEqual([{ online: false, start: T0, end: T0 }]);
    time.t += MIN;
    await app.bmPoll();
    expect(of(db, '1001')).toEqual([{ online: true, start: T0, end: T0 + MIN }]);
    // Logout: neuer Abschnitt offline ab diesem Abruf
    time.t += MIN;
    bm.players = [];
    await app.bmPoll();
    expect(of(db, '1001')).toEqual([
      { online: true, start: T0, end: T0 + 2 * MIN },
      { online: false, start: T0 + 2 * MIN, end: T0 + 2 * MIN },
    ]);
    // Login zwischen zwei Abrufen: der Sitzungsbeginn von Battlemetrics, weil er in die Lücke fällt
    time.t += MIN;
    bm.players = [online('1001', 'Alpha', 0.5, time.t)];
    await app.bmPoll();
    expect(of(db, '1001').at(-1)).toEqual({ online: true, start: time.t - 0.5 * MIN, end: time.t });
    // Ausfall: kein Abschnitt
    const before = db.select().from(bmObserved).all();
    time.t += MIN;
    bm.fail = new BattlemetricsError('UNAVAILABLE', 'weg');
    await app.bmPoll();
    expect(db.select().from(bmObserved).all()).toEqual(before);
    // nach einer Lücke über GAP_MS beginnt ein neuer Abschnitt
    bm.fail = null;
    time.t += GAP_MS + 2 * MIN;
    await app.bmPoll();
    const rows = of(db, '1001');
    expect(rows.at(-1)).toEqual({ online: true, start: time.t, end: time.t });
    expect(rows.at(-2)!.end).toBeLessThan(time.t - GAP_MS);
  });

  it('[AK A] 90 Tage Aufbewahrung, Verlauf nicht mehr getrackter Spieler wird beim Aufräumen gelöscht', async () => {
    const env = boot();
    const { db, bm, app } = env;
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    await app.tracker.track('1001', '');
    db.insert(bmObserved)
      .values([
        { bmId: BMID, bmPlayerId: '1001', online: true, start: T0 - 100 * DAY, end: T0 - (KEEP_DAYS + 1) * DAY },
        { bmId: BMID, bmPlayerId: '1001', online: true, start: T0 - 10 * DAY, end: T0 - 9 * DAY },
        { bmId: BMID, bmPlayerId: '9999', online: true, start: T0 - 2 * DAY, end: T0 - DAY },
      ])
      .run();
    await app.bmPoll();
    const left = db.select().from(bmObserved).all();
    expect(left.some((r) => r.end === T0 - (KEEP_DAYS + 1) * DAY)).toBe(false);
    expect(left.some((r) => r.bmPlayerId === '9999')).toBe(false);
    expect(left.some((r) => r.end === T0 - 9 * DAY)).toBe(true);
  });

  it('[AK A] Piscord-Befehle unverändert; die Trackerliste ist dieselbe wie über die API', async () => {
    const env = boot();
    const { bm, time, app, chat } = env;
    bm.players = [online('1001', 'Alpha', 30, time.t), online('1002', 'Albert', 10, time.t)];
    await app.bmPoll();
    // RCP-0053: Piscord trackt nicht mehr; Einträge entstehen in der App (hier wie die App über den Kern)
    expect(await chat.say('!rust track 2 Nachbarn')).toBe(TRACK_IN_APP);
    expect(await trackAsApp(env.db, app, '2 Nachbarn')).toBe('getrackt: Albert (Gruppe Nachbarn)');
    expect(await trackAsApp(env.db, app, '"Alpha"')).toBe('getrackt: Alpha (Gruppe Allgemein)');
    expect(await trackAsApp(env.db, app, '2 Nachbarn')).toBe('schon getrackt: Albert (Nachbarn)');
    // über die API ist eine Zahl immer eine BM-ID
    bm.statuses['2'] = { id: '2', name: 'Zwei', online: false, lastSeen: T0 - DAY };
    expect(await app.tracker.track('2', 'Nachbarn')).toMatchObject({ code: 'tracked', player: { id: '2' } });
    expect(bm.playerCalls).toEqual(['2']);
    expect(await chat.say('!rust tracked')).toContain('2. Zwei – offline seit 24 h 0 min');
    expect(app.tracker.regroup('2', '')).toMatchObject({ code: 'regrouped', player: { group: 'Allgemein' } });
    expect(await chat.say('!rust tracked')).toMatch(/Tracker „Allgemein“: 1 von 2 online\n.*Alpha.*\n.*Zwei/);
    expect(await chat.say('!rust untrack Alpha')).toBe(TRACK_IN_APP);
    app.tracker.untrack('1001');
    expect(app.tracker.state().groups.flatMap((g) => g.members.map((m) => m.id))).toEqual(['1002', '2']);
  });
});

describe('RCP-0051 Kern: Tracker ohne Chat', () => {
  it('[AK B] Antworten des Kerns: nicht gefunden, mehrdeutig, schon getrackt, ohne Zuordnung, ohne Modul', async () => {
    const env = boot();
    const { bm, time, app } = env;
    expect((await app.tracker.track('Alpha', '')).code).toBe('no_data');
    bm.players = [online('1001', 'Alpha', 30, time.t), online('1002', 'Albert', 10, time.t)];
    await app.bmPoll();
    expect(await app.tracker.track('Al', '')).toMatchObject({
      code: 'ambiguous',
      text: 'mehrdeutig: 1. Alpha, 2. Albert',
    });
    expect(await app.tracker.track('Zed', '')).toMatchObject({ code: 'not_found', text: 'nicht gefunden' });
    expect(await app.tracker.track('555', '')).toMatchObject({ code: 'not_found' });
    expect(await app.tracker.track('alpha', 'G')).toMatchObject({
      code: 'tracked',
      player: { id: '1001', group: 'G' },
    });
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: true, lastSeen: null };
    expect(await app.tracker.track('https://www.battlemetrics.com/players/1001', 'g')).toMatchObject({
      code: 'already',
      text: 'schon getrackt: Alpha (G)',
    });
    expect(app.tracker.untrack('1001')).toMatchObject({ code: 'untracked', text: 'nicht mehr getrackt: Alpha' });
    expect(app.tracker.untrack('1001').code).toBe('not_found');
    expect(app.tracker.regroup('1001', 'x').code).toBe('not_found');
    // Gruppennamen wie im Chat: gekürzt auf 32 Zeichen, ohne Steuerzeichen
    const long = await app.tracker.track('Albert', `  Sehr\u0007langer Gruppenname ${'x'.repeat(40)}`);
    expect(long.player?.group).toBe('Sehr langer Gruppenname xxxxxxxx');
    const unmapped = boot({ noMapping: true });
    expect((await unmapped.app.tracker.track('1001', '')).code).toBe('no_mapping');
    const off = boot({ noBm: true });
    expect((await off.app.tracker.track('1001', '')).code).toBe('off');
    expect(off.app.tracker.enabled).toBe(false);
    const none = boot({ noServer: true });
    expect((await none.app.tracker.track('1001', '')).code).toBe('no_server');
  });

  it('[AK B] Gruppe ändern: ein Spieler in mehreren Gruppen steht danach genau in der neuen', async () => {
    const env = boot();
    const { bm, app } = env;
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    await app.tracker.track('1001', 'Eins');
    await app.tracker.track('1001', 'Zwei');
    expect(app.tracker.regroup('1001', 'zwei')).toMatchObject({ player: { group: 'Zwei' } });
    expect(env.db.select().from(bmTracked).all()).toMatchObject([{ bmPlayerId: '1001', groupName: 'Zwei' }]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// API

/* eslint-disable @typescript-eslint/no-explicit-any */
const servers_: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers_.splice(0).map((s) => s.close()));
});

async function api(env: Env, o: { limits?: Partial<ApiLimits>; tokens?: TokenStore; piscord?: boolean } = {}) {
  const tokens = o.tokens ?? createTokenStore(env.db, () => env.time.t);
  const server = createApiServer({
    tracker: env.app.tracker,
    tokens,
    version: '9.9.9',
    piscord: o.piscord ?? false,
    log: (area, text) => env.logs.push(`${area}: ${text}`),
    now: () => env.time.t,
    limits: o.limits,
  });
  servers_.push(server);
  const port = await server.listen('127.0.0.1', 0);
  const base = `http://127.0.0.1:${port}`;
  const added = tokens.add('laptop');
  const token = added.ok ? added.token : '';
  const call = async (
    method: string,
    p: string,
    opts: { body?: unknown; raw?: string; type?: string; auth?: string | null } = {},
  ) => {
    const headers: Record<string, string> = {};
    if (opts.auth !== null) headers.authorization = opts.auth ?? `Bearer ${token}`;
    let body: string | undefined;
    if (opts.raw !== undefined || opts.body !== undefined) {
      body = opts.raw ?? JSON.stringify(opts.body);
      headers['content-type'] = opts.type ?? 'application/json';
    }
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, text, json: text ? (JSON.parse(text) as Record<string, any>) : null, res };
  };
  return { call, port, token, tokens, base };
}

describe('RCP-0051 B: Endpunkte', () => {
  it('[AK B] GET /api/v1/info: Version, aktiver Server, Battlemetrics, was fehlt', async () => {
    const env = boot();
    const { call } = await api(env, { piscord: true });
    const r = await call('GET', '/api/v1/info');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      name: 'rust-companion',
      version: '9.9.9',
      api: 1,
      device: 'laptop',
      piscord: true,
      server: { name: 'Mein Rust-Server' },
      battlemetrics: { enabled: true, server: { id: BMID, name: BMNAME } },
      missing: [],
    });
    expect(r.res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(r.res.headers.get('cache-control')).toBe('no-store');
    expect(r.res.headers.get('access-control-allow-origin')).toBeNull();
    const bare = boot({ noServer: true, noBm: true });
    expect((await (await api(bare)).call('GET', '/api/v1/info')).json).toMatchObject({
      server: null,
      piscord: false,
      battlemetrics: { enabled: false, server: null },
      missing: ['rustServer', 'battlemetrics'],
    });
    const unmapped = boot({ noMapping: true });
    expect((await (await api(unmapped)).call('GET', '/api/v1/info')).json!.missing).toEqual(['bmServer']);
  });

  it('[AK B] GET /api/v1/tracker: Gruppen in der Reihenfolge von !rust tracked, online/offline, Stand und Alter', async () => {
    const env = boot();
    const { bm, time, app } = env;
    const { call } = await api(env);
    expect((await call('GET', '/api/v1/tracker')).json).toMatchObject({
      at: null,
      ageMs: null,
      reason: 'noch keine Daten',
      groups: [],
      entries: 0,
    });
    bm.statuses['1003'] = { id: '1003', name: 'Gamma', online: false, lastSeen: T0 - 2 * 60 * MIN };
    await app.tracker.track('1003', 'Nachbarn');
    bm.players = [online('1001', 'Alpha', 30, time.t), online('1002', 'Beta', null, time.t)];
    await app.bmPoll();
    await app.tracker.track('Alpha', '');
    await app.tracker.track('Beta', 'Nachbarn');
    time.t += 20_000;
    const r = await call('GET', '/api/v1/tracker');
    expect(r.status).toBe(200);
    // RCP-0053: Besitzer, Herkunft, letzter Login und Online-Zeit der Woche je Mitglied (additiv)
    const mine = { owner: 'self', owners: ['self'], origin: 'bot', weekMs: 0 };
    expect(r.json).toEqual({
      at: T0,
      ageMs: 20_000,
      stale: false,
      reason: null,
      battlemetrics: { enabled: true, server: { id: BMID, name: BMNAME } },
      groups: [
        {
          key: 'nachbarn',
          name: 'Nachbarn',
          online: 1,
          total: 2,
          members: [
            {
              id: '1003',
              name: 'Gamma',
              online: false,
              since: null,
              sinceKnown: false,
              lastSeen: T0 - 2 * 60 * MIN,
              changedAt: T0 - 2 * 60 * MIN,
              ...mine,
              lastLogin: null,
            },
            // online getrackt, aber noch kein Abruf seitdem: „zuletzt gesehen“ ist noch unbekannt
            {
              id: '1002',
              name: 'Beta',
              online: true,
              since: T0,
              sinceKnown: false,
              lastSeen: null,
              changedAt: T0,
              ...mine,
              lastLogin: T0,
            },
          ],
        },
        {
          key: 'allgemein',
          name: 'Allgemein',
          online: 1,
          total: 1,
          members: [
            {
              id: '1001',
              name: 'Alpha',
              online: true,
              since: T0 - 30 * MIN,
              sinceKnown: true,
              lastSeen: null,
              changedAt: T0 - 30 * MIN,
              ...mine,
              lastLogin: T0 - 30 * MIN,
            },
          ],
        },
      ],
      entries: 3,
      truncated: false,
      // RCP-0053
      server: { name: 'Mein Rust-Server' },
      weekStart: expect.any(Number),
    });
    time.t += 6 * MIN;
    expect((await call('GET', '/api/v1/tracker')).json).toMatchObject({ stale: true, ageMs: 6 * MIN + 20_000 });
    bm.fail = new BattlemetricsError('UNAUTHORIZED', '401');
    await app.bmPoll();
    expect((await call('GET', '/api/v1/tracker')).json).toMatchObject({ reason: 'Token abgelehnt', at: T0 });
  });

  it('[AK B] GET /api/v1/tracker begrenzt die Zahl der Einträge', async () => {
    const env = boot();
    for (let i = 0; i < 5; i++) {
      env.bm.statuses[`${100 + i}`] = { id: `${100 + i}`, name: `P${i}`, online: false, lastSeen: null };
      await env.app.tracker.track(`${100 + i}`, i % 2 ? 'A' : 'B');
    }
    const { call } = await api(env, { limits: { trackedMax: 3 } });
    const r = (await call('GET', '/api/v1/tracker')).json!;
    expect(r.entries).toBe(5);
    expect(r.truncated).toBe(true);
    expect(r.groups.flatMap((g: any) => g.members)).toHaveLength(3);
    expect(r.groups.map((g: any) => g.total)).toEqual([3, 2]);
  });

  it('[AK B] GET /api/v1/tracker/<id>/history: Abschnitte des zugeordneten Servers ab `from`', async () => {
    const env = boot();
    const { bm, time, app, db } = env;
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    await app.tracker.track('1001', '');
    // Nacharbeit RCP-0053: Verlauf erst ab dem frühesten sichtbaren Eintrag; dieser gilt hier als „schon immer“
    db.update(bmTracked).set({ createdAt: 0 }).run();
    db.insert(bmObserved)
      .values([
        { bmId: BMID, bmPlayerId: '1001', online: true, start: T0 - 3 * DAY, end: T0 - 3 * DAY + 60 * MIN },
        { bmId: BMID, bmPlayerId: '1001', online: false, start: T0 - 3 * DAY + 60 * MIN, end: T0 - 2 * DAY },
        { bmId: 'anderer', bmPlayerId: '1001', online: true, start: T0 - DAY, end: T0 - DAY + MIN },
      ])
      .run();
    const { call } = await api(env, { limits: { sectionsMax: 1 } });
    const all = await call('GET', '/api/v1/tracker/1001/history');
    expect(all.status).toBe(200);
    expect(all.json).toEqual({
      id: '1001',
      name: 'Alpha',
      from: time.t - KEEP_DAYS * DAY,
      keepDays: KEEP_DAYS,
      gapMs: GAP_MS,
      battlemetrics: { id: BMID, name: BMNAME },
      reason: null,
      sections: [{ online: false, start: T0 - 3 * DAY + 60 * MIN, end: T0 - 2 * DAY }],
      truncated: true,
    });
    const later = await call('GET', `/api/v1/tracker/1001/history?from=${T0 - 2 * DAY}`);
    expect(later.json).toMatchObject({ sections: [], truncated: false, from: T0 - 2 * DAY });
    expect((await call('GET', '/api/v1/tracker/1002/history')).status).toBe(404);
    expect((await call('GET', '/api/v1/tracker/1001/history?from=gestern')).status).toBe(400);
    expect((await call('GET', '/api/v1/tracker/abc/history')).status).toBe(404);
    db.delete(bmServers).run();
    expect((await call('GET', '/api/v1/tracker/1001/history')).json).toMatchObject({
      battlemetrics: null,
      reason: 'kein Server zugeordnet',
      sections: [],
    });
  });

  it('[AK B] POST /api/v1/tracker: wie !rust track, Zahl = BM-ID, Antworten des Kerns, Änderung im Log', async () => {
    const env = boot();
    const { bm, time, app } = env;
    const { call, token } = await api(env);
    bm.players = [online('1001', 'Alpha', 30, time.t), online('1002', 'Albert', 10, time.t)];
    await app.bmPoll();
    bm.statuses['1'] = { id: '1', name: 'Eins', online: false, lastSeen: null };
    const one = await call('POST', '/api/v1/tracker', { body: { ref: '1' } });
    expect(one.status).toBe(201);
    expect(one.json).toEqual({
      result: 'tracked',
      text: 'getrackt: Eins (Gruppe Allgemein)',
      player: { id: '1', name: 'Eins', group: 'Allgemein' },
    });
    expect(bm.playerCalls).toEqual(['1']);
    const again = await call('POST', '/api/v1/tracker', { body: { ref: 'https://www.battlemetrics.com/players/1' } });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ result: 'already', text: 'schon getrackt: Eins (Allgemein)' });
    expect((await call('POST', '/api/v1/tracker', { body: { ref: 'Alpha', group: 'Nachbarn' } })).json).toMatchObject({
      result: 'tracked',
      player: { id: '1001', group: 'Nachbarn' },
    });
    const amb = await call('POST', '/api/v1/tracker', { body: { ref: 'Al' } });
    expect(amb.status).toBe(409);
    // RCP-0053: mit Kandidaten zur Auswahl
    expect(amb.json).toEqual({
      error: 'ambiguous',
      text: 'mehrdeutig: 2 Spieler online',
      candidates: [
        { id: '1001', name: 'Alpha', online: true },
        { id: '1002', name: 'Albert', online: true },
      ],
    });
    expect((await call('POST', '/api/v1/tracker', { body: { ref: '424242' } })).json).toEqual({
      error: 'not_found',
      text: 'nicht gefunden',
    });
    bm.fail = new BattlemetricsError('RATE_LIMITED', '429', 30_000);
    await app.bmPoll();
    const limited = await call('POST', '/api/v1/tracker', { body: { ref: '5' } });
    expect(limited.status).toBe(503);
    expect(limited.json).toMatchObject({ error: 'limited' });
    expect(limited.res.headers.get('retry-after')).toBe('60');
    // das Log nennt das Gerät und die BM-ID, nie das Token
    expect(env.logs).toContain('api: laptop: getrackt 1 (Gruppe Allgemein)');
    expect(env.logs).toContain('api: laptop: getrackt 1001 (Gruppe Nachbarn)');
    expect(env.logs.join('\n')).not.toContain(token);
    expect(env.logs.filter((l) => l.startsWith('api:') && l.includes('getrackt'))).toHaveLength(2);
  });

  it('[AK B] POST prüft Rumpf: nur application/json, höchstens 4 KiB, Objekt, `ref` als Text', async () => {
    const env = boot();
    const { call } = await api(env);
    const cases: [Parameters<typeof call>[2], number, string][] = [
      [{ raw: '{"ref":"1"}', type: 'text/plain' }, 415, 'unsupported_media_type'],
      [{ raw: JSON.stringify({ ref: '1', pad: 'x'.repeat(4100) }) }, 413, 'too_large'],
      [{ raw: '{ref' }, 400, 'bad_request'],
      [{ raw: '[1]' }, 400, 'bad_request'],
      [{ body: {} }, 400, 'bad_request'],
      [{ body: { ref: '   ' } }, 400, 'bad_request'],
      [{ body: { ref: 5 } }, 400, 'bad_request'],
      [{ body: { ref: '1', group: ['x'] } }, 400, 'bad_request'],
      [{ body: { ref: 'x'.repeat(201) } }, 400, 'bad_request'],
    ];
    for (const [opts, status, error] of cases) {
      const r = await call('POST', '/api/v1/tracker', opts);
      expect([r.status, r.json?.error], JSON.stringify(opts).slice(0, 60)).toEqual([status, error]);
    }
    expect(env.db.select().from(bmTracked).all()).toEqual([]);
    // 4 KiB genau ist erlaubt
    const pad = 'x'.repeat(4096 - JSON.stringify({ ref: '1', pad: '' }).length);
    expect((await call('POST', '/api/v1/tracker', { raw: JSON.stringify({ ref: '1', pad }) })).status).toBe(404);
  });

  it('[AK B] DELETE und PATCH /api/v1/tracker/<id>', async () => {
    const env = boot();
    const { bm, app } = env;
    const { call } = await api(env);
    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    await app.tracker.track('1001', 'Eins');
    await app.tracker.track('1001', 'Zwei');
    const patched = await call('PATCH', '/api/v1/tracker/1001', { body: { group: 'Nachbarn' } });
    expect(patched.status).toBe(200);
    expect(patched.json).toEqual({
      result: 'regrouped',
      text: 'Gruppe von Alpha: Nachbarn',
      player: { id: '1001', name: 'Alpha', group: 'Nachbarn' },
    });
    expect((await call('PATCH', '/api/v1/tracker/1001', { body: { group: '' } })).json!.player.group).toBe('Allgemein');
    expect((await call('PATCH', '/api/v1/tracker/1001', { body: {} })).status).toBe(400);
    expect(
      (await call('PATCH', '/api/v1/tracker/1001', { raw: 'group=x', type: 'application/x-www-form-urlencoded' }))
        .status,
    ).toBe(415);
    expect((await call('PATCH', '/api/v1/tracker/2', { body: { group: 'x' } })).status).toBe(404);
    const del = await call('DELETE', '/api/v1/tracker/1001');
    expect(del.status).toBe(200);
    expect(del.json).toEqual({
      result: 'untracked',
      text: 'nicht mehr getrackt: Alpha',
      player: { id: '1001', name: 'Alpha' },
    });
    expect((await call('DELETE', '/api/v1/tracker/1001')).json).toEqual({ error: 'not_found', text: 'nicht gefunden' });
    expect(env.logs).toEqual(
      expect.arrayContaining([
        'api: laptop: Gruppe geändert 1001 (Gruppe Nachbarn)',
        'api: laptop: nicht mehr getrackt 1001',
      ]),
    );
  });

  it('[AK B] unbekannte Pfade 404, falsche Methoden 405, keine Weiterleitung, kein CORS', async () => {
    const env = boot();
    const { call } = await api(env);
    expect((await call('GET', '/')).status).toBe(404);
    expect((await call('GET', '/api/v1/info/')).status).toBe(404);
    expect((await call('GET', '/api/v2/info')).status).toBe(404);
    const post = await call('POST', '/api/v1/info', { body: {} });
    expect(post.status).toBe(405);
    expect(post.res.headers.get('allow')).toBe('GET');
    const options = await call('OPTIONS', '/api/v1/tracker');
    expect(options.status).toBe(405);
    expect(options.res.headers.get('access-control-allow-origin')).toBeNull();
    expect(options.res.headers.get('access-control-allow-methods')).toBeNull();
    // ohne Token ist auch das Preflight eines Browsers abgelehnt
    const preflight = await call('OPTIONS', '/api/v1/tracker', { auth: null });
    expect(preflight.status).toBe(401);
    expect(preflight.res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('[AK B] nie in Antworten: Rust+-Token, Spieler-Token, Push-Zugangsdaten, BM-Token, SteamIDs, Relay-ID', async () => {
    const env = boot();
    const { bm, time, app } = env;
    bm.players = [online('1001', 'Alpha', 30, time.t)];
    await app.bmPoll();
    await app.tracker.track('Alpha', '');
    const { call } = await api(env);
    const bodies = [
      await call('GET', '/api/v1/info'),
      await call('GET', '/api/v1/tracker'),
      await call('GET', '/api/v1/tracker/1001/history'),
      await call('PATCH', '/api/v1/tracker/1001', { body: { group: 'x' } }),
    ].map((r) => r.text);
    for (const secret of [RUST_TOKEN, PLAYER_TOKEN, 'PUSH-GEHEIM', BM_TOKEN, STEAM_ID, RELAY, '192.0.2.1']) {
      for (const b of bodies) expect(b).not.toContain(secret);
    }
    expect(bodies.join('\n')).not.toMatch(/7656119\d{10}/);
  });
});

describe('RCP-0051 B: Zugang und Grenzen', () => {
  it('[AK B] 401 ohne Unterschied: fehlend, falsch, widerrufen, kaputte Kopfzeile, fremdes Schema', async () => {
    const env = boot();
    const tokens = createTokenStore(env.db, () => env.time.t);
    const presented: string[] = [];
    const spy: TokenStore = { ...tokens, verify: (t) => (presented.push(t), tokens.verify(t)) };
    const { call, token } = await api(env, { tokens: spy });
    const old = tokens.add('alt');
    expect(old.ok).toBe(true);
    const oldToken = old.ok ? old.token : '';
    expect(tokens.revoke('alt')).toBe(true);
    const variants: (string | null)[] = [
      null,
      '',
      'Bearer',
      'Bearer falsch',
      `Bearer ${token}x`,
      `Bearer ${token.slice(0, -1)}`,
      `Bearer ${oldToken}`,
      `Basic ${Buffer.from(`x:${token}`).toString('base64')}`,
      `Bearer ${token} ${token}`,
    ];
    const seen = new Set<string>();
    for (const auth of variants) {
      for (const p of ['/api/v1/info', '/api/v1/gibtsnicht']) {
        const r = await call('GET', p, { auth });
        expect(r.status, String(auth)).toBe(401);
        const headers = [...r.res.headers].filter(([k]) => k !== 'date' && k !== 'keep-alive');
        seen.add(JSON.stringify([r.text, headers]));
      }
    }
    expect(seen.size).toBe(1);
    expect(JSON.parse([...seen][0]!)[0]).toBe('{"error":"unauthorized","text":"Geräte-Token fehlt oder ist ungültig"}');
    // jede Anfrage prüft ein Token, auch ohne Kopfzeile (dann ein leeres): gleiche Arbeit
    expect(presented).toHaveLength(variants.length * 2);
    expect(presented.filter((p) => p === '')).toHaveLength(10);
    expect((await call('GET', '/api/v1/info')).status).toBe(200);
    expect((await call('GET', '/api/v1/info', { auth: `bearer  ${token}` })).status).toBe(200);
    // Ablehnungen stehen gesammelt im Log, ohne Token und ohne Adresse
    const api401 = env.logs.filter((l) => l.includes('ohne gültiges Geräte-Token'));
    expect(api401).toEqual(['api: 1 Anfrage(n) ohne gültiges Geräte-Token abgelehnt']);
    expect(env.logs.join('\n')).not.toContain('127.0.0.1');
  });

  it('[AK B] Vergleich in konstanter Zeit über den Hash, ohne frühes Ende (Quelltext)', () => {
    const src = read('apps/bot/src/tokens.ts');
    const verify = src.slice(src.indexOf('    verify(presented) {'), src.indexOf('const USAGE'));
    expect(verify).toContain('timingSafeEqual(stored, digest)');
    expect(verify).toMatch(/for \(const row of active\(\)\) \{[^}]*if \(same && !found\) found = /s);
    const loop = verify.slice(verify.indexOf('for (const row'), verify.indexOf('if (found) {'));
    expect(loop).not.toMatch(/return|break/);
    expect(read('apps/bot/src/api.ts')).toContain('tokens.verify(presented)');
  });

  it('[AK B] Grenzen: Anfragen je Adresse, je Token, Änderungen je Token (429 mit Retry-After)', async () => {
    const env = boot();
    const a = await api(env, { limits: { perAddress: { burst: 3, perSec: 1 } } });
    // Nacharbeit nach Review: nur Anfragen ohne gültiges Token belasten und bremsen den Eimer der Adresse
    for (let i = 0; i < 3; i++) expect((await a.call('GET', '/api/v1/info', { auth: null })).status).toBe(401);
    const blocked = await a.call('GET', '/api/v1/info', { auth: null });
    expect(blocked.status).toBe(429);
    expect(blocked.res.headers.get('retry-after')).toBe('1');
    expect((await a.call('GET', '/api/v1/info')).status).toBe(200);
    env.time.t += 1000;
    expect((await a.call('GET', '/api/v1/info', { auth: null })).status).toBe(401);

    const b = await api(boot(), { limits: { perToken: { burst: 2, perSec: 0.5 } } });
    expect((await b.call('GET', '/api/v1/info')).status).toBe(200);
    expect((await b.call('GET', '/api/v1/info')).status).toBe(200);
    const t = await b.call('GET', '/api/v1/info');
    expect([t.status, t.res.headers.get('retry-after')]).toEqual([429, '2']);
    // ein anderes Token hat einen eigenen Vorrat
    const other = b.tokens.add('handy');
    const otherToken = other.ok ? other.token : '';
    expect((await b.call('GET', '/api/v1/info', { auth: `Bearer ${otherToken}` })).status).toBe(200);

    const c = await api(boot(), { limits: { writesPerToken: { burst: 1, perSec: 0.1 } } });
    expect((await c.call('DELETE', '/api/v1/tracker/1')).status).toBe(404);
    expect((await c.call('DELETE', '/api/v1/tracker/1')).status).toBe(429);
    expect((await c.call('GET', '/api/v1/tracker')).status).toBe(200);
  });

  it('[AK B] Grenzen: Antwortgröße, Adresslänge, langsame Clients', async () => {
    const env = boot();
    const small = await api(env, { limits: { responseBytes: 50 } });
    expect((await small.call('GET', '/api/v1/info')).json).toEqual({ error: 'too_large', text: 'Antwort zu groß' });
    const env2 = boot();
    const { call, port, token } = await api(env2, { limits: { headersTimeoutMs: 300, requestTimeoutMs: 600 } });
    expect((await call('GET', `/api/v1/info?x=${'a'.repeat(2100)}`)).status).toBe(414);
    // Kopfzeilen kommen nie vollständig an: der Server schließt die Verbindung
    const closedAfter = (write: (s: net.Socket) => void) =>
      new Promise<number>((resolve) => {
        const start = Date.now();
        const s = net.connect(port, '127.0.0.1', () => write(s));
        s.on('data', () => {});
        s.on('close', () => resolve(Date.now() - start));
        s.on('error', () => {});
      });
    expect(await closedAfter((s) => s.write('GET /api/v1/info HTTP/1.1\r\nHost: x\r\n'))).toBeLessThan(4000);
    // Rumpf kommt nie vollständig an
    const slowBody = await closedAfter((s) =>
      s.write(
        `POST /api/v1/tracker HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"ref":`,
      ),
    );
    expect(slowBody).toBeLessThan(4000);
  });
});

describe('RCP-0051 C: Geräte-Token', () => {
  it('[AK C] add zeigt das Token einmal, gespeichert ist nur der Hash; list ohne Token; revoke', () => {
    const env = boot();
    const store = createTokenStore(env.db, () => env.time.t);
    const out: string[] = [];
    const err: string[] = [];
    expect(
      runTokenCli(
        ['add', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(out).toHaveLength(1);
    const token = out[0]!;
    expect(token).toMatch(/^rc_[A-Za-z0-9_-]{43}$/);
    expect(err.join('\n')).not.toContain(token);
    const rows = env.db.select().from(apiTokens).all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(store.verify(token)).toMatchObject({ name: 'laptop' });
    store.flushUsage();
    expect(env.db.select().from(apiTokens).get()!.lastUsed).toBe(T0);
    // doppelter Name, falscher Name, falscher Aufruf
    expect(
      runTokenCli(
        ['add', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(
      runTokenCli(
        ['add', 'mit leer'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(
      runTokenCli(
        ['add', 'x'.repeat(33)],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(
      runTokenCli(
        ['add'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(2);
    expect(
      runTokenCli(
        ['zeigen', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(2);
    expect(out).toHaveLength(1);
    out.length = 0;
    expect(
      runTokenCli(
        ['list'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(out).toEqual([
      'Name\tangelegt\tzuletzt benutzt\tStatus',
      'laptop\t2026-12-12T10:00:00Z\t2026-12-12T10:00:00Z\taktiv',
    ]);
    env.time.t += MIN;
    expect(
      runTokenCli(
        ['revoke', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(store.verify(token)).toBeUndefined();
    expect(
      runTokenCli(
        ['revoke', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    // nach dem Widerruf ist der Name wieder frei; das neue Token ist ein anderes
    out.length = 0;
    expect(
      runTokenCli(
        ['add', 'laptop'],
        store,
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(out[0]).not.toBe(token);
    expect(store.list().map((t) => [t.name, t.revokedAt])).toEqual([
      ['laptop', T0 + MIN],
      ['laptop', null],
    ]);
  });

  it('[AK C] Widerruf und neues Token gelten bei laufender API ohne Neustart (anderer Zugriff auf dieselbe Datei)', async () => {
    const env = boot();
    const { call } = await api(env);
    // zweite Verbindung zur selben Datei, wie die Kommandozeile neben dem Dienst
    const file = env.db.$client.name;
    const cli = createTokenStore(openDb(file));
    const added = cli.add('handy');
    const handy = added.ok ? added.token : '';
    expect((await call('GET', '/api/v1/info', { auth: `Bearer ${handy}` })).json!.device).toBe('handy');
    expect(cli.revoke('laptop')).toBe(true);
    expect((await call('GET', '/api/v1/info')).status).toBe(401);
    expect((await call('GET', '/api/v1/info', { auth: `Bearer ${handy}` })).status).toBe(200);
  });
});

describe('RCP-0051 E: Konfiguration und Betrieb ohne Piscord', () => {
  const base = { RC_DATA_DIR: '/tmp/rc-data' };
  it('[AK E] RC_PISCORD_URL optional; ohne Piscord und ohne API Konfigurationsfehler', () => {
    expect(() => loadConfig(base)).toThrow(ConfigError);
    expect(() => loadConfig(base)).toThrow(/RC_PISCORD_URL.*RC_API_LISTEN/);
    expect(loadConfig({ ...base, RC_API_LISTEN: '127.0.0.1:8787' })).toEqual({
      dataDir: '/tmp/rc-data',
      botCode: undefined,
      bmToken: undefined,
      apiListen: { host: '127.0.0.1', port: 8787 },
    });
    // mit Piscord wie bisher, ohne API
    expect(loadConfig({ ...base, RC_PISCORD_URL: 'ws://127.0.0.1:3000/ws' })).toEqual({
      piscordUrl: 'ws://127.0.0.1:3000/ws',
      dataDir: '/tmp/rc-data',
      botCode: undefined,
      bmToken: undefined,
    });
    expect(() => loadConfig({ ...base, RC_PISCORD_URL: 'http://x' })).toThrow(/RC_PISCORD_URL/);
    for (const bad of ['8787', '127.0.0.1', '127.0.0.1:0', '127.0.0.1:70000', 'http://127.0.0.1:1', 'a b:1']) {
      expect(() => loadConfig({ ...base, RC_API_LISTEN: bad }), bad).toThrow(/RC_API_LISTEN/);
    }
    expect(parseListen('[::1]:8787')).toEqual({ host: '::1', port: 8787 });
    expect(parseListen('localhost:1')).toEqual({ host: 'localhost', port: 1 });
  });

  it('[AK E] leerer Chat: keine Kanäle, keine Fähigkeiten, Senden ohne Wirkung; der Bot läuft damit', async () => {
    const chat = new NullChat();
    expect(chat.channels()).toEqual([]);
    expect([...chat.capabilities()]).toEqual([]);
    expect(await chat.send()).toBe(0);
    expect(chat.memberRole()).toBeUndefined();
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-')), 'rc.sqlite'));
    const logs: string[] = [];
    const app = createApp({
      chat,
      db,
      auth: { loginUrl: () => '', exchange: never, steamName: never, history: async () => [] },
      push: { register: never, unregister: never, listen: never },
      relay: { connect: never },
      version: '1',
      log: (l: string) => logs.push(l),
    } as never);
    await app.start();
    await app.infoTick();
    await app.teamTick();
    await app.stop();
    expect(app.tracker.active()).toBeUndefined();
    db.$client.close();
  });
});
