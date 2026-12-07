// RCP-0012-team: Verhaltenstests für Team-Karte und Teamereignisse (Fake-Chat, Fake-Relay mit getTeamInfo und
// teamChanged-Broadcast, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0011-info).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { ChatMessage } from '../src/chat.js';
import { openDb } from '../src/db/index.js';
import { RustPlusError } from '../src/rustplus/ports.js';
import type { PushNotification } from '../src/rustplus/ports.js';
import { gridLabel } from '../src/team.js';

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
const MAPSIZE = 3500;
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
  x: 1000,
  y: 2000,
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
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    if (this.autoConnect) queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) return { seq: 1, info: INFO_DEFAULT };
        if ('getTime' in body) return { seq: 2, time: TIME_DEFAULT };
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
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: () => {},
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
  const before = env.chat.to(DM[fp]!).length;
  env.chat.say(CODE[fp]!, fp, true);
  await vi.waitFor(() => expect(env.chat.to(DM[fp]!).length).toBeGreaterThan(before));
  await settle();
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
    .filter((m) => m.extra?.cards?.[0]?.title === 'Team' || m.content.startsWith('Team'));
/** alle Zeilen der Karte (Felder, Text) bzw. des Textes */
const cardStrings = (s: Sent | Edit): string[] => {
  const c = s.extra?.cards?.[0];
  if (!c) return s.content.split('\n');
  return [...(c.fields ?? []).map((f) => `${f.name} ${f.value}`), ...(c.text ?? '').split('\n'), c.footer ?? ''];
};
const lineOf = (s: Sent | Edit, name: string) => cardStrings(s).find((l) => l.includes(name));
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

describe('RCP-0012-team gridLabel', () => {
  it('[AK Planquadrat] Buchstabe und Zahl, z. B. K14', () => {
    expect(gridLabel(1000, 2000, MAPSIZE)).toMatch(/^[A-Z]{1,2}\d{1,2}$/);
  });
  it('[AK Planquadrat] gleiche y: gleiche Zahl; weit entfernte x: anderer Buchstabe', () => {
    const a = gridLabel(100, 2000, MAPSIZE);
    const b = gridLabel(3000, 2000, MAPSIZE);
    expect(a.replace(/^[A-Z]+/, '')).toBe(b.replace(/^[A-Z]+/, ''));
    expect(a.match(/^[A-Z]+/)![0]).not.toBe(b.match(/^[A-Z]+/)![0]);
  });
  it('[AK Planquadrat] gleiche x: gleicher Buchstabe; weit entfernte y: andere Zahl, oben (hohes y) kleiner', () => {
    const top = gridLabel(1000, 3400, MAPSIZE);
    const bottom = gridLabel(1000, 100, MAPSIZE);
    expect(top.match(/^[A-Z]+/)![0]).toBe(bottom.match(/^[A-Z]+/)![0]);
    expect(Number(top.replace(/^[A-Z]+/, ''))).toBeLessThan(Number(bottom.replace(/^[A-Z]+/, '')));
  });
});

describe('RCP-0012-team Karte', () => {
  it('[AK Karte] nach connected steht im Kanal info eine Karte „Team“ mit allen Mitgliedern', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const card = teamCards(env)[0]!;
    expect(card.extra?.cards?.[0]?.title).toBe('Team');
    for (const n of ['SteamAlice', 'SteamBob', 'Carl']) expect(lineOf(card, n)).toBeDefined();
  });

  it('[AK Karte] ohne cards-Fähigkeit dieselbe Karte als Text (beginnt mit „Team“)', async () => {
    const env = await boot();
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const card = teamCards(env)[0]!;
    expect(card.extra?.cards).toBeUndefined();
    expect(lineOf(card, 'SteamBob')).toBeDefined();
  });

  it('[AK Karte] online/offline mit „seit <Uhrzeit>“, lebt/tot', async () => {
    const team = withMembers((t) => {
      Object.assign(find(t, STEAM[BOB]!), { isOnline: false });
      Object.assign(find(t, CARL), { isAlive: false, deathTime: T0 / 1000 - 300 });
    });
    const env = await boot({ caps: CARDS, team });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const card = latestCard(env);
    const alice = lineOf(card, 'SteamAlice')!;
    const bob = lineOf(card, 'SteamBob')!;
    const carl = lineOf(card, 'Carl')!;
    expect(alice).toMatch(/online/i);
    expect(alice).not.toMatch(/offline/i);
    expect(alice).toMatch(/seit \d{2}:\d{2}/);
    expect(bob).toMatch(/offline/i);
    expect(bob).toMatch(/seit \d{2}:\d{2}/);
    expect(carl).toMatch(/tot/i);
    expect(alice).not.toMatch(/tot/i);
  });

  it('[AK Karte] Leader ist markiert (Zeilen sonst gleicher Mitglieder unterscheiden sich)', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const card = latestCard(env);
    const alice = lineOf(card, 'SteamAlice')!.split('SteamAlice').join('');
    const bob = lineOf(card, 'SteamBob')!.split('SteamBob').join('');
    expect(alice).not.toBe(bob);
  });

  it('[AK Karte] gekoppelt im Bot (Alice, Bob) unterscheidet sich von nicht gekoppelt (Carl)', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const card = latestCard(env);
    const bob = lineOf(card, 'SteamBob')!.split('SteamBob').join('');
    const carl = lineOf(card, 'Carl')!.split('Carl').join('');
    expect(carl).not.toBe(bob);
    expect(lineOf(card, 'SteamBob')).not.toMatch(/nicht gekoppelt/i);
  });

  it('[AK Aktualisierung] teamChanged-Broadcast bearbeitet dieselbe Nachricht sofort', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const first = teamCards(env)[0]!;
    await change(
      env,
      withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
    );
    expect(teamCards(env)).toHaveLength(1);
    const last = env.chat.edits.at(-1)!;
    expect(last.messageId).toBe(first.id);
    expect(lineOf(last, 'SteamBob')).toMatch(/offline/i);
  });

  it('[AK Aktualisierung] teamTick holt getTeamInfo und bearbeitet die Karte', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    env.relay.team = withMembers((t) => Object.assign(find(t, CARL), { name: 'Carlos' }));
    env.time.t += 5 * 60 * SEC;
    await tick(env);
    expect(teamCards(env)).toHaveLength(1);
    expect(lineOf(latestCard(env), 'Carlos')).toBeDefined();
  });

  it('[AK Neustart] nach Neustart wird dieselbe Nachricht bearbeitet, keine neue gesendet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const first = teamCards(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(env2.chat.sent).toEqual([]);
    expect(env2.chat.edits.length).toBeGreaterThanOrEqual(1);
    expect(env2.chat.edits.every((e) => e.messageId === first.id)).toBe(true);
  });

  it('[AK Neustart] gemerkte Nachricht fehlt: neue Nachricht, danach wird diese bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const first = teamCards(env)[0]!;
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, deleted: [first.id] });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    const fresh = teamCards(env2);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.id).not.toBe(first.id);
    await tick(env2);
    expect(teamCards(env2)).toHaveLength(1);
    expect(env2.chat.edits.at(-1)!.messageId).toBe(fresh[0]!.id);
  });

  it('[AK Kanalwechsel] gelöschte Nachricht im laufenden Betrieb: neue Nachricht, wird danach bearbeitet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const first = teamCards(env)[0]!;
    env.chat.deleted.add(first.id);
    await change(
      env,
      withMembers((t) => Object.assign(find(t, CARL), { name: 'Carlos' })),
    );
    const all = env.chat.sent.filter((m) => m.channelId === INFO && m.content.includes('Carlos'));
    expect(all.length).toBeGreaterThanOrEqual(1);
    const fresh = all.at(-1)!;
    expect(fresh.id).not.toBe(first.id);
  });

  it('[AK Kanalwechsel] neuer Kanal für info: Karte erscheint dort neu', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    env.chat.say('!rust setup info', ADMIN, false, INFO2);
    await settle();
    await tick(env);
    expect(env.chat.msgs(INFO2).some((m) => m.extra?.cards?.[0]?.title === 'Team')).toBe(true);
  });

  it('[AK Ohne Kanal] ohne Kanal info keine Karte „Team“, Ereignisse laufen trotzdem', async () => {
    const env = await boot({ caps: CARDS, noInfoChannel: true });
    await pairing(env);
    await change(
      env,
      withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
    );
    expect(env.chat.sent.filter((m) => m.extra?.cards?.[0]?.title === 'Team')).toEqual([]);
    expect(env.chat.msgs(INFO)).toEqual([]);
    expect(events(env)).toHaveLength(1);
  });
});

describe('RCP-0012-team Ereignisse', () => {
  it('[AK Erster Stand] nach Start meldet der Bot nichts im Kanal team', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await tick(env);
    expect(events(env)).toEqual([]);
  });

  it('[AK Erster Stand] nach Neustart übernimmt der Bot den Stand ohne Meldung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(
      env,
      withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
    );
    await env.app.stop();
    const env2 = await boot({ caps: CARDS, file: env.file, team: env.relay.team });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(events(env2)).toEqual([]);
  });

  it('[AK Erster Stand] nach Serverwechsel kein Ereignis aus dem Unterschied der Teams', async () => {
    const env = await boot({ caps: CARDS });
    env.relay.teams['relay-2'] = {
      leaderSteamId: STEAM[BOB]!,
      members: [member(STEAM[BOB]!, 'SteamBob', { isOnline: false }), member('76561198000000077', 'Dora')],
    };
    await pairing(env, [SRV1, SRV2]);
    env.chat.say('!rust server use 2', ADMIN, false, CH);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    await tick(env);
    expect(events(env)).toEqual([]);
  });

  it('[AK online] Mitglied geht online: Name, „online“, Uhrzeit, genau eine Textnachricht ohne Karte', async () => {
    const env = await boot({
      caps: CARDS,
      team: withMembers((t) => Object.assign(find(t, CARL), { isOnline: false })),
    });
    await pairing(env);
    await change(env, baseTeam());
    const ev = env.chat.msgs(TEAM);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.extra?.cards).toBeUndefined();
    expect(ev[0]!.content).toContain('Carl');
    expect(ev[0]!.content).toMatch(/online/i);
    expect(ev[0]!.content).not.toMatch(/offline/i);
    expect(ev[0]!.content).toContain('11:30');
  });

  it('[AK offline] offline mit Sitzungsdauer, soweit bekannt', async () => {
    const env = await boot({
      caps: CARDS,
      team: withMembers((t) => Object.assign(find(t, CARL), { isOnline: false })),
    });
    await pairing(env);
    await change(env, baseTeam(), 10); // 11:10 online
    await change(
      env,
      withMembers((t) => Object.assign(find(t, CARL), { isOnline: false })),
      35,
    ); // 11:45 offline
    const ev = events(env);
    expect(ev).toHaveLength(2);
    expect(ev[1]).toContain('Carl');
    expect(ev[1]).toMatch(/offline/i);
    expect(ev[1]).toContain('11:45');
    expect(ev[1]).toContain('35 min');
  });

  it('[AK offline] ohne bekannten Beginn trotzdem eine Meldung mit Uhrzeit', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(
      env,
      withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
      20,
    );
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('SteamBob');
    expect(ev[0]).toMatch(/offline/i);
    expect(ev[0]).toContain('11:20');
  });

  it('[AK Tod] Tod mit Planquadrat der letzten Position und Uhrzeit', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const dead = withMembers((t) =>
      Object.assign(find(t, STEAM[BOB]!), { isAlive: false, deathTime: T0 / 1000 + 900, x: 2500, y: 1200 }),
    );
    await change(env, dead, 15);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('SteamBob');
    expect(ev[0]).toContain(gridLabel(2500, 1200, MAPSIZE));
    expect(ev[0]).toContain('11:15');
  });

  it('[AK Respawn] Respawn wird gemeldet', async () => {
    const env = await boot({
      caps: CARDS,
      team: withMembers((t) => Object.assign(find(t, CARL), { isAlive: false, deathTime: T0 / 1000 - 60 })),
    });
    await pairing(env);
    await change(env, baseTeam(), 12);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('Carl');
    expect(ev[0]).toContain('11:12');
    expect(ev[0]).not.toMatch(/offline/i);
  });

  it('[AK Leader] Leader-Wechsel nennt den neuen Leader', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(env, { ...baseTeam(), leaderSteamId: STEAM[BOB]! }, 5);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('SteamBob');
    expect(ev[0]).toContain('11:05');
  });

  it('[AK Beitritt] neues Mitglied wird als Beitritt gemeldet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members.push(member('76561198000000077', 'Dora'));
    await change(env, t, 7);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('Dora');
    expect(ev[0]).toContain('11:07');
  });

  it('[AK Austritt] fehlendes Mitglied wird als Austritt gemeldet (Name aus dem alten Stand)', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = baseTeam();
    t.members = t.members.filter((m) => m.steamId !== CARL);
    await change(env, t, 9);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('Carl');
    expect(ev[0]).toContain('11:09');
  });

  it('[AK Beitritt/Austritt] Beitritt und Austritt unterscheiden sich im Text', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const joined = baseTeam();
    joined.members.push(member('76561198000000077', 'Dora'));
    await change(env, joined, 1);
    const left = baseTeam();
    await change(env, left, 1);
    const ev = events(env);
    expect(ev).toHaveLength(2);
    expect(ev[0]!.replace('Dora', '').replace(/\d{2}:\d{2}/, '')).not.toBe(
      ev[1]!.replace('Dora', '').replace(/\d{2}:\d{2}/, ''),
    );
  });

  it('[AK Namenswechsel] alter und neuer Name stehen in der Meldung', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await change(
      env,
      withMembers((t) => Object.assign(find(t, CARL), { name: 'Carlos' })),
      3,
    );
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toContain('Carl');
    expect(ev[0]).toContain('Carlos');
    expect(ev[0]).toContain('11:03');
  });

  it('[AK Ereignisse] zwei Änderungen in einem Stand ergeben zwei Meldungen, unveränderter Stand keine', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    const t = withMembers((x) => {
      Object.assign(find(x, STEAM[BOB]!), { isOnline: false });
      Object.assign(find(x, CARL), { name: 'Carlos' });
    });
    await change(env, t);
    expect(events(env)).toHaveLength(2);
    await change(env, t, 1);
    await tick(env);
    expect(events(env)).toHaveLength(2);
  });

  it('[AK Ereignisse] auch der Tick (ohne Broadcast) meldet Änderungen', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    env.time.t += 5 * 60 * SEC;
    env.relay.team = withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false }));
    await tick(env);
    const ev = events(env);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatch(/offline/i);
  });

  it('[AK Ohne Kanal] ohne Kanal team keine Ereignismeldungen, die Karte bleibt', async () => {
    const env = await boot({ caps: CARDS, noTeamChannel: true });
    await pairing(env);
    await vi.waitFor(() => expect(teamCards(env)).toHaveLength(1));
    const sentBefore = env.chat.sent.length;
    await change(
      env,
      withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
    );
    expect(env.chat.sent.length).toBe(sentBefore);
    expect(lineOf(latestCard(env), 'SteamBob')).toMatch(/offline/i);
  });

  it('[AK Nicht-Ziel] keine Nachmeldung: Änderung während Neustart wird nicht gemeldet', async () => {
    const env = await boot({ caps: CARDS });
    await pairing(env);
    await env.app.stop();
    const env2 = await boot({
      caps: CARDS,
      file: env.file,
      team: withMembers((t) => Object.assign(find(t, STEAM[BOB]!), { isOnline: false })),
    });
    await vi.waitFor(() => expect(env2.relay.open().length).toBeGreaterThan(0));
    await settle();
    await tick(env2);
    expect(events(env2)).toEqual([]);
  });
});
