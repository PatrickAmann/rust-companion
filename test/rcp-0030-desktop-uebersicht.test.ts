// RCP-0030: Live-Daten der Übersicht (Serverinfo, Uhrzeit, Team, Geräteliste) mit Fake-Relay.
import { describe, expect, it } from 'vitest';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { INFO_MS, parseInfo, parseTeam, TEAM_MS, TIME_MS } from '../apps/desktop/src/main/overview.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts } from '../packages/core/src/db/schema.js';
import {
  RustPlusError,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 3_600_000;
const CODE = 'code-aaaaaaaaaaaaaaaaaaaaaaaa';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}

class FakeRelay implements RustPlusRelay {
  requests: string[] = [];
  closeCurrent: ((why: string) => void) | undefined;
  answers: Record<string, () => Record<string, unknown>> = {
    getInfo: () => ({
      info: {
        players: 171,
        maxPlayers: 225,
        queuedPlayers: 0,
        mapSize: 3750,
        seed: 42,
        wipeTime: (T0 - 5 * DAY) / 1000,
      },
    }),
    getTime: () => ({ time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 7, sunset: 20, time: 14.37 } }),
    getTeamInfo: () => ({
      teamInfo: {
        leaderSteamId: '2',
        members: [
          { steamId: '1', name: 'Alice', x: 1800, y: 2300, isOnline: true, isAlive: true },
          { steamId: '2', name: 'Bob\n<b>x</b>', x: 0, y: 0, isOnline: false, isAlive: false },
        ],
      },
    }),
  };
  connect(
    _opts: unknown,
    events: { status(s: 'connecting' | 'connected' | 'closed', reason?: string): void },
  ): RelayConnection {
    let closed = false;
    this.closeCurrent = (why) => events.status('closed', why);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => {
        if (closed) throw new RustPlusError('UNAVAILABLE', 'geschlossen');
        const kind = Object.keys(body)[0]!;
        this.requests.push(kind);
        const answer = this.answers[kind];
        if (!answer) return {};
        return answer();
      },
      close: () => void (closed = true),
    };
  }
  count(kind: string) {
    return this.requests.filter((r) => r === kind).length;
  }
}

async function setup(pairings: [string, string][] = [['relay-1', 'Server Eins']]) {
  const time = { t: T0 };
  const now = () => time.t;
  const db = openDb(':memory:');
  const relay = new FakeRelay();
  let onPush!: (p: PushNotification) => void;
  const auth: RustPlusAuth = {
    loginUrl: () => 'https://login.example/',
    exchange: async () => ({ steamId: '76561190000000011', token: 'token', expiresAt: now() + 30 * DAY }),
    steamName: async () => 'Alice',
    history: async () => [],
  };
  const push: RustPlusPush = {
    register: async () => ({}),
    unregister: async () => {},
    listen: async (_c, _o, cb) => ((onPush = cb), { stop: async () => {} }),
  };
  const logs: string[] = [];
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    now,
    log: (a, t) => logs.push(`${a}: ${t}`),
    onChange: () => {},
  });
  const pair = (id: string, relayId: string, name: string) =>
    onPush({
      id,
      channel: 'pairing',
      title: name,
      message: '',
      body: { id: relayId, type: 'server', name, playerId: '76561190000000011', playerToken: '1' },
    });
  await core.link(async () => CODE);
  pairings.forEach(([relayId, name], i) => pair(`p${i}`, relayId, name));
  if (pairings.length) await until(() => core.state().connection.connected, 'verbunden');
  return { time, db, relay, core, logs, onPush, pair };
}

describe('RCP-0030 Antworten lesen', () => {
  it('[AK Status] Serverinfo: Zahlen, Wipe in ms; fehlende Felder sind 0; keine Antwort ist null', () => {
    expect(parseInfo({ players: 5, maxPlayers: 50, queuedPlayers: 2, mapSize: 4000, seed: 7, wipeTime: 1000 })).toEqual(
      {
        players: 5,
        maxPlayers: 50,
        queued: 2,
        mapSize: 4000,
        seed: 7,
        wipeAt: 1_000_000,
      },
    );
    expect(parseInfo({ players: '12', maxPlayers: 'x' })).toEqual({
      players: 12,
      maxPlayers: 0,
      queued: 0,
      mapSize: 0,
      seed: 0,
      wipeAt: 0,
    });
    expect(parseInfo(undefined)).toBeNull();
    expect(parseInfo('info')).toBeNull();
  });

  it('[AK Team] Leader, Planquadrat nur bei bekannter Position und Kartengröße, Namen als eine druckbare Zeile', () => {
    const raw = {
      leaderSteamId: '2',
      members: [
        { steamId: '1', name: 'Alice', x: 1800, y: 2300, isOnline: true, isAlive: true },
        { steamId: '2', name: 'Bob\n<b>x</b>', x: 0, y: 0, isOnline: false, isAlive: false },
        { steamId: '3', name: '', x: 10, y: 10, isOnline: true, isAlive: false },
      ],
    };
    const team = parseTeam(raw, 3750)!;
    // RCP-0032 ergänzt `deathAt`/`spawnAt`; hier zählen die Felder der Übersicht
    expect(team).toMatchObject([
      {
        steamId: '1',
        name: 'Alice',
        online: true,
        alive: true,
        leader: false,
        grid: expect.stringMatching(/^[A-Z]+\d+$/),
      },
      { steamId: '2', name: 'Bob <b>x</b>', online: false, alive: false, leader: true, grid: null },
      {
        steamId: '3',
        name: '3',
        online: true,
        alive: false,
        leader: false,
        grid: expect.stringMatching(/^[A-Z]+\d+$/),
      },
    ]);
    expect(parseTeam(raw, undefined)!.map((m) => m.grid)).toEqual([null, null, null]);
    expect(parseTeam({ leaderSteamId: '0', members: [{ steamId: '0', name: 'X' }] }, 3750)![0]!.leader).toBe(false);
    expect(parseTeam({}, 3750)).toEqual([]);
    expect(parseTeam(undefined, 3750)).toBeNull();
    expect(parseTeam({ members: [{ steamId: '9', name: 'x'.repeat(200) }] }, 1)![0]!.name).toHaveLength(60);
  });
});

describe('RCP-0030 Übersicht', () => {
  it('[AK Übersicht] ohne aktiven Server: Hinweis statt Daten, keine Anfrage', async () => {
    const s = await setup([]);
    expect(await s.core.overview()).toEqual({
      server: null,
      connection: { connected: false, text: 'kein Server gekoppelt' },
      at: null,
      info: null,
      time: null,
      team: null,
      devices: [],
    });
    expect(s.relay.requests).toEqual([]);
  });

  it('[AK Übersicht] verbunden: Status, Uhrzeit, Team und Geräte des aktiven Servers', async () => {
    const s = await setup();
    s.onPush({
      id: 'd1',
      channel: 'pairing',
      title: '',
      message: '',
      body: { id: 'relay-1', type: 'entity', entityId: '7', entityType: 1, entityName: 'Licht <i>Base</i>' },
    });
    s.onPush({
      id: 'd2',
      channel: 'pairing',
      title: '',
      message: '',
      body: { id: 'relay-9', type: 'entity', entityId: '8', entityType: 2, entityName: 'fremder Server' },
    });
    const o = await s.core.overview();
    expect(o).toMatchObject({
      server: 'Server Eins',
      connection: { connected: true, text: 'verbunden' },
      at: T0,
      info: { players: 171, maxPlayers: 225, queued: 0, mapSize: 3750, seed: 42, wipeAt: T0 - 5 * DAY },
      devices: [{ name: 'Licht <i>Base</i>', type: 'Smart Switch' }],
    });
    expect(o.time).toMatch(/^14:22/);
    expect(o.team).toHaveLength(2);
    expect(o.team![0]).toMatchObject({ name: 'Alice', online: true, leader: false });
    expect(o.team![0]!.grid).toMatch(/^[A-Z]+\d+$/);
    expect(o.team![1]).toMatchObject({ name: 'Bob <b>x</b>', leader: true, grid: null });
  });

  it('[AK Takt] innerhalb der Höchstalter keine neue Anfrage; danach je Art einzeln', async () => {
    const s = await setup();
    const base = { info: s.relay.count('getInfo'), time: s.relay.count('getTime'), team: s.relay.count('getTeamInfo') };
    await s.core.overview();
    const first = {
      info: s.relay.count('getInfo'),
      time: s.relay.count('getTime'),
      team: s.relay.count('getTeamInfo'),
    };
    expect(first).toEqual({ info: base.info + 1, time: base.time + 1, team: base.team + 1 });
    await s.core.overview();
    s.time.t += TEAM_MS - 1;
    await s.core.overview();
    expect(s.relay.count('getTeamInfo')).toBe(first.team);
    s.time.t += 1;
    await s.core.overview();
    expect(s.relay.count('getTeamInfo')).toBe(first.team + 1);
    expect(s.relay.count('getTime')).toBe(first.time);
    expect(s.relay.count('getInfo')).toBe(first.info);
    s.time.t = T0 + TIME_MS;
    await s.core.overview();
    expect(s.relay.count('getTime')).toBe(first.time + 1);
    expect(s.relay.count('getInfo')).toBe(first.info);
    s.time.t = T0 + INFO_MS;
    await s.core.overview();
    expect(s.relay.count('getInfo')).toBe(first.info + 1);
  });

  it('[AK Takt] gleichzeitige Aufrufe teilen sich eine Abfrage', async () => {
    const s = await setup();
    const before = s.relay.count('getTeamInfo');
    const [a, b, c] = await Promise.all([s.core.overview(), s.core.overview(), s.core.overview()]);
    expect(s.relay.count('getTeamInfo')).toBe(before + 1);
    expect(a.team).toEqual(b.team);
    expect(b.team).toEqual(c.team);
  });

  it('[AK Fehler] eine fehlende oder fehlerhafte Antwort lässt die anderen Teile stehen', async () => {
    const s = await setup();
    s.relay.answers.getTeamInfo = () => {
      throw new RustPlusError('UNAVAILABLE', 'Zeitüberschreitung');
    };
    s.relay.answers.getTime = () => {
      throw new RustPlusError('UNAVAILABLE', 'Zeitüberschreitung');
    };
    const o = await s.core.overview();
    expect(o.info).toMatchObject({ players: 171 });
    expect(o.team).toBeNull();
    expect(o.time).toBeNull();
    expect(s.logs.join('\n')).toContain('Übersicht:');
  });

  it('[AK Ohne Verbindung] der letzte Stand bleibt mit Zeitpunkt, dazu der Grund; keine Anfragen', async () => {
    const s = await setup();
    await s.core.overview();
    s.relay.closeCurrent!('Server neu gestartet');
    await until(() => !s.core.state().connection.connected, 'getrennt');
    const requests = s.relay.requests.length;
    s.time.t += 10 * INFO_MS;
    const o = await s.core.overview();
    expect(o.connection).toEqual({ connected: false, text: 'nicht verbunden: Server neu gestartet' });
    expect(o.at).toBe(T0);
    expect(o.info).toMatchObject({ players: 171 });
    expect(o.team).toHaveLength(2);
    expect(s.relay.requests.length).toBe(requests);
  });

  it('steht statt des Steam-Namens die SteamID, kommt der Name aus dem Team-Stand; ein echter Name bleibt', async () => {
    const s = await setup();
    const own = '76561190000000011';
    s.relay.answers.getTeamInfo = () => ({ teamInfo: { members: [{ steamId: own, name: ' Alice im Spiel ' }] } });
    await s.core.overview();
    expect(s.core.state().account?.steamName).toBe('Alice');
    s.db.update(accounts).set({ steamName: own }).run();
    s.time.t += TEAM_MS + 1;
    await s.core.overview();
    expect(s.core.state().account?.steamName).toBe('Alice im Spiel');
    expect(s.logs.join('\n')).toContain('Steam-Name aus dem Team-Stand übernommen');
  });

  it('[AK Wechsel] nach dem Wechsel des Servers beginnt der Stand von vorn', async () => {
    const s = await setup([
      ['relay-1', 'Server Eins'],
      ['relay-2', 'Server Zwei'],
    ]);
    expect((await s.core.overview()).server).toBe('Server Eins');
    s.relay.answers.getInfo = () => ({ info: { players: 9, maxPlayers: 10, mapSize: 3000 } });
    s.relay.answers.getTeamInfo = () => ({ teamInfo: { members: [] } });
    expect(s.core.useServer(2)).toBe(true);
    await until(() => s.core.state().connection.connected, 'verbunden mit Server Zwei');
    const o = await s.core.overview();
    expect(o.server).toBe('Server Zwei');
    expect(o.info).toMatchObject({ players: 9, mapSize: 3000 });
    expect(o.team).toEqual([]);
  });
});
