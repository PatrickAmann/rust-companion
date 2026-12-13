// RCP-0014-events: Verhaltenstests für den Events-Kanal aus den Kartenmarkern (Fake-Chat, Fake-Relay mit Antworten
// auf getInfo/getMap/getMapMarkers, steuerbare Uhr, echte SQLite; Aufbau wie rcp-0012-team).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification } from '../packages/core/src/rustplus/ports.js';
import { gridLabel } from '../packages/core/src/team.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SEC = 1000;
const T0 = Date.parse('2026-12-07T10:00:00Z'); // 11:00 in Europe/Berlin
const CH = 7;
const EV = 44;
const ALICE = 'aa:01';
const BOB = 'bb:02';
const ADMIN = 'ad:03';
const DM: Record<string, number> = { [ALICE]: 501, [BOB]: 502, [ADMIN]: 503 };
const TOKEN: Record<string, string> = { [ALICE]: 'TOKENSECRET-A', [BOB]: 'TOKENSECRET-B' };
const STEAM: Record<string, string> = { [ALICE]: '76561198000000001', [BOB]: '76561198000000002' };
const CODE: Record<string, string> = { [ALICE]: 'CODEALICEaaaaaaaaaaaaaaaa1', [BOB]: 'CODEBOBcccccccccccccccccc3' };
const EXPIRES = Date.parse('2027-01-20T12:00:00Z');
const MAPSIZE = 3750;

interface Sent {
  id: number;
  channelId: number;
  content: string;
}

class FakeChat {
  sent: Sent[] = [];
  /** wirft beim Senden in diesen Kanal */
  failSend = new Set<number>();
  channelList: { id: number; name: string; kind: 'text' | 'voice' }[] = [
    { id: CH, name: 'allgemein', kind: 'text' },
    { id: EV, name: 'rust-events', kind: 'text' },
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
  async send(channelId: number, content: string) {
    if (this.failSend.has(channelId)) throw new Error('send kaputt');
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
    // Die Karte „Events“ (RCP-0022) zählt hier nicht: dieser Test prüft die Einzelmeldungen
    return this.sent
      .filter((s) => s.channelId === channelId && !s.content.startsWith('Events\nZeigt nur, was'))
      .map((s) => s.content);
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

interface Marker {
  id?: number;
  type: string;
  x?: number;
  y?: number;
}
interface Monument {
  token: string;
  x: number;
  y: number;
}
interface Conn {
  opts: { serverId: string; token: string; playerId: string; playerToken: string };
  events: { status(s: string, reason?: string): void; broadcast(b: Record<string, unknown>): void };
  requests: Record<string, unknown>[];
  closed: number;
}

const MONUMENTS: Monument[] = [
  { token: 'oil_rig_small', x: 145, y: -328 },
  { token: 'large_oil_rig', x: 4060, y: 71 },
  { token: 'airfield_display_name', x: 1000, y: 1000 },
];

const TEAM_DEFAULT = {
  leaderSteamId: STEAM[ALICE]!,
  members: [
    {
      steamId: STEAM[ALICE]!,
      name: 'SteamAlice',
      x: 1650,
      y: 1650,
      isOnline: true,
      spawnTime: T0 / 1000 - 600,
      isAlive: true,
      deathTime: 0,
    },
  ],
};

class FakeRelay {
  conns: Conn[] = [];
  /** Marker je Relay-ID */
  markers: Record<string, Marker[]> = {};
  monuments: Monument[] = MONUMENTS;
  mapSize = MAPSIZE;
  failMap = false;
  failInfo = false;
  failMarkers = false;
  /** hält getMapMarkers von relay-1 bis zum Auflösen zurück */
  holdMarkers: Promise<void> | null = null;
  /** hält das erste getInfo jeder ab dieser Nummer geöffneten Verbindung zurück */
  holdHandshake: { fromConn: number; promise: Promise<void> } | null = null;
  count(key: string) {
    return this.conns.flatMap((c) => c.requests).filter((r) => key in r).length;
  }
  connect(opts: Conn['opts'], events: Conn['events']) {
    const c: Conn = { opts, events, requests: [], closed: 0 };
    this.conns.push(c);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body: Record<string, unknown>) => {
        c.requests.push(body);
        if ('getInfo' in body) {
          const h = this.holdHandshake;
          if (h && this.conns.indexOf(c) >= h.fromConn && c.requests.filter((r) => 'getInfo' in r).length === 1)
            await h.promise;
          if (this.failInfo) throw new RustPlusError('UNAVAILABLE', 'info kaputt');
          return {
            seq: 1,
            info: {
              name: 'RustForNoobs',
              map: 'Procedural Map',
              mapSize: this.mapSize,
              wipeTime: T0 / 1000 - 86400,
              players: 12,
              maxPlayers: 100,
              queuedPlayers: 0,
              seed: 1,
              salt: 2,
            },
          };
        }
        if ('getMap' in body) {
          if (this.failMap) throw new RustPlusError('UNAVAILABLE', 'map kaputt');
          return { seq: 4, map: { width: this.mapSize, height: this.mapSize, monuments: this.monuments } };
        }
        if ('getMapMarkers' in body) {
          if (this.holdMarkers && opts.serverId === 'relay-1') await this.holdMarkers;
          if (this.failMarkers) throw new RustPlusError('UNAVAILABLE', 'marker kaputt');
          return { seq: 5, mapMarkers: { markers: structuredClone(this.markers[opts.serverId] ?? []) } };
        }
        if ('getTime' in body)
          return { seq: 2, time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 6, sunset: 18, time: 12 } };
        if ('getTeamInfo' in body) return { seq: 3, teamInfo: structuredClone(TEAM_DEFAULT) };
        if ('getTeamChat' in body) return { seq: 6, teamChat: { messages: [] } };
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
const srvFor = (fp: string, s: typeof SRV1) => ({
  type: 'server',
  ...s,
  playerToken: fp === BOB ? `${s.playerToken}0` : s.playerToken,
});

type EvApp = ReturnType<typeof createApp> & { eventsTick(): Promise<void> };
interface BootOpts {
  noEventsChannel?: boolean;
  logs?: string[];
}
async function boot(o: BootOpts = {}) {
  const time = { t: T0 };
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0014-')), 'rc.sqlite');
  const chat = new FakeChat();
  if (o.noEventsChannel) chat.channelList = chat.channelList.filter((c) => c.id !== EV);
  const push = new FakePush();
  const relay = new FakeRelay();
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
  } as never) as EvApp;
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

/** Alice und Bob gekoppelt, Server gepaart und verbunden. Kein eventsTick. */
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

/** gepaart und erster Stand mit `initial` übernommen (ohne Meldung). */
async function baseline(env: Env, initial: Marker[] = [], servers = [SRV1]) {
  env.relay.markers['relay-1'] = initial;
  await pairing(env, servers);
  await env.app.eventsTick();
  await settle();
  expect(env.chat.to(EV)).toEqual([]);
}

/** Uhr um `min` Minuten vor, Marker setzen, ein Tick. */
async function step(env: Env, markers: Marker[], min = 5, relayId = 'relay-1') {
  env.time.t += min * 60 * SEC;
  env.relay.markers[relayId] = markers;
  await env.app.eventsTick();
  await settle();
}
const ev = (env: Env) => env.chat.to(EV);

const CARGO = (id = 1, x = 1650, y = 1650): Marker => ({ id, type: 'CargoShip', x, y });
const HELI = (id = 2, x = 1650, y = 1650): Marker => ({ id, type: 'PatrolHelicopter', x, y });
const CH47 = (id = 3, x = 1650, y = 1650): Marker => ({ id, type: 'CH47', x, y });
const CRATE = (id = 4, x = 1650, y = 1650): Marker => ({ id, type: 'Crate', x, y });
const EXPL = (id = 5, x = 1650, y = 1650): Marker => ({ id, type: 'Explosion', x, y });
const g = (x: number, y: number, size = MAPSIZE) => gridLabel(x, y, size)!;

describe('RCP-0014-events Ereignisse', () => {
  it('[AK Cargo] Cargo Ship erscheint: Uhrzeit und Planquadrat, im Kanal events', async () => {
    const env = await boot();
    await baseline(env);
    expect(env.app.channelFor('events')).toBe(EV);
    await step(env, [CARGO(1, 1650, 1650)], 5);
    expect(ev(env)).toEqual([`11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`]);
    expect(g(1650, 1650)).toBe('L14');
  });

  it('[AK Cargo] Cargo Ship verlässt die Karte', async () => {
    const env = await boot();
    await baseline(env, [CARGO()]);
    await step(env, [], 10);
    expect(ev(env)).toEqual(['11:10 Cargo Ship hat die Karte verlassen']);
  });

  it('[AK Cargo] unverändertes Cargo Ship in Folgeticks wird nicht erneut gemeldet', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CARGO(1, 1000, 1000)], 1);
    await step(env, [CARGO(1, 1100, 1100)], 1);
    await step(env, [CARGO(1, 1200, 1200)], 1);
    expect(ev(env)).toHaveLength(1);
  });

  it('[AK Heli] Patrol Helicopter erscheint', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [HELI(2, 1650, 1650)], 5);
    expect(ev(env)).toEqual([`11:05 Patrol Helicopter ist erschienen (${g(1650, 1650)})`]);
  });

  it('[AK Heli] Heli fehlt ohne Explosion: hat die Karte verlassen', async () => {
    const env = await boot();
    await baseline(env, [HELI()]);
    await step(env, [], 5);
    expect(ev(env)).toEqual(['11:05 Patrol Helicopter hat die Karte verlassen']);
  });

  it('[AK Heli] Heli fehlt, neue Explosion 400 m entfernt: abgeschossen, Position der Explosion', async () => {
    const env = await boot();
    await baseline(env, [HELI(2, 1650, 1650)]);
    await step(env, [EXPL(9, 1650, 1250)], 5);
    expect(ev(env)).toEqual([`11:05 Patrol Helicopter wurde abgeschossen (${g(1650, 1250)})`]);
    expect(g(1650, 1250)).not.toBe(g(1650, 1650));
  });

  it('[AK Heli] Explosion genau 500 m entfernt zählt noch als Abschuss', async () => {
    const env = await boot();
    await baseline(env, [HELI(2, 1650, 1650)]);
    await step(env, [EXPL(9, 2150, 1650)], 5);
    expect(ev(env)).toEqual([`11:05 Patrol Helicopter wurde abgeschossen (${g(2150, 1650)})`]);
  });

  it('[AK Heli] neue Explosion 600 m entfernt: Heli hat die Karte verlassen', async () => {
    const env = await boot();
    await baseline(env, [HELI(2, 1650, 1650)]);
    await step(env, [EXPL(9, 1650, 2250)], 5);
    expect(ev(env)).toEqual(['11:05 Patrol Helicopter hat die Karte verlassen']);
  });

  it('[AK Heli] Explosion schon im vorigen Stand (alt): Heli hat die Karte verlassen', async () => {
    const env = await boot();
    await baseline(env, [HELI(2, 1650, 1650), EXPL(9, 1650, 1700)]);
    await step(env, [EXPL(9, 1650, 1700)], 5);
    expect(ev(env)).toEqual(['11:05 Patrol Helicopter hat die Karte verlassen']);
  });

  it('[AK Heli] Abstand zählt von der letzten gesehenen Position des Helis', async () => {
    const env = await boot();
    await baseline(env, [HELI(2, 500, 500)]);
    await step(env, [HELI(2, 1650, 1650)], 1);
    await step(env, [EXPL(9, 1650, 1900)], 1);
    expect(ev(env)).toEqual([`11:02 Patrol Helicopter wurde abgeschossen (${g(1650, 1900)})`]);
  });

  it('[AK Chinook] Chinook erscheint', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CH47(3, 1650, 1650)], 5);
    expect(ev(env)).toEqual([`11:05 Chinook ist erschienen (${g(1650, 1650)})`]);
  });

  it('[AK Oil Rig] Kiste an der Large Oil Rig (auf See)', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CRATE(4, 4070, 80)], 5);
    expect(ev(env)).toEqual(['11:05 Verschlossene Kiste an der Large Oil Rig (auf See)']);
  });

  it('[AK Oil Rig] Kiste an der Small Oil Rig (auf See)', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CRATE(4, 150, -320)], 5);
    expect(ev(env)).toEqual(['11:05 Verschlossene Kiste an der Small Oil Rig (auf See)']);
  });

  it('[AK Oil Rig] Kiste genau 200 m vom Monument zählt, 250 m nicht', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CRATE(4, 4260, 71), CRATE(5, 4060, 321)], 5);
    expect(ev(env)).toEqual(['11:05 Verschlossene Kiste an der Large Oil Rig (auf See)']);
  });

  it('[AK Oil Rig] Kiste anderswo (auch am Monument ohne Oil Rig): keine Meldung', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CRATE(4, 1650, 1650), CRATE(5, 1000, 1000)], 5);
    expect(ev(env)).toEqual([]);
  });

  it('[AK Oil Rig] Kiste im ersten Stand wird nicht gemeldet; neue Kiste einmal, nicht erneut', async () => {
    const env = await boot();
    await baseline(env, [CRATE(4, 4070, 80)]);
    await step(env, [CRATE(4, 4070, 80)], 5);
    expect(ev(env)).toEqual([]);
    await step(env, [CRATE(4, 4070, 80), CRATE(6, 150, -320)], 5);
    expect(ev(env)).toEqual(['11:10 Verschlossene Kiste an der Small Oil Rig (auf See)']);
    await step(env, [CRATE(4, 4070, 80), CRATE(6, 150, -320)], 5);
    expect(ev(env)).toHaveLength(1);
  });

  it('[Schnittstelle Typen] Explosion allein wird nicht gemeldet', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [EXPL(9, 1650, 1650)], 5);
    expect(ev(env)).toEqual([]);
  });

  it('[Schnittstelle Meldungen] mehrere Ereignisse: eine Nachricht, eine Zeile je Ereignis, feste Reihenfolge', async () => {
    const env = await boot();
    await baseline(env, [CARGO(1), HELI(2, 1650, 1650)]);
    await step(env, [CRATE(20, 4070, 80), CH47(8), CARGO(7), CARGO(3), EXPL(9, 1650, 1700), HELI(10)], 5);
    expect(env.chat.to(EV)).toHaveLength(1);
    expect(ev(env)[0]!.split('\n')).toEqual([
      `11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`,
      `11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`,
      '11:05 Cargo Ship hat die Karte verlassen',
      `11:05 Patrol Helicopter ist erschienen (${g(1650, 1650)})`,
      `11:05 Patrol Helicopter wurde abgeschossen (${g(1650, 1700)})`,
      `11:05 Chinook ist erschienen (${g(1650, 1650)})`,
      '11:05 Verschlossene Kiste an der Large Oil Rig (auf See)',
    ]);
  });

  it('[Schnittstelle Meldungen] innerhalb eines Typs nach id sortiert', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CARGO(9, 150, 150), CARGO(3, 1650, 1650)], 5);
    expect(ev(env)[0]!.split('\n')).toEqual([
      `11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`,
      `11:05 Cargo Ship ist erschienen (${g(150, 150)})`,
    ]);
  });

  it('[Schnittstelle Planquadrat] außerhalb des Rasters: „(auf See)“', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CARGO(1, -50, 1650), CH47(3, 1650, 3800)], 5);
    expect(ev(env)[0]!.split('\n')).toEqual([
      '11:05 Cargo Ship ist erschienen (auf See)',
      '11:05 Chinook ist erschienen (auf See)',
    ]);
  });

  it('[Schnittstelle Planquadrat] mapSize aus getInfo bestimmt das Raster', async () => {
    const env = await boot();
    env.relay.mapSize = 4500;
    await baseline(env);
    await step(env, [CARGO(1, 1650, 1650)], 5);
    expect(ev(env)).toEqual([`11:05 Cargo Ship ist erschienen (${g(1650, 1650, 4500)})`]);
    expect(g(1650, 1650, 4500)).not.toBe(g(1650, 1650, 3750));
  });

  it('[Schnittstelle Uhrzeit] HH:MM ist now() in der Zeitzone der App', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [CARGO()], 75); // 12:15
    expect(ev(env)[0]).toMatch(/^12:15 /);
  });

  it('[Schnittstelle Felder] fehlende Felder gelten als 0', async () => {
    const env = await boot();
    await baseline(env);
    await step(env, [{ type: 'CargoShip' }, { type: 'CH47', x: 1650 }], 5);
    expect(ev(env)[0]!.split('\n')).toEqual([
      `11:05 Cargo Ship ist erschienen (${g(0, 0)})`,
      `11:05 Chinook ist erschienen (${g(1650, 0)})`,
    ]);
  });

  it('[Schnittstelle Typen] andere Markertypen werden nicht gemeldet', async () => {
    const env = await boot();
    await baseline(env);
    await step(
      env,
      [
        { id: 50, type: 'VendingMachine', x: 100, y: 100 },
        { id: 51, type: 'Player', x: 1, y: 1 },
      ],
      5,
    );
    expect(ev(env)).toEqual([]);
  });
});

describe('RCP-0014-events Stand und Verbindung', () => {
  it('[AK Erster Stand] nach Start keine Meldung, auch nicht bei vorhandenen Events', async () => {
    const env = await boot();
    await baseline(env, [CARGO(), HELI(), CH47(), CRATE(4, 4070, 80)]);
    await step(env, [CARGO(), HELI(), CH47(), CRATE(4, 4070, 80)], 5);
    expect(ev(env)).toEqual([]);
  });

  it('[AK Abfrage] jeder Tick fragt die Marker ab; getMap nur einmal je Verbindung', async () => {
    const env = await boot();
    await baseline(env);
    expect(env.relay.count('getMap')).toBe(1);
    expect(env.relay.count('getMapMarkers')).toBe(1);
    await step(env, [], 1);
    await step(env, [], 1);
    expect(env.relay.count('getMap')).toBe(1);
    expect(env.relay.count('getMapMarkers')).toBe(3);
  });

  it('[AK Erster Stand] nach neuer Verbindung: neuer Stand ohne Meldung, mapSize/Monumente neu geholt', async () => {
    const env = await boot();
    await baseline(env, [CARGO(1)]);
    env.relay.mapSize = 4500;
    const before = env.relay.conns.length;
    env.relay.open()[0]!.events.status('closed', 'wipe');
    await vi.waitFor(() => expect(env.relay.conns.length).toBeGreaterThan(before), { timeout: 12000 });
    await settle();
    await step(env, [HELI(2)], 1);
    expect(ev(env)).toEqual([]);
    expect(env.relay.count('getMap')).toBe(2);
    await step(env, [HELI(2), CARGO(1, 1650, 1650)], 1);
    expect(ev(env)).toEqual([`11:02 Cargo Ship ist erschienen (${g(1650, 1650, 4500)})`]);
  }, 20000);

  it('[AK Erster Stand] nach Serverwechsel: Stand des neuen Servers ohne Meldung, danach Ereignisse dort', async () => {
    const env = await boot();
    env.relay.markers['relay-2'] = [CH47(30)];
    await baseline(env, [CARGO(1)], [SRV1, SRV2]);
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    env.time.t += 60 * SEC;
    await env.app.eventsTick();
    await settle();
    expect(ev(env)).toEqual([]);
    await step(env, [CH47(30), HELI(31)], 1, 'relay-2');
    expect(ev(env)).toEqual([`11:02 Patrol Helicopter ist erschienen (${g(1650, 1650)})`]);
  });

  it('[Schnittstelle Tick] ohne aktiven Server tut ein Tick nichts', async () => {
    const env = await boot();
    await env.app.eventsTick();
    await settle();
    expect(env.relay.conns).toHaveLength(0);
    expect(ev(env)).toEqual([]);
  });

  it('[Schnittstelle Tick] ohne Verbindung keine Abfrage und keine Meldung', async () => {
    const env = await boot();
    await baseline(env, [CARGO()]);
    const before = env.relay.count('getMapMarkers');
    env.relay.open()[0]!.events.status('closed', 'offline');
    await settle();
    env.relay.markers['relay-1'] = [];
    await env.app.eventsTick();
    await settle();
    expect(env.relay.count('getMapMarkers')).toBe(before);
    expect(ev(env)).toEqual([]);
  });

  it('[Schnittstelle Tick] getMap wirft: Abbruch mit Log events, nächster Tick versucht neu, dann erster Stand ohne Meldung', async () => {
    const logs: string[] = [];
    const env = await boot({ logs });
    env.relay.markers['relay-1'] = [CARGO()];
    await pairing(env);
    env.relay.failMap = true;
    await env.app.eventsTick().catch(() => {});
    await settle();
    expect(logs.some((l) => l.includes('events'))).toBe(true);
    expect(env.relay.count('getMapMarkers')).toBe(0);
    expect(ev(env)).toEqual([]);
    env.relay.failMap = false;
    await step(env, [CARGO()], 1);
    expect(ev(env)).toEqual([]);
    await step(env, [CARGO(), CH47()], 1);
    expect(ev(env)).toEqual([`11:02 Chinook ist erschienen (${g(1650, 1650)})`]);
  });

  it('[Schnittstelle Tick] getInfo wirft: Abbruch mit Log events, keine Markerabfrage', async () => {
    const logs: string[] = [];
    const env = await boot({ logs });
    env.relay.markers['relay-1'] = [];
    await pairing(env);
    env.relay.failInfo = true;
    await env.app.eventsTick().catch(() => {});
    await settle();
    expect(logs.some((l) => l.includes('events'))).toBe(true);
    expect(env.relay.count('getMapMarkers')).toBe(0);
  });

  it('[Schnittstelle Tick] getMapMarkers wirft: keine Meldung, Stand bleibt, danach wird gemeldet', async () => {
    const env = await boot();
    await baseline(env, []);
    env.relay.failMarkers = true;
    env.relay.markers['relay-1'] = [CARGO()];
    await env.app.eventsTick().catch(() => {});
    await settle();
    expect(ev(env)).toEqual([]);
    env.relay.failMarkers = false;
    await step(env, [CARGO()], 5);
    expect(ev(env)).toEqual([`11:05 Cargo Ship ist erschienen (${g(1650, 1650)})`]);
  });

  it('[Klarstellung getMapMarkers] Abfragefehler: Log events „Abfrage fehlgeschlagen“, getMap/getInfo nicht erneut, danach normal', async () => {
    const logs: string[] = [];
    const env = await boot({ logs });
    await baseline(env, []);
    const infos = env.relay.count('getInfo');
    env.relay.failMarkers = true;
    await env.app.eventsTick().catch(() => {});
    await settle();
    expect(logs.some((l) => l.includes('events') && l.includes('Abfrage fehlgeschlagen'))).toBe(true);
    env.relay.failMarkers = false;
    await step(env, [], 1);
    expect(env.relay.count('getMap')).toBe(1);
    expect(env.relay.count('getInfo')).toBe(infos);
    await step(env, [CARGO()], 1);
    expect(ev(env)).toEqual([`11:02 Cargo Ship ist erschienen (${g(1650, 1650)})`]);
  });

  it('[Klarstellung Serverwechsel] Wechsel während eines laufenden Ticks: keine Meldung, nächster Tick auf relay-2 übernimmt nur', async () => {
    const env = await boot();
    env.relay.markers['relay-2'] = [CH47(30)];
    await baseline(env, [], [SRV1, SRV2]);
    let release!: () => void;
    env.relay.holdMarkers = new Promise<void>((r) => (release = r));
    env.relay.markers['relay-1'] = [CARGO(1)];
    const pending = env.app.eventsTick().catch(() => {});
    await settle();
    useServer(env, 2);
    await vi.waitFor(() => expect(env.relay.open().some((c) => c.opts.serverId === 'relay-2')).toBe(true));
    await settle();
    env.relay.holdMarkers = null;
    release();
    await pending;
    await settle();
    expect(ev(env)).toEqual([]);
    await step(env, [CH47(30)], 1, 'relay-2');
    expect(ev(env)).toEqual([]);
    await step(env, [CH47(30), HELI(31)], 1, 'relay-2');
    expect(ev(env)).toEqual([`11:02 Patrol Helicopter ist erschienen (${g(1650, 1650)})`]);
  });

  it('[Klarstellung neue Verbindung] Tick, solange die neue Verbindung ihr erstes getInfo noch nicht beantwortet hat: nur Stand', async () => {
    const env = await boot();
    await baseline(env, [CARGO(1)]);
    let release!: () => void;
    env.relay.holdHandshake = { fromConn: env.relay.conns.length, promise: new Promise<void>((r) => (release = r)) };
    const before = env.relay.conns.length;
    env.relay.open()[0]!.events.status('closed', 'wipe');
    await vi.waitFor(() => expect(env.relay.conns.length).toBeGreaterThan(before), { timeout: 12000 });
    await settle();
    env.relay.markers['relay-1'] = [HELI(2)]; // anderer Bestand als vor dem Abbruch
    env.time.t += 60 * SEC;
    await env.app.eventsTick().catch(() => {});
    await settle();
    expect(ev(env)).toEqual([]);
    release();
    await settle();
    await step(env, [HELI(2)], 1);
    expect(ev(env)).toEqual([]);
    await step(env, [HELI(2), CH47(3)], 1);
    expect(ev(env)).toHaveLength(1);
    expect(ev(env)[0]).toMatch(/Chinook ist erschienen/);
  }, 20000);
});

describe('RCP-0014-events Kanal', () => {
  it('[Schnittstelle Kanal] ohne Kanal events keine Meldung; der Stand wird trotzdem übernommen', async () => {
    const env = await boot({ noEventsChannel: true });
    await baseline(env, []);
    await step(env, [CARGO(1), CH47(3)], 5);
    expect(env.chat.sent.filter((s) => s.content.includes('Cargo'))).toEqual([]);
    env.chat.channelList.push({ id: EV, name: 'rust-events', kind: 'text' });
    await step(env, [CARGO(1), CH47(3)], 5);
    expect(ev(env)).toEqual([]);
    await step(env, [CH47(3)], 5);
    expect(ev(env)).toEqual(['11:15 Cargo Ship hat die Karte verlassen']);
  });

  it('[Schnittstelle Kanal] Sendefehler wird protokolliert (events), der Stand gilt trotzdem als übernommen', async () => {
    const logs: string[] = [];
    const env = await boot({ logs });
    await baseline(env, []);
    env.chat.failSend.add(EV);
    await step(env, [CARGO()], 5);
    expect(logs.some((l) => l.includes('events') && l.includes('Senden fehlgeschlagen'))).toBe(true);
    env.chat.failSend.clear();
    await step(env, [CARGO()], 5);
    expect(ev(env)).toEqual([]);
    await step(env, [], 5);
    expect(ev(env)).toEqual(['11:15 Cargo Ship hat die Karte verlassen']);
  });
});
