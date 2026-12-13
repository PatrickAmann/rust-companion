// RCP-0003: Verhaltenstests für Pairing-Pushes, Verlauf, Server/Haupt-Account-Befehle und Relay-Verbindung
// (Fakes für Chat, Auth inkl. history, Push, Relay; echte SQLite)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, SETUP_IN_APP } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification, RustPlusAuth, RustPlusPush } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T10:00:00Z');
const CH = 7;

const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const MOD = 'mo:04';
const GUEST = 'gu:05';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503, [MOD]: 504, [GUEST]: 505 };

const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES: Record<string, number> = {
  [ALICE]: Date.parse('2026-12-20T12:00:00Z'),
  [BOB]: Date.parse('2026-12-21T12:00:00Z'),
};

interface HistoryEntry {
  id: string;
  at: number;
  title: string;
  message: string;
  body: Record<string, unknown>;
}

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ALICE]: 'user',
    [BOB]: 'user',
    [ADMIN]: 'admin',
    [MOD]: 'moderator',
    [GUEST]: 'guest',
  };
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async upload(): Promise<string> {
    return 'upload';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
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
    return [];
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus() {}
  say(content: string, author = ALICE, dm = false) {
    const channelId = dm ? DM[author]! : CH;
    for (const cb of this.msgCbs) cb({ channelId, messageId: this.id++, author, content, dm } as ChatMessage);
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId).map((s) => s.content);
  }
}

class FakeAuth implements RustPlusAuth {
  histories = new Map<string, HistoryEntry[] | Error>();
  historyCalls: string[] = [];
  loginUrl() {
    return 'https://example.invalid/login';
  }
  async exchange(input: string) {
    for (const fp of [ALICE, BOB]) {
      if (input.includes(CODE[fp]!)) return { steamId: STEAM[fp]!, token: TOKEN[fp]!, expiresAt: EXPIRES[fp]! };
    }
    throw new RustPlusError('CODE_INVALID', 'invalid');
  }
  async steamName(steamId: string) {
    return steamId === STEAM[ALICE] ? 'SteamAlice' : 'SteamBob';
  }
  async history(token: string) {
    this.historyCalls.push(token);
    const h = this.histories.get(token) ?? [];
    if (h instanceof Error) throw h;
    return h;
  }
}

class FakePush implements RustPlusPush {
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
  /** Push-Empfang des Accounts (der zuletzt gestartete aktive Listener mit passendem Token) */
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

class FakeRelay {
  conns: Conn[] = [];
  info: Record<string, unknown> = { name: 'RustForNoobs', players: 12, maxPlayers: 100, queuedPlayers: 0 };
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) return { seq: 1, info: this.info };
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
const serverBody = (s: typeof SRV1) => ({ type: 'server', ...s });
const entityBody = (s: typeof SRV1, entityType: string, entityName: string, entityId = '4711') => ({
  type: 'entity',
  id: s.id,
  name: s.name,
  playerId: s.playerId,
  playerToken: s.playerToken,
  entityId,
  entityType,
  entityName,
});
const histEntry = (body: Record<string, unknown>, id = `h-${Math.random()}`): HistoryEntry => ({
  id,
  at: T0 - 1000,
  title: 't',
  message: 'm',
  body,
});

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0003-')), 'rc.sqlite');
}

async function boot(file = newDbFile(), time = { t: T0 }, auth = new FakeAuth()) {
  const chat = new FakeChat();
  const push = new FakePush();
  const relay = new FakeRelay();
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: () => {},
    db: openDb(file),
    auth,
    push,
    relay,
  } as never) as ReturnType<typeof createApp>;
  await app.start();
  return { chat, auth, push, relay, app, time, file };
}
type Env = Awaited<ReturnType<typeof boot>>;

async function settle() {
  await sleep(30);
}

async function link(env: Env, fp: string) {
  // RCP-0057: Kopplung über die Einrichtung des Kerns; `owner` steht für eine frühere Kopplung per `!rust link`
  const r = await env.app.setup.link(CODE[fp]!, { owner: fp });
  expect(r.code).toBe('linked');
  await settle();
}

/** RCP-0057: Einrichtung statt `!rust server use`, `!rust main`, `!rust unlink` */
function useServer(env: Env, n: number) {
  expect(env.app.setup.useServer(env.app.setup.servers()[n - 1]!.id).code).toBe('active');
}
function setMain(env: Env, fp: string) {
  const account = env.app.setup.accounts().find((a) => a.steamId === STEAM[fp]);
  return env.app.setup.setMain(account!.id).code;
}
async function unlinkOf(env: Env, fp: string) {
  const account = env.app.setup.accounts().find((a) => a.steamId === STEAM[fp]);
  expect((await env.app.setup.unlink(account!.id)).code).toBe('unlinked');
}

async function cmd(env: Env, text: string, author = ADMIN) {
  const before = env.chat.to(CH).length;
  env.chat.say(text, author);
  await vi.waitFor(() => expect(env.chat.to(CH).length).toBeGreaterThan(before));
  await settle();
  return env.chat.to(CH).slice(before).join('\n');
}

async function pairServer(env: Env, fp: string, s = SRV1) {
  env.push.fire(fp, 'pairing', serverBody(s));
  await settle();
}

/** Alice gekoppelt, Server 1 gepaart, Relay verbunden (`connected`). */
async function connected(env: Env) {
  await link(env, ALICE);
  await pairServer(env, ALICE);
  await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
  env.relay.open()[0]!.events.status('connected');
  await settle();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RCP-0003 Pairing-Push Server', () => {
  it('[AK Server-Pairing] DM an das Mitglied mit "gekoppelt" und Servername', async () => {
    const env = await boot();
    await link(env, ALICE);
    const before = env.chat.to(DM[ALICE]!).length;
    await pairServer(env, ALICE);
    const dm = env.chat.to(DM[ALICE]!).slice(before).join('\n');
    expect(dm).toContain('gekoppelt');
    expect(dm).toContain('RustForNoobs');
  });

  it('[AK erster Server aktiv] der erste Server ist aktiv, ein zweiter nicht', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, ALICE, SRV2);
    const r = await cmd(env, '!rust server', ALICE);
    const l1 = r.split('\n').find((l) => l.includes('RustForNoobs'))!;
    const l2 = r.split('\n').find((l) => l.includes('Zweiter Server'))!;
    expect(l1).toContain('1');
    expect(l1).toContain('(aktiv)');
    expect(l2).toContain('2');
    expect(l2).not.toContain('(aktiv)');
  });
});

describe('RCP-0003 Pairing-Push Gerät', () => {
  it.each([
    ['1', 'Smart Switch', 'Tor-Schalter'],
    ['2', 'Smart Alarm', 'Raid-Alarm'],
    ['3', 'Storage Monitor', 'Lager'],
  ])('[AK Geräte-Pairing] entityType %s -> DM mit %s, Name und Server', async (type, label, name) => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE);
    const before = env.chat.to(DM[ALICE]!).length;
    env.push.fire(ALICE, 'pairing', entityBody(SRV1, type, name));
    await settle();
    const dm = env.chat.to(DM[ALICE]!).slice(before).join('\n');
    expect(dm).toContain('gekoppelt');
    expect(dm).toContain(label);
    expect(dm).toContain(name);
    expect(dm).toContain('RustForNoobs');
  });

  it('[AK Geräte-Pairing] unbekannter entityType heißt "Gerät"', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE);
    const before = env.chat.to(DM[ALICE]!).length;
    env.push.fire(ALICE, 'pairing', entityBody(SRV1, '99', 'Mystery'));
    await settle();
    const dm = env.chat.to(DM[ALICE]!).slice(before).join('\n');
    expect(dm).toContain('Gerät');
    expect(dm).toContain('Mystery');
  });
});

describe('RCP-0003 Verlauf', () => {
  it('[AK Verlauf] nach Kopplung: history(token) wird gelesen, Server übernommen, keine DM dazu', async () => {
    const auth = new FakeAuth();
    auth.histories.set(TOKEN[ALICE]!, [
      histEntry(serverBody(SRV1)),
      histEntry(entityBody(SRV1, '1', 'Tor-Schalter')),
      histEntry({ type: 'other', foo: 1 }),
    ]);
    const env = await boot(newDbFile(), { t: T0 }, auth);
    await link(env, ALICE);
    expect(auth.historyCalls).toContain(TOKEN[ALICE]);
    // RCP-0057: die Kopplung über die Einrichtung schickt keine DM; der Verlauf auch nicht
    expect(env.chat.to(DM[ALICE]!)).toHaveLength(0);
    const r = await cmd(env, '!rust server', ALICE);
    expect(r).toContain('RustForNoobs');
    expect(r).toContain('(aktiv)');
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts).toMatchObject({ serverId: 'relay-1', token: TOKEN[ALICE], playerToken: '-222' });
  });

  it('[AK Verlauf] beim Start: history je aktiver Kopplung, ohne DM', async () => {
    const auth = new FakeAuth();
    const file = newDbFile();
    const first = await boot(file, { t: T0 }, auth);
    await link(first, ALICE);
    await first.app.stop();
    auth.histories.set(TOKEN[ALICE]!, [histEntry(serverBody(SRV1))]);
    auth.historyCalls.length = 0;
    const env = await boot(file, { t: T0 + MIN }, auth);
    await vi.waitFor(() => expect(auth.historyCalls).toContain(TOKEN[ALICE]));
    await settle();
    expect(env.chat.to(DM[ALICE]!)).toHaveLength(0);
    const r = await cmd(env, '!rust server', ALICE);
    expect(r).toContain('RustForNoobs');
    expect(r).toContain('(aktiv)');
  });

  it('[AK Verlauf] Fehler (UNAVAILABLE) beim Lesen bricht die Kopplung nicht ab', async () => {
    const auth = new FakeAuth();
    auth.histories.set(TOKEN[ALICE]!, new RustPlusError('UNAVAILABLE', 'down'));
    const env = await boot(newDbFile(), { t: T0 }, auth);
    await link(env, ALICE);
    const r = await cmd(env, '!rust server', ALICE);
    expect(r).toContain('keine Server');
  });
});

describe('RCP-0003 !rust server', () => {
  it('[AK server] ohne Server: "keine Server"', async () => {
    const env = await boot();
    expect(await cmd(env, '!rust server', ALICE)).toContain('keine Server');
  });

  // RCP-0057: den aktiven Server wählt ein Betreiber in der App (`AppSetup.useServer`); Piscord antwortet mit dem
  // festen Satz, gleich wer fragt
  it('[AK server use] Einrichtung wechselt den aktiven Server', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, ALICE, SRV2);
    const r = env.app.setup.useServer(env.app.setup.servers()[1]!.id);
    expect(r).toMatchObject({ code: 'active', server: { name: 'Zweiter Server' } });
    const list = await cmd(env, '!rust server', ALICE);
    expect(list.split('\n').find((l) => l.includes('Zweiter Server'))).toContain('(aktiv)');
    expect(list.split('\n').find((l) => l.includes('RustForNoobs'))).not.toContain('(aktiv)');
  });

  it.each([
    ['admin', ADMIN],
    ['moderator', MOD],
    ['user', ALICE],
    ['guest', GUEST],
  ])('[AK server use] %s bekommt den festen Satz, nichts geändert', async (_n, who) => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, ALICE, SRV2);
    expect(await cmd(env, '!rust server use 2', who)).toBe(SETUP_IN_APP);
    const list = await cmd(env, '!rust server', ALICE);
    expect(list.split('\n').find((l) => l.includes('RustForNoobs'))).toContain('(aktiv)');
  });

  it('[AK server use] unbekannte Kennung -> not_found', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE);
    expect(env.app.setup.useServer(999).code).toBe('not_found');
  });
});

describe('RCP-0003 Haupt-Account und Verbindung', () => {
  it('[AK Verbindung] verbindet mit serverId, token, playerId, playerToken des Haupt-Accounts', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.conns[0]!.opts).toEqual({
      serverId: 'relay-1',
      token: TOKEN[ALICE],
      playerId: '111',
      playerToken: '-222',
    });
  });

  it('[AK getInfo] nach connected genau ein getInfo', async () => {
    const env = await boot();
    await connected(env);
    const c = env.relay.conns[0]!;
    expect(c.requests.filter((r) => 'getInfo' in r)).toHaveLength(1);
  });

  it('[AK Haupt-Account] frühester Account mit Spieler-Token gewinnt, ein späterer Pairing-Push ändert nichts', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, BOB); // Bob zuerst gepaart, aber Alice früher gekoppelt
    await pairServer(env, ALICE);
    await settle();
    const open = env.relay.open();
    expect(open).toHaveLength(1);
    expect(open[0]!.opts.token).toBe(TOKEN[ALICE]);
  });

  it('[AK Haupt-Account] Account ohne Spieler-Token für den Server zählt nicht', async () => {
    const env = await boot();
    await link(env, ALICE); // keine Server-Pairing für Alice
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, BOB);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[BOB]);
  });

  it('[AK main] Einrichtung setzt Haupt-Account; alte Verbindung zu, neue mit Token des Accounts', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, ALICE);
    await pairServer(env, BOB);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    const old = env.relay.open()[0]!;
    expect(setMain(env, BOB)).toBe('main');
    expect(old.closed).toBeGreaterThan(0);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[BOB]);
  });

  it.each([
    ['admin', ADMIN],
    ['moderator', MOD],
    ['user', ALICE],
    ['guest', GUEST],
  ])('[AK main] !rust main von %s: fester Satz, nichts geändert', async (_n, who) => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, ALICE);
    await pairServer(env, BOB);
    expect(await cmd(env, `!rust main <@${BOB}>`, who)).toBe(SETUP_IN_APP);
    expect(env.relay.open()).toHaveLength(1);
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[ALICE]);
  });

  it('[AK main] unbekannte Kennung -> not_found', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE);
    expect(env.app.setup.setMain(999).code).toBe('not_found');
  });

  it('[AK main] Account ohne Spieler-Token für den aktiven Server -> no_player', async () => {
    const env = await boot();
    await link(env, ALICE);
    await link(env, BOB);
    await pairServer(env, ALICE);
    expect(setMain(env, BOB)).toBe('no_player');
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[ALICE]);
  });

  it('[AK Wechsel Server] aktiver Server gewechselt: alte Verbindung zu, neue mit neuer Server-ID', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, ALICE, SRV2);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    const old = env.relay.open()[0]!;
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(old.closed).toBeGreaterThan(0);
    expect(env.relay.open()[0]!.opts).toMatchObject({ serverId: 'relay-2', playerToken: '-333' });
  });

  it('[AK Entkoppeln] Haupt-Account entkoppelt: Verbindung zu, neue mit anderem Account', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, ALICE);
    await pairServer(env, BOB);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    const old = env.relay.open()[0]!;
    await unlinkOf(env, ALICE);
    await vi.waitFor(() => expect(old.closed).toBeGreaterThan(0));
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[BOB]);
  });

  it('[AK Ablauf] Haupt-Account abgelaufen (tick): Verbindung zu, neue mit anderem Account', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, ALICE);
    await pairServer(env, BOB);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    const old = env.relay.open()[0]!;
    env.time.t = EXPIRES[ALICE]! + MIN;
    await env.app.tick();
    await vi.waitFor(() => expect(old.closed).toBeGreaterThan(0));
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[BOB]);
  });

  it('[AK Haupt-Account] gesetzter Haupt-Account gilt nur mit Spieler-Token für den aktiven Server, sonst früheste Kopplung', async () => {
    const env = await boot();
    await link(env, ALICE);
    env.time.t = T0 + MIN;
    await link(env, BOB);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, BOB, SRV1);
    await pairServer(env, BOB, SRV2); // nur Bob hat Token für Server 2
    expect(setMain(env, BOB)).toBe('main');
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open()[0]?.opts.serverId).toBe('relay-2'));
    useServer(env, 1);
    await vi.waitFor(() => expect(env.relay.open()[0]?.opts.serverId).toBe('relay-1'));
    expect(env.relay.open()[0]!.opts.token).toBe(TOKEN[BOB]);
  });
});

describe('RCP-0003 !rust status', () => {
  it('[AK status] ohne Server: "Rust+: kein Server gekoppelt"', async () => {
    const env = await boot();
    expect(await cmd(env, '!rust status', ALICE)).toContain('Rust+: kein Server gekoppelt');
  });

  it('[AK status] verbunden: Server, Spieler, Haupt-Account, verbunden seit', async () => {
    const env = await boot();
    await connected(env);
    env.time.t = T0 + 5 * MIN;
    const r = await cmd(env, '!rust status', ALICE);
    expect(r).toContain('Server: RustForNoobs');
    expect(r).toContain('Spieler: 12/100');
    expect(r).toContain('Haupt-Account: Alice');
    expect(r).toContain('verbunden seit 5 min');
    expect(r).not.toContain('Rust+:');
  });

  it('[AK status] Verbindung abgebrochen: "nicht verbunden: <reason>"', async () => {
    const env = await boot();
    await connected(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    const r = await cmd(env, '!rust status', ALICE);
    expect(r).toContain('Rust+: nicht verbunden: server offline');
  });

  it('[AK status] Haupt-Account abgelaufen und kein Ersatz: "keine gültige Kopplung für diesen Server"', async () => {
    const env = await boot();
    await connected(env);
    env.time.t = EXPIRES[ALICE]! + MIN;
    await env.app.tick();
    await settle();
    const r = await cmd(env, '!rust status', ADMIN);
    expect(r).toContain('Rust+: keine gültige Kopplung für diesen Server');
    expect(env.relay.open()).toHaveLength(0);
  });
});

describe('RCP-0003 Wiederverbinden', () => {
  it('[AK Wiederverbinden] nach closed neu verbinden nach 5 s, 15 s, 60 s, dann alle 60 s', async () => {
    const env = await boot();
    await connected(env);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const expectedWaits = [5_000, 15_000, 60_000, 60_000, 60_000];
    for (let i = 0; i < expectedWaits.length; i++) {
      const wait = expectedWaits[i]!;
      const n = env.relay.conns.length;
      env.relay.conns.at(-1)!.events.status('closed', 'boom');
      await vi.advanceTimersByTimeAsync(wait - 1000);
      expect(env.relay.conns).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(1000);
      expect(env.relay.conns).toHaveLength(n + 1);
      expect(env.relay.conns.at(-1)!.opts.token).toBe(TOKEN[ALICE]);
    }
  });

  it('[AK Wiederverbinden] nach erfolgreichem Wiederverbinden gibt es wieder getInfo', async () => {
    const env = await boot();
    await connected(env);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    env.relay.conns[0]!.events.status('closed', 'boom');
    await vi.advanceTimersByTimeAsync(5_000);
    const c = env.relay.conns[1]!;
    c.events.status('connected');
    await vi.advanceTimersByTimeAsync(10);
    expect(c.requests.filter((r) => 'getInfo' in r)).toHaveLength(1);
  });

  it('[AK Wiederverbinden] Wechsel des Servers bricht eine ausstehende Wiederverbindung zum alten Server ab', async () => {
    const env = await boot();
    await link(env, ALICE);
    await pairServer(env, ALICE, SRV1);
    await pairServer(env, ALICE, SRV2);
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    env.relay.conns[0]!.events.status('closed', 'boom');
    await settle();
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().map((c) => c.opts.serverId)).toEqual(['relay-2']));
    await sleep(50);
    expect(env.relay.open()).toHaveLength(1);
  });
});

describe('RCP-0003 Neustart', () => {
  it('[AK Neustart] Server, aktiver Server, Haupt-Account und Spieler-Token bleiben; Relay verbindet wieder', async () => {
    const file = newDbFile();
    const first = await boot(file);
    await link(first, ALICE);
    first.time.t = T0 + MIN;
    await link(first, BOB);
    await pairServer(first, ALICE, SRV1);
    await pairServer(first, ALICE, SRV2);
    await pairServer(first, BOB, SRV1);
    useServer(first, 2);
    useServer(first, 1);
    expect(setMain(first, BOB)).toBe('main');
    await first.app.stop();

    const env = await boot(file, { t: T0 + 2 * MIN });
    const list = await cmd(env, '!rust server', ALICE);
    expect(list.split('\n').find((l) => l.includes('RustForNoobs'))).toContain('(aktiv)');
    expect(list).toContain('Zweiter Server');
    await vi.waitFor(() => expect(env.relay.open()).toHaveLength(1));
    expect(env.relay.open()[0]!.opts).toEqual({
      serverId: 'relay-1',
      token: TOKEN[BOB],
      playerId: '111',
      playerToken: '-222',
    });
  });

  it('[AK Neustart] Geräte bleiben (keine erneute DM, Server weiterhin bekannt)', async () => {
    const file = newDbFile();
    const first = await boot(file);
    await link(first, ALICE);
    await pairServer(first, ALICE);
    first.push.fire(ALICE, 'pairing', entityBody(SRV1, '1', 'Tor-Schalter'));
    await settle();
    await first.app.stop();
    const env = await boot(file);
    await settle();
    expect(env.chat.to(DM[ALICE]!)).toHaveLength(0);
    expect(await cmd(env, '!rust server', ALICE)).toContain('RustForNoobs');
  });
});
