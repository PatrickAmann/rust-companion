// RCP-0022-events: Verhaltenstests für die Karte „Events“ (Fake-Chat mit Karten/Text, Fake-Relay, steuerbare Uhr, echte SQLite;
// Aufbau wie rcp-0014-events).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { Card, ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';
import { gridLabel } from '../packages/core/src/team.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const EV = 44;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');
const MAPSIZE = 3750;

interface Sent {
  id: number;
  channelId: number;
  content: string;
  extra?: { cards?: Card[] };
}
interface Write {
  kind: 'send' | 'edit';
  messageId: number;
  channelId: number;
  content: string;
  cards?: Card[];
}

class FakeChat {
  sent: Sent[] = [];
  writes: Write[] = [];
  deleted = new Set<number>();
  capabilities?: () => ReadonlySet<string>;
  /** wirft beim Senden in diesen Kanal */
  failSend = new Set<number>();
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: EV, name: 'rust-events', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  id = 1000;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string, extra?: { cards?: Card[] }) {
    if (this.failSend.has(channelId)) throw new Error('send kaputt');
    const id = this.id++;
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    this.writes.push({
      kind: 'send',
      messageId: id,
      channelId,
      content,
      ...(extra?.cards ? { cards: extra.cards } : {}),
    });
    return id;
  }
  async edit(messageId: number, content: string, extra?: { cards?: Card[] }) {
    if (this.deleted.has(messageId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    const channelId = this.sent.find((s) => s.id === messageId)?.channelId ?? this.oldChannel.get(messageId) ?? -1;
    this.writes.push({ kind: 'edit', messageId, channelId, content, ...(extra?.cards ? { cards: extra.cards } : {}) });
  }
  oldChannel = new Map<number, number>();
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

interface Marker {
  id?: number;
  type: string;
  x?: number;
  y?: number;
}
interface Monument {
  token: string;
  x: number;
  y: number;
}
interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const MONUMENTS: Monument[] = [
  { token: 'oil_rig_small', x: 145, y: -328 },
  { token: 'large_oil_rig', x: 4060, y: 71 },
  { token: 'airfield_display_name', x: 1000, y: 1000 },
];

const TEAM_DEFAULT = {
  leaderSteamId: STEAM[ALICE]!,
  members: [
    {
      steamId: STEAM[ALICE]!,
      name: 'SteamAlice',
      x: 1650,
      y: 1650,
      isOnline: true,
      spawnTime: T0 / 1000 - 600,
      isAlive: true,
      deathTime: 0,
    },
  ],
};

class FakeRelay {
  conns: Conn[] = [];
  /** Marker je Relay-ID */
  markers: Record<string, Marker[]> = {};
  monuments: Monument[] = MONUMENTS;
  mapSize = MAPSIZE;
  failMap = false;
  failInfo = false;
  failMarkers = false;
  /** hält getMapMarkers von relay-1 bis zum Auflösen zurück */
  holdMarkers: Promise<void> | null = null;
  /** hält das erste getInfo jeder ab dieser Nummer geöffneten Verbindung zurück */
  holdHandshake: { fromConn: number; promise: Promise<void> } | null = null;
  count(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r).length;
  }
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) {
          const h = this.holdHandshake;
          if (h && this.conns.indexOf(c) >= h.fromConn && c.requests.filter((r) => 'getInfo' in r).length === 1)
            await h.promise;
          if (this.failInfo) throw new RustPlusError('UNAVAILABLE', 'info kaputt');
          return {
            seq: 1,
            info: {
              name: 'RustForNoobs',
              map: 'Procedural Map',
              mapSize: this.mapSize,
              wipeTime: T0 / 1000 - 86400,
              players: 12,
              maxPlayers: 100,
              queuedPlayers: 0,
              seed: 1,
              salt: 2,
            },
          };
        }
        if ('getMap' in body) {
          if (this.failMap) throw new RustPlusError('UNAVAILABLE', 'map kaputt');
          return { seq: 4, map: { width: this.mapSize, height: this.mapSize, monuments: this.monuments } };
        }
        if ('getMapMarkers' in body) {
          if (this.holdMarkers && opts.serverId === 'relay-1') await this.holdMarkers;
          if (this.failMarkers) throw new RustPlusError('UNAVAILABLE', 'marker kaputt');
          return { seq: 5, mapMarkers: { markers: structuredClone(this.markers[opts.serverId] ?? []) } };
        }
        if ('getTime' in body)
          return { seq: 2, time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 } };
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: structuredClone(TEAM_DEFAULT) };
        if ('getTeamChat' in body) return { seq: 6, teamChat: { messages: [] } };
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
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

type EvApp = ReturnType<typeof createApp> & { eventsTick(): Promise<void> };
interface BootOpts {
  noEventsChannel?: boolean;
  logs?: string[];
  caps?: string[];
  file?: string;
  t?: number;
  deleted?: number[];
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0022-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.file) chat.id = 5000;
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  for (const id of o.deleted ?? []) chat.deleted.add(id);
  if (o.noEventsChannel) chat.channelList = chat.channelList.filter((c) => c.id !== EV);
  const push = new FakePush();
  const relay = new FakeRelay();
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
  } as never) as EvApp;
  await app.start();
  return { chat, push, relay, app, time, file };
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

/** Alice und Bob gekoppelt, Server gepaart und verbunden. Kein eventsTick. */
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

/** gepaart und erster Stand mit `initial` übernommen (ohne Meldung). */
async function baseline(env: Env, initial: Marker[] = [], servers = [SRV1]) {
  env.relay.markers['relay-1'] = initial;
  await pairing(env, servers);
  await env.app.eventsTick();
  await settle();
}

/** Uhr um `min` Minuten vor, Marker setzen, ein Tick. */
async function step(env: Env, markers: Marker[], min = 5, relayId = 'relay-1') {
  env.time.t += min * 60 * SEC;
  env.relay.markers[relayId] = markers;
  await env.app.eventsTick();
  await settle();
}

const CARGO = (id = 1, x = 1650, y = 1650): Marker => ({ id, type: 'CargoShip', x, y });
const HELI = (id = 2, x = 1650, y = 1650): Marker => ({ id, type: 'PatrolHelicopter', x, y });
const CH47 = (id = 3, x = 1650, y = 1650): Marker => ({ id, type: 'CH47', x, y });
const CRATE = (id = 4, x = 1650, y = 1650): Marker => ({ id, type: 'Crate', x, y });
const g = (x: number, y: number, size = MAPSIZE) => gridLabel(x, y, size)!;

const CARDS = ['cards'];
const NAMES = ['Cargo Ship', 'Patrol Helicopter', 'Chinook', 'Kiste Large Oil Rig', 'Kiste Small Oil Rig'];
const SENTENCE = 'Zeigt nur, was der Server an Rust+ meldet.';
const NEVER = 'noch nie gesehen';
const EV2 = 45;

const isCard = (w: { content: string; cards?: Card[] }) =>
  w.cards?.[0]?.title === 'Events' || w.content.startsWith('Events');
/** alle Schreibvorgänge der Events-Karte (Senden und Bearbeiten) */
const cardWrites = (env: Env) => env.chat.writes.filter(isCard);
const cardSends = (env: Env) => cardWrites(env).filter((w) => w.kind === 'send');
const cardEdits = (env: Env) => cardWrites(env).filter((w) => w.kind === 'edit');
/** letzter Stand der Karte als Feldliste (Karte oder Text) */
function fieldsOf(env: Env): { name: string; value: string }[] {
  const w = cardWrites(env).at(-1);
  expect(w).toBeDefined();
  if (w!.cards) return w!.cards[0]!.fields ?? [];
  return w!.content
    .split('\n')
    .filter((l) => l.includes(': '))
    .map((l) => ({ name: l.slice(0, l.indexOf(': ')), value: l.slice(l.indexOf(': ') + 2) }));
}
const val = (env: Env, name: string) => fieldsOf(env).find((f) => f.name === name)?.value;
const eventValues = (env: Env) => NAMES.map((n) => val(env, n));
const isCardSent = (s: Sent) => s.extra?.cards?.[0]?.title === 'Events' || s.content.startsWith('Events');
const plain = (env: Env) => env.chat.sent.filter((s) => s.channelId === EV && !isCardSent(s)).map((s) => s.content);

describe('RCP-0022-events Karte und Text', () => {
  it('[AK Zeilen] Karte „Events“ im Kanal events mit je einem Feld je Event in fester Reihenfolge, noch nie gesehen', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    const sends = cardSends(env);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.channelId).toBe(EV);
    const card = sends[0]!.cards![0]!;
    expect(card.title).toBe('Events');
    expect(card.tone).toBe('info');
    expect(card.text).toBe(SENTENCE);
    expect(card.timestamp).toBeUndefined();
    expect(card.fields!.map((f) => f.name)).toEqual(NAMES);
    expect(card.fields!.every((f) => f.value === NEVER)).toBe(true);
  });

  it('[AK Satz] Karte nennt, dass sie nur zeigt, was der Server an Rust+ meldet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    expect(cardSends(env)[0]!.cards![0]!.text).toBe(SENTENCE);
  });

  it('[AK ohne Karten] derselbe Inhalt als Text: Titel, Satz, je Feld Name: Wert', async () => {
    const env = await boot();
    await baseline(env);
    const sends = cardSends(env);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.cards).toBeUndefined();
    const lines = sends[0]!.content.split('\n');
    expect(lines[0]).toBe('Events');
    expect(lines).toContain(SENTENCE);
    for (const n of NAMES) expect(lines).toContain(`${n}: ${NEVER}`);
  });

  it('[AK ohne Karten] Fähigkeiten ohne cards ebenfalls Text', async () => {
    const env = await boot({ caps: ['alarms'] });
    await baseline(env);
    expect(cardSends(env)[0]!.cards).toBeUndefined();
    expect(val(env, 'Cargo Ship')).toBe(NEVER);
  });
});

describe.each([
  ['Karte', CARDS],
  ['Text', undefined],
])('RCP-0022-events Zeitpunkte (%s)', (_label, caps) => {
  const bootX = (o: BootOpts = {}) => boot({ ...(caps ? { caps } : {}), ...o });

  it('[AK aktiv/zuletzt] Event erscheint: aktiv seit HH:MM mit dem Zeitpunkt des Erscheinens', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO()], 5);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:05');
    expect(eventValues(env).slice(1)).toEqual([NEVER, NEVER, NEVER, NEVER]);
  });

  it('[AK aktiv/zuletzt] Event verschwindet: zuletzt DD.MM. HH:MM mit dem Zeitpunkt des Erscheinens', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO()], 5);
    await step(env, [], 10);
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:05');
  });

  it('[AK aktiv/zuletzt] Erscheint das Event erneut, gilt der neue Zeitpunkt', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [HELI()], 5);
    await step(env, [], 5);
    await step(env, [HELI()], 20);
    expect(val(env, 'Patrol Helicopter')).toBe('aktiv seit 11:30');
    await step(env, [], 5);
    expect(val(env, 'Patrol Helicopter')).toBe('zuletzt 07.12. 11:30');
  });

  it('[AK Events] alle fünf Events lassen sich aktivieren', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO(1), HELI(2), CH47(3), CRATE(4, 4070, 80), CRATE(5, 150, -320)], 5);
    expect(eventValues(env)).toEqual(Array(5).fill('aktiv seit 11:05'));
  });

  it('[AK Oil Rig] Kisten zählen nur an der jeweiligen Oil Rig (≤ 200 m)', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CRATE(4, 4260, 71), CRATE(5, 1650, 1650), CRATE(6, 1000, 1000), CRATE(7, 150, 80)], 5);
    expect(val(env, 'Kiste Large Oil Rig')).toBe('aktiv seit 11:05');
    expect(val(env, 'Kiste Small Oil Rig')).toBe(NEVER);
  });

  it('[AK Oil Rig] Kiste 250 m von der Large Oil Rig zählt nicht', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CRATE(4, 4060, 321)], 5);
    expect(val(env, 'Kiste Large Oil Rig')).toBe(NEVER);
  });

  it('[Schnittstelle erster Stand] Event im ersten Stand: Zeitpunkt = now(), aktiv seit dann', async () => {
    const env = await bootX();
    await baseline(env, [CARGO(), HELI()]);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:00');
    expect(val(env, 'Patrol Helicopter')).toBe('aktiv seit 11:00');
    await step(env, [], 5);
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:00');
  });

  it('[Schnittstelle aktiv] unverändert aktives Event behält „aktiv seit“ in Folgeticks', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO(1, 1000, 1000)], 5);
    await step(env, [CARGO(1, 1100, 1100)], 30);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:05');
  });

  it('[Schnittstelle Zeitzone] Zeiten in der Zeitzone der App', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO()], 75);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 12:15');
  });

  it('[AK Einzelmeldungen] bleiben unverändert als Text neben der Karte', async () => {
    const env = await bootX();
    await baseline(env);
    await step(env, [CARGO(1, 1650, 1650)], 5);
    const first = `11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`;
    expect(plain(env)).toEqual([first]);
    expect(env.chat.sent.filter((s) => s.channelId === EV && !isCardSent(s) && s.extra?.cards)).toEqual([]);
    await step(env, [], 5);
    expect(plain(env)).toEqual([first, '11:10 Cargo Ship hat die Karte verlassen']);
  });
});

describe('RCP-0022-events Server und Neustart', () => {
  it('[AK je Server] Zeitpunkte gelten je Server: anderer Server zeigt noch nie gesehen, erster behält seinen', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env, [], [SRV1, SRV2]);
    await step(env, [CARGO()], 5);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:05');
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    await step(env, [], 5, 'relay-2');
    expect(val(env, 'Cargo Ship')).toBe(NEVER);
    useServer(env, 1);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-1')).toBe(true));
    await settle();
    await step(env, [], 5, 'relay-1');
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:05');
  });

  it('[AK Neustart] Zeitpunkte bleiben über Neustart erhalten, Nachricht wird weiter bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    await step(env, [CARGO()], 5);
    await step(env, [HELI()], 5);
    const first = cardSends(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, t: T0 + 3600 * SEC });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    env2.relay.markers['relay-1'] = [];
    await env2.app.eventsTick();
    await settle();
    expect(val(env2, 'Cargo Ship')).toBe('zuletzt 07.12. 11:05');
    expect(val(env2, 'Patrol Helicopter')).toBe('zuletzt 07.12. 11:10');
    expect(cardSends(env2)).toEqual([]);
    expect(cardEdits(env2).length).toBeGreaterThanOrEqual(1);
    expect(cardEdits(env2).every((e) => e.messageId === first.messageId)).toBe(true);
  });

  it('[Schnittstelle erster Stand] nach Neustart: aktives Event mit gemerktem Zeitpunkt, „aktiv seit“ ab erster Sicht der Verbindung', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    await step(env, [CARGO()], 5);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, t: T0 + 3600 * SEC });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    env2.relay.markers['relay-1'] = [CARGO()];
    await env2.app.eventsTick();
    await settle();
    expect(val(env2, 'Cargo Ship')).toBe('aktiv seit 12:00');
    env2.time.t += 5 * 60 * SEC;
    env2.relay.markers['relay-1'] = [];
    await env2.app.eventsTick();
    await settle();
    expect(val(env2, 'Cargo Ship')).toBe('zuletzt 07.12. 11:05');
  });

  it('[AK gelöschte Nachricht] gemerkte Nachricht nach Neustart fehlt: neue Karte, danach wird diese bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    const first = cardSends(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, deleted: [first.messageId], t: T0 + 3600 * SEC });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    env2.relay.markers['relay-1'] = [CARGO()];
    await env2.app.eventsTick();
    await settle();
    expect(cardSends(env2)).toHaveLength(1);
    const fresh = cardSends(env2)[0]!;
    expect(fresh.messageId).not.toBe(first.messageId);
    expect(fresh.channelId).toBe(EV);
    env2.time.t += 5 * 60 * SEC;
    env2.relay.markers['relay-1'] = [];
    await env2.app.eventsTick();
    await settle();
    expect(cardSends(env2)).toHaveLength(1);
    expect(cardEdits(env2).at(-1)!.messageId).toBe(fresh.messageId);
  });

  it('[AK gelöschte Nachricht] Bearbeiten wirft im Betrieb: neue Karte, danach wird diese bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    const first = cardSends(env)[0]!;
    env.chat.deleted.add(first.messageId);
    await step(env, [CARGO()], 5);
    expect(cardSends(env)).toHaveLength(2);
    const fresh = cardSends(env)[1]!;
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:05');
    await step(env, [], 5);
    expect(cardSends(env)).toHaveLength(2);
    expect(cardEdits(env).at(-1)!.messageId).toBe(fresh.messageId);
  });

  it('[AK Kanalwechsel] anderer Kanal der Rolle events: neue Karte dort, die alte wird nicht mehr bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    const first = cardSends(env)[0]!;
    env.chat.channelList = env.chat.channelList.filter((c) => c.id !== EV);
    env.chat.channelList.push({ id: EV2, name: 'rust-events', kind: 'text' });
    await step(env, [CARGO()], 5);
    const sends = cardSends(env);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.channelId).toBe(EV2);
    await step(env, [], 5);
    expect(cardSends(env)).toHaveLength(2);
    expect(cardEdits(env).every((e) => e.messageId !== first.messageId)).toBe(true);
    expect(cardEdits(env).at(-1)!.messageId).toBe(sends[1]!.messageId);
  });
});

describe('RCP-0022-events Bearbeiten, Verbindung, Kanal', () => {
  it('[AK Bearbeiten] Änderung wird bearbeitet, nicht neu gesendet', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    await step(env, [CARGO()], 5);
    await step(env, [], 5);
    expect(cardSends(env)).toHaveLength(1);
    expect(cardEdits(env)).toHaveLength(2);
    expect(cardEdits(env).every((e) => e.messageId === cardSends(env)[0]!.messageId)).toBe(true);
  });

  it('[Schnittstelle Nachricht] unveränderter Inhalt: weder Bearbeiten noch Senden', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env);
    await step(env, [CARGO(1, 1000, 1000)], 5);
    const n = cardWrites(env).length;
    await step(env, [CARGO(1, 1100, 1100)], 1);
    await step(env, [CARGO(1, 1200, 1200)], 1);
    expect(cardWrites(env)).toHaveLength(n);
  });

  it('[Schnittstelle Nachricht] ohne Karten: Bearbeiten ebenfalls nur bei Änderung', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [], 5);
    await step(env, [], 5);
    expect(cardSends(env)).toHaveLength(1);
    expect(cardEdits(env)).toEqual([]);
    await step(env, [CARGO()], 5);
    expect(cardEdits(env)).toHaveLength(1);
  });

  it('[Schnittstelle Karte] ohne Verbindung: Feld Rust+ mit Grund (warning), aktive Events gelten als nicht aktiv', async () => {
    const env = await boot({ caps: CARDS });
    await baseline(env, [CARGO()]);
    expect(val(env, 'Cargo Ship')).toBe('aktiv seit 11:00');
    env.relay.open()[0]!.events.status('closed', 'offline');
    await settle();
    env.time.t += 5 * 60 * SEC;
    await env.app.eventsTick();
    await settle();
    const card = cardWrites(env).at(-1)!.cards![0]!;
    expect(card.fields!.some((f) => f.name.startsWith('Rust+'))).toBe(true);
    expect(card.tone).toBe('warning');
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:00');
    expect(card.fields!.slice(0, 5).map((f) => f.name)).toEqual(NAMES);
  });

  it('[Schnittstelle Ohne Karten] ohne Verbindung: Zeile mit Rust+ im Text', async () => {
    const env = await boot();
    await baseline(env, [CARGO()]);
    env.relay.open()[0]!.events.status('closed', 'offline');
    await settle();
    env.time.t += 5 * 60 * SEC;
    await env.app.eventsTick();
    await settle();
    expect(
      cardWrites(env)
        .at(-1)!
        .content.split('\n')
        .some((l) => l.startsWith('Rust+')),
    ).toBe(true);
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:00');
  });

  it('[AK Zeitpunkte] ohne Kanal events keine Nachricht, Zeitpunkte werden trotzdem gemerkt', async () => {
    const env = await boot({ caps: CARDS, noEventsChannel: true });
    await baseline(env);
    await step(env, [CARGO()], 5);
    await step(env, [], 5);
    expect(cardWrites(env)).toEqual([]);
    env.chat.channelList.push({ id: EV, name: 'rust-events', kind: 'text' });
    await step(env, [], 5);
    expect(cardSends(env)).toHaveLength(1);
    expect(val(env, 'Cargo Ship')).toBe('zuletzt 07.12. 11:05');
  });

  it('[Schnittstelle] ohne aktiven Server: nichts', async () => {
    const env = await boot({ caps: CARDS });
    await env.app.eventsTick();
    await settle();
    expect(env.chat.writes).toEqual([]);
  });
});
