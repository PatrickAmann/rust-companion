// RCP-0029: Kopplung und Server-Auswahl der Desktop-App mit Fake-Ports (kein Netz, kein Electron).
import { describe, expect, it } from 'vitest';
import { createDesktopCore, LOCAL_OWNER, REMINDER_MS } from '../apps/desktop/src/main/core.js';
import { createFakePorts, FAKE_CODE, FAKE_SERVER, FAKE_STEAM_ID } from '../apps/desktop/src/main/fake.js';
import { isLoginReturn, loginHost } from '../apps/desktop/src/main/login-url.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, devices, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import { LOGIN_RETURN_URL } from '../packages/core/src/rustplus/facepunch.js';
import {
  RustPlusError,
  type HistoryEntry,
  type PushCredentials,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';

const DAY = 24 * 3_600_000;
const T0 = Date.parse('2026-12-10T12:00:00Z');
const CODE_A = 'code-aaaaaaaaaaaaaaaaaaaaaaaa';
const CODE_B = 'code-bbbbbbbbbbbbbbbbbbbbbbbb';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}

class FakeAuth implements RustPlusAuth {
  logins = new Map([
    [CODE_A, { steamId: '76561190000000011', token: 'token-A-geheim' }],
    [CODE_B, { steamId: '76561190000000022', token: 'token-B-geheim' }],
  ]);
  historyEntries: HistoryEntry[] = [];
  fail: 'exchange' | 'history' | undefined;
  expiresIn = 30 * DAY;
  constructor(private now: () => number) {}
  loginUrl() {
    return 'https://login.example/';
  }
  async exchange(input: string) {
    if (this.fail === 'exchange') throw new RustPlusError('UNAVAILABLE', 'facepunch: HTTP 503');
    const login = this.logins.get(input);
    if (!login) throw new RustPlusError('CODE_INVALID', 'ungültig');
    return { ...login, expiresAt: this.now() + this.expiresIn };
  }
  async steamName(steamId: string) {
    return steamId.endsWith('11') ? 'Alice' : null;
  }
  async history() {
    if (this.fail === 'history') throw new RustPlusError('UNAVAILABLE', 'facepunch: HTTP 503');
    return this.historyEntries;
  }
}

class FakePush implements RustPlusPush {
  registered: string[] = [];
  unregistered: { token: string; creds: PushCredentials }[] = [];
  listens: {
    creds: PushCredentials;
    persistentIds: string[];
    onPush: (p: PushNotification) => void;
    stopped: boolean;
  }[] = [];
  failRegister = false;
  failUnregister = false;
  async register(token: string) {
    if (this.failRegister) throw new RustPlusError('UNAVAILABLE', 'fcm: HTTP 500');
    this.registered.push(token);
    return { secret: `creds-geheim-${this.registered.length}` };
  }
  async unregister(token: string, creds: PushCredentials) {
    if (this.failUnregister) throw new RustPlusError('UNAVAILABLE', 'facepunch: HTTP 500');
    this.unregistered.push({ token, creds });
  }
  async listen(creds: PushCredentials, opts: { persistentIds: string[] }, onPush: (p: PushNotification) => void) {
    const entry = { creds, persistentIds: [...opts.persistentIds], onPush, stopped: false };
    this.listens.push(entry);
    return { stop: async () => void (entry.stopped = true) };
  }
  get live() {
    return this.listens.filter((l) => !l.stopped);
  }
}

class FakeRelay implements RustPlusRelay {
  connects: { serverId: string; token: string; playerId: string; playerToken: string; closed: boolean }[] = [];
  connect(
    opts: { serverId: string; token: string; playerId: string; playerToken: string },
    events: { status(s: 'connecting' | 'connected' | 'closed', reason?: string): void },
  ): RelayConnection {
    const entry = { ...opts, closed: false };
    this.connects.push(entry);
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => ('getInfo' in body ? { info: { players: 5, maxPlayers: 50 } } : {}),
      close: () => void (entry.closed = true),
    };
  }
  get open() {
    return this.connects.filter((c) => !c.closed);
  }
}

const serverPush = (id: string, relayId: string, name: string, playerId = '76561190000000011'): PushNotification => ({
  id,
  channel: 'pairing',
  title: name,
  message: 'Tap to pair',
  body: { id: relayId, type: 'server', name, playerId, playerToken: '-12345' },
});

function setup() {
  const time = { t: T0 };
  const now = () => time.t;
  const db = openDb(':memory:');
  const auth = new FakeAuth(now);
  const push = new FakePush();
  const relay = new FakeRelay();
  const logs: string[] = [];
  let changes = 0;
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    now,
    log: (area, text) => logs.push(`${area}: ${text}`),
    onChange: () => void changes++,
  });
  const link = (code: string | null) => core.link(async () => code);
  const account = () => db.select().from(accounts).all();
  return { time, db, auth, push, relay, logs, core, link, account, changes: () => changes };
}

describe('RCP-0029 Rücksprung des Logins', () => {
  it('[AK Login] erkennt den Rücksprung mit Code in Fragment oder Query', () => {
    expect(isLoginReturn(`${LOGIN_RETURN_URL}#code=abc`, LOGIN_RETURN_URL)).toBe(true);
    expect(isLoginReturn(`${LOGIN_RETURN_URL}?code=abc`, LOGIN_RETURN_URL)).toBe(true);
    expect(isLoginReturn(`${LOGIN_RETURN_URL}?x=1#state=2&code=abc`, LOGIN_RETURN_URL)).toBe(true);
  });

  it('[AK Login] andere Seiten, andere Herkunft und Rücksprung ohne Code zählen nicht', () => {
    const other = new URL(LOGIN_RETURN_URL);
    expect(isLoginReturn(LOGIN_RETURN_URL, LOGIN_RETURN_URL)).toBe(false);
    expect(isLoginReturn(`${other.origin}/andere-datei.json#code=abc`, LOGIN_RETURN_URL)).toBe(false);
    expect(isLoginReturn(`https://evil.example${other.pathname}#code=abc`, LOGIN_RETURN_URL)).toBe(false);
    expect(isLoginReturn(`http://${other.host}${other.pathname}#code=abc`, LOGIN_RETURN_URL)).toBe(false);
    expect(isLoginReturn(`https://steamcommunity.com/openid/login?code=abc`, LOGIN_RETURN_URL)).toBe(false);
    expect(isLoginReturn('kein url', LOGIN_RETURN_URL)).toBe(false);
  });

  it('[AK Login] Titelzeile zeigt den Host, nichts bei anderen Adressen', () => {
    expect(loginHost('https://steamcommunity.com/openid/login?x=1')).toBe('steamcommunity.com');
    expect(loginHost('http://127.0.0.1:4711/login')).toBe('127.0.0.1:4711');
    expect(loginHost('data:text/html,hallo')).toBe('');
    expect(loginHost('about:blank')).toBe('');
  });
});

describe('RCP-0029 Kopplung', () => {
  it('[AK Koppeln] speichert den Account, startet den Push-Empfang und meldet Name und Ablauf', async () => {
    const s = setup();
    expect(s.core.state()).toMatchObject({ account: null, servers: [], linking: false });
    const result = await s.link(CODE_A);
    expect(result).toEqual({ ok: true, steamName: 'Alice', expiresAt: T0 + 30 * DAY });
    expect(s.account()).toHaveLength(1);
    expect(s.account()[0]).toMatchObject({
      fingerprint: LOCAL_OWNER,
      steamId: '76561190000000011',
      steamName: 'Alice',
      token: 'token-A-geheim',
      status: 'active',
      linkedAt: T0,
      push: { secret: 'creds-geheim-1' },
    });
    expect(s.push.live).toHaveLength(1);
    expect(s.core.state().account).toEqual({
      steamId: '76561190000000011',
      steamName: 'Alice',
      expiresAt: T0 + 30 * DAY,
      status: 'active',
      expiresSoon: false,
    });
    expect(s.changes()).toBeGreaterThan(0);
  });

  it('[AK Geheimnisse] Token und Push-Zugangsdaten stehen weder im Zustand noch im Log', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    const visible = JSON.stringify(s.core.state()) + s.logs.join('\n');
    expect(visible).not.toContain('geheim');
    expect(visible).not.toContain('-12345');
  });

  it('[AK Koppeln] ohne Steam-Namen steht die SteamID', async () => {
    const s = setup();
    expect(await s.link(CODE_B)).toMatchObject({ ok: true, steamName: '76561190000000022' });
  });

  it('[AK Abbruch] geschlossenes Login-Fenster: nichts passiert', async () => {
    const s = setup();
    expect(await s.link(null)).toEqual({ ok: false, reason: 'cancelled', text: 'Kopplung abgebrochen.' });
    expect(s.account()).toEqual([]);
    expect(s.push.registered).toEqual([]);
    expect(s.core.state().linking).toBe(false);
  });

  it('[AK Koppeln] während einer laufenden Kopplung wird eine zweite abgelehnt; `linking` ist solange gesetzt', async () => {
    const s = setup();
    let release!: (code: string) => void;
    const first = s.core.link(() => new Promise<string>((r) => (release = r)));
    expect(s.core.state().linking).toBe(true);
    expect(await s.link(CODE_B)).toMatchObject({ ok: false, reason: 'busy' });
    release(CODE_A);
    expect(await first).toMatchObject({ ok: true });
    expect(s.core.state().linking).toBe(false);
    expect(s.account()).toHaveLength(1);
  });

  it('[AK Fehler] ungültiger Code, Facepunch nicht erreichbar, Push-Registrierung scheitert: nichts gespeichert', async () => {
    const s = setup();
    expect(await s.link('code-unbekannt-0000000000000')).toMatchObject({ ok: false, reason: 'invalid' });
    s.auth.fail = 'exchange';
    expect(await s.link(CODE_A)).toMatchObject({ ok: false, reason: 'unavailable' });
    s.auth.fail = undefined;
    s.push.failRegister = true;
    expect(await s.link(CODE_A)).toMatchObject({ ok: false, reason: 'push' });
    expect(s.account()).toEqual([]);
    expect(s.push.listens).toEqual([]);
    expect(s.core.state().linking).toBe(false);
  });

  it('[AK Fehler] ein Fehler der bestehenden Kopplung bleibt ohne Folgen für sie', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.auth.fail = 'exchange';
    expect(await s.link(CODE_A)).toMatchObject({ ok: false });
    expect(s.account()[0]).toMatchObject({ steamId: '76561190000000011', status: 'active' });
    expect(s.push.live).toHaveLength(1);
  });

  it('[AK Verlauf] Server und Geräte aus Facepunchs Verlauf werden übernommen und der erste Server verbunden', async () => {
    const s = setup();
    s.auth.historyEntries = [
      {
        id: 'h2',
        at: 2,
        title: '',
        message: '',
        body: { id: 'relay-1', type: 'entity', entityId: '9', entityType: 2, entityName: 'Alarm' },
      },
      { id: 'h1', at: 1, title: '', message: '', body: serverPush('x', 'relay-1', 'Server Eins').body },
    ];
    await s.link(CODE_A);
    await until(() => s.core.state().connection.connected, 'verbunden');
    const state = s.core.state();
    expect(state.servers).toEqual([
      { id: 1, relayId: 'relay-1', name: 'Server Eins', devices: 1, accounts: 1, active: true },
    ]);
    expect(state.connection).toEqual({ connected: true, text: 'verbunden' });
    expect(s.relay.open[0]).toMatchObject({ serverId: 'relay-1', token: 'token-A-geheim', playerToken: '-12345' });
  });

  it('[AK Verlauf] ist der Verlauf nicht lesbar, gilt die Kopplung trotzdem', async () => {
    const s = setup();
    s.auth.fail = 'history';
    expect(await s.link(CODE_A)).toMatchObject({ ok: true });
    expect(s.account()).toHaveLength(1);
  });
});

describe('RCP-0029 Pushes', () => {
  it('[AK Pairing] Server und Gerät aus dem Spiel erscheinen ohne Neustart', async () => {
    const s = setup();
    await s.link(CODE_A);
    const before = s.changes();
    const { onPush } = s.push.live[0]!;
    onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    onPush({
      id: 'p2',
      channel: 'pairing',
      title: '',
      message: '',
      body: { id: 'relay-1', type: 'entity', entityId: '7', entityType: 1, entityName: 'Licht' },
    });
    expect(s.core.state().servers).toEqual([
      { id: 1, relayId: 'relay-1', name: 'Server Eins', devices: 1, accounts: 1, active: true },
    ]);
    expect(s.changes()).toBeGreaterThan(before);
    expect(s.account()[0]!.pushIds).toEqual(['p1', 'p2']);
    expect(s.logs.join('\n')).toContain('Server gekoppelt: Server Eins');
  });

  it('[AK Pairing] derselbe Push zweimal zählt einmal; andere Kanäle ändern nichts an den Servern', async () => {
    const s = setup();
    await s.link(CODE_A);
    const { onPush } = s.push.live[0]!;
    onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    onPush(serverPush('p1', 'relay-2', 'Server Zwei'));
    onPush({ id: 'p3', channel: 'alarm', title: 'Alarm', message: 'Raid', body: { id: 'relay-9', type: 'server' } });
    expect(s.core.state().servers.map((x) => x.name)).toEqual(['Server Eins']);
    expect(s.account()[0]!.pushIds).toEqual(['p1', 'p3']);
  });

  it('[AK Pairing] nach einem Neustart gehen die bekannten Push-IDs an den Empfänger', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    await s.core.stop();
    const again = createDesktopCore({
      db: s.db,
      auth: s.auth,
      push: s.push,
      relay: s.relay,
      now: () => s.time.t,
      log: () => {},
      onChange: () => {},
    });
    again.start();
    expect(s.push.live).toHaveLength(1);
    expect(s.push.live[0]!.persistentIds).toEqual(['p1']);
    await until(() => again.state().connection.connected, 'verbunden nach Neustart');
    await again.stop();
    expect(s.push.live).toHaveLength(0);
    expect(s.relay.open).toHaveLength(0);
  });

  it('[AK Pairing] ein Push des alten Empfängers nach einer neuen Kopplung wird verworfen', async () => {
    const s = setup();
    await s.link(CODE_A);
    const old = s.push.listens[0]!;
    await s.link(CODE_B);
    old.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    expect(s.core.state().servers).toEqual([]);
  });
});

describe('RCP-0029 Erneuern, Wechsel, Ablauf, Entfernen', () => {
  it('[AK Erneuern] derselbe Steam-Account: Server bleiben, neuer Empfänger, alter wird abgemeldet', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    s.time.t += 10 * DAY;
    expect(await s.link(CODE_A)).toMatchObject({ ok: true, expiresAt: T0 + 40 * DAY });
    expect(s.account()).toHaveLength(1);
    expect(s.account()[0]).toMatchObject({ linkedAt: T0, push: { secret: 'creds-geheim-2' }, pushIds: [] });
    expect(s.db.select().from(serverPlayers).all()).toHaveLength(1);
    expect(s.push.live).toHaveLength(1);
    expect(s.push.live[0]!.creds).toEqual({ secret: 'creds-geheim-2' });
    expect(s.push.unregistered).toEqual([{ token: 'token-A-geheim', creds: { secret: 'creds-geheim-1' } }]);
    expect(s.core.state().servers[0]).toMatchObject({ accounts: 1, active: true });
  });

  it('[AK Erneuern] anderer Steam-Account: Spieler-Token des alten sind weg, die Serverliste bleibt', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    await until(() => s.core.state().connection.connected, 'verbunden');
    await s.link(CODE_B);
    expect(s.account()).toHaveLength(1);
    expect(s.account()[0]).toMatchObject({ steamId: '76561190000000022', linkedAt: T0 });
    expect(s.db.select().from(serverPlayers).all()).toEqual([]);
    const state = s.core.state();
    expect(state.servers).toEqual([
      { id: 1, relayId: 'relay-1', name: 'Server Eins', devices: 0, accounts: 0, active: true },
    ]);
    expect(state.connection).toEqual({ connected: false, text: 'keine gültige Kopplung für diesen Server' });
    expect(s.relay.open).toHaveLength(0);
  });

  it('[AK Ablauf] 3 Tage vorher: Hinweis; nach Ablauf: abgelaufen, Push-Empfang und Verbindung enden', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    await until(() => s.core.state().connection.connected, 'verbunden');

    s.time.t = T0 + 30 * DAY - REMINDER_MS - 1;
    s.core.tick();
    expect(s.core.state().account).toMatchObject({ status: 'active', expiresSoon: false });
    s.time.t = T0 + 30 * DAY - REMINDER_MS;
    s.core.tick();
    expect(s.core.state().account).toMatchObject({ status: 'active', expiresSoon: true });
    expect(s.push.live).toHaveLength(1);

    s.time.t = T0 + 30 * DAY;
    const before = s.changes();
    s.core.tick();
    expect(s.account()[0]!.status).toBe('expired');
    expect(s.core.state().account).toMatchObject({ status: 'expired', expiresSoon: false });
    expect(s.push.live).toHaveLength(0);
    expect(s.relay.open).toHaveLength(0);
    expect(s.core.state().connection.connected).toBe(false);
    expect(s.changes()).toBeGreaterThan(before);
    s.core.tick();
    expect(s.logs.filter((l) => l.includes('abgelaufen'))).toHaveLength(1);
  });

  it('[AK Ablauf] eine abgelaufene Kopplung startet beim Start der App keinen Push-Empfang; Erneuern stellt alles wieder her', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    await s.core.stop();
    s.time.t = T0 + 31 * DAY;
    const again = createDesktopCore({
      db: s.db,
      auth: s.auth,
      push: s.push,
      relay: s.relay,
      now: () => s.time.t,
      log: () => {},
      onChange: () => {},
    });
    again.start();
    expect(s.push.live).toHaveLength(0);
    expect(again.state().account).toMatchObject({ status: 'expired' });
    expect(await again.link(async () => CODE_A)).toMatchObject({ ok: true });
    await until(() => again.state().connection.connected, 'wieder verbunden');
    expect(again.state().account).toMatchObject({ status: 'active' });
    await again.stop();
  });

  it('[AK Entfernen] löscht Token und Zugangsdaten, meldet bei Facepunch ab, beendet Empfang und Verbindung; Server bleiben', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.live[0]!.onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    await until(() => s.core.state().connection.connected, 'verbunden');
    expect(await s.core.unlink()).toBe(true);
    expect(s.account()).toEqual([]);
    expect(s.db.select().from(serverPlayers).all()).toEqual([]);
    expect(s.push.live).toHaveLength(0);
    expect(s.relay.open).toHaveLength(0);
    expect(s.push.unregistered).toEqual([{ token: 'token-A-geheim', creds: { secret: 'creds-geheim-1' } }]);
    expect(s.core.state()).toMatchObject({ account: null, servers: [{ name: 'Server Eins', accounts: 0 }] });
    expect(await s.core.unlink()).toBe(false);
  });

  it('[AK Entfernen] scheitert die Abmeldung bei Facepunch, ist die Kopplung trotzdem entfernt', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.failUnregister = true;
    expect(await s.core.unlink()).toBe(true);
    expect(s.account()).toEqual([]);
    expect(s.logs.join('\n')).toContain('Abmeldung von 76561190000000011 fehlgeschlagen');
  });
});

describe('RCP-0029 Server-Auswahl', () => {
  it('[AK Server] ein Klick macht einen anderen Server aktiv und verbindet neu; unbekannte ID ändert nichts', async () => {
    const s = setup();
    await s.link(CODE_A);
    const { onPush } = s.push.live[0]!;
    onPush(serverPush('p1', 'relay-1', 'Server Eins'));
    onPush(serverPush('p2', 'relay-2', 'Server Zwei'));
    await until(() => s.core.state().connection.connected, 'verbunden');
    expect(s.core.state().servers.map((x) => [x.name, x.active])).toEqual([
      ['Server Eins', true],
      ['Server Zwei', false],
    ]);
    expect(s.core.useServer(99)).toBe(false);
    expect(s.core.useServer(2)).toBe(true);
    expect(s.db.select().from(rustState).all()).toContainEqual({ key: 'activeServer', value: 'relay-2' });
    await until(
      () => s.relay.open.length === 1 && s.relay.open[0]!.serverId === 'relay-2',
      'Verbindung zu Server Zwei',
    );
    await until(() => s.core.state().connection.connected, 'verbunden');
    expect(s.core.state().servers.map((x) => x.active)).toEqual([false, true]);
  });
});

describe('RCP-0029 Probe-Daten', () => {
  it('[AK Probemodus] Anmeldeseite, Rücksprung, Kopplung, Pairing und Verbindung ohne Netz nach außen', async () => {
    const fake = await createFakePorts({ pushDelayMs: 10 });
    try {
      const page = await (await fetch(fake.auth.loginUrl())).text();
      const href = /href="([^"]+)"/.exec(page)![1]!;
      const go = await fetch(new URL(href, fake.auth.loginUrl()), { redirect: 'manual' });
      expect(go.status).toBe(302);
      const back = new URL(go.headers.get('location')!, fake.auth.loginUrl()).toString();
      expect(isLoginReturn(back, fake.returnUrl)).toBe(true);

      const db = openDb(':memory:');
      const core = createDesktopCore({ db, ...fake, log: () => {}, onChange: () => {} });
      expect(await core.link(async () => back)).toMatchObject({ ok: true, steamName: 'Probe-Spieler' });
      await until(() => core.state().connection.connected, 'Probe verbunden');
      expect(core.state()).toMatchObject({
        account: { steamId: FAKE_STEAM_ID, status: 'active' },
        servers: [{ name: FAKE_SERVER, devices: 4, accounts: 1, active: true }],
      });
      expect(db.select().from(servers).all()).toHaveLength(1);
      // RCP-0031: die Probe koppelt vier Geräte
      expect(db.select().from(devices).all()).toHaveLength(4);
      expect(await core.link(async () => `${fake.returnUrl}#code=falsch-000000000000000000`)).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
      expect(FAKE_CODE).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      await core.stop();
    } finally {
      fake.stop();
    }
  });

  it('[AK Probemodus] der Hauptprozess nutzt die Probe-Daten nur ungepackt und nur mit RC_DESKTOP_FAKE=1', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('../apps/desktop/src/main/index.ts', import.meta.url), 'utf8');
    expect(main).toContain("const fake = !app.isPackaged && process.env.RC_DESKTOP_FAKE === '1';");
  });
});

describe('RCP-0029 Login-Fenster (statisch aus den Quellen)', () => {
  it('[AK Login-Fenster] Sitzung ohne persist (seit RCP-0060 geteilt), Sandbox, kein Node, kein Preload, keine neuen Fenster', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../apps/desktop/src/main/login.ts', import.meta.url), 'utf8');
    const shared = readFileSync(new URL('../apps/desktop/src/main/login-session.ts', import.meta.url), 'utf8');
    // RCP-0060: die Sitzung nur im Speicher teilen sich die Anmeldefenster (`login-session.ts`)
    expect(src).toContain('const ses = loginSession();');
    expect(shared).toContain('session.fromPartition(`rc-login-');
    expect(src + shared).not.toContain('persist:');
    expect(src).toContain('sandbox: true');
    expect(src).toContain('contextIsolation: true');
    expect(src).toContain('nodeIntegration: false');
    expect(src).not.toContain('preload');
    expect(src).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))");
    // geleert wird die geteilte Sitzung beim Abmelden und bei „Kopplung entfernen“, nicht beim Schließen des Fensters
    expect(shared).toContain('clearStorageData');
  });
});
