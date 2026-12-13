// RCP-0018-spieler: Verhaltenstests für die Karte „Spieler online“ im Kanal info (Fake-Battlemetrics, Fake-Chat mit und ohne `cards`,
// steuerbare Uhr, echte SQLite; Aufbau wie rcp-0011-info und rcp-0008-bm).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mapAsApp, trackAsApp } from './helpers/tracker.js';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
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

class FakeBm implements Battlemetrics {
  serverCalls: string[] = [];
  searchResults: BmServer[] = [];
  players: BmOnlinePlayer[] = [];
  fail: BattlemetricsError | null = null;
  searchError: BattlemetricsError | null = null;
  async searchServers() {
    if (this.searchError) throw this.searchError;
    return this.searchResults;
  }
  async server(id: string) {
    this.serverCalls.push(id);
    if (this.fail) throw this.fail;
    return structuredClone({
      server: { id, name: BMNAME, players: this.players.length, maxPlayers: 200 } as BmServer,
      players: this.players,
    });
  }
  async player(id: string): Promise<BmPlayerStatus> {
    return { id, name: 'x', online: false, lastSeen: null };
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
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0018-')), 'rc.sqlite');
}

type InfoApp = ReturnType<typeof createApp> & {
  infoTick(): Promise<void>;
  playersTick(): Promise<void>;
  bmPoll(): Promise<void>;
};
interface BootOpts {
  file?: string;
  t?: number;
  caps?: string[];
  noInfoChannel?: boolean;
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
  const db = openDb(file);
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (line: string) => {
      o.logs?.push(line);
    },
    db,
    auth: new FakeAuth(),
    push,
    relay,
    ...(o.bm ? { bm: o.bm } : {}),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  } as never) as InfoApp;
  await app.start();
  return { chat, push, relay, app, time, file, bm: o.bm, db };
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

async function setupInfoHere(env: Env, channel: number) {
  env.chat.say('!rust setup info', ADMIN, false, channel);
  await settle();
}

const MIN = 60 * SEC;
const CARDS = ['cards'];

const pl = (t: number, id: string, name: string, minutesAgo: number | null): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: minutesAgo === null ? null : t - minutesAgo * MIN,
});
const BASE = (t: number) => [pl(t, '1002', 'Bernd', 50), pl(t, '1001', 'Anna', 110), pl(t, '1003', 'Anton', 30)];

/** nur die Spieler-Nachricht (nicht „Server“, nicht „Team“, keine Befehlsantworten) */
const spieler = (env: Env, ch = INFO) =>
  env.chat
    .msgs(ch)
    .filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Spieler online') || m.content.startsWith('Spieler online'));
const spielerEdits = (env: Env, ch = INFO) => {
  const ids = new Set(spieler(env, ch).map((m) => m.id));
  return env.chat.edits.filter((e) => ids.has(e.messageId));
};
const cardOf = (s: Sent | Edit): Card => {
  const cards = s.extra?.cards;
  expect(cards).toBeDefined();
  expect(cards).toHaveLength(1);
  return cards![0]!;
};
const lines = (c: Card) => (c.fields ?? []).flatMap((f) => f.value.split('\n'));

const UTC = { timeZone: 'UTC' };

/** Pairing, Zuordnung (RCP-0053: wie die App), erster Abruf mit drei Spielern; Uhr danach bei T0 + 10 s (10:00 UTC) */
async function ready(o: BootOpts = {}, players: (t: number) => BmOnlinePlayer[] = BASE) {
  const bm = o.bm ?? new FakeBm();
  const env = await boot({ ...UTC, caps: CARDS, ...o, bm });
  await pairing(env);
  env.time.t = T0 + 10 * SEC;
  bm.searchResults = [{ id: BMID, name: BMNAME, players: 0, maxPlayers: 200 }];
  bm.players = players(env.time.t);
  await mapAsApp(env.app, SRV1.id, BMID);
  await settle();
  await poll(env);
  return env;
}
async function poll(env: Env) {
  await env.app.bmPoll();
  await settle();
}
async function ptick(env: Env) {
  await env.app.playersTick();
  await settle();
}
const bmOf = (env: Env) => env.bm as FakeBm;

describe('RCP-0018-spieler Karte', () => {
  it('[AK Karte] nach dem Abruf eine eigene Karte im Kanal info: Titel mit Anzahl und Server, längste Spielzeit zuerst, Footer, Ton info', async () => {
    const env = await ready();
    const msgs = spieler(env);
    expect(msgs).toHaveLength(1);
    const card = cardOf(msgs[0]!);
    expect(card.title).toBe(`Spieler online: 3 · ${BMNAME}`);
    expect(lines(card)).toEqual(['Anna – 1 h 50 min', 'Bernd – 50 min', 'Anton – 30 min']);
    expect(card.footer).toBe('Battlemetrics 10:00');
    expect(card.tone).toBe('info');
    expect(msgs[0]!.channelId).toBe(INFO);
    expect(env.chat.msgs(CH).filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Spieler online'))).toEqual([]);
  });

  it('[AK Karte, Zeitzone] Footer nutzt die Zeitzone der App', async () => {
    const env = await ready({ timeZone: 'Europe/Berlin' });
    expect(cardOf(spieler(env)[0]!).footer).toBe('Battlemetrics 11:00');
  });

  it('[AK Karte, Textmodus] ohne cards derselbe Inhalt als Text: Titel, Zeilen, Fußzeile', async () => {
    const env = await ready({ caps: ['alarms'] });
    const msgs = spieler(env);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.extra?.cards).toBeUndefined();
    expect(msgs[0]!.content.split('\n')).toEqual([
      `Spieler online: 3 · ${BMNAME}`,
      'Anna – 1 h 50 min',
      'Bernd – 50 min',
      'Anton – 30 min',
      'Battlemetrics 10:00',
    ]);
  });

  it('[AK Karte, Textmodus] ohne capabilities-Methode ebenfalls Text', async () => {
    const env = await ready({ caps: undefined as never });
    const msgs = spieler(env);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.extra?.cards).toBeUndefined();
    expect(msgs[0]!.content.split('\n')[0]).toBe(`Spieler online: 3 · ${BMNAME}`);
  });

  it('[AK Karte] unbekannter Sitzungsbeginn: „mind. <Dauer>“ wie bei !rust players', async () => {
    const env = await ready({}, (t) => [pl(t, '1001', 'Anna', 90), pl(t, '1003', 'Cleo', null)]);
    env.time.t += 20 * MIN;
    await poll(env);
    const ls = lines(cardOf(spieler(env)[0]!));
    expect(ls[0]).toBe('Anna – 1 h 50 min');
    expect(ls[1]).toBe('Cleo – mind. 20 min');
  });

  it('[AK Karte] 0 online: Text „Niemand online.“', async () => {
    const env = await ready({}, () => []);
    const card = cardOf(spieler(env)[0]!);
    expect(card.title).toBe(`Spieler online: 0 · ${BMNAME}`);
    expect(card.text).toBe('Niemand online.');
    expect(card.footer).toBe('Battlemetrics 10:00');
  });

  it('[AK Karte neben Server] die Karte „Server“ steht weiter im Kanal info, die Spielerliste ist eine eigene Nachricht', async () => {
    const env = await ready();
    const all = env.chat.msgs(INFO);
    const server = all.filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Server: '));
    expect(server).toHaveLength(1);
    expect(spieler(env)).toHaveLength(1);
    expect(spieler(env)[0]!.id).not.toBe(server[0]!.id);
  });
});

describe('RCP-0018-spieler getrackte Spieler', () => {
  it('[AK getrackt] getrackte Spieler tragen „(getrackt: <Gruppe>)“, mehrere Gruppen durch Komma', async () => {
    const env = await ready();
    // Liste von !rust players: 1 Anna, 2 Bernd, 3 Anton
    await trackAsApp(env.db, env.app, '2 Raid');
    await settle();
    await trackAsApp(env.db, env.app, '2 Freunde');
    await settle();
    await ptick(env);
    const ls = lines(cardOf(spieler(env)[0]!));
    expect(ls).toEqual(['Anna – 1 h 50 min', 'Bernd – 50 min (getrackt: Raid, Freunde)', 'Anton – 30 min']);
  });

  it('[AK getrackt, Textmodus] Markierung auch im Text', async () => {
    const env = await ready({ caps: ['alarms'] });
    await trackAsApp(env.db, env.app, '1 Raid');
    await settle();
    await ptick(env);
    const ls = spieler(env)[0]!.content.split('\n');
    expect(ls[1]).toBe('Anna – 1 h 50 min (getrackt: Raid)');
    expect(ls[2]).toBe('Bernd – 50 min');
  });
});

describe('RCP-0018-spieler Kürzung', () => {
  it('[AK Kürzung] lange Liste: höchstens 50 Spieler in Feldern, Text „… und <n> weitere“, längste Spielzeit zuerst', async () => {
    const env = await ready({}, (t) =>
      Array.from({ length: 400 }, (_, i) => pl(t, String(5000 + i), `Spieler${String(i).padStart(4, '0')}`, 500 - i)),
    );
    const card = cardOf(spieler(env)[0]!);
    expect(card.title).toBe(`Spieler online: 400 · ${BMNAME}`);
    const shown = lines(card);
    const m = /^… und (\d+) weitere$/.exec(card.text ?? '');
    expect(m).not.toBeNull();
    expect(shown).toHaveLength(50);
    expect(shown.length + Number(m![1])).toBe(400);
    expect(shown[0]).toMatch(/^Spieler0000 – /);
    expect(shown[1]).toMatch(/^Spieler0001 – /);
    expect(card.footer).toBe('Battlemetrics 10:00');
  });

  it('[AK Kürzung] passt alles in eine Nachricht, kein „… und n weitere“', async () => {
    const env = await ready();
    expect(cardOf(spieler(env)[0]!).text ?? '').not.toContain('weitere');
  });

  it('[AK Kürzung, Textmodus] auch im Text endet die Liste mit „… und <n> weitere“, vor der Fußzeile', async () => {
    const env = await ready({ caps: ['alarms'] }, (t) =>
      Array.from({ length: 400 }, (_, i) => pl(t, String(5000 + i), `Spieler${String(i).padStart(4, '0')}`, 500 - i)),
    );
    const ls = spieler(env)[0]!.content.split('\n');
    expect(ls.at(-1)).toBe('Battlemetrics 10:00');
    expect(ls.at(-2)).toMatch(/^… und \d+ weitere$/);
  });
});

describe('RCP-0018-spieler Aktualisierung, veraltet, Grund', () => {
  it('[AK Aktualisierung] nach jedem Abruf mit Änderung wird dieselbe Nachricht bearbeitet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    bmOf(env).players = [...bmOf(env).players, pl(env.time.t, '1009', 'Neu', 1)];
    env.time.t += MIN;
    await poll(env);
    expect(spieler(env)).toHaveLength(1);
    const edits = spielerEdits(env);
    expect(edits.length).toBeGreaterThanOrEqual(1);
    const card = cardOf(edits.at(-1)!);
    expect(edits.at(-1)!.messageId).toBe(first.id);
    expect(card.title).toBe(`Spieler online: 4 · ${BMNAME}`);
    expect(card.footer).toBe('Battlemetrics 10:01');
    expect(lines(card)).toContain('Neu – 2 min');
  });

  it('[AK Aktualisierung] Spieler verschwindet: Liste ohne ihn', async () => {
    const env = await ready();
    bmOf(env).players = bmOf(env).players.filter((p) => p.name !== 'Bernd');
    await poll(env);
    expect(lines(cardOf(spieler(env)[0]!))).toEqual(['Anna – 1 h 50 min', 'Anton – 30 min']);
  });

  it('[AK Bearbeiten nur bei Änderung] unveränderter Inhalt: kein Bearbeiten', async () => {
    const env = await ready();
    const before = spielerEdits(env).length;
    await poll(env);
    await ptick(env);
    await ptick(env);
    expect(spielerEdits(env).length).toBe(before);
    expect(spieler(env)).toHaveLength(1);
  });

  it('[AK veraltet] Stand älter als 5 min: „Letzter Stand <HH:MM>“, Ton warning, Liste bleibt', async () => {
    const env = await ready();
    env.time.t += 6 * MIN;
    await ptick(env);
    const card = cardOf(spielerEdits(env).at(-1)!);
    expect(card.footer).toBe('Letzter Stand 10:00');
    expect(card.tone).toBe('warning');
    expect(card.title).toBe(`Spieler online: 3 · ${BMNAME}`);
    expect(lines(card).length).toBe(3);
  });

  it('[AK veraltet] genau 5 min alt ist noch aktuell', async () => {
    const env = await ready();
    env.time.t += 5 * MIN;
    await ptick(env);
    const card = cardOf(spieler(env)[0]!);
    expect(card.footer).toBe('Battlemetrics 10:00');
    expect(card.tone).toBe('info');
  });

  it('[AK veraltet, Textmodus] „Letzter Stand <HH:MM>“ als Fußzeile', async () => {
    const env = await ready({ caps: ['alarms'] });
    env.time.t += 6 * MIN;
    await ptick(env);
    expect(spieler(env)[0]!.content.split('\n').at(-1)).toBe('Letzter Stand 10:00');
  });

  it('[Schnittstelle Tick nach bmPoll] auch ein fehlgeschlagener Abruf löst den Tick aus (Stand wird als veraltet gezeigt)', async () => {
    const env = await ready();
    bmOf(env).fail = new BattlemetricsError('UNAVAILABLE', 'down');
    env.time.t += 6 * MIN;
    await poll(env);
    const card = cardOf(spieler(env)[0]!);
    expect(card.footer).toBe('Letzter Stand 10:00');
    expect(card.tone).toBe('warning');
    expect(spieler(env)).toHaveLength(1);
  });

  it('[AK Grund] Zuordnung des aktiven Servers fehlt (Serverwechsel): vorhandene Nachricht zeigt den Grund', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    // zweiten Server pairen und aktivieren (ohne BM-Zuordnung)
    for (const fp of [ALICE, BOB]) {
      env.push.fire(fp, 'pairing', srvFor(fp, SRV2));
      await settle();
    }
    useServer(env, 2);
    await settle();
    await ptick(env);
    expect(spieler(env)).toHaveLength(1);
    const edits = spielerEdits(env);
    expect(edits.at(-1)!.messageId).toBe(first.id);
    const card = cardOf(edits.at(-1)!);
    expect(card.title).toBe('Spieler online');
    expect(card.text).toBe('kein Server zugeordnet');
    expect(card.tone).toBe('warning');
    expect(card.footer).toBeUndefined();
  });

  it('[AK Grund, Textmodus] Titel „Spieler online“ und der Grund', async () => {
    const env = await ready({ caps: ['alarms'] });
    for (const fp of [ALICE, BOB]) {
      env.push.fire(fp, 'pairing', srvFor(fp, SRV2));
      await settle();
    }
    useServer(env, 2);
    await settle();
    await ptick(env);
    expect(spieler(env)[0]!.content.split('\n')).toEqual(['Spieler online', 'kein Server zugeordnet']);
  });
});

describe('RCP-0018-spieler ohne Modul, Zuordnung, Kanal', () => {
  it('[AK ohne Modul] ohne Battlemetrics-Modul keine Spieler-Nachricht', async () => {
    const env = await boot({ ...UTC, caps: CARDS });
    await pairing(env);
    await ptick(env);
    expect(spieler(env)).toEqual([]);
    expect(env.chat.sent.filter((s) => s.extra?.cards?.[0]?.title?.startsWith('Spieler online'))).toEqual([]);
  });

  it('[AK ohne Zuordnung] Modul ohne Zuordnung und nie eine Liste: der Tick sendet nichts', async () => {
    const env = await boot({ ...UTC, caps: CARDS, bm: new FakeBm() });
    await pairing(env);
    await ptick(env);
    await env.app.bmPoll();
    await ptick(env);
    expect(spieler(env)).toEqual([]);
  });

  it.each(['UNAUTHORIZED', 'RATE_LIMITED'] as const)(
    '[AK ohne Zuordnung] Suche scheitert mit %s: keine Spieler-Nachricht',
    async (code) => {
      const bm = new FakeBm();
      bm.searchError = new BattlemetricsError(code, 'fehler');
      const env = await boot({ ...UTC, caps: CARDS, bm });
      await pairing(env);
      await env.app.bmPoll();
      await ptick(env);
      await env.app.bmPoll();
      await ptick(env);
      expect(spieler(env)).toEqual([]);
    },
  );

  it('[AK ohne Kanal info] kein Kanal info: nirgends eine Spieler-Nachricht', async () => {
    const env = await ready({ noInfoChannel: true });
    await ptick(env);
    const any = env.chat.sent.filter(
      (s) => s.extra?.cards?.[0]?.title?.startsWith('Spieler online') || s.content.startsWith('Spieler online'),
    );
    expect(any).toEqual([]);
  });
});

describe('RCP-0018-spieler Neustart, Kanalwechsel, gelöschte Nachricht', () => {
  const restart = async (env: Env, o: BootOpts = {}) => {
    await env.app.stop();
    const bm = new FakeBm();
    bm.players = bmOf(env).players;
    const env2 = await boot({ ...UTC, caps: CARDS, ...o, file: env.file, bm });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    env2.time.t = env.time.t + MIN;
    return env2;
  };

  it('[AK Neustart] nach Neustart wird die gemerkte Nachricht bearbeitet, keine neue gesendet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    const env2 = await restart(env);
    await poll(env2);
    expect(spieler(env2)).toEqual([]);
    const edits = env2.chat.edits.filter((e) => e.messageId === first.id);
    expect(edits.length).toBeGreaterThanOrEqual(1);
    expect(cardOf(edits.at(-1)!).title).toBe(`Spieler online: 3 · ${BMNAME}`);
  });

  it('[AK Neustart] gemerkte Nachricht fehlt: neue Nachricht, danach wird diese bearbeitet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    const env2 = await restart(env, { deleted: [first.id] });
    await poll(env2);
    expect(spieler(env2)).toHaveLength(1);
    const fresh = spieler(env2)[0]!;
    expect(fresh.id).not.toBe(first.id);
    env2.time.t += MIN;
    await poll(env2);
    expect(spieler(env2)).toHaveLength(1);
    expect(spielerEdits(env2).at(-1)!.messageId).toBe(fresh.id);
  });

  it('[AK gelöschte Nachricht] Bearbeiten wirft im Betrieb: neue Nachricht, wird gemerkt und danach bearbeitet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    env.chat.deleted.add(first.id);
    env.time.t += MIN;
    await poll(env);
    expect(spieler(env)).toHaveLength(2);
    const fresh = spieler(env)[1]!;
    env.time.t += MIN;
    await poll(env);
    expect(spieler(env)).toHaveLength(2);
    expect(env.chat.edits.at(-1)!.messageId).toBe(fresh.id);
  });

  it.each(['FORBIDDEN', 'NOT_FOUND'])('[Klarstellung RCP-0011] Bearbeiten wirft %s: neue Nachricht', async (code) => {
    const env = await ready();
    const first = spieler(env)[0]!;
    env.chat.editErrors.set(first.id, code);
    env.time.t += MIN;
    await poll(env);
    expect(spieler(env)).toHaveLength(2);
  });

  it('[AK Kanalwechsel] anderer Kanal der Rolle info: neue Nachricht dort, die alte wird nicht mehr bearbeitet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    await setupInfoHere(env, INFO2);
    env.time.t += MIN;
    await ptick(env);
    expect(spieler(env, INFO2)).toHaveLength(1);
    expect(cardOf(spieler(env, INFO2)[0]!).title).toBe(`Spieler online: 3 · ${BMNAME}`);
    const editsBefore = env.chat.edits.filter((e) => e.messageId === first.id).length;
    env.time.t += MIN;
    await poll(env);
    expect(spieler(env, INFO2)).toHaveLength(1);
    expect(env.chat.edits.filter((e) => e.messageId === first.id).length).toBe(editsBefore);
    expect(spielerEdits(env, INFO2).length).toBeGreaterThanOrEqual(1);
  });

  it('[AK Kanalwechsel] Wechsel vor dem Neustart: nach Neustart neue Nachricht im neuen Kanal', async () => {
    const env = await ready();
    const env2 = await restart(env);
    await setupInfoHere(env2, INFO2);
    await poll(env2);
    expect(spieler(env2, INFO2)).toHaveLength(1);
  });

  it('[AK Wechsel Karte/Text] erst Karte, Neustart ohne cards: neue Text-Nachricht, alte nicht als Text bearbeitet', async () => {
    const env = await ready();
    const first = spieler(env)[0]!;
    const env2 = await restart(env, { caps: ['alarms'] });
    await poll(env2);
    expect(spieler(env2)).toHaveLength(1);
    expect(spieler(env2)[0]!.extra?.cards).toBeUndefined();
    expect(spieler(env2)[0]!.content.split('\n')[0]).toBe(`Spieler online: 3 · ${BMNAME}`);
    expect(env2.chat.edits.filter((e) => e.messageId === first.id && !e.extra?.cards)).toEqual([]);
  });

  it('[AK Wechsel Karte/Text] erst Text, Neustart mit cards: neue Karte, alte Text-Nachricht nicht als Karte bearbeitet', async () => {
    const env = await ready({ caps: ['alarms'] });
    const first = spieler(env)[0]!;
    const env2 = await restart(env, { caps: CARDS });
    await poll(env2);
    expect(spieler(env2)).toHaveLength(1);
    expect(cardOf(spieler(env2)[0]!).title).toBe(`Spieler online: 3 · ${BMNAME}`);
    expect(env2.chat.edits.filter((e) => e.messageId === first.id && e.extra?.cards)).toEqual([]);
  });
});

describe('RCP-0018-spieler Neutralisierung, Gleichzeitigkeit', () => {
  it('[AK Neutralisierung] Namen und Gruppen ohne wirksame Erwähnung, eine Zeile je Spieler', async () => {
    const env = await ready({}, (t) => [pl(t, '1001', 'Evil <@aa:01>\nZweite Zeile', 90), pl(t, '1002', 'Bob', 10)]);
    await trackAsApp(env.db, env.app, '1 "Grp <@bb:02>"');
    await settle();
    await ptick(env);
    const card = cardOf(spieler(env)[0]!);
    const all = lines(card).join('\n');
    expect(all).not.toContain('<@');
    expect(all).toContain('<​@aa:01>');
    expect(lines(card)).toHaveLength(2);
    expect(lines(card)[0]).toContain('(getrackt: ');
    expect(lines(card)[0]).toContain('<​@bb:02>');
  });

  it('[AK Neutralisierung, Textmodus] auch im Text', async () => {
    const env = await ready({ caps: ['alarms'] }, (t) => [pl(t, '1001', 'Evil <@aa:01>', 90)]);
    const content = spieler(env)[0]!.content;
    expect(content).not.toContain('<@');
    expect(content.split('\n')[1]).toBe('Evil <​@aa:01> – 1 h 30 min');
  });

  it('[Schnittstelle Ticks nacheinander] gleichzeitige Auslöser erzeugen genau eine Nachricht', async () => {
    const bm = new FakeBm();
    const env = await boot({ ...UTC, caps: CARDS, bm });
    await pairing(env);
    env.time.t = T0 + 10 * SEC;
    bm.searchResults = [{ id: BMID, name: BMNAME, players: 0, maxPlayers: 200 }];
    bm.players = BASE(env.time.t);
    env.chat.sendDelay = 30;
    void mapAsApp(env.app, SRV1.id, BMID);
    await Promise.all([env.app.bmPoll(), env.app.playersTick(), env.app.playersTick()]);
    await sleep(150);
    await settle();
    expect(spieler(env)).toHaveLength(1);
  });
});
