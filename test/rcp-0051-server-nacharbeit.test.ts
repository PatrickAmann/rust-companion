// RCP-0051, Nacharbeit Serverseite nach Review: Eimer je Adresse nur für Anfragen ohne gültiges Token, Betrieb ohne
// Chat fasst keine Nachrichten an, neue glaubwürdige Zeit nach langer Pause, Fristen, `Connection: close` bei
// ungelesenem Rumpf, `last_used` ohne Warten auf Schreibsperren, Token-Kommandozeile als root und bei kaputter
// Datenbank. Eigene Uhr, unechte Ports, echte SQLite, API nur auf 127.0.0.1.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiServer, DEFAULT_LIMITS, type ApiLimits } from '../apps/bot/src/api.js';
import { NullChat } from '../apps/bot/src/null-chat.js';
import { createTokenStore, tokenCommand } from '../apps/bot/src/tokens.js';
import { createApp, type AppTracker } from '../packages/core/src/app.js';
import type { BmScope, BmScoped, BmServers } from '../packages/core/src/bm.js';
import { CONFIRM_MS, createBmHistory, KEEP_DAYS, PLAUSIBLE_MS } from '../packages/core/src/bmhistory.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import {
  accounts,
  apiTokens,
  bmObserved,
  bmTracked,
  channelRoles,
  devices,
  rustState,
  serverPlayers,
  servers,
} from '../packages/core/src/db/schema.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-12T10:00:00Z');
const RELAY = 'relay-1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newDb = () => openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-')), 'rc.sqlite'));

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** Tracker-Zugang für die API ohne Bot; `track` lässt sich verzögern (RCP-0053: Sicht des Haupt-Accounts) */
function fakeTracker(delayMs = 0): AppTracker {
  const scope: BmScope = { relayId: RELAY, owners: [1], owner: 1, origin: 'cli', serverName: 'S' };
  const notFound = { code: 'not_found', text: 'nicht gefunden' } as const;
  const list: BmScoped = {
    state: () => ({ at: null, stale: false, reason: null, groups: [] }),
    track: async () => {
      await sleep(delayMs);
      return {
        code: 'tracked',
        text: 'getrackt: X (Gruppe Allgemein)',
        player: { id: '1', name: 'X', group: 'Allgemein' },
      };
    },
    untrack: () => notFound,
    regroup: () => notFound,
    renameGroup: () => notFound,
    removeGroup: () => notFound,
    candidates: async () => notFound,
  };
  return {
    enabled: true,
    active: () => ({ relayId: RELAY, name: 'S' }),
    mapping: () => undefined,
    mainUser: () => 1,
    scope: () => scope,
    mainScope: () => scope,
    scoped: () => list,
    servers: {} as BmServers,
    sections: () => ({ sections: [], truncated: false }),
    summary: () => new Map(),
    weekStart: () => 0,
    state: () => list.state(),
    history: () => undefined,
    track: (ref, group) => list.track(ref, group),
    untrack: () => notFound,
    regroup: () => notFound,
  };
}

async function startApi(o: { limits?: Partial<ApiLimits>; delayMs?: number; time?: { t: number } } = {}) {
  const db = newDb();
  const time = o.time ?? { t: T0 };
  const tokens = createTokenStore(db, () => time.t);
  const server = createApiServer({
    tracker: fakeTracker(o.delayMs),
    tokens,
    version: '1',
    piscord: false,
    log: () => {},
    now: () => time.t,
    limits: o.limits,
  });
  closers.push(() => server.close());
  const port = await server.listen('127.0.0.1', 0);
  const added = tokens.add('laptop');
  const token = added.ok ? added.token : '';
  return { db, port, token, time, tokens };
}

/** Rohe Anfrage über `node:http`, damit die Kopfzeile `Connection` sichtbar ist */
function raw(
  port: number,
  method: string,
  p: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; connection: string | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        // ohne Länge schickt `node:http` bei GET keinen gerahmten Rumpf
        headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        agent: new http.Agent({ keepAlive: true }),
      },
      (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => resolve({ status: res.statusCode!, connection: res.headers.connection, text }));
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('RCP-0051 Nacharbeit 1: Eimer je Adresse', () => {
  it('ein Angreifer ohne Token füllt den Eimer der Adresse; gültige Token kommen weiter durch', async () => {
    const { port, token } = await startApi({ limits: { perAddress: { burst: 5, perSec: 0.001 } } });
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) statuses.push((await raw(port, 'GET', '/api/v1/info', {})).status);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(new Set(statuses.slice(5))).toEqual(new Set([429]));
    for (let i = 0; i < 10; i++) {
      expect((await raw(port, 'GET', '/api/v1/info', { authorization: `Bearer ${token}` })).status).toBe(200);
    }
    // ein falsches Token zählt wie keines
    expect((await raw(port, 'GET', '/api/v1/info', { authorization: 'Bearer falsch' })).status).toBe(429);
  });

  it('gültige Token belasten den Eimer der Adresse nicht', async () => {
    const { port, token } = await startApi({ limits: { perAddress: { burst: 2, perSec: 0.001 } } });
    for (let i = 0; i < 10; i++) {
      expect((await raw(port, 'GET', '/api/v1/info', { authorization: `Bearer ${token}` })).status).toBe(200);
    }
    expect((await raw(port, 'GET', '/api/v1/info', {})).status).toBe(401);
  });
});

describe('RCP-0051 Nacharbeit 2: Betrieb ohne Chat', () => {
  /** Leerer Chat, der jeden Aufruf zählt, der eine Nachricht anfassen würde */
  class CountingNullChat extends NullChat {
    calls: string[] = [];
    override async send() {
      this.calls.push('send');
      return 0;
    }
    override async edit() {
      this.calls.push('edit');
    }
    override async delete() {
      this.calls.push('delete');
    }
    override async upload() {
      this.calls.push('upload');
      return '';
    }
    override async openDm() {
      this.calls.push('openDm');
      return 0;
    }
  }

  function seed(db: Db) {
    db.insert(servers).values({ relayId: RELAY, name: 'Server' }).run();
    db.insert(rustState)
      .values([
        { key: 'activeServer', value: RELAY },
        { key: 'infoMessage', value: JSON.stringify({ channelId: 11, messageId: 501 }) },
        { key: 'teamMessage', value: JSON.stringify({ channelId: 11, messageId: 502 }) },
        { key: 'mapMessage', value: JSON.stringify({ channelId: 11, messageId: 503 }) },
      ])
      .run();
    db.insert(channelRoles)
      .values(['info', 'alarme', 'events', 'geraete', 'team'].map((role, i) => ({ role, channelId: 11 + i })))
      .run();
    db.insert(devices)
      .values([
        { relayId: RELAY, entityId: '7', type: 'Smart Switch', name: 'Licht', channelId: 14, messageId: 601 },
        { relayId: 'anderer', entityId: '8', type: 'Smart Switch', name: 'Alt', channelId: 14, messageId: 602 },
      ])
      .run();
    // Kopplung läuft in 2 Tagen ab: die Erinnerung gilt ohne Chat nicht als zugestellt
    db.insert(accounts)
      .values({
        fingerprint: 'aa:01',
        steamId: '76561198000000001',
        steamName: 'Ich',
        token: 'T',
        expiresAt: T0 + 2 * DAY,
        push: {},
        linkedAt: T0 - DAY,
      })
      .run();
    db.insert(serverPlayers).values({ fingerprint: 'aa:01', relayId: RELAY, playerId: '1', playerToken: '-1' }).run();
  }

  const snapshot = (db: Db) => ({
    state: db.select().from(rustState).all(),
    roles: db.select().from(channelRoles).all(),
    devices: db
      .select()
      .from(devices)
      .all()
      .map((d) => [d.entityId, d.channelId, d.messageId]),
    reminded: db.select().from(accounts).get()!.reminded,
  });

  function boot(withoutChat: boolean) {
    const db = newDb();
    seed(db);
    const chat = new CountingNullChat();
    let connected = 0;
    const app = createApp({
      chat,
      db,
      auth: { loginUrl: () => '', exchange: async () => ({}), steamName: async () => null, history: async () => [] },
      push: {
        register: async () => ({}),
        unregister: async () => {},
        listen: async () => ({ stop: async () => {} }),
      },
      relay: {
        connect: (_o: unknown, events: { status(s: string): void }) => {
          queueMicrotask(() => events.status('connected'));
          return {
            request: async (body: Record<string, unknown>) => {
              if ('getInfo' in body) {
                connected += 1;
                return { info: { name: 'Server', players: 1, maxPlayers: 10, mapSize: 3000, seed: 1, wipeTime: 1 } };
              }
              throw new Error('nicht unterstützt');
            },
            close: () => {},
          };
        },
      },
      renderMap: async () => {
        throw new Error('kein Kartenbild ohne Chat');
      },
      version: '1',
      now: () => T0,
      log: () => {},
      withoutChat,
    } as never);
    return { db, chat, app, connected: () => connected };
  }

  it('channelFor liefert keinen Kanal: kein Senden, Bearbeiten, Löschen; gemerkte Nachrichten und Zuordnungen bleiben', async () => {
    const env = boot(true);
    const before = snapshot(env.db);
    await env.app.start();
    for (let i = 0; i < 50 && env.connected() === 0; i++) await sleep(10);
    expect(env.connected()).toBe(1);
    await sleep(50);
    await env.app.infoTick();
    await env.app.teamTick();
    await env.app.playersTick();
    await env.app.devicesTick();
    await env.app.mapTick();
    await env.app.eventsTick();
    await env.app.timeTick();
    await env.app.tick();
    await sleep(50);
    await env.app.stop();
    expect(env.chat.calls).toEqual([]);
    const after = snapshot(env.db);
    // `gameTime` und die Lebendmarke der Alarme dürfen sich ändern; Nachrichten-Einträge nicht
    const messages = (s: typeof before) => s.state.filter((r) => /Message$/.test(r.key));
    expect(messages(after)).toEqual(messages(before));
    expect(after.roles).toEqual(before.roles);
    expect(after.devices).toEqual(before.devices);
    expect(after.reminded).toBe(false);
    for (const role of ['info', 'alarme', 'events', 'geraete', 'team'] as const) {
      expect(env.app.channelFor(role)).toBeUndefined();
    }
  });

  it('ohne die Option (wie mit Piscord) gelten gemerkte Zuordnungen wie bisher', () => {
    const env = boot(false);
    expect(env.app.channelFor('info')).toBe(11);
    expect(env.app.channelFor('team')).toBe(15);
  });
});

describe('RCP-0051 Nacharbeit 3: glaubwürdige Zeit nach langer Pause', () => {
  function withHistory(t0: number) {
    const db = newDb();
    db.insert(bmTracked).values({ bmPlayerId: '1001', groupKey: 'g', groupName: 'G', name: 'A' }).run();
    db.insert(bmObserved)
      .values([
        { bmId: 'b', bmPlayerId: '1001', online: true, start: t0 - 100 * DAY, end: t0 - 95 * DAY },
        { bmId: 'b', bmPlayerId: '1001', online: true, start: t0 - HOUR, end: t0 },
      ])
      .run();
    const time = { t: t0 };
    const history = createBmHistory({ db, now: () => time.t, confirmMs: CONFIRM_MS });
    const snap = () => ({ relayId: 'r', bmId: 'b', serverName: 'S', at: time.t, players: [] });
    const old = () =>
      db
        .select()
        .from(bmObserved)
        .all()
        .some((r) => r.end === t0 - 95 * DAY);
    return { db, time, history, snap, old };
  }

  it('nach über 7 Tagen Pause: erfolgreiche Abrufe über einen Tag machen die Zeit glaubwürdig, die Aufbewahrung läuft', () => {
    const h = withHistory(T0);
    h.time.t = T0 + PLAUSIBLE_MS + 3 * DAY;
    expect(h.history.plausible(h.time.t)).toBe(false);
    h.history.record(h.snap());
    expect(h.history.prune()).toBe(false);
    h.time.t += CONFIRM_MS / 2;
    h.history.record(h.snap());
    expect(h.history.prune()).toBe(false);
    expect(h.old()).toBe(true);
    h.time.t += CONFIRM_MS / 2;
    h.history.record(h.snap());
    expect(h.history.prune()).toBe(true);
    expect(h.old()).toBe(false);
    expect(KEEP_DAYS).toBe(90);
  });

  it('ein Sprung ohne Abrufe oder mit nur einem Abruf, der gleich zurückgestellt wird, löscht nichts', () => {
    const h = withHistory(T0);
    h.time.t = T0 + PLAUSIBLE_MS + 91 * DAY;
    expect(h.history.prune()).toBe(false);
    h.history.record(h.snap());
    expect(h.history.prune()).toBe(false);
    // Uhr wieder richtig: der Kandidat verfällt
    h.time.t = T0 + MIN;
    h.history.record(h.snap());
    h.time.t = T0 + PLAUSIBLE_MS + 91 * DAY + CONFIRM_MS;
    h.history.record(h.snap());
    expect(h.history.plausible(h.time.t)).toBe(false);
    expect(h.old()).toBe(true);
  });

  it('ohne `confirmMs` (Desktop-App) bleibt es beim bisherigen Verhalten: im Lauf nie', () => {
    const h = withHistory(T0);
    const app = createBmHistory({ db: h.db, now: () => h.time.t });
    h.time.t = T0 + PLAUSIBLE_MS + 3 * DAY;
    for (let i = 0; i < 30; i++) {
      app.record(h.snap());
      h.time.t += HOUR;
    }
    expect(app.prune()).toBe(false);
    expect(h.old()).toBe(true);
  });

  it('der Bot bestätigt mit einem Tag', () => {
    expect(CONFIRM_MS).toBe(DAY);
  });
});

describe('RCP-0051 Nacharbeit 4 und 5: Fristen und Connection: close', () => {
  it('der Leerlauf ist länger als die Frist einer Battlemetrics-Anfrage; eine langsame Änderung wird beantwortet', async () => {
    expect(DEFAULT_LIMITS.idleMs).toBeGreaterThan(15_000);
    expect(DEFAULT_LIMITS.requestTimeoutMs).toBeLessThan(DEFAULT_LIMITS.idleMs);
    const { port, token } = await startApi({ delayMs: 800, limits: { requestTimeoutMs: 300, idleMs: 3000 } });
    const r = await raw(
      port,
      'POST',
      '/api/v1/tracker',
      { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      JSON.stringify({ ref: '1' }),
    );
    expect(r.status).toBe(201);
  });

  it('jede Antwort auf eine Anfrage mit ungelesenem Rumpf schließt die Verbindung, sonst bleibt sie offen', async () => {
    const { port, token } = await startApi({ limits: { writesPerToken: { burst: 2, perSec: 0.001 } } });
    const auth = { authorization: `Bearer ${token}` };
    const json = { ...auth, 'content-type': 'application/json' };
    expect((await raw(port, 'GET', '/api/v1/info', auth)).connection).toBe('keep-alive');
    const getWithBody = await raw(port, 'GET', '/api/v1/info', json, '{"x":1}');
    expect([getWithBody.status, getWithBody.connection]).toEqual([200, 'close']);
    const wrongType = await raw(port, 'POST', '/api/v1/tracker', { ...auth, 'content-type': 'text/plain' }, 'x');
    expect([wrongType.status, wrongType.connection]).toEqual([415, 'close']);
    // gelesener Rumpf: Verbindung bleibt
    const first = await raw(port, 'POST', '/api/v1/tracker', json, '{"ref":"1"}');
    expect([first.status, first.connection]).toEqual([201, 'keep-alive']);
    const limited = await raw(port, 'POST', '/api/v1/tracker', json, '{"ref":"1"}');
    expect([limited.status, limited.connection]).toEqual([429, 'close']);
    const noAuth = await raw(port, 'POST', '/api/v1/tracker', { 'content-type': 'application/json' }, '{"ref":"1"}');
    expect([noAuth.status, noAuth.connection]).toEqual([401, 'close']);
    expect((await raw(port, 'GET', '/api/v1/gibtsnicht', json, '{}')).connection).toBe('close');
  });
});

describe('RCP-0051 Nacharbeit 6: last_used ohne Warten auf Schreibsperren', () => {
  it('hält ein anderer Prozess die Schreibsperre, antwortet die API sofort; der Wert geht später mit', async () => {
    const { db, port, token, tokens } = await startApi();
    const other = new Database(db.$client.name);
    closers.push(() => void other.close());
    other.exec('BEGIN IMMEDIATE');
    const start = Date.now();
    const r = await raw(port, 'GET', '/api/v1/info', { authorization: `Bearer ${token}` });
    await sleep(20);
    expect(r.status).toBe(200);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(db.select().from(apiTokens).get()!.lastUsed).toBeNull();
    other.exec('COMMIT');
    tokens.flushUsage();
    expect(db.select().from(apiTokens).get()!.lastUsed).toBe(T0);
    // `busy_timeout` der Verbindung ist danach wieder wie vorher
    expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(5000);
  });
});

describe('RCP-0051 Nacharbeit 7: Token-Kommandozeile', () => {
  const run = (dir: string, uid?: number) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = tokenCommand(
      ['list'],
      { RC_DATA_DIR: dir },
      (l) => out.push(l),
      (l) => err.push(l),
      uid,
    );
    return { code, out, err: err.join('\n') };
  };

  it('als root ohne Datenordner: verweigert, legt nichts an', () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-')), 'fehlt');
    const r = run(dir, 0);
    expect(r.code).toBe(2);
    expect(r.err).toContain('als root wird er nicht angelegt');
    expect(r.err).toContain('sudo -u rust-companion');
    expect(existsSync(dir)).toBe(false);
  });

  it('fremder Besitzer: Hinweis auf sudo -u, ohne vorher die Rechte zu ändern', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0051-'));
    chmodSync(dir, 0o755);
    const r = run(dir, (process.getuid?.() ?? 1000) + 1);
    expect(r.code).toBe(2);
    expect(r.err).toContain('gehört einem anderen Benutzer');
    expect(r.err).toContain('sudo -u rust-companion');
    expect(statSync(dir).mode & 0o777).toBe(0o755);
    expect(existsSync(path.join(dir, 'rust-companion.sqlite'))).toBe(false);
  });

  it('kaputte oder gesperrte Datenbank: kurze Meldung, Exit 1, kein Stacktrace', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0051-'));
    writeFileSync(path.join(dir, 'rust-companion.sqlite'), 'das ist keine Datenbank '.repeat(100));
    const r = run(dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^Datenbank nicht nutzbar \(SQLITE_NOTADB\); später erneut versuchen$/);
    expect(r.err).not.toMatch(/\n\s+at /);
  });

  it('eigener, fehlender Datenordner wird wie bisher angelegt (0700)', () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-')), 'neu');
    mkdirSync(path.dirname(dir), { recursive: true });
    expect(run(dir).code).toBe(0);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
