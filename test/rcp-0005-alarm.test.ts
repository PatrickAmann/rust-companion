// RCP-0005: Verhaltenstests für den Raid-Alarm (Fakes für Chat mit send-IDs/edit, Auth inkl. history, Push, Relay mit
// steuerbarem getTeamInfo; steuerbare Uhr; echte SQLite)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEC = 1000;
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const ALARM = 20;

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

class FakeChat {
  sent: { id: number; channelId: number; content: string }[] = [];
  edits: { messageId: number; content: string }[] = [];
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: ALARM, name: 'rust-alarme', kind: 'text' },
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
  async send(channelId: number, content: string) {
    const id = this.id++;
    this.sent.push({ id, channelId, content });
    return id;
  }
  async edit(messageId: number, content: string) {
    this.edits.push({ messageId, content });
    const m = this.sent.find((s) => s.id === messageId);
    if (m) m.content = content;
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

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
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
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0005-')), 'rc.sqlite');
}

interface BootOpts {
  file?: string;
  t?: number;
  auth?: FakeAuth;
  noChannel?: boolean;
  timeZone?: string;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? newDbFile();
  const auth = o.auth ?? new FakeAuth();
  const chat = new FakeChat();
  if (o.noChannel) chat.channelList = [{ id: CH, name: 'allgemein', kind: 'text' }];
  const push = new FakePush();
  const relay = new FakeRelay();
  relay.teams['relay-1'] = TEAM_ALL;
  relay.teams['relay-2'] = TEAM_ALL;
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: () => {},
    db: openDb(file),
    auth,
    push,
    relay,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  } as never) as ReturnType<typeof createApp>;
  await app.start();
  return { chat, auth, push, relay, app, time, file };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  // RCP-0057: Kopplung über die Einrichtung des Kerns; `owner` steht für eine frühere Kopplung per `!rust link`
  const r = await env.app.setup.link(CODE[fp]!, { owner: fp });
  expect(r.code).toBe('linked');
  await settle();
}

/** Alice (zuerst) und Bob gekoppelt, beide haben Server 1 gepaart; Server 1 aktiv und verbunden. */
async function setup(env: Env, opts: { servers?: (typeof SRV1)[] } = {}) {
  await link(env, ALICE);
  env.time.t += SEC;
  await link(env, BOB);
  env.time.t += SEC;
  for (const s of opts.servers ?? [SRV1]) {
    for (const fp of [ALICE, BOB]) {
      env.push.fire(fp, 'pairing', srvFor(fp, s));
      await settle();
    }
  }
  await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0));
  await settle();
}

const ALARM_TEXT = 'Your base is under attack!';
function alarm(env: Env, fp: string, o: { id?: string; name?: string; title?: string; message?: string } = {}) {
  env.push.fire(
    fp,
    'alarm',
    { type: 'alarm', id: o.id ?? 'relay-1', name: o.name ?? 'RustForNoobs' },
    o.title ?? 'Alarm',
    o.message ?? ALARM_TEXT,
  );
}
/** Uhr (now) und Timer gemeinsam vorstellen */
async function adv(env: Env, ms: number) {
  for (let left = ms; left > 0;) {
    const step = Math.min(left, SEC);
    env.time.t += step;
    await vi.advanceTimersByTimeAsync(step);
    left -= step;
  }
}
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
const at = (env: Env, ms: number) => {
  env.time.t = T0 + ms;
};
const lines = (s: string) => s.split('\n');
const lineWith = (s: string, prefix: string) => lines(s).find((l) => l.startsWith(prefix));
const mention = (fp: string) => `<@${fp}>`;

async function waitMsgs(env: Env, ch: number, n: number) {
  await vi.waitFor(() => expect(env.chat.to(ch).length).toBeGreaterThanOrEqual(n));
  await settle();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RCP-0005 Alarmnachricht', () => {
  it('[AK Nachricht] Alarm-Push -> Nachricht in Kanal alarme mit Name, Server, Uhrzeit (Berlin) und Text', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(lines(msg)[1]).toBe(`${ALARM_TEXT} (11:00)`);
    expect(env.chat.to(CH)).toHaveLength(0);
  });

  it('[AK Nachricht] Name des Alarms stammt aus dem Push-Titel', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE, { title: 'Tor-Alarm', message: 'Jemand an der Tür' });
    await waitMsgs(env, ALARM, 1);
    expect(lines(env.chat.to(ALARM)[0]!)[0]).toBe('Raid-Alarm: Tor-Alarm auf RustForNoobs');
    expect(lines(env.chat.to(ALARM)[0]!)[1]).toBe('Jemand an der Tür (11:00)');
  });

  it('[AK Nachricht] Uhrzeit in Europe/Berlin auch im Sommer (UTC+2)', async () => {
    const env = await boot({ t: Date.parse('2026-07-01T10:00:00Z') });
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(lines(env.chat.to(ALARM)[0]!)[1]).toBe(`${ALARM_TEXT} (12:00)`);
  });

  it('[AK Nachricht] AppOptions.timeZone bestimmt die Zeitzone der Uhrzeit', async () => {
    const env = await boot({ timeZone: 'UTC' });
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(lines(env.chat.to(ALARM)[0]!)[1]).toBe(`${ALARM_TEXT} (10:00)`);
  });

  it('[AK Servername] gespeicherter Name zur Relay-ID hat Vorrang vor body.name', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE, { name: 'Umbenannt' });
    await waitMsgs(env, ALARM, 1);
    expect(lines(env.chat.to(ALARM)[0]!)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });

  it('[AK Servername] unbekannte Relay-ID: body.name; Erwähnung des Empfängers (Team unbekannt)', async () => {
    const env = await boot();
    await setup(env);
    fakeTimers();
    alarm(env, ALICE, { id: 'relay-9', name: 'Fremdserver' });
    await adv(env, 5_500);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf Fremdserver');
    expect(msg).toContain(mention(ALICE));
    expect(msg).not.toContain(mention(BOB));
    expect(msg).toContain('Online im Spiel: unbekannt');
  });
});

describe('RCP-0005 Erwähnungen und Online', () => {
  it('[AK Erwähnung] alle gekoppelten Mitglieder, deren SteamID im Team ist, werden erwähnt', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const team = lineWith(env.chat.to(ALARM)[0]!, 'Team:')!;
    expect(team).toContain(mention(ALICE));
    expect(team).toContain(mention(BOB));
  });

  it('[AK Erwähnung] gekoppeltes Mitglied, das nicht im Spiel-Team ist, wird nicht erwähnt', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = [TEAM_ALL[0]!];
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lineWith(msg, 'Team:')).toContain(mention(ALICE));
    expect(msg).not.toContain(mention(BOB));
  });

  it('[AK Erwähnung] ohne zu Erwähnende entfällt die Zeile Team (Nachricht geht trotzdem raus)', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = [{ steamId: '76561198999999999', name: 'Fremder', isOnline: true }];
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lineWith(msg, 'Team:')).toBeUndefined();
    expect(msg).not.toContain('<@');
    expect(lineWith(msg, 'Online im Spiel:')).toBe('Online im Spiel: Fremder');
  });

  it('[AK Online] nennt die Namen der online Teammitglieder; fehlendes isOnline heißt offline', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(lineWith(env.chat.to(ALARM)[0]!, 'Online im Spiel:')).toBe('Online im Spiel: SteamAlice');
  });

  it('[AK Online] mehrere online: Namen mit Komma getrennt', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = [
      { steamId: STEAM[ALICE]!, name: 'SteamAlice', isOnline: true },
      { steamId: STEAM[BOB]!, name: 'SteamBob', isOnline: true },
    ];
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const l = lineWith(env.chat.to(ALARM)[0]!, 'Online im Spiel:')!;
    expect(l).toMatch(/^Online im Spiel: (SteamAlice, SteamBob|SteamBob, SteamAlice)$/);
  });

  it('[AK Online] niemand online -> "Online im Spiel: niemand"', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = [
      { steamId: STEAM[ALICE]!, name: 'SteamAlice', isOnline: false },
      { steamId: STEAM[BOB]!, name: 'SteamBob' },
    ];
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(lineWith(env.chat.to(ALARM)[0]!, 'Online im Spiel:')).toBe('Online im Spiel: niemand');
  });

  it('[AK Team aktiver Server] die Abfrage läuft über die bestehende Verbindung, keine neue', async () => {
    const env = await boot();
    await setup(env);
    const n = env.relay.conns.length;
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    expect(env.relay.conns).toHaveLength(n);
    expect(env.relay.teamRequests('relay-1').length).toBeGreaterThanOrEqual(1);
  });
});

describe('RCP-0005 Team unbekannt', () => {
  it('[AK Team unbekannt] keine Antwort: nach höchstens 5 s Nachricht mit Ersatz-Erwähnung und "unbekannt"', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = 'silent';
    fakeTimers();
    alarm(env, ALICE);
    await adv(env, 4_000);
    expect(env.chat.to(ALARM)).toHaveLength(0);
    await adv(env, 1_200);
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const msg = env.chat.to(ALARM)[0]!;
    // aktive Kopplungen mit Spieler-Token für diesen Server (Alice und Bob)
    expect(lineWith(msg, 'Team:')).toContain(mention(ALICE));
    expect(lineWith(msg, 'Team:')).toContain(mention(BOB));
    expect(lineWith(msg, 'Online im Spiel:')).toBe('Online im Spiel: unbekannt');
  });

  it('[AK Team unbekannt] Fehlerantwort: sofort (ohne 5 s zu warten) Nachricht mit "unbekannt"', async () => {
    const env = await boot();
    await setup(env);
    env.relay.teams['relay-1'] = 'error';
    fakeTimers();
    alarm(env, ALICE);
    await adv(env, 500);
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(lineWith(env.chat.to(ALARM)[0]!, 'Online im Spiel:')).toBe('Online im Spiel: unbekannt');
  });

  it('[AK Team unbekannt] Ersatz-Erwähnung nur für Kopplungen mit Spieler-Token für diesen Server', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t += SEC;
    await link(env, BOB);
    // nur Alice paart Server 1; Bob hat kein Spieler-Token dafür
    env.push.fire(ALICE, 'pairing', srvFor(ALICE, SRV1));
    await settle();
    await vi.waitFor(() => expect(env.relay.open().length).toBeGreaterThan(0));
    env.relay.teams['relay-1'] = 'silent';
    fakeTimers();
    alarm(env, ALICE);
    await adv(env, 5_500);
    const msg = env.chat.to(ALARM)[0]!;
    expect(msg).toContain(mention(ALICE));
    expect(msg).not.toContain(mention(BOB));
  });
});

describe('RCP-0005 Duplikate und Ergänzung', () => {
  it('[AK Duplikat] derselbe Alarm über zwei gekoppelte Accounts gleichzeitig: eine Nachricht', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    alarm(env, BOB);
    await settle();
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(env.chat.edits).toHaveLength(0);
  });

  it('[AK Duplikat] Wiederholung bis 10 s nach der letzten gezählten Auslösung: nichts passiert', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 9 * SEC);
    alarm(env, BOB);
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(env.chat.edits).toHaveLength(0);
  });

  it('[AK Ergänzung] nach mehr als 10 s: keine neue Nachricht, bestehende per edit um "Ausgelöst: 2×, zuletzt 11:01"', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    const first = env.chat.sent.find((s) => s.channelId === ALARM)!;
    const original = first.content;
    at(env, 90 * SEC);
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(env.chat.edits[0]!.messageId).toBe(first.id);
    expect(env.chat.edits[0]!.content).toContain(original);
    expect(lineWith(env.chat.edits[0]!.content, 'Ausgelöst:')).toBe('Ausgelöst: 2×, zuletzt 11:01');
  });

  it('[AK Ergänzung] dritte Auslösung zählt mit: "Ausgelöst: 3×, zuletzt 11:03"', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 90 * SEC);
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    at(env, 180 * SEC); // 90 s nach der letzten gezählten Auslösung
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(2));
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const content = env.chat.edits[1]!.content;
    expect(lineWith(content, 'Ausgelöst:')).toBe('Ausgelöst: 3×, zuletzt 11:03');
    expect(content).not.toContain('2×');
  });

  it('[AK Ergänzung] ein Duplikat (<= 10 s) verlängert das 2-Minuten-Fenster nicht', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 9 * SEC);
    alarm(env, BOB); // Duplikat, zählt nicht
    await settle();
    at(env, 125 * SEC); // > 2 min nach der letzten gezählten Auslösung (T0)
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(0);
  });

  it('[AK Erneute Erwähnung] mehr als 2 min nach der letzten gezählten Auslösung: neue Nachricht mit Erwähnung', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 90 * SEC);
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(1));
    at(env, 90 * SEC + 121 * SEC);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(1);
    const second = env.chat.to(ALARM)[1]!;
    expect(second).toContain(mention(ALICE));
    expect(second).not.toContain('Ausgelöst:');
    expect(lines(second)[1]).toBe(`${ALARM_TEXT} (11:03)`);
  });

  it('[AK Ergänzung] anderer Alarmname auf demselben Server ist ein anderer Alarm: eigene Nachricht', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE, { title: 'Alarm' });
    await waitMsgs(env, ALARM, 1);
    at(env, 30 * SEC);
    alarm(env, ALICE, { title: 'Tor' });
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(0);
    expect(lines(env.chat.to(ALARM)[1]!)[0]).toBe('Raid-Alarm: Tor auf RustForNoobs');
  });

  it('[AK Ergänzung] gleicher Alarmname auf anderem Server ist ein anderer Alarm: eigene Nachricht', async () => {
    const env = await boot();
    await setup(env, { servers: [SRV1, SRV2] });
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 30 * SEC);
    alarm(env, ALICE, { id: 'relay-2', name: 'Zweiter Server' });
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(0);
  });
});

describe('RCP-0005 DM-Fallback', () => {
  it('[AK DM] ohne Kanal alarme: DM mit gleichem Text an jedes zu erwähnende Mitglied', async () => {
    const env = await boot({ noChannel: true });
    await setup(env);
    alarm(env, ALICE);
    const pick = (fp: string) => env.chat.to(DM[fp]!).filter((c) => c.startsWith('Raid-Alarm:'));
    await vi.waitFor(() => expect(pick(ALICE)).toHaveLength(1));
    await vi.waitFor(() => expect(pick(BOB)).toHaveLength(1));
    expect(pick(ALICE)[0]).toBe(pick(BOB)[0]);
    expect(lines(pick(ALICE)[0]!)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
    expect(env.chat.to(CH)).toHaveLength(0);
  });

  it('[AK DM] nur die zu erwähnenden Mitglieder bekommen die DM', async () => {
    const env = await boot({ noChannel: true });
    await setup(env);
    env.relay.teams['relay-1'] = [TEAM_ALL[0]!];
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.to(DM[ALICE]!).some((c) => c.startsWith('Raid-Alarm:'))).toBe(true));
    await settle();
    expect(env.chat.to(DM[BOB]!).some((c) => c.startsWith('Raid-Alarm:'))).toBe(false);
  });

  it('[AK DM] Ergänzung gilt je DM: je Empfänger ein edit seiner DM-Nachricht', async () => {
    const env = await boot({ noChannel: true });
    await setup(env);
    alarm(env, ALICE);
    await vi.waitFor(() => expect(env.chat.sent.filter((s) => s.content.startsWith('Raid-Alarm:'))).toHaveLength(2));
    const dmIds = env.chat.sent.filter((s) => s.content.startsWith('Raid-Alarm:')).map((s) => s.id);
    at(env, 60 * SEC);
    alarm(env, BOB);
    await vi.waitFor(() => expect(env.chat.edits).toHaveLength(2));
    expect(env.chat.edits.map((e) => e.messageId).sort()).toEqual([...dmIds].sort());
    for (const e of env.chat.edits) expect(lineWith(e.content, 'Ausgelöst:')).toBe('Ausgelöst: 2×, zuletzt 11:01');
    expect(env.chat.sent.filter((s) => s.content.startsWith('Raid-Alarm:'))).toHaveLength(2);
  });
});

describe('RCP-0005 anderer als aktiver Server', () => {
  it('[AK anderer Server] Alarm von Server 2 (nicht aktiv) wird mit Servername gemeldet', async () => {
    const env = await boot();
    await setup(env, { servers: [SRV1, SRV2] });
    alarm(env, BOB, { id: 'relay-2', name: 'Zweiter Server' });
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Raid-Alarm: Alarm auf Zweiter Server');
    expect(lineWith(msg, 'Team:')).toContain(mention(ALICE));
    expect(lineWith(msg, 'Online im Spiel:')).toBe('Online im Spiel: SteamAlice');
  });

  it('[AK anderer Server] Team über kurzzeitige Verbindung mit dem Haupt-Account-Kandidaten; danach geschlossen', async () => {
    const env = await boot();
    await setup(env, { servers: [SRV1, SRV2] });
    const before = env.relay.conns.length;
    const teamBefore = env.relay.teamRequests('relay-1').length;
    alarm(env, BOB, { id: 'relay-2', name: 'Zweiter Server' });
    await waitMsgs(env, ALARM, 1);
    const fresh = env.relay.conns.slice(before).filter((c) => c.opts.serverId === 'relay-2');
    expect(fresh.length).toBeGreaterThanOrEqual(1);
    // Alice ist am frühesten gekoppelt: Kandidat wie für den aktiven Server (Token und Spieler-Token von Alice)
    expect(fresh[0]!.opts).toMatchObject({ token: TOKEN[ALICE], playerToken: '-333' });
    expect(fresh[0]!.requests.some((r) => 'getTeamInfo' in r)).toBe(true);
    await vi.waitFor(() => expect(fresh.every((c) => c.closed > 0)).toBe(true));
    // die Verbindung zum aktiven Server bleibt unberührt (das Team-Modul fragt dort selbst, nicht der Alarm)
    expect(env.relay.teamRequests('relay-1').length).toBe(teamBefore);
    expect(env.relay.open().every((c) => c.opts.serverId === 'relay-1')).toBe(true);
  });

  it('[AK anderer Server] gesetzter Haupt-Account (Einrichtung, früher !rust main) bestimmt den Kandidaten', async () => {
    const env = await boot();
    await setup(env, { servers: [SRV1, SRV2] });
    // RCP-0057: Haupt-Account über die Einrichtung
    const bob = env.app.setup.accounts().find((a) => a.steamId === STEAM[BOB]);
    expect(env.app.setup.setMain(bob!.id).code).toBe('main');
    await settle();
    const before = env.relay.conns.length;
    alarm(env, ALICE, { id: 'relay-2', name: 'Zweiter Server' });
    await waitMsgs(env, ALARM, 1);
    const fresh = env.relay.conns.slice(before).filter((c) => c.opts.serverId === 'relay-2');
    expect(fresh[0]!.opts).toMatchObject({ token: TOKEN[BOB], playerToken: '-3330' });
  });

  it('[AK anderer Server] keine Antwort der kurzzeitigen Verbindung: nach 5 s "unbekannt" und Verbindung geschlossen', async () => {
    const env = await boot();
    await setup(env, { servers: [SRV1, SRV2] });
    env.relay.teams['relay-2'] = 'silent';
    fakeTimers();
    const before = env.relay.conns.length;
    alarm(env, BOB, { id: 'relay-2', name: 'Zweiter Server' });
    await adv(env, 5_500);
    expect(lineWith(env.chat.to(ALARM)[0]!, 'Online im Spiel:')).toBe('Online im Spiel: unbekannt');
    const fresh = env.relay.conns.slice(before).filter((c) => c.opts.serverId === 'relay-2');
    expect(fresh.every((c) => c.closed > 0)).toBe(true);
  });
});

describe('RCP-0005 verpasste Alarme', () => {
  const histAlarm = (atMs: number, message: string, title = 'Alarm', srv = SRV1): HistoryEntry => ({
    id: `h-${Math.random()}`,
    at: atMs,
    title,
    message,
    body: { type: 'alarm', id: srv.id, name: srv.name },
  });

  /** Boot 1 (Kopplung, Server) läuft bis T0+3 min und wird gestoppt; Boot 2 folgt später mit gleichem Verlauf. */
  async function restart(
    entries: { alice?: HistoryEntry[]; bob?: HistoryEntry[] },
    o: { noChannel?: boolean; stopAt?: number; startAt?: number } = {},
  ) {
    const auth = new FakeAuth();
    const first = await boot({ auth });
    await setup(first);
    first.time.t = T0 + (o.stopAt ?? 3 * MIN);
    await first.app.stop();
    auth.histories.set(TOKEN[ALICE]!, entries.alice ?? []);
    auth.histories.set(TOKEN[BOB]!, entries.bob ?? []);
    const env = await boot({ file: first.file, auth, t: T0 + (o.startAt ?? 10 * MIN), noChannel: o.noChannel });
    await settle();
    await settle();
    return env;
  }

  it('[AK verpasst] Einträge nach der Lebendmarke (Stopp) werden als eine Nachricht ohne Erwähnung gemeldet', async () => {
    const env = await restart({
      alice: [
        histAlarm(T0 + 1 * MIN, 'zu alt'), // vor dem Stopp: lief der Bot noch
        histAlarm(T0 + 5 * MIN, 'Your base is under attack!'),
      ],
    });
    await waitMsgs(env, ALARM, 1);
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('Verpasste Alarme (Bot lief nicht):');
    expect(lines(msg)).toContain('11:05 Alarm auf RustForNoobs: Your base is under attack!');
    expect(msg).not.toContain('zu alt');
    expect(msg).not.toContain('<@');
    expect(lines(msg)).toHaveLength(2);
  });

  it('[AK verpasst] mehrere Einträge: eine Nachricht, je Eintrag eine Zeile', async () => {
    const env = await restart({
      alice: [histAlarm(T0 + 5 * MIN, 'Text A'), histAlarm(T0 + 7 * MIN, 'Text B', 'Tor')],
    });
    await waitMsgs(env, ALARM, 1);
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const l = lines(env.chat.to(ALARM)[0]!);
    expect(l).toContain('11:05 Alarm auf RustForNoobs: Text A');
    expect(l).toContain('11:07 Tor auf RustForNoobs: Text B');
  });

  it('[AK verpasst] Duplikate (gleicher Server, Name, Text, <= 10 s) sind eine Zeile, auch über zwei Accounts', async () => {
    const t = T0 + 5 * MIN;
    const env = await restart({
      alice: [histAlarm(t, 'Dup'), histAlarm(t + 5 * SEC, 'Dup'), histAlarm(t + 60 * SEC, 'Dup')],
      bob: [histAlarm(t + 2 * SEC, 'Dup')],
    });
    await waitMsgs(env, ALARM, 1);
    const l = lines(env.chat.to(ALARM)[0]!).filter((x) => x.includes('Dup'));
    expect(l).toHaveLength(2);
    expect(l.some((x) => x.startsWith('11:05 '))).toBe(true);
    expect(l.some((x) => x.startsWith('11:06 '))).toBe(true);
  });

  it('[AK verpasst] höchstens 20 Zeilen, dann "… und <n> weitere"', async () => {
    const entries = Array.from({ length: 23 }, (_, i) => histAlarm(T0 + 4 * MIN + i * 30 * SEC, `Text ${i}`));
    const env = await restart({ alice: entries }, { startAt: 60 * MIN });
    await waitMsgs(env, ALARM, 1);
    const l = lines(env.chat.to(ALARM)[0]!);
    expect(l.filter((x) => x.includes(' auf RustForNoobs: '))).toHaveLength(20);
    expect(l).toContain('… und 3 weitere');
  });

  it('[AK verpasst] genau 20 Einträge: kein "weitere"', async () => {
    const entries = Array.from({ length: 20 }, (_, i) => histAlarm(T0 + 4 * MIN + i * 30 * SEC, `Text ${i}`));
    const env = await restart({ alice: entries }, { startAt: 60 * MIN });
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg).filter((x) => x.includes(' auf RustForNoobs: '))).toHaveLength(20);
    expect(msg).not.toContain('weitere');
  });

  it('[AK verpasst] (Absicherung, auf main grün) Einträge, die nicht vom Typ alarm sind, werden nicht gemeldet', async () => {
    const env = await restart({
      alice: [
        { id: 'x', at: T0 + 5 * MIN, title: 'Server', message: 'gekoppelt', body: srvFor(ALICE, SRV1) },
        { id: 'y', at: T0 + 5 * MIN, title: 'Tor', message: 'an', body: { type: 'entity', id: 'relay-1' } },
      ],
    });
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(0);
  });

  it('[AK verpasst] ohne Kanal alarme: DM nur an die Mitglieder, in deren Verlauf die Einträge standen', async () => {
    const env = await restart({ alice: [histAlarm(T0 + 5 * MIN, 'Nur Alice')] }, { noChannel: true });
    const pick = (fp: string) => env.chat.to(DM[fp]!).filter((c) => c.startsWith('Verpasste Alarme'));
    await vi.waitFor(() => expect(pick(ALICE)).toHaveLength(1));
    await settle();
    expect(pick(BOB)).toHaveLength(0);
    expect(pick(ALICE)[0]).toContain('11:05 Alarm auf RustForNoobs: Nur Alice');
    expect(pick(ALICE)[0]).not.toContain('<@');
  });

  it('[AK verpasst] Lebendmarke wird mindestens jede Minute aktualisiert (Absturz ohne Stopp)', async () => {
    const auth = new FakeAuth();
    const first = await boot({ auth });
    await setup(first);
    first.time.t = T0;
    await first.app.stop();
    fakeTimers();
    const running = await boot({ file: first.file, auth, t: T0 });
    for (let i = 0; i < 8; i++) await adv(running, MIN);
    // der Prozess "stürzt ab": kein stop(); die Marke muss ungefähr bei T0+8 min stehen
    auth.histories.set(TOKEN[ALICE]!, [
      histAlarm(T0 + 4 * MIN, 'lief noch'),
      histAlarm(T0 + 15 * MIN, 'wirklich verpasst'),
    ]);
    const env = await boot({ file: first.file, auth, t: T0 + 20 * MIN });
    await adv(env, 200);
    expect(env.chat.to(ALARM)).toHaveLength(1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(msg).toContain('wirklich verpasst');
    expect(msg).not.toContain('lief noch');
  });

  it('[AK verpasst] (Absicherung, auf main grün) ohne Lebendmarke (erster Start) wird nichts gemeldet', async () => {
    const auth = new FakeAuth();
    const first = await boot({ auth });
    await setup(first);
    await first.app.stop();
    // alles außer activeServer/mainAccount löschen: entfernt jede Lebendmarke
    const db = openDb(first.file);
    db.$client.exec("DELETE FROM rust_state WHERE key NOT IN ('activeServer','mainAccount')");
    db.$client.close();
    auth.histories.set(TOKEN[ALICE]!, [histAlarm(T0 + 5 * MIN, 'egal')]);
    const env = await boot({ file: first.file, auth, t: T0 + 10 * MIN });
    await settle();
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(0);
    expect(env.chat.to(DM[ALICE]!).filter((c) => c.includes('Verpasste'))).toHaveLength(0);
  });

  it('[AK verpasst] (Absicherung, auf main grün) frische Kopplung (neue Datenbank) meldet Verlaufseinträge nicht als verpasst', async () => {
    const auth = new FakeAuth();
    auth.histories.set(TOKEN[ALICE]!, [histAlarm(T0 - 1000, 'alt')]);
    const env = await boot({ auth });
    await link(env, ALICE);
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(0);
  });

  it('[AK Push-Duplikat] Alarm-Push gleichen Servers, Namens und Texts bis 2 min nach dem Start ist ein Duplikat', async () => {
    const env = await restart({ alice: [histAlarm(T0 + 5 * MIN, 'Your base is under attack!')] });
    await waitMsgs(env, ALARM, 1);
    env.time.t = T0 + 10 * MIN + 60 * SEC;
    alarm(env, ALICE);
    await settle();
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(env.chat.edits).toHaveLength(0);
  });

  it('[AK Push-Duplikat] anderer Text nach dem Start ist ein neuer Alarm', async () => {
    const env = await restart({ alice: [histAlarm(T0 + 5 * MIN, 'Your base is under attack!')] });
    await waitMsgs(env, ALARM, 1);
    env.time.t = T0 + 10 * MIN + 30 * SEC;
    alarm(env, ALICE, { message: 'Etwas anderes' });
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.to(ALARM)[1]).toContain('Etwas anderes');
  });

  it('[AK Push-Duplikat] mehr als 2 min nach dem Start ist derselbe Push ein neuer Alarm', async () => {
    const env = await restart({ alice: [histAlarm(T0 + 5 * MIN, 'Your base is under attack!')] });
    await waitMsgs(env, ALARM, 1);
    env.time.t = T0 + 10 * MIN + 125 * SEC;
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 2);
    expect(lines(env.chat.to(ALARM)[1]!)[0]).toBe('Raid-Alarm: Alarm auf RustForNoobs');
  });
});

describe('RCP-0005 !rust alarm test', () => {
  const say = (env: Env, author: string, channelId = CH) => env.chat.say('!rust alarm test', author, false, channelId);

  it('[AK Test] Admin: markierter Test-Alarm im Kanal alarme mit Erwähnungen; Antwort "Test-Alarm gesendet"', async () => {
    const env = await boot();
    await setup(env);
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 1);
    const msg = env.chat.to(ALARM)[0]!;
    expect(lines(msg)[0]).toBe('TEST – Raid-Alarm: Test auf RustForNoobs');
    expect(lines(msg)[1]).toContain('Das ist ein Test, kein Angriff.');
    expect(lineWith(msg, 'Team:')).toContain(mention(ALICE));
    expect(lineWith(msg, 'Team:')).toContain(mention(BOB));
    expect(lineWith(msg, 'Online im Spiel:')).toBe('Online im Spiel: SteamAlice');
    await vi.waitFor(() => expect(env.chat.to(CH).join('\n')).toContain('Test-Alarm gesendet'));
  });

  it('[AK Test] Moderator darf den Test auslösen', async () => {
    const env = await boot();
    await setup(env);
    say(env, MOD);
    await waitMsgs(env, ALARM, 1);
    expect(lines(env.chat.to(ALARM)[0]!)[0]).toBe('TEST – Raid-Alarm: Test auf RustForNoobs');
  });

  it('[AK Test] ging der Alarm in denselben Kanal, entfällt die Antwort "Test-Alarm gesendet"', async () => {
    const env = await boot();
    await setup(env);
    say(env, ADMIN, ALARM);
    await waitMsgs(env, ALARM, 1);
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(1);
    expect(env.chat.to(ALARM)[0]).toContain('TEST – Raid-Alarm');
    expect(env.chat.to(ALARM).join('\n')).not.toContain('Test-Alarm gesendet');
  });

  it('[AK Test] ohne Kanal alarme geht der Test-Alarm per DM an die zu erwähnenden Mitglieder', async () => {
    const env = await boot({ noChannel: true });
    await setup(env);
    say(env, ADMIN);
    const pick = (fp: string) => env.chat.to(DM[fp]!).filter((c) => c.startsWith('TEST – Raid-Alarm'));
    await vi.waitFor(() => expect(pick(ALICE)).toHaveLength(1));
    await vi.waitFor(() => expect(pick(BOB)).toHaveLength(1));
  });

  it('[AK Test Rolle] normales Mitglied: "nur Admins und Moderatoren", kein Alarm', async () => {
    const env = await boot();
    await setup(env);
    say(env, USER);
    await vi.waitFor(() => expect(env.chat.to(CH).join('\n')).toContain('nur Admins und Moderatoren'));
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(0);
  });

  it('[AK Test ohne Server] ohne aktiven Server: "kein Server gekoppelt", kein Alarm', async () => {
    const env = await boot();
    say(env, ADMIN);
    await vi.waitFor(() => expect(env.chat.to(CH).join('\n')).toContain('kein Server gekoppelt'));
    await settle();
    expect(env.chat.to(ALARM)).toHaveLength(0);
  });

  it('[AK Test zählt nicht] ein echter Alarm namens "Test" nach dem Test-Alarm ist eine neue Nachricht ohne Zählung', async () => {
    const env = await boot();
    await setup(env);
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 1);
    at(env, 30 * SEC);
    alarm(env, ALICE, { title: 'Test', message: 'echt' });
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(0);
    expect(lines(env.chat.to(ALARM)[1]!)[0]).toBe('Raid-Alarm: Test auf RustForNoobs');
    expect(env.chat.to(ALARM)[1]).not.toContain('TEST');
  });

  it('[AK Test zählt nicht] ein Test-Alarm ergänzt keinen echten Alarm', async () => {
    const env = await boot();
    await setup(env);
    alarm(env, ALICE);
    await waitMsgs(env, ALARM, 1);
    at(env, 30 * SEC);
    say(env, ADMIN);
    await waitMsgs(env, ALARM, 2);
    expect(env.chat.edits).toHaveLength(0);
  });
});
