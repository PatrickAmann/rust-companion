// RCP-0010-karten: Verhaltenstests für Karten und Alarm-Priorität (Fake-Chat mit steuerbarer `capabilities` und
// Aufzeichnung von `extra`, Fake-Battlemetrics, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0005-alarm, rcp-0008-bm,
// rcp-0009-alarm-gegner). `fitCards` und `PiscordChat` stehen in eigenen Dateien.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { trackAsApp } from './helpers/tracker.js';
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
  /** nur gesetzt, wenn der Test `capabilities` anbietet; fehlt sie, gilt die Menge als leer */
  capabilities?: () => ReadonlySet<string>;
  /** simuliert Piscord, das Karten ablehnt (zod): send mit cards wirft { code: 'BAD_REQUEST' } */
  rejectCards = false;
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
  async send(channelId: number, content: string, extra?: Extra) {
    if (this.rejectCards && extra?.cards) throw Object.assign(new Error('BAD_REQUEST'), { code: 'BAD_REQUEST' });
    const id = this.id++;
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    return id;
  }
  async edit(messageId: number, content: string, extra?: Extra) {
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
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0010-')), 'rc.sqlite');
}

type BmApp = ReturnType<typeof createApp> & { bmPoll(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  auth?: FakeAuth;
  noBm?: boolean;
  bm?: FakeBm;
  noChannel?: boolean;
  /** Fähigkeiten des Piscord-Servers; ohne Angabe hat der Fake keine Methode `capabilities` */
  caps?: string[];
  rejectCards?: boolean;
  logs?: string[];
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? newDbFile();
  const auth = o.auth ?? new FakeAuth();
  const chat = new FakeChat();
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  chat.rejectCards = o.rejectCards ?? false;
  if (o.noChannel) chat.channelList = chat.channelList.filter((c) => c.id !== ALARM);
  const push = new FakePush();
  const relay = new FakeRelay();
  relay.teams['relay-1'] = TEAM_ALL;
  relay.teams['relay-2'] = TEAM_ALL;
  const bm = o.bm ?? new FakeBm();
  const db = openDb(file);
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (line: string) => {
      o.logs?.push(line);
    },
    db,
    auth,
    push,
    relay,
    ...(o.noBm ? {} : { bm }),
  } as never) as BmApp;
  await app.start();
  return { chat, auth, push, relay, bm, app, time, file, db };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  // RCP-0057: Kopplung über die Einrichtung des Kerns; `owner` steht für eine frühere Kopplung per `!rust link`
  const r = await env.app.setup.link(CODE[fp]!, { owner: fp });
  expect(r.code).toBe('linked');
  await settle();
}

/** Alice und Bob gekoppelt, Server 1 gepaart; Server 1 aktiv und verbunden. Die Uhr steht danach 2 s nach T0. */
async function pairing(env: Env) {
  await link(env, ALICE);
  env.time.t += SEC;
  await link(env, BOB);
  env.time.t += SEC;
  for (const fp of [ALICE, BOB]) {
    env.push.fire(fp, 'pairing', srvFor(fp, SRV1));
    await settle();
  }
  await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0));
  await settle();
}

/** Sendet `text` und liefert die erste neue Nachricht des Bots im Kanal */
async function ask(env: Env, text: string, author = ALICE, channel = CH): Promise<Sent> {
  const before = env.chat.msgs(channel).length;
  env.chat.say(text, author, false, channel);
  await vi.waitFor(() => expect(env.chat.msgs(channel).length).toBeGreaterThan(before));
  await settle();
  return env.chat.msgs(channel)[before]!;
}

/** RCP-0053: Tracken geschieht in der App; angelegt wie die App es tut (Nutzer des Haupt-Accounts) */
async function track(env: Env, ref: string) {
  const r = await trackAsApp(env.db, env.app, ref);
  await settle();
  expect(r).toContain('getrackt');
  expect(r).not.toContain('nicht gefunden');
  expect(r).not.toContain('mehrdeutig');
}

/** Spieler `[id, name, Minuten seit Sitzungsbeginn]`, Beginn relativ zur aktuellen Uhr (immer bekannt) */
const pl = (env: Env, id: string, name: string, minutesAgo: number): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: env.time.t - minutesAgo * MIN,
});

/** Pairing, Zuordnung per Namenstreffer, erster Abruf; die Uhr steht dabei 2 s nach T0 */
async function bmWorld(env: Env, players: [string, string, number][]) {
  await pairing(env);
  env.bm.searchResults = [{ id: BMID, name: BMNAME, players: players.length, maxPlayers: 200 }];
  env.bm.setPlayers(players.map(([id, name, ago]) => pl(env, id, name, ago)));
  await env.app.bmPoll();
  await settle();
}
const THREE: [string, string, number][] = [
  ['1001', 'Anna', 90],
  ['1002', 'Bernd', 30],
  ['1004', 'Anton', 10],
];

function offlinePlayer(env: Env, id: string, name: string, minutesAgo: number) {
  env.bm.statuses[id] = { id, name, online: false, lastSeen: env.time.t - minutesAgo * MIN };
}

const ALARM_TEXT = 'Your base is under attack!';
function alarm(env: Env, fp: string, o: { title?: string; message?: string } = {}) {
  env.push.fire(
    fp,
    'alarm',
    { type: 'alarm', id: 'relay-1', name: 'RustForNoobs' },
    o.title ?? 'Alarm',
    o.message ?? ALARM_TEXT,
  );
}

async function waitMsgs(env: Env, ch: number, n: number) {
  await vi.waitFor(() => expect(env.chat.to(ch).length).toBeGreaterThanOrEqual(n));
  await settle();
}

/** Raid-Alarm Nr. `n` (1-basiert) im Kanal alarme nach einem Alarm-Push von Alice */
async function raid(env: Env, n = 1) {
  alarm(env, ALICE);
  await waitMsgs(env, ALARM, n);
  return env.chat.msgs(ALARM)[n - 1]!;
}

const cardOf = (s: Sent | Edit): Card => {
  const cards = s.extra?.cards;
  expect(cards).toBeDefined();
  expect(cards).toHaveLength(1);
  return cards![0]!;
};
const fieldMap = (c: Card) => Object.fromEntries((c.fields ?? []).map((f) => [f.name, f.value]));
const fieldNames = (c: Card) => (c.fields ?? []).map((f) => f.name);
const lines = (s: string) => s.split('\n');
const mentionsOf = (content: string) => content.split(' ').sort();
const CARDS = ['cards', 'alarms'];

describe('RCP-0010-karten Raid-Alarm als Karte', () => {
  it('[AK Raid-Alarm Karte] Titel, Text, Ton danger, Zeitstempel; Felder in der Reihenfolge Uhrzeit, Online im Spiel, Gegner', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    offlinePlayer(env, '100005', 'Erwin', 120);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    const pushedAt = env.time.t;
    const msg = await raid(env);
    const card = cardOf(msg);
    expect(card.title).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(card.text).toBe(ALARM_TEXT);
    expect(card.tone).toBe('danger');
    expect(card.timestamp).toBe(pushedAt);
    expect(fieldNames(card)).toEqual(['Uhrzeit', 'Online im Spiel', 'Getrackte Gegner online', 'Zuletzt eingeloggt']);
    const f = fieldMap(card);
    expect(f['Uhrzeit']).toBe('11:00');
    expect(f['Online im Spiel']).toBe('SteamAlice');
    expect(f['Getrackte Gegner online']).toBe('Raid 2 von 2: Anna (1 h 30 min), Anton (10 min)');
    expect(f['Zuletzt eingeloggt']).toBe('Anton 10:50');
    for (const name of ['Getrackte Gegner online', 'Zuletzt eingeloggt']) {
      expect(card.fields!.find((x) => x.name === name)!.wide).toBe(true);
    }
  });

  it('[AK Raid-Alarm Karte] ohne Battlemetrics nur die Felder Uhrzeit und Online im Spiel', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const card = cardOf(await raid(env));
    expect(fieldNames(card)).toEqual(['Uhrzeit', 'Online im Spiel']);
  });

  it('[AK Raid-Alarm Karte] jede Zeile der Gegner-Angaben ist ein Feld (Name vor dem ersten „: “), auch „Battlemetrics: keine aktuellen Daten“', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    env.time.t += 6 * MIN; // Daten veraltet
    const card = cardOf(await raid(env));
    expect(fieldNames(card)).toEqual(['Uhrzeit', 'Online im Spiel', 'Battlemetrics']);
    expect(fieldMap(card)['Battlemetrics']).toBe('keine aktuellen Daten');
    expect(card.fields!.find((x) => x.name === 'Battlemetrics')!.wide).toBe(true);
  });

  it('[AK Raid-Alarm Karte] content enthält die Erwähnungen des Teams, durch Leerzeichen getrennt', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const msg = await raid(env);
    expect(mentionsOf(msg.content)).toEqual([`<@${ALICE}>`, `<@${BOB}>`]);
    expect(msg.content).not.toContain('\n');
  });

  it('[AK Raid-Alarm Karte] niemand zu erwähnen: content ist ""', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    env.relay.teams['relay-1'] = [{ steamId: '76561198999999999', name: 'Fremder', isOnline: true }];
    const msg = await raid(env);
    expect(msg.content).toBe('');
    expect(cardOf(msg).title).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });

  it('[AK Raid-Alarm Priorität] im Kanal alarme mit alarm: true, wenn capabilities cards und alarms enthält', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const msg = await raid(env);
    expect(msg.extra?.alarm).toBe(true);
    expect(env.chat.msgs(CH)).toEqual([]);
  });

  it('[AK Raid-Alarm Priorität] ohne alarms in capabilities kein alarm, die Karte geht trotzdem raus', async () => {
    const env = await boot({ caps: ['cards'], noBm: true });
    await pairing(env);
    const msg = await raid(env);
    expect(msg.extra?.alarm).not.toBe(true);
    expect(cardOf(msg).tone).toBe('danger');
  });
});

describe('RCP-0010-karten Ergänzung', () => {
  it('[AK Ergänzung] bearbeitet die Karte, keine neue Nachricht; Feld „Ausgelöst“; content und Karte neu', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const first = await raid(env);
    expect(fieldNames(cardOf(first))).not.toContain('Ausgelöst');
    env.time.t += 60 * SEC;
    alarm(env, BOB);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    await settle();
    expect(env.chat.msgs(ALARM)).toHaveLength(1);
    const edit = env.chat.edits[0]!;
    expect(edit.messageId).toBe(first.id);
    expect(mentionsOf(edit.content)).toEqual([`<@${ALICE}>`, `<@${BOB}>`]);
    const card = cardOf(edit);
    expect(card.title).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(card.tone).toBe('danger');
    expect(fieldMap(card)['Ausgelöst']).toBe('2×, zuletzt 11:01');
    expect(fieldMap(card)['Uhrzeit']).toBe('11:00');
    expect(fieldMap(card)['Online im Spiel']).toBe('SteamAlice');
  });

  it('[AK Ergänzung] dritte Auslösung: genau ein Feld „Ausgelöst“ mit 3×', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    await raid(env);
    for (let i = 1; i <= 2; i++) {
      env.time.t += 60 * SEC;
      alarm(env, ALICE);
      await vi.waitFor(() => expect(env.chat.edits).toHaveLength(i));
    }
    await settle();
    const card = cardOf(env.chat.edits[1]!);
    expect(card.fields!.filter((f) => f.name === 'Ausgelöst')).toHaveLength(1);
    expect(fieldMap(card)['Ausgelöst']).toBe('3×, zuletzt 11:02');
    expect(env.chat.msgs(ALARM)).toHaveLength(1);
  });

  it('[AK Ergänzung] frische Gegner-Felder wie in RCP-0009: Anton weg, Zuletzt-eingeloggt-Feld entfällt', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    const first = await raid(env);
    expect(fieldMap(cardOf(first))['Getrackte Gegner online']).toContain('Anton (10 min)');
    expect(fieldMap(cardOf(first))['Zuletzt eingeloggt']).toBe('Anton 10:50');
    env.time.t += 60 * SEC;
    env.bm.setPlayers([{ id: '1001', name: 'Anna', sessionStart: T0 + 2 * SEC - 90 * MIN }]);
    await env.app.bmPoll();
    await settle();
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    const card = cardOf(env.chat.edits[0]!);
    const f = fieldMap(card);
    expect(f['Getrackte Gegner online']).toContain('Anna');
    expect(f['Getrackte Gegner online']).not.toContain('Anton');
    expect(card.fields!.filter((x) => x.name === 'Getrackte Gegner online')).toHaveLength(1);
    expect(f['Zuletzt eingeloggt']).toBeUndefined();
    expect(f['Ausgelöst']).toBe('2×, zuletzt 11:01');
  });

  it('[AK Ergänzung, Rückfall ohne cards] ergänzt weiter den Text mit Zeile „Ausgelöst:“, ohne Karten', async () => {
    const env = await boot({ caps: ['alarms'], noBm: true });
    await pairing(env);
    await raid(env);
    env.time.t += 60 * SEC;
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    expect(env.chat.edits[0]!.content).toContain('Ausgelöst: 2×, zuletzt 11:01');
    expect(env.chat.edits[0]!.extra?.cards).toBeUndefined();
  });
});

describe('RCP-0010-karten Test-Alarm', () => {
  it('[AK Test-Alarm] Karte „TEST – Raid-Alarm auf <Server>“, Ton info, Text, im Kanal mit alarm', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const pushedAt = env.time.t;
    env.chat.say('!rust alarm test', ADMIN);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.msgs(ALARM)[0]!;
    const card = cardOf(msg);
    expect(card.title).toBe('TEST – Raid-Alarm auf RustForNoobs');
    expect(card.text).toBe('Das ist ein Test, kein Angriff.');
    expect(card.tone).toBe('info');
    expect(card.timestamp).toBe(pushedAt);
    expect(fieldNames(card)).toEqual(['Uhrzeit', 'Online im Spiel']);
    expect(mentionsOf(msg.content)).toEqual([`<@${ALICE}>`, `<@${BOB}>`]);
    expect(msg.extra?.alarm).toBe(true);
  });

  it('[AK Test-Alarm] die Antwort „Test-Alarm gesendet“ im Befehlskanal bleibt Text ohne Karte und ohne alarm', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const reply = await ask(env, '!rust alarm test', ADMIN);
    expect(reply.content).toBe('Test-Alarm gesendet');
    expect(reply.extra?.cards).toBeUndefined();
    expect(reply.extra?.alarm).not.toBe(true);
  });
});

describe('RCP-0010-karten verpasste Alarme', () => {
  const histAlarm = (atMs: number, message: string, title = 'Alarm'): HistoryEntry => ({
    id: `h-${Math.random()}`,
    at: atMs,
    title,
    message,
    body: { type: 'alarm', id: SRV1.id, name: SRV1.name },
  });

  /** Boot 1 (Kopplung, Server) läuft bis T0+3 min; Boot 2 folgt bei T0+10 min mit dem Verlauf und den gegebenen Fähigkeiten */
  async function restart(entries: HistoryEntry[], o: { caps?: string[]; noChannel?: boolean } = {}) {
    const auth = new FakeAuth();
    const first = await boot({ auth, noBm: true });
    await pairing(first);
    first.time.t = T0 + 3 * MIN;
    await first.app.stop();
    auth.histories.set(TOKEN[ALICE]!, entries);
    auth.histories.set(TOKEN[BOB]!, []);
    const env = await boot({ file: first.file, auth, t: T0 + 10 * MIN, noBm: true, ...o });
    await settle();
    await settle();
    return env;
  }

  it('[AK verpasst] eine Karte „Verpasste Alarme (Bot lief nicht)“, Ton warning, Zeilen im Text, kein alarm', async () => {
    const env = await restart([histAlarm(T0 + 5 * MIN, 'Text A'), histAlarm(T0 + 7 * MIN, 'Text B', 'Tor')], {
      caps: CARDS,
    });
    await waitMsgs(env, ALARM, 1);
    expect(env.chat.msgs(ALARM)).toHaveLength(1);
    const msg = env.chat.msgs(ALARM)[0]!;
    const card = cardOf(msg);
    expect(card.title).toBe('Verpasste Alarme (Bot lief nicht)');
    expect(card.tone).toBe('warning');
    expect(card.text).toBe('11:05 Alarm auf RustForNoobs: Text A\n11:07 Tor auf RustForNoobs: Text B');
    expect(msg.extra?.alarm).not.toBe(true);
    expect(msg.content).not.toContain('<@');
  });

  it('[AK verpasst] ohne Kanal alarme: DM als Karte, nur an Alice, ohne alarm', async () => {
    const env = await restart([histAlarm(T0 + 5 * MIN, 'Nur Alice')], { caps: CARDS, noChannel: true });
    await vi.waitFor(() => expect(env.chat.msgs(DM[ALICE]!).length).toBeGreaterThanOrEqual(1));
    await settle();
    const dm = env.chat.msgs(DM[ALICE]!).filter((s) => s.extra?.cards?.[0]?.title.startsWith('Verpasste Alarme'));
    expect(dm).toHaveLength(1);
    expect(cardOf(dm[0]!).tone).toBe('warning');
    expect(dm[0]!.extra?.alarm).not.toBe(true);
    expect(env.chat.msgs(DM[BOB]!)).toEqual([]);
  });

  it('[AK verpasst, Rückfall ohne cards] Text wie bisher ohne Karte', async () => {
    const env = await restart([histAlarm(T0 + 5 * MIN, 'Text A')], { caps: [] });
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.msgs(ALARM)[0]!;
    expect(msg.content).toBe('Verpasste Alarme (Bot lief nicht):\n11:05 Alarm auf RustForNoobs: Text A');
    expect(msg.extra?.cards).toBeUndefined();
  });
});

describe('RCP-0010-karten DM statt Kanal', () => {
  it('[AK DM] ohne Kanal alarme: Karte per DM, content "", kein alarm, an jedes Teammitglied', async () => {
    const env = await boot({ caps: CARDS, noBm: true, noChannel: true });
    await pairing(env);
    alarm(env, ALICE);
    const cardDms = (fp: string) =>
      env.chat.msgs(DM[fp]!).filter((s) => s.extra?.cards?.[0]?.title.startsWith('Raid-Alarm'));
    await vi.waitFor(() => expect(cardDms(ALICE)).toHaveLength(1));
    await vi.waitFor(() => expect(cardDms(BOB)).toHaveLength(1));
    for (const fp of [ALICE, BOB]) {
      const dm = cardDms(fp)[0]!;
      expect(dm.content).toBe('');
      expect(dm.extra?.alarm).not.toBe(true);
      const card = cardOf(dm);
      expect(card.title).toBe('Raid-Alarm: Alarm auf RustForNoobs');
      expect(card.tone).toBe('danger');
      expect(card.text).toBe(ALARM_TEXT);
      expect(fieldNames(card)).toEqual(['Uhrzeit', 'Online im Spiel']);
    }
    expect(env.chat.msgs(CH)).toEqual([]);
  });
});

describe('RCP-0010-karten !rust status', () => {
  it('[AK status] ohne Server: Karte „rust-companion 1.0.0“, Felder Laufzeit, Piscord, Rust+, Battlemetrics; Ton neutral', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    env.time.t += 5 * MIN;
    const reply = await ask(env, '!rust status');
    const card = cardOf(reply);
    expect(card.title).toBe('rust-companion 1.0.0');
    expect(card.tone).toBe('neutral');
    const f = fieldMap(card);
    expect(f['Laufzeit']).toContain('5 min');
    expect(f['Piscord']).toBe('connecting');
    expect(f['Rust+']).toBe('kein Server gekoppelt');
    expect(f['Battlemetrics']).toBe('nicht eingerichtet');
    expect(reply.extra?.alarm).not.toBe(true);
  });

  it('[AK status] verbunden: Felder Server, Spieler, Haupt-Account; Ton success', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    const card = cardOf(await ask(env, '!rust status'));
    expect(card.title).toBe('rust-companion 1.0.0');
    expect(card.tone).toBe('success');
    const f = fieldMap(card);
    expect(f['Server']).toBe('RustForNoobs');
    expect(f['Spieler']).toBe('12/100');
    expect(f['Haupt-Account']).toBe('Alice');
    expect(f['Rust+']).toBeUndefined();
  });

  it('[AK status] Verbindung abgebrochen: Feld Rust+ „nicht verbunden: <Grund>“, Ton warning', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    const card = cardOf(await ask(env, '!rust status'));
    expect(card.tone).toBe('warning');
    expect(fieldMap(card)['Rust+']).toBe('nicht verbunden: server offline');
  });

  it('[AK status] mit Battlemetrics: Feld Battlemetrics mit BM-Name, Anzahl und Stand', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    env.time.t += 3 * MIN;
    const card = cardOf(await ask(env, '!rust status'));
    expect(fieldMap(card)['Battlemetrics']).toBe(`${BMNAME}, 3 online, Stand vor 3 min`);
  });

  it('[AK Rückfall ohne cards] status bleibt Text wie bisher', async () => {
    const env = await boot({ caps: [], noBm: true });
    const reply = await ask(env, '!rust status');
    expect(reply.extra?.cards).toBeUndefined();
    expect(reply.content).toBe(
      [
        'rust-companion 1.0.0, läuft seit 0 min, Piscord: connecting',
        'Rust+: kein Server gekoppelt',
        'Battlemetrics: nicht eingerichtet',
      ].join('\n'),
    );
  });
});

describe('RCP-0010-karten !rust players', () => {
  it('[AK players] eine Karte: Titel mit Anzahl und BM-Name, nummerierte Zeilen im Text', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    const reply = await ask(env, '!rust players');
    const card = cardOf(reply);
    expect(card.title).toBe(`Online (Battlemetrics): 3 auf ${BMNAME}`);
    const l = lines(card.text!);
    expect(l).toHaveLength(3);
    expect(l[0]).toMatch(/^1\. Anna – 1 h 30 min/);
    expect(l[1]).toMatch(/^2\. Bernd – 30 min/);
    expect(l[2]).toMatch(/^3\. Anton – 10 min/);
    expect(card.footer ?? '').toBe('');
    expect(reply.extra?.alarm).not.toBe(true);
  });

  it('[AK players] getrackte Spieler tragen „(getrackt: <Gruppe>)“ im Text', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    await track(env, 'Bernd Raid');
    const card = cardOf(await ask(env, '!rust players'));
    expect(lines(card.text!)[1]).toMatch(/^2\. Bernd – 30 min \(getrackt: Raid\)/);
  });

  it('[AK players] lange Liste: 40 Zeilen im Text, Fußzeile „… 5 weitere“', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(
      env,
      Array.from({ length: 45 }, (_, i) => [String(2000 + i), `Spieler${i}`, 100 - i] as [string, string, number]),
    );
    const card = cardOf(await ask(env, '!rust players'));
    expect(card.title).toBe(`Online (Battlemetrics): 45 auf ${BMNAME}`);
    expect(lines(card.text!)).toHaveLength(40);
    expect(card.text).not.toContain('weitere');
    expect(card.footer).toContain('… 5 weitere');
  });

  it('[AK players] Daten älter als 5 min: Fußzeile „Stand vor 7 min“', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    env.time.t += 7 * MIN;
    const card = cardOf(await ask(env, '!rust players'));
    expect(card.footer).toContain('Stand vor 7 min');
    expect(card.text).not.toContain('Stand vor');
  });

  it('[AK players] lange Liste und alte Daten: Fußzeile enthält beides', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(
      env,
      Array.from({ length: 42 }, (_, i) => [String(2000 + i), `Spieler${i}`, 100 - i] as [string, string, number]),
    );
    env.time.t += 7 * MIN;
    const card = cardOf(await ask(env, '!rust players'));
    expect(card.footer).toContain('… 2 weitere');
    expect(card.footer).toContain('Stand vor 7 min');
  });

  it('[AK players] Antworten ohne Liste bleiben Text: nicht eingerichtet, noch keine Daten', async () => {
    const off = await boot({ caps: CARDS, noBm: true });
    const a = await ask(off, '!rust players');
    expect(a.content).toBe('Battlemetrics ist nicht eingerichtet');
    expect(a.extra?.cards).toBeUndefined();

    const first = await boot({ caps: CARDS });
    await bmWorld(first, THREE);
    await first.app.stop();
    const env = await boot({ file: first.file, auth: first.auth, bm: first.bm, caps: CARDS });
    await settle();
    const b = await ask(env, '!rust players');
    expect(b.content).toContain('noch keine Daten');
    expect(b.extra?.cards).toBeUndefined();
  });

  it('[AK Rückfall ohne cards] players bleibt Text wie bisher', async () => {
    const env = await boot({ caps: [] });
    await bmWorld(env, THREE);
    const reply = await ask(env, '!rust players');
    expect(reply.extra?.cards).toBeUndefined();
    expect(lines(reply.content)[0]).toBe(`Online (Battlemetrics): 3 auf ${BMNAME}`);
    expect(lines(reply.content)[1]).toMatch(/^1\. Anna – 1 h 30 min/);
  });
});

describe('RCP-0010-karten !rust tracked', () => {
  it('[AK tracked] je Gruppe eine Karte, Titel „Tracker „<g>“: <x> von <y> online“, Text nummeriert fortlaufend, Ton warning bei Online', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    await track(env, 'Anna Raid');
    await track(env, 'Bernd Raid');
    await track(env, 'Anton Farm');
    const reply = await ask(env, '!rust tracked');
    const cards = reply.extra!.cards!;
    expect(cards).toHaveLength(2);
    expect(cards[0]!.title).toBe('Tracker „Raid“: 2 von 2 online');
    expect(cards[1]!.title).toBe('Tracker „Farm“: 1 von 1 online');
    expect(lines(cards[0]!.text!)).toHaveLength(2);
    expect(lines(cards[0]!.text!)[0]).toMatch(/^1\. Anna – online seit 1 h 30 min/);
    expect(lines(cards[0]!.text!)[1]).toMatch(/^2\. Bernd – online seit 30 min/);
    expect(cards[1]!.text).toMatch(/^3\. Anton – online seit 10 min/);
    expect(cards[0]!.tone).toBe('warning');
    expect(cards[1]!.tone).toBe('warning');
    expect(reply.extra?.alarm).not.toBe(true);
  });

  it('[AK tracked] niemand der Gruppe online: Ton neutral, Zeile „offline seit“', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    offlinePlayer(env, '100005', 'Erwin', 120);
    await track(env, '100005 Leer');
    await track(env, 'Anna Raid');
    const cards = (await ask(env, '!rust tracked')).extra!.cards!;
    expect(cards).toHaveLength(2);
    expect(cards[0]!.title).toBe('Tracker „Leer“: 0 von 1 online');
    expect(cards[0]!.tone).toBe('neutral');
    expect(cards[0]!.text).toMatch(/^1\. Erwin – offline seit 2 h 0 min/);
    expect(cards[1]!.tone).toBe('warning');
  });

  it('[AK tracked] „Stand vor …“ steht in der Fußzeile der ersten Karte, nicht in der zweiten', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Farm');
    env.time.t += 7 * MIN;
    const cards = (await ask(env, '!rust tracked')).extra!.cards!;
    expect(cards[0]!.footer).toContain('Stand vor 7 min');
    expect(cards[1]!.footer ?? '').not.toContain('Stand vor');
    expect(cards[0]!.text).not.toContain('Stand vor');
  });

  it('[AK tracked] ohne Daten: Fußzeile der ersten Karte „Battlemetrics: <Grund>“', async () => {
    const first = await boot({ caps: CARDS });
    await bmWorld(first, THREE);
    await track(first, 'Anna Raid');
    await first.app.stop();
    const env = await boot({ file: first.file, auth: first.auth, bm: first.bm, caps: CARDS });
    await settle();
    const cards = (await ask(env, '!rust tracked')).extra!.cards!;
    expect(cards[0]!.title).toBe('Tracker „Raid“: 0 von 1 online');
    expect(cards[0]!.footer).toContain('Battlemetrics:');
    expect(cards[0]!.footer).toContain('noch keine Daten');
  });

  const NATO = [
    'Alpha',
    'Bravo',
    'Charlie',
    'Delta',
    'Echo',
    'Foxtrot',
    'Golf',
    'Hotel',
    'India',
    'Juliet',
    'Kilo',
    'Lima',
  ];
  async function groups(n: number) {
    const env = await boot({ caps: CARDS });
    await bmWorld(
      env,
      NATO.slice(0, n).map((name, i) => [String(3000 + i), name, 10 + i] as [string, string, number]),
    );
    for (let i = 0; i < n; i++) await track(env, `${NATO[i]} G${i + 1}`);
    return env;
  }

  it('[AK tracked >10 Gruppen] 12 Gruppen: 10 Karten, die 10. heißt „… und 3 weitere Gruppen“', async () => {
    const env = await groups(12);
    const cards = (await ask(env, '!rust tracked')).extra!.cards!;
    expect(cards).toHaveLength(10);
    for (let i = 0; i < 9; i++) expect(cards[i]!.title).toBe(`Tracker „G${i + 1}“: 1 von 1 online`);
    expect(cards[9]!.title).toBe('… und 3 weitere Gruppen');
    expect(lines(cards[1]!.text!)[0]).toMatch(/^2\. Bravo – online seit/);
  });

  it('[AK tracked >10 Gruppen] genau 10 Gruppen: 10 Gruppenkarten, keine „weitere“-Karte', async () => {
    const env = await groups(10);
    const cards = (await ask(env, '!rust tracked')).extra!.cards!;
    expect(cards).toHaveLength(10);
    expect(cards[9]!.title).toBe('Tracker „G10“: 1 von 1 online');
    expect(cards.some((c) => c.title.includes('weitere'))).toBe(false);
  });

  it('[AK tracked] „keine Spieler getrackt“ bleibt Text; ohne Battlemetrics „nicht eingerichtet“ bleibt Text', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    const a = await ask(env, '!rust tracked');
    expect(a.content).toContain('keine Spieler getrackt');
    expect(a.extra?.cards).toBeUndefined();
    const off = await boot({ caps: CARDS, noBm: true });
    const b = await ask(off, '!rust tracked');
    expect(b.content).toBe('Battlemetrics ist nicht eingerichtet');
    expect(b.extra?.cards).toBeUndefined();
  });

  it('[AK Rückfall ohne cards] tracked bleibt Text wie bisher', async () => {
    const env = await boot({ caps: [] });
    await bmWorld(env, THREE);
    await track(env, 'Anna Raid');
    const reply = await ask(env, '!rust tracked');
    expect(reply.extra?.cards).toBeUndefined();
    expect(lines(reply.content)[0]).toBe('Tracker „Raid“: 1 von 1 online');
    expect(lines(reply.content)[1]).toMatch(/^1\. Anna – online seit 1 h 30 min/);
  });
});

describe('RCP-0010-karten Meldungen bleiben Text', () => {
  it('[AK Login/Logout bleiben Text] Logout eines getrackten Spielers im Kanal events ohne Karte', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, THREE);
    await track(env, 'Bernd Raid');
    env.time.t += MIN;
    env.bm.setPlayers([pl(env, '1001', 'Anna', 91), pl(env, '1004', 'Anton', 11)]);
    await env.app.bmPoll();
    await waitMsgs(env, EV, 1);
    for (const m of env.chat.msgs(EV)) {
      expect(m.extra?.cards).toBeUndefined();
      expect(m.extra?.alarm).not.toBe(true);
      expect(m.content).toContain('Bernd');
    }
  });

  it('[AK übrige Antworten bleiben Text] Aufruf-Hinweis und Rechtefehler ohne Karte', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    const a = await ask(env, '!rust alarm', ADMIN);
    expect(a.content).toContain('!rust alarm test');
    expect(a.extra?.cards).toBeUndefined();
    const b = await ask(env, '!rust alarm test', USER);
    expect(b.content).toContain('Admins und Moderatoren');
    expect(b.extra?.cards).toBeUndefined();
  });
});

describe('RCP-0010-karten Rückfälle (Text Zeichen für Zeichen wie bisher)', () => {
  async function scenario(caps?: string[]) {
    const env = await boot({ caps });
    await bmWorld(env, THREE);
    await track(env, 'Anna Raid');
    await track(env, 'Anton Raid');
    await raid(env);
    env.time.t += 60 * SEC;
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    env.chat.say('!rust alarm test', ADMIN);
    await waitMsgs(env, ALARM, 2);
    for (const c of ['!rust status', '!rust players', '!rust tracked']) await ask(env, c);
    return env.chat;
  }
  const texts = (c: FakeChat) => ({
    sent: c.sent.map((s) => [s.id, s.channelId, s.content]),
    edits: c.edits.map((e) => [e.messageId, e.content]),
  });

  it('[AK Rückfall ohne beides] capabilities leer: kein cards, kein alarm, Text identisch zum Fake ohne capabilities', async () => {
    const reference = await scenario(undefined);
    const chat = await scenario([]);
    expect(texts(chat)).toEqual(texts(reference));
    for (const c of [reference, chat]) {
      for (const m of [...c.sent, ...c.edits]) {
        expect(m.extra?.cards).toBeUndefined();
        expect(m.extra?.alarm).not.toBe(true);
      }
    }
    const first = chat.msgs(ALARM)[0]!.content;
    expect(lines(first)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lines(first)).toContain('Online im Spiel: SteamAlice');
    expect(chat.msgs(ALARM)[1]!.content).toContain('TEST – Raid-Alarm: Test auf RustForNoobs');
  });

  it('[AK Rückfall alarms ohne cards] Text unverändert, Alarm-Nachrichten im Kanal alarme mit alarm: true, sonst nichts', async () => {
    const reference = await scenario(undefined);
    const chat = await scenario(['alarms']);
    expect(texts(chat)).toEqual(texts(reference));
    expect(chat.msgs(ALARM).length).toBeGreaterThanOrEqual(2);
    for (const m of chat.msgs(ALARM)) expect(m.extra?.alarm).toBe(true);
    for (const m of chat.sent.filter((s) => s.channelId !== ALARM)) expect(m.extra?.alarm).not.toBe(true);
    for (const m of [...chat.sent, ...chat.edits]) expect(m.extra?.cards).toBeUndefined();
  });

  it('[AK Rückfall ohne beides] Fake ohne Methode capabilities (bestehende Tests) sendet ohne extra', async () => {
    const chat = await scenario(undefined);
    expect(chat.capabilities).toBeUndefined();
    for (const m of chat.sent) expect(m.extra?.cards).toBeUndefined();
    expect(chat.msgs(ALARM)[0]!.extra?.alarm).not.toBe(true);
  });

  it('[AK Rückfall] DM ohne cards: Text wie bisher an jedes Mitglied', async () => {
    const env = await boot({ caps: [], noBm: true, noChannel: true });
    await pairing(env);
    alarm(env, ALICE);
    const pick = (fp: string) => env.chat.to(DM[fp]!).filter((c) => c.startsWith('Raid-Alarm:'));
    await vi.waitFor(() => expect(pick(ALICE)).toHaveLength(1));
    expect(lines(pick(ALICE)[0]!)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lines(pick(ALICE)[0]!)[1]).toBe(`${ALARM_TEXT} (11:00)`);
  });
});

/** Piscords zod-Regeln: text/footer mind. 1 Zeichen, Feldname/-wert und Titel nach trim nicht leer */
function valid(cards: Card[] | undefined): boolean {
  return (
    !!cards &&
    cards.every(
      (c) =>
        c.title.trim().length > 0 &&
        (c.text === undefined || c.text.length >= 1) &&
        (c.footer === undefined || c.footer.length >= 1) &&
        (c.fields ?? []).every((f) => f.name.trim().length > 0 && f.value.trim().length > 0),
    )
  );
}

describe('RCP-0010-karten Review: gültige Karten (AK „damit der Alarm nie verloren geht“)', () => {
  for (const message of ['', '\u0001\u0002\u0003', '   ']) {
    it(`[AK gültig] Raid-Alarm mit Alarmtext ${JSON.stringify(message)} kommt als gültige Karte, kein leeres text`, async () => {
      const env = await boot({ caps: CARDS, noBm: true });
      await pairing(env);
      alarm(env, ALICE, { message });
      await waitMsgs(env, ALARM, 1);
      const msg = env.chat.msgs(ALARM)[0]!;
      expect(msg.extra?.cards).toHaveLength(1);
      expect(valid(msg.extra!.cards)).toBe(true);
      expect(msg.extra?.alarm).toBe(true);
    });
  }

  it('[AK gültig] „Online im Spiel“: Name wird durch die Neutralisierung leer, die Karte bleibt gültig', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    env.relay.teams['relay-1'] = [
      { steamId: STEAM[ALICE]!, name: '<@', isOnline: true },
      { steamId: STEAM[BOB]!, name: 'SteamBob' },
    ];
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.msgs(ALARM)[0]!;
    expect(msg.extra?.cards).toHaveLength(1);
    expect(valid(msg.extra!.cards)).toBe(true);
  });

  it('[AK gültig] Name nur aus Steuerzeichen nach <@: Test-Alarm bleibt gültig', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    env.relay.teams['relay-1'] = [{ steamId: STEAM[ALICE]!, name: '<@\u0001', isOnline: true }];
    env.chat.say('!rust alarm test', ADMIN);
    await waitMsgs(env, ALARM, 1);
    expect(valid(env.chat.msgs(ALARM)[0]!.extra?.cards)).toBe(true);
  });
});

describe('RCP-0010-karten Review: Rückfall bei abgelehnten Karten (BAD_REQUEST)', () => {
  const contents = (c: FakeChat, ch: number) => c.msgs(ch).map((m) => [m.content, m.extra?.alarm === true]);

  it('[AK Rückfall] Raid-Alarm: Text wie bisher, im Kanal alarme mit alarm, Log-Zeile', async () => {
    const ref = await boot({ caps: ['alarms'], noBm: true });
    await pairing(ref);
    alarm(ref, ALICE);
    await waitMsgs(ref, ALARM, 1);

    const logs: string[] = [];
    const env = await boot({ caps: CARDS, noBm: true, rejectCards: true, logs });
    await pairing(env);
    const before = logs.length;
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(env.chat.msgs(ALARM)).toHaveLength(1);
    expect(env.chat.msgs(ALARM)[0]!.extra?.cards).toBeUndefined();
    expect(contents(env.chat, ALARM)).toEqual(contents(ref.chat, ALARM));
    expect(env.chat.msgs(ALARM)[0]!.extra?.alarm).toBe(true);
    expect(logs.length).toBeGreaterThan(before);
  });

  it('[AK Rückfall] Raid-Alarm ohne alarms: Text ohne alarm, geht nicht verloren', async () => {
    const env = await boot({ caps: ['cards'], noBm: true, rejectCards: true });
    await pairing(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const m = env.chat.msgs(ALARM)[0]!;
    expect(m.extra?.cards).toBeUndefined();
    expect(m.extra?.alarm).not.toBe(true);
    expect(lines(m.content)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });

  it('[AK Rückfall] Test-Alarm: Text wie bisher mit alarm, Log-Zeile', async () => {
    const ref = await boot({ caps: ['alarms'], noBm: true });
    await pairing(ref);
    ref.chat.say('!rust alarm test', ADMIN);
    await waitMsgs(ref, ALARM, 1);

    const logs: string[] = [];
    const env = await boot({ caps: CARDS, noBm: true, rejectCards: true, logs });
    await pairing(env);
    const before = logs.length;
    env.chat.say('!rust alarm test', ADMIN);
    await waitMsgs(env, ALARM, 1);
    expect(contents(env.chat, ALARM)).toEqual(contents(ref.chat, ALARM));
    expect(env.chat.msgs(ALARM)[0]!.extra?.cards).toBeUndefined();
    expect(logs.length).toBeGreaterThan(before);
  });

  it('[AK Rückfall] DM: Text wie bisher an jedes Mitglied, ohne alarm, Log-Zeile', async () => {
    const ref = await boot({ caps: [], noBm: true, noChannel: true });
    await pairing(ref);
    alarm(ref, ALICE);
    const pick = (e: Env, fp: string) => e.chat.to(DM[fp]!).filter((c) => c.startsWith('Raid-Alarm:'));
    await vi.waitFor(() => expect(pick(ref, ALICE)).toHaveLength(1));
    await vi.waitFor(() => expect(pick(ref, BOB)).toHaveLength(1));

    const logs: string[] = [];
    const env = await boot({ caps: CARDS, noBm: true, noChannel: true, rejectCards: true, logs });
    await pairing(env);
    const before = logs.length;
    alarm(env, ALICE);
    await vi.waitFor(() => expect(pick(env, ALICE)).toHaveLength(1));
    await vi.waitFor(() => expect(pick(env, BOB)).toHaveLength(1));
    expect(pick(env, ALICE)).toEqual(pick(ref, ALICE));
    for (const fp of [ALICE, BOB]) {
      for (const m of env.chat.msgs(DM[fp]!)) {
        expect(m.extra?.cards).toBeUndefined();
        expect(m.extra?.alarm).not.toBe(true);
      }
    }
    expect(logs.length).toBeGreaterThan(before);
  });
});

describe('RCP-0010-karten Neutralisierung von <@ in Karten', () => {
  it('[AK Neutralisierung] Alarmname, Alarmtext und Teamname enthalten kein <@ in der Karte', async () => {
    const env = await boot({ caps: CARDS, noBm: true });
    await pairing(env);
    env.relay.teams['relay-1'] = [
      { steamId: STEAM[ALICE]!, name: '<@evil:99>', isOnline: true },
      { steamId: STEAM[BOB]!, name: 'SteamBob' },
    ];
    alarm(env, ALICE, { title: '<@evil:99> Tor', message: 'Ruf <@evil:99> an' });
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.msgs(ALARM)[0]!;
    const json = JSON.stringify(msg.extra!.cards);
    expect(json).toContain('evil:99');
    expect(json).not.toContain('<@');
    // die echten Erwähnungen des Teams stehen weiter im content
    expect(mentionsOf(msg.content)).toEqual([`<@${ALICE}>`, `<@${BOB}>`]);
  });

  it('[AK Neutralisierung] Spielername von Battlemetrics in players-, tracked- und Alarm-Karte ohne <@', async () => {
    const env = await boot({ caps: CARDS });
    await bmWorld(env, [
      ['1001', '<@evil:99>', 90],
      ['1002', 'Bernd', 30],
    ]);
    await track(env, '1 Raid');
    const players = JSON.stringify((await ask(env, '!rust players')).extra!.cards);
    const tracked = JSON.stringify((await ask(env, '!rust tracked')).extra!.cards);
    const raidCard = JSON.stringify((await raid(env)).extra!.cards);
    for (const json of [players, tracked, raidCard]) {
      expect(json).toContain('evil:99');
      expect(json).not.toContain('<@');
    }
  });
});
