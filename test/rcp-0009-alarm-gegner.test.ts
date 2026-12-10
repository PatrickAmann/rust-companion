// RCP-0009-alarm: Verhaltenstests für Raid-Alarm mit getrackten Gegnern (Fake-Battlemetrics, steuerbare Uhr, echte SQLite,
// Fakes für Chat, Rust+-Auth, Push und Relay wie in rcp-0005-alarm.test.ts und rcp-0008-bm.test.ts)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAlarms } from '../packages/core/src/alarms.js';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts } from '../packages/core/src/db/schema.js';
import { BattlemetricsError } from '../packages/core/src/battlemetrics/ports.js';
import type {
  Battlemetrics,
  BmOnlinePlayer,
  BmPlayerStatus,
  BmServer,
} from '../packages/core/src/battlemetrics/ports.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const ALARM = 20;
const EV = 30;
const BMID = '32425690';
const BMNAME = 'RustForNoobs';

const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const MOD = 'mo:04';
const USER = 'us:05';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503, [MOD]: 504, [USER]: 505 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');

interface HistoryEntry {
  id: string;
  at: number;
  title: string;
  message: string;
  body: Record<string, unknown>;
}
interface Member {
  steamId: string;
  name: string;
  isOnline?: boolean;
}

class FakeChat {
  sent: { id: number; channelId: number; content: string }[] = [];
  edits: { messageId: number; content: string }[] = [];
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: ALARM, name: 'rust-alarme', kind: 'text' },
    { id: EV, name: 'rust-events', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
    [MOD]: 'moderator',
    [USER]: 'user',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1000;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    const id = this.id++;
    this.sent.push({ id, channelId, content });
    return id;
  }
  async edit(messageId: number, content: string) {
    this.edits.push({ messageId, content });
    const m = this.sent.find((s) => s.id === messageId);
    if (m) m.content = content;
  }
  async openDm(fp: string) {
    return DM[fp] ?? 599;
  }
  memberName(fp: string) {
    return this.names[fp];
  }
  memberRole(fp: string) {
    return this.roles[fp];
  }
  channels() {
    return this.channelList;
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus() {}
  say(content: string, author = ALICE, dm = false, channelId = CH) {
    const ch = dm ? DM[author]! : channelId;
    for (const cb of this.msgCbs) cb({ channelId: ch, messageId: this.id++, author, content, dm } as ChatMessage);
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId).map((s) => s.content);
  }
}

class FakeAuth {
  histories = new Map<string, HistoryEntry[]>();
  loginUrl() {
    return 'https://example.invalid/login';
  }
  async exchange(input: string) {
    for (const fp of [ALICE, BOB]) {
      if (input.includes(CODE[fp]!)) return { steamId: STEAM[fp]!, token: TOKEN[fp]!, expiresAt: EXPIRES };
    }
    throw new RustPlusError('CODE_INVALID', 'invalid');
  }
  async steamName(steamId: string) {
    return steamId === STEAM[ALICE] ? 'SteamAlice' : 'SteamBob';
  }
  async history(token: string) {
    return this.histories.get(token) ?? [];
  }
}

class FakePush {
  listening: { creds: { marker: string }; onPush: (p: PushNotification) => void; stopped: number }[] = [];
  private n = 0;
  async register(token: string) {
    return { marker: `PUSHCRED-${++this.n}-${token}` };
  }
  async unregister() {}
  async listen(creds: unknown, _o: unknown, onPush: (p: PushNotification) => void) {
    const l = { creds: creds as { marker: string }, onPush, stopped: 0 };
    this.listening.push(l);
    return {
      stop: async () => {
        l.stopped++;
      },
    };
  }
  fire(fp: string, channel: string, body: Record<string, unknown>, title = 't', message = 'm') {
    const l = [...this.listening].reverse().find((x) => x.stopped === 0 && x.creds.marker.endsWith(TOKEN[fp]!));
    if (!l) throw new Error(`kein Listener für ${fp}`);
    l.onPush({ id: `pid-${Math.random()}`, channel, title, message, body });
  }
}

interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

/** teams: Mitglieder, 'silent' (keine Antwort) oder 'error' (Fehlerantwort) je Relay-ID */
class FakeRelay {
  conns: Conn[] = [];
  teams: Record<string, Member[] | 'silent' | 'error'> = {};
  info: Record<string, unknown> = { name: 'RustForNoobs', players: 12, maxPlayers: 100, queuedPlayers: 0 };
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) return { seq: 1, info: this.info };
        if ('getTeamInfo' in body) {
          const t = this.teams[opts.serverId] ?? 'silent';
          if (t === 'silent') return new Promise<never>(() => {});
          if (t === 'error') throw new RustPlusError('UNAVAILABLE', 'kaputt');
          return { seq: 2, teamInfo: { members: t } };
        }
        throw new RustPlusError('UNAVAILABLE', 'unsupported');
      },
      close: () => {
        c.closed++;
      },
    };
  }
  open() {
    return this.conns.filter((c) => c.closed === 0);
  }
  teamRequests(serverId: string) {
    return this.conns
      .filter((c) => c.opts.serverId === serverId)
      .flatMap((c) => c.requests.filter((r) => 'getTeamInfo' in r));
  }
}

/** Fake-Battlemetrics: Welt je BM-Server-ID, steuerbare Fehler, Aufrufprotokoll */
class FakeBm implements Battlemetrics {
  searchResults: BmServer[] = [];
  searchCalls: string[] = [];
  serverCalls: string[] = [];
  playerCalls: string[] = [];
  worlds: Record<string, { server: BmServer; players: BmOnlinePlayer[] }> = {};
  statuses: Record<string, BmPlayerStatus> = {};
  fail: BattlemetricsError | null = null;
  async searchServers(name: string) {
    this.searchCalls.push(name);
    return this.searchResults;
  }
  async server(id: string) {
    this.serverCalls.push(id);
    if (this.fail) throw this.fail;
    const w = this.worlds[id];
    if (!w) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return structuredClone(w);
  }
  async player(id: string, _serverId: string) {
    this.playerCalls.push(id);
    const s = this.statuses[id];
    if (!s) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return s;
  }
  world(id = BMID, name = BMNAME) {
    return (this.worlds[id] ??= { server: { id, name, players: 0, maxPlayers: 200 }, players: [] });
  }
  setPlayers(players: BmOnlinePlayer[], id = BMID) {
    const w = this.world(id);
    w.players = players;
    w.server.players = players.length;
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
/** Spieler-Token je Account unterschiedlich */
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});
const TEAM_ALL: Member[] = [
  { steamId: STEAM[ALICE]!, name: 'SteamAlice', isOnline: true },
  { steamId: STEAM[BOB]!, name: 'SteamBob' }, // isOnline fehlt = offline
];

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0009-')), 'rc.sqlite');
}

type BmApp = ReturnType<typeof createApp> & { bmPoll(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  auth?: FakeAuth;
  noBm?: boolean;
  bm?: FakeBm;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? newDbFile();
  const auth = o.auth ?? new FakeAuth();
  const chat = new FakeChat();
  const push = new FakePush();
  const relay = new FakeRelay();
  relay.teams['relay-1'] = TEAM_ALL;
  relay.teams['relay-2'] = TEAM_ALL;
  const bm = o.bm ?? new FakeBm();
  const logs: string[] = [];
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (l: string) => logs.push(l),
    db: openDb(file),
    auth,
    push,
    relay,
    ...(o.noBm ? {} : { bm }),
  } as never) as BmApp;
  await app.start();
  return { chat, auth, push, relay, bm, app, time, file, logs };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  const before = env.chat.to(DM[fp]!).length;
  env.chat.say(CODE[fp]!, fp, true);
  await vi.waitFor(() => expect(env.chat.to(DM[fp]!).length).toBeGreaterThan(before));
  await settle();
}

/** Alice und Bob gekoppelt, Server 1 (ggf. weitere danach) gepaart; Server 1 aktiv und verbunden. */
async function pairing(env: Env, servers = [SRV1]) {
  await link(env, ALICE);
  env.time.t += SEC;
  await link(env, BOB);
  env.time.t += SEC;
  for (const s of servers) {
    for (const fp of [ALICE, BOB]) {
      env.push.fire(fp, 'pairing', srvFor(fp, s));
      await settle();
    }
  }
  await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0));
  await settle();
}

async function cmd(env: Env, text: string, author = ALICE, channel = CH) {
  const before = env.chat.to(channel).length;
  env.chat.say(text, author, false, channel);
  await vi.waitFor(() => expect(env.chat.to(channel).length).toBeGreaterThan(before));
  await settle();
  return env.chat.to(channel).slice(before).join('\n');
}

/** `!rust track <ref>`; die Antwort muss „getrackt“ melden (Vorbedingung der Tests) */
async function track(env: Env, ref: string) {
  const r = await cmd(env, `!rust track ${ref}`);
  expect(r).toContain('getrackt');
  expect(r).not.toContain('nicht gefunden');
  expect(r).not.toContain('mehrdeutig');
}

const pl = (env: Env, id: string, name: string, minutesAgo: number | null): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: minutesAgo === null ? null : env.time.t - minutesAgo * MIN,
});

/** Pairing, Zuordnung durch exakten Namenstreffer, erster Abruf bei T0+2 s (pairing stellt die Uhr 2 s vor; Cleo ohne bekannten Sitzungsbeginn) */
async function ready(env: Env) {
  await pairing(env);
  env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 4, maxPlayers: 200 }];
  env.bm.setPlayers([
    pl(env, '1001', 'Anna', 90),
    pl(env, '1002', 'Bernd', 30),
    pl(env, '1003', 'Cleo', null),
    pl(env, '1004', 'Anton', 10),
  ]);
  await env.app.bmPoll();
  await settle();
}

/** Uhr auf `minutes` nach T0, Welt setzen (Minuten vor der neuen Uhrzeit), abrufen */
async function world(env: Env, minutes: number, players: [string, string, number | null][]) {
  env.time.t = T0 + minutes * MIN;
  env.bm.setPlayers(players.map(([id, name, ago]) => pl(env, id, name, ago)));
  await env.app.bmPoll();
  await settle();
}

function offlinePlayer(env: Env, id: string, name: string, minutesAgo: number | null = 120) {
  env.bm.statuses[id] = {
    id,
    name,
    online: false,
    lastSeen: minutesAgo === null ? null : env.time.t - minutesAgo * MIN,
  };
}

const ALARM_TEXT = 'Your base is under attack!';
function alarm(env: Env, fp: string, o: { id?: string; name?: string } = {}) {
  env.push.fire(
    fp,
    'alarm',
    { type: 'alarm', id: o.id ?? 'relay-1', name: o.name ?? 'RustForNoobs' },
    'Alarm',
    ALARM_TEXT,
  );
}
const lines = (s: string) => s.split('\n');
const lineWith = (s: string, prefix: string) => lines(s).find((l) => l.startsWith(prefix));
const GEGNER = 'Getrackte Gegner online:';
const ZULETZT = 'Zuletzt eingeloggt:';
const BMLINE = 'Battlemetrics:';

async function waitMsgs(env: Env, ch: number, n: number) {
  await vi.waitFor(() => expect(env.chat.to(ch).length).toBeGreaterThanOrEqual(n));
  await settle();
}

/** Alarm-Nachricht Nr. `n` (1-basiert) im Kanal alarme nach einem Alarm-Push von Alice */
async function raid(env: Env, n = 1) {
  alarm(env, ALICE);
  await waitMsgs(env, ALARM, n);
  return env.chat.to(ALARM)[n - 1]!;
}

const noEnemyLines = (msg: string) => {
  expect(msg).not.toContain('Getrackte Gegner');
  expect(msg).not.toContain('Zuletzt eingeloggt');
  expect(msg).not.toContain('Battlemetrics');
};
const afterOnline = (msg: string) => {
  const l = lines(msg);
  return l[l.findIndex((x) => x.startsWith('Online im Spiel:')) + 1];
};

describe('RCP-0009-alarm Gegnerzeile', () => {
  it('[AK Zeile] mehrere Gruppen: Reihenfolge wie tracked, „x von y“, Spieler absteigend nach Dauer, „mind.“', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin', 120);
    await track(env, 'Bernd Farm'); // Farm zuerst angelegt
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    await track(env, 'Cleo Farm');
    await track(env, '100005 Raid'); // offline: zählt nur in y
    await world(env, 20, [
      ['1001', 'Anna', 110],
      ['1004', 'Anton', 40],
      ['1002', 'Bernd', 50],
      ['1003', 'Cleo', null], // zuerst gesehen bei T0+2 s (pairing stellt die Uhr 2 s vor): 19 min 58 s -> mind. 19 min
    ]);
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toBe(
      `${GEGNER} Farm 2 von 2: Bernd (50 min), Cleo (mind. 19 min); Raid 2 von 3: Anna (1 h 50 min), Anton (40 min)`,
    );
    expect(afterOnline(msg)).toBe(lineWith(msg, GEGNER));
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });

  it('[AK Zeile] Spieler innerhalb einer Gruppe nach Dauer absteigend, nicht nach Anlegen', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anton Raid');
    await track(env, 'Anna Raid');
    await track(env, 'Bernd Raid');
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toBe(`${GEGNER} Raid 3 von 3: Anna (1 h 30 min), Bernd (30 min), Anton (10 min)`);
  });

  it('[AK Zeile] Gruppe ohne Online-Spieler erscheint nicht', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin', 120);
    await track(env, '100005 Leer');
    await track(env, 'Anna Raid');
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toBe(`${GEGNER} Raid 1 von 1: Anna (1 h 30 min)`);
  });

  it('[AK Zeile] Tracker vorhanden, aber niemand online: „Getrackte Gegner online: keine“', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    await world(env, 1, [['1002', 'Bernd', 31]]);
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toBe(`${GEGNER} keine`);
    expect(msg).not.toContain(ZULETZT);
  });

  it('[AK Zeile] ohne Tracker: „Getrackte Gegner online: keine“ (BM eingerichtet, Daten aktuell)', async () => {
    const env = await boot();
    await ready(env);
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toBe(`${GEGNER} keine`);
    expect(msg).not.toContain(ZULETZT);
    expect(afterOnline(msg)).toBe(`${GEGNER} keine`);
  });

  it('[AK Zeile] nicht getrackte Online-Spieler (Nicht-Ziel) stehen nicht im Alarm', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    const msg = await raid(env);
    expect(msg).not.toContain('Bernd');
    expect(msg).not.toContain('Cleo');
    expect(msg).not.toContain('Anton');
  });

  it('[AK Zeile] der Alarm löst keine neuen BM-Abfragen aus (Nicht-Ziel)', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    const calls = [env.bm.serverCalls.length, env.bm.playerCalls.length, env.bm.searchCalls.length];
    await raid(env);
    expect([env.bm.serverCalls.length, env.bm.playerCalls.length, env.bm.searchCalls.length]).toEqual(calls);
  });
});

describe('RCP-0009-alarm Zuletzt eingeloggt', () => {
  /** Zuordnung und erster Abruf mit sechs Spielern (alle online) */
  async function prepare(env: Env) {
    await pairing(env);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 6, maxPlayers: 200 }];
    env.bm.setPlayers([
      pl(env, '1001', 'Anna', 90),
      pl(env, '1002', 'Bernd', 30),
      pl(env, '1003', 'Cleo', null),
      pl(env, '1004', 'Anton', 10),
      pl(env, '1005', 'Dora', 5),
      pl(env, '1006', 'Fred', 31),
    ]);
    await env.app.bmPoll();
    await settle();
  }

  it('[AK Zuletzt] innerhalb 30 min (inkl. Grenze), neueste zuerst, jeder Spieler einmal; Cleo (unbekannt) und Fred (31 min) fehlen', async () => {
    const env = await boot();
    await prepare(env);
    for (const [n, g] of [
      ['Anna', 'Raid'],
      ['Bernd', 'Raid'],
      ['Anton', 'Raid'],
      ['Anton', 'Farm'],
      ['Cleo', 'Farm'],
      ['Dora', 'Farm'],
      ['Fred', 'Farm'],
    ]) {
      await track(env, `${n} ${g}`);
    }
    await world(env, 20, [
      ['1001', 'Anna', 90],
      ['1002', 'Bernd', 30],
      ['1004', 'Anton', 10],
      ['1003', 'Cleo', null],
      ['1005', 'Dora', 5],
      ['1006', 'Fred', 31],
    ]);
    const msg = await raid(env);
    // Alarm 10:20Z: Dora 10:15Z = 11:15, Anton 10:10Z = 11:10, Bernd 09:50Z = 10:50 (Berlin)
    expect(lineWith(msg, ZULETZT)).toBe(`${ZULETZT} Dora 11:15, Anton 11:10, Bernd 10:50`);
    expect(lines(msg)[lines(msg).findIndex((x) => x.startsWith(GEGNER)) + 1]).toBe(lineWith(msg, ZULETZT));
    expect(lineWith(msg, GEGNER)).toContain('Anton (10 min)');
    expect(lineWith(msg, GEGNER)).toContain('Cleo (mind.');
  });

  it('[AK Zuletzt] niemand innerhalb von 30 min oder nur unbekannter Beginn: Zeile entfällt', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    await track(env, 'Cleo Raid');
    await world(env, 5, [
      ['1001', 'Anna', 90],
      ['1003', 'Cleo', null],
    ]);
    const msg = await raid(env);
    expect(lineWith(msg, GEGNER)).toContain('Anna');
    expect(msg).not.toContain(ZULETZT);
  });

  it('[AK Zuletzt] Bezugspunkt ist der Zeitpunkt des Alarms', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anton Raid');
    await world(env, 0, [['1004', 'Anton', 10]]); // Beginn 09:50Z
    env.time.t = T0 + 4 * MIN; // Alarm 4 min später, Daten noch frisch: 14 min her
    const msg = await raid(env);
    expect(lineWith(msg, ZULETZT)).toBe(`${ZULETZT} Anton 10:50`);
  });
});

describe('RCP-0009-alarm Ergänzung', () => {
  it('[AK Ergänzung] erneute Auslösung: Gegner-Angaben werden aktualisiert, übrige Zeilen bleiben', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Dora', null);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    await track(env, '100005 Raid');
    await world(env, 20, [
      ['1001', 'Anna', 110],
      ['1004', 'Anton', 10],
    ]);
    const first = await raid(env);
    expect(lineWith(first, GEGNER)).toContain('Anton (10 min)');
    expect(lineWith(first, ZULETZT)).toBe(`${ZULETZT} Anton 11:10`);
    const stable = lines(first).filter((l) => !l.startsWith(GEGNER) && !l.startsWith(ZULETZT));
    // 90 s später: Anton weg, Dora (Tracker 100005) seit 20 s online
    env.time.t = T0 + 20 * MIN + 90 * SEC;
    env.bm.setPlayers([
      { id: '1001', name: 'Anna', sessionStart: T0 - 90 * MIN },
      { id: '100005', name: 'Dora', sessionStart: env.time.t - 20 * SEC },
    ]);
    await env.app.bmPoll();
    await settle();
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const content = env.chat.edits[0]!.content;
    expect(lineWith(content, 'Ausgelöst:')).toBe('Ausgelöst: 2×, zuletzt 11:21');
    expect(lineWith(content, GEGNER)).toContain('Dora (0 min)');
    expect(lineWith(content, GEGNER)).not.toContain('Anton');
    // Dora seit 10:21:10Z -> 11:21 Berlin
    expect(lineWith(content, ZULETZT)).toBe(`${ZULETZT} Dora 11:21`);
    for (const l of stable) expect(lines(content)).toContain(l);
  });

  it('[AK Ergänzung] Gegnerzeile steht auch in der ergänzten Nachricht genau einmal', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    await raid(env);
    env.time.t += 90 * SEC;
    await env.app.bmPoll();
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    const content = env.chat.edits[0]!.content;
    expect(lines(content).filter((l) => l.startsWith(GEGNER))).toHaveLength(1);
  });
});

describe('RCP-0009-alarm veraltet, ohne Zuordnung, anderer Server, ohne Modul', () => {
  it('[AK veraltet] letzter Abruf älter als 5 min: „Battlemetrics: keine aktuellen Daten“ statt Gegnerzeile, Alarm geht raus', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    env.time.t += 6 * MIN;
    const msg = await raid(env);
    expect(lineWith(msg, BMLINE)).toBe('Battlemetrics: keine aktuellen Daten');
    expect(msg).not.toContain(GEGNER);
    expect(msg).not.toContain(ZULETZT);
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lineWith(msg, 'Online im Spiel:')).toBeDefined();
  });

  it('[AK veraltet] 4 min nach dem Abruf sind die Daten noch aktuell', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 4 * MIN;
    const msg = await raid(env);
    expect(msg).toContain(GEGNER);
    expect(msg).not.toContain('keine aktuellen Daten');
  });

  it('[AK veraltet] BM zugeordnet, aber noch kein Abruf (nach Neustart): „Battlemetrics: keine aktuellen Daten“', async () => {
    const first = await boot();
    await ready(first);
    await first.app.stop();
    const env = await boot({ file: first.file, auth: first.auth, bm: first.bm });
    await settle();
    const msg = await raid(env);
    expect(lineWith(msg, BMLINE)).toBe('Battlemetrics: keine aktuellen Daten');
    expect(msg).not.toContain(GEGNER);
  });

  it('[AK veraltet] Abruf schlägt fehl, letzter Erfolg > 5 min her: keine aktuellen Daten, Alarm nicht verhindert', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 6 * MIN;
    env.bm.fail = new BattlemetricsError('UNAVAILABLE', 'weg');
    await env.app.bmPoll();
    const msg = await raid(env);
    expect(lineWith(msg, BMLINE)).toBe('Battlemetrics: keine aktuellen Daten');
  });

  it('[AK ohne Zuordnung] BM eingerichtet, Server ohne BM-Zuordnung: keine Gegnerzeile, Alarm geht raus', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [];
    await env.app.bmPoll();
    const msg = await raid(env);
    noEnemyLines(msg);
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });

  it('[AK anderer Server] Alarm eines nicht aktiven Servers: keine Gegner-Zeilen; aktiver Server hat sie', async () => {
    const env = await boot();
    await pairing(env, [SRV1, SRV2]);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 4, maxPlayers: 200 }];
    env.bm.setPlayers([pl(env, '1001', 'Anna', 90)]);
    await env.app.bmPoll();
    await settle();
    await track(env, 'Anna Raid');
    alarm(env, ALICE, { id: 'relay-2', name: 'Zweiter Server' });
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf Zweiter Server');
    noEnemyLines(msg);
    env.time.t += 30 * SEC;
    alarm(env, ALICE, { id: 'relay-1' });
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.to(ALARM)[1]).toContain(`${GEGNER} Raid 1 von 1: Anna`);
  });

  it('[AK ohne Modul] ohne BM-Modul: keine Gegner- und keine Battlemetrics-Zeile, Alarm unverändert (Absicherung, auf main grün)', async () => {
    const env = await boot({ noBm: true });
    await pairing(env);
    const msg = await raid(env);
    noEnemyLines(msg);
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lines(msg)[1]).toBe(`${ALARM_TEXT} (11:00)`);
    expect(lineWith(msg, 'Online im Spiel:')).toBe('Online im Spiel: SteamAlice');
  });
});

describe('RCP-0009-alarm Test-Alarm', () => {
  const say = (env: Env, author: string, channelId = CH) => env.chat.say('!rust alarm test', author, false, channelId);

  it('[AK Test-Alarm] enthält die Gegnerzeilen direkt nach „Online im Spiel“ mit Bezug auf jetzt', async () => {
    const env = await boot();
    await ready(env);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    await world(env, 5, [
      ['1001', 'Anna', 90],
      ['1004', 'Anton', 10],
    ]);
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('TEST – Raid-Alarm: Test auf RustForNoobs');
    expect(lineWith(msg, GEGNER)).toBe(`${GEGNER} Raid 2 von 2: Anna (1 h 30 min), Anton (10 min)`);
    // jetzt = 10:05Z, Anton seit 09:55Z = 10:55 Berlin
    expect(lineWith(msg, ZULETZT)).toBe(`${ZULETZT} Anton 10:55`);
    expect(afterOnline(msg)).toBe(lineWith(msg, GEGNER));
  });

  it('[AK Test-Alarm] veraltete Daten: „Battlemetrics: keine aktuellen Daten“', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 6 * MIN;
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 1);
    expect(lineWith(env.chat.to(ALARM)[0]!, BMLINE)).toBe('Battlemetrics: keine aktuellen Daten');
  });

  it('[AK Test-Alarm] ohne BM-Modul keine Zeile (Absicherung, auf main grün)', async () => {
    const env = await boot({ noBm: true });
    await pairing(env);
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 1);
    noEnemyLines(env.chat.to(ALARM)[0]!);
  });
});

describe('RCP-0009-alarm verpasste Alarme', () => {
  it('[AK verpasst] Meldung verpasster Alarme bleibt ohne Gegner-Angaben (Absicherung, auf main grün)', async () => {
    const auth = new FakeAuth();
    const first = await boot({ auth });
    await ready(first);
    await track(first, 'Anna Raid');
    first.time.t = T0 + 3 * MIN;
    await first.app.stop();
    auth.histories.set(TOKEN[ALICE]!, [
      {
        id: 'h-1',
        at: T0 + 5 * MIN,
        title: 'Alarm',
        message: ALARM_TEXT,
        body: { type: 'alarm', id: SRV1.id, name: SRV1.name },
      },
    ]);
    const env = await boot({ file: first.file, auth, bm: first.bm, t: T0 + 3 * MIN + 10 * SEC });
    await settle();
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Verpasste Alarme (Bot lief nicht):');
    expect(lines(msg)).toHaveLength(2);
    noEnemyLines(msg);
  });
});

describe('RCP-0009-alarm Neutralisierung', () => {
  it('[AK Neutralisierung] <@ in Spieler- und Gruppennamen erzeugt keine Erwähnung in den Gegnerzeilen', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 1, maxPlayers: 200 }];
    env.bm.setPlayers([pl(env, '3001', 'Evil <@123456> \u0007rot', 10)]);
    await env.app.bmPoll();
    await settle();
    await track(env, 'Evil "Gruppe <@999>"');
    const msg = await raid(env);
    const enemy = [lineWith(msg, GEGNER), lineWith(msg, ZULETZT)].join('\n');
    expect(lineWith(msg, GEGNER)).toContain('Evil');
    expect(lineWith(msg, ZULETZT)).toContain('Evil');
    expect(enemy).not.toContain('<@');
    expect(enemy).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(lineWith(msg, 'Team:')).toContain(`<@${ALICE}>`);
  });
});

describe('RCP-0009-alarm enemies über createAlarms', () => {
  // Einziger Weg für „enemies wirft“: createAlarms direkt. Einzige Attrappe ist ServerLink (nur `team`);
  // Datenbank echt, Chat Fake wie sonst.
  function direct(enemies: (relayId: string, at: number, hhmm: (ms: number) => string) => string[]) {
    const clock = { t: T0 };
    const chat = new FakeChat();
    const logs: [string, string][] = [];
    const db = openDb(newDbFile());
    const alarms = createAlarms({
      db,
      chat,
      servers: { team: async () => undefined } as never,
      channelFor: () => ALARM,
      now: () => clock.t,
      log: (area: string, text: string) => logs.push([area, text]),
      timeZone: 'Europe/Berlin',
      enemies,
    } as never);
    return { chat, logs, alarms, db, clock };
  }

  it('[AK enemies wirft] Fehler wird unter „alarm“ protokolliert, der Alarm geht ohne die Zeilen raus', async () => {
    const { chat, logs, alarms } = direct(() => {
      throw new Error('kaputt-xyz');
    });
    const r = await alarms.test('relay-1', 'RustForNoobs');
    expect(r.delivered).toBeGreaterThanOrEqual(1);
    expect(chat.to(ALARM)).toHaveLength(1);
    expect(lines(chat.to(ALARM)[0]!)[0]).toBe('TEST – Raid-Alarm: Test auf RustForNoobs');
    expect(lineWith(chat.to(ALARM)[0]!, 'Online im Spiel:')).toBeDefined();
    expect(chat.to(ALARM)[0]).not.toContain('kaputt-xyz');
    expect(logs.some(([area, text]) => area === 'alarm' && text.includes('kaputt-xyz'))).toBe(true);
  });

  it('[AK enemies wirft] auch bei Raid-Alarm-Push und Ergänzung: Nachrichten ohne Gegner-Zeilen, Fehler unter „alarm“', async () => {
    const { chat, logs, alarms, db, clock } = direct(() => {
      throw new Error('kaputt-push');
    });
    db.insert(accounts)
      .values({
        fingerprint: ALICE,
        steamId: '76561190000000001',
        steamName: 'Alice',
        token: 'tok',
        expiresAt: T0 + 365 * 24 * 60 * MIN,
        push: {},
        status: 'active',
        linkedAt: 1,
      })
      .run();
    const account = db.select().from(accounts).get()!;
    const push = {
      id: 'pid-1',
      channel: 'alarm',
      title: 'Alarm',
      message: ALARM_TEXT,
      body: { type: 'alarm', id: 'relay-1', name: 'RustForNoobs' },
    };
    alarms.onPush(account, push as never);
    await vi.waitFor(() => expect(chat.to(ALARM)).toHaveLength(1));
    const first = chat.to(ALARM)[0]!;
    expect(lines(first)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lineWith(first, 'Online im Spiel:')).toBeDefined();
    noEnemyLines(first);
    expect(first).not.toContain('kaputt-push');
    expect(logs.some(([area, text]) => area === 'alarm' && text.includes('kaputt-push'))).toBe(true);

    clock.t = T0 + 61_000; // > 60 s: Ergänzung statt Duplikat
    alarms.onPush(account, { ...push, id: 'pid-2' } as never);
    await vi.waitFor(() => expect(chat.edits.length).toBeGreaterThan(0));
    const edited = chat.edits.at(-1)!.content;
    expect(edited).toContain('Ausgelöst: 2×');
    noEnemyLines(edited);
    expect(edited).not.toContain('kaputt-push');
    expect(chat.to(ALARM)).toHaveLength(1);
  });

  it('[AK Schnittstelle] enemies bekommt Relay-ID, Zeitpunkt und hhmm (Alarm-Zeitzone); Zeilen stehen nach „Online im Spiel“', async () => {
    const calls: [string, number, string][] = [];
    const { chat, alarms } = direct((relayId, at, hhmm) => {
      calls.push([relayId, at, hhmm(T0)]);
      return ['Zeile-Eins', 'Zeile-Zwei'];
    });
    await alarms.test('relay-1', 'RustForNoobs');
    expect(calls).toEqual([['relay-1', T0, '11:00']]);
    const l = lines(chat.to(ALARM)[0]!);
    const i = l.findIndex((x) => x.startsWith('Online im Spiel:'));
    expect(l.slice(i + 1, i + 3)).toEqual(['Zeile-Eins', 'Zeile-Zwei']);
  });
});
