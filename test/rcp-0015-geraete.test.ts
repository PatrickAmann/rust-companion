// RCP-0015-geraete: Verhaltenstests für den Geräte-Kanal (Fake-Chat mit/ohne cards/buttons, Fake-Relay mit
// getEntityInfo/setEntityValue/entityChanged, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0012-team/rcp-0014-events).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { cardModes } from '../src/cards.js';
import type { Button, Card, ChatChannel, ChatMessage, ChatPort } from '../src/chat.js';
import { openDb } from '../src/db/index.js';
import { RustPlusError } from '../src/rustplus/ports.js';
import type { PushNotification } from '../src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const GER = 55;
const GER2 = 56;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const MOD = 'mo:04';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503, [MOD]: 504 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');

interface Msg {
  id: number;
  channelId: number;
  content: string;
  cards?: Card[];
  buttons?: Button[][];
}
interface Extra {
  cards?: Card[];
  alarm?: boolean;
  buttons?: Button[][] | null;
}
interface Interaction {
  id: string;
  messageId: number;
  channelId: number;
  buttonId: string;
  user: string;
}

class FakeChat implements Partial<ChatPort> {
  /** aktuell vorhandene Nachrichten */
  store = new Map<number, Msg>();
  sent: Msg[] = [];
  edits: { messageId: number; content: string; extra?: Extra }[] = [];
  deletes: number[] = [];
  responses = new Map<string, string | undefined>();
  /** Nachrichten-IDs mit Piscord-Fehlercode beim Bearbeiten */
  editErrors = new Map<number, string>();
  /** Nachrichten, die in Piscord nicht mehr existieren (Bearbeiten und Löschen: NOT_FOUND) */
  gone = new Set<number>();
  caps = new Set<string>();
  capabilities = () => this.caps as ReadonlySet<string>;
  channelList: ChatChannel[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: GER, name: 'rust-geraete', kind: 'text' },
    { id: GER2, name: 'anderer-kanal', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
    [MOD]: 'moderator',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private actCbs: ((i: Interaction) => void)[] = [];
  private id = 1000;
  private iid = 0;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string, extra?: Extra) {
    const id = this.id++;
    const m: Msg = {
      id,
      channelId,
      content,
      ...(extra?.cards ? { cards: structuredClone(extra.cards) } : {}),
      ...(extra?.buttons ? { buttons: structuredClone(extra.buttons) } : {}),
    };
    this.sent.push(structuredClone(m));
    this.store.set(id, m);
    return id;
  }
  async edit(messageId: number, content: string, extra?: Extra) {
    const code = this.editErrors.get(messageId) ?? (this.gone.has(messageId) ? 'NOT_FOUND' : undefined);
    if (code) throw Object.assign(new Error(code), { code });
    const m = this.store.get(messageId);
    if (!m) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.edits.push({ messageId, content, ...(extra ? { extra: structuredClone(extra) } : {}) });
    m.content = content;
    if (extra?.cards) m.cards = structuredClone(extra.cards);
    if (extra && 'buttons' in extra) {
      if (extra.buttons === null) delete m.buttons;
      else if (extra.buttons) m.buttons = structuredClone(extra.buttons);
    }
  }
  async delete(messageId: number) {
    if (this.gone.has(messageId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    this.deletes.push(messageId);
    this.store.delete(messageId);
  }
  onInteraction(cb: (i: Interaction) => void) {
    this.actCbs.push(cb);
  }
  async respond(id: string, text?: string) {
    this.responses.set(id, text);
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
  /** Ein Mitglied drückt einen Button; liefert die Interaktions-ID */
  press(user: string, messageId: number, buttonId: string, channelId = GER): string {
    const i: Interaction = { id: `i-${++this.iid}`, messageId, channelId, buttonId, user };
    for (const cb of this.actCbs) cb(i);
    return i.id;
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId).map((s) => s.content);
  }
  live(channelId: number) {
    return [...this.store.values()].filter((m) => m.channelId === channelId);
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
  fire(fp: string, channel: string, body: Record<string, unknown>, title = 't', message = 'm') {
    const l = [...this.listening].reverse().find((x) => x.stopped === 0 && x.creds.marker.endsWith(TOKEN[fp]!));
    if (!l) throw new Error(`kein Listener für ${fp}`);
    l.onPush({ id: `pid-${Math.random()}`, channel, title, message, body });
  }
}

interface Payload {
  value?: boolean;
  items?: { itemId: number; quantity: number; itemIsBlueprint: boolean }[];
  capacity?: number;
  hasProtection?: boolean;
  protectionExpiry?: number;
}
interface Entity {
  type: 1 | 2 | 3;
  payload: Payload;
}
interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const relayError = () => new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');

class FakeRelay {
  conns: Conn[] = [];
  /** Geräte je Relay-ID und Entity-ID */
  entities: Record<string, Record<string, Entity>> = {};
  autoConnect = true;
  /** Entity-IDs, deren getEntityInfo mit `Relay-Fehler` antwortet (zusätzlich zu fehlenden Einträgen) */
  unreachable = new Set<string>();
  /** Entity-IDs, deren getEntityInfo in eine Zeitüberschreitung läuft */
  timeouts = new Set<string>();
  /** Verhalten von setEntityValue */
  setMode: 'ok' | 'notfound' | 'hang' | 'timeout' = 'ok';
  /** hält getEntityInfo bis zum Auflösen zurück */
  holdInfo: Promise<void> | null = null;
  all() {
    return this.conns.flatMap((c) => c.requests);
  }
  count(key: string) {
    return this.all().filter((r) => key in r).length;
  }
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body)
          return {
            seq: 1,
            info: {
              name: 'RustForNoobs',
              map: 'Procedural Map',
              mapSize: 3750,
              wipeTime: T0 / 1000 - 86400,
              players: 12,
              maxPlayers: 100,
              queuedPlayers: 0,
              seed: 1,
              salt: 2,
            },
          };
        if ('getTime' in body)
          return { seq: 2, time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 } };
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: { leaderSteamId: STEAM[ALICE]!, members: [] } };
        if ('getTeamChat' in body) return { seq: 6, teamChat: { messages: [] } };
        if ('getMapMarkers' in body) return { seq: 5, mapMarkers: { markers: [] } };
        if ('getMap' in body) return { seq: 4, map: { width: 3750, height: 3750, monuments: [] } };
        if ('getEntityInfo' in body) {
          const key = String(body.entityId);
          if (this.holdInfo) await this.holdInfo;
          if (this.timeouts.has(key)) throw new RustPlusError('UNAVAILABLE', 'Zeitüberschreitung');
          const e = this.entities[opts.serverId]?.[key];
          if (!e || this.unreachable.has(key)) throw relayError();
          return { seq: 7, entityInfo: structuredClone(e) };
        }
        if ('setEntityValue' in body) {
          const key = String(body.entityId);
          if (this.setMode === 'hang') return new Promise(() => {});
          if (this.setMode === 'timeout') throw new RustPlusError('UNAVAILABLE', 'Zeitüberschreitung');
          const e = this.entities[opts.serverId]?.[key];
          if (this.setMode === 'notfound' || !e) throw relayError();
          e.payload.value = (body.setEntityValue as { value: boolean }).value;
          return { seq: 8, success: {} };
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
  /** Broadcast `entityChanged` über die offene Verbindung */
  changed(entityId: number, payload: Payload) {
    this.open().at(-1)!.events.broadcast({ entityChanged: { entityId, payload } });
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});
const entityBody = (s: typeof SRV1, entityType: number, entityName: string, entityId: number) => ({
  type: 'entity',
  id: s.id,
  name: s.name,
  playerId: s.playerId,
  playerToken: s.playerToken,
  entityId: String(entityId),
  entityType: String(entityType),
  entityName,
});

const SW = 4711;
const AL = 4712;
const ST = 4713;
const DEVS = [
  { id: SW, type: 1, name: 'Tor' },
  { id: AL, type: 2, name: 'Raid-Alarm' },
  { id: ST, type: 3, name: 'Lager' },
];

type DevApp = ReturnType<typeof createApp> & { devicesTick(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  caps?: string[];
  noChannel?: boolean;
  noAutoConnect?: boolean;
  /** Neustart: Nachrichten und Gerätezustände der früheren Umgebung übernehmen */
  from?: Env;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0015-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.from) chat.store = o.from.chat.store;
  chat.caps = new Set(o.caps ?? []);
  if (o.noChannel) chat.channelList = chat.channelList.filter((c) => c.id !== GER);
  const push = new FakePush();
  const relay = new FakeRelay();
  if (o.from) relay.entities = o.from.relay.entities;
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
  } as never) as DevApp;
  await app.start();
  return { chat, push, relay, app, time, file };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  const before = env.chat.to(DM[fp]!).length;
  env.chat.say(CODE[fp]!, fp, true);
  await vi.waitFor(() => expect(env.chat.to(DM[fp]!).length).toBeGreaterThan(before));
  await settle();
}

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

const DEFAULT_STATE: Record<number, Entity> = {
  [SW]: { type: 1, payload: { value: false } },
  [AL]: { type: 2, payload: { value: false } },
  [ST]: {
    type: 3,
    payload: {
      items: [
        { itemId: 1, quantity: 1200, itemIsBlueprint: false },
        { itemId: 2, quantity: 34, itemIsBlueprint: false },
      ],
      capacity: 48,
    },
  },
};

/** Gerätezustände setzen, Geräte koppeln (Push `entity`), ein Tick. */
async function addDevices(env: Env, devs = DEVS, srv = SRV1, state: Record<number, Entity> = DEFAULT_STATE) {
  env.relay.entities[srv.id] ??= {};
  for (const d of devs) {
    if (state[d.id]) env.relay.entities[srv.id]![String(d.id)] = structuredClone(state[d.id]!);
    env.push.fire(ALICE, 'pairing', entityBody(srv, d.type, d.name, d.id));
    await settle();
  }
  await env.app.devicesTick();
  await settle();
}

/** gepaart, Geräte gekoppelt, Karten stehen. */
async function ready(o: BootOpts = {}, devs = DEVS, state?: Record<number, Entity>) {
  const env = await boot(o);
  await pairing(env);
  await addDevices(env, devs, SRV1, state);
  return env;
}

const CARDS = ['cards'];
const CARDS_BTN = ['cards', 'buttons'];

/** Nachricht des Geräts <n> im Kanal geraete (Karte: Fußzeile, Text: letzte Zeile) */
function msgOf(env: Env, n: number, channelId = GER): Msg {
  const found = env.chat
    .live(channelId)
    .filter((m) => (m.cards ? m.cards[0]!.footer === `Gerät ${n}` : m.content.trimEnd().endsWith(`Gerät ${n}`)));
  expect(found).toHaveLength(1);
  return found[0]!;
}
const cardOf = (env: Env, n: number) => msgOf(env, n).cards![0]!;
const fieldsOf = (c: Card) => Object.fromEntries((c.fields ?? []).map((f) => [f.name, f.value]));
const rowOf = (m: Msg) => m.buttons?.[0] ?? [];
const ids = (m: Msg) => rowOf(m).map((b) => b.id);
const NAME_BTN = (id: number): Button => ({ id: `geraet:${id}:name`, label: 'Umbenennen', icon: 'edit' });

async function respondText(env: Env, iid: string) {
  await vi.waitFor(() => expect(env.chat.responses.has(iid)).toBe(true));
  return env.chat.responses.get(iid);
}
async function pressText(env: Env, n: number, buttonId: string, user = ALICE) {
  return respondText(env, env.chat.press(user, msgOf(env, n).id, buttonId));
}

const rows = (file: string) => {
  const db = openDb(file);
  const r = db.$client
    .prepare(
      'select relay_id, entity_id, alias, last_triggered, channel_id, message_id, display from devices order by rowid',
    )
    .all() as Record<string, unknown>[];
  db.$client.close();
  return r;
};

const say = async (env: Env, text: string, who = ADMIN) => {
  const before = env.chat.to(CH).length;
  env.chat.say(text, who);
  await vi.waitFor(() => expect(env.chat.to(CH).length).toBeGreaterThan(before));
  await settle();
  return env.chat.to(CH).slice(before).join('\n');
};

afterEach(() => {
  vi.useRealTimers();
});

describe('RCP-0015-geraete Schnittstelle', () => {
  it('[Schnittstelle] cardModes(chat).buttons folgt der Fähigkeit buttons', () => {
    const chat = new FakeChat();
    chat.caps = new Set(['cards']);
    expect(cardModes(chat as unknown as ChatPort).buttons).toBe(false);
    chat.caps = new Set(['cards', 'buttons']);
    expect(cardModes(chat as unknown as ChatPort).buttons).toBe(true);
    expect(cardModes(chat as unknown as ChatPort)).toMatchObject({ cards: true, alarms: false });
  });
});

describe('RCP-0015-geraete Karten', () => {
  it('[AK Karte je Gerät] je Gerät eine Karte im Kanal geraete, Titel Name, Fußzeile Gerät <Nummer>', async () => {
    const env = await ready({ caps: CARDS });
    expect(env.app.channelFor('geraete')).toBe(GER);
    expect(env.chat.live(GER)).toHaveLength(3);
    expect(cardOf(env, 1).title).toBe('Tor');
    expect(cardOf(env, 2).title).toBe('Raid-Alarm');
    expect(cardOf(env, 3).title).toBe('Lager');
  });

  it('[AK Smart Switch] aus: Typ, Zustand aus, tone neutral, Button Einschalten + Umbenennen', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const c = cardOf(env, 1);
    expect(fieldsOf(c)).toMatchObject({ Typ: 'Smart Switch', Zustand: 'aus' });
    expect(c.tone).toBe('neutral');
    expect(rowOf(msgOf(env, 1))).toEqual([
      { id: `geraet:${SW}:an`, label: 'Einschalten', style: 'primary', icon: 'power' },
      NAME_BTN(SW),
    ]);
  });

  it('[AK Smart Switch] an: Zustand an, tone success, Button Ausschalten + Umbenennen', async () => {
    const env = await ready({ caps: CARDS_BTN }, DEVS, {
      ...DEFAULT_STATE,
      [SW]: { type: 1, payload: { value: true } },
    });
    const c = cardOf(env, 1);
    expect(fieldsOf(c)).toMatchObject({ Zustand: 'an' });
    expect(c.tone).toBe('success');
    expect(rowOf(msgOf(env, 1))).toEqual([
      { id: `geraet:${SW}:aus`, label: 'Ausschalten', style: 'danger', icon: 'power' },
      NAME_BTN(SW),
    ]);
  });

  it('[AK Smart Switch] ohne Stand: Zustand unbekannt, beide Schalt-Buttons und Umbenennen', async () => {
    const env = await boot({ caps: CARDS_BTN });
    await pairing(env);
    env.relay.timeouts.add(String(SW));
    await addDevices(env, [DEVS[0]!], SRV1, {});
    expect(fieldsOf(cardOf(env, 1))).toMatchObject({ Zustand: 'unbekannt' });
    expect(ids(msgOf(env, 1))).toEqual([`geraet:${SW}:an`, `geraet:${SW}:aus`, `geraet:${SW}:name`]);
  });

  it('[AK Smart Alarm] bereit, noch nie ausgelöst, nur Umbenennen', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const c = cardOf(env, 2);
    expect(fieldsOf(c)).toEqual({ Typ: 'Smart Alarm', Zustand: 'bereit', 'Zuletzt ausgelöst': 'noch nie' });
    expect(c.tone).toBe('neutral');
    expect(rowOf(msgOf(env, 2))).toEqual([NAME_BTN(AL)]);
  });

  it('[AK Smart Alarm] value true: ausgelöst, tone danger', async () => {
    const env = await ready({ caps: CARDS }, DEVS, { ...DEFAULT_STATE, [AL]: { type: 2, payload: { value: true } } });
    const c = cardOf(env, 2);
    expect(fieldsOf(c)).toMatchObject({ Zustand: 'ausgelöst' });
    expect(c.tone).toBe('danger');
  });

  it('[AK Storage Monitor] ohne Schutz: Füllstand, Inhalt mit Tausenderpunkt, kein Schutz, nur Umbenennen', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const c = cardOf(env, 3);
    expect(fieldsOf(c)).toEqual({
      Typ: 'Storage Monitor',
      Füllstand: '2/48 Plätze',
      Inhalt: '1.234 Gegenstände',
    });
    expect(c.tone).toBe('neutral');
    expect(rowOf(msgOf(env, 3))).toEqual([NAME_BTN(ST)]);
  });

  it('[AK Storage Monitor] Werkzeugschrank mit Schutz: Schutz: noch <Dauer>', async () => {
    const env = await ready({ caps: CARDS }, DEVS, {
      ...DEFAULT_STATE,
      [ST]: {
        type: 3,
        payload: { items: [], capacity: 48, hasProtection: true, protectionExpiry: T0 / 1000 + 2 + 3 * 3600 + 20 * 60 },
      },
    });
    expect(fieldsOf(cardOf(env, 3))).toMatchObject({
      Füllstand: '0/48 Plätze',
      Inhalt: '0 Gegenstände',
      Schutz: 'noch 3 h 20 min',
    });
  });

  it('[AK Storage Monitor] Schutz abgelaufen (protectionExpiry in der Vergangenheit)', async () => {
    const env = await ready({ caps: CARDS }, DEVS, {
      ...DEFAULT_STATE,
      [ST]: { type: 3, payload: { items: [], capacity: 48, hasProtection: true, protectionExpiry: T0 / 1000 - 60 } },
    });
    expect(fieldsOf(cardOf(env, 3))).toMatchObject({ Schutz: 'abgelaufen' });
  });

  it('[AK Karte] Name: alias hat Vorrang vor Kopplungsname (Titel)', async () => {
    const env = await ready({ caps: CARDS });
    await say(env, '!rust geraet 1 name Haupttor');
    await env.app.devicesTick();
    expect(cardOf(env, 1).title).toBe('Haupttor');
  });
});

describe('RCP-0015-geraete Text ohne Karten', () => {
  it('[AK Ohne Karten] Text: Titel, Zeilen <Name>: <Wert>, Fußzeile; keine Karten, keine Buttons', async () => {
    const env = await ready({});
    expect(env.chat.live(GER)).toHaveLength(3);
    for (const m of env.chat.live(GER)) {
      expect(m.cards).toBeUndefined();
      expect(m.buttons).toBeUndefined();
    }
    const lines = msgOf(env, 1).content.split('\n');
    expect(lines[0]).toBe('Tor');
    expect(lines).toContain('Typ: Smart Switch');
    expect(lines).toContain('Zustand: aus');
    expect(lines.at(-1)).toBe('Gerät 1');
    expect(msgOf(env, 2).content).toContain('Zuletzt ausgelöst: noch nie');
    expect(msgOf(env, 3).content).toContain('Füllstand: 2/48 Plätze');
    expect(msgOf(env, 3).content).toContain('Inhalt: 1.234 Gegenstände');
  });

  it('[AK Ohne Karten] nur buttons ohne cards: Text mit Buttons', async () => {
    const env = await ready({ caps: ['buttons'] });
    expect(msgOf(env, 1).cards).toBeUndefined();
    expect(ids(msgOf(env, 1))).toContain(`geraet:${SW}:an`);
  });

  it('[AK Ohne Buttons] mit cards ohne buttons: Karte, aber keine Buttons gesendet', async () => {
    const env = await ready({ caps: CARDS });
    expect(env.chat.live(GER).every((m) => m.buttons === undefined)).toBe(true);
    expect(env.chat.sent.every((m) => m.buttons === undefined)).toBe(true);
  });
});

describe('RCP-0015-geraete Aktualisierung', () => {
  it('[AK Aktualisierung] entityChanged aktualisiert die Karte ohne eigene Anfrage', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const reqs = env.relay.count('getEntityInfo');
    env.relay.changed(SW, { value: true });
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 1)).Zustand).toBe('an'));
    expect(cardOf(env, 1).tone).toBe('success');
    expect(ids(msgOf(env, 1))[0]).toBe(`geraet:${SW}:aus`);
    expect(env.relay.count('getEntityInfo')).toBe(reqs);
  });

  it('[AK Aktualisierung] Storage entityChanged: neuer Füllstand', async () => {
    const env = await ready({ caps: CARDS });
    env.relay.changed(ST, { items: [{ itemId: 5, quantity: 7, itemIsBlueprint: false }], capacity: 48 });
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 3)).Inhalt).toBe('7 Gegenstände'));
    expect(fieldsOf(cardOf(env, 3)).Füllstand).toBe('1/48 Plätze');
  });

  it('[AK Auslösung] Alarm false → true setzt Zuletzt ausgelöst auf die Zeit des Broadcasts', async () => {
    const env = await ready({ caps: CARDS });
    env.time.t += 5 * MIN;
    const at = env.time.t;
    env.relay.changed(AL, { value: true });
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 2))['Zuletzt ausgelöst']).toBe('07.12. 11:05'));
    expect(fieldsOf(cardOf(env, 2)).Zustand).toBe('ausgelöst');
    expect(rows(env.file)[1]!.last_triggered).toBe(at);
  });

  it('[AK Auslösung] Alarm true → false lässt die Auslösezeit stehen', async () => {
    const env = await ready({ caps: CARDS });
    env.time.t += 5 * MIN;
    env.relay.changed(AL, { value: true });
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 2)).Zustand).toBe('ausgelöst'));
    env.time.t += 5 * MIN;
    env.relay.changed(AL, { value: false });
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 2)).Zustand).toBe('bereit'));
    expect(fieldsOf(cardOf(env, 2))['Zuletzt ausgelöst']).toBe('07.12. 11:05');
  });

  it('[AK Raid-Alarm-Push] Push mit dem Kopplungsnamen setzt Zuletzt ausgelöst und frischt die Karte auf', async () => {
    const env = await ready({ caps: CARDS });
    env.time.t += 7 * MIN;
    env.push.fire(
      ALICE,
      'alarm',
      { type: 'alarm', id: SRV1.id, name: SRV1.name },
      'Raid-Alarm',
      'Your base is under attack!',
    );
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 2))['Zuletzt ausgelöst']).toBe('07.12. 11:07'));
  });

  it('[AK Raid-Alarm-Push] Push mit anderem Namen (z. B. nur alias) lässt den Alarm unverändert', async () => {
    const env = await ready({ caps: CARDS });
    await say(env, '!rust geraet 2 name Keller');
    env.time.t += 7 * MIN;
    env.push.fire(ALICE, 'alarm', { type: 'alarm', id: SRV1.id, name: SRV1.name }, 'Keller', 'x');
    await settle();
    await env.app.devicesTick();
    expect(fieldsOf(cardOf(env, 2))['Zuletzt ausgelöst']).toBe('noch nie');
  });

  it('[AK Aktualisierung] Tick holt den Stand aller Geräte neu (Änderung ohne Broadcast)', async () => {
    const env = await ready({ caps: CARDS });
    env.relay.entities['relay-1']![String(SW)]!.payload.value = true;
    await env.app.devicesTick();
    expect(fieldsOf(cardOf(env, 1)).Zustand).toBe('an');
  });
});

describe('RCP-0015-geraete Schalten', () => {
  it('[AK Schalten] Einschalten: setEntityValue true, Rückmeldung <Name> ist an., Karte zeigt an', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const text = await pressText(env, 1, `geraet:${SW}:an`);
    expect(text).toBe('Tor ist an.');
    const set = env.relay.all().filter((r) => 'setEntityValue' in r);
    expect(set).toEqual([expect.objectContaining({ entityId: SW, setEntityValue: { value: true } })]);
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 1)).Zustand).toBe('an'));
    expect(ids(msgOf(env, 1))[0]).toBe(`geraet:${SW}:aus`);
  });

  it('[AK Schalten] Ausschalten: setEntityValue false, Tor ist aus.', async () => {
    const env = await ready({ caps: CARDS_BTN }, DEVS, {
      ...DEFAULT_STATE,
      [SW]: { type: 1, payload: { value: true } },
    });
    const text = await pressText(env, 1, `geraet:${SW}:aus`);
    expect(text).toBe('Tor ist aus.');
    await vi.waitFor(() => expect(fieldsOf(cardOf(env, 1)).Zustand).toBe('aus'));
    expect(env.relay.all().filter((r) => 'setEntityValue' in r)).toEqual([
      expect.objectContaining({ entityId: SW, setEntityValue: { value: false } }),
    ]);
  });

  it('[AK Schalten] Rückmeldung nennt den alias', async () => {
    const env = await ready({ caps: CARDS_BTN });
    await say(env, '!rust geraet 1 name Haupttor');
    expect(await pressText(env, 1, `geraet:${SW}:an`)).toBe('Haupttor ist an.');
  });

  it('[AK Schalten] Fehler Relay-Fehler: Nicht geschaltet: Gerät nicht erreichbar', async () => {
    const env = await ready({ caps: CARDS_BTN });
    env.relay.setMode = 'notfound';
    expect(await pressText(env, 1, `geraet:${SW}:an`)).toBe('Nicht geschaltet: Gerät nicht erreichbar');
  });

  it('[AK Schalten] anderer Fehler: Nicht geschaltet: Server antwortet nicht', async () => {
    const env = await ready({ caps: CARDS_BTN });
    env.relay.setMode = 'timeout';
    expect(await pressText(env, 1, `geraet:${SW}:an`)).toBe('Nicht geschaltet: Server antwortet nicht');
  });

  it('[AK Schalten] keine Antwort nach 8 s: Nicht geschaltet: Server antwortet nicht', async () => {
    const env = await ready({ caps: CARDS_BTN });
    env.relay.setMode = 'hang';
    const msgId = msgOf(env, 1).id;
    vi.useFakeTimers();
    const iid = env.chat.press(ALICE, msgId, `geraet:${SW}:an`);
    for (let i = 0; i < 5; i++) {
      env.time.t += SEC;
      await vi.advanceTimersByTimeAsync(SEC);
    }
    expect(env.chat.responses.has(iid)).toBe(false);
    for (let i = 0; i < 4; i++) {
      env.time.t += SEC;
      await vi.advanceTimersByTimeAsync(SEC);
    }
    expect(env.chat.responses.get(iid)).toBe('Nicht geschaltet: Server antwortet nicht');
  });

  it('[AK Schalten] ohne Verbindung: Nicht geschaltet: <Grund>, keine Anfrage', async () => {
    const env = await boot({ caps: CARDS_BTN, noAutoConnect: true });
    await pairing(env);
    await addDevices(env);
    const text = await pressText(env, 1, `geraet:${SW}:an`);
    expect(text).toMatch(/^Nicht geschaltet: .*nicht verbunden/);
    expect(env.relay.count('setEntityValue')).toBe(0);
  });

  it('[AK Schalten] Druck wird ohne Warten auf Ticks beantwortet (Tick hängt)', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const msgId = msgOf(env, 1).id;
    let release!: () => void;
    env.relay.holdInfo = new Promise<void>((r) => (release = r));
    const tick = env.app.devicesTick();
    await settle();
    const text = await respondText(env, env.chat.press(ALICE, msgId, `geraet:${SW}:an`));
    expect(text).toBe('Tor ist an.');
    env.relay.holdInfo = null;
    release();
    await tick;
  });

  it('[AK Umbenennen] Button Umbenennen antwortet mit dem Hinweis auf den Befehl', async () => {
    const env = await ready({ caps: CARDS_BTN });
    expect(await pressText(env, 2, `geraet:${AL}:name`)).toBe(
      'Umbenennen mit !rust geraet 2 name <Name> (Admins und Moderatoren).',
    );
  });

  it('[Schnittstelle Druck] Gerät unbekannt: Gerät unbekannt.', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const id = env.chat.press(ALICE, msgOf(env, 1).id, 'geraet:99999:an');
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
    expect(env.relay.count('setEntityValue')).toBe(0);
  });

  it('[Schnittstelle Druck] Gerät eines anderen Servers: Gerät unbekannt.', async () => {
    const env = await boot({ caps: CARDS_BTN });
    await pairing(env, [SRV1, SRV2]);
    await addDevices(env, [{ id: 5001, type: 1, name: 'Fremd' }], SRV2, {
      5001: { type: 1, payload: { value: false } },
    });
    await addDevices(env, [DEVS[0]!]);
    const id = env.chat.press(ALICE, msgOf(env, 1).id, 'geraet:5001:an');
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
  });

  it('[Schnittstelle Druck] Druck auf einer alten Nachricht (nicht die gemerkte): Gerät unbekannt., kein Schalten', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const id = env.chat.press(ALICE, msgOf(env, 1).id + 5000, `geraet:${SW}:an`);
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
    expect(env.relay.count('setEntityValue')).toBe(0);
  });

  it('[Schnittstelle Druck] Druck aus einem anderen Kanal als geraete: Gerät unbekannt., kein Schalten', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const id = env.chat.press(ALICE, msgOf(env, 1).id, `geraet:${SW}:an`, GER2);
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
    expect(env.relay.count('setEntityValue')).toBe(0);
  });

  it('[Schnittstelle Druck] andere Button-IDs werden ignoriert (keine Antwort)', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const id = env.chat.press(ALICE, msgOf(env, 1).id, 'etwas:anderes');
    await sleep(150);
    expect(env.chat.responses.has(id)).toBe(false);
  });
});

describe('RCP-0015-geraete Nicht erreichbar und ohne Verbindung', () => {
  it('[AK Nicht erreichbar] Relay-Fehler: Zustand nicht erreichbar, tone warning, alle Buttons disabled', async () => {
    const env = await ready({ caps: CARDS_BTN });
    env.relay.unreachable.add(String(SW));
    await env.app.devicesTick();
    const c = cardOf(env, 1);
    expect(fieldsOf(c).Zustand).toBe('nicht erreichbar');
    expect(c.tone).toBe('warning');
    expect(rowOf(msgOf(env, 1)).length).toBeGreaterThan(0);
    expect(rowOf(msgOf(env, 1)).every((b) => b.disabled === true)).toBe(true);
  });

  it('[AK Nicht erreichbar] anderer Fehler (Zeitüberschreitung): letzter Stand bleibt stehen', async () => {
    const env = await ready({ caps: CARDS_BTN });
    env.relay.timeouts.add(String(SW));
    await env.app.devicesTick();
    expect(fieldsOf(cardOf(env, 1)).Zustand).toBe('aus');
    expect(cardOf(env, 1).tone).toBe('neutral');
    expect(rowOf(msgOf(env, 1)).some((b) => b.disabled)).toBe(false);
  });

  it('[AK Nicht erreichbar] ohne Karten: Text nennt nicht erreichbar', async () => {
    const env = await ready({});
    env.relay.unreachable.add(String(SW));
    await env.app.devicesTick();
    expect(msgOf(env, 1).content).toContain('Zustand: nicht erreichbar');
  });

  it('[AK Ohne Verbindung] unverbunden: Zustand unbekannt, Feld Rust+ mit Grund, warning, Buttons disabled', async () => {
    const env = await boot({ caps: CARDS_BTN, noAutoConnect: true });
    await pairing(env);
    await addDevices(env);
    const c = cardOf(env, 1);
    expect(fieldsOf(c).Zustand).toBe('unbekannt');
    expect(fieldsOf(c)['Rust+']).toContain('nicht verbunden');
    expect(c.tone).toBe('warning');
    expect(rowOf(msgOf(env, 1)).every((b) => b.disabled === true)).toBe(true);
    expect(env.relay.count('getEntityInfo')).toBe(0);
  });

  it(
    '[AK Ohne Verbindung] Verbindung bricht ab: letzter Stand plus Rust+-Grund, Buttons gesperrt; danach wieder frei',
    { timeout: 15_000 },
    async () => {
      const env = await ready({ caps: CARDS_BTN });
      env.relay.open().at(-1)!.events.status('closed', 'server offline');
      await settle();
      await env.app.devicesTick();
      let c = cardOf(env, 1);
      expect(fieldsOf(c).Zustand).toBe('aus');
      expect(fieldsOf(c)['Rust+']).toContain('nicht verbunden');
      expect(c.tone).toBe('warning');
      expect(rowOf(msgOf(env, 1)).every((b) => b.disabled === true)).toBe(true);
      // automatische Wiederverbindung (nach 5 s) abwarten, kein status von Hand
      await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1), { timeout: 8000 });
      await settle();
      await env.app.devicesTick();
      c = cardOf(env, 1);
      expect(fieldsOf(c)['Rust+']).toBeUndefined();
      expect(rowOf(msgOf(env, 1)).some((b) => b.disabled)).toBe(false);
    },
  );
});

describe('RCP-0015-geraete Nachrichten', () => {
  it('[AK Bearbeiten nur bei Änderung] zweiter Tick ohne Änderung: kein Edit, kein Send', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const sent = env.chat.sent.length;
    const edits = env.chat.edits.length;
    await env.app.devicesTick();
    await env.app.devicesTick();
    expect(env.chat.sent.length).toBe(sent);
    expect(env.chat.edits.length).toBe(edits);
  });

  it('[AK Bearbeiten] Änderung: dieselbe Nachricht wird bearbeitet, nur die geänderte', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const sent = env.chat.sent.length;
    const id = msgOf(env, 1).id;
    const edits = env.chat.edits.length;
    env.relay.entities['relay-1']![String(SW)]!.payload.value = true;
    await env.app.devicesTick();
    expect(env.chat.sent.length).toBe(sent);
    expect(env.chat.edits.slice(edits).map((e) => e.messageId)).toEqual([id]);
  });

  it('[AK Gemerkt] Nachricht wird gemerkt: channel_id, message_id, display je Modus', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const r = rows(env.file);
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ channel_id: GER, message_id: msgOf(env, 1).id, display: 'cards+buttons' });
    const env2 = await ready({ caps: CARDS });
    expect(rows(env2.file)[0]).toMatchObject({ display: 'cards' });
    const env3 = await ready({});
    expect(rows(env3.file)[0]).toMatchObject({ display: 'text' });
  });

  it('[AK Neustart] gemerkte Nachrichten bleiben, nichts wird neu gesendet; Änderung bearbeitet die gemerkte', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const before = env.chat
      .live(GER)
      .map((m) => m.id)
      .sort();
    const first = msgOf(env, 1).id;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS_BTN, file: env.file, t: T0 + 10 * MIN, from: env });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await env2.app.devicesTick();
    expect(env2.chat.sent).toEqual([]);
    expect(
      env2.chat
        .live(GER)
        .map((m) => m.id)
        .sort(),
    ).toEqual(before);
    // je gemerkter Nachricht ist ein Bearbeiten erlaubt
    expect(env2.chat.edits.every((e) => before.includes(e.messageId))).toBe(true);
    expect(new Set(env2.chat.edits.map((e) => e.messageId)).size).toBe(env2.chat.edits.length);
    expect(env2.chat.edits.length).toBeLessThanOrEqual(before.length);
    env2.relay.entities['relay-1']![String(SW)]!.payload.value = true;
    await env2.app.devicesTick();
    expect(env2.chat.sent).toEqual([]);
    expect(env2.chat.edits.every((e) => before.includes(e.messageId))).toBe(true);
    const last = env2.chat.edits.at(-1)!;
    expect(last.messageId).toBe(first);
    expect(last.extra?.cards?.[0] ? fieldsOf(last.extra.cards[0]).Zustand : last.content).toMatch(/an/);
    expect(fieldsOf(cardOf(env2, 1)).Zustand).toBe('an');
    // Druck auf die gemerkte Nachricht (message_id aus der DB) schaltet genau einmal
    const iid = env2.chat.press(ALICE, first, `geraet:${SW}:an`);
    const reply = await respondText(env2, iid);
    expect(reply).not.toBe('Gerät unbekannt.');
    expect(env2.relay.count('setEntityValue')).toBe(1);
  });

  it('[AK Gelöschte Nachricht] gemerkte Nachricht fehlt (NOT_FOUND): neu gesendet, danach diese bearbeitet', async () => {
    const env = await ready({ caps: CARDS });
    const old = msgOf(env, 1).id;
    env.chat.gone.add(old);
    env.chat.store.delete(old);
    env.relay.entities['relay-1']![String(SW)]!.payload.value = true;
    await env.app.devicesTick();
    const fresh = msgOf(env, 1);
    expect(fresh.id).not.toBe(old);
    expect(rows(env.file)[0]).toMatchObject({ message_id: fresh.id });
    const edits = env.chat.edits.length;
    env.relay.entities['relay-1']![String(SW)]!.payload.value = false;
    await env.app.devicesTick();
    expect(env.chat.edits.length).toBe(edits + 1);
    expect(env.chat.edits.at(-1)!.messageId).toBe(fresh.id);
  });

  it('[AK Gelöschte Nachricht] FORBIDDEN beim Bearbeiten: ebenfalls neu gesendet', async () => {
    const env = await ready({ caps: CARDS });
    const old = msgOf(env, 1).id;
    env.chat.editErrors.set(old, 'FORBIDDEN');
    env.relay.entities['relay-1']![String(SW)]!.payload.value = true;
    await env.app.devicesTick();
    expect(rows(env.file)[0]!.message_id).not.toBe(old);
    expect(env.chat.sent.at(-1)!.cards![0]!.title).toBe('Tor');
  });

  it('[AK Kanalwechsel] Kanal geraete zugeordnet auf anderen Kanal: Karten erscheinen dort', async () => {
    const env = await ready({ caps: CARDS });
    const oldIds = env.chat.live(GER).map((m) => m.id);
    env.chat.say('!rust setup geraete', ADMIN, false, GER2);
    await vi.waitFor(() => expect(env.app.channelFor('geraete')).toBe(GER2));
    await settle();
    await env.app.devicesTick();
    expect(env.chat.live(GER2).filter((m) => m.cards)).toHaveLength(3);
    expect(rows(env.file)[0]).toMatchObject({ channel_id: GER2 });
    // alte Nachrichten sind gelöscht, je Gerät nur eine Karte
    expect(env.chat.live(GER)).toHaveLength(0);
    expect(env.chat.deletes).toEqual(expect.arrayContaining(oldIds));
  });

  it('[AK Kanalwechsel] Löschen der alten Nachricht mit NOT_FOUND ist ok', async () => {
    const env = await ready({ caps: CARDS });
    for (const m of env.chat.live(GER)) {
      env.chat.gone.add(m.id);
      env.chat.store.delete(m.id);
    }
    env.chat.say('!rust setup geraete', ADMIN, false, GER2);
    await vi.waitFor(() => expect(env.app.channelFor('geraete')).toBe(GER2));
    await settle();
    await env.app.devicesTick();
    expect(env.chat.live(GER2).filter((m) => m.cards)).toHaveLength(3);
    expect(rows(env.file)[0]).toMatchObject({ channel_id: GER2 });
  });

  it('[AK Moduswechsel] cards weg: Neusenden als Text, display text', async () => {
    const env = await ready({ caps: CARDS_BTN });
    const oldIds = env.chat.live(GER).map((m) => m.id);
    env.chat.caps = new Set();
    await env.app.devicesTick();
    const m = msgOf(env, 1);
    expect(m.cards).toBeUndefined();
    expect(m.buttons).toBeUndefined();
    expect(rows(env.file)[0]).toMatchObject({ display: 'text', message_id: m.id });
    // alte Karten sind gelöscht, je Gerät nur eine Nachricht
    expect(env.chat.live(GER)).toHaveLength(3);
    expect(env.chat.deletes).toEqual(expect.arrayContaining(oldIds));
  });

  it('[AK Moduswechsel] Löschen der alten Nachricht mit NOT_FOUND ist ok', async () => {
    const env = await ready({ caps: CARDS_BTN });
    for (const m of env.chat.live(GER)) {
      env.chat.gone.add(m.id);
      env.chat.store.delete(m.id);
    }
    env.chat.caps = new Set();
    await env.app.devicesTick();
    expect(rows(env.file)[0]).toMatchObject({ display: 'text' });
    expect(env.chat.live(GER)).toHaveLength(3);
    expect(msgOf(env, 1).cards).toBeUndefined();
  });

  it('[AK Ohne Kanal] ohne Kanal geraete tut das Modul nichts', async () => {
    const env = await boot({ caps: CARDS, noChannel: true });
    await pairing(env);
    await addDevices(env);
    expect(env.app.channelFor('geraete')).toBeUndefined();
    expect(env.chat.sent.filter((m) => m.cards)).toEqual([]);
    expect(env.relay.count('getEntityInfo')).toBe(0);
    expect(rows(env.file)[0]).toMatchObject({ message_id: null });
  });

  it('[AK Serverwechsel] Karten des alten Servers werden gelöscht, die des neuen gesendet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env, [SRV1, SRV2]);
    await addDevices(env, [DEVS[0]!, DEVS[1]!]);
    await addDevices(env, [{ id: 5001, type: 1, name: 'Zweitschalter' }], SRV2, {
      5001: { type: 1, payload: { value: true } },
    });
    const old = env.chat.live(GER).map((m) => m.id);
    expect(old).toHaveLength(2);
    env.chat.say('!rust server use 2', ADMIN, false, CH);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    await env.app.devicesTick();
    await settle();
    expect([...env.chat.deletes].sort()).toEqual([...old].sort());
    expect(env.chat.live(GER)).toHaveLength(1);
    expect(cardOf(env, 1).title).toBe('Zweitschalter');
    const r = rows(env.file);
    expect(r.filter((x) => x.relay_id === 'relay-1').every((x) => x.message_id === null)).toBe(true);
  });

  it('[AK Serverwechsel] Löschen mit NOT_FOUND gilt als gelöscht und wird vergessen', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env, [SRV1, SRV2]);
    await addDevices(env, [DEVS[0]!]);
    await addDevices(env, [{ id: 5001, type: 1, name: 'Zweitschalter' }], SRV2);
    env.chat.gone.add(msgOf(env, 1).id);
    env.chat.say('!rust server use 2', ADMIN, false, CH);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    await env.app.devicesTick();
    expect(rows(env.file)[0]!.message_id).toBeNull();
  });
});

describe('RCP-0015-geraete Befehle', () => {
  it('[AK Befehl geraete] Liste <Nummer>. <Typ> <Name> in Kopplungsreihenfolge', async () => {
    const env = await ready({ caps: CARDS });
    const out = await say(env, '!rust geraete', ALICE);
    expect(out.split('\n')).toEqual(['1. Smart Switch Tor', '2. Smart Alarm Raid-Alarm', '3. Storage Monitor Lager']);
  });

  it('[AK Befehl geraete] ohne Geräte: Keine Geräte gekoppelt.', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    expect(await say(env, '!rust geraete', ALICE)).toBe('Keine Geräte gekoppelt.');
  });

  it('[AK Befehl geraete] zeigt nur Geräte des aktiven Servers', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env, [SRV1, SRV2]);
    await addDevices(env, [DEVS[0]!]);
    await addDevices(env, [{ id: 5001, type: 1, name: 'Fremd' }], SRV2);
    const out = await say(env, '!rust geraete', ALICE);
    expect(out).toContain('Tor');
    expect(out).not.toContain('Fremd');
  });

  it('[AK Umbenennen] Admin: Rest der Nachricht als Name, Antwort, Karte aufgefrischt', async () => {
    const env = await ready({ caps: CARDS });
    expect(await say(env, '!rust geraet 2 name Keller Alarm', ADMIN)).toBe('Gerät 2 heißt jetzt Keller Alarm');
    await vi.waitFor(() => expect(cardOf(env, 2).title).toBe('Keller Alarm'));
    expect(rows(env.file)[1]!.alias).toBe('Keller Alarm');
  });

  it('[AK Umbenennen] Moderator darf umbenennen', async () => {
    const env = await ready({ caps: CARDS });
    expect(await say(env, '!rust geraet 1 name Tür', MOD)).toBe('Gerät 1 heißt jetzt Tür');
  });

  it('[AK Umbenennen] Name wird auf 50 Zeichen begrenzt', async () => {
    const env = await ready({ caps: CARDS });
    await say(env, `!rust geraet 1 name ${'x'.repeat(80)}`);
    expect((rows(env.file)[0]!.alias as string).length).toBeLessThanOrEqual(50);
  });

  it('[AK Umbenennen] leerer Name: Name fehlt.', async () => {
    const env = await ready({ caps: CARDS });
    expect(await say(env, '!rust geraet 1 name', ADMIN)).toBe('Name fehlt.');
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[AK Umbenennen] normales Mitglied: Rechte-Hinweis, nichts geändert', async () => {
    const env = await ready({ caps: CARDS });
    const text = 'Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.';
    expect(await say(env, '!rust geraet 1 name Hack', ALICE)).toBe(text);
    expect(await say(env, '!rust geraet 1 entfernen', ALICE)).toBe(text);
    expect(rows(env.file)).toHaveLength(3);
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[AK Umbenennen] normales Mitglied mit falscher Befehlsform: Rechte-Antwort, nicht der Aufrufhinweis', async () => {
    const env = await ready({ caps: CARDS });
    expect(await say(env, '!rust geraet x', ALICE)).toBe(
      'Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.',
    );
  });

  it('[AK Umbenennen] unbekannte Nummer: Gerät unbekannt. Die Nummern stehen in `!rust geraete`.', async () => {
    const env = await ready({ caps: CARDS });
    const text = 'Gerät unbekannt. Die Nummern stehen in `!rust geraete`.';
    expect(await say(env, '!rust geraet 9 name X', ADMIN)).toBe(text);
    expect(await say(env, '!rust geraet 9 entfernen', ADMIN)).toBe(text);
  });

  it('[AK Alias bleibt] neue Kopplung desselben Geräts lässt alias und Nachricht unverändert', async () => {
    const env = await ready({ caps: CARDS });
    await say(env, '!rust geraet 1 name Haupttor');
    const before = rows(env.file)[0]!;
    env.push.fire(ALICE, 'pairing', entityBody(SRV1, 1, 'Tor neu', SW));
    await settle();
    await env.app.devicesTick();
    const after = rows(env.file);
    expect(after).toHaveLength(3);
    expect(after[0]).toEqual(before);
    expect(after[0]!.alias).toBe('Haupttor');
    expect(cardOf(env, 1).title).toBe('Haupttor');
  });

  it('[AK Alias bleibt] last_triggered bleibt bei neuer Kopplung', async () => {
    const env = await ready({ caps: CARDS });
    env.time.t += 5 * MIN;
    const at = env.time.t;
    env.relay.changed(AL, { value: true });
    await vi.waitFor(() => expect(rows(env.file)[1]!.last_triggered).toBe(at));
    env.push.fire(ALICE, 'pairing', entityBody(SRV1, 2, 'Raid-Alarm', AL));
    await settle();
    expect(rows(env.file)[1]!.last_triggered).toBe(at);
  });

  it('[AK Entfernen] entfernt Gerät und Nachricht, Antwort mit Nummer und Name, Nummern rücken nach', async () => {
    const env = await ready({ caps: CARDS });
    const id = msgOf(env, 2).id;
    expect(await say(env, '!rust geraet 2 entfernen', MOD)).toBe('Gerät 2 (Raid-Alarm) entfernt');
    expect(env.chat.deletes).toContain(id);
    expect(env.chat.live(GER)).toHaveLength(2);
    expect(rows(env.file)).toHaveLength(2);
    expect(await say(env, '!rust geraete', ALICE)).toBe('1. Smart Switch Tor\n2. Storage Monitor Lager');
    await env.app.devicesTick();
    expect(env.chat.live(GER)).toHaveLength(2);
  });

  it('[AK Entfernen] Nachricht schon weg (NOT_FOUND) gilt als gelöscht', async () => {
    const env = await ready({ caps: CARDS });
    env.chat.gone.add(msgOf(env, 1).id);
    expect(await say(env, '!rust geraet 1 entfernen', ADMIN)).toBe('Gerät 1 (Tor) entfernt');
    expect(rows(env.file)).toHaveLength(2);
  });
});
