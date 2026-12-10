// RCP-0008-bm: Verhaltenstests für das Battlemetrics-Modul (Fake-Battlemetrics, steuerbare Uhr, echte SQLite,
// Fakes für Chat, Rust+-Auth, Push und Relay wie in rcp-0005-alarm.test.ts)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { BattlemetricsError } from '../packages/core/src/battlemetrics/ports.js';
import type {
  Battlemetrics,
  BmOnlinePlayer,
  BmPlayerStatus,
  BmServer,
} from '../packages/core/src/battlemetrics/ports.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEC = 1000;
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T10:00:00Z');
const CH = 7;
const EV = 30;
const BMID = '32425690';
const BMNAME = 'RustForNoobs';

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

class FakeChat {
  sent: { id: number; channelId: number; content: string }[] = [];
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: EV, name: 'rust-events', kind: 'text' },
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
  closed: number;
}
class FakeRelay {
  conns: Conn[] = [];
  connect(
    opts: Conn['opts'],
    events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void },
  ) {
    const c: Conn = { opts, closed: 0 };
    this.conns.push(c);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        if ('getInfo' in body)
          return { seq: 1, info: { name: BMNAME, players: 12, maxPlayers: 100, queuedPlayers: 0 } };
        if ('getTeamInfo' in body) return new Promise<never>(() => {});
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

/** Fake-Battlemetrics: Welt je BM-Server-ID, steuerbare Fehler, Aufrufprotokoll */
class FakeBm implements Battlemetrics {
  searchResults: BmServer[] = [];
  searchCalls: string[] = [];
  serverCalls: string[] = [];
  playerCalls: string[] = [];
  worlds: Record<string, { server: BmServer; players: BmOnlinePlayer[] }> = {};
  statuses: Record<string, BmPlayerStatus> = {};
  fail: BattlemetricsError | null = null;
  async searchServers(name: string) {
    this.searchCalls.push(name);
    return this.searchResults;
  }
  async server(id: string) {
    this.serverCalls.push(id);
    if (this.fail) throw this.fail;
    const w = this.worlds[id];
    if (!w) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return structuredClone(w);
  }
  async player(id: string, _serverId: string) {
    this.playerCalls.push(id);
    const s = this.statuses[id];
    if (!s) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return s;
  }
  world(id = BMID, name = BMNAME) {
    return (this.worlds[id] ??= { server: { id, name, players: 0, maxPlayers: 200 }, players: [] });
  }
  setPlayers(players: BmOnlinePlayer[], id = BMID) {
    const w = this.world(id);
    w.players = players;
    w.server.players = players.length;
  }
}

const SRV1 = { id: 'relay-1', name: BMNAME, playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0008-')), 'rc.sqlite');
}

type BmApp = ReturnType<typeof createApp> & { bmPoll(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  noBm?: boolean;
  noChannel?: boolean;
  bm?: FakeBm;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? newDbFile();
  const chat = new FakeChat();
  if (o.noChannel) chat.channelList = [{ id: CH, name: 'allgemein', kind: 'text' }];
  const push = new FakePush();
  const relay = new FakeRelay();
  const bm = o.bm ?? new FakeBm();
  const logs: string[] = [];
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (l: string) => logs.push(l),
    db: openDb(file),
    auth: new FakeAuth(),
    push,
    relay,
    ...(o.noBm ? {} : { bm }),
  } as never) as BmApp;
  await app.start();
  return { chat, push, relay, bm, app, time, file, logs };
}
type Env = Awaited<ReturnType<typeof boot>>;

const settle = () => sleep(40);

async function link(env: Env, fp: string) {
  const before = env.chat.to(DM[fp]!).length;
  env.chat.say(CODE[fp]!, fp, true);
  await vi.waitFor(() => expect(env.chat.to(DM[fp]!).length).toBeGreaterThan(before));
  await settle();
}

/** Alice und Bob gekoppelt, Server 1 gepaart und aktiv (ggf. weitere Server gepaart, Server 1 zuerst). */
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

async function cmd(env: Env, text: string, author = ALICE, channel = CH) {
  const before = env.chat.to(channel).length;
  env.chat.say(text, author, false, channel);
  await vi.waitFor(() => expect(env.chat.to(channel).length).toBeGreaterThan(before));
  await settle();
  return env.chat.to(channel).slice(before).join('\n');
}

const pl = (env: Env, id: string, name: string, minutesAgo: number | null): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: minutesAgo === null ? null : env.time.t - minutesAgo * MIN,
});

/** Pairing, Zuordnung durch exakten Namenstreffer, erster Abruf mit vier Spielern */
async function ready(env: Env) {
  await pairing(env);
  env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 4, maxPlayers: 200 }];
  env.bm.setPlayers([
    pl(env, '1001', 'Anna', 90),
    pl(env, '1002', 'Bernd', 30),
    pl(env, '1003', 'Cleo', null),
    pl(env, '1004', 'Anton', 10),
  ]);
  await env.app.bmPoll();
  await settle();
}

function offlinePlayer(env: Env, id: string, name: string, minutesAgo: number | null = 120) {
  env.bm.statuses[id] = {
    id,
    name,
    online: false,
    lastSeen: minutesAgo === null ? null : env.time.t - minutesAgo * MIN,
  };
}

const statusLine = async (env: Env) => {
  const r = await cmd(env, '!rust status');
  return r.split('\n').find((l) => l.includes('Battlemetrics')) ?? '';
};
const events = (env: Env) => env.chat.to(EV).join('\n');
const bmLogs = (env: Env) => env.logs.filter((l) => /\bbm:/.test(l));

describe('RCP-0008-bm Ein- und Ausschalten', () => {
  it('[AK ohne Token] BM-Befehle antworten „Battlemetrics ist nicht eingerichtet“', async () => {
    const env = await boot({ noBm: true });
    await pairing(env);
    for (const c of ['!rust bm', '!rust players', '!rust track 1', '!rust untrack 1', '!rust tracked']) {
      expect(await cmd(env, c)).toContain('Battlemetrics ist nicht eingerichtet');
    }
    expect(await cmd(env, '!rust bm 32425690', ADMIN)).toContain('Battlemetrics ist nicht eingerichtet');
  });

  it('[AK ohne Token] bmPoll tut nichts, !rust status nennt „nicht eingerichtet“, Rest läuft wie bisher', async () => {
    const env = await boot({ noBm: true });
    await pairing(env);
    await env.app.bmPoll();
    expect(await statusLine(env)).toContain('nicht eingerichtet');
    expect(await cmd(env, '!rust server')).toContain(BMNAME);
  });

  it('[AK Token nie in Chat/Log] Fehlerzustände und Befehle geben nichts Token-artiges aus', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('UNAUTHORIZED', 'abgelehnt');
    await env.app.bmPoll();
    await cmd(env, '!rust status');
    await cmd(env, '!rust players');
    const all = [...env.chat.sent.map((s) => s.content), ...env.logs].join('\n');
    expect(all).not.toMatch(/Bearer|eyJ/);
  });
});

describe('RCP-0008-bm Zuordnung', () => {
  it('[AK automatische Zuordnung] genau ein exakter Treffer wird übernommen (mit ähnlichen Servern daneben)', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [
      { id: '1', name: `${BMNAME} 2`, players: 1, maxPlayers: 10 },
      { id: BMID, name: BMNAME, players: 1, maxPlayers: 10 },
    ];
    env.bm.setPlayers([]);
    await env.app.bmPoll();
    expect(env.bm.searchCalls).toEqual([BMNAME]);
    expect(env.bm.serverCalls).toEqual([BMID]);
    const r = await cmd(env, '!rust bm');
    expect(r).toContain('Battlemetrics:');
    expect(r).toContain(BMNAME);
    expect(r).toContain(BMID);
  });

  it('[AK automatische Zuordnung] mehrere exakte Treffer → keine Zuordnung', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [
      { id: '1', name: BMNAME, players: 1, maxPlayers: 10 },
      { id: '2', name: BMNAME, players: 1, maxPlayers: 10 },
    ];
    await env.app.bmPoll();
    expect(env.bm.serverCalls).toEqual([]);
    expect(await cmd(env, '!rust bm')).toContain('keine Zuordnung');
  });

  it('[AK automatische Zuordnung] nur ähnliche Namen → keine Zuordnung, Status „kein Server zugeordnet“', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [{ id: '1', name: `${BMNAME} Plus`, players: 1, maxPlayers: 10 }];
    await env.app.bmPoll();
    expect(env.bm.serverCalls).toEqual([]);
    expect(await statusLine(env)).toContain('kein Server zugeordnet');
  });

  it('[AK automatische Zuordnung] ohne Treffer: neue Suche frühestens nach 10 min', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [];
    await env.app.bmPoll();
    env.time.t += 5 * MIN;
    await env.app.bmPoll();
    expect(env.bm.searchCalls).toHaveLength(1);
    env.time.t += 5 * MIN + SEC;
    await env.app.bmPoll();
    expect(env.bm.searchCalls).toHaveLength(2);
  });

  it('[AK Ablauf] ohne aktiven Server tut bmPoll nichts; !rust bm sagt „kein Server gekoppelt“', async () => {
    const env = await boot();
    await env.app.bmPoll();
    expect(env.bm.searchCalls).toEqual([]);
    expect(env.bm.serverCalls).toEqual([]);
    expect(await cmd(env, '!rust bm')).toContain('kein Server gekoppelt');
  });

  it('[AK !rust bm ohne Zuordnung] Hinweis auf den Befehl zum Setzen', async () => {
    const env = await boot();
    await pairing(env);
    const r = await cmd(env, '!rust bm');
    expect(r).toContain('keine Zuordnung');
    expect(r).toContain('!rust bm <BM-Server-ID oder URL>');
  });

  it.each([
    ['Admin mit ID', ADMIN, BMID],
    ['Moderator mit ID', MOD, BMID],
    ['Admin mit URL', ADMIN, `https://www.battlemetrics.com/servers/rust/${BMID}`],
  ])('[AK !rust bm setzen] %s: Antwort „zugeordnet“ mit BM-Name, danach Abruf', async (_n, who, ref) => {
    const env = await boot();
    await pairing(env);
    env.bm.setPlayers([pl(env, '1001', 'Anna', 5)]);
    const r = await cmd(env, `!rust bm ${ref}`, who);
    expect(r).toContain('zugeordnet');
    expect(r).toContain(BMNAME);
    await vi.waitFor(() => expect(env.bm.serverCalls.length).toBeGreaterThanOrEqual(2));
    expect(await cmd(env, '!rust bm')).toContain(BMID);
    expect(await cmd(env, '!rust players')).toContain('Anna');
  });

  it('[AK !rust bm Rechte] normales Mitglied: „nur Admins und Moderatoren“, keine Zuordnung', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.setPlayers([]);
    expect(await cmd(env, `!rust bm ${BMID}`, USER)).toContain('nur Admins und Moderatoren');
    expect(await cmd(env, '!rust bm')).toContain('keine Zuordnung');
  });

  it.each([
    ['unbekannte ID (NOT_FOUND)', '99999'],
    ['unbekannte URL', 'https://www.battlemetrics.com/servers/rust/99999'],
    ['ungültige Referenz', 'kein-server'],
  ])('[AK !rust bm unbekannt] %s wird mit „unbekannt“ abgelehnt', async (_n, ref) => {
    const env = await boot();
    await pairing(env);
    env.bm.setPlayers([]);
    expect(await cmd(env, `!rust bm ${ref}`, ADMIN)).toContain('unbekannt');
    expect(await cmd(env, '!rust bm')).toContain('keine Zuordnung');
  });

  it('[AK je Server + Neustart] Zuordnung gilt je Rust-Server, Wechsel nutzt dessen Zuordnung, bleibt nach Neustart', async () => {
    const env = await boot();
    await pairing(env, [SRV1, SRV2]);
    env.bm.setPlayers([]);
    await cmd(env, `!rust bm ${BMID}`, ADMIN);
    expect(await cmd(env, '!rust server use 2', ADMIN)).toBeTruthy();
    await settle();
    expect(await cmd(env, '!rust bm')).toContain('keine Zuordnung');
    await cmd(env, '!rust server use 1', ADMIN);
    await settle();
    expect(await cmd(env, '!rust bm')).toContain(BMID);
    await env.app.stop();

    const env2 = await boot({ file: env.file });
    const r = await cmd(env2, '!rust bm');
    expect(r).toContain(BMID);
    expect(r).toContain(BMNAME);
  });
});

describe('RCP-0008-bm !rust players', () => {
  it('[AK players] Kopfzeile, Sortierung nach Dauer absteigend, „mind.“ bei unbekanntem Beginn', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 20 * MIN;
    env.bm.setPlayers([
      pl(env, '1001', 'Anna', 110),
      pl(env, '1002', 'Bernd', 50),
      pl(env, '1003', 'Cleo', null),
      pl(env, '1004', 'Anton', 30),
    ]);
    await env.app.bmPoll();
    const r = await cmd(env, '!rust players');
    expect(r).toContain(`Online (Battlemetrics): 4 auf ${BMNAME}`);
    const lines = r.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(lines.map((l) => l.split(' ')[1])).toEqual(['Anna', 'Bernd', 'Anton', 'Cleo']);
    expect(lines[0]).toMatch(/^1\. Anna – 1 h 50 min/);
    expect(lines[1]).toMatch(/^2\. Bernd – 50 min/);
    expect(lines[3]).toMatch(/^4\. Cleo – mind\. 20 min/);
    expect(lines[0]).not.toContain('mind.');
  });

  it('[AK players] getrackte Spieler markiert „(getrackt: <Gruppe>)“', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 2 Raid');
    const r = await cmd(env, '!rust players');
    expect(r).toMatch(/Bernd – 30 min \(getrackt: Raid\)/);
    expect(r.split('\n').filter((l) => l.includes('getrackt')).length).toBe(1);
  });

  it('[AK players] lange Liste: höchstens 40 Zeilen, dann „… n weitere“', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 45, maxPlayers: 200 }];
    env.bm.setPlayers(Array.from({ length: 45 }, (_, i) => pl(env, String(2000 + i), `Spieler${i}`, 100 - i)));
    await env.app.bmPoll();
    const r = await cmd(env, '!rust players');
    expect(r).toContain('Online (Battlemetrics): 45 auf');
    expect(r.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(40);
    expect(r).toContain('… 5 weitere');
    expect(r).toContain('Spieler0');
    expect(r).not.toContain('Spieler44');
  });

  it('[AK players] noch keine Abfrage: „noch keine Daten“ (Zuordnung nach Neustart, vor erstem Abruf)', async () => {
    const env = await boot();
    await ready(env);
    await env.app.stop();
    const env2 = await boot({ file: env.file });
    expect(await cmd(env2, '!rust players')).toContain('noch keine Daten');
    expect(await statusLine(env2)).toContain('noch keine Daten');
  });

  it('[AK players] ohne Zuordnung nennt den Grund aus der Status-Zeile', async () => {
    const env = await boot();
    await pairing(env);
    await env.app.bmPoll();
    expect(await cmd(env, '!rust players')).toContain('kein Server zugeordnet');
  });

  it('[AK Namen neutralisiert] <@…>, Steuerzeichen und Überlänge werden bereinigt', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 2, maxPlayers: 200 }];
    env.bm.setPlayers([
      pl(env, '3001', 'Evil <@123456> \u0007\u001b[31mrot\nzweite Zeile', 10),
      pl(env, '3002', 'L'.repeat(200), 5),
    ]);
    await env.app.bmPoll();
    const r = await cmd(env, '!rust players');
    expect(r).not.toContain('<@');
    expect(r).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(r).toContain('Evil');
    expect(r).not.toContain('L'.repeat(65));
    expect(r).toContain('L'.repeat(64));
    expect(r.split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(2);
  });
});

describe('RCP-0008-bm !rust status', () => {
  it('[AK status] mit Daten: BM-Name, Anzahl online, Stand vor <dauer>', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 3 * MIN;
    expect(await statusLine(env)).toContain(`Battlemetrics: ${BMNAME}, 4 online, Stand vor 3 min`);
  });
});

describe('RCP-0008-bm !rust track', () => {
  it('[AK track] per Nummer aus players: „getrackt“ mit Name und Standardgruppe Allgemein', async () => {
    const env = await boot();
    await ready(env);
    const r = await cmd(env, '!rust track 2');
    expect(r).toContain('getrackt');
    expect(r).toContain('Bernd');
    expect(r).toContain('Allgemein');
  });

  it('[AK track] per BM-Spieler-ID eines Offline-Spielers (Name über player), mit Gruppe', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    const r = await cmd(env, '!rust track 100005 Raid');
    expect(env.bm.playerCalls).toContain('100005');
    expect(r).toContain('getrackt');
    expect(r).toContain('Erwin');
    expect(r).toContain('Raid');
  });

  it('[AK track] per BM-Spieler-URL', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    const r = await cmd(env, '!rust track https://www.battlemetrics.com/players/100005');
    expect(r).toContain('getrackt');
    expect(r).toContain('Erwin');
  });

  it('[AK track] per Name: gleich ohne Groß/Klein, sonst eindeutiger Teilstring', async () => {
    const env = await boot();
    await ready(env);
    expect(await cmd(env, '!rust track bernd')).toContain('Bernd');
    expect(await cmd(env, '!rust track lEo')).toContain('Cleo');
    // „anna“ gleich Anna, obwohl „An“ auch Anton träfe
    expect(await cmd(env, '!rust track anna')).toContain('Anna');
  });

  it('[AK track] mehrdeutiger Teilstring: „mehrdeutig“, Treffer genannt, nichts getrackt', async () => {
    const env = await boot();
    await ready(env);
    const r = await cmd(env, '!rust track An');
    expect(r).toContain('mehrdeutig');
    expect(r).toContain('Anna');
    expect(r).toContain('Anton');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK track] mehrdeutig nennt höchstens 5 Treffer', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 8, maxPlayers: 200 }];
    env.bm.setPlayers(Array.from({ length: 8 }, (_, i) => pl(env, String(4000 + i), `Klon${i}`, 10 + i)));
    await env.app.bmPoll();
    const r = await cmd(env, '!rust track Klon');
    expect(r).toContain('mehrdeutig');
    expect((r.match(/Klon\d/g) ?? []).length).toBe(5);
  });

  it('[AK track] unbekannter Name, ungültige Nummer, unbekannte ID: „nicht gefunden“', async () => {
    const env = await boot();
    await ready(env);
    expect(await cmd(env, '!rust track Niemand')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust track 99')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust track 987654321')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK track] schon in dieser Gruppe: „schon getrackt“ (Gruppe ohne Beachtung der Schreibweise)', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    expect(await cmd(env, '!rust track 1 raid')).toContain('schon getrackt');
    expect(await cmd(env, '!rust tracked')).toContain('Tracker „Raid“');
    expect(await cmd(env, '!rust tracked')).not.toContain('Tracker „raid“');
  });

  it('[AK track] jedes Mitglied darf tracken', async () => {
    const env = await boot();
    await ready(env);
    expect(await cmd(env, '!rust track 1', USER)).toContain('getrackt');
  });
});

describe('RCP-0008-bm !rust tracked und untrack', () => {
  it('[AK tracked] je Gruppe „x von y online“, online mit Dauer, offline seit, ohne lastSeen nur „offline“', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin', 120);
    offlinePlayer(env, '100006', 'Frieda', null);
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 100005 Raid');
    await cmd(env, '!rust track 100006 Raid');
    const r = await cmd(env, '!rust tracked');
    expect(r).toContain('Tracker „Raid“: 1 von 3 online');
    expect(r).toMatch(/\d+\. Anna – online seit 1 h 30 min/);
    expect(r).toMatch(/\d+\. Erwin – offline seit 2 h 0 min/);
    const frieda = r.split('\n').find((l) => l.includes('Frieda'))!;
    expect(frieda).toMatch(/Frieda – offline$/);
  });

  it('[AK tracked] mehrere Gruppen getrennt', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    await cmd(env, '!rust track 2 Raid');
    const r = await cmd(env, '!rust tracked');
    expect(r).toContain('Tracker „Allgemein“: 1 von 1 online');
    expect(r).toContain('Tracker „Raid“: 1 von 1 online');
  });

  it('[AK tracked] ohne Tracker: „keine Spieler getrackt“', async () => {
    const env = await boot();
    await ready(env);
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK untrack] per Nummer aus tracked: „nicht mehr getrackt: <name>“', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    await cmd(env, '!rust track 2');
    const list = await cmd(env, '!rust tracked');
    const nr = /(\d+)\. Bernd/.exec(list)![1];
    expect(await cmd(env, `!rust untrack ${nr}`)).toContain('nicht mehr getrackt: Bernd');
    const after = await cmd(env, '!rust tracked');
    expect(after).not.toContain('Bernd');
    expect(after).toContain('Anna');
  });

  it('[AK untrack] per BM-ID und per Name', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    await cmd(env, '!rust track 2');
    expect(await cmd(env, '!rust untrack 1001')).toContain('nicht mehr getrackt: Anna');
    expect(await cmd(env, '!rust untrack bernd')).toContain('nicht mehr getrackt: Bernd');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK untrack] unbekannt: „nicht gefunden“', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    expect(await cmd(env, '!rust untrack Niemand')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust untrack 9')).toContain('nicht gefunden');
  });

  it('[AK untrack Gruppe] „<Gruppe> alle“ entfernt die ganze Gruppe, andere bleiben', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 2 Raid');
    await cmd(env, '!rust track 4');
    expect(await cmd(env, '!rust untrack Raid alle')).toContain('Gruppe Raid entfernt (2 Spieler)');
    const r = await cmd(env, '!rust tracked');
    expect(r).not.toContain('Raid');
    expect(r).toContain('Cleo');
  });
});

describe('RCP-0008-bm Meldungen im Events-Kanal', () => {
  it('[AK Login/Logout] getrackter Spieler: Login mit Name und Gruppe, Logout mit Sitzungsdauer', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 100005 Raid');
    expect(events(env)).toBe('');

    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '100005', 'Erwin', 0)]);
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toContain('Login: Erwin (Raid)'));

    env.time.t += 40 * MIN;
    env.bm.setPlayers(env.bm.world().players.filter((p) => p.id !== '100005'));
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toContain('Logout: Erwin (Raid) nach 40 min'));
    // lastSeen gesetzt: tracked zeigt „offline seit“
    expect(await cmd(env, '!rust tracked')).toMatch(/Erwin – offline seit/);
  });

  it('[AK nur getrackte] nicht getrackte Spieler lösen weder Login, Logout noch Namenswechsel aus', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += MIN;
    env.bm.setPlayers([
      pl(env, '1001', 'AnnaNeu', 91),
      pl(env, '1003', 'Cleo', null),
      pl(env, '1004', 'Anton', 11),
      pl(env, '1009', 'Neuling', 0),
    ]);
    await env.app.bmPoll();
    env.time.t += MIN;
    env.bm.setPlayers([pl(env, '1003', 'Cleo', null)]);
    await env.app.bmPoll();
    await settle();
    expect(env.chat.to(EV)).toEqual([]);
  });

  it('[AK Namenswechsel] getrackter Spieler: Meldung mit altem und neuem Namen, Tracking bleibt (BM-ID)', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    env.time.t += MIN;
    env.bm.setPlayers([
      pl(env, '1001', 'Anna2', 91),
      pl(env, '1002', 'Bernd', 31),
      pl(env, '1003', 'Cleo', null),
      pl(env, '1004', 'Anton', 11),
    ]);
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toContain('Namenswechsel: Anna → Anna2 (Raid)'));
    expect(events(env)).not.toContain('Login');
    const r = await cmd(env, '!rust tracked');
    expect(r).toContain('Anna2');
    expect(r).toContain('1 von 1 online');
  });

  it('[AK Namenswechsel] wird auch beim ersten Abruf nach einem Neustart gemeldet, Login dagegen nicht', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    await env.app.stop();

    const env2 = await boot({ file: env.file, t: env.time.t + 5 * MIN });
    env2.bm.searchResults = [{ id: BMID, name: BMNAME, players: 1, maxPlayers: 200 }];
    env2.bm.setPlayers([pl(env2, '1001', 'Anna2', 95)]);
    await env2.app.bmPoll();
    await vi.waitFor(() => expect(events(env2)).toContain('Namenswechsel: Anna → Anna2 (Allgemein)'));
    expect(events(env2)).not.toContain('Login');
  });

  it('[AK kein Login beim ersten Abruf] Neustart mit schon online befindlichem getrackten Spieler: keine Meldung', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    await cmd(env, '!rust track 2');
    await env.app.stop();

    const env2 = await boot({ file: env.file, t: env.time.t + 5 * MIN });
    env2.bm.searchResults = [{ id: BMID, name: BMNAME, players: 2, maxPlayers: 200 }];
    env2.bm.setPlayers([pl(env2, '1001', 'Anna', 95), pl(env2, '1002', 'Bernd', 35)]);
    await env2.app.bmPoll();
    await settle();
    expect(env2.chat.to(EV)).toEqual([]);
    // danach funktioniert der Vergleich: Logout wird gemeldet
    env2.time.t += MIN;
    env2.bm.setPlayers([pl(env2, '1002', 'Bernd', 36)]);
    await env2.app.bmPoll();
    await vi.waitFor(() => expect(events(env2)).toContain('Logout: Anna (Allgemein)'));
  });

  it('[AK kein Login beim ersten Abruf] erster Abruf nach neuer Zuordnung von Hand meldet keine Logins', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    const other = '555';
    env.bm.world(other, 'Anderer Server');
    env.bm.setPlayers([pl(env, '1001', 'Anna', 5)], other);
    await cmd(env, `!rust bm ${other}`, ADMIN);
    await vi.waitFor(() => expect(env.bm.serverCalls).toContain(other));
    await settle();
    expect(env.chat.to(EV)).toEqual([]);
  });

  it('[AK mehrere Gruppen] ein Spieler in mehreren Gruppen: eine Meldung mit allen Gruppen', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 100005 Raid');
    await cmd(env, '!rust track 100005 Team');
    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '100005', 'Erwin', 0)]);
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toMatch(/Login: Erwin \((Raid, Team|Team, Raid)\)/));
    expect(env.chat.to(EV).filter((m) => m.includes('Login: Erwin'))).toHaveLength(1);
  });

  it('[AK ohne Kanal] ohne Events-Kanal keine Chat-Meldung, nur Log', async () => {
    const env = await boot({ noChannel: true });
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 100005');
    const before = env.chat.sent.length;
    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '100005', 'Erwin', 0)]);
    await env.app.bmPoll();
    await settle();
    expect(env.chat.sent.length).toBe(before);
    expect(bmLogs(env).join('\n')).toContain('Erwin');
  });

  it('[AK Namen neutralisiert] Name in der Login-Meldung ohne <@ und Steuerzeichen', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 100005');
    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '100005', 'Böse <@999>\u0007\nZeile', 0)]);
    await env.app.bmPoll();
    await vi.waitFor(() => expect(env.chat.to(EV).length).toBeGreaterThan(0));
    const m = events(env);
    expect(m).not.toContain('<@');
    expect(m).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
  });
});

describe('RCP-0008-bm Persistenz', () => {
  it('[AK Persistenz] Tracker-Gruppen und Spieler bleiben nach Neustart erhalten', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 100005');
    await env.app.stop();

    const env2 = await boot({ file: env.file, t: env.time.t + MIN });
    const r = await cmd(env2, '!rust tracked');
    expect(r).toContain('Raid');
    expect(r).toContain('Allgemein');
    expect(r).toContain('Anna');
    expect(r).toContain('Erwin');
  });
});

describe('RCP-0008-bm Fehlerzustände', () => {
  it('[AK Fehler UNAUTHORIZED] Bot läuft weiter, Status „Token abgelehnt“, höchstens eine Log-Zeile je Zustandswechsel', async () => {
    const env = await boot();
    await ready(env);
    const logsBefore = bmLogs(env).length;
    env.bm.fail = new BattlemetricsError('UNAUTHORIZED', 'abgelehnt');
    env.time.t += MIN;
    await env.app.bmPoll();
    env.time.t += MIN;
    await env.app.bmPoll();
    env.time.t += MIN;
    await env.app.bmPoll();
    expect(await statusLine(env)).toContain('Token abgelehnt');
    expect(bmLogs(env).length - logsBefore).toBeLessThanOrEqual(1);
    expect(await cmd(env, '!rust server')).toContain(BMNAME);
  });

  it('[AK Fehler UNAUTHORIZED] nach Erholung wieder Daten im Status', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('UNAUTHORIZED', 'abgelehnt');
    env.time.t += MIN;
    await env.app.bmPoll();
    env.bm.fail = null;
    env.time.t += 2 * MIN;
    await env.app.bmPoll();
    expect(await statusLine(env)).toContain(`${BMNAME}, 4 online`);
  });

  it('[AK Fehler RATE_LIMITED] Status „Limit erreicht“, keine Abrufe bis retryAfterMs, danach wieder', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    env.time.t += MIN;
    await env.app.bmPoll();
    const calls = env.bm.serverCalls.length;
    expect(await statusLine(env)).toContain('Limit erreicht');
    env.time.t += 2 * MIN;
    await env.app.bmPoll();
    env.time.t += 2 * MIN;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(calls);
    env.bm.fail = null;
    env.time.t += 2 * MIN; // insgesamt > 5 min seit dem Fehler
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(calls + 1);
    expect(await statusLine(env)).toContain('4 online');
  });

  it('[AK Fehler RATE_LIMITED] die Pause gilt auch für die Suche', async () => {
    const env = await boot();
    await pairing(env);
    env.bm.searchResults = [];
    env.bm.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    env.bm.searchServers = async () => {
      env.bm.searchCalls.push('x');
      throw new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    };
    await env.app.bmPoll();
    env.time.t += 11 * MIN; // Suchsperre und Pause vorbei: erneute Suche erlaubt
    await env.app.bmPoll();
    expect(env.bm.searchCalls.length).toBe(2);
    expect(await statusLine(env)).toContain('Limit erreicht');
  });

  it('[AK Fehler UNAVAILABLE] Status „nicht erreichbar“, Pause verdoppelt sich 1, 2, 4 min', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('UNAVAILABLE', 'down');
    const base = env.bm.serverCalls.length;
    env.time.t += MIN;
    await env.app.bmPoll(); // Fehler 1 → Pause 1 min
    expect(env.bm.serverCalls.length).toBe(base + 1);
    expect(await statusLine(env)).toContain('nicht erreichbar');

    env.time.t += 30 * SEC;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(base + 1);

    env.time.t += 31 * SEC;
    await env.app.bmPoll(); // Fehler 2 → Pause 2 min
    expect(env.bm.serverCalls.length).toBe(base + 2);

    env.time.t += 61 * SEC;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(base + 2);

    env.time.t += 60 * SEC;
    await env.app.bmPoll(); // Fehler 3 → Pause 4 min
    expect(env.bm.serverCalls.length).toBe(base + 3);

    env.time.t += 3 * MIN;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(base + 3);
    env.time.t += 61 * SEC;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(base + 4);
  });

  it('[AK Fehler UNAVAILABLE] Pause wächst höchstens bis 15 min', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('UNAVAILABLE', 'down');
    for (let i = 0; i < 12; i++) {
      env.time.t += 20 * MIN;
      await env.app.bmPoll();
    }
    const base = env.bm.serverCalls.length;
    env.time.t += 15 * MIN + SEC;
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBe(base + 1);
  });

  it('[AK Fehler UNAVAILABLE] höchstens eine Log-Zeile je Zustandswechsel', async () => {
    const env = await boot();
    await ready(env);
    const before = bmLogs(env).length;
    env.bm.fail = new BattlemetricsError('UNAVAILABLE', 'down');
    for (let i = 0; i < 6; i++) {
      env.time.t += 20 * MIN;
      await env.app.bmPoll();
    }
    expect(bmLogs(env).length - before).toBeLessThanOrEqual(1);
  });
});

describe('RCP-0008-bm Klarstellungen (zweiter Durchgang)', () => {
  // Punkt 1: Daten älter als 5 min
  it('[AK Stand vor, Daten > 5 min] players und tracked zeigen weiter Daten plus Zeile „Stand vor <dauer>“', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    env.time.t += 7 * MIN;
    const p = await cmd(env, '!rust players');
    expect(p).toContain('Anna');
    expect(p).toContain('Bernd');
    expect(p).toMatch(/^Stand vor 7 min/m);
    const t = await cmd(env, '!rust tracked');
    expect(t).toContain('Anna');
    expect(t).toContain('Tracker „Raid“');
    expect(t).toMatch(/^Stand vor 7 min/m);
  });

  it('[AK Stand vor, Daten > 5 min] bei frischen Daten (2 min) keine zusätzliche Zeile', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1');
    env.time.t += 2 * MIN;
    expect(await cmd(env, '!rust players')).not.toMatch(/^Stand vor/m);
    expect(await cmd(env, '!rust tracked')).not.toMatch(/^Stand vor/m);
  });

  it('[AK Meldungen nur aus erfolgreichen Abrufen] gescheiterte Abrufe erzeugen keine Login-/Logout-Meldung, Daten bleiben sichtbar', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 100005 Raid');
    env.bm.fail = new BattlemetricsError('UNAVAILABLE', 'down');
    // Welt ändert sich, aber der Abruf scheitert
    env.bm.setPlayers([pl(env, '100005', 'Erwin', 0), pl(env, '1002', 'Bernd', 30)]);
    for (let i = 0; i < 4; i++) {
      env.time.t += 20 * MIN;
      await env.app.bmPoll();
    }
    await settle();
    expect(env.chat.to(EV)).toEqual([]);
    const p = await cmd(env, '!rust players');
    expect(p).toContain('Anna');
    expect(p).toMatch(/^Stand vor 1 h 20 min/m);
    expect(await cmd(env, '!rust tracked')).toMatch(/^Stand vor 1 h 20 min/m);
  });

  // Punkt 2: Nummerierung
  it('[AK tracked Nummerierung] fortlaufend über Gruppen; Gruppen in Anlege-Reihenfolge, Spieler in Hinzufüge-Reihenfolge', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 3'); // Anton → Allgemein (Gruppe 1)
    await cmd(env, '!rust track 1 Raid'); // Anna → Raid (Gruppe 2)
    await cmd(env, '!rust track 4'); // Cleo → Allgemein
    await cmd(env, '!rust track 2 Raid'); // Bernd → Raid
    const r = await cmd(env, '!rust tracked');
    const lines = r.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(lines.map((l) => /^(\d+)\. (\S+)/.exec(l)!.slice(1, 3).join(' '))).toEqual([
      '1 Anton',
      '2 Cleo',
      '3 Anna',
      '4 Bernd',
    ]);
    expect(r.indexOf('Tracker „Allgemein“')).toBeLessThan(r.indexOf('1. Anton'));
    expect(r.indexOf('2. Cleo')).toBeLessThan(r.indexOf('Tracker „Raid“'));
    expect(r.indexOf('Tracker „Raid“')).toBeLessThan(r.indexOf('3. Anna'));
  });

  it('[AK untrack Nummer] Nummer aus der zweiten Gruppe entfernt den richtigen Spieler', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 3');
    await cmd(env, '!rust track 4');
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 2 Raid');
    // Reihenfolge: 1 Anton, 2 Cleo, 3 Anna, 4 Bernd
    expect(await cmd(env, '!rust untrack 4')).toContain('nicht mehr getrackt: Bernd');
    const r = await cmd(env, '!rust tracked');
    expect(r).not.toContain('Bernd');
    for (const n of ['Anton', 'Cleo', 'Anna']) expect(r).toContain(n);
    expect(await cmd(env, '!rust untrack 3')).toContain('nicht mehr getrackt: Anna');
    const r2 = await cmd(env, '!rust tracked');
    expect(r2).not.toContain('Anna');
    expect(r2).toContain('Anton');
    expect(r2).toContain('Cleo');
  });

  // Punkt 3: untrack aus allen Gruppen / einer Gruppe
  it('[AK untrack ohne Gruppe] entfernt den Spieler aus allen Gruppen', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 1 Team');
    expect(await cmd(env, '!rust untrack 1001')).toContain('nicht mehr getrackt: Anna');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK untrack mit Gruppe] entfernt nur aus dieser Gruppe, Antwort nennt die Gruppe', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 1 Team');
    const r = await cmd(env, '!rust untrack 1001 Raid');
    expect(r).toContain('nicht mehr getrackt: Anna');
    expect(r).toContain('Raid');
    expect(r).not.toContain('Team');
    const t = await cmd(env, '!rust tracked');
    expect(t).toContain('Tracker „Team“: 1 von 1 online');
    expect(t).not.toContain('Raid');
    expect(t).toContain('Anna');
  });

  // Punkt 4: Dauer bei sessionStart null
  it('[AK Logout-Dauer, Beginn unbekannt] zählt ab dem ersten Sehen', async () => {
    const env = await boot();
    await ready(env); // Cleo (sessionStart null) erstmals bei T0 gesehen
    await cmd(env, '!rust track 4 Raid');
    env.time.t += 25 * MIN;
    env.bm.setPlayers(env.bm.world().players.filter((p) => p.id !== '1003'));
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toContain('Logout: Cleo (Raid) nach 25 min'));
  });

  it('[AK Sortierung, Beginn unbekannt] sessionStart null sortiert nach Zeit seit dem ersten Sehen (auch ganz oben)', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += 100 * MIN;
    env.bm.setPlayers([
      pl(env, '1001', 'Anna', 60),
      pl(env, '1002', 'Bernd', 20),
      pl(env, '1003', 'Cleo', null),
      pl(env, '1004', 'Anton', 80),
    ]);
    await env.app.bmPoll();
    const r = await cmd(env, '!rust players');
    const lines = r.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(lines.map((l) => l.split(' ')[1])).toEqual(['Cleo', 'Anton', 'Anna', 'Bernd']);
    expect(lines[0]).toMatch(/^1\. Cleo – mind\. 1 h 40 min/);
  });

  // Punkt 5: Log-Zeile ohne Events-Kanal
  it('[AK Log ohne Events-Kanal] Zeile „bm: <Meldungstext> (kein Events-Kanal)“', async () => {
    const env = await boot({ noChannel: true });
    await ready(env);
    offlinePlayer(env, '100005', 'Erwin');
    await cmd(env, '!rust track 100005');
    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '100005', 'Erwin', 0)]);
    await env.app.bmPoll();
    await settle();
    expect(env.logs.join('\n')).toContain('bm: Login: Erwin (Allgemein) (kein Events-Kanal)');
  });

  // Punkt 6: track <id> bei Fehlern von player()
  it('[AK track ID NOT_FOUND] „nicht gefunden“', async () => {
    const env = await boot();
    await ready(env);
    env.bm.player = async () => {
      throw new BattlemetricsError('NOT_FOUND', 'weg');
    };
    const r = await cmd(env, '!rust track 100005');
    expect(r).toContain('nicht gefunden');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it.each([
    ['UNAVAILABLE', 'nicht erreichbar'],
    ['UNAUTHORIZED', 'Token abgelehnt'],
    ['RATE_LIMITED', 'Limit erreicht'],
  ] as const)('[AK track ID anderer Fehler] player() %s → Grund „%s“, nichts getrackt', async (code, reason) => {
    const env = await boot();
    await ready(env);
    env.bm.player = async () => {
      throw new BattlemetricsError(code, 'fehler', 60_000);
    };
    const r = await cmd(env, '!rust track 100005');
    expect(r).toContain(reason);
    expect(r).not.toContain('nicht gefunden');
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  // Punkt 7: Tracker unabhängig vom Server
  it('[AK Tracker serverunabhängig] nach !rust server use gelten dieselben Tracker gegen den BM-Server des neuen aktiven Servers', async () => {
    const env = await boot();
    await pairing(env, [SRV1, SRV2]);
    env.bm.searchResults = [{ id: BMID, name: BMNAME, players: 2, maxPlayers: 200 }];
    env.bm.setPlayers([pl(env, '1001', 'Anna', 90), pl(env, '1002', 'Bernd', 30)]);
    await env.app.bmPoll();
    await cmd(env, '!rust track 1 Raid');

    const other = '555';
    env.bm.world(other, 'Zweiter BM');
    env.bm.setPlayers([pl(env, '1002', 'Bernd', 10)], other); // Anna dort offline
    await cmd(env, '!rust server use 2', ADMIN);
    await settle();
    await cmd(env, `!rust bm ${other}`, ADMIN);
    await vi.waitFor(() => expect(env.bm.serverCalls).toContain(other));
    await settle();

    const t = await cmd(env, '!rust tracked');
    expect(t).toContain('Tracker „Raid“: 0 von 1 online');
    expect(t).toContain('Anna');
    expect(events(env)).not.toContain('Login');

    // Anna loggt auf dem zweiten BM-Server ein → Meldung
    env.time.t += MIN;
    env.bm.setPlayers([pl(env, '1002', 'Bernd', 11), pl(env, '1001', 'Anna', 0)], other);
    await env.app.bmPoll();
    await vi.waitFor(() => expect(events(env)).toContain('Login: Anna (Raid)'));
    expect(await cmd(env, '!rust tracked')).toContain('Tracker „Raid“: 1 von 1 online');

    // zurück auf Server 1: derselbe Tracker
    await cmd(env, '!rust server use 1', ADMIN);
    await settle();
    env.time.t += MIN;
    await env.app.bmPoll();
    const back = await cmd(env, '!rust tracked');
    expect(back).toContain('Tracker „Raid“');
    expect(back).toContain('Anna');
  });

  it('[AK unlink lässt Tracker unberührt] nach !rust unlink bleiben Tracker bestehen (auch nach Neustart)', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 Raid');
    await cmd(env, '!rust track 2');
    await cmd(env, '!rust unlink', BOB);
    const r = await cmd(env, '!rust tracked');
    expect(r).toContain('Tracker „Raid“');
    expect(r).toContain('Anna');
    expect(r).toContain('Bernd');
    await env.app.stop();
    const env2 = await boot({ file: env.file, t: env.time.t + MIN });
    const r2 = await cmd(env2, '!rust tracked');
    expect(r2).toContain('Anna');
    expect(r2).toContain('Bernd');
  });
});

describe('RCP-0008-bm Review-Befunde', () => {
  // Befund 1: RATE_LIMITED gilt auch für Befehle
  it('[AK RATE_LIMITED Befehle] während der Pause keine Anfrage durch !rust track <BM-ID> und !rust bm <id>', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    env.time.t += MIN;
    await env.app.bmPoll();
    env.time.t += MIN;
    const players = env.bm.playerCalls.length;
    const servers = env.bm.serverCalls.length;
    const searches = env.bm.searchCalls.length;
    offlinePlayer(env, '100005', 'Erwin');
    env.bm.world('555', 'Anderer Server');

    const t = await cmd(env, '!rust track 100005');
    expect(t).toContain('Battlemetrics: Limit erreicht');
    expect(env.bm.playerCalls.length).toBe(players);
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');

    const b = await cmd(env, '!rust bm 555', ADMIN);
    expect(b).toContain('Battlemetrics: Limit erreicht');
    expect(env.bm.serverCalls.length).toBe(servers);
    expect(env.bm.searchCalls.length).toBe(searches);
  });

  it('[AK RATE_LIMITED Befehle] eine manuelle Zuordnung hebt die Pause nicht auf', async () => {
    const env = await boot();
    await ready(env);
    env.bm.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    env.time.t += MIN;
    await env.app.bmPoll();
    const servers = env.bm.serverCalls.length;
    env.time.t += MIN;
    await cmd(env, `!rust bm ${BMID}`, ADMIN);
    env.bm.fail = null;
    await env.app.bmPoll();
    await settle();
    expect(env.bm.serverCalls.length).toBe(servers);
    expect(await statusLine(env)).toContain('Limit erreicht');
    env.time.t += 4 * MIN; // Pause (5 min ab dem Fehler) vorbei
    await env.app.bmPoll();
    expect(env.bm.serverCalls.length).toBeGreaterThan(servers);
  });

  // Befund 2: Neustart mit Logout in der Downtime
  it('[AK Neustart Logout in Downtime] „offline seit“ zählt höchstens ab dem letzten Online-Abruf vor dem Stopp, keine Meldung', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1'); // Anna
    for (let i = 0; i < 2; i++) {
      env.time.t += 10 * MIN;
      env.bm.setPlayers(env.bm.world().players.map((p) => ({ ...p })));
      await env.app.bmPoll();
    }
    await settle();
    await env.app.stop();

    const env2 = await boot({ file: env.file, t: env.time.t + 30 * MIN });
    env2.bm.searchResults = [{ id: BMID, name: BMNAME, players: 3, maxPlayers: 200 }];
    env2.bm.setPlayers([pl(env2, '1002', 'Bernd', 80), pl(env2, '1003', 'Cleo', 50), pl(env2, '1004', 'Anton', 40)]);
    offlinePlayer(env2, '1001', 'Anna', 200); // älterer Logout (lastSeen) darf nicht verwendet werden
    await env2.app.bmPoll();
    await settle();
    const r = await cmd(env2, '!rust tracked');
    const m = /Anna – offline seit (?:(\d+) h )?(\d+) min/.exec(r);
    expect(m).not.toBeNull();
    const minutes = Number(m![1] ?? 0) * 60 + Number(m![2]);
    expect(minutes).toBeLessThanOrEqual(30);
    expect(env2.chat.to(EV)).toEqual([]);
  });

  // Befund 3: Zahlen als Listennummer
  it('[AK Listennummer] Nummer außerhalb der Liste: „nicht gefunden“, kein player()-Aufruf', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '41', 'Zufall');
    expect(await cmd(env, '!rust track 41')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust track 5')).toContain('nicht gefunden');
    expect(await cmd(env, '!rust track 99999')).toContain('nicht gefunden');
    expect(env.bm.playerCalls).toEqual([]);
    expect(await cmd(env, '!rust tracked')).toContain('keine Spieler getrackt');
  });

  it('[AK Listennummer] noch keine Liste (nach Neustart vor dem ersten Abruf): „nicht gefunden“, kein player()-Aufruf', async () => {
    const env = await boot();
    await ready(env);
    await env.app.stop();
    const env2 = await boot({ file: env.file, t: env.time.t + MIN });
    offlinePlayer(env2, '2', 'Zwei');
    expect(await cmd(env2, '!rust track 2')).toContain('nicht gefunden');
    expect(env2.bm.playerCalls).toEqual([]);
  });

  it('[AK Listennummer] ab 100000 gilt die Zahl als BM-ID', async () => {
    const env = await boot();
    await ready(env);
    offlinePlayer(env, '100000', 'Grenze');
    const r = await cmd(env, '!rust track 100000');
    expect(env.bm.playerCalls).toContain('100000');
    expect(r).toContain('getrackt');
    expect(r).toContain('Grenze');
  });

  // Befund 4: Anführungszeichen
  it('[AK Anführungszeichen] track "Name mit Leerzeichen" Gruppe', async () => {
    const env = await boot();
    await ready(env);
    env.time.t += MIN;
    env.bm.setPlayers([...env.bm.world().players, pl(env, '1007', 'Max Mustermann', 5)]);
    await env.app.bmPoll();
    await settle();
    const r = await cmd(env, '!rust track "Max Mustermann" Gruppe');
    expect(r).toContain('getrackt');
    expect(r).toContain('Max Mustermann');
    expect(r).toContain('Gruppe');
    const t = await cmd(env, '!rust tracked');
    expect(t).toContain('Tracker „Gruppe“');
    expect(t).toContain('Max Mustermann');
  });

  it('[AK Anführungszeichen] untrack "Raid Team" alle entfernt die Gruppe', async () => {
    const env = await boot();
    await ready(env);
    await cmd(env, '!rust track 1 "Raid Team"');
    await cmd(env, '!rust track 2 "Raid Team"');
    await cmd(env, '!rust track 4');
    expect(await cmd(env, '!rust tracked')).toContain('Tracker „Raid Team“');
    expect(await cmd(env, '!rust untrack "Raid Team" alle')).toContain('Gruppe Raid Team entfernt (2 Spieler)');
    const t = await cmd(env, '!rust tracked');
    expect(t).not.toContain('Raid Team');
    expect(t).toContain('Cleo');
  });
});
