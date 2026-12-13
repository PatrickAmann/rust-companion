// RCP-0011-info: Verhaltenstests für die Info-Karte „Server“ (Fake-Relay mit getInfo/getTime, Fake-A2s, Fake-Battlemetrics,
// Fake-Chat mit und ohne `cards`, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0010-karten und rcp-0008-bm).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { mapAsApp } from './helpers/tracker.js';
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
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const INFO = 40;
const INFO2 = 41;
const BMID = '32425690';
const BMNAME = 'RustForNoobs';
const BM_IP = '168.100.161.54';
const BM_QPORT = 28020;
const WIPE = Date.parse('2026-12-03T17:30:00Z') / 1000; // 03.12. 18:30 Berlin, 88 h 30 min vor T0

const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');

interface Member {
  steamId: string;
  name: string;
  isOnline?: boolean;
}
interface CardField {
  name: string;
  value: string;
  wide?: true;
}
interface Card {
  title: string;
  text?: string;
  fields?: CardField[];
  footer?: string;
  timestamp?: number;
  tone?: string;
}
interface Extra {
  cards?: Card[];
  alarm?: boolean;
}
interface Sent {
  id: number;
  channelId: number;
  content: string;
  extra?: Extra;
}
interface Edit {
  messageId: number;
  content: string;
  extra?: Extra;
}

class FakeChat {
  sent: Sent[] = [];
  edits: Edit[] = [];
  capabilities?: () => ReadonlySet<string>;
  /** Nachrichten-IDs, die „gelöscht“ sind: Bearbeiten wirft */
  deleted = new Set<number>();
  /** Nachrichten-IDs mit beliebigem Piscord-Fehlercode beim Bearbeiten */
  editErrors = new Map<number, string>();
  sendDelay = 0;
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: INFO, name: 'rust-info', kind: 'text' },
    { id: INFO2, name: 'anderer-kanal', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1000;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string, extra?: Extra) {
    if (this.sendDelay) await sleep(this.sendDelay);
    const id = this.id++;
    // Die Karte „Team“ (RCP-0012) liegt im selben Kanal, ist hier aber nicht Gegenstand
    if (extra?.cards?.[0]?.title?.startsWith('Team') || content.startsWith('Team')) {
      return id;
    }
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    return id;
  }
  async edit(messageId: number, content: string, extra?: Extra) {
    if (extra?.cards?.[0]?.title?.startsWith('Team') || content.startsWith('Team')) return;
    const code = this.editErrors.get(messageId);
    if (code) throw Object.assign(new Error(code), { code });
    if (this.deleted.has(messageId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.edits.push({ messageId, content, ...(extra ? { extra } : {}) });
    const m = this.sent.find((s) => s.id === messageId);
    if (m) {
      m.content = content;
      if (extra?.cards) m.extra = { ...m.extra, cards: extra.cards };
    }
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
  msgs(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId);
  }
}

class FakeAuth {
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
  async history() {
    return [];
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
  fire(fp: string, channel: string, body: Record<string, unknown>) {
    const l = [...this.listening].reverse().find((x) => x.stopped === 0 && x.creds.marker.endsWith(TOKEN[fp]!));
    if (!l) throw new Error(`kein Listener für ${fp}`);
    l.onPush({ id: `pid-${Math.random()}`, channel, title: 't', message: 'm', body });
  }
}

interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const INFO_DEFAULT = {
  name: 'RustForNoobs',
  map: 'Procedural Map',
  mapSize: 3500,
  wipeTime: WIPE,
  players: 12,
  maxPlayers: 100,
  queuedPlayers: 3,
  seed: 12345,
  salt: 99,
};
const TIME_DEFAULT = { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 };

class FakeRelay {
  conns: Conn[] = [];
  /** getInfo-Antwort je Relay-ID; ohne Eintrag `defaultInfo` */
  infos: Record<string, Record<string, unknown>> = {};
  defaultInfo: Record<string, unknown> = { ...INFO_DEFAULT };
  time: Record<string, unknown> = { ...TIME_DEFAULT };
  autoConnect = true;
  failInfo: Error | null = null;
  failTime: Error | null = null;
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body && this.failInfo) throw this.failInfo;
        if ('getTime' in body && this.failTime) throw this.failTime;
        if ('getInfo' in body) return { seq: 1, info: this.infos[opts.serverId] ?? this.defaultInfo };
        if ('getTime' in body) return { seq: 2, time: this.time };
        if ('getTeamInfo' in body) {
          const members: Member[] = [{ steamId: STEAM[ALICE]!, name: 'SteamAlice', isOnline: true }];
          return { seq: 3, teamInfo: { members } };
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
  count(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r).length;
  }
}

class FakeA2s {
  calls: [string, number][] = [];
  result: Record<string, string> = { fps: '105', fps_avg: '106', ent_cnt: '209000' };
  error: Error | null = null;
  async rules(host: string, port: number) {
    this.calls.push([host, port]);
    if (this.error) throw this.error;
    return this.result;
  }
}

class FakeBm implements Battlemetrics {
  serverCalls: string[] = [];
  searchResults: BmServer[] = [];
  worlds: Record<string, { server: BmServer; players: BmOnlinePlayer[] }> = {};
  async searchServers() {
    return this.searchResults;
  }
  async server(id: string) {
    this.serverCalls.push(id);
    const w = this.worlds[id];
    if (!w) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return structuredClone(w);
  }
  async player(id: string): Promise<BmPlayerStatus> {
    return { id, name: 'x', online: false, lastSeen: null };
  }
  setWorld() {
    this.worlds[BMID] = {
      server: { id: BMID, name: BMNAME, players: 0, maxPlayers: 200, ip: BM_IP, queryPort: BM_QPORT } as BmServer,
      players: [],
    };
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0011-')), 'rc.sqlite');
}

type InfoApp = ReturnType<typeof createApp> & { infoTick(): Promise<void>; bmPoll(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  caps?: string[];
  noInfoChannel?: boolean;
  a2s?: FakeA2s;
  bm?: FakeBm;
  logs?: string[];
  deleted?: number[];
  timeZone?: string;
  noAutoConnect?: boolean;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? newDbFile();
  const chat = new FakeChat();
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  for (const id of o.deleted ?? []) chat.deleted.add(id);
  if (o.noInfoChannel) chat.channelList = chat.channelList.filter((c) => c.id !== INFO);
  const push = new FakePush();
  const relay = new FakeRelay();
  if (o.noAutoConnect) relay.autoConnect = false;
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (line: string) => {
      o.logs?.push(line);
    },
    db: openDb(file),
    auth: new FakeAuth(),
    push,
    relay,
    ...(o.a2s ? { a2s: o.a2s } : {}),
    ...(o.bm ? { bm: o.bm } : {}),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  } as never) as InfoApp;
  await app.start();
  return { chat, push, relay, app, time, file, a2s: o.a2s, bm: o.bm };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  // RCP-0057: Kopplung über die Einrichtung des Kerns; `owner` steht für eine frühere Kopplung per `!rust link`
  const r = await env.app.setup.link(CODE[fp]!, { owner: fp });
  expect(r.code).toBe('linked');
  await settle();
}

/** RCP-0057: aktiven Server wählen wie früher `!rust server use <n>` (n = Nummer in `!rust server`) */
function useServer(env: Env, n: number) {
  const server = env.app.setup.servers()[n - 1];
  expect(server).toBeDefined();
  expect(env.app.setup.useServer(server!.id).code).toBe('active');
}

/** Alice und Bob gekoppelt, Server gepaart und verbunden. Die Uhr steht danach 2 s nach T0. */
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

/** wartet auf die erste Info-Nachricht im Kanal (vom Bot nach `connected`) */
async function firstInfo(env: Env, ch = INFO) {
  await vi.waitFor(() => expect(env.chat.msgs(ch).length).toBeGreaterThanOrEqual(1));
  await settle();
  return env.chat.msgs(ch)[0]!;
}

async function tick(env: Env) {
  await env.app.infoTick();
  await settle();
}

async function setupInfoHere(env: Env, channel: number) {
  env.chat.say('!rust setup info', ADMIN, false, channel);
  await settle();
}

/** Mit BM-Zuordnung zum aktiven Server und erstem Abruf (BM liefert ip/queryPort) */
async function bmAssigned(env: Env) {
  env.bm!.searchResults = [{ id: BMID, name: BMNAME, players: 0, maxPlayers: 200 }];
  env.bm!.setWorld();
  // RCP-0053: die Zuordnung setzt die App
  await mapAsApp(env.app, SRV1.id, BMID);
  await settle();
  await env.app.bmPoll();
  await settle();
}

const cardOf = (s: Sent | Edit): Card => {
  const cards = s.extra?.cards;
  expect(cards).toBeDefined();
  expect(cards).toHaveLength(1);
  return cards![0]!;
};
/** nur Info-Nachrichten (Karte „Server: …“ oder Text „Server: …“), ohne Befehlsantworten */
const infoMsgs = (env: Env, ch: number) =>
  env.chat
    .msgs(ch)
    .filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Server: ') || m.content.startsWith('Server: '));

const fieldMap = (c: Card) => Object.fromEntries((c.fields ?? []).map((f) => [f.name, f.value]));
const fieldNames = (c: Card) => (c.fields ?? []).map((f) => f.name);
const CARDS = ['cards'];

describe('RCP-0011-info Karte', () => {
  it('[AK Inhalt] nach connected eine Karte im Kanal info: Titel, Felder in Reihenfolge, Footer, Ton info', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const msg = await firstInfo(env);
    const card = cardOf(msg);
    expect(card.title).toBe('Server: RustForNoobs');
    expect(fieldNames(card)).toEqual(['Spieler', 'Wipe', 'Im Spiel', 'Karte']);
    expect(fieldMap(card)).toEqual({
      Spieler: '12/100 · Queue 3',
      Wipe: '03.12. 18:30 (vor 88 h 30 min)',
      'Im Spiel': '12:00 · Nacht in 15 min',
      Karte: '3500 · Seed 12345',
    });
    expect(card.footer).toBe('Aktualisiert 11:00');
    expect(card.tone).toBe('info');
    expect(env.chat.msgs(CH).filter((m) => m.extra?.cards)).toEqual([]);
  });

  it('[AK Inhalt] ohne Karten (capabilities ohne cards) derselbe Inhalt als Text', async () => {
    const env = await boot({ caps: ['alarms'] });
    await pairing(env);
    const msg = await firstInfo(env);
    expect(msg.extra?.cards).toBeUndefined();
    expect(msg.content.split('\n')).toEqual([
      'Server: RustForNoobs',
      'Spieler: 12/100 · Queue 3',
      'Wipe: 03.12. 18:30 (vor 88 h 30 min)',
      'Im Spiel: 12:00 · Nacht in 15 min',
      'Karte: 3500 · Seed 12345',
      'Aktualisiert 11:00',
    ]);
  });

  it('[AK Inhalt] ohne capabilities-Methode ebenfalls Text', async () => {
    const env = await boot();
    await pairing(env);
    const msg = await firstInfo(env);
    expect(msg.extra?.cards).toBeUndefined();
    expect(msg.content.split('\n')[0]).toBe('Server: RustForNoobs');
  });

  it('[AK Inhalt] Zeitzone der Alarme (AppOptions.timeZone) gilt für Footer und Wipe-Uhrzeit', async () => {
    const env = await boot({ caps: CARDS, timeZone: 'UTC' });
    await pairing(env);
    const card = cardOf(await firstInfo(env));
    expect(card.footer).toBe('Aktualisiert 10:00');
    expect(fieldMap(card)['Wipe']).toBe('03.12. 17:30 (vor 88 h 30 min)');
  });

  it('[AK Aktualisierung] der Tick holt getInfo und getTime über die bestehende Verbindung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstInfo(env);
    const before = { i: env.relay.count('getInfo'), t: env.relay.count('getTime') };
    await tick(env);
    expect(env.relay.count('getInfo')).toBe(before.i + 1);
    expect(env.relay.count('getTime')).toBe(before.t + 1);
  });
});

describe('RCP-0011-info Bearbeiten, Neustart, Kanal', () => {
  it('[AK Bearbeiten] weitere Ticks bearbeiten dieselbe Nachricht, es kommt keine neue', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    env.relay.defaultInfo = { ...INFO_DEFAULT, players: 55, queuedPlayers: 0 };
    env.time.t += 60 * SEC;
    await tick(env);
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(1);
    const last = env.chat.edits.at(-1)!;
    expect(last.messageId).toBe(first.id);
    const card = cardOf(last);
    expect(fieldMap(card)['Spieler']).toBe('55/100 · Queue 0');
    expect(card.footer).toBe('Aktualisiert 11:01');
  });

  it('[AK Neustart] nach Neustart wird dieselbe Nachricht bearbeitet, keine neue gesendet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(env2.chat.msgs(INFO)).toEqual([]);
    expect(env2.chat.sent).toEqual([]);
    expect(env2.chat.edits.length).toBeGreaterThanOrEqual(1);
    expect(env2.chat.edits.every((e) => e.messageId === first.id)).toBe(true);
  });

  it('[AK Neustart] gemerkte Nachricht fehlt (Bearbeiten wirft): neue Nachricht, danach wird diese bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, deleted: [first.id] });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(env2.chat.msgs(INFO)).toHaveLength(1);
    const fresh = env2.chat.msgs(INFO)[0]!;
    expect(fresh.id).not.toBe(first.id);
    expect(cardOf(fresh).title).toBe('Server: RustForNoobs');
    const edits = env2.chat.edits.length;
    await tick(env2);
    expect(env2.chat.msgs(INFO)).toHaveLength(1);
    expect(env2.chat.edits.length).toBe(edits + 1);
    expect(env2.chat.edits.at(-1)!.messageId).toBe(fresh.id);
  });

  it('[AK gelöschte Nachricht] Bearbeiten wirft im laufenden Betrieb: neue Nachricht, wird gemerkt und danach bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    env.chat.deleted.add(first.id);
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(2);
    const fresh = env.chat.msgs(INFO)[1]!;
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(2);
    expect(env.chat.edits.at(-1)!.messageId).toBe(fresh.id);
  });

  it('[AK Kanalwechsel] anderer Kanal der Rolle info: neue Nachricht dort, die alte wird nicht mehr bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    await setupInfoHere(env, INFO2);
    await tick(env);
    expect(infoMsgs(env, INFO2)).toHaveLength(1);
    expect(cardOf(infoMsgs(env, INFO2)[0]!).title).toBe('Server: RustForNoobs');
    const editsBefore = env.chat.edits.length;
    await tick(env);
    expect(infoMsgs(env, INFO2)).toHaveLength(1);
    expect(env.chat.edits.length).toBe(editsBefore + 1);
    expect(env.chat.edits.slice(editsBefore).every((e) => e.messageId !== first.id)).toBe(true);
    expect(infoMsgs(env, INFO)).toHaveLength(1);
  });

  it('[AK Kanalwechsel] Kanal vor dem Neustart gewechselt: nach Neustart neue Nachricht im neuen Kanal', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await setupInfoHere(env2, INFO2);
    await tick(env2);
    expect(infoMsgs(env2, INFO2)).toHaveLength(1);
  });
});

describe('RCP-0011-info ohne Kanal, ohne Server', () => {
  it('[AK kein Kanal info] kein Kanal info: keine Karte, kein Abruf', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    const before = { i: env.relay.count('getInfo'), t: env.relay.count('getTime') };
    await tick(env);
    expect(env.chat.sent.filter((s) => s.extra?.cards || s.content.startsWith('Server:'))).toEqual([]);
    expect(env.chat.edits).toEqual([]);
    expect(env.relay.count('getInfo')).toBe(before.i);
    expect(env.relay.count('getTime')).toBe(before.t);
  });

  it('[Schnittstelle Tick] ohne aktiven Server tut der Tick nichts', async () => {
    const env = await boot({ caps: CARDS });
    await tick(env);
    expect(env.chat.sent).toEqual([]);
    expect(env.chat.edits).toEqual([]);
    expect(env.relay.conns).toEqual([]);
  });
});

describe('RCP-0011-info ohne Verbindung', () => {
  it('[AK ohne Verbindung] Karte zeigt letzten Stand, Feld Rust+ mit dem Grund, Footer „Letzter Stand“, Ton warning', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(1);
    const card = cardOf(env.chat.msgs(INFO)[0]!);
    expect(env.chat.msgs(INFO)[0]!.id).toBe(first.id);
    expect(card.title).toBe('Server: RustForNoobs');
    expect(card.tone).toBe('warning');
    expect(card.footer).toBe('Letzter Stand 11:00');
    const f = fieldMap(card);
    expect(f['Rust+']).toContain('server offline');
    expect(f['Spieler']).toBe('12/100 · Queue 3');
    expect(f['Karte']).toBe('3500 · Seed 12345');
  });

  it('[AK ohne Verbindung] Textmodus: Zeile „Rust+: …“ mit Grund, zuletzt „Letzter Stand“', async () => {
    const env = await boot();
    await pairing(env);
    await firstInfo(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    await tick(env);
    const lines = env.chat.msgs(INFO)[0]!.content.split('\n');
    expect(lines[0]).toBe('Server: RustForNoobs');
    expect(lines.some((l) => l.startsWith('Rust+: ') && l.includes('server offline'))).toBe(true);
    expect(lines.at(-1)).toBe('Letzter Stand 11:00');
  });
});

describe('RCP-0011-info A2S', () => {
  it('[AK A2S] mit Modul, Zuordnung und A2S: Feld Leistung zuletzt; Adresse von Battlemetrics, ohne neue BM-Anfrage', async () => {
    const a2s = new FakeA2s();
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, a2s, bm });
    await pairing(env);
    await bmAssigned(env);
    const bmCalls = bm.serverCalls.length;
    await tick(env);
    expect(bm.serverCalls.length).toBe(bmCalls);
    expect(a2s.calls.length).toBeGreaterThanOrEqual(1);
    expect(a2s.calls.every(([h, p]) => h === BM_IP && p === BM_QPORT)).toBe(true);
    const card = cardOf(env.chat.msgs(INFO)[0]!);
    expect(fieldNames(card)).toEqual(['Spieler', 'Wipe', 'Im Spiel', 'Karte', 'Leistung']);
    expect(fieldMap(card)['Leistung']).toBe('105 FPS · 209.000 Entities');
  });

  it('[AK A2S] Textmodus: Zeile „Leistung: …“ vor der Fußzeile', async () => {
    const a2s = new FakeA2s();
    const bm = new FakeBm();
    const env = await boot({ a2s, bm });
    await pairing(env);
    await bmAssigned(env);
    await tick(env);
    const lines = env.chat.msgs(INFO)[0]!.content.split('\n');
    expect(lines.at(-2)).toBe('Leistung: 105 FPS · 209.000 Entities');
    expect(lines.at(-1)).toMatch(/^Aktualisiert \d\d:\d\d$/);
  });

  it('[AK A2S ohne Modul] ohne Battlemetrics keine A2S-Abfrage, keine Zeile Leistung', async () => {
    const a2s = new FakeA2s();
    const env = await boot({ caps: CARDS, a2s });
    await pairing(env);
    await tick(env);
    expect(a2s.calls).toEqual([]);
    expect(fieldNames(cardOf(env.chat.msgs(INFO)[0]!))).not.toContain('Leistung');
  });

  it('[AK A2S ohne Zuordnung] Modul ohne Zuordnung: keine A2S-Abfrage, keine Zeile Leistung', async () => {
    const a2s = new FakeA2s();
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, a2s, bm });
    await pairing(env);
    await tick(env);
    expect(a2s.calls).toEqual([]);
    expect(fieldNames(cardOf(env.chat.msgs(INFO)[0]!))).not.toContain('Leistung');
  });

  it('[AK A2S ohne a2s-Option] Modul und Zuordnung, aber kein A2s: keine Zeile Leistung, Karte sonst vollständig', async () => {
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, bm });
    await pairing(env);
    await bmAssigned(env);
    await tick(env);
    expect(fieldNames(cardOf(env.chat.msgs(INFO)[0]!))).toEqual(['Spieler', 'Wipe', 'Im Spiel', 'Karte']);
  });

  it('[AK A2S ohne Antwort] A2S-Fehler lässt nur die Zeile Leistung weg, Rest bleibt; Protokoll höchstens einmal je Zustandswechsel', async () => {
    const a2s = new FakeA2s();
    a2s.error = new Error('timeout');
    const bm = new FakeBm();
    const logs: string[] = [];
    const env = await boot({ caps: CARDS, a2s, bm, logs });
    await pairing(env);
    await bmAssigned(env);
    const before = logs.filter((l) => / info: /.test(l)).length;
    await tick(env);
    await tick(env);
    await tick(env);
    expect(a2s.calls.length).toBeGreaterThanOrEqual(3);
    const card = cardOf(env.chat.msgs(INFO)[0]!);
    expect(fieldNames(card)).toEqual(['Spieler', 'Wipe', 'Im Spiel', 'Karte']);
    expect(card.tone).toBe('info');
    const after = logs.filter((l) => / info: /.test(l)).length;
    expect(after - before).toBeLessThanOrEqual(1);
  });

  it('[AK A2S ohne Antwort] nach Fehler und Erholung erscheint die Zeile Leistung wieder', async () => {
    const a2s = new FakeA2s();
    a2s.error = new Error('timeout');
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, a2s, bm });
    await pairing(env);
    await bmAssigned(env);
    await tick(env);
    expect(fieldNames(cardOf(env.chat.msgs(INFO)[0]!))).not.toContain('Leistung');
    a2s.error = null;
    await tick(env);
    expect(fieldMap(cardOf(env.chat.msgs(INFO)[0]!))['Leistung']).toBe('105 FPS · 209.000 Entities');
  });
});

describe('RCP-0011-info Serverwechsel', () => {
  it('[AK Wechsel] nach !rust server use zeigt die Karte den neuen Server (dieselbe Nachricht bearbeitet)', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.infos['relay-2'] = {
      ...INFO_DEFAULT,
      name: 'Zweiter Server',
      players: 7,
      maxPlayers: 50,
      queuedPlayers: 1,
    };
    await pairing(env, [SRV1, SRV2]);
    const first = await firstInfo(env);
    expect(cardOf(first).title).toBe('Server: RustForNoobs');
    useServer(env, 2);
    await vi.waitFor(() => expect(cardOf(env.chat.msgs(INFO)[0]!).title).toBe('Server: Zweiter Server'));
    await settle();
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(1);
    expect(fieldMap(cardOf(env.chat.msgs(INFO)[0]!))['Spieler']).toBe('7/50 · Queue 1');
  });
});

describe('RCP-0011-info Tag und Nacht', () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['Tag, Nacht in 15 min', { time: 12 }, '12:00 · Nacht in 15 min'],
    ['Nachmittag, Nacht in 5 min', { time: 16 }, '16:00 · Nacht in 5 min'],
    ['Abend vor Mitternacht, Tag in 18 min (Rest abgerundet)', { time: 22.5 }, '22:30 · Tag in 18 min'],
    ['Nacht nach Mitternacht, Tag in 6 min', { time: 3.5 }, '03:30 · Tag in 6 min'],
    [
      'andere Tageslänge und Zeiten: Nacht in 11 min',
      { dayLengthMinutes: 30, sunrise: 7.5, sunset: 19.5, time: 10.5 },
      '10:30 · Nacht in 11 min',
    ],
    [
      'andere Tageslänge, Nacht: Tag in 14 min',
      { dayLengthMinutes: 30, sunrise: 7.5, sunset: 19.5, time: 20 },
      '20:00 · Tag in 14 min',
    ],
    [
      'langer Tag: Tag in 1 h 40 min (Stunden und Minuten)',
      { dayLengthMinutes: 240, sunrise: 6, sunset: 18, time: 20 },
      '20:00 · Tag in 1 h 40 min',
    ],
  ];
  it.each(cases)('[AK Im Spiel] %s', async (_n, time, expected) => {
    const env = await boot({ caps: CARDS });
    env.relay.time = { ...TIME_DEFAULT, ...time };
    await pairing(env);
    const card = cardOf(await firstInfo(env));
    expect(fieldMap(card)['Im Spiel']).toBe(expected);
  });
});

describe('RCP-0011-info Neutralisierung', () => {
  it('[AK Neutralisierung] Name aus Rust+ ohne wirksame Erwähnung, eine Zeile', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.defaultInfo = { ...INFO_DEFAULT, name: 'Evil <@aa:01>\nServer' };
    await pairing(env);
    const card = cardOf(await firstInfo(env));
    expect(card.title).not.toContain('<@');
    expect(card.title).toContain('<\u200b@aa:01>');
    expect(card.title).not.toContain('\n');
  });

  it('[AK Neutralisierung] Name im Textmodus ohne wirksame Erwähnung', async () => {
    const env = await boot();
    env.relay.defaultInfo = { ...INFO_DEFAULT, name: 'Evil <@aa:01>' };
    await pairing(env);
    const msg = await firstInfo(env);
    expect(msg.content).not.toContain('<@');
    expect(msg.content.split('\n')[0]).toBe('Server: Evil <\u200b@aa:01>');
  });

  it('[AK Neutralisierung] A2S-Werte ohne wirksame Erwähnung', async () => {
    const a2s = new FakeA2s();
    a2s.result = { fps: '<@bb:02>', ent_cnt: '209000' };
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, a2s, bm });
    await pairing(env);
    await bmAssigned(env);
    await tick(env);
    const leistung = fieldMap(cardOf(env.chat.msgs(INFO)[0]!))['Leistung']!;
    expect(leistung).toBeDefined();
    expect(leistung).not.toContain('<@');
    expect(leistung).toContain('<\u200b@bb:02>');
  });
});

/** zuletzt gesendete oder bearbeitete Info-Nachricht dieser Umgebung */
const latest = (env: Env): Sent | Edit => (env.chat.edits.at(-1) ?? env.chat.sent.at(-1))!;
const disconnect = async (env: Env, reason = 'server offline') => {
  env.relay.open()[0]!.events.status('closed', reason);
  await settle();
};
const tickQuiet = async (env: Env) => {
  await env.app.infoTick().catch(() => {});
  await settle();
};

describe('RCP-0011-info Klarstellungen: Fußzeile, Neu senden, Darstellung', () => {
  it('[Klarstellung Fußzeile] ohne Verbindung bleibt „Letzter Stand“ bei der Zeit des Stands, nicht des Ticks', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstInfo(env);
    await disconnect(env);
    env.time.t += 10 * 60 * SEC;
    await tick(env);
    const card = cardOf(latest(env));
    expect(card.footer).toBe('Letzter Stand 11:00');
    expect(card.tone).toBe('warning');
  });

  it('[Klarstellung Fußzeile] ohne jeden Stand (Neustart ohne Verbindung): „Letzter Stand: keiner“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, noAutoConnect: true });
    await settle();
    await tickQuiet(env2);
    expect(cardOf(latest(env2)).footer).toBe('Letzter Stand: keiner');
  });

  it('[Klarstellung Fußzeile] Textmodus ohne Stand: letzte Zeile „Letzter Stand: keiner“', async () => {
    const env = await boot();
    await pairing(env);
    await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ file: env.file, noAutoConnect: true });
    await settle();
    await tickQuiet(env2);
    expect(latest(env2).content.split('\n').at(-1)).toBe('Letzter Stand: keiner');
  });

  it('[Klarstellung Neu senden] Bearbeiten wirft FORBIDDEN: neue Nachricht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    env.chat.editErrors.set(first.id, 'FORBIDDEN');
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(2);
  });

  it('[Klarstellung Neu senden] Bearbeiten wirft NOT_FOUND: neue Nachricht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    env.chat.editErrors.set(first.id, 'NOT_FOUND');
    await tick(env);
    expect(env.chat.msgs(INFO)).toHaveLength(2);
  });

  it.each(['TIMEOUT', 'RATE_LIMITED'])(
    '[Klarstellung Neu senden] Bearbeiten wirft %s: keine neue Nachricht, nächster Tick bearbeitet dieselbe',
    async (code) => {
      const env = await boot({ caps: CARDS });
      await pairing(env);
      const first = await firstInfo(env);
      env.chat.editErrors.set(first.id, code);
      await tickQuiet(env);
      await tickQuiet(env);
      expect(env.chat.msgs(INFO)).toHaveLength(1);
      expect(env.chat.edits).toEqual([]);
      env.chat.editErrors.delete(first.id);
      await tick(env);
      expect(env.chat.msgs(INFO)).toHaveLength(1);
      expect(env.chat.edits).toHaveLength(1);
      expect(env.chat.edits[0]!.messageId).toBe(first.id);
    },
  );

  it('[Klarstellung Darstellung] erst Karte, Neustart ohne cards: neue Text-Nachricht, alte Karte nicht als Text bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: ['alarms'], file: env.file });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(env2.chat.edits.filter((e) => e.messageId === first.id)).toEqual([]);
    const sent = infoMsgs(env2, INFO);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.extra?.cards).toBeUndefined();
    expect(sent[0]!.content.split('\n')[0]).toBe('Server: RustForNoobs');
  });

  it('[Klarstellung Darstellung] erst Text, Neustart mit cards: neue Karte, alte Text-Nachricht nicht als Karte bearbeitet', async () => {
    const env = await boot();
    await pairing(env);
    const first = await firstInfo(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(env2.chat.edits.filter((e) => e.messageId === first.id)).toEqual([]);
    const sent = infoMsgs(env2, INFO);
    expect(sent).toHaveLength(1);
    expect(cardOf(sent[0]!).title).toBe('Server: RustForNoobs');
  });
});

describe('RCP-0011-info Klarstellungen: Gleichzeitigkeit, Fehler, Grenzen', () => {
  it('[Klarstellung gleichzeitige Auslöser] zwei gleichzeitige Ticks ohne gemerkte Nachricht: genau eine Info-Nachricht', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.channelList.push({ id: INFO, name: 'rust-info', kind: 'text' });
    env.chat.sendDelay = 15;
    await Promise.all([env.app.infoTick(), env.app.infoTick()]);
    await settle();
    expect(infoMsgs(env, INFO)).toHaveLength(1);
  });

  it.each([
    ['getInfo', 'failInfo'],
    ['getTime', 'failTime'],
  ] as const)(
    '[Klarstellung Abruf scheitert] %s scheitert bei bestehender Verbindung: letzter Stand bleibt, Feld Rust+, warning',
    async (_n, key) => {
      const env = await boot({ caps: CARDS });
      await pairing(env);
      await firstInfo(env);
      env.relay[key] = new RustPlusError('UNAVAILABLE', 'keine Antwort');
      await tickQuiet(env);
      const card = cardOf(latest(env));
      const f = fieldMap(card);
      expect(f['Spieler']).toBe('12/100 · Queue 3');
      expect(f['Karte']).toBe('3500 · Seed 12345');
      expect(f['Rust+']).toBeDefined();
      expect(card.tone).toBe('warning');
    },
  );

  it('[Klarstellung Grenzen] genau bei sunrise gilt Tag: „Nacht in“ bis sunset', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.time = { ...TIME_DEFAULT, time: 6 };
    await pairing(env);
    expect(fieldMap(cardOf(await firstInfo(env)))['Im Spiel']).toBe('06:00 · Nacht in 30 min');
  });

  it('[Klarstellung Grenzen] genau bei sunset gilt Nacht: „Tag in“ bis sunrise', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.time = { ...TIME_DEFAULT, time: 18 };
    await pairing(env);
    expect(fieldMap(cardOf(await firstInfo(env)))['Im Spiel']).toBe('18:00 · Tag in 30 min');
  });

  it('[Klarstellung Wipe] ohne Verbindung wächst „vor <dauer>“ mit der Uhr', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstInfo(env);
    await disconnect(env);
    env.time.t += 60 * 60 * SEC;
    await tick(env);
    expect(fieldMap(cardOf(latest(env)))['Wipe']).toBe('03.12. 18:30 (vor 89 h 30 min)');
  });

  it('[AK A2S, Adresse] Battlemetrics ohne IP: keine Adresse, keine A2S-Abfrage, keine Zeile Leistung', async () => {
    const a2s = new FakeA2s();
    const bm = new FakeBm();
    const env = await boot({ caps: CARDS, a2s, bm });
    await pairing(env);
    await bmAssigned(env);
    delete (bm.worlds[BMID]!.server as { ip?: string }).ip;
    await env.app.bmPoll();
    await settle();
    a2s.calls.length = 0;
    await tick(env);
    expect(a2s.calls).toEqual([]);
    expect(fieldNames(cardOf(latest(env)))).not.toContain('Leistung');
  });
});
