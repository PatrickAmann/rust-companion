// RCP-0023-zeit: Verhaltenstests für `!time` (App-Ebene mit Fake-Relay mit steuerbarem getTime, steuerbarer Uhr, echter SQLite;
// Aufbau wie rcp-0011-info und rcp-0017-hilfe).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.parse('2026-12-07T10:00:00Z');
const CH = 7;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');

interface Extra {
  cards?: { title: string; text?: string; fields?: { name: string; value: string }[] }[];
}
interface Sent {
  id: number;
  channelId: number;
  content: string;
  extra?: Extra;
}

class FakeChat {
  sent: Sent[] = [];
  capabilities?: () => ReadonlySet<string>;
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1000;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string, extra?: Extra) {
    const id = this.id++;
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    return id;
  }
  async edit() {}
  async openDm(fp: string) {
    return DM[fp] ?? 599;
  }
  memberName(fp: string) {
    return fp === ALICE ? 'Alice' : fp === BOB ? 'Bob' : undefined;
  }
  memberRole(fp: string) {
    return fp === ADMIN ? 'admin' : 'user';
  }
  channels() {
    return [{ id: CH, name: 'allgemein', kind: 'text' as const }];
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

interface Conn {
  opts: { serverId: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const TIME_BASE = { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 };

class FakeRelay {
  conns: Conn[] = [];
  time: Record<string, unknown> = { ...TIME_BASE };
  failTime: Error | null = null;
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getTime' in body) {
          if (this.failTime) throw this.failTime;
          return { seq: 2, time: this.time };
        }
        if ('getInfo' in body) {
          return {
            seq: 1,
            info: { name: 'S', map: 'Procedural Map', mapSize: 3500, wipeTime: 0, players: 1, maxPlayers: 10 },
          };
        }
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: { members: [] } };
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
  getTimeCount() {
    return this.conns.flatMap((c) => c.requests).filter((r) => 'getTime' in r).length;
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

type TimeApp = ReturnType<typeof createApp> & { timeTick(): Promise<void> };

async function boot(o: { file?: string; caps?: string[] } = {}) {
  const time = { t: T0 };
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0023-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  const push = new FakePush();
  const relay = new FakeRelay();
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: () => {},
    db: openDb(file),
    auth: new FakeAuth(),
    push,
    relay,
  } as never) as TimeApp;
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

const wrap = (h: number) => ((h % 24) + 24) % 24;

/** Eine Probe: Uhr um `advance` weiter, Spielzeit setzen, Tick */
async function probe(env: Env, gameTime: number, advance = 0) {
  env.time.t += advance;
  env.relay.time = { ...TIME_BASE, time: wrap(gameTime) };
  await env.app.timeTick();
}

/** `steps` Schritte à `stepMs` mit `rate` Spielstunden je echter Minute ab `start`; liefert die letzte Spielzeit */
async function learn(env: Env, start: number, rate: number, steps: number, stepMs = 30 * SEC) {
  let gt = start;
  await probe(env, gt);
  for (let i = 0; i < steps; i++) {
    gt += (rate * stepMs) / MIN;
    await probe(env, gt, stepMs);
  }
  return wrap(gt);
}

async function ask(env: Env, gameTime: number | undefined, text = '!time', author = ALICE, dm = false, gap = 0) {
  env.time.t += gap;
  if (gameTime !== undefined) env.relay.time = { ...TIME_BASE, time: wrap(gameTime) };
  const ch = dm ? DM[author]! : CH;
  const before = env.chat.to(ch).length;
  env.chat.say(text, author, dm);
  await vi.waitFor(() => expect(env.chat.to(ch).length).toBeGreaterThan(before));
  await sleep(30);
  return env.chat.to(ch).slice(before);
}
const reply = async (env: Env, gt: number | undefined, text = '!time') => (await ask(env, gt, text)).join('\n');
/** `!time` nach 6 min Pause (eine Probe davor ist damit verworfen, die Messung bleibt unberührt) */
const replyLater = async (env: Env, gt: number) => (await ask(env, gt, '!time', ALICE, false, 6 * MIN)).join('\n');

async function silent(env: Env, text: string, author = ALICE, dm = false) {
  const n = env.chat.sent.length;
  env.chat.say(text, author, dm);
  await sleep(150);
  return env.chat.sent.slice(n);
}

type Phase = { rate: number; minutes: number };
const stored = (file: string) => {
  const db = openDb(file);
  const row = db.select().from(rustState).where(eq(rustState.key, 'gameTime')).get();
  db.$client.close();
  return row ? (JSON.parse(row.value) as Record<string, { day?: Phase; night?: Phase }>) : undefined;
};

describe('RCP-0023-zeit Uhrzeit', () => {
  it('[AK !time Uhrzeit] Kanal: HH:MM, Minuten abgerundet, unbekannte Phase mit Hinweis', async () => {
    const env = await boot();
    await pairing(env);
    expect(await reply(env, 4.72)).toBe('04:43 (Tag-/Nacht-Länge wird noch gemessen)');
    expect(await reply(env, 9.999)).toBe('09:59 (Tag-/Nacht-Länge wird noch gemessen)');
    expect(await reply(env, 0)).toBe('00:00 (Tag-/Nacht-Länge wird noch gemessen)');
    expect(await reply(env, 23.5)).toBe('23:30 (Tag-/Nacht-Länge wird noch gemessen)');
  });

  it('[AK !time per DM] Antwort kommt in der DM, nicht im Kanal', async () => {
    const env = await boot();
    await pairing(env);
    const r = await ask(env, 15.5, '!time', ALICE, true);
    expect(r).toEqual(['15:30 (Tag-/Nacht-Länge wird noch gemessen)']);
    expect(env.chat.to(CH)).toEqual([]);
  });

  it('[AK !time] Groß-/Kleinschreibung egal', async () => {
    const env = await boot();
    await pairing(env);
    expect(await reply(env, 8, '!TIME')).toMatch(/^08:00 /);
    expect(await reply(env, 8, '!Time')).toMatch(/^08:00 /);
  });

  it('[AK !time genau so] !timex und !time mit Text dahinter bleiben ohne Antwort', async () => {
    const env = await boot();
    await pairing(env);
    expect(await silent(env, '!timex')).toEqual([]);
    expect(await silent(env, '!time jetzt')).toEqual([]);
    expect(await silent(env, '!time now', ALICE, true)).toEqual([]);
  });
});

describe('RCP-0023-zeit Messung und Ausgabe', () => {
  it('[AK bekannte Phase Tag] nach 5 min Messung am Tag: „HH:MM – <n> Minuten bis Nacht“', async () => {
    const env = await boot();
    await pairing(env);
    // 10 Schritte à 30 s mit 0,5 Spielstunden je Minute: 8,0 -> 10,5
    const last = await learn(env, 8, 0.5, 10);
    expect(last).toBe(10.5);
    // 7,5 h / 0,5 h/min = 15 min
    expect(await reply(env, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
  });

  it('[AK bekannte Phase Nacht, Mitternacht] Messung über 24 -> 0 hinweg: „… Minuten bis Tag“', async () => {
    const env = await boot();
    await pairing(env);
    // 1 Spielstunde je Minute: 22,0 -> 27,0 = 3,0
    const last = await learn(env, 22, 1, 10);
    expect(last).toBe(3);
    // 3 h bis 06:00 / 1 h/min
    expect(await reply(env, 3)).toBe('03:00 – 3 Minuten bis Tag');
  });

  it('[AK getrennt für Tag und Nacht] jede Phase nutzt ihre eigene Rate', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10); // Tag: 0,5 h/min
    env.time.t += 6 * MIN;
    await learn(env, 22, 1, 10); // Nacht: 1 h/min
    // Tag: 1 h bis 18:00 bei 0,5 h/min = 2 min; Nacht: 3 h bei 1 h/min = 3 min
    expect(await replyLater(env, 17)).toBe('17:00 – 2 Minuten bis Nacht');
    expect(await replyLater(env, 3)).toBe('03:00 – 3 Minuten bis Tag');
  });

  it('[AK Phase und Grenzen] sunrise <= time < sunset ist Tag, sonst Nacht', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10); // Tag 0,5 h/min
    env.time.t += 6 * MIN;
    await learn(env, 22, 1, 10); // Nacht 1 h/min
    expect(await replyLater(env, 6)).toBe('06:00 – 24 Minuten bis Nacht');
    expect(await replyLater(env, 18)).toBe('18:00 – 12 Minuten bis Tag');
    expect(await replyLater(env, 17.99)).toBe('17:59 – 1 Minute bis Nacht');
    expect(await replyLater(env, 5.99)).toBe('05:59 – 1 Minute bis Tag');
  });

  it('[AK Aufrunden, mindestens 1, „1 Minute“] Minuten aufgerundet, Singular bei 1', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10);
    // Rate 0,5 h/min: 1,0 h -> 2; 0,5 h -> 1; 0,6 h -> 1,2 -> 2; 0,25 h -> 0,5 -> 1
    expect(await replyLater(env, 17)).toBe('17:00 – 2 Minuten bis Nacht');
    expect(await replyLater(env, 17.5)).toBe('17:30 – 1 Minute bis Nacht');
    expect(await replyLater(env, 17.4)).toBe('17:24 – 2 Minuten bis Nacht');
    expect(await replyLater(env, 17.75)).toBe('17:45 – 1 Minute bis Nacht');
  });

  it('[AK Mittel über die gemessene Echtzeit] gewichtet nach Minuten, nicht nach Messungen', async () => {
    const env = await boot();
    await pairing(env);
    await probe(env, 8);
    await probe(env, 9, 1 * MIN); // 1 min mit 1 h/min
    await probe(env, 11, 4 * MIN); // 4 min mit 0,5 h/min -> gesamt 3 h in 5 min = 0,6 h/min
    // 7 h bis 18:00 / 0,6 = 11,67 -> 12 (ungewichtet 0,75 h/min ergäbe 10)
    expect(await reply(env, 11)).toBe('11:00 – 12 Minuten bis Nacht');
  });

  it('[AK bekannt ab 5 min] 4,5 min gemessen: noch unbekannt; 5 min: bekannt', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 9); // 4,5 min
    expect(await reply(env, 10.25)).toBe('10:15 (Tag-/Nacht-Länge wird noch gemessen)');
    await probe(env, 10.5, 30 * SEC); // 5,0 min
    expect(await reply(env, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
  });

  it('[AK Lücke höchstens 5 min] genau 5 min Abstand zählt als Messung', async () => {
    const env = await boot();
    await pairing(env);
    await probe(env, 8);
    await probe(env, 10.5, 5 * MIN);
    expect(await reply(env, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
  });

  it('[AK Lücke > 5 min verworfen] 6 min Abstand ergibt keine Messung', async () => {
    const env = await boot();
    await pairing(env);
    await probe(env, 8);
    await probe(env, 11, 6 * MIN);
    await probe(env, 14, 6 * MIN);
    expect(await reply(env, 14)).toBe('14:00 (Tag-/Nacht-Länge wird noch gemessen)');
  });

  it('[AK Phasenwechsel verworfen] Proben in verschiedenen Phasen ergeben keine Messung', async () => {
    const env = await boot();
    await pairing(env);
    for (let i = 0; i < 7; i++) await probe(env, i % 2 === 0 ? 17.9 : 18.1, i === 0 ? 0 : 2.5 * MIN);
    expect(await reply(env, 17.9)).toBe('17:54 (Tag-/Nacht-Länge wird noch gemessen)');
    expect(await reply(env, 18.1)).toBe('18:06 (Tag-/Nacht-Länge wird noch gemessen)');
  });

  it('[AK !time misst mit] Proben durch !time zählen wie Ticks', async () => {
    const env = await boot();
    await pairing(env);
    await ask(env, 8);
    for (let i = 1; i <= 10; i++) await ask(env, 8 + i * 0.25, '!time', ALICE, false, 30 * SEC);
    expect(await reply(env, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
  });
});

describe('RCP-0023-zeit Ohne Verbindung und Fehler', () => {
  it('[AK Ohne Verbindung] Grund aus der Statuszeile „Rust+: …“', async () => {
    const env = await boot();
    await pairing(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    const r = await reply(env, 12);
    expect(r.startsWith('Keine Zeit: ')).toBe(true);
    expect(r).toContain('server offline');
  });

  it('[AK Ohne Verbindung] ohne gekoppelten Server ebenfalls mit Grund', async () => {
    const env = await boot();
    const r = await reply(env, undefined);
    expect(r.startsWith('Keine Zeit: ')).toBe(true);
    expect(r).toContain('kein Server gekoppelt');
  });

  it('[AK Fehler der Anfrage] „Keine Zeit: Server antwortet nicht“', async () => {
    const env = await boot();
    await pairing(env);
    env.relay.failTime = new RustPlusError('UNAVAILABLE', 'timeout');
    expect(await reply(env, undefined)).toBe('Keine Zeit: Server antwortet nicht');
    const dm = await ask(env, undefined, '!time', ALICE, true);
    expect(dm).toEqual(['Keine Zeit: Server antwortet nicht']);
  });

  it('[AK Tick ohne Server/Verbindung] timeTick tut nichts und wirft nicht', async () => {
    const env = await boot();
    await env.app.timeTick();
    expect(env.relay.getTimeCount()).toBe(0);
    await pairing(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    const before = env.relay.getTimeCount();
    await env.app.timeTick();
    expect(env.relay.getTimeCount()).toBe(before);
  });

  it('[AK Tick] fragt getTime bei bestehender Verbindung, Fehler der Anfrage werfen nicht', async () => {
    const env = await boot();
    await pairing(env);
    const before = env.relay.getTimeCount();
    await env.app.timeTick();
    expect(env.relay.getTimeCount()).toBe(before + 1);
    env.relay.failTime = new RustPlusError('UNAVAILABLE', 'timeout');
    await expect(env.app.timeTick()).resolves.toBeUndefined();
  });
});

describe('RCP-0023-zeit Speicherung und Server', () => {
  it('[AK Speicherung] rust_state gameTime je Relay-ID mit rate und minutes je Phase', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10);
    const s = stored(env.file)!;
    expect(Object.keys(s)).toEqual(['relay-1']);
    expect(s['relay-1']!.day!.rate).toBeCloseTo(0.5, 6);
    expect(s['relay-1']!.day!.minutes).toBeCloseTo(5, 6);
    expect(s['relay-1']!.night).toBeUndefined();
  });

  it('[AK Neustart] gemessene Dauer gilt nach einem Neustart weiter', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10);
    await env.app.stop();
    const env2 = await boot({ file: env.file });
    env2.time.t = env.time.t + 10 * SEC;
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    expect(await reply(env2, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
  });

  it('[AK je Server getrennt] anderer Server hat eigene (noch keine) Messung', async () => {
    const env = await boot();
    await pairing(env, [SRV1, SRV2]);
    await learn(env, 8, 0.5, 10); // aktiver Server relay-1
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    expect(await reply(env, 10.5)).toBe('10:30 (Tag-/Nacht-Länge wird noch gemessen)');
    useServer(env, 1);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-1')).toBe(true));
    await settle();
    expect(await replyLater(env, 10.5)).toBe('10:30 – 15 Minuten bis Nacht');
    const s = stored(env.file)!;
    expect(s['relay-1']!.day).toBeDefined();
    expect(s['relay-2']?.day).toBeUndefined();
  });
});

describe('RCP-0023-zeit Hilfe', () => {
  it('[AK Hilfe] `!rust help` nennt `!time` in der Gruppe Server mit Beschreibung', async () => {
    const env = await boot();
    const r = (await ask(env, undefined, '!rust help')).join('\n');
    const line = r.split('\n').find((l) => l.includes('`!time`'));
    expect(line).toBeDefined();
    expect(line).toContain('Uhrzeit im Spiel und Zeit bis Tag/Nacht');
    expect(r.indexOf('`!time`')).toBeGreaterThan(r.indexOf('`!rust server`'));
  });

  it('[AK Hilfe] mit Karten steht `!time` in der Karte Server', async () => {
    const env = await boot({ caps: ['cards'] });
    await ask(env, undefined, '!rust help');
    const cards = env.chat.sent.flatMap((m) => m.extra?.cards ?? []);
    const server = cards.find((c) => c.title === 'Server');
    expect(server?.text).toContain('`!time`');
  });
});

describe('RCP-0023-zeit Verbindungswechsel und Rückschritt', () => {
  it('[AK Wechsel der Verbindung verwirft nur die letzte Probe] keine Messung über den Wechsel, gespeicherte bleibt', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 8, 0.5, 10); // 5 min bei 0,5 h/min, letzte Probe 10,5
    const connsBefore = env.relay.conns.length;
    env.relay.open()[0]!.events.status('closed', 'weg');
    await vi.waitFor(() => expect(env.relay.conns.length).toBeGreaterThan(connsBefore), { timeout: 12_000 });
    await settle();
    // Probe nach dem Wechsel mit absurdem Sprung: wäre sie Messung, änderte sie die Rate
    await probe(env, 14.5, 30 * SEC);
    const a = stored(env.file)!['relay-1']!.day!;
    expect(a.minutes).toBeCloseTo(5, 6);
    expect(a.rate).toBeCloseTo(0.5, 6);
    // danach misst es weiter
    await probe(env, 14.75, 30 * SEC);
    const b = stored(env.file)!['relay-1']!.day!;
    expect(b.minutes).toBeCloseTo(5.5, 6);
    expect(b.rate).toBeCloseTo(0.5, 6);
  }, 20_000);

  it('[AK Rückschritt der Spielzeit] am Tag 12,0 -> 11,5 ergibt keine Messung', async () => {
    const env = await boot();
    await pairing(env);
    await learn(env, 12, -0.25, 10); // nur Rückschritte, 5 min Echtzeit
    expect(await reply(env, 9.5)).toBe('09:30 (Tag-/Nacht-Länge wird noch gemessen)');
    expect(stored(env.file)?.['relay-1']?.day?.minutes ?? 0).toBe(0);
  });
});
