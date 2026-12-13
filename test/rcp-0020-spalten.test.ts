// RCP-0020-spalten: Verhaltenstests für die Spaltenanzeige der Karte „Spieler online“ (Aufbau wie rcp-0018-spieler).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { mapAsApp, trackAsApp } from './helpers/tracker.js';
import type {
  BattlemetricsError,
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
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0020-')), 'rc.sqlite');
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

const UTC = { timeZone: 'UTC' };

/** Pairing, Zuordnung (wie die App, RCP-0053), erster Abruf mit drei Spielern; Uhr danach bei T0 + 10 s (10:00 UTC) */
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

/** n Spieler, längste Spielzeit zuerst: Spieler0000 hat die längste Sitzung */
const many =
  (n: number, pad = '') =>
  (t: number) =>
    Array.from({ length: n }, (_, i) =>
      pl(t, String(5000 + i), `Spieler${String(i).padStart(4, '0')}${pad}`, 1000 - i),
    );
const fieldsOf = (c: Card) => c.fields ?? [];
const rows = (f: CardField) => f.value.split('\n');
const idx = (row: string) => Number(/^Spieler(\d{4})/.exec(row)![1]);
const rest = (c: Card) => {
  const m = /^… und (\d+) weitere$/.exec(c.text ?? '');
  return m ? Number(m[1]) : 0;
};

describe('RCP-0020-spalten Spaltenzahl und Verteilung (mit Karten)', () => {
  it.each([
    [1, ['1'], [1]],
    [17, ['1–17'], [17]],
    [18, ['1–9', '10–18'], [9, 9]],
    [35, ['1–12', '13–24', '25–35'], [12, 12, 11]],
    [50, ['1–17', '18–34', '35–50'], [17, 17, 16]],
  ] as [number, string[], number[]][])(
    '[AK Spalten, Schnittstelle k=min(3,ceil(n/17))] %i Spieler: Platzbereiche und Zeilenzahl',
    async (n, names, sizes) => {
      const env = await ready({}, many(n));
      const card = cardOf(spieler(env)[0]!);
      expect(card.title).toBe(`Spieler online: ${n} · ${BMNAME}`);
      expect(fieldsOf(card).map((f) => f.name)).toEqual(names);
      expect(fieldsOf(card).map((f) => rows(f).length)).toEqual(sizes);
      expect(card.footer).toBe('Battlemetrics 10:00');
      expect(card.tone).toBe('info');
      expect(card.text ?? '').not.toContain('Spieler0');
      expect(card.text ?? '').not.toContain('weitere');
    },
  );

  it('[AK Reihenfolge über die Spalten] erst Spalte 1 von oben nach unten, dann Spalte 2 ...; längste Spielzeit zuerst', async () => {
    const env = await ready({}, many(35));
    const all = fieldsOf(cardOf(spieler(env)[0]!)).flatMap(rows);
    expect(all.map(idx)).toEqual(Array.from({ length: 35 }, (_, i) => i));
    expect(all[0]).toBe('Spieler0000 – 16 h 40 min');
    expect(all[1]).toBe('Spieler0001 – 16 h 39 min');
  });

  it('[AK höchstens 50, 118 Spieler] drei Spalten mit den ersten 50, Text „… und 68 weitere“', async () => {
    const env = await ready({}, many(118));
    const card = cardOf(spieler(env)[0]!);
    expect(card.title).toBe(`Spieler online: 118 · ${BMNAME}`);
    expect(fieldsOf(card).map((f) => f.name)).toEqual(['1–17', '18–34', '35–50']);
    const all = fieldsOf(card).flatMap(rows);
    expect(all.map(idx)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(card.text).toBe('… und 68 weitere');
    expect(card.footer).toBe('Battlemetrics 10:00');
  });

  it('[AK höchstens 50] genau 51 Spieler: 50 gezeigt, „… und 1 weitere“', async () => {
    const env = await ready({}, many(51));
    const card = cardOf(spieler(env)[0]!);
    expect(fieldsOf(card).flatMap(rows)).toHaveLength(50);
    expect(card.text).toBe('… und 1 weitere');
  });

  it('[AK 1024-Grenze] zu lange Spalte: letzte Zeilen fallen weg, Platzbereich nennt die gezeigten Plätze, Rest im Text', async () => {
    const pad = 'x'.repeat(60);
    const env = await ready({}, many(17, pad));
    const card = cardOf(spieler(env)[0]!);
    const fs = fieldsOf(card);
    expect(fs).toHaveLength(1);
    const shown = rows(fs[0]!);
    expect(fs[0]!.value.length).toBeLessThanOrEqual(1024);
    expect(shown.length).toBeLessThan(17);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.map(idx)).toEqual(Array.from({ length: shown.length }, (_, i) => i));
    expect(fs[0]!.name).toBe(`1–${shown.length}`);
    expect(card.text).toBe(`… und ${17 - shown.length} weitere`);
    // maximal gefüllt: die nächste Zeile hätte die Grenze gesprengt
    const nextLen = `Spieler${String(shown.length).padStart(4, '0')}${pad} – 16 h`.length;
    expect(fs[0]!.value.length + 1 + nextLen).toBeGreaterThan(1024);
  });

  it('[AK 1024-Grenze, mehrere Spalten] jede Spalte höchstens 1024 Zeichen, Rest zählt alle weggefallenen Zeilen', async () => {
    const env = await ready({}, many(40, 'y'.repeat(60)));
    const card = cardOf(spieler(env)[0]!);
    const fs = fieldsOf(card);
    expect(fs).toHaveLength(3);
    let shownTotal = 0;
    for (const f of fs) {
      expect(f.value.length).toBeLessThanOrEqual(1024);
      shownTotal += rows(f).length;
    }
    expect(shownTotal).toBeLessThan(40);
    expect(rest(card)).toBe(40 - shownTotal);
    // Spalte 2 beginnt an ihrem regulären Anfang (Platz 15 bei 14 je Spalte)
    expect(idx(rows(fs[0]!)[0]!)).toBe(0);
    expect(idx(rows(fs[1]!)[0]!)).toBe(14);
    expect(fs[1]!.name.startsWith('15')).toBe(true);
  });

  it('[AK 0 online] Text „Niemand online.“, keine Felder', async () => {
    const env = await ready({}, () => []);
    const card = cardOf(spieler(env)[0]!);
    expect(card.text).toBe('Niemand online.');
    expect(card.fields ?? []).toEqual([]);
  });

  it('[AK Spalten statt Text] die drei Spieler der Basisliste stehen in einem Feld „1–3“, nicht im text', async () => {
    const env = await ready();
    const card = cardOf(spieler(env)[0]!);
    expect(fieldsOf(card)).toHaveLength(1);
    expect(fieldsOf(card)[0]!.name).toBe('1–3');
    expect(fieldsOf(card)[0]!.value).toBe('Anna – 1 h 50 min\nBernd – 50 min\nAnton – 30 min');
    expect(card.text ?? '').toBe('');
  });
});

describe('RCP-0020-spalten getrackt, Aktualisierung (mit Karten)', () => {
  it('[AK getrackt bleiben markiert] getrackter Spieler in der zweiten Spalte trägt „(getrackt: Raid)“', async () => {
    const env = await ready({}, many(20));
    // RCP-0053: Tracken geschieht in der App
    expect(await trackAsApp(env.db, env.app, '18 Raid')).toContain('getrackt');
    await settle();
    await ptick(env);
    const fs = fieldsOf(cardOf(spieler(env)[0]!));
    expect(fs.map((f) => f.name)).toEqual(['1–10', '11–20']);
    const row = rows(fs[1]!).find((r) => r.startsWith('Spieler0017 '))!;
    expect(row).toBe('Spieler0017 – 16 h 23 min (getrackt: Raid)');
    expect(rows(fs[0]!).some((r) => r.includes('getrackt'))).toBe(false);
  });

  it('[AK wie RCP-0018] veralteter Stand: Letzter Stand, Ton warning, Spalten bleiben', async () => {
    const env = await ready({}, many(20));
    env.time.t += 6 * MIN;
    await ptick(env);
    const card = cardOf(spielerEdits(env).at(-1)!);
    expect(card.footer).toBe('Letzter Stand 10:00');
    expect(card.tone).toBe('warning');
    expect(fieldsOf(card)).toHaveLength(2);
  });

  it('[AK wie RCP-0018] Grund: Titel und Text, keine Felder', async () => {
    const env = await ready({}, many(20));
    for (const fp of [ALICE, BOB]) {
      env.push.fire(fp, 'pairing', srvFor(fp, SRV2));
      await settle();
    }
    useServer(env, 2);
    await settle();
    await ptick(env);
    const card = cardOf(spielerEdits(env).at(-1)!);
    expect(card.title).toBe('Spieler online');
    expect(card.text).toBe('kein Server zugeordnet');
    expect(card.fields ?? []).toEqual([]);
  });

  it('[AK Aktualisierung] Wechsel von 17 auf 18 Spieler bearbeitet dieselbe Nachricht von einer auf zwei Spalten', async () => {
    const env = await ready({}, many(17));
    const first = spieler(env)[0]!;
    expect(fieldsOf(cardOf(first))).toHaveLength(1);
    bmOf(env).players = many(18)(env.time.t);
    await poll(env);
    const edit = spielerEdits(env).at(-1)!;
    expect(edit.messageId).toBe(first.id);
    expect(fieldsOf(cardOf(edit)).map((f) => f.name)).toEqual(['1–9', '10–18']);
  });

  it('[AK Neutralisierung] Namen in Spalten ohne wirksame Erwähnung, eine Zeile je Spieler', async () => {
    const env = await ready({}, (t) => [pl(t, '1001', 'Evil <@aa:01>\nZweite Zeile', 90), pl(t, '1002', 'Bob', 10)]);
    const f = fieldsOf(cardOf(spieler(env)[0]!))[0]!;
    expect(f.value).not.toContain('<@');
    expect(rows(f)).toHaveLength(2);
  });
});

describe('RCP-0020-spalten Textmodus', () => {
  const textLines = (env: Env) => spieler(env)[0]!.content.split('\n');

  it('[AK Textmodus] 50 Spieler: eine Zeile je Spieler, kein „weitere“', async () => {
    const env = await ready({ caps: ['alarms'] }, many(50));
    const ls = textLines(env);
    expect(ls[0]).toBe(`Spieler online: 50 · ${BMNAME}`);
    expect(ls.slice(1, -1).map(idx)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(ls.at(-1)).toBe('Battlemetrics 10:00');
    expect(spieler(env)[0]!.extra?.cards).toBeUndefined();
  });

  it('[AK Textmodus] 118 Spieler: 50 Zeilen, dann „… und 68 weitere“, dann Fußzeile', async () => {
    const env = await ready({ caps: ['alarms'] }, many(118));
    const ls = textLines(env);
    expect(ls).toHaveLength(1 + 50 + 1 + 1);
    expect(ls[0]).toBe(`Spieler online: 118 · ${BMNAME}`);
    expect(ls.slice(1, 51).map(idx)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(ls[51]).toBe('… und 68 weitere');
    expect(ls[52]).toBe('Battlemetrics 10:00');
  });

  it('[AK Textmodus, 3800-Zeichen-Grenze] 50 lange Namen: Zeilen werden gekürzt, Rest zählt mit', async () => {
    const env = await ready({ caps: ['alarms'] }, many(50, 'z'.repeat(100)));
    const ls = textLines(env);
    const m = /^… und (\d+) weitere$/.exec(ls.at(-2)!);
    expect(m).not.toBeNull();
    const shown = ls.slice(1, -2);
    expect(shown.join('\n').length).toBeLessThanOrEqual(3800);
    expect(shown.length).toBeLessThan(50);
    expect(shown.length + Number(m![1])).toBe(50);
    expect(ls.at(-1)).toBe('Battlemetrics 10:00');
  });
});
