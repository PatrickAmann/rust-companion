// RCP-0013-chat: Verhaltenstests der Teamchat-Brücke (Fake-Chat, Fake-Relay mit teamMessage-Broadcasts, sendTeamMessage
// und getTeamChat, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0012-team).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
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
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0013-')), 'rc.sqlite');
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
const notSent = (env: Env) => env.chat.to(TEAM).filter((c) => c.startsWith('Nicht ins Spiel gesendet'));

describe('RCP-0013-chat Spiel → Piscord', () => {
  it('[AK1] Teamchat-Nachricht erscheint im Kanal team als "<Name>: <Text>"', async () => {
    const env = await ready();
    env.relay.game('hallo zusammen');
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain('Carl: hallo zusammen'));
  });

  it('[AK4] Erwähnungen, Steuerzeichen und Zeilenumbrüche werden neutralisiert', async () => {
    const env = await ready();
    env.relay.game('hi <@abc:01>\nzweite\u0007Zeile\r\n  dritte', { name: '<@evil:99>\nNa\u0000me' });
    await vi.waitFor(() => expect(chatLines(env, '<​@evil:99> Na me')).toHaveLength(1));
    const line = chatLines(env, '<​@evil:99> Na me')[0]!;
    expect(line).not.toContain('<@');
    expect(line).not.toMatch(/[\n\r\u0000\u0007]/);
    expect(line).toContain('hi <​@abc:01> zweite');
    expect(line).not.toMatch(/ {2}/);
  });

  it('[AK1/Schnittstelle] Name auf 50, Text auf 500 Zeichen gekürzt', async () => {
    const env = await ready();
    env.relay.game('x'.repeat(600), { name: 'N'.repeat(80) });
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain(`${'N'.repeat(50)}: ${'x'.repeat(500)}`));
  });

  it('[Schnittstelle] ist der Text nach Neutralisierung leer, wird nichts gesendet', async () => {
    const env = await ready();
    const before = env.chat.to(TEAM).length;
    env.relay.game(' \n\t\u0007 ');
    env.relay.game('');
    await settle();
    expect(env.chat.to(TEAM)).toHaveLength(before);
    env.relay.game('danach');
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain('Carl: danach'));
    expect(env.chat.to(TEAM)).toHaveLength(before + 1);
  });

  it('[Schnittstelle] ohne Kanal team wird nichts gesendet, kein Absturz', async () => {
    const env = await ready({ noTeamChannel: true });
    const before = env.chat.sent.length;
    env.relay.game('hallo');
    await settle();
    expect(env.chat.sent.slice(before).filter((s) => s.content.includes('hallo'))).toEqual([]);
  });

  it('[Schnittstelle] Fehler beim Senden werden protokolliert (teamchat), Bot läuft weiter', async () => {
    const logs: string[] = [];
    const env = await ready({ logs });
    env.chat.failSend = true;
    env.relay.game('geht nicht');
    await vi.waitFor(() => expect(logs.some((l) => l.includes('teamchat'))).toBe(true));
    env.chat.failSend = false;
    env.relay.game('geht wieder');
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain('Carl: geht wieder'));
  });
});

describe('RCP-0013-chat getTeamChat', () => {
  it('[Schnittstelle] nach connected genau ein getTeamChat; Verlauf wird nicht in den Kanal übernommen', async () => {
    const env = await ready();
    await settle();
    expect(env.relay.all('getTeamChat')).toHaveLength(1);
    expect(env.relay.all('getTeamChat')[0]).toEqual({ getTeamChat: {} });
    expect(env.chat.to(TEAM).some((c) => c.includes('alter Verlauf'))).toBe(false);
  });

  it('[Schnittstelle] Fehler bei getTeamChat wird protokolliert und blockiert die Brücke nicht', async () => {
    const logs: string[] = [];
    const env = await boot({ logs });
    env.relay.failTeamChat = true;
    await pairing(env);
    await vi.waitFor(() => expect(logs.some((l) => l.includes('teamchat'))).toBe(true));
    env.relay.game('trotzdem');
    await vi.waitFor(() => expect(env.chat.to(TEAM)).toContain('Carl: trotzdem'));
  });
});

describe('RCP-0013-chat Piscord → Spiel', () => {
  it('[AK2] Nachricht im Kanal team geht als "[<Piscord-Name>] <Text>" ins Spiel', async () => {
    const env = await ready();
    env.chat.say('Moin Team', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual(['[Bob] Moin Team']));
    expect(env.relay.all('sendTeamMessage')[0]).toEqual({ sendTeamMessage: { message: '[Bob] Moin Team' } });
  });

  it('[AK2] ohne Piscord-Namen die ersten 8 Zeichen des Fingerprints', async () => {
    const env = await ready();
    env.chat.say('anonym', { author: NONAME });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([`[${NONAME.slice(0, 8)}] anonym`]));
  });

  it('[AK2] mehrzeiliger Text wird zu einer Zeile, Steuerzeichen entfernt', async () => {
    const env = await ready();
    env.chat.say('eins\nzwei\r\n\tdrei\u0007vier');
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    const t = env.relay.sentTexts()[0]!;
    expect(t.startsWith('[Alice] eins zwei drei')).toBe(true);
    expect(t).not.toMatch(/[\n\r\t\u0007]/);
  });

  it('[AK2] Text länger als 128 Zeichen: auf 127 gekürzt plus "…"', async () => {
    const env = await ready();
    env.chat.say('a'.repeat(300), { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    expect(env.relay.sentTexts()[0]).toBe(`[Bob] ${'a'.repeat(127 - 6)}…`);
  });

  it('[AK2] genau 128 Zeichen bleiben unverändert (Grenzfall)', async () => {
    const env = await ready();
    const text = 'b'.repeat(128 - '[Bob] '.length);
    env.chat.say(text, { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual([`[Bob] ${text}`]));
  });

  it('[AK2] Kürzung zählt Unicode-Codepunkte, nicht UTF-16-Einheiten', async () => {
    const env = await ready();
    env.chat.say('😀'.repeat(200), { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    const t = env.relay.sentTexts()[0]!;
    expect([...t]).toHaveLength(128);
    expect(t).toBe(`[Bob] ${'😀'.repeat(121)}…`);
  });

  it('[AK2 Ausnahmen] Befehle mit ! gehen nicht ins Spiel', async () => {
    const env = await ready();
    env.chat.say('!rust status');
    env.chat.say('!pop');
    env.chat.say('  !rust status');
    await settle();
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
  });

  it('[AK2 Ausnahmen] Nachrichten von Bots gehen nicht ins Spiel', async () => {
    const env = await ready();
    env.chat.say('Ich bin ein Bot', { author: BOT, bot: true });
    await settle();
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
  });

  it('[AK2 Ausnahmen] DMs, andere Kanäle und leere Texte gehen nicht ins Spiel', async () => {
    const env = await ready();
    env.chat.say('privat', { dm: true });
    env.chat.say('anderer Kanal', { channelId: OTHER });
    env.chat.say('allgemein', { channelId: CH });
    env.chat.say('');
    env.chat.say('   \n\t ');
    await settle();
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
  });

  it('[AK2 Reihenfolge] mehrere Nachrichten gehen in der Reihenfolge des Eintreffens ins Spiel', async () => {
    const env = await ready();
    env.relay.sendDelays = [60, 0, 0];
    env.chat.say('eins');
    env.chat.say('zwei', { author: BOB });
    env.chat.say('drei');
    await vi.waitFor(() => expect(env.relay.order).toHaveLength(3), { timeout: 2000 });
    expect(env.relay.order).toEqual(['[Alice] eins', '[Bob] zwei', '[Alice] drei']);
  });
});

describe('RCP-0013-chat Fehler beim Senden', () => {
  it('[AK2 ohne Verbindung] Server nicht verbunden: Antwort mit Grund, keine Anfrage', async () => {
    const env = await boot({ noAutoConnect: true });
    await pairing(env);
    env.chat.say('hört mich wer?');
    await vi.waitFor(() => expect(notSent(env)).toHaveLength(1));
    expect(notSent(env)[0]).toMatch(/^Nicht ins Spiel gesendet: nicht verbunden/);
    expect(env.relay.all('sendTeamMessage')).toHaveLength(0);
  });

  it('[AK2 ohne Verbindung] ohne gekoppelten Server nennt die Antwort den Grund aus der Rust+-Zeile', async () => {
    const env = await boot();
    env.chat.say('hallo');
    await vi.waitFor(() => expect(notSent(env)).toEqual(['Nicht ins Spiel gesendet: kein Server gekoppelt']));
    expect(env.relay.conns).toHaveLength(0);
  });

  it('[Schnittstelle] wirft request: Antwort "Server antwortet nicht" und Protokoll teamchat', async () => {
    const logs: string[] = [];
    const env = await ready({ logs });
    env.relay.failSend = new RustPlusError('UNAVAILABLE', 'timeout');
    env.chat.say('hallo?');
    await vi.waitFor(() => expect(notSent(env)).toEqual(['Nicht ins Spiel gesendet: Server antwortet nicht']));
    expect(logs.some((l) => l.includes('teamchat'))).toBe(true);
  });
});

describe('RCP-0013-chat Echo', () => {
  it('[AK3] eigene gesendete Nachricht kommt nicht als Echo in den Kanal zurück', async () => {
    const env = await ready();
    env.chat.say('Moin', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toEqual(['[Bob] Moin']));
    env.relay.game('[Bob] Moin', { steamId: ME, name: 'SteamAlice' });
    await settle();
    expect(chatLines(env, 'SteamAlice')).toEqual([]);
  });

  it('[AK3] gleicher Text zweimal gesendet: zwei Echos unterdrückt, das dritte nicht', async () => {
    const env = await ready();
    env.chat.say('ping', { author: BOB });
    env.chat.say('ping', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(2));
    for (let i = 0; i < 3; i++) env.relay.game('[Bob] ping', { steamId: ME, name: 'SteamAlice' });
    await vi.waitFor(() => expect(chatLines(env, 'SteamAlice')).toHaveLength(1));
    await settle();
    expect(chatLines(env, 'SteamAlice')).toEqual(['SteamAlice: [Bob] ping']);
  });

  it('[AK3] nach 60 s wird der Eintrag nicht mehr unterdrückt', async () => {
    const env = await ready();
    env.chat.say('spät', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    env.time.t += 61 * SEC;
    env.relay.game('[Bob] spät', { steamId: ME, name: 'SteamAlice' });
    await vi.waitFor(() => expect(chatLines(env, 'SteamAlice')).toEqual(['SteamAlice: [Bob] spät']));
  });

  it('[AK3] innerhalb von 60 s (59 s danach) ist das Echo noch unterdrückt', async () => {
    const env = await ready();
    env.chat.say('knapp', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    env.time.t += 59 * SEC;
    env.relay.game('[Bob] knapp', { steamId: ME, name: 'SteamAlice' });
    await settle();
    expect(chatLines(env, 'SteamAlice')).toEqual([]);
  });

  it('[AK3] eigene Nachricht desselben Spielers im Spiel (anderer Text) kommt durch', async () => {
    const env = await ready();
    env.chat.say('Moin', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    env.relay.game('ich tippe selbst', { steamId: ME, name: 'SteamAlice' });
    await vi.waitFor(() => expect(chatLines(env, 'SteamAlice')).toEqual(['SteamAlice: ich tippe selbst']));
    // der gemerkte Eintrag bleibt für das echte Echo erhalten
    env.relay.game('[Bob] Moin', { steamId: ME, name: 'SteamAlice' });
    await settle();
    expect(chatLines(env, 'SteamAlice')).toEqual(['SteamAlice: ich tippe selbst']);
  });

  it('[AK3] gleicher Text von anderer SteamID kommt durch', async () => {
    const env = await ready();
    env.chat.say('Moin', { author: BOB });
    await vi.waitFor(() => expect(env.relay.sentTexts()).toHaveLength(1));
    env.relay.game('[Bob] Moin', { steamId: OTHER_STEAM, name: 'Carl' });
    await vi.waitFor(() => expect(chatLines(env, 'Carl')).toEqual(['Carl: [Bob] Moin']));
  });
});
