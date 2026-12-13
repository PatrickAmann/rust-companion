// RCP-0019-karte: Verhaltenstests für das Karten-Modul (`!rust karte`, Kartenbild im Kanal info).
// Fake-Chat mit `upload`/`delete`, Fake-Relay mit getInfo/getMap/getTeamInfo/getMapMarkers, steuerbare Uhr, echte SQLite,
// echtes `renderMap` für den Vergleich der hochgeladenen Bytes (Aufbau wie rcp-0014-events und rcp-0011-info).
import { createCanvas } from '@napi-rs/canvas';
import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { renderMap } from '../apps/bot/src/mapimage.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const INFO = 40;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');
const MAPSIZE = 3750;
const IMG = 400;
const MARGIN = 40;

function smallJpeg(): Buffer {
  const c = createCanvas(IMG, IMG);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(60,110,160)';
  ctx.fillRect(0, 0, IMG, IMG);
  return Buffer.from(c.toBuffer('image/jpeg', 90));
}
const JPG = smallJpeg();

interface Card {
  title: string;
  text?: string;
  fields?: { name: string; value: string; wide?: true }[];
  footer?: string;
  timestamp?: number;
  tone?: string;
  image?: string;
}
interface Extra {
  cards?: Card[];
  alarm?: boolean;
  attachments?: string[];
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
interface Upload {
  channelId: number;
  name: string;
  mime: string;
  data: Uint8Array;
  id: string;
}

class FakeChat {
  sent: Sent[] = [];
  edits: Edit[] = [];
  uploads: Upload[] = [];
  /** Reihenfolge von Senden und Löschen: `send:<id>` / `delete:<id>` */
  log: string[] = [];
  deleteCalls: number[] = [];
  capabilities?: () => ReadonlySet<string>;
  /** Fehlercode beim Löschen je Nachrichten-ID */
  deleteErrors = new Map<number, string>();
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: INFO, name: 'rust-info', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id: number;
  private up = 0;
  constructor(idStart = 1000) {
    this.id = idStart;
  }
  async connect() {}
  async close() {}
  /** Upload wirft */
  failUpload = false;
  /** Senden von Nachrichten mit Anhang wirft */
  failSendAttachment = false;
  uploadDelay = 0;
  inFlight = 0;
  maxInFlight = 0;
  async upload(channelId: number, file: { name: string; mime: string; data: Uint8Array }) {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.uploadDelay) await sleep(this.uploadDelay);
      if (this.failUpload) throw new Error('upload kaputt');
      const id = `att-${this.id}-${++this.up}`;
      this.uploads.push({ channelId, ...file, id });
      return id;
    } finally {
      this.inFlight--;
    }
  }
  async send(channelId: number, content: string, extra?: Extra) {
    if (this.failSendAttachment && (extra?.attachments?.length ?? 0) > 0) throw new Error('send kaputt');
    const id = this.id++;
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    this.log.push(`send:${id}`);
    return id;
  }
  async edit(messageId: number, content: string, extra?: Extra) {
    const m = this.sent.find((s) => s.id === messageId);
    if (!m) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.edits.push({ messageId, content, ...(extra ? { extra } : {}) });
    m.content = content;
    if (extra?.cards) m.extra = { ...m.extra, cards: extra.cards };
  }
  async delete(messageId: number) {
    this.deleteCalls.push(messageId);
    this.log.push(`delete:${messageId}`);
    const code = this.deleteErrors.get(messageId);
    if (code) throw Object.assign(new Error(code), { code });
    const i = this.sent.findIndex((s) => s.id === messageId);
    if (i < 0) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.sent.splice(i, 1);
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
interface TeamMember {
  steamId: string;
  name: string;
  x: number;
  y: number;
  isOnline: boolean;
  spawnTime: number;
  isAlive: boolean;
  deathTime: number;
}
interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const MONUMENTS: Monument[] = [
  { token: 'oil_rig_small', x: 2000, y: 2000 },
  { token: 'large_oil_rig', x: 500, y: 3000 },
  { token: 'airfield_display_name', x: 1000, y: 1000 },
];
const member = (o: Partial<TeamMember> = {}): TeamMember => ({
  steamId: STEAM[ALICE]!,
  name: 'SteamAlice',
  x: 1650,
  y: 1650,
  isOnline: true,
  spawnTime: T0 / 1000 - 600,
  isAlive: true,
  deathTime: 0,
  ...o,
});

class FakeRelay {
  conns: Conn[] = [];
  markers: Record<string, Marker[]> = {};
  team: TeamMember[] = [member()];
  failMap = false;
  failTeam = false;
  failMarkers = false;
  autoConnect = true;
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) {
          return {
            seq: 1,
            info: {
              name: opts.serverId === 'relay-2' ? 'Zweiter Server' : 'RustForNoobs',
              map: 'Procedural Map',
              mapSize: MAPSIZE,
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
          return {
            seq: 4,
            map: { width: IMG, height: IMG, jpgImage: JPG, oceanMargin: MARGIN, monuments: MONUMENTS },
          };
        }
        if ('getMapMarkers' in body) {
          if (this.failMarkers) throw new RustPlusError('UNAVAILABLE', 'marker kaputt');
          return { seq: 5, mapMarkers: { markers: structuredClone(this.markers[opts.serverId] ?? []) } };
        }
        if ('getTeamInfo' in body) {
          if (this.failTeam) throw new RustPlusError('UNAVAILABLE', 'team kaputt');
          return { seq: 3, teamInfo: { leaderSteamId: STEAM[ALICE]!, members: structuredClone(this.team) } };
        }
        if ('getTime' in body)
          return { seq: 2, time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 } };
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
  count(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r).length;
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

type MapApp = ReturnType<typeof createApp> & { mapTick(): Promise<void> };
interface BootOpts {
  file?: string;
  caps?: string[];
  noInfoChannel?: boolean;
  noAutoConnect?: boolean;
  chat?: FakeChat;
}
async function boot(o: BootOpts = {}) {
  const time = { t: T0 };
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0019-')), 'rc.sqlite');
  const chat = o.chat ?? new FakeChat();
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  if (o.noInfoChannel) chat.channelList = chat.channelList.filter((c) => c.id !== INFO);
  const push = new FakePush();
  const relay = new FakeRelay();
  if (o.noAutoConnect) relay.autoConnect = false;
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: () => {},
    db: openDb(file),
    auth: new FakeAuth(),
    push,
    relay,
    renderMap,
  } as never) as MapApp;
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

/** Alice und Bob gekoppelt, Server gepaart und verbunden. Die Uhr steht danach 2 s nach T0 (11:00). */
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

const CARDS = ['cards'];
/** Nachrichten mit dem Kartenbild (Titel „Karte: …“ bzw. Text „Karte: …“), ohne Server-/Team-Karten und Antworten */
const mapMsgs = (env: Env, ch: number) =>
  env.chat.msgs(ch).filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Karte: ') || m.content.startsWith('Karte: '));
/** Nachrichten mit Anhang im Kanal (Antworten auf `!rust karte`) */
const withAttachment = (env: Env, ch: number) =>
  env.chat.msgs(ch).filter((m) => (m.extra?.attachments ?? []).length > 0);
const cardOf = (m: Sent | Edit): Card => {
  const cards = m.extra?.cards;
  expect(cards).toBeDefined();
  expect(cards).toHaveLength(1);
  return cards![0]!;
};
const fieldMap = (c: Card) => Object.fromEntries((c.fields ?? []).map((f) => [f.name, f.value]));
const textOf = (m: Sent | Edit) => {
  const c = m.extra?.cards?.[0];
  return [m.content, c?.title, c?.text, ...(c?.fields ?? []).map((f) => `${f.name}: ${f.value}`)].join('\n');
};
const disconnect = async (env: Env, reason = 'server offline') => {
  env.relay.open()[0]!.events.status('closed', reason);
  await settle();
};
const tick = async (env: Env) => {
  await env.app.mapTick();
  await settle();
};
async function firstMap(env: Env) {
  await vi.waitFor(() => expect(mapMsgs(env, INFO).length).toBeGreaterThanOrEqual(1));
  await settle();
  return mapMsgs(env, INFO)[0]!;
}
const isJpeg = (d: Uint8Array) => d[0] === 0xff && d[1] === 0xd8;

describe('RCP-0019-karte !rust karte', () => {
  it('[AK Befehl] im Kanal: Bild hochgeladen, eine Nachricht im selben Kanal mit dem Anhang (Karte)', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
    const msg = withAttachment(env, CH)[0]!;
    expect(env.chat.uploads).toHaveLength(1);
    const up = env.chat.uploads[0]!;
    expect(up.channelId).toBe(CH);
    expect(up.mime).toBe('image/jpeg');
    expect(up.name).toBe('karte-1100.jpg');
    expect(isJpeg(up.data)).toBe(true);
    const card = cardOf(msg);
    expect(card.title).toBe('Karte: RustForNoobs');
    expect(card.image).toBe(up.id);
    expect(msg.extra!.attachments).toEqual([up.id]);
    expect(card.footer).toBe('Stand 11:00');
    expect(card.tone).toBe('info');
  });

  it('[AK Befehl] per DM: Antwort in der DM, nicht im Kanal', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.say('!rust karte', ALICE, true);
    await vi.waitFor(() => expect(withAttachment(env, DM[ALICE]!)).toHaveLength(1));
    expect(env.chat.uploads[0]!.channelId).toBe(DM[ALICE]);
    expect(withAttachment(env, CH)).toEqual([]);
  });

  it('[AK Befehl] auch ein Mitglied ohne Admin-Rolle bekommt das Bild (Rolle user)', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.say('!rust karte', BOB, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
  });

  it('[AK Text/Karte] ohne cards: Text „Karte: <Server> · Stand HH:MM“ mit dem Bild als Anhang', async () => {
    const env = await boot({ noInfoChannel: true });
    await pairing(env);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
    const msg = withAttachment(env, CH)[0]!;
    expect(msg.content).toBe('Karte: RustForNoobs · Stand 11:00');
    expect(msg.extra?.cards).toBeUndefined();
    expect(msg.extra!.attachments).toEqual([env.chat.uploads[0]!.id]);
    expect(env.chat.uploads[0]!.name).toBe('karte-1100.jpg');
  });

  it('[AK Stand] Uhrzeit des Stands folgt der Uhr der App (Dateiname und Footer)', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.time.t += 23 * 60 * SEC + 5 * SEC; // 11:23
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
    expect(env.chat.uploads[0]!.name).toBe('karte-1123.jpg');
    expect(cardOf(withAttachment(env, CH)[0]!).footer).toBe('Stand 11:23');
  });

  it('[AK Inhalt] Bild enthält Team (online, offline, tot) und Marker; Kisten nur an Oil Rigs (≤ 200 m)', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    env.relay.team = [
      member({ steamId: STEAM[ALICE]!, name: 'SteamAlice', x: 1650, y: 1650, isOnline: true, isAlive: true }),
      member({ steamId: STEAM[BOB]!, name: 'SteamBob', x: 800, y: 2500, isOnline: false, isAlive: true }),
      member({ steamId: '76561198000000003', name: 'Carol', x: 2800, y: 500, isOnline: true, isAlive: false }),
    ];
    env.relay.markers['relay-1'] = [
      { id: 1, type: 'CargoShip', x: 1000, y: 1000 },
      { id: 2, type: 'PatrolHelicopter', x: 3000, y: 1000 },
      { id: 3, type: 'CH47', x: 3000, y: 3000 },
      { id: 4, type: 'Crate', x: 2100, y: 2000 }, // 100 m vom Oil Rig
      { id: 5, type: 'Crate', x: 3500, y: 3500 }, // weit weg: nicht gezeichnet
      { id: 6, type: 'Explosion', x: 400, y: 400 }, // nicht gezeichnet
      { id: 7, type: 'VendingMachine', x: 100, y: 100 }, // nicht gezeichnet
    ];
    await pairing(env);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.uploads).toHaveLength(1));
    const expected = await renderMap({
      jpg: JPG,
      width: IMG,
      height: IMG,
      oceanMargin: MARGIN,
      mapSize: MAPSIZE,
      team: [
        { name: 'SteamAlice', x: 1650, y: 1650, online: true, alive: true },
        { name: 'SteamBob', x: 800, y: 2500, online: false, alive: true },
        { name: 'Carol', x: 2800, y: 500, online: true, alive: false },
      ],
      markers: [
        { kind: 'cargo', x: 1000, y: 1000 },
        { kind: 'heli', x: 3000, y: 1000 },
        { kind: 'chinook', x: 3000, y: 3000 },
        { kind: 'crate', x: 2100, y: 2000 },
      ],
    });
    expect(Buffer.from(env.chat.uploads[0]!.data).equals(Buffer.from(expected))).toBe(true);
  });

  it('[AK Inhalt] Kiste an large_oil_rig (≤ 200 m) wird gezeichnet, Kiste 300 m entfernt nicht', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    env.relay.markers['relay-1'] = [
      { id: 4, type: 'Crate', x: 500, y: 3150 },
      { id: 5, type: 'Crate', x: 2300, y: 2000 },
    ];
    await pairing(env);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.uploads).toHaveLength(1));
    const expected = await renderMap({
      jpg: JPG,
      width: IMG,
      height: IMG,
      oceanMargin: MARGIN,
      mapSize: MAPSIZE,
      team: [{ name: 'SteamAlice', x: 1650, y: 1650, online: true, alive: true }],
      markers: [{ kind: 'crate', x: 500, y: 3150 }],
    });
    expect(Buffer.from(env.chat.uploads[0]!.data).equals(Buffer.from(expected))).toBe(true);
  });

  it('[AK Daten] getMap wird je Verbindung einmal gemerkt, Team und Marker je Bild frisch', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    const markersBefore = env.relay.count('getMapMarkers');
    const teamBefore = env.relay.count('getTeamInfo');
    for (let i = 0; i < 2; i++) {
      env.chat.say('!rust karte', ALICE, false, CH);
      await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(i + 1));
    }
    expect(env.relay.conns.flatMap((c) => c.requests).filter((r) => 'getMap' in r)).toHaveLength(1);
    expect(env.relay.count('getMapMarkers') - markersBefore).toBe(2);
    expect(env.relay.count('getTeamInfo') - teamBefore).toBeGreaterThanOrEqual(2);
  });

  it('[AK Daten] neue Verbindung (Serverwechsel) holt getMap erneut und zeigt den neuen Servernamen', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env, [SRV1, SRV2]);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
    useServer(env, 2);
    await settle();
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(2));
    expect(cardOf(withAttachment(env, CH)[1]!).title).toBe('Karte: Zweiter Server');
    const second = env.relay.conns.find((c) => c.opts.serverId === 'relay-2')!;
    expect(second.requests.filter((r) => 'getMap' in r)).toHaveLength(1);
  });

  it('[AK ohne Verbindung] kein Server gekoppelt: „Keine Karte: <Grund>“, kein Upload', async () => {
    const env = await boot({ noInfoChannel: true });
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
    expect(env.chat.msgs(CH).at(-1)!.content).toBe('Keine Karte: kein Server gekoppelt');
    expect(env.chat.uploads).toEqual([]);
  });

  it('[AK ohne Verbindung] Verbindung weg: Grund aus der Statuszeile „Rust+: …“', async () => {
    const env = await boot({ noInfoChannel: true });
    await pairing(env);
    await disconnect(env, 'server offline');
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
    expect(env.chat.msgs(CH).at(-1)!.content).toBe('Keine Karte: nicht verbunden: server offline');
    expect(env.chat.uploads).toEqual([]);
  });

  it('[AK ohne Verbindung] per DM ebenfalls Grund in der DM', async () => {
    const env = await boot({ noInfoChannel: true });
    env.chat.say('!rust karte', ALICE, true);
    await vi.waitFor(() => expect(env.chat.msgs(DM[ALICE]!).length).toBeGreaterThan(0));
    expect(env.chat.msgs(DM[ALICE]!).at(-1)!.content).toBe('Keine Karte: kein Server gekoppelt');
  });

  it.each(['failMap', 'failTeam', 'failMarkers'] as const)(
    '[AK Fehler] %s: „Keine Karte: Server antwortet nicht“, kein Upload',
    async (which) => {
      const env = await boot({ noInfoChannel: true });
      await pairing(env);
      env.relay[which] = true;
      env.chat.say('!rust karte', ALICE, false, CH);
      await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
      expect(env.chat.msgs(CH).at(-1)!.content).toBe('Keine Karte: Server antwortet nicht');
      expect(env.chat.uploads).toEqual([]);
    },
  );
});

describe('RCP-0019-karte Kanal info', () => {
  it('[AK Info-Kanal] nach connected steht ein Kartenbild im Kanal info (Karte mit image und attachments)', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const msg = await firstMap(env);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    const card = cardOf(msg);
    expect(card.title).toBe('Karte: RustForNoobs');
    expect(card.tone).toBe('info');
    expect(card.footer).toBe('Stand 11:00');
    expect(card.image).toBeDefined();
    expect(msg.extra!.attachments).toEqual([card.image]);
    const up = env.chat.uploads.find((u) => u.id === card.image)!;
    expect(up.channelId).toBe(INFO);
    expect(up.mime).toBe('image/jpeg');
    expect(up.name).toBe('karte-1100.jpg');
  });

  it('[AK Text] ohne cards im Kanal info: Text mit Bild als Anhang', async () => {
    const env = await boot();
    await pairing(env);
    const msg = await firstMap(env);
    expect(msg.content).toBe('Karte: RustForNoobs · Stand 11:00');
    expect(msg.extra?.cards).toBeUndefined();
    expect(msg.extra!.attachments).toHaveLength(1);
  });

  it('[AK Info-Kanal] Tick: neue Nachricht zuerst senden, dann die alte löschen; immer nur ein Kartenbild', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.time.t += 5 * 60 * SEC;
    env.chat.log.length = 0;
    await tick(env);
    const now = mapMsgs(env, INFO);
    expect(now).toHaveLength(1);
    expect(now[0]!.id).not.toBe(first.id);
    expect(env.chat.log).toEqual([`send:${now[0]!.id}`, `delete:${first.id}`]);
    expect(cardOf(now[0]!).footer).toBe('Stand 11:05');
    expect(env.chat.uploads.at(-1)!.name).toBe('karte-1105.jpg');
    expect(cardOf(now[0]!).image).toBe(env.chat.uploads.at(-1)!.id);
  });

  it('[AK Info-Kanal] mehrere Ticks: weiterhin genau ein Kartenbild, jedes Mal die vorige gelöscht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstMap(env);
    for (let i = 0; i < 3; i++) {
      env.time.t += 5 * 60 * SEC;
      await tick(env);
      expect(mapMsgs(env, INFO)).toHaveLength(1);
    }
  });

  it.each(['NOT_FOUND', 'FORBIDDEN'])(
    '[AK Info-Kanal] Löschen der alten Nachricht schlägt mit %s fehl: gilt als gelöscht, die neue wird gemerkt',
    async (code) => {
      const env = await boot({ caps: CARDS });
      await pairing(env);
      const first = await firstMap(env);
      env.chat.deleteErrors.set(first.id, code);
      env.time.t += 5 * 60 * SEC;
      await tick(env);
      const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
      expect(second).toBeDefined();
      env.time.t += 5 * 60 * SEC;
      await tick(env);
      // die zweite wurde gemerkt und gelöscht, die erste nicht erneut versucht
      expect(env.chat.deleteCalls.filter((id) => id === first.id)).toHaveLength(1);
      expect(env.chat.deleteCalls).toContain(second.id);
      expect(mapMsgs(env, INFO).filter((m) => m.id === second.id)).toEqual([]);
    },
  );

  it('[AK Info-Kanal] ohne Verbindung: kein neues Bild, die Nachricht wird bearbeitet (Grund, warning, gleiches Bild)', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    const image = cardOf(first).image;
    const uploads = env.chat.uploads.length;
    const sentCount = env.chat.sent.length;
    await disconnect(env, 'server offline');
    env.time.t += 5 * 60 * SEC;
    await tick(env);
    expect(env.chat.uploads).toHaveLength(uploads);
    expect(env.chat.sent).toHaveLength(sentCount);
    expect(env.chat.deleteCalls).toEqual([]);
    const edit = env.chat.edits.filter((e) => e.messageId === first.id).at(-1)!;
    expect(edit).toBeDefined();
    const card = cardOf(edit);
    expect(card.title).toBe('Karte: RustForNoobs');
    expect(card.image).toBe(image);
    expect(card.tone).toBe('warning');
    expect(fieldMap(card)['Rust+']).toContain('server offline');
  });

  it('[AK Info-Kanal] ohne Verbindung und ohne cards: Text mit Grund, kein neues Bild', async () => {
    const env = await boot();
    await pairing(env);
    const first = await firstMap(env);
    const uploads = env.chat.uploads.length;
    await disconnect(env, 'server offline');
    env.time.t += 5 * 60 * SEC;
    await tick(env);
    expect(env.chat.uploads).toHaveLength(uploads);
    const edit = env.chat.edits.filter((e) => e.messageId === first.id).at(-1)!;
    expect(edit).toBeDefined();
    expect(textOf(edit)).toContain('server offline');
    expect(textOf(edit)).toContain('Karte: RustForNoobs');
  });

  it('[AK Info-Kanal] ohne Verbindung und ohne gemerkte Nachricht passiert nichts', async () => {
    const env = await boot({ caps: CARDS, noAutoConnect: true });
    await pairing(env);
    await tick(env);
    expect(mapMsgs(env, INFO)).toEqual([]);
    expect(env.chat.uploads).toEqual([]);
    expect(env.chat.edits).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
  });

  it('[AK Info-Kanal] Neustart mit gemerkter Nachricht und Verbindung: neues Bild, die gemerkte alte wird gelöscht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    await env.app.stop();
    const chat2 = new FakeChat(5000);
    chat2.sent = structuredClone(env.chat.sent);
    const env2 = await boot({ caps: CARDS, file: env.file, chat: chat2 });
    await vi.waitFor(() => expect(env2.chat.uploads.length).toBeGreaterThanOrEqual(1));
    await settle();
    await tick(env2);
    const now = mapMsgs(env2, INFO);
    expect(now).toHaveLength(1);
    expect(now[0]!.id).toBeGreaterThanOrEqual(5000);
    expect(env2.chat.deleteCalls).toContain(first.id);
  });

  it('[AK Info-Kanal] Neustart ohne Verbindung: die gemerkte Nachricht wird bearbeitet (Grund), kein neues Bild', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    await env.app.stop();
    const chat2 = new FakeChat(5000);
    chat2.sent = structuredClone(env.chat.sent);
    const env2 = await boot({ caps: CARDS, file: env.file, chat: chat2, noAutoConnect: true });
    await settle();
    await env2.app.mapTick().catch(() => {});
    await settle();
    expect(env2.chat.uploads).toEqual([]);
    expect(mapMsgs(env2, INFO).map((m) => m.id)).toEqual([first.id]);
    const edit = env2.chat.edits.filter((e) => e.messageId === first.id).at(-1)!;
    expect(edit).toBeDefined();
    expect(cardOf(edit).tone).toBe('warning');
    expect(cardOf(edit).image).toBe(cardOf(first).image);
  });

  it('[AK Info-Kanal] Serverwechsel: neues Bild des neuen Servers, weiterhin nur ein Kartenbild', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env, [SRV1, SRV2]);
    const first = await firstMap(env);
    useServer(env, 2);
    await vi.waitFor(() =>
      expect(mapMsgs(env, INFO).some((m) => cardOf(m).title === 'Karte: Zweiter Server')).toBe(true),
    );
    await settle();
    await tick(env);
    const now = mapMsgs(env, INFO);
    expect(now).toHaveLength(1);
    expect(cardOf(now[0]!).title).toBe('Karte: Zweiter Server');
    expect(now[0]!.id).not.toBe(first.id);
  });

  it('[AK Info-Kanal] ohne Kanal info: nichts hochgeladen oder gesendet', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    await tick(env);
    expect(env.chat.uploads).toEqual([]);
    expect(env.chat.sent.filter((s) => textOf(s).includes('Karte: '))).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
  });

  it('[AK Info-Kanal] Kanalzuordnung per !rust setup info gilt für das Kartenbild', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.say('!rust setup info', ADMIN, false, CH);
    await settle();
    await tick(env);
    expect(mapMsgs(env, CH).length).toBeGreaterThanOrEqual(1);
    expect(env.chat.uploads.some((u) => u.channelId === CH)).toBe(true);
  });
});

/** Tick, der Fehler schlucken darf (der Aufrufer prüft nur die Nachwirkungen) */
const tickQuiet = async (env: Env) => {
  await env.app.mapTick().catch(() => {});
  await settle();
};

describe('RCP-0019-karte Klarstellungen: Fehlerpfade im Kanal info', () => {
  it.each(['failTeam'] as const)(
    '[Klarstellung Tick-Fehler] %s wirft: kein Upload, keine neue Nachricht, nichts gelöscht, alte bleibt gemerkt',
    async (which) => {
      const env = await boot({ caps: CARDS });
      await pairing(env);
      const first = await firstMap(env);
      const uploads = env.chat.uploads.length;
      env.relay[which] = true;
      env.time.t += 5 * 60 * SEC;
      await tickQuiet(env);
      expect(env.chat.uploads).toHaveLength(uploads);
      expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([first.id]);
      expect(env.chat.deleteCalls).toEqual([]);
      // der nächste gelungene Tick ersetzt genau die alte Nachricht
      env.relay[which] = false;
      env.time.t += 5 * 60 * SEC;
      await tickQuiet(env);
      expect(mapMsgs(env, INFO)).toHaveLength(1);
      expect(env.chat.deleteCalls).toEqual([first.id]);
    },
  );

  it('[Klarstellung Tick-Fehler] getMap wirft schon beim ersten Mal: kein Upload, keine Nachricht', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.failMap = true;
    await pairing(env);
    await tickQuiet(env);
    expect(env.chat.uploads).toEqual([]);
    expect(mapMsgs(env, INFO)).toEqual([]);
  });

  it('[Klarstellung Tick-Fehler] Upload wirft: keine doppelte Nachricht, die alte bleibt', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.failUpload = true;
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([first.id]);
    expect(env.chat.deleteCalls).toEqual([]);
    env.chat.failUpload = false;
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(mapMsgs(env, INFO)[0]!.id).not.toBe(first.id);
  });

  it('[Klarstellung Tick-Fehler] Senden wirft: keine doppelte Nachricht, die alte bleibt und wird nicht gelöscht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.failSendAttachment = true;
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([first.id]);
    expect(env.chat.deleteCalls).toEqual([]);
    env.chat.failSendAttachment = false;
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(mapMsgs(env, INFO)[0]!.id).not.toBe(first.id);
  });

  it('[Klarstellung Löschen] anderer Fehlercode (RATE_LIMITED) beim Löschen: nächster Tick löscht erneut, am Ende genau ein Kartenbild', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.deleteErrors.set(first.id, 'RATE_LIMITED');
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(env.chat.deleteCalls.filter((id) => id === first.id).length).toBeGreaterThanOrEqual(1);
    env.chat.deleteErrors.delete(first.id);
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    const now = mapMsgs(env, INFO);
    expect(now).toHaveLength(1);
    expect(now[0]!.id).not.toBe(first.id);
  });

  it('[Klarstellung Löschen] mehrere Ticks mit scheiterndem Löschen: nach Erfolg bleibt genau ein Kartenbild', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.deleteErrors.set(first.id, 'RATE_LIMITED');
    for (let i = 0; i < 2; i++) {
      env.time.t += 5 * 60 * SEC;
      await tickQuiet(env);
    }
    env.chat.deleteErrors.delete(first.id);
    env.time.t += 5 * 60 * SEC;
    await tickQuiet(env);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(env.chat.deleteCalls.filter((id) => id === first.id).length).toBeGreaterThanOrEqual(2);
  });
});

describe('RCP-0019-karte Klarstellungen: Warteschlange, Kanal info, ohne Server', () => {
  it('[Klarstellung Warteschlange] `!rust karte` und Tick nacheinander: immer nur ein Upload gleichzeitig, alle Bilder kommen an', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstMap(env);
    const before = env.chat.uploads.length;
    env.chat.uploadDelay = 80;
    env.chat.say('!rust karte', ALICE, false, CH);
    env.chat.say('!rust karte', BOB, false, CH);
    await env.app.mapTick();
    await vi.waitFor(() => expect(env.chat.uploads.length - before).toBe(3), { timeout: 5000 });
    await settle();
    expect(env.chat.maxInFlight).toBe(1);
    expect(withAttachment(env, CH)).toHaveLength(2);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
  });

  it('[Klarstellung Warteschlange] zwei gleichzeitige Ticks: nur ein Bild gleichzeitig, am Ende genau ein Kartenbild im Kanal info', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await firstMap(env);
    env.chat.uploadDelay = 60;
    await Promise.all([env.app.mapTick(), env.app.mapTick()]);
    await settle();
    expect(env.chat.maxInFlight).toBe(1);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
  });

  it('[Klarstellung Kanal info] `!rust karte` im Kanal info erneuert das Bild dort: danach genau eins, kein zweites', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.say('!rust karte', ALICE, false, INFO);
    await vi.waitFor(() => expect(mapMsgs(env, INFO).some((m) => m.id !== first.id)).toBe(true));
    await settle();
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(env.chat.deleteCalls).toContain(first.id);
    expect(withAttachment(env, INFO)).toHaveLength(1);
  });

  /** Neustart ohne aktiven Server (Zeile `activeServer` aus rust_state entfernt), gemerkte Karte bleibt */
  async function restartWithoutActive(env: Env) {
    await env.app.stop();
    const raw = new Database(env.file);
    raw.prepare("DELETE FROM rust_state WHERE key = 'activeServer'").run();
    raw.close();
    const chat2 = new FakeChat(5000);
    chat2.sent = structuredClone(env.chat.sent);
    const env2 = await boot({ caps: CARDS, file: env.file, chat: chat2, noAutoConnect: true });
    await settle();
    return env2;
  }

  it('[Klarstellung ohne Server] ohne aktiven Server wird die gemerkte Nachricht mit dem Grund bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    const env2 = await restartWithoutActive(env);
    await tickQuiet(env2);
    expect(env2.chat.uploads).toEqual([]);
    const edit = env2.chat.edits.filter((e) => e.messageId === first.id).at(-1)!;
    expect(edit).toBeDefined();
    const card = cardOf(edit);
    expect(card.tone).toBe('warning');
    expect(card.image).toBe(cardOf(first).image);
    expect(fieldMap(card)['Rust+']).toContain('kein Server gekoppelt');
  });

  it('[Klarstellung ohne Server] ohne aktiven Server und ohne gemerkte Nachricht passiert nichts', async () => {
    const env = await boot({ caps: CARDS, noAutoConnect: true });
    await tickQuiet(env);
    expect(env.chat.sent.filter((s) => textOf(s).includes('Karte: '))).toEqual([]);
    expect(env.chat.uploads).toEqual([]);
    expect(env.chat.edits).toEqual([]);
  });

  it('[Klarstellung ohne Verbindung] zwei Ticks mit gleichem Grund: nur ein Bearbeiten', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    await disconnect(env, 'server offline');
    const count = () => env.chat.edits.filter((e) => e.messageId === first.id).length;
    env.time.t += 5 * 60 * SEC;
    await tick(env);
    const after1 = count();
    expect(after1).toBeGreaterThanOrEqual(1);
    env.time.t += 5 * 60 * SEC;
    await tick(env);
    expect(count()).toBe(after1);
  });

  it('[Klarstellung Upload-Fehler] `!rust karte`: Upload wirft: „Keine Karte: Hochladen fehlgeschlagen“', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    env.chat.failUpload = true;
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
    expect(env.chat.msgs(CH).at(-1)!.content).toBe('Keine Karte: Hochladen fehlgeschlagen');
  });

  it('[Klarstellung Upload-Fehler] `!rust karte`: Senden wirft: „Keine Karte: Hochladen fehlgeschlagen“', async () => {
    const env = await boot({ noInfoChannel: true });
    await pairing(env);
    env.chat.failSendAttachment = true;
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
    expect(env.chat.msgs(CH).at(-1)!.content).toBe('Keine Karte: Hochladen fehlgeschlagen');
  });

  it('[Klarstellung Hilfe] `!rust help` nennt `!rust karte`', async () => {
    const env = await boot({ noInfoChannel: true });
    env.chat.say('!rust help', ALICE, false, CH);
    await vi.waitFor(() => expect(env.chat.msgs(CH).length).toBeGreaterThan(0));
    expect(env.chat.msgs(CH).map(textOf).join('\n')).toContain('!rust karte');
  });
});
