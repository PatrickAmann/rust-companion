// RCP-0016-buttons: Umbenennen/Entfernen per Button (Eingabe, Bestätigung, Rechte); Aufbau wie rcp-0015-geraete.
// Verhaltenstests für den Geräte-Kanal (Fake-Chat mit/ohne cards/buttons, Fake-Relay mit
// getEntityInfo/setEntityValue/entityChanged, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0012-team/rcp-0014-events).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import { cardModes } from '../packages/core/src/cards.js';
import type { Button, Card, ChatChannel, ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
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
  value?: string;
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
  press(user: string, messageId: number, buttonId: string, channelId = GER, value?: string): string {
    const i: Interaction = {
      id: `i-${++this.iid}`,
      messageId,
      channelId,
      buttonId,
      user,
      ...(value !== undefined && { value }),
    };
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
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0016-')), 'rc.sqlite');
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

const CARDS_BTN = ['cards', 'buttons'];
const CARDS_IN = ['cards', 'buttons', 'buttonInputs'];

/** Nachricht des Geräts <n> im Kanal geraete (Karte: Fußzeile, Text: letzte Zeile) */
function msgOf(env: Env, n: number, channelId = GER): Msg {
  const found = env.chat
    .live(channelId)
    .filter((m) => (m.cards ? m.cards[0]!.footer === `Gerät ${n}` : m.content.trimEnd().endsWith(`Gerät ${n}`)));
  expect(found).toHaveLength(1);
  return found[0]!;
}
const cardOf = (env: Env, n: number) => msgOf(env, n).cards![0]!;
const rowOf = (m: Msg) => m.buttons?.[0] ?? [];
const ids = (m: Msg) => rowOf(m).map((b) => b.id);

async function respondText(env: Env, iid: string) {
  await vi.waitFor(() => expect(env.chat.responses.has(iid)).toBe(true));
  return env.chat.responses.get(iid);
}
async function pressText(env: Env, n: number, buttonId: string, user = ALICE, value?: string) {
  return respondText(env, env.chat.press(user, msgOf(env, n).id, buttonId, GER, value));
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

const RIGHTS = 'Geräte umbenennen und entfernen dürfen nur Admins und Moderatoren.';
const nameBtn = (id: number, name: string): Button => ({
  id: `geraet:${id}:name`,
  label: 'Umbenennen',
  icon: 'edit',
  input: { label: 'Neuer Name', maxLength: 50, value: name },
});
const delBtn = (id: number, name: string): Button => ({
  id: `geraet:${id}:entfernen`,
  label: 'Entfernen',
  style: 'danger',
  icon: 'trash',
  confirm: { text: `${name} wirklich entfernen?`, label: 'Entfernen' },
});
const allButtons = (m: Msg) => (m.buttons ?? []).flat();
const rename = (env: Env, n: number, id: number, value?: string, user = ADMIN) =>
  pressText(env, n, `geraet:${id}:name`, user, value);
const remove = (env: Env, n: number, id: number, user = ADMIN) => pressText(env, n, `geraet:${id}:entfernen`, user);

describe('RCP-0016-buttons Schnittstelle', () => {
  it('[Schnittstelle] cardModes(chat).buttonInputs folgt der Fähigkeit buttonInputs', () => {
    const chat = new FakeChat();
    chat.caps = new Set(['cards', 'buttons']);
    expect(cardModes(chat as unknown as ChatPort).buttonInputs).toBe(false);
    chat.caps = new Set(['cards', 'buttons', 'buttonInputs']);
    expect(cardModes(chat as unknown as ChatPort).buttonInputs).toBe(true);
    expect(cardModes(chat as unknown as ChatPort)).toMatchObject({ cards: true, buttons: true });
  });
});

describe('RCP-0016-buttons Buttons an den Karten', () => {
  it('[AK Umbenennen/Entfernen] Smart Switch aus: Einschalten, Umbenennen, Entfernen in einer Reihe', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(msgOf(env, 1).buttons).toHaveLength(1);
    expect(rowOf(msgOf(env, 1))).toEqual([
      { id: `geraet:${SW}:an`, label: 'Einschalten', style: 'primary', icon: 'power' },
      nameBtn(SW, 'Tor'),
      delBtn(SW, 'Tor'),
    ]);
  });

  it('[AK Umbenennen/Entfernen] Smart Switch an: Ausschalten, Umbenennen, Entfernen', async () => {
    const env = await ready({ caps: CARDS_IN }, DEVS, {
      ...DEFAULT_STATE,
      [SW]: { type: 1, payload: { value: true } },
    });
    expect(rowOf(msgOf(env, 1))).toEqual([
      { id: `geraet:${SW}:aus`, label: 'Ausschalten', style: 'danger', icon: 'power' },
      nameBtn(SW, 'Tor'),
      delBtn(SW, 'Tor'),
    ]);
  });

  it('[AK Umbenennen/Entfernen] Smart Alarm und Storage Monitor: nur Umbenennen und Entfernen', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(rowOf(msgOf(env, 2))).toEqual([nameBtn(AL, 'Raid-Alarm'), delBtn(AL, 'Raid-Alarm')]);
    expect(rowOf(msgOf(env, 3))).toEqual([nameBtn(ST, 'Lager'), delBtn(ST, 'Lager')]);
  });

  it('[AK Umbenennen/Entfernen] Vorbelegung und Bestätigungstext nutzen alias vor Kopplungsname', async () => {
    const env = await ready({ caps: CARDS_IN });
    await say(env, '!rust geraet 2 name Keller');
    await env.app.devicesTick();
    expect(rowOf(msgOf(env, 2))).toEqual([nameBtn(AL, 'Keller'), delBtn(AL, 'Keller')]);
  });

  it('[AK Umbenennen/Entfernen] Vorbelegung höchstens 50 Zeichen', async () => {
    const long = 'n'.repeat(70);
    const env = await ready({ caps: CARDS_IN }, [{ id: ST, type: 3, name: long }]);
    const b = rowOf(msgOf(env, 1)).find((x) => x.id === `geraet:${ST}:name`)!;
    expect(b.input!.maxLength).toBe(50);
    expect(b.input!.value!.length).toBeLessThanOrEqual(50);
    expect(long.startsWith(b.input!.value!)).toBe(true);
    expect(b.input!.value!.length).toBeGreaterThan(0);
  });

  it('[AK Ohne Eingabe] ohne buttonInputs: weder Umbenennen noch Entfernen; Schalter bleibt', async () => {
    const env = await ready({ caps: CARDS_BTN });
    expect(ids(msgOf(env, 1))).toEqual([`geraet:${SW}:an`]);
    expect(allButtons(msgOf(env, 2))).toEqual([]);
    expect(allButtons(msgOf(env, 3))).toEqual([]);
    const sent = env.chat.sent.flatMap((m) => (m.buttons ?? []).flat());
    expect(sent.some((b) => /name$|entfernen$/.test(b.id))).toBe(false);
  });

  it('[AK Ohne Eingabe] Fähigkeit buttonInputs ohne buttons: gar keine Buttons', async () => {
    const env = await ready({ caps: ['cards', 'buttonInputs'] });
    for (const m of env.chat.live(GER)) expect(allButtons(m)).toEqual([]);
  });

  it('[AK Text] Text mit buttons und buttonInputs (ohne cards): Buttons wie bei Karten', async () => {
    const env = await ready({ caps: ['buttons', 'buttonInputs'] });
    expect(msgOf(env, 1).cards).toBeUndefined();
    expect(ids(msgOf(env, 1))).toEqual([`geraet:${SW}:an`, `geraet:${SW}:name`, `geraet:${SW}:entfernen`]);
    expect(ids(msgOf(env, 3))).toEqual([`geraet:${ST}:name`, `geraet:${ST}:entfernen`]);
  });

  it('[AK Nicht gesperrt] nicht erreichbar: Schalter gesperrt, Umbenennen und Entfernen nicht', async () => {
    const env = await ready({ caps: CARDS_IN });
    env.relay.unreachable.add(String(SW));
    env.relay.unreachable.add(String(AL));
    await env.app.devicesTick();
    const own = rowOf(msgOf(env, 1)).filter((b) => /name$|entfernen$/.test(b.id));
    expect(own).toEqual([nameBtn(SW, 'Tor'), delBtn(SW, 'Tor')]);
    const sw = rowOf(msgOf(env, 1)).filter((b) => /:an$|:aus$/.test(b.id));
    expect(sw.length).toBeGreaterThan(0);
    expect(sw.every((b) => b.disabled === true)).toBe(true);
    expect(rowOf(msgOf(env, 2))).toEqual([nameBtn(AL, 'Raid-Alarm'), delBtn(AL, 'Raid-Alarm')]);
  });

  it('[AK Nicht gesperrt] ohne Verbindung: Umbenennen und Entfernen nicht gesperrt', async () => {
    const env = await boot({ caps: CARDS_IN, noAutoConnect: true });
    await pairing(env);
    await addDevices(env);
    for (const n of [1, 2, 3]) {
      const own = rowOf(msgOf(env, n)).filter((b) => /name$|entfernen$/.test(b.id));
      expect(own).toHaveLength(2);
      expect(own.every((b) => b.disabled === undefined)).toBe(true);
    }
    const sw = rowOf(msgOf(env, 1)).filter((b) => /:an$|:aus$/.test(b.id));
    expect(sw.length).toBeGreaterThan(0);
    expect(sw.every((b) => b.disabled === true)).toBe(true);
  });

  it('[AK Ohne Eingabe] Moduswechsel: buttonInputs verschwindet, Karten verlieren Umbenennen/Entfernen', async () => {
    const env = await ready({ caps: CARDS_IN });
    env.chat.caps = new Set(CARDS_BTN);
    await env.app.devicesTick();
    expect(ids(msgOf(env, 1))).toEqual([`geraet:${SW}:an`]);
    expect(allButtons(msgOf(env, 2))).toEqual([]);
  });
});

describe('RCP-0016-buttons Umbenennen per Druck', () => {
  it('[AK Umbenennen] Admin: Wert wird neuer Name, Rückmeldung, Karte und Vorbelegung zeigen ihn', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW, 'Haupttor')).toBe('Gerät 1 heißt jetzt Haupttor');
    expect(rows(env.file)[0]!.alias).toBe('Haupttor');
    await vi.waitFor(() => expect(cardOf(env, 1).title).toBe('Haupttor'));
    await vi.waitFor(() => expect(rowOf(msgOf(env, 1))[1]).toEqual(nameBtn(SW, 'Haupttor')));
    expect(rowOf(msgOf(env, 1))[2]).toEqual(delBtn(SW, 'Haupttor'));
  });

  it('[AK Umbenennen] Nummer in der Rückmeldung ist die Position des Geräts', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 3, ST, 'Vorrat')).toBe('Gerät 3 heißt jetzt Vorrat');
    expect(rows(env.file)[2]!.alias).toBe('Vorrat');
  });

  it('[AK Rechte] Moderator darf umbenennen', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 2, AL, 'Keller', MOD)).toBe('Gerät 2 heißt jetzt Keller');
  });

  it('[AK Umbenennen] gleiche Wirkung wie der Befehl: Befehl danach sieht denselben Stand', async () => {
    const env = await ready({ caps: CARDS_IN });
    await rename(env, 1, SW, 'Haupttor');
    expect(await say(env, '!rust geraet 1 name Nebentor', ADMIN)).toBe('Gerät 1 heißt jetzt Nebentor');
    expect(rows(env.file)[0]!.alias).toBe('Nebentor');
  });

  it('[AK Rechte] normales Mitglied: Rechte-Antwort, nichts geändert', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW, 'Hack', ALICE)).toBe(RIGHTS);
    expect(rows(env.file)[0]!.alias).toBeNull();
    expect(cardOf(env, 1).title).toBe('Tor');
  });

  it('[AK Rechte] Nicht-Staff mit leerem Wert: Rechte-Antwort kommt vor Name fehlt.', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW, undefined, BOB)).toBe(RIGHTS);
  });

  it('[AK Umbenennen] fehlender Wert: Name fehlt., nichts geändert', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW)).toBe('Name fehlt.');
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[AK Umbenennen] leerer oder nur aus Leerraum bestehender Wert: Name fehlt.', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW, '')).toBe('Name fehlt.');
    expect(await rename(env, 1, SW, ' \n\t ')).toBe('Name fehlt.');
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[AK Umbenennen] genau 50 Zeichen bleiben erhalten, längere werden auf 50 gekürzt', async () => {
    const env = await ready({ caps: CARDS_IN });
    const fifty = 'x'.repeat(50);
    expect(await rename(env, 1, SW, fifty)).toBe(`Gerät 1 heißt jetzt ${fifty}`);
    expect(rows(env.file)[0]!.alias).toBe(fifty);
    expect(await rename(env, 2, AL, 'y'.repeat(80))).toBe(`Gerät 2 heißt jetzt ${'y'.repeat(50)}`);
    expect(rows(env.file)[1]!.alias).toBe('y'.repeat(50));
  });

  it('[AK Umbenennen] Neutralisierung: Umbrüche und Steuerzeichen werden zu einem Leerzeichen, Rand getrimmt', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await rename(env, 1, SW, '  Haupt\n\u0007tor  ')).toBe('Gerät 1 heißt jetzt Haupt tor');
    expect(rows(env.file)[0]!.alias).toBe('Haupt tor');
  });

  it('[AK Nicht gesperrt] Umbenennen geht bei nicht erreichbarem Gerät, ohne Anfrage an das Spiel', async () => {
    const env = await ready({ caps: CARDS_IN });
    env.relay.unreachable.add(String(SW));
    await env.app.devicesTick();
    const sets = env.relay.count('setEntityValue');
    expect(await rename(env, 1, SW, 'Tor neu')).toBe('Gerät 1 heißt jetzt Tor neu');
    expect(env.relay.count('setEntityValue')).toBe(sets);
  });

  it('[AK Nicht gesperrt] Umbenennen geht ohne Verbindung', async () => {
    const env = await boot({ caps: CARDS_IN, noAutoConnect: true });
    await pairing(env);
    await addDevices(env);
    expect(await rename(env, 1, SW, 'Ohne Netz')).toBe('Gerät 1 heißt jetzt Ohne Netz');
    expect(rows(env.file)[0]!.alias).toBe('Ohne Netz');
  });

  it('[AK Kein Hinweis mehr] Umbenennen-Button antwortet nie mit dem Befehlshinweis', async () => {
    const env = await ready({ caps: CARDS_IN });
    for (const [v, u] of [
      [undefined, ALICE],
      ['Neu', ALICE],
      ['Neu', ADMIN],
    ] as const) {
      expect(await rename(env, 2, AL, v, u)).not.toMatch(/Umbenennen mit !rust/);
    }
  });

  it('[Schnittstelle Druck] Druck wird ohne Warten auf hängenden Tick beantwortet', async () => {
    const env = await ready({ caps: CARDS_IN });
    const msgId = msgOf(env, 1).id;
    let release!: () => void;
    env.relay.holdInfo = new Promise<void>((r) => (release = r));
    const tick = env.app.devicesTick();
    await settle();
    const iid = env.chat.press(ADMIN, msgId, `geraet:${SW}:name`, GER, 'Schnell');
    expect(await respondText(env, iid)).toBe('Gerät 1 heißt jetzt Schnell');
    env.relay.holdInfo = null;
    release();
    await tick;
  });

  it('[Schnittstelle Druck] alte Nachricht: Gerät unbekannt., nichts geändert', async () => {
    const env = await ready({ caps: CARDS_IN });
    const id = env.chat.press(ADMIN, msgOf(env, 1).id + 5000, `geraet:${SW}:name`, GER, 'Neu');
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[Schnittstelle Druck] anderer Kanal: Gerät unbekannt., nichts geändert', async () => {
    const env = await ready({ caps: CARDS_IN });
    const id = env.chat.press(ADMIN, msgOf(env, 1).id, `geraet:${SW}:name`, GER2, 'Neu');
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
    expect(rows(env.file)[0]!.alias).toBeNull();
  });

  it('[Schnittstelle Druck] unbekannte Entity-ID: Gerät unbekannt.', async () => {
    const env = await ready({ caps: CARDS_IN });
    const id = env.chat.press(ADMIN, msgOf(env, 1).id, 'geraet:99999:name', GER, 'Neu');
    expect(await respondText(env, id)).toBe('Gerät unbekannt.');
  });
});

describe('RCP-0016-buttons Entfernen per Druck', () => {
  it('[AK Entfernen] Admin: Gerät und Karte weg, Rückmeldung mit Nummer und Name, Nummern rücken nach', async () => {
    const env = await ready({ caps: CARDS_IN });
    const id = msgOf(env, 2).id;
    expect(await remove(env, 2, AL)).toBe('Gerät 2 (Raid-Alarm) entfernt');
    expect(env.chat.deletes).toContain(id);
    expect(env.chat.live(GER)).toHaveLength(2);
    expect(rows(env.file)).toHaveLength(2);
    expect(await say(env, '!rust geraete', ALICE)).toBe('1. Smart Switch Tor\n2. Storage Monitor Lager');
    await env.app.devicesTick();
    expect(env.chat.live(GER)).toHaveLength(2);
  });

  it('[AK Entfernen] Moderator darf entfernen; Name in der Rückmeldung ist der alias', async () => {
    const env = await ready({ caps: CARDS_IN });
    await say(env, '!rust geraet 1 name Haupttor');
    expect(await remove(env, 1, SW, MOD)).toBe('Gerät 1 (Haupttor) entfernt');
    expect(rows(env.file)).toHaveLength(2);
  });

  it('[AK Rechte] normales Mitglied: Rechte-Antwort, Gerät und Karte bleiben', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await remove(env, 1, SW, ALICE)).toBe(RIGHTS);
    expect(rows(env.file)).toHaveLength(3);
    expect(env.chat.deletes).toEqual([]);
    expect(env.chat.live(GER)).toHaveLength(3);
  });

  it('[AK Nicht gesperrt] Entfernen geht ohne Verbindung', async () => {
    const env = await boot({ caps: CARDS_IN, noAutoConnect: true });
    await pairing(env);
    await addDevices(env);
    expect(await remove(env, 1, SW)).toBe('Gerät 1 (Tor) entfernt');
    expect(rows(env.file)).toHaveLength(2);
  });

  it('[Schnittstelle Druck] zweiter Druck auf die entfernte Karte: Gerät unbekannt.', async () => {
    const env = await ready({ caps: CARDS_IN });
    const msgId = msgOf(env, 1).id;
    const first = env.chat.press(ADMIN, msgId, `geraet:${SW}:entfernen`);
    expect(await respondText(env, first)).toBe('Gerät 1 (Tor) entfernt');
    const again = env.chat.press(ADMIN, msgId, `geraet:${SW}:entfernen`);
    expect(await respondText(env, again)).toBe('Gerät unbekannt.');
    expect(rows(env.file)).toHaveLength(2);
  });

  it('[Schnittstelle Druck] alte Nachricht und anderer Kanal: Gerät unbekannt., nichts entfernt', async () => {
    const env = await ready({ caps: CARDS_IN });
    const old = env.chat.press(ADMIN, msgOf(env, 1).id + 5000, `geraet:${SW}:entfernen`);
    expect(await respondText(env, old)).toBe('Gerät unbekannt.');
    const other = env.chat.press(ADMIN, msgOf(env, 1).id, `geraet:${SW}:entfernen`, GER2);
    expect(await respondText(env, other)).toBe('Gerät unbekannt.');
    expect(rows(env.file)).toHaveLength(3);
    expect(env.chat.deletes).toEqual([]);
  });
});

describe('RCP-0016-buttons Schalten und Befehle bleiben', () => {
  it('[AK Kein Hinweis mehr] Einschalten führt weiter selbst aus (Buttons mit buttonInputs)', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await pressText(env, 1, `geraet:${SW}:an`)).toBe('Tor ist an.');
    expect(env.relay.count('setEntityValue')).toBe(1);
  });

  it('[AK Befehle] !rust geraete, name und entfernen funktionieren unverändert (auch mit buttonInputs)', async () => {
    const env = await ready({ caps: CARDS_IN });
    expect(await say(env, '!rust geraete', ALICE)).toBe(
      '1. Smart Switch Tor\n2. Smart Alarm Raid-Alarm\n3. Storage Monitor Lager',
    );
    expect(await say(env, '!rust geraet 2 name Keller Alarm', ADMIN)).toBe('Gerät 2 heißt jetzt Keller Alarm');
    expect(await say(env, '!rust geraet 1 name Tür', MOD)).toBe('Gerät 1 heißt jetzt Tür');
    expect(await say(env, '!rust geraet 1 name Hack', ALICE)).toBe(RIGHTS);
    expect(await say(env, '!rust geraet 2 entfernen', MOD)).toBe('Gerät 2 (Keller Alarm) entfernt');
    const unknown = 'Gerät unbekannt. Die Nummern stehen in `!rust geraete`.';
    expect(await say(env, '!rust geraet 9 name X', ADMIN)).toBe(unknown);
  });

  it('[AK Befehle] ohne buttonInputs bleiben die Befehle die einzige Möglichkeit', async () => {
    const env = await ready({ caps: CARDS_BTN });
    expect(await say(env, '!rust geraet 1 name Tür', ADMIN)).toBe('Gerät 1 heißt jetzt Tür');
    expect(await say(env, '!rust geraet 1 entfernen', ADMIN)).toBe('Gerät 1 (Tür) entfernt');
  });
});

describe('RCP-0016-buttons Fix-Runde (Klarstellungen nach dem Review)', () => {
  async function hang(env: Env) {
    let release!: () => void;
    env.relay.holdInfo = new Promise<void>((r) => (release = r));
    const tick = env.app.devicesTick();
    await settle();
    return async () => {
      env.relay.holdInfo = null;
      release();
      await tick;
    };
  }

  it('[Klarstellung] Entfernen wird ohne Warten auf hängenden Tick beantwortet', async () => {
    const env = await ready({ caps: CARDS_IN });
    const msgId = msgOf(env, 1).id;
    const done = await hang(env);
    const iid = env.chat.press(ADMIN, msgId, `geraet:${SW}:entfernen`);
    expect(await respondText(env, iid)).toBe('Gerät 1 (Tor) entfernt');
    expect(rows(env.file)).toHaveLength(2);
    await done();
  });

  it('[Klarstellung] Doppeldruck Entfernen bei hängendem Tick: zweiter Druck Gerät unbekannt., nachgerücktes Gerät bleibt', async () => {
    const env = await ready({ caps: CARDS_IN });
    const msgId = msgOf(env, 1).id;
    const done = await hang(env);
    const first = env.chat.press(ADMIN, msgId, `geraet:${SW}:entfernen`);
    const second = env.chat.press(ADMIN, msgId, `geraet:${SW}:entfernen`);
    await vi.waitFor(() => expect(env.chat.responses.has(first) && env.chat.responses.has(second)).toBe(true));
    expect([env.chat.responses.get(first), env.chat.responses.get(second)]).toEqual([
      'Gerät 1 (Tor) entfernt',
      'Gerät unbekannt.',
    ]);
    const left = rows(env.file);
    expect(left.map((r) => String(r.entity_id))).toEqual([String(AL), String(ST)]);
    await done();
  });

  it('[Klarstellung] Umbenennen und Entfernen treffen das gedrückte Gerät, wenn sich Nummern ändern', async () => {
    const env = await ready({ caps: CARDS_IN });
    const swMsg = msgOf(env, 1).id;
    const alMsg = msgOf(env, 2).id;
    const stMsg = msgOf(env, 3).id;
    const done = await hang(env);
    const rm = env.chat.press(ADMIN, swMsg, `geraet:${SW}:entfernen`);
    expect(await respondText(env, rm)).toBe('Gerät 1 (Tor) entfernt');
    // Raid-Alarm ist jetzt Nummer 1, Lager Nummer 2
    const rn = env.chat.press(ADMIN, alMsg, `geraet:${AL}:name`, GER, 'Keller');
    expect(await respondText(env, rn)).toBe('Gerät 1 heißt jetzt Keller');
    const rm2 = env.chat.press(ADMIN, stMsg, `geraet:${ST}:entfernen`);
    expect(await respondText(env, rm2)).toBe('Gerät 2 (Lager) entfernt');
    const left = rows(env.file);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ alias: 'Keller' });
    await done();
  });

  it('[Klarstellung] Neutralisierung: <@ im Alias wird in Rückmeldung und confirm.text entschärft, Vorbelegung nicht', async () => {
    const env = await ready({ caps: CARDS_IN });
    const reply = await rename(env, 1, SW, 'Hi <@abc>');
    expect(reply).toContain('<​@');
    expect(reply).not.toContain('<@');
    const entf = () => rowOf(msgOf(env, 1)).find((b) => b.id.endsWith(':entfernen'))!;
    await vi.waitFor(() => expect(entf().confirm!.text).toContain('<​@'));
    expect(entf().confirm!.text).not.toContain('<@abc');
    const input = rowOf(msgOf(env, 1)).find((b) => b.id.endsWith(':name'))!.input!;
    expect(input.value).toBe('Hi <@abc>');
    // unverändertes Abschicken ergibt denselben Namen
    await rename(env, 1, SW, input.value);
    expect(rows(env.file)[0]!.alias).toBe('Hi <@abc>');
  });

  it('[Klarstellung] Emoji im Kopplungsnamen: Vorbelegung höchstens 50 UTF-16-Einheiten, kein einzelnes Surrogat am Ende', async () => {
    const name = '🔥'.repeat(30);
    const env = await ready({ caps: CARDS_IN }, [{ id: ST, type: 3, name }]);
    const v = rowOf(msgOf(env, 1)).find((b) => b.id.endsWith(':name'))!.input!.value!;
    expect(v.length).toBeLessThanOrEqual(50);
    expect(v.length).toBeGreaterThan(0);
    expect(/[\ud800-\udbff]$/.test(v)).toBe(false);
    expect(name.startsWith(v)).toBe(true);
  });
});
