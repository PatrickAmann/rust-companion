// RCP-0057, Serverseite: Betreiber (Kommandozeile, RC_API_OPERATORS), Einrichtung über `/api/v1/setup…` (Koppeln mit
// dem Code der Facepunch-Anmeldung, Entkoppeln, Haupt-Account, aktiver Server), Betrieb ganz ohne Piscord und die
// gestrichenen Befehle in Piscord. Echter Kern und echte API auf 127.0.0.1 (Port 0); Facepunch, Push und Relay
// gestellt, keine Anfrage nach außen.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../apps/bot/src/config.js';
import { runUserCli } from '../apps/bot/src/users.js';
import { createApp, SETUP_IN_APP } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, apiUsers } from '../packages/core/src/db/schema.js';
import {
  RustPlusError,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';
import { ALICE, BOB, CARL, harness, RELAY, signIn, T0, type Harness } from './helpers/companion-login.js';

const DAY = 24 * 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Codes der gestellten Facepunch-Anmeldung und was sie ergeben; alles hier sind Geheimnisse */
const CODE_ALICE = 'CODE-ALICE-geheim-aaaaaaaaaaaa';
const CODE_ALICE2 = 'CODE-ALICE2-geheim-bbbbbbbbbbb';
const CODE_BOB = 'CODE-BOB-geheim-cccccccccccccc';
const CODE_BAD = 'CODE-UNGUELTIG-dddddddddddddd';
const TOKEN_ALICE = 'RPTOKEN-ALICE-geheim';
const TOKEN_ALICE2 = 'RPTOKEN-ALICE2-geheim';
const TOKEN_BOB = 'RPTOKEN-BOB-geheim';
const PUSH_MARK = 'PUSHCRED-geheim';
const PLAYER_TOKEN = '-987654321';
const SECRETS = [CODE_ALICE, CODE_ALICE2, CODE_BOB, CODE_BAD, TOKEN_ALICE, TOKEN_ALICE2, TOKEN_BOB, PUSH_MARK];

class FakeAuth implements RustPlusAuth {
  grants = new Map<string, { steamId: string; token: string }>([
    [CODE_ALICE, { steamId: ALICE, token: TOKEN_ALICE }],
    [CODE_ALICE2, { steamId: ALICE, token: TOKEN_ALICE2 }],
    [CODE_BOB, { steamId: BOB, token: TOKEN_BOB }],
  ]);
  exchanged: string[] = [];
  /** Verlauf je Token: Pairing des Servers */
  histories = new Map<string, Record<string, unknown>[]>();
  constructor(private now: () => number) {}
  loginUrl() {
    return 'https://login.example.invalid/';
  }
  async exchange(input: string) {
    this.exchanged.push(input);
    const g = this.grants.get(input);
    if (!g) throw new RustPlusError('CODE_INVALID', 'ungültig');
    return { ...g, expiresAt: this.now() + 14 * DAY };
  }
  async steamName(steamId: string) {
    return steamId === ALICE ? 'Alice' : steamId === BOB ? 'Bob' : null;
  }
  async history(token: string) {
    return (this.histories.get(token) ?? []).map((body, i) => ({
      id: `h${i}`,
      at: this.now() - DAY,
      title: '',
      message: '',
      body,
    }));
  }
}

class FakePush implements RustPlusPush {
  registered: string[] = [];
  unregistered: string[] = [];
  listens: { onPush: (p: PushNotification) => void; stopped: boolean; token: string }[] = [];
  private n = 0;
  async register(token: string) {
    this.registered.push(token);
    return { marker: `${PUSH_MARK}-${++this.n}`, token };
  }
  async unregister(token: string) {
    this.unregistered.push(token);
  }
  async listen(creds: Record<string, unknown>, _o: unknown, onPush: (p: PushNotification) => void) {
    const entry = { onPush, stopped: false, token: String(creds.token) };
    this.listens.push(entry);
    return { stop: async () => void (entry.stopped = true) };
  }
}

/** Relay: verbindet sofort, beantwortet `getInfo` und `getTeamInfo` (Team: Alice und Carl) */
class FakeRelay implements RustPlusRelay {
  conns: { serverId: string; token: string; closed: boolean }[] = [];
  connect(
    opts: { serverId: string; token: string; playerId: string; playerToken: string },
    events: { status(s: 'connecting' | 'connected' | 'closed', reason?: string): void },
  ): RelayConnection {
    const entry = { serverId: opts.serverId, token: opts.token, closed: false };
    this.conns.push(entry);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => {
        if ('getInfo' in body) return { info: { players: 3, maxPlayers: 100, name: 'Mein Rust-Server' } };
        if ('getTeamInfo' in body) {
          return {
            teamInfo: {
              leaderSteamId: ALICE,
              members: [
                { steamId: ALICE, name: 'Alice', isOnline: true, isAlive: true },
                { steamId: CARL, name: 'Carl', isOnline: true, isAlive: true },
              ],
            },
          };
        }
        return {};
      },
      close: () => void (entry.closed = true),
    };
  }
}

const serverPairing = (relayId: string, name: string, playerId: string) => ({
  type: 'server',
  id: relayId,
  name,
  playerId,
  playerToken: PLAYER_TOKEN,
});

async function setupHarness(o: { noServer?: boolean; operators?: string[]; withoutChat?: boolean } = {}) {
  const time = { t: T0 };
  const auth = new FakeAuth(() => time.t);
  const push = new FakePush();
  const relay = new FakeRelay();
  const h = await harness({
    auth,
    push,
    relay,
    setup: true,
    noServer: o.noServer,
    ...(o.operators && { operators: o.operators }),
    ...(o.withoutChat && { withoutChat: true }),
  });
  // die Uhr des Harness gilt auch für die gestellten Ports
  Object.defineProperty(time, 't', { get: () => h.time.t, set: (v: number) => void (h.time.t = v) });
  return { h, auth, push, relay };
}

const bearer = (t: string) => `Bearer ${t}`;
/** Nutzer anmelden und zum Betreiber machen (wie `user operator`) */
async function operator(h: Harness, steamId: string) {
  const token = await signIn(h, steamId);
  expect(h.users.setOperator(steamId, true)).toBe('changed');
  return token;
}
const link = (h: Harness, token: string, body: unknown) =>
  h.call('POST', '/api/v1/setup/accounts', { auth: bearer(token), body });
const setupOf = async (h: Harness, token: string) =>
  (await h.call('GET', '/api/v1/setup', { auth: bearer(token) })).json!;

/** Alle Log-Zeilen ohne Geheimnisse und ohne SteamIDs */
function cleanLogs(h: Harness, extra: string[] = []) {
  const text = h.logs.join('\n');
  for (const s of [...SECRETS, ...extra]) expect(text, s).not.toContain(s);
  for (const id of [ALICE, BOB, CARL]) expect(text, id).not.toContain(id);
}

describe('RCP-0057 A: Betreiber', () => {
  it('[AK A] user operator <SteamID> [off]; user list zeigt die Rolle; Prüfungen und Exit-Codes', async () => {
    const { h } = await setupHarness();
    await signIn(h, ALICE);
    const out: string[] = [];
    const err: string[] = [];
    const cli = (...args: string[]) =>
      runUserCli(
        args,
        h.users,
        (l) => out.push(l),
        (l) => err.push(l),
      );
    expect(cli('operator', ALICE)).toBe(0);
    expect(err.at(-1)).toMatch(/^Betreiber: der Account darf den Server einrichten/);
    expect(cli('operator', ALICE)).toBe(0);
    expect(err.at(-1)).toBe('Der Account ist schon Betreiber');
    expect(cli('list')).toBe(0);
    expect(out[0]).toBe('SteamID\tzugelassen\tzugelassen über\tzuletzt gesehen\tStatus\tRolle\tGeräte\tTracker');
    expect(out[1]).toContain(`${ALICE}\t`);
    expect(out[1]!.split('\t')[5]).toBe('Betreiber');
    // noch nie angemeldet: vorab Betreiber und damit zugelassen
    expect(cli('operator', BOB)).toBe(0);
    expect(h.users.bySteamId(BOB)).toMatchObject({ operator: true, admittedBy: 'operator' });
    expect(cli('operator', ALICE, 'off')).toBe(0);
    expect(err.at(-1)).toMatch(/^Betreiber-Rolle genommen/);
    expect(h.users.bySteamId(ALICE)!.operator).toBe(false);
    expect(cli('operator', CARL, 'off')).toBe(1);
    expect(cli('operator', '123')).toBe(2);
    expect(cli('operator', ALICE, 'aus')).toBe(2);
    await h.close();
  });

  it('[AK A] RC_API_OPERATORS: Liste von SteamID64, falsche Form ist ein Konfigurationsfehler (ohne die Werte)', () => {
    const base = { RC_DATA_DIR: '/tmp/x', RC_API_LISTEN: '127.0.0.1:8787' };
    expect(loadConfig({ ...base, RC_API_OPERATORS: `${ALICE}, ${BOB},${ALICE}` }).operators).toEqual([ALICE, BOB]);
    expect(loadConfig(base).operators).toBeUndefined();
    for (const bad of ['123', `${ALICE};${BOB}`, `${ALICE},`, 'alice']) {
      expect(() => loadConfig({ ...base, RC_API_OPERATORS: bad }), bad).toThrow(ConfigError);
      try {
        loadConfig({ ...base, RC_API_OPERATORS: bad });
      } catch (e) {
        expect((e as Error).message).not.toContain(bad);
      }
    }
    expect(() => loadConfig({ RC_DATA_DIR: '/tmp/x', RC_PISCORD_URL: 'ws://x', RC_API_OPERATORS: ALICE })).toThrow(
      /nur mit RC_API_LISTEN/,
    );
  });

  it('[AK A] RC_API_OPERATORS falsch: der Dienst endet mit Exit 2', () => {
    const r = spawnSync(process.execPath, ['apps/bot/dist/main.js'], {
      env: {
        PATH: process.env.PATH,
        RC_DATA_DIR: '/tmp/claude-rc-0057-nie-angelegt',
        RC_API_LISTEN: '127.0.0.1:18787',
        RC_API_OPERATORS: 'kein-steam',
      },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('RC_API_OPERATORS');
    expect(r.stderr).not.toContain('kein-steam');
  });

  it('[AK A] in RC_API_OPERATORS genannt: Anmeldung ohne weitere Prüfung, danach Betreiber; /me sagt es', async () => {
    const { h } = await setupHarness({ operators: [BOB] });
    const token = await signIn(h, BOB, { admit: false });
    expect(h.users.bySteamId(BOB)).toMatchObject({ operator: true, admittedBy: 'operator' });
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(token) })).json).toMatchObject({ operator: true });
    const alice = await signIn(h, ALICE);
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(alice) })).json).toMatchObject({ operator: false });
    // schon zugelassene Nutzer setzt `service.ts` beim Start (setOperator ohne Anlegen)
    expect(h.users.setOperator(CARL, true)).toBe('missing');
    expect(h.logs.join('\n')).toContain('ist Betreiber (RC_API_OPERATORS)');
    cleanLogs(h);
    await h.close();
  });

  it('[AK A] Nicht-Betreiber: 403 not_operator auf allen Wegen gleich, vor jeder Prüfung des Rumpfs', async () => {
    const { h, auth } = await setupHarness();
    const user = await signIn(h, ALICE);
    const calls: [string, string, { body?: unknown; raw?: string }][] = [
      ['GET', '/api/v1/setup', {}],
      ['POST', '/api/v1/setup/accounts', { body: { code: CODE_ALICE } }],
      ['POST', '/api/v1/setup/accounts', { raw: `{"code":"${CODE_BAD}"` }],
      ['POST', '/api/v1/setup/accounts', { body: {} }],
      ['DELETE', '/api/v1/setup/accounts/1', {}],
      ['DELETE', '/api/v1/setup/accounts/999', {}],
      ['PUT', '/api/v1/setup/main', { body: { account: 1 } }],
      ['PUT', '/api/v1/setup/server', { body: { server: 1 } }],
      ['PUT', '/api/v1/setup/server', { body: { server: 'x' } }],
    ];
    const answers = new Set<string>();
    for (const [method, p, o] of calls) {
      const r = await h.call(method, p, { auth: bearer(user), ...o });
      answers.add(`${r.status} ${r.text}`);
    }
    expect([...answers]).toEqual([
      '403 {"error":"not_operator","text":"Den Server richten nur Betreiber des Companion-Servers ein"}',
    ]);
    expect(auth.exchanged).toEqual([]);
    cleanLogs(h);
    await h.close();
  });

  it('[AK A] Token der Kommandozeile gelten als Betreiber; GET /setup ohne Geheimnisse', async () => {
    const { h, auth, push } = await setupHarness();
    auth.histories.set(TOKEN_ALICE, [serverPairing(RELAY, 'Mein Rust-Server', ALICE)]);
    const r = await link(h, h.cli, { code: CODE_ALICE });
    expect(r.status).toBe(201);
    const s = await setupOf(h, h.cli);
    expect(s).toEqual({
      accounts: [
        {
          id: expect.any(Number),
          steamId: ALICE,
          steamName: 'Alice',
          status: 'active',
          expiresAt: T0 + 14 * DAY,
          linkedAt: T0,
          main: true,
          via: 'app',
          servers: [1],
        },
      ],
      servers: [{ id: 1, name: 'Mein Rust-Server', active: true, pairedAt: T0 - DAY, accounts: [s.accounts[0].id] }],
      connection: expect.objectContaining({ server: { id: 1, name: 'Mein Rust-Server' }, main: s.accounts[0].id }),
      piscord: false,
    });
    const text = JSON.stringify(s);
    for (const secret of [...SECRETS, PLAYER_TOKEN, RELAY]) expect(text).not.toContain(secret);
    expect(push.registered).toEqual([TOKEN_ALICE]);
    await h.close();
  });
});

describe('RCP-0057 B: Koppeln über die API', () => {
  it('[AK B] Betreiber koppelt seinen eigenen Account: 201, Push registriert, Verlauf übernommen, nichts im Log', async () => {
    const { h, auth, push } = await setupHarness({ noServer: true });
    const op = await operator(h, ALICE);
    auth.histories.set(TOKEN_ALICE, [serverPairing('relay-neu-1', 'Neuer Server', ALICE)]);
    const r = await link(h, op, { code: CODE_ALICE });
    expect(r.status).toBe(201);
    expect(r.json).toEqual({
      result: 'linked',
      account: expect.objectContaining({ steamId: ALICE, steamName: 'Alice', via: 'app', status: 'active' }),
    });
    expect(auth.exchanged).toEqual([CODE_ALICE]);
    expect(push.registered).toEqual([TOKEN_ALICE]);
    expect(push.listens).toHaveLength(1);
    // Server aus dem Verlauf, sofort aktiv
    const s = await setupOf(h, op);
    expect(s.servers).toEqual([expect.objectContaining({ name: 'Neuer Server', active: true })]);
    // gespeichert ist der Account eines neuen App-Besitzers (kein Piscord-Mitglied)
    const row = h.db.select().from(accounts).get()!;
    expect(row.fingerprint).toMatch(/^app:[0-9a-f]{16}$/);
    expect(row.fingerprint).not.toContain(ALICE);
    // Erneuern mit einer neuen Anmeldung: dieselbe Kennung, alter Push abgemeldet
    const again = await link(h, op, { code: CODE_ALICE2 });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ result: 'renewed', account: { id: r.json!.account.id } });
    expect(push.unregistered).toEqual([TOKEN_ALICE]);
    for (const reply of [r.text, again.text, JSON.stringify(s)]) {
      for (const secret of SECRETS) expect(reply).not.toContain(secret);
    }
    cleanLogs(h);
    await h.close();
  });

  it('[AK B] fremder Steam-Account: 403 other_account, nichts registriert; mit allowOther gekoppelt', async () => {
    const { h, auth, push } = await setupHarness();
    const op = await operator(h, ALICE);
    const r = await link(h, op, { code: CODE_BOB });
    expect(r.status).toBe(403);
    expect(r.json!.error).toBe('other_account');
    expect(auth.exchanged).toEqual([CODE_BOB]);
    expect(push.registered).toEqual([]);
    expect(h.db.select().from(accounts).all()).toEqual([]);
    const ok = await link(h, op, { code: CODE_ALICE });
    expect(ok.status).toBe(201);
    // Zweit-Account nach ausdrücklicher Bestätigung (neue Anmeldung, der erste Code ist verbraucht)
    auth.grants.set(CODE_BOB + 'x', { steamId: BOB, token: TOKEN_BOB });
    const other = await link(h, op, { code: CODE_BOB + 'x', allowOther: true });
    expect(other.status).toBe(201);
    expect(other.json!.account.steamId).toBe(BOB);
    expect(push.registered).toEqual([TOKEN_ALICE, TOKEN_BOB]);
    cleanLogs(h, [CODE_BOB + 'x']);
    await h.close();
  });

  it('[AK B] kaputte, falsche und zu große Rümpfe: 4xx ohne Inhalt des Rumpfs, nichts im Log', async () => {
    const { h, auth } = await setupHarness();
    const op = await operator(h, ALICE);
    const marker = 'GEHEIM-IM-RUMPF-0123456789';
    const cases: [{ body?: unknown; raw?: string }, number, string][] = [
      [{ raw: `{"code":"${marker}"` }, 400, 'bad_request'],
      [{ raw: `["${marker}"]` }, 400, 'bad_request'],
      [{ body: { code: `${marker}!` } }, 400, 'bad_request'],
      [{ body: { code: 42 } }, 400, 'bad_request'],
      [{ body: { code: `${marker}${'x'.repeat(600)}` } }, 400, 'bad_request'],
      [{ body: { code: CODE_BAD, allowOther: 'ja' } }, 400, 'bad_request'],
      [{ body: { code: marker, pad: 'y'.repeat(2000) } }, 413, 'too_large'],
      [{ body: { code: CODE_BAD } }, 400, 'code_invalid'],
    ];
    for (const [o, status, error] of cases) {
      const r = await h.call('POST', '/api/v1/setup/accounts', { auth: bearer(op), ...o });
      expect(r.status, JSON.stringify(o).slice(0, 60)).toBe(status);
      expect(r.json!.error).toBe(error);
      expect(r.text).not.toContain(marker);
      expect(r.text).not.toContain(CODE_BAD);
    }
    // falscher Typ
    const raw = await fetch(`${h.base}/api/v1/setup/accounts`, {
      method: 'POST',
      headers: { authorization: bearer(op), 'content-type': 'text/plain' },
      body: marker,
    });
    expect(raw.status).toBe(415);
    expect(await raw.text()).not.toContain(marker);
    expect(auth.exchanged).toEqual([CODE_BAD]);
    cleanLogs(h, [marker]);
    await h.close();
  });

  it('[AK B] eigene enge Grenze je Betreiber: die sechste Kopplung in einer Stunde: 429', async () => {
    const { h } = await setupHarness();
    const op = await operator(h, ALICE);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      h.time.t += 61_000; // Grenze für Änderungen je Token nicht berühren
      codes.push((await link(h, op, { code: `${CODE_BAD}${i}` })).status);
    }
    expect(codes).toEqual([400, 400, 400, 400, 400, 429]);
    await h.close();
  });
});

describe('RCP-0057 B/C: Entkoppeln, Haupt-Account, aktiver Server', () => {
  it('[AK B/C] Entkoppeln, Haupt-Account (no_player), aktiver Server; Betreiber sperrt sich nicht aus', async () => {
    const { h, auth, push } = await setupHarness();
    // Alice war nur als Haupt-Account zugelassen (RCP-0053) und wird Betreiber
    const op = await operator(h, ALICE);
    h.db.update(apiUsers).set({ admittedBy: 'main' }).run();
    expect(h.users.setOperator(ALICE, true)).toBe('changed');
    expect(h.users.bySteamId(ALICE)!.admittedBy).toBe('operator');
    auth.histories.set(TOKEN_ALICE, [serverPairing(RELAY, 'Mein Rust-Server', ALICE)]);
    auth.histories.set(TOKEN_BOB, [
      serverPairing(RELAY, 'Mein Rust-Server', BOB),
      serverPairing('relay-zwei', 'Zweiter Server', BOB),
    ]);
    const a = (await link(h, op, { code: CODE_ALICE })).json!.account.id as number;
    h.time.t += 60_000;
    const b = (await link(h, op, { code: CODE_BOB, allowOther: true })).json!.account.id as number;
    let s = await setupOf(h, op);
    expect(s.accounts.map((x: { id: number; main: boolean }) => [x.id, x.main])).toEqual([
      [a, true],
      [b, false],
    ]);
    expect(s.servers.map((x: { name: string; active: boolean }) => [x.name, x.active])).toEqual([
      ['Mein Rust-Server', true],
      ['Zweiter Server', false],
    ]);
    // Haupt-Account wechseln: Alice (Betreiber, früher „durch Haupt-Account“ zugelassen) bleibt zugelassen
    h.app.tracker.mainUser();
    const main = await h.call('PUT', '/api/v1/setup/main', { auth: bearer(op), body: { account: b } });
    expect(main.status).toBe(200);
    expect(main.json).toMatchObject({ result: 'main', account: { id: b, main: true } });
    h.app.tracker.mainUser();
    expect(h.users.bySteamId(ALICE)!.admittedBy).toBe('operator');
    expect((await h.call('GET', '/api/v1/setup', { auth: bearer(op) })).status).toBe(200);
    // aktiver Server: Zweiter Server; Alice hat dort kein Spieler-Token
    const srv = s.servers.find((x: { name: string }) => x.name === 'Zweiter Server').id as number;
    const use = await h.call('PUT', '/api/v1/setup/server', { auth: bearer(op), body: { server: srv } });
    expect(use.json).toEqual({ result: 'active', server: { id: srv, name: 'Zweiter Server' } });
    const noPlayer = await h.call('PUT', '/api/v1/setup/main', { auth: bearer(op), body: { account: a } });
    expect([noPlayer.status, noPlayer.json!.error]).toEqual([409, 'no_player']);
    for (const [p, body] of [
      ['/api/v1/setup/main', { account: 999 }],
      ['/api/v1/setup/server', { server: 999 }],
    ] as const) {
      expect((await h.call('PUT', p, { auth: bearer(op), body })).status).toBe(404);
    }
    expect((await h.call('PUT', '/api/v1/setup/server', { auth: bearer(op), body: { server: 0 } })).status).toBe(400);
    // Entkoppeln: Token und Spieler-Token weg, Push abgemeldet
    const del = await h.call('DELETE', `/api/v1/setup/accounts/${b}`, { auth: bearer(op) });
    expect(del.json).toEqual({ result: 'unlinked', unregistered: true });
    expect(push.unregistered).toEqual([TOKEN_BOB]);
    expect((await h.call('DELETE', `/api/v1/setup/accounts/${b}`, { auth: bearer(op) })).status).toBe(404);
    s = await setupOf(h, op);
    expect(s.accounts.map((x: { id: number }) => x.id)).toEqual([a]);
    expect(s.servers).toHaveLength(2);
    cleanLogs(h);
    await h.close();
  });
});

describe('RCP-0057: Betrieb ganz ohne Piscord, von null an', () => {
  it('[AK] koppeln, Server wählen, Team-Stand des Bots, Tracker sichtbar', async () => {
    const { h, push, relay } = await setupHarness({ noServer: true, withoutChat: true, operators: [ALICE] });
    // wie `service.ts`: der Bot nimmt mit dem Team seines Haupt-Accounts teil
    Object.defineProperty(h.bot, 'stand', { get: () => h.app.team.current() });
    await h.app.start();
    // Betreiber per RC_API_OPERATORS, ohne weitere Prüfung
    const op = await signIn(h, ALICE, { admit: false });
    expect((await setupOf(h, op)).accounts).toEqual([]);
    expect((await link(h, op, { code: CODE_ALICE })).status).toBe(201);
    // im Spiel „Pair with Server“: Pairing-Push für zwei Server
    push.listens[0]!.onPush({
      id: 'p1',
      channel: 'pairing',
      title: '',
      message: '',
      body: serverPairing('relay-a', 'Server A', ALICE),
    });
    push.listens[0]!.onPush({
      id: 'p2',
      channel: 'pairing',
      title: '',
      message: '',
      body: serverPairing('relay-b', 'Server B', ALICE),
    });
    await sleep(30);
    let s = await setupOf(h, op);
    expect(s.servers.map((x: { name: string; active: boolean }) => [x.name, x.active])).toEqual([
      ['Server A', true],
      ['Server B', false],
    ]);
    const b = s.servers[1].id as number;
    expect((await h.call('PUT', '/api/v1/setup/server', { auth: bearer(op), body: { server: b } })).status).toBe(200);
    await sleep(30);
    expect(relay.conns.filter((c) => !c.closed).map((c) => c.serverId)).toEqual(['relay-b']);
    s = await setupOf(h, op);
    expect(s.connection).toMatchObject({ server: { name: 'Server B' }, connected: true, reason: null });
    // Team-Stand des Bots (Team-Takt wie in `service.ts` mit Anmeldung)
    await h.app.teamTick();
    expect(h.app.team.current()).toMatchObject({ serverName: 'Server B', steamId: ALICE });
    // Carl meldet sein Team mit dem Bot: der Tracker gilt für ihn
    const carl = await signIn(h, CARL);
    const report = await h.call('PUT', '/api/v1/team', {
      auth: bearer(carl),
      body: {
        server: { relay: 'relay-b', name: 'Server B' },
        members: [
          { steamId: CARL, name: 'Carl' },
          { steamId: ALICE, name: 'Alice' },
        ],
        leader: ALICE,
      },
    });
    expect(report.status).toBe(200);
    const list = await h.call('GET', '/api/v1/tracker?relay=relay-b', { auth: bearer(carl) });
    expect(list.status).toBe(200);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(carl) })).json).toMatchObject({
      server: { name: 'Server B' },
      piscord: false,
    });
    cleanLogs(h);
    await h.app.stop();
    await h.close();
  });
});

// --- Piscord ---

class Chat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  private cbs: ((m: ChatMessage) => void)[] = [];
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async upload() {
    return 'u';
  }
  async edit() {}
  async delete() {}
  async openDm() {
    return 900;
  }
  memberName(fp: string) {
    return fp === 'fp:alice' ? 'AliceP' : undefined;
  }
  memberRole() {
    return 'admin' as const;
  }
  channels() {
    return [];
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.cbs.push(cb);
  }
  onStatus() {}
  async say(content: string, dm = false) {
    const before = this.sent.length;
    for (const cb of this.cbs) {
      cb({ channelId: dm ? 900 : 5, messageId: 1, author: 'fp:alice', content, dm } as ChatMessage);
    }
    for (let i = 0; i < 100 && this.sent.length === before; i++) await sleep(5);
    return this.sent.slice(before).map((s) => s.content);
  }
}

describe('RCP-0057 D: Piscord', () => {
  it('[AK D] gestrichene Befehle: fester Satz; Anzeigen bleiben (Kopplung aus Piscord textgleich, App-Kopplung mit Hinweis)', async () => {
    const time = { t: T0 };
    const chat = new Chat();
    const auth = new FakeAuth(() => time.t);
    const push = new FakePush();
    const relay = new FakeRelay();
    auth.histories.set(TOKEN_ALICE, [serverPairing(RELAY, 'Mein Rust-Server', ALICE)]);
    auth.histories.set(TOKEN_BOB, [serverPairing(RELAY, 'Mein Rust-Server', BOB)]);
    const logs: string[] = [];
    const app = createApp({
      chat,
      db: openDb(':memory:'),
      auth,
      push,
      relay,
      version: '1.0.0',
      now: () => time.t,
      log: (l) => logs.push(l),
    });
    await app.start();
    // frühere Kopplung aus Piscord (Mitglied fp:alice) und eine über die App (Bob)
    expect((await app.setup.link(CODE_ALICE, { owner: 'fp:alice' })).code).toBe('linked');
    time.t += 60_000;
    expect((await app.setup.link(CODE_BOB)).code).toBe('linked');
    await sleep(30);
    for (const cmd of ['!rust link', '!rust unlink', '!rust server use 1', '!rust main <@fp:alice>']) {
      expect(await chat.say(cmd), cmd).toEqual([SETUP_IN_APP]);
    }
    expect(await chat.say(CODE_ALICE2, true)).toEqual([SETUP_IN_APP]);
    expect(auth.exchanged).not.toContain(CODE_ALICE2);
    const until = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(T0 + 14 * DAY);
    const untilBob = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(T0 + 60_000 + 14 * DAY);
    expect(await chat.say('!rust accounts')).toEqual([
      `AliceP: Alice, gültig bis ${until}\nüber die App: Bob, gültig bis ${untilBob}`,
    ]);
    expect(await chat.say('!rust server')).toEqual(['1. Mein Rust-Server (aktiv)']);
    const status = (await chat.say('!rust status'))[0]!;
    expect(status).toContain('Haupt-Account: AliceP');
    // Haupt-Account über die App gekoppelt: Steam-Name mit Hinweis
    const bob = app.setup.accounts().find((a) => a.steamId === BOB)!;
    expect(app.setup.setMain(bob.id).code).toBe('main');
    await sleep(40);
    expect((await chat.say('!rust status'))[0]).toContain('Haupt-Account: Bob (über die App)');
    const help = (await chat.say('!rust help'))[0]!;
    for (const gone of ['`!rust link`', '`!rust unlink`', '`!rust server use', '`!rust main']) {
      expect(help).not.toContain(gone);
    }
    expect(help).toContain('`!rust accounts`');
    expect(help).toContain('`!rust setup [<rolle> …]`');
    expect(help).toContain('`!rust alarm test`');
    const text = logs.join('\n');
    for (const s of SECRETS) expect(text).not.toContain(s);
    for (const id of [ALICE, BOB]) expect(text).not.toContain(id);
    // Erinnerung an das Mitglied, nicht an den App-Account
    time.t = T0 + 12 * DAY;
    await app.tick();
    const dms = chat.sent.filter((m) => m.channelId === 900).map((m) => m.content);
    expect(dms.filter((d) => d.includes('läuft am'))).toEqual([
      `Deine Rust+-Kopplung (Alice) läuft am ${until} ab. Erneuern geschieht jetzt in der App: ein Betreiber des Companion-Servers koppelt den Account dort neu (Einstellungen, Companion-Server, Piscord).`,
    ]);
    await app.stop();
  });
});
