// RCP-0025-spielbefehl: Verhaltenstests für !time im Teamchat des Spiels (Aufbau wie rcp-0013-teamchat).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import type { ServerLink } from '../packages/core/src/servers.js';
import { createTeamChat } from '../packages/core/src/teamchat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEC = 1000;
const T0 = Date.parse('2026-12-07T10:00:00Z');
const CH = 7;
const INFO = 40;
const OTHER = 41;
const TEAM = 43;

const ALICE = 'aa:01';
const BOB = 'bb:02';
const NONAME = 'f1f2f3f4f5f6f7f8f9';
const BOT = 'b0:77';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [NONAME]: 503, [BOT]: 504 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');
/** SteamID des Haupt-Accounts (playerId der Pairing-Nachricht) */
const ME = '111';
const OTHER_STEAM = '76561198000000777';

interface Sent {
  id: number;
  channelId: number;
  content: string;
}

class FakeChat {
  sent: Sent[] = [];
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: INFO, name: 'rust-info', kind: 'text' },
    { id: OTHER, name: 'anderer-kanal', kind: 'text' },
    { id: TEAM, name: 'rust-team', kind: 'text' },
  ];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [BOT]: 'Helferbot' };
  failSend = false;
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1000;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    if (this.failSend) throw new Error('senden kaputt');
    const id = this.id++;
    this.sent.push({ id, channelId, content });
    return id;
  }
  async edit() {}
  async openDm(fp: string) {
    return DM[fp] ?? 599;
  }
  memberName(fp: string) {
    return this.names[fp];
  }
  memberRole() {
    return 'user' as const;
  }
  channels() {
    return this.channelList;
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus() {}
  say(content: string, o: { author?: string; dm?: boolean; channelId?: number; bot?: boolean } = {}) {
    const author = o.author ?? ALICE;
    const ch = o.dm ? DM[author]! : (o.channelId ?? TEAM);
    for (const cb of this.msgCbs) {
      const m: ChatMessage = {
        channelId: ch,
        messageId: this.id++,
        author,
        content,
        dm: o.dm ?? false,
        ...(o.bot ? { bot: true as const } : {}),
      };
      cb(m);
    }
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
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const TEAMINFO = {
  leaderSteamId: STEAM[ALICE]!,
  members: [STEAM[ALICE]!, STEAM[BOB]!].map((steamId, i) => ({
    steamId,
    name: i ? 'SteamBob' : 'SteamAlice',
    x: 1650,
    y: 1650,
    isOnline: true,
    spawnTime: T0 / 1000 - 600,
    isAlive: true,
    deathTime: 0,
  })),
};

class FakeRelay {
  conns: Conn[] = [];
  autoConnect = true;
  /** wirft bei sendTeamMessage, wenn gesetzt */
  failSend: Error | null = null;
  failTeamChat = false;
  /** Verlauf als Antwort auf getTeamChat */
  history = [{ steamId: OTHER_STEAM, name: 'Alt', message: 'alter Verlauf', color: '#fff', time: 1 }];
  /** Verzögerung je sendTeamMessage-Aufruf, in Aufrufreihenfolge */
  sendDelays: number[] = [];
  /** Texte der Teamchat-Anfragen in Reihenfolge der Beantwortung */
  order: string[] = [];
  connect(_opts: unknown, events: Conn['events']) {
    const c: Conn = { events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('sendTeamMessage' in body) {
          const d = this.sendDelays.shift();
          if (d) await sleep(d);
          if (this.failSend) throw this.failSend;
          this.order.push((body.sendTeamMessage as { message: string }).message);
          return { seq: 5, success: {} };
        }
        if ('getTeamChat' in body) {
          if (this.failTeamChat) throw new RustPlusError('UNAVAILABLE', 'chat kaputt');
          return { seq: 6, teamChat: { messages: structuredClone(this.history) } };
        }
        if ('getInfo' in body)
          return {
            seq: 1,
            info: { name: 'S', map: 'M', mapSize: 3750, wipeTime: 1, players: 1, maxPlayers: 2, queuedPlayers: 0 },
          };
        if ('getTime' in body)
          return { seq: 2, time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 } };
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: structuredClone(TEAMINFO) };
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
  all(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r);
  }
  sentTexts() {
    return this.all('sendTeamMessage').map((r) => (r.sendTeamMessage as { message: string }).message);
  }
  /** Broadcast `teamMessage` über die offene Verbindung */
  game(message: string, o: { steamId?: string; name?: string } = {}) {
    this.open()
      .at(-1)!
      .events.broadcast({
        teamMessage: {
          message: { steamId: o.steamId ?? OTHER_STEAM, name: o.name ?? 'Carl', message, color: '#ffffff', time: 1 },
        },
      });
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: ME, playerToken: '-222' };
const srvFor = (fp: string) => ({
  type: 'server',
  ...SRV1,
  playerToken: fp === BOB ? `${SRV1.playerToken}0` : SRV1.playerToken,
});

interface BootOpts {
  noTeamChannel?: boolean;
  noAutoConnect?: boolean;
  logs?: string[];
}
async function boot(o: BootOpts = {}) {
  const time = { t: T0 };
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0025-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.noTeamChannel) chat.channelList = chat.channelList.filter((c) => c.id !== TEAM);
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
  } as never);
  await app.start();
  return { chat, push, relay, app, time };
}
type Env = Awaited<ReturnType<typeof boot>>;
const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  const before = env.chat.to(DM[fp]!).length;
  env.chat.say(CODE[fp]!, { author: fp, dm: true });
  await vi.waitFor(() => expect(env.chat.to(DM[fp]!).length).toBeGreaterThan(before));
  await settle();
}

/** Alice (Haupt-Account) und Bob gekoppelt, Server gepaart und verbunden (bzw. verbindend). */
async function pairing(env: Env) {
  await link(env, ALICE);
  env.time.t += SEC;
  await link(env, BOB);
  env.time.t += SEC;
  for (const fp of [ALICE, BOB]) {
    env.push.fire(fp, 'pairing', srvFor(fp));
    await settle();
  }
  await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0));
  await settle();
}

async function ready(o: BootOpts = {}) {
  const env = await boot(o);
  await pairing(env);
  return env;
}

/** Brückenzeilen `<Name>: …` im Kanal team (Team-Ereignisse aus RCP-0012 haben anderes Format) */
const chatLines = (env: Env, name: string) => env.chat.to(TEAM).filter((c) => c.startsWith(`${name}: `));

/** Referenzausgabe von `!time` in Piscord (RCP-0023), Kanal anderer-kanal */
async function piscordTime(env: Env) {
  const before = env.chat.to(OTHER).length;
  env.chat.say('!time', { channelId: OTHER });
  await vi.waitFor(() => expect(env.chat.to(OTHER).length).toBeGreaterThan(before));
  return env.chat.to(OTHER).at(-1)!;
}
const gameTimeCalls = (env: Env) => env.relay.all('getTime').length;

describe('RCP-0025-spielbefehl !time im Spiel', () => {
  it('[AK1] !time im Teamchat: Antwort per sendTeamMessage, gleiche Ausgabe wie in Piscord, ohne Präfix', async () => {
    const env = await ready();
    const expected = await piscordTime(env);
    expect(expected).toMatch(/^\d\d:\d\d/);
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([expected]));
    expect(env.relay.sentTexts()[0]).not.toMatch(/^\[/);
    expect(env.relay.all('sendTeamMessage')[0]).toEqual({ sendTeamMessage: { message: expected } });
  });

  it('[AK1] !TIME und " !time " (Groß-/Kleinschreibung, trim) lösen die Antwort aus', async () => {
    const env = await ready();
    const expected = await piscordTime(env);
    env.relay.game('!TIME');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([expected]));
    env.relay.game('  !time \n');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([expected, expected]));
  });

  it('[AK1] Nachricht eines anderen Team-Mitglieds (Bob) löst aus', async () => {
    const env = await ready();
    const expected = await piscordTime(env);
    env.relay.game('!time', { steamId: STEAM[BOB]!, name: 'SteamBob' });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([expected]));
  });

  it('[AK2] Antwort hält die Längengrenze von 128 Zeichen ein', async () => {
    const env = await ready();
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    expect([...env.relay.sentTexts()[0]!].length).toBeLessThanOrEqual(128);
  });

  it('[AK2] Antwort des Bots kommt nicht als Echo in den Kanal team zurück', async () => {
    const env = await ready();
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    const answer = env.relay.sentTexts()[0]!;
    env.relay.game(answer, { steamId: ME, name: 'SteamAlice' });
    await settle();
    expect(chatLines(env, 'SteamAlice')).toEqual([]);
    expect(env.chat.to(TEAM).filter((c) => c.includes(answer))).toEqual([]);
  });

  it('[AK2] Echo der Antwort löst selbst keinen Befehl aus (keine Schleife)', async () => {
    const env = await ready();
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    env.relay.game(env.relay.sentTexts()[0]!, { steamId: ME, name: 'SteamAlice' });
    await settle();
    expect(env.relay.sentTexts()).toHaveLength(1);
  });

  it('[AK3] ohne Kanal team funktioniert !time im Spiel trotzdem', async () => {
    const env = await ready({ noTeamChannel: true });
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    expect(env.relay.sentTexts()[0]).toMatch(/^\d\d:\d\d/);
  });

  it('[AK4] die Nachricht !time erscheint weiter als "<Name>: !time" im Kanal team', async () => {
    const env = await ready();
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain('Carl: !time'));
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
  });

  it('[AK5] andere Texte (!timex, !time jetzt, time, normaler Text) lösen nichts aus', async () => {
    const env = await ready();
    const before = gameTimeCalls(env);
    for (const t of ['!timex', '!time jetzt', 'time', 'wie spät? !time', '!pop', 'hallo']) env.relay.game(t);
    await settle();
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
    expect(gameTimeCalls(env)).toBe(before);
  });

  it('[Schnittstelle] Senden scheitert: Protokoll teamchat, nichts im Spiel, Bot läuft weiter', async () => {
    const logs: string[] = [];
    const env = await ready({ logs });
    env.relay.failSend = new RustPlusError('UNAVAILABLE', 'timeout');
    env.relay.game('!time');
    await vi.waitFor(() => expect(logs.some((l) => l.includes('!time im Spiel nicht beantwortet'))).toBe(true));
    expect(env.relay.order).toEqual([]);
    env.relay.failSend = null;
    env.relay.game('!time');
    // order enthält nur erfolgreich gesendete Texte (sentTexts zählt auch den gescheiterten Versuch)
    await vi.waitFor(() => expect(env.relay.order).toHaveLength(1));
  });

  it('[Review] mehrere !time kurz hintereinander: nur eine Antwort, solange eine aussteht', async () => {
    const env = await ready();
    env.relay.game('!time');
    env.relay.game('!time');
    env.relay.game('!TIME');
    await vi.waitFor(() => expect(env.relay.order).toHaveLength(1));
    await settle();
    expect(env.relay.order).toHaveLength(1);
    // danach wird wieder geantwortet
    env.relay.game('!time');
    await vi.waitFor(() => expect(env.relay.order).toHaveLength(2));
  });

  it('[Schnittstelle] !time aus Piscord (Kanal team) geht weiterhin nicht ins Spiel', async () => {
    const env = await ready();
    env.chat.say('!time');
    await settle();
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
  });
});

describe('RCP-0025 createTeamChat direkt', () => {
  const setup = (time: () => Promise<string>) => {
    const logs: string[] = [];
    const requests: Record<string, unknown>[] = [];
    const chat = { send: async () => 1, memberName: () => 'Alice' } as unknown as ChatPort;
    const servers = {
      connected: () => true,
      statusLines: () => [],
      playerId: () => ME,
      request: async (body: Record<string, unknown>) => {
        requests.push(body);
        return {};
      },
    } as unknown as ServerLink;
    const tc = createTeamChat({
      chat,
      servers,
      channelFor: () => TEAM,
      commands: { time },
      now: () => T0,
      log: (area, text) => logs.push(`${area} ${text}`),
    });
    const game = (message: string) =>
      tc.broadcast({ teamMessage: { message: { steamId: OTHER_STEAM, name: 'Carl', message } } });
    return { tc, logs, requests, game };
  };

  it('[Schnittstelle] time() wirft: Protokoll teamchat, nichts im Spiel, danach geht es weiter', async () => {
    let fail = true;
    const env = setup(async () => {
      if (fail) throw new Error('zeit kaputt');
      return '12:00 – 30 Minuten bis Nacht';
    });
    env.game('!time');
    await vi.waitFor(() =>
      expect(env.logs.some((l) => l.startsWith('teamchat') && l.includes('zeit kaputt'))).toBe(true),
    );
    expect(env.requests).toEqual([]);
    fail = false;
    env.game('!time');
    await vi.waitFor(() =>
      expect(env.requests).toEqual([{ sendTeamMessage: { message: '12:00 – 30 Minuten bis Nacht' } }]),
    );
  });

  it('[AK2] zu lange Antwort wird auf 128 Zeichen gekürzt', async () => {
    const env = setup(async () => 'x'.repeat(300));
    env.game('!time');
    await vi.waitFor(() => expect(env.requests).toHaveLength(1));
    const msg = (env.requests[0]!.sendTeamMessage as { message: string }).message;
    expect(msg).toBe(`${'x'.repeat(127)}…`);
  });

  it('[Review] !time-Antwort und Kanal→Spiel-Nachricht bleiben in Eingangsreihenfolge', async () => {
    let release!: (v: string) => void;
    const env = setup(() => new Promise<string>((r) => (release = r)));
    env.game('!time');
    env.tc.message({ channelId: TEAM, messageId: 1, author: ALICE, content: 'hallo', dm: false });
    await sleep(20);
    expect(env.requests).toEqual([]);
    release('08:00 – 20 Minuten bis Nacht');
    await vi.waitFor(() => expect(env.requests).toHaveLength(2));
    expect(env.requests.map((r) => (r.sendTeamMessage as { message: string }).message)).toEqual([
      '08:00 – 20 Minuten bis Nacht',
      '[Alice] hallo',
    ]);
  });
});
