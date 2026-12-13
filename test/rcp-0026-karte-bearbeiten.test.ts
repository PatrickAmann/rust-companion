// RCP-0026-bearbeiten: Kartenbild im Kanal info still erneuern (Bearbeiten statt Neusenden) mit Capability `editAttachments`.
// Aufbau und Fakes wie rcp-0019-karte; der FakeChat kennt zusätzlich `edit` mit Anhängen und Fehler beim Bearbeiten.
import { createCanvas } from '@napi-rs/canvas';
import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderMap } from '../apps/bot/src/mapimage.js';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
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
  extra?: Extra & { buttons?: unknown };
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
  /** Fehlercode beim Bearbeiten je Nachrichten-ID (der Aufruf wird nicht gezählt) */
  editErrors = new Map<number, string>();
  editAttempts: number[] = [];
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
    this.editAttempts.push(messageId);
    const code = this.editErrors.get(messageId);
    if (code) throw Object.assign(new Error(code), { code });
    const m = this.sent.find((s) => s.id === messageId);
    if (!m) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.edits.push({ messageId, content, ...(extra ? { extra } : {}) });
    m.content = content;
    if (extra?.cards) m.extra = { ...m.extra, cards: extra.cards };
    if (extra?.attachments) m.extra = { ...m.extra, attachments: extra.attachments };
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
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0026-')), 'rc.sqlite');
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
void isJpeg;
void SRV2;
void textOf;

const EDIT = ['cards', 'editAttachments'];
const MIN5 = 5 * 60 * SEC;

/** Tick, der Fehler schlucken darf (der Aufrufer prüft nur die Nachwirkungen) */
const tickQuiet = async (env: Env) => {
  await env.app.mapTick().catch(() => {});
  await settle();
};

/** gemerkte Kartennachricht aus rust_state (`mapMessage`) */
function stored(env: Env): Record<string, unknown> | undefined {
  const raw = new Database(env.file, { readonly: true });
  try {
    const row = raw.prepare("SELECT value FROM rust_state WHERE key = 'mapMessage'").get() as
      { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Record<string, unknown>) : undefined;
  } finally {
    raw.close();
  }
}
const editsOf = (env: Env, id: number) => env.chat.edits.filter((e) => e.messageId === id);
/** Bearbeitungen mit neuem Anhang (nicht die Grund-Bearbeitung ohne Verbindung) */
const imageEdits = (env: Env, id: number) => editsOf(env, id).filter((e) => (e.extra?.attachments ?? []).length > 0);

describe('RCP-0026-bearbeiten Tick im Kanal info', () => {
  it('[AK 1] mit editAttachments: der Tick bearbeitet dieselbe Nachricht mit neuem Anhang und Karte mit image, kein send, kein delete', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const oldImage = cardOf(first).image;
    const sentBefore = env.chat.sent.length;
    const uploadsBefore = env.chat.uploads.length;
    const mapId = first.id;
    env.chat.log.length = 0;
    env.time.t += MIN5;
    await tick(env);
    expect(env.chat.uploads).toHaveLength(uploadsBefore + 1);
    const up = env.chat.uploads.at(-1)!;
    expect(up.channelId).toBe(INFO);
    expect(up.name).toBe('karte-1105.jpg');
    const edits = imageEdits(env, mapId);
    expect(edits).toHaveLength(1);
    const edit = edits[0]!;
    expect(edit.extra!.attachments).toEqual([up.id]);
    const card = cardOf(edit);
    expect(card.title).toBe('Karte: RustForNoobs');
    expect(card.image).toBe(up.id);
    expect(card.image).not.toBe(oldImage);
    expect(card.footer).toBe('Stand 11:05');
    expect(card.tone).toBe('info');
    expect(env.chat.sent).toHaveLength(sentBefore);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(env.chat.log.filter((l) => l.startsWith('send:') || l.startsWith('delete:'))).toEqual([]);
    expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([mapId]);
    expect(stored(env)).toMatchObject({ messageId: mapId, channelId: INFO, relayId: 'relay-1' });
  });

  it('[AK 1] mehrere Ticks: immer dieselbe Nachricht, mapMessage.messageId bleibt gleich, nie send/delete', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const sentBefore = env.chat.sent.length;
    for (let i = 0; i < 3; i++) {
      env.time.t += MIN5;
      await tick(env);
      expect(stored(env)).toMatchObject({ messageId: first.id });
    }
    expect(imageEdits(env, first.id)).toHaveLength(3);
    expect(env.chat.sent).toHaveLength(sentBefore);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(cardOf(mapMsgs(env, INFO)[0]!).footer).toBe('Stand 11:15');
  });

  it('[AK 1] gemerkte Karte nennt nach dem Bearbeiten die neuen cards (neues Bild), ohne why', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    await firstMap(env);
    env.time.t += MIN5;
    await tick(env);
    const s = stored(env) as { cards?: Card[]; why?: unknown };
    expect(s.cards?.[0]?.image).toBe(env.chat.uploads.at(-1)!.id);
    expect(s.why).toBeUndefined();
  });

  it('[AK 1 Textmodus] ohne cards, mit editAttachments: Bearbeiten mit Text und Anhang', async () => {
    const env = await boot({ caps: ['editAttachments'] });
    await pairing(env);
    const first = await firstMap(env);
    expect(first.content).toBe('Karte: RustForNoobs · Stand 11:00');
    const sentBefore = env.chat.sent.length;
    env.time.t += MIN5;
    await tick(env);
    const edits = imageEdits(env, first.id);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.content).toBe('Karte: RustForNoobs · Stand 11:05');
    expect(edits[0]!.extra?.cards).toBeUndefined();
    expect(edits[0]!.extra!.attachments).toEqual([env.chat.uploads.at(-1)!.id]);
    expect(env.chat.sent).toHaveLength(sentBefore);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(stored(env)).toMatchObject({ messageId: first.id, content: 'Karte: RustForNoobs · Stand 11:05' });
  });
});

describe('RCP-0026-bearbeiten !rust karte', () => {
  it('[AK 4] im Kanal info bearbeitet die gemerkte Nachricht statt zu senden', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const sentBefore = env.chat.sent.length;
    env.chat.say('!rust karte', ALICE, false, INFO);
    await vi.waitFor(() => expect(imageEdits(env, first.id)).toHaveLength(1));
    await settle();
    expect(env.chat.sent).toHaveLength(sentBefore);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(cardOf(imageEdits(env, first.id)[0]!).image).toBe(env.chat.uploads.at(-1)!.id);
    expect(stored(env)).toMatchObject({ messageId: first.id });
  });

  it('[AK 4] in einem anderen Kanal wird weiterhin gesendet, die Kartennachricht bleibt unberührt', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.say('!rust karte', ALICE, false, CH);
    await vi.waitFor(() => expect(withAttachment(env, CH)).toHaveLength(1));
    expect(imageEdits(env, first.id)).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(stored(env)).toMatchObject({ messageId: first.id });
  });

  it('[AK 4] in einer DM wird weiterhin gesendet, die Kartennachricht bleibt unberührt', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.say('!rust karte', ALICE, true);
    await vi.waitFor(() => expect(withAttachment(env, DM[ALICE]!)).toHaveLength(1));
    expect(imageEdits(env, first.id)).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
  });
});

const staleOf = (env: Env) => (stored(env) as { stale?: number[] } | undefined)?.stale;

describe('RCP-0026-bearbeiten Fehler beim Bearbeiten', () => {
  it.each(['NOT_FOUND', 'FORBIDDEN'])(
    '[AK 1 Fehler] Bearbeiten wirft %s: neu senden mit derselben Bild-ID, alte löschen, kein stale, neue gemerkt, ein Upload',
    async (code) => {
      const env = await boot({ caps: EDIT });
      await pairing(env);
      const first = await firstMap(env);
      const uploadsBefore = env.chat.uploads.length;
      env.chat.editErrors.set(first.id, code);
      env.time.t += MIN5;
      env.chat.log.length = 0;
      await tick(env);
      expect(env.chat.editAttempts).toContain(first.id);
      expect(env.chat.uploads).toHaveLength(uploadsBefore + 1);
      const up = env.chat.uploads.at(-1)!;
      const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
      expect(second).toBeDefined();
      expect(cardOf(second).image).toBe(up.id);
      expect(second.extra!.attachments).toEqual([up.id]);
      expect(env.chat.deleteCalls).toEqual([first.id]);
      expect(env.chat.log).toEqual([`send:${second.id}`, `delete:${first.id}`]);
      expect(mapMsgs(env, INFO)).toHaveLength(1);
      expect(staleOf(env)).toBeUndefined();
      expect(stored(env)).toMatchObject({ messageId: second.id });
      // nächster Tick bearbeitet die neue Nachricht
      env.time.t += MIN5;
      await tick(env);
      expect(imageEdits(env, second.id)).toHaveLength(1);
      expect(env.chat.deleteCalls).toEqual([first.id]);
    },
  );

  it.each(['NOT_FOUND', 'FORBIDDEN'])(
    '[AK 1 Fehler] Bearbeiten wirft %s und Löschen wirft NOT_FOUND: kein stale, neue gemerkt',
    async (code) => {
      const env = await boot({ caps: EDIT });
      await pairing(env);
      const first = await firstMap(env);
      env.chat.editErrors.set(first.id, code);
      env.chat.deleteErrors.set(first.id, 'NOT_FOUND');
      env.time.t += MIN5;
      await tick(env);
      const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
      expect(second).toBeDefined();
      expect(env.chat.deleteCalls).toEqual([first.id]);
      expect(staleOf(env)).toBeUndefined();
      expect(stored(env)).toMatchObject({ messageId: second.id });
      env.time.t += MIN5;
      await tick(env);
      expect(env.chat.deleteCalls).toEqual([first.id]);
    },
  );

  it('[AK 1 Fehler] anderer Fehler beim Bearbeiten: neu senden mit derselben Bild-ID und die alte Nachricht löschen', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const uploadsBefore = env.chat.uploads.length;
    env.chat.editErrors.set(first.id, 'INTERNAL');
    env.time.t += MIN5;
    await tick(env);
    expect(env.chat.uploads).toHaveLength(uploadsBefore + 1);
    const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
    expect(second).toBeDefined();
    expect(cardOf(second).image).toBe(env.chat.uploads.at(-1)!.id);
    expect(env.chat.deleteCalls).toContain(first.id);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(staleOf(env)).toBeUndefined();
    expect(stored(env)).toMatchObject({ messageId: second.id });
  });

  it('[AK 1 Fehler] anderer Fehler und Löschen scheitert: alte Nachricht in stale, nächster Tick löscht erneut', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.editErrors.set(first.id, 'INTERNAL');
    env.chat.deleteErrors.set(first.id, 'RATE_LIMITED');
    env.time.t += MIN5;
    await tickQuiet(env);
    const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
    expect(second).toBeDefined();
    expect(staleOf(env)).toEqual([first.id]);
    env.chat.deleteErrors.delete(first.id);
    env.time.t += MIN5;
    await tickQuiet(env);
    expect(env.chat.deleteCalls.filter((id) => id === first.id).length).toBeGreaterThanOrEqual(2);
    expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([second.id]);
    expect(staleOf(env)).toBeUndefined();
  });

  it('[Spec stale bleibt] erfolgreiches Bearbeiten lässt einen vorhandenen stale-Eintrag stehen', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.editErrors.set(first.id, 'INTERNAL');
    env.chat.deleteErrors.set(first.id, 'RATE_LIMITED');
    env.time.t += MIN5;
    await tickQuiet(env);
    const second = mapMsgs(env, INFO).find((m) => m.id !== first.id)!;
    expect(staleOf(env)).toEqual([first.id]);
    env.time.t += MIN5;
    await tickQuiet(env); // bearbeitet die zweite, Löschen der ersten scheitert weiter
    expect(imageEdits(env, second.id)).toHaveLength(1);
    expect(stored(env)).toMatchObject({ messageId: second.id });
    expect(staleOf(env)).toEqual([first.id]);
  });
});

describe('RCP-0026-bearbeiten Upload-Fehler mit editAttachments', () => {
  it('[Spec Upload-Fehler] Tick: nichts bearbeitet, nichts gesendet, gemerkte Nachricht unverändert', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const before = stored(env);
    const sentBefore = env.chat.sent.length;
    env.chat.failUpload = true;
    env.time.t += MIN5;
    await tickQuiet(env);
    expect(env.chat.edits.filter((e) => e.messageId === first.id)).toEqual([]);
    expect(env.chat.editAttempts.filter((id) => id === first.id)).toEqual([]);
    expect(env.chat.sent).toHaveLength(sentBefore);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(stored(env)).toEqual(before);
    // nach dem Fehler klappt der nächste Tick wieder durch Bearbeiten
    env.chat.failUpload = false;
    env.time.t += MIN5;
    await tickQuiet(env);
    expect(imageEdits(env, first.id)).toHaveLength(1);
  });

  it('[Spec Upload-Fehler] `!rust karte` im Kanal info: „Keine Karte: Hochladen fehlgeschlagen“, kein Bearbeiten', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    const before = stored(env);
    env.chat.failUpload = true;
    env.chat.say('!rust karte', ALICE, false, INFO);
    await vi.waitFor(() =>
      expect(env.chat.msgs(INFO).some((m) => m.content === 'Keine Karte: Hochladen fehlgeschlagen')).toBe(true),
    );
    expect(env.chat.edits.filter((e) => e.messageId === first.id)).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(stored(env)).toEqual(before);
  });
});

describe('RCP-0026-bearbeiten bisheriger Weg (bleibt erhalten)', () => {
  it('[AK 2] Bestand: ohne editAttachments (nur cards) wird neu gesendet und die alte gelöscht', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.log.length = 0;
    env.time.t += MIN5;
    await tick(env);
    const now = mapMsgs(env, INFO);
    expect(now).toHaveLength(1);
    expect(now[0]!.id).not.toBe(first.id);
    expect(env.chat.log).toEqual([`send:${now[0]!.id}`, `delete:${first.id}`]);
    expect(imageEdits(env, first.id)).toEqual([]);
  });

  it('[AK 2] Bestand: ganz ohne capabilities wird neu gesendet und die alte gelöscht', async () => {
    const env = await boot();
    await pairing(env);
    const first = await firstMap(env);
    env.time.t += MIN5;
    await tick(env);
    expect(mapMsgs(env, INFO).map((m) => m.id)).not.toContain(first.id);
    expect(env.chat.deleteCalls).toContain(first.id);
    expect(imageEdits(env, first.id)).toEqual([]);
  });

  it('[AK 2] Bestand: `!rust karte` im Kanal info ohne Capability sendet neu und löscht die alte', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.say('!rust karte', ALICE, false, INFO);
    await vi.waitFor(() => expect(mapMsgs(env, INFO).some((m) => m.id !== first.id)).toBe(true));
    await settle();
    expect(env.chat.deleteCalls).toContain(first.id);
    expect(imageEdits(env, first.id)).toEqual([]);
  });

  it('[AK 3] ohne gemerkte Nachricht: send (auch mit editAttachments), kein Bearbeiten, kein delete', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    expect(mapMsgs(env, INFO)).toHaveLength(1);
    expect(env.chat.editAttempts.filter((id) => id === first.id)).toEqual([]);
    expect(env.chat.deleteCalls).toEqual([]);
    expect(env.chat.uploads).toHaveLength(1);
  });

  it('[AK 3] gemerkte Nachricht in einem anderen Kanal: send in den neuen Kanal, alte wird gelöscht, nicht bearbeitet', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    env.chat.say('!rust setup info', ADMIN, false, CH);
    await settle();
    env.chat.deleteCalls.length = 0;
    env.time.t += MIN5;
    await tick(env);
    const inNew = mapMsgs(env, CH);
    expect(inNew.length).toBeGreaterThanOrEqual(1);
    expect(env.chat.deleteCalls).toContain(first.id);
    expect(env.chat.editAttempts.filter((id) => id === first.id)).toEqual([]);
    expect(env.chat.uploads.at(-1)!.channelId).toBe(CH);
    expect(stored(env)).toMatchObject({ channelId: CH, messageId: inNew.at(-1)!.id });
  });
});

describe('RCP-0026-bearbeiten nach einer Phase ohne Verbindung', () => {
  it('[AK 1] why gesetzt: der nächste Tick mit Verbindung bearbeitet mit neuem Bild und entfernt den Grund', async () => {
    const env = await boot({ caps: EDIT });
    await pairing(env);
    const first = await firstMap(env);
    await disconnect(env, 'server offline');
    env.time.t += MIN5;
    await tick(env);
    expect((stored(env) as { why?: unknown }).why).toBeDefined();
    expect(fieldMap(cardOf(mapMsgs(env, INFO)[0]!))['Rust+']).toContain('server offline');
    await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0), { timeout: 12_000 });
    await settle();
    env.time.t += MIN5;
    await tick(env);
    expect(mapMsgs(env, INFO).map((m) => m.id)).toEqual([first.id]);
    const last = imageEdits(env, first.id).at(-1)!;
    expect(last).toBeDefined();
    const card = cardOf(last);
    expect(card.image).toBe(env.chat.uploads.at(-1)!.id);
    expect(card.tone).toBe('info');
    expect(fieldMap(card)['Rust+']).toBeUndefined();
    expect(env.chat.deleteCalls).toEqual([]);
    expect((stored(env) as { why?: unknown }).why).toBeUndefined();
    expect(stored(env)).toMatchObject({ messageId: first.id });
  }, 20_000);
});
