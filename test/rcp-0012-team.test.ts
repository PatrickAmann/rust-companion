// RCP-0012-team: Verhaltenstests für Team-Karte und Teamereignisse (Fake-Chat, Fake-Relay mit getTeamInfo und
// teamChanged-Broadcast, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0011-info).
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
import { gridLabel } from '../packages/core/src/team.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const INFO = 40;
const INFO2 = 41;
const TEAM = 43;

const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');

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
    { id: TEAM, name: 'rust-team', kind: 'text' },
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
    this.sent.push({ id, channelId, content, ...(extra ? { extra } : {}) });
    return id;
  }
  async edit(messageId: number, content: string, extra?: Extra) {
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

const CARL = '76561198000000099';
const MAPSIZE = 3750;
const INFO_DEFAULT = {
  name: 'RustForNoobs',
  map: 'Procedural Map',
  mapSize: MAPSIZE,
  wipeTime: Date.parse('2026-12-03T17:30:00Z') / 1000,
  players: 12,
  maxPlayers: 100,
  queuedPlayers: 3,
  seed: 12345,
  salt: 99,
};
const TIME_DEFAULT = { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 };

interface TMember {
  steamId: string;
  name: string;
  x: number;
  y: number;
  isOnline: boolean;
  spawnTime: number;
  isAlive: boolean;
  deathTime: number;
}
interface Team {
  leaderSteamId: string;
  members: TMember[];
}
const member = (steamId: string, name: string, o: Partial<TMember> = {}): TMember => ({
  steamId,
  name,
  x: 1650,
  y: 1650,
  isOnline: true,
  spawnTime: T0 / 1000 - 600,
  isAlive: true,
  deathTime: 0,
  ...o,
});
const baseTeam = (): Team => ({
  leaderSteamId: STEAM[ALICE]!,
  members: [member(STEAM[ALICE]!, 'SteamAlice'), member(STEAM[BOB]!, 'SteamBob'), member(CARL, 'Carl')],
});

class FakeRelay {
  conns: Conn[] = [];
  /** Team je Relay-ID; ohne Eintrag `team` */
  teams: Record<string, Team> = {};
  team: Team = baseTeam();
  autoConnect = true;
  failInfo = false;
  mapSize = MAPSIZE;
  /** Relay-IDs, die sich nicht verbinden */
  noConnect = new Set<string>();
  /** hält getTeamInfo von relay-1 bis zum Auflösen zurück */
  hold: Promise<void> | null = null;
  count(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r).length;
  }
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect && !this.noConnect.has(opts.serverId)) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) {
          if (this.failInfo && c.requests.filter((r) => 'getInfo' in r).length > 1)
            throw new RustPlusError('UNAVAILABLE', 'info kaputt');
          return { seq: 1, info: { ...INFO_DEFAULT, mapSize: this.mapSize } };
        }
        if ('getTime' in body) return { seq: 2, time: TIME_DEFAULT };
        if ('getTeamInfo' in body && opts.serverId === 'relay-1' && this.hold) await this.hold;
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: structuredClone(this.teams[opts.serverId] ?? this.team) };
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
  /** Broadcast `teamChanged` über die offene Verbindung des aktiven Servers */
  teamChanged(team: Team) {
    const c = this.open().at(-1)!;
    c.events.broadcast({ teamChanged: { playerId: '111', teamInfo: structuredClone(team) } });
  }
}

const SRV1 = { id: 'relay-1', name: 'RustForNoobs', playerId: '111', playerToken: '-222' };
const SRV2 = { id: 'relay-2', name: 'Zweiter Server', playerId: '111', playerToken: '-333' };
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

type TeamApp = ReturnType<typeof createApp> & { teamTick(): Promise<void> };
interface BootOpts {
  file?: string;
  t?: number;
  caps?: string[];
  noInfoChannel?: boolean;
  noTeamChannel?: boolean;
  noAutoConnect?: boolean;
  failInfo?: boolean;
  logs?: string[];
  deleted?: number[];
  team?: Team;
}
async function boot(o: BootOpts = {}) {
  const time = { t: o.t ?? T0 };
  const file = o.file ?? path.join(mkdtempSync(path.join(tmpdir(), 'rc-0012-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.caps) {
    const caps = new Set(o.caps);
    chat.capabilities = () => caps;
  }
  for (const id of o.deleted ?? []) chat.deleted.add(id);
  if (o.noInfoChannel) chat.channelList = chat.channelList.filter((c) => c.id !== INFO);
  if (o.noTeamChannel) chat.channelList = chat.channelList.filter((c) => c.id !== TEAM);
  const push = new FakePush();
  const relay = new FakeRelay();
  if (o.team) relay.team = o.team;
  if (o.noAutoConnect) relay.autoConnect = false;
  if (o.failInfo) relay.failInfo = true;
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
  } as never) as TeamApp;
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

/** Alice und Bob gekoppelt (Carl nicht), Server gepaart, verbunden, Baseline übernommen. */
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
  await env.app.teamTick();
  await settle();
}

const tick = async (env: Env) => {
  await env.app.teamTick();
  await settle();
};
/** neuer Teamstand: per Broadcast, Uhr um `min` Minuten vor */
async function change(env: Env, team: Team, min = 30) {
  env.time.t += min * 60 * SEC;
  env.relay.team = team;
  env.relay.teamChanged(team);
  await settle();
}
const events = (env: Env) => env.chat.msgs(TEAM).map((m) => m.content);
const teamCards = (env: Env) =>
  env.chat.sent
    .filter((m) => m.channelId === INFO)
    .filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Team') || m.content.startsWith('Team'));
/** aktueller Stand der Teamkarte: bearbeitete Fassung, sonst gesendete */
const latestCard = (env: Env): Sent | Edit => {
  const first = teamCards(env)[0]!;
  const e = env.chat.edits.filter((x) => x.messageId === first.id).at(-1);
  return e ?? first;
};
const CARDS = ['cards'];

const withMembers = (fn: (t: Team) => void): Team => {
  const t = baseTeam();
  fn(t);
  return t;
};
const find = (t: Team, id: string) => t.members.find((m) => m.steamId === id)!;
const setBob = (o: Partial<TMember>) => withMembers((t) => Object.assign(find(t, STEAM[BOB]!), o));
const setCarl = (o: Partial<TMember>) => withMembers((t) => Object.assign(find(t, CARL), o));
const asCard = (s: Sent | Edit) => {
  const cards = s.extra?.cards;
  expect(cards).toHaveLength(1);
  return cards![0]!;
};
const fieldsOf = (c: Card) => Object.fromEntries((c.fields ?? []).map((f) => [f.name, f.value]));
const waitCard = (env: Env) => vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
const teamState = (file: string) => {
  const db = openDb(file);
  const row = db.select().from(rustState).where(eq(rustState.key, 'teamMessage')).get();
  db.$client.close();
  return row ? (JSON.parse(row.value) as Record<string, unknown>) : undefined;
};

describe('RCP-0012-team gridLabel', () => {
  it('[Schnittstelle gridLabel] Beispiel mapSize 3750, x 1650, y 1650 → L14', () => {
    expect(gridLabel(1650, 1650, 3750)).toBe('L14');
  });
  it('[Schnittstelle gridLabel] Ränder: links unten, rechts oben, links oben, rechts unten', () => {
    expect(gridLabel(0, 0, 3750)).toBe('A25');
    expect(gridLabel(0, 3749.9, 3750)).toBe('A0');
    expect(gridLabel(3749.9, 3749.9, 3750)).toBe('Y0');
    expect(gridLabel(3749.9, 0, 3750)).toBe('Y25');
  });
  it('[Schnittstelle gridLabel] Zellgrenzen: 149.9 noch A, 150 schon B', () => {
    expect(gridLabel(149.9, 1650, 3750)).toBe('A14');
    expect(gridLabel(150, 1650, 3750)).toBe('B14');
  });
  it('[Schnittstelle gridLabel] außerhalb von [0, mapSize) oder n < 1: undefined', () => {
    expect(gridLabel(3750, 100, 3750)).toBeUndefined();
    expect(gridLabel(100, 3750, 3750)).toBeUndefined();
    expect(gridLabel(-1, 100, 3750)).toBeUndefined();
    expect(gridLabel(100, -1, 3750)).toBeUndefined();
    expect(gridLabel(10, 10, 100)).toBeUndefined();
  });
  it('[Schnittstelle gridLabel] Spalten über Z: AA, AB', () => {
    expect(gridLabel(3800, 4499, 4500)).toBe('Z0');
    expect(gridLabel(3900, 4499, 4500)).toBe('AA0');
    expect(gridLabel(4051, 4499, 4500)).toBe('AB0');
  });
});

describe('RCP-0012-team Karte', () => {
  it('[AK Karte] mit Karten: Titel, Felder je Mitglied (Leader, lebt, gekoppelt), Footer, Ton info', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const msg = teamCards(env)[0]!;
    const card = asCard(msg);
    expect(card.title).toBe('Team: 3 von 3 online');
    expect(card.fields?.map((f) => f.name)).toEqual(['SteamAlice (Leader)', 'SteamBob', 'Carl']);
    expect(fieldsOf(card)).toEqual({
      'SteamAlice (Leader)': 'online · lebt · gekoppelt',
      SteamBob: 'online · lebt · gekoppelt',
      Carl: 'online · lebt · nicht gekoppelt',
    });
    expect(card.footer).toBe('Aktualisiert 11:00');
    expect(card.tone).toBe('info');
    expect(env.chat.msgs(INFO)).toHaveLength(2); // Server-Karte und Team-Karte
  });

  it('[AK Karte] ohne Karten: Text mit Titel, „<Name>: <Wert>“, Fußzeile', async () => {
    const env = await boot();
    await pairing(env);
    await waitCard(env);
    const msg = teamCards(env)[0]!;
    expect(msg.extra?.cards).toBeUndefined();
    expect(msg.content.split('\n')).toEqual([
      'Team: 3 von 3 online',
      'SteamAlice (Leader): online · lebt · gekoppelt',
      'SteamBob: online · lebt · gekoppelt',
      'Carl: online · lebt · nicht gekoppelt',
      'Aktualisiert 11:00',
    ]);
  });

  it('[AK Karte] „seit“ nach gesehenem Wechsel, offline/tot; Titel zählt online', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    await change(env, setBob({ isOnline: false }), 20); // 11:20
    await change(
      env,
      withMembers((t) => {
        Object.assign(find(t, STEAM[BOB]!), { isOnline: false });
        Object.assign(find(t, CARL), { isOnline: false, isAlive: false, deathTime: T0 / 1000 + 1500 });
      }),
      5,
    );
    const card = asCard(latestCard(env));
    expect(card.title).toBe('Team: 1 von 3 online');
    expect(fieldsOf(card)).toMatchObject({
      SteamBob: 'offline seit 11:20 · lebt · gekoppelt',
      Carl: 'offline seit 11:25 · tot · nicht gekoppelt',
    });
  });

  it('[AK Karte] Wechsel auf online wird gesehen: „online seit HH:MM“', async () => {
    const env = await boot({ caps: CARDS, team: setCarl({ isOnline: false }) });
    await pairing(env);
    await waitCard(env);
    expect(fieldsOf(asCard(latestCard(env)))['Carl']).toBe('offline · lebt · nicht gekoppelt');
    await change(env, baseTeam(), 30);
    const card = asCard(latestCard(env));
    expect(fieldsOf(card)['Carl']).toBe('online seit 11:30 · lebt · nicht gekoppelt');
    expect(card.footer).toBe('Aktualisiert 11:30');
  });

  it('[AK Karte] gesehener Wechsel auf offline: „offline seit HH:MM“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    await change(env, setBob({ isOnline: false }), 20);
    expect(fieldsOf(asCard(latestCard(env)))['SteamBob']).toBe('offline seit 11:20 · lebt · gekoppelt');
  });

  it('[AK Karte] Leader-Wechsel: „(Leader)“ wandert zum neuen Leader', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    await change(env, { ...baseTeam(), leaderSteamId: STEAM[BOB]! }, 5);
    expect(asCard(latestCard(env)).fields?.map((f) => f.name)).toEqual(['SteamAlice', 'SteamBob (Leader)', 'Carl']);
  });

  it('[AK Karte] gekoppelt = aktive Kopplung mit dieser SteamID; nach dem Entkoppeln nicht mehr', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    // RCP-0057: Entkoppeln über die Einrichtung (früher `!rust unlink`)
    const bob = env.app.setup.accounts().find((a) => a.steamId === STEAM[BOB]);
    expect((await env.app.setup.unlink(bob!.id)).code).toBe('unlinked');
    await settle();
    env.time.t += 60 * SEC;
    await tick(env);
    expect(fieldsOf(asCard(latestCard(env)))['SteamBob']).toBe('online · lebt · nicht gekoppelt');
  });

  it('[AK Karte] fehlende Standardwerte (isOnline/isAlive fehlen): offline und tot, x/y/Zeiten fehlen = 0', async () => {
    const team = baseTeam();
    const carl = find(team, CARL) as unknown as Record<string, unknown>;
    for (const k of ['isOnline', 'isAlive', 'x', 'y', 'spawnTime', 'deathTime']) delete carl[k];
    const env = await boot({ caps: CARDS, team });
    await pairing(env);
    await waitCard(env);
    const card = asCard(latestCard(env));
    expect(card.title).toBe('Team: 2 von 3 online');
    expect(fieldsOf(card)['Carl']).toBe('offline · tot · nicht gekoppelt');
    expect(events(env)).toEqual([]);
  });

  it('[AK Karte] fehlende leaderSteamId (0): kein Leader markiert', async () => {
    const team = baseTeam();
    delete (team as unknown as Record<string, unknown>)['leaderSteamId'];
    const env = await boot({ caps: CARDS, team });
    await pairing(env);
    await waitCard(env);
    expect(asCard(latestCard(env)).fields?.map((f) => f.name)).toEqual(['SteamAlice', 'SteamBob', 'Carl']);
  });

  it('[AK Karte] Namen werden neutralisiert (<@ entschärft) in Karte, Text und Ereignissen', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const t = baseTeam();
    t.members.push(member('76561198000000077', '<@bb:02>'));
    await change(env, t, 2);
    const names = asCard(latestCard(env)).fields!.map((f) => f.name);
    expect(names).toContain('<​@bb:02>');
    expect(names.join('')).not.toContain('<@');
    expect(events(env)).toEqual(['11:02 <​@bb:02> ist dem Team beigetreten']);
  });

  it('[Schnittstelle rust_state] teamMessage = { channelId, messageId, relayId, cards }', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const st = teamState(env.file)!;
    expect(st).toMatchObject({ channelId: INFO, messageId: teamCards(env)[0]!.id, relayId: 'relay-1' });
    expect(st).toHaveProperty('cards');
  });
});

describe('RCP-0012-team Aktualisierung', () => {
  it('[AK Bearbeiten] Änderung per Broadcast: dieselbe Nachricht wird bearbeitet, ohne eigene getTeamInfo-Anfrage', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const first = teamCards(env)[0]!;
    const reqs = env.relay.count('getTeamInfo');
    await change(env, setBob({ isOnline: false }));
    expect(env.relay.count('getTeamInfo')).toBe(reqs);
    expect(teamCards(env)).toHaveLength(1);
    expect(env.chat.edits.at(-1)!.messageId).toBe(first.id);
    expect(asCard(env.chat.edits.at(-1)!).title).toBe('Team: 2 von 3 online');
  });

  it('[AK Bearbeiten] Tick holt getTeamInfo und bearbeitet bei Änderung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const reqs = env.relay.count('getTeamInfo');
    env.relay.team = setCarl({ name: 'Carlos' });
    env.time.t += 15 * SEC;
    await tick(env);
    expect(env.relay.count('getTeamInfo')).toBe(reqs + 1);
    expect(teamCards(env)).toHaveLength(1);
    expect(asCard(latestCard(env)).fields!.map((f) => f.name)).toContain('Carlos');
  });

  it('[AK Bearbeiten] ohne Änderung keine Bearbeitung vor 5 min, danach eine mit neuer Fußzeile', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const edits = env.chat.edits.length;
    env.time.t += 4 * 60 * SEC;
    await tick(env);
    expect(env.chat.edits.length).toBe(edits);
    env.time.t += 61 * SEC;
    await tick(env);
    expect(env.chat.edits.length).toBe(edits + 1);
    expect(asCard(env.chat.edits.at(-1)!).footer).toBe('Aktualisiert 11:05');
  });

  it('[AK Bearbeiten] reine Positionsänderung: keine Ereignismeldung und keine Bearbeitung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const edits = env.chat.edits.length;
    await change(env, setBob({ x: 500, y: 500 }), 1);
    expect(events(env)).toEqual([]);
    expect(env.chat.edits.length).toBe(edits);
  });

  it('[AK Neustart] nach Neustart wird die gemerkte Nachricht bearbeitet, keine neue gesendet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const first = teamCards(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, t: T0 + 10 * 60 * SEC });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    await tick(env2);
    expect(env2.chat.sent).toEqual([]);
    const teamEdits = env2.chat.edits.filter((e) => e.extra?.cards?.[0]?.title?.startsWith('Team'));
    expect(teamEdits.length).toBeGreaterThanOrEqual(1);
    expect(teamEdits.every((e) => e.messageId === first.id)).toBe(true);
    expect(events(env2)).toEqual([]);
  });

  it('[AK Neustart] gemerkte Nachricht fehlt: neue Nachricht, danach wird diese bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const first = teamCards(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, t: T0 + 10 * 60 * SEC, deleted: [first.id] });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    const fresh = teamCards(env2);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.id).not.toBe(first.id);
    const edits = env2.chat.edits.length;
    await change(env2, setBob({ isOnline: false }));
    expect(teamCards(env2)).toHaveLength(1);
    expect(env2.chat.edits.length).toBe(edits + 1);
    expect(env2.chat.edits.at(-1)!.messageId).toBe(fresh[0]!.id);
    expect(teamState(env2.file)).toMatchObject({ messageId: fresh[0]!.id });
  });

  it('[AK gelöschte Nachricht] Bearbeiten wirft im Betrieb: neue Nachricht, wird gemerkt', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const first = teamCards(env)[0]!;
    env.chat.deleted.add(first.id);
    await change(env, setBob({ isOnline: false }));
    const all = teamCards(env);
    expect(all).toHaveLength(2);
    expect(all[1]!.id).not.toBe(first.id);
    expect(asCard(all[1]!).title).toBe('Team: 2 von 3 online');
    expect(teamState(env.file)).toMatchObject({ messageId: all[1]!.id });
  });

  it('[AK Kanalwechsel] neuer Kanal für info: Karte erscheint dort neu', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    env.chat.say('!rust setup info', ADMIN, false, INFO2);
    await settle();
    env.time.t += 15 * SEC;
    await tick(env);
    expect(env.chat.msgs(INFO2).some((m) => m.extra?.cards?.[0]?.title === 'Team: 3 von 3 online')).toBe(true);
    expect(teamState(env.file)).toMatchObject({ channelId: INFO2 });
  });

  it('[AK Ohne Kanal] ohne Kanal info keine Karte, Ereignisse laufen trotzdem', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    await change(env, setBob({ isOnline: false }), 10);
    expect(env.chat.msgs(INFO)).toEqual([]);
    expect(env.chat.sent.filter((m) => m.extra?.cards?.[0]?.title?.startsWith('Team'))).toEqual([]);
    expect(events(env)).toEqual(['11:10 SteamBob ist offline']);
  });
});

describe('RCP-0012-team ohne Verbindung und Serverwechsel', () => {
  it('[AK ohne Verbindung] Karte: letzter Stand, Feld Rust+ mit Grund, Footer „Letzter Stand“, Ton warning', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    env.time.t += 10 * 60 * SEC;
    await tick(env);
    const card = asCard(latestCard(env));
    expect(teamCards(env)).toHaveLength(1);
    expect(card.title).toBe('Team: 3 von 3 online');
    expect(card.footer).toBe('Letzter Stand 11:00');
    expect(card.tone).toBe('warning');
    expect(fieldsOf(card)['Rust+']).toContain('server offline');
    expect(fieldsOf(card)['SteamBob']).toBe('online · lebt · gekoppelt');
  });

  it('[AK ohne Verbindung] Textmodus: Zeile „Rust+: …“ und zuletzt „Letzter Stand“', async () => {
    const env = await boot();
    await pairing(env);
    await waitCard(env);
    env.relay.open()[0]!.events.status('closed', 'server offline');
    await settle();
    await tick(env);
    const lines = latestCard(env).content.split('\n');
    expect(lines[0]).toBe('Team: 3 von 3 online');
    expect(lines.some((l) => l.startsWith('Rust+: ') && l.includes('server offline'))).toBe(true);
    expect(lines.at(-1)).toBe('Letzter Stand 11:00');
  });

  it('[AK ohne Verbindung] nach Neustart ohne Verbindung und ohne Stand: „Letzter Stand: keiner“, Titel „Team“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, noAutoConnect: true, t: T0 + 10 * 60 * SEC });
    await settle();
    await env2.app.teamTick().catch(() => {});
    await settle();
    const last = (env2.chat.edits.at(-1) ?? env2.chat.sent.at(-1))!;
    const card = asCard(last);
    expect(card.title).toBe('Team');
    expect(card.footer).toBe('Letzter Stand: keiner');
    expect(card.tone).toBe('warning');
  });

  it('[AK Erster Stand] Serverwechsel: Karte zeigt den neuen Server, keine Ereignisse aus dem Unterschied', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.teams['relay-2'] = {
      leaderSteamId: STEAM[BOB]!,
      members: [member(STEAM[BOB]!, 'SteamBob', { isOnline: false }), member('76561198000000077', 'Dora')],
    };
    await pairing(env, [SRV1, SRV2]);
    await waitCard(env);
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    await tick(env);
    expect(events(env)).toEqual([]);
    const card = asCard(latestCard(env));
    expect(card.title).toBe('Team: 1 von 2 online');
    expect(card.fields!.map((f) => f.name)).toEqual(['SteamBob (Leader)', 'Dora']);
    expect(teamState(env.file)).toMatchObject({ relayId: 'relay-2' });
  });
});

describe('RCP-0012-team Ereignisse', () => {
  it('[AK Erster Stand] nach Start keine Meldung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await tick(env);
    expect(events(env)).toEqual([]);
  });

  it('[AK Erster Stand] Änderung während der Bot nicht lief wird nach Neustart nicht nachgemeldet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, team: setBob({ isOnline: false }) });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(events(env2)).toEqual([]);
  });

  it('[AK online] „HH:MM <Name> ist online“, eine Textnachricht ohne Karte', async () => {
    const env = await boot({ caps: CARDS, team: setCarl({ isOnline: false }) });
    await pairing(env);
    await change(env, baseTeam());
    const ev = env.chat.msgs(TEAM);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.extra?.cards).toBeUndefined();
    expect(ev[0]!.content).toBe('11:30 Carl ist online');
  });

  it('[AK offline] mit Sitzungsdauer, wenn der Wechsel auf online gesehen wurde', async () => {
    const env = await boot({ caps: CARDS, team: setCarl({ isOnline: false }) });
    await pairing(env);
    await change(env, baseTeam(), 10);
    await change(env, setCarl({ isOnline: false }), 35);
    expect(events(env)).toEqual(['11:10 Carl ist online', '11:45 Carl ist offline (war 35 min online)']);
  });

  it('[AK offline] ohne bekannten Beginn ohne Dauer', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ isOnline: false }), 20);
    expect(events(env)).toEqual(['11:20 SteamBob ist offline']);
  });

  it('[AK Tod] „ist gestorben (<Planquadrat>)“ mit Position aus dem neuen Stand', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ isAlive: false, deathTime: T0 / 1000 + 900, x: 2500, y: 1200 }), 15);
    expect(events(env)).toEqual(['11:15 SteamBob ist gestorben (Q17)']);
  });

  it('[AK Tod] x und y beide 0: Position aus dem vorigen Stand', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ x: 500, y: 500 }), 1);
    await change(env, setBob({ isAlive: false, deathTime: T0 / 1000 + 900, x: 0, y: 0 }), 4);
    expect(events(env)).toEqual(['11:05 SteamBob ist gestorben (D21)']);
  });

  it('[AK Tod] Position fehlt (x/y nicht gesetzt): Position aus dem vorigen Stand', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const dead = setBob({ isAlive: false, deathTime: T0 / 1000 + 900 });
    const b = find(dead, STEAM[BOB]!) as unknown as Record<string, unknown>;
    delete b['x'];
    delete b['y'];
    await change(env, dead, 5);
    expect(events(env)).toEqual(['11:05 SteamBob ist gestorben (L14)']);
  });

  it('[AK Tod] Position außerhalb der Karte: „(Position unbekannt)“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ isAlive: false, deathTime: T0 / 1000 + 900, x: 9000, y: 9000 }), 5);
    expect(events(env)).toEqual(['11:05 SteamBob ist gestorben (Position unbekannt)']);
  });

  it('[AK Tod] getInfo schlägt fehl (mapSize unbekannt): „(Position unbekannt)“', async () => {
    const env = await boot({ caps: CARDS, failInfo: true });
    await pairing(env);
    await change(env, setBob({ isAlive: false, deathTime: T0 / 1000 + 900 }), 5);
    expect(events(env)).toEqual(['11:05 SteamBob ist gestorben (Position unbekannt)']);
  });

  it('[AK Tod] deathTime größer bei isAlive true (Tod und Respawn zwischen zwei Ständen): beide Zeilen, Tod zuerst, Position aus dem vorigen Stand', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ deathTime: T0 / 1000 + 600, spawnTime: T0 / 1000 + 700, x: 2500, y: 1200 }), 15);
    expect(events(env).join('\n')).toBe('11:15 SteamBob ist gestorben (L14)\n11:15 SteamBob ist respawnt');
  });

  it('[AK Tod] Tod und Respawn zwischen zwei Ständen: Position aus dem vorigen Stand, wenn x/y 0', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ deathTime: T0 / 1000 + 600, spawnTime: T0 / 1000 + 700, x: 0, y: 0 }), 15);
    expect(events(env).join('\n')).toBe('11:15 SteamBob ist gestorben (L14)\n11:15 SteamBob ist respawnt');
  });

  it('[AK Respawn] isAlive false → true: „ist respawnt“', async () => {
    const env = await boot({ caps: CARDS, team: setCarl({ isAlive: false, deathTime: T0 / 1000 - 60 }) });
    await pairing(env);
    await change(env, baseTeam(), 12);
    expect(events(env)).toEqual(['11:12 Carl ist respawnt']);
  });

  it('[AK Respawn] spawnTime größer bei isAlive true: „ist respawnt“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setCarl({ spawnTime: T0 / 1000 + 100 }), 3);
    expect(events(env)).toEqual(['11:03 Carl ist respawnt']);
  });

  it('[AK Leader] Leader-Wechsel: „<Name> ist jetzt Teamleader“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, { ...baseTeam(), leaderSteamId: STEAM[BOB]! }, 5);
    expect(events(env)).toEqual(['11:05 SteamBob ist jetzt Teamleader']);
  });

  it('[AK Beitritt] „ist dem Team beigetreten“, keine weiteren Zeilen für das neue Mitglied', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members.push(member('76561198000000077', 'Dora'));
    await change(env, t, 7);
    expect(events(env)).toEqual(['11:07 Dora ist dem Team beigetreten']);
  });

  it('[AK Austritt] „hat das Team verlassen“ mit Namen aus dem alten Stand', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members = t.members.filter((m) => m.steamId !== CARL);
    await change(env, t, 9);
    expect(events(env)).toEqual(['11:09 Carl hat das Team verlassen']);
  });

  it('[AK Namenswechsel] „<alt> heißt jetzt <neu>“', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setCarl({ name: 'Carlos' }), 3);
    expect(events(env)).toEqual(['11:03 Carl heißt jetzt Carlos']);
  });

  it('[AK Ereignisse] mehrere in einem Stand: eine Nachricht, Reihenfolge Beitritt, Austritt, Mitglieder, Leader', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members = t.members.filter((m) => m.steamId !== CARL);
    t.members.push(member('76561198000000077', 'Dora'));
    Object.assign(find(t, STEAM[ALICE]!), { name: 'Alicia' });
    Object.assign(find(t, STEAM[BOB]!), { isAlive: false, deathTime: T0 / 1000 + 900, x: 2500, y: 1200 });
    t.leaderSteamId = STEAM[BOB]!;
    await change(env, t);
    expect(env.chat.msgs(TEAM)).toHaveLength(1);
    expect(env.chat.msgs(TEAM)[0]!.content.split('\n')).toEqual([
      '11:30 Dora ist dem Team beigetreten',
      '11:30 Carl hat das Team verlassen',
      '11:30 SteamAlice heißt jetzt Alicia',
      '11:30 SteamBob ist gestorben (Q17)',
      '11:30 SteamBob ist jetzt Teamleader',
    ]);
  });

  it('[AK Ereignisse] unveränderter Stand (Broadcast wie Tick) ergibt keine Meldung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, setBob({ isOnline: false }));
    await change(env, setBob({ isOnline: false }), 1);
    await tick(env);
    expect(events(env)).toHaveLength(1);
  });

  it('[AK Ereignisse] der Tick ohne Broadcast meldet Änderungen', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    env.time.t += 15 * SEC;
    env.relay.team = setBob({ isOnline: false });
    await tick(env);
    expect(events(env)).toEqual(['11:00 SteamBob ist offline']);
  });

  it('[AK Ereignisse] Namen in Ereignissen: Zeilenumbrüche kollabiert, auf 50 Zeichen gekürzt', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members.push(member('76561198000000077', `Do\nra${'x'.repeat(80)}`));
    await change(env, t, 1);
    const line = events(env)[0]!;
    expect(line.split('\n')).toHaveLength(1);
    expect(line).toBe(`11:01 ${`Do ra${'x'.repeat(80)}`.slice(0, 50)} ist dem Team beigetreten`);
  });

  it('[AK Ohne Kanal] ohne Kanal team keine Ereignismeldungen, die Karte bleibt aktuell', async () => {
    const env = await boot({ caps: CARDS, noTeamChannel: true });
    await pairing(env);
    await waitCard(env);
    const sent = env.chat.sent.length;
    await change(env, setBob({ isOnline: false }));
    expect(env.chat.sent.length).toBe(sent);
    expect(asCard(latestCard(env)).title).toBe('Team: 2 von 3 online');
  });

  it('[Schnittstelle Senden] Fehler beim Senden wird protokolliert (team), der Stand gilt trotzdem als übernommen', async () => {
    const logs: string[] = [];
    const env = await boot({ caps: CARDS, logs });
    await pairing(env);
    const orig = env.chat.send.bind(env.chat);
    env.chat.send = async (ch: number, content: string, extra?: Extra) => {
      if (ch === TEAM) throw new Error('senden kaputt');
      return orig(ch, content, extra);
    };
    await change(env, setBob({ isOnline: false }));
    expect(logs.some((l) => l.includes('team'))).toBe(true);
    env.chat.send = orig;
    await tick(env);
    expect(events(env)).toEqual([]);
  });

  it('[Schnittstelle Tick] ohne aktiven Server tut der Tick nichts', async () => {
    const env = await boot({ caps: CARDS });
    await env.app.teamTick();
    await settle();
    expect(env.relay.count('getTeamInfo')).toBe(0);
    expect(env.chat.sent).toEqual([]);
  });
});

describe('RCP-0012-team Klarstellungen nach dem Review', () => {
  it('[Klarstellung Position] (0, 0) im neuen und im vorigen Stand: „(Position unbekannt)“', async () => {
    const env = await boot({ caps: CARDS, team: setBob({ x: 0, y: 0 }) });
    await pairing(env);
    await change(env, setBob({ isAlive: false, deathTime: T0 / 1000 + 900, x: 0, y: 0 }), 5);
    expect(events(env)).toEqual(['11:05 SteamBob ist gestorben (Position unbekannt)']);
  });

  it('[Klarstellung Serverwechsel] A → B (B ohne Verbindung) → A: Karte zeigt keinen Stand von A, danach keine Ereignisse', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.noConnect.add('relay-2');
    await pairing(env, [SRV1, SRV2]);
    await waitCard(env);
    useServer(env, 2);
    await settle();
    env.time.t += 15 * SEC;
    await tick(env);
    const between = asCard(latestCard(env));
    expect(between.title).toBe('Team');
    expect(between.fields?.map((f) => f.name) ?? []).not.toContain('SteamAlice (Leader)');
    env.relay.team = setBob({ isOnline: false });
    useServer(env, 1);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-1')).toBe(true));
    await settle();
    await tick(env);
    expect(events(env)).toEqual([]);
    expect(asCard(latestCard(env)).title).toBe('Team: 2 von 3 online');
  });

  it('[Klarstellung Broadcast] Broadcast aus der Zeit von Server A wird nach dem Wechsel auf B verworfen', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.teams['relay-2'] = {
      leaderSteamId: STEAM[BOB]!,
      members: [member(STEAM[BOB]!, 'SteamBob'), member('76561198000000077', 'Dora')],
    };
    await pairing(env, [SRV1, SRV2]);
    await waitCard(env);
    let release!: () => void;
    env.relay.hold = new Promise<void>((r) => (release = r));
    const pending = env.app.teamTick();
    await settle();
    env.relay.teamChanged(setBob({ isOnline: false })); // A aktiv, Verarbeitung erst nach dem Tick
    await settle();
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    env.relay.hold = null;
    release();
    await pending.catch(() => {});
    await settle();
    await tick(env);
    expect(events(env)).toEqual([]);
    expect(asCard(latestCard(env)).fields!.map((f) => f.name)).toEqual(['SteamBob (Leader)', 'Dora']);
  });

  it('[Klarstellung mapSize] nach Verbindungsabbruch und neuer Verbindung gilt die neue Kartengröße', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await waitCard(env);
    const dead = (n: number) => setBob({ isAlive: false, deathTime: T0 / 1000 + n, x: 1650, y: 1650 });
    await change(env, dead(900), 5);
    expect(events(env).at(-1)).toContain(`(${gridLabel(1650, 1650, 3750)})`);
    await change(env, setBob({ spawnTime: T0 / 1000 + 1000 }), 1);
    env.relay.mapSize = 4500;
    const before = env.relay.conns.length;
    env.relay.open()[0]!.events.status('closed', 'wipe');
    await vi.waitFor(() => expect(env.relay.conns.length).toBeGreaterThan(before), { timeout: 12000 });
    await settle();
    await tick(env);
    await change(env, dead(2000), 5);
    expect(events(env).at(-1)).toContain(`(${gridLabel(1650, 1650, 4500)})`);
    expect(gridLabel(1650, 1650, 4500)).not.toBe(gridLabel(1650, 1650, 3750));
  }, 20000);
});
