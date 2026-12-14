// RCP-0057, App-Seite: „Server einrichten“ (`companion-setup.ts`). Modul-Tests mit dem unechten Server des
// Probe-Modus; dazu die echte App (`createDesktopCore` mit eigener Rust+-Kopplung, echtes `companionApi`) gegen den
// echten Companion-Server auf 127.0.0.1 hinter einem mitschreibenden Proxy: gesendet wird der Code des Fensters, nie
// das eigene gespeicherte Token der App.
// RCP-0061: kein Geräte-Token von Hand mehr; die Modul-Tests melden sich per Steam am unechten Server an, die echte
// App bekommt ein Token der Kommandozeile als gespeicherte Steam-Anmeldung (geprüft wird der Port `companionApi`).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { CompanionError, companionApi, type CompanionApi } from '../apps/desktop/src/main/companion-api.js';
import { createCompanionSetup, EXPIRY_HINT_MS, SETUP_POLL_MS } from '../apps/desktop/src/main/companion-setup.js';
import { createCompanion } from '../apps/desktop/src/main/companion.js';
import { createDesktopCore, LOCAL_OWNER } from '../apps/desktop/src/main/core.js';
import { createFakeCompanion, FAKE_CODE, FAKE_COMPANION } from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, rustState } from '../packages/core/src/db/schema.js';
import { LOGIN_RETURN_URL } from '../packages/core/src/rustplus/facepunch.js';
import {
  RustPlusError,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';
import { ALICE, BOB, harness, T0 } from './helpers/companion-login.js';

const DAY = 24 * 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const returned = (code: string) => `${LOGIN_RETURN_URL}#code=${code}`;

/** Modul mit dem unechten Server; `wrap` ersetzt einzelne Wege */
function setup(o: { wrap?: (api: CompanionApi) => CompanionApi; window?: () => Promise<string | null> } = {}) {
  const time = { t: T0 };
  const db = openDb(':memory:');
  const logs: string[] = [];
  const server = createFakeCompanion(() => time.t);
  const links: [string, boolean][] = [];
  const api = (address: string, token: string): CompanionApi => {
    const inner = server.api(address, token);
    const counted: CompanionApi = {
      ...inner,
      setupLink: (code, allowOther) => {
        links.push([code, allowOther]);
        return inner.setupLink!(code, allowOther);
      },
    };
    return o.wrap ? o.wrap(counted) : counted;
  };
  let changes = 0;
  const log = (area: string, text: string) => logs.push(`${area}: ${text}`);
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log,
    api,
    active: () => undefined,
    onEvent: () => {},
    onChange: () => {},
    login: server.login,
  });
  /** Anmeldung per Steam am unechten Server (gestelltes Fenster) */
  const signIn = () => companion.login(FAKE_COMPANION.address, 'PC');
  const windows: number[] = [];
  const setupModule = createCompanionSetup({
    access: () => companion.setupAccess(),
    configured: () => companion.configured(),
    window:
      o.window ??
      (async () => {
        windows.push(time.t);
        return returned(FAKE_CODE);
      }),
    now: () => time.t,
    log,
    onChange: () => void changes++,
  });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await sleep(5);
  };
  return { time, db, logs, server, companion, signIn, setup: setupModule, links, windows, settle };
}

describe('RCP-0057 E: „Server einrichten“ in der App (unechter Server)', () => {
  it('[AK E] ohne Server: role off; angemeldet per Steam: Betreiber mit Accounts, Servern, Verbindung, Ablauf-Hinweis', async () => {
    const s = setup();
    expect(s.setup.state().role).toBe('off');
    expect((await s.signIn()).ok).toBe(true);
    expect(s.setup.state().role).toBe('unknown');
    await s.settle();
    const st = s.setup.state();
    expect(st).toMatchObject({ role: 'operator', piscord: true, busy: null, canLink: true, problem: null });
    // Dresh aus Piscord läuft in 5 Tagen ab: Hinweis (7 Tage vorher)
    expect(st.accounts).toEqual([
      expect.objectContaining({
        steamName: 'Dresh',
        steamId: '7656…0002',
        main: true,
        via: 'piscord',
        expiresSoon: true,
      }),
    ]);
    expect(st.servers.map((x) => [x.name, x.active])).toEqual([
      [expect.stringContaining('Probe'), true],
      ['Probe-Server 2 | Vanilla', false],
    ]);
    expect(st.connection).toMatchObject({ connected: true, reason: null });
    // volle SteamIDs gehen nicht an die Oberfläche
    expect(JSON.stringify(st)).not.toContain(FAKE_COMPANION.bot);
    expect(EXPIRY_HINT_MS).toBe(7 * DAY);
    // höchstens alle 30 s eine Anfrage
    const before = s.server.requests();
    s.setup.state();
    s.setup.state();
    await s.settle();
    expect(s.server.requests()).toBe(before);
    s.time.t += SETUP_POLL_MS;
    s.setup.state();
    await s.settle();
    expect(s.server.requests()).toBe(before + 1);
  });

  it('[AK E] Nicht-Betreiber: nur der Hinweis; Koppeln geht nicht, kein Fenster', async () => {
    const notOperator = () =>
      Promise.reject(new CompanionError('refused', { status: 403, code: 'not_operator', text: 'nur Betreiber' }));
    const s = setup({ wrap: (api) => ({ ...api, setup: notOperator, setupLink: notOperator }) });
    await s.signIn();
    s.setup.state();
    await s.settle();
    expect(s.setup.state()).toMatchObject({ role: 'notOperator', accounts: [], servers: [], connection: null });
    expect(await s.setup.link(false)).toMatchObject({ ok: false });
    expect(s.windows).toEqual([]);
  });

  it('[AK B/E] Koppeln: Fenster, Code genau einmal an den Server, nichts gespeichert, nichts im Log oder Stand', async () => {
    const s = setup();
    await s.signIn();
    await s.setup.refresh();
    const r = await s.setup.link(false);
    expect(r).toMatchObject({ ok: true });
    expect(r.text).toContain('Probe-Spieler');
    expect(s.links).toEqual([[FAKE_CODE, false]]);
    expect(s.server.setupLinks()).toEqual({ links: 1, allCodes: true, sawToken: false, botCodes: 0, extraFields: 0 });
    await s.settle();
    const st = s.setup.state();
    expect(st.accounts.map((a) => [a.steamName, a.via])).toEqual([
      ['Dresh', 'piscord'],
      ['Probe-Spieler', 'app'],
    ]);
    const stored = JSON.stringify(s.db.select().from(rustState).all());
    for (const text of [JSON.stringify(st), JSON.stringify(r), s.logs.join('\n'), stored]) {
      expect(text).not.toContain(FAKE_CODE);
      expect(text).not.toContain('#code=');
    }
    // Abbruch im Fenster: nichts an den Server
    const closed = setup({ window: async () => null });
    await closed.signIn();
    expect(await closed.setup.link(false)).toEqual({ ok: false, text: 'Abgebrochen.' });
    expect(closed.links).toEqual([]);
    // Rücksprung ohne gültigen Code: nichts an den Server
    const broken = setup({ window: async () => returned('kurz') });
    await broken.signIn();
    expect((await broken.setup.link(false)).ok).toBe(false);
    expect(broken.links).toEqual([]);
  });

  it('[AK B] anderer Account: Hinweis mit Bestätigung; mit „Anderen Account koppeln“ gekoppelt', async () => {
    let first = true;
    const s = setup({
      wrap: (api) => ({
        ...api,
        setupLink: (code, allowOther) => {
          if (first && !allowOther) {
            first = false;
            return Promise.reject(
              new CompanionError('refused', { status: 403, code: 'other_account', text: 'anderer Account' }),
            );
          }
          return api.setupLink!(code, allowOther);
        },
      }),
    });
    await s.signIn();
    const r = await s.setup.link(false);
    expect(r).toMatchObject({ ok: false, other: true });
    expect(r.text).toContain('Anderen Account koppeln');
    expect(await s.setup.link(true)).toMatchObject({ ok: true });
    // die erste Übergabe lehnte der (gestellte) Server ab, die zweite trug die Bestätigung
    expect(s.links).toEqual([[FAKE_CODE, true]]);
  });

  it('[AK C] Haupt-Account, aktiver Server, Entkoppeln; Text beim Wechsel sagt, was er bewirkt', async () => {
    const s = setup();
    await s.signIn();
    await s.setup.refresh();
    await s.setup.link(false);
    const probe = s.setup.state().accounts.find((a) => a.via === 'app')!;
    expect((await s.setup.setMain(probe.id)).ok).toBe(true);
    expect(s.setup.state().accounts.find((a) => a.main)!.id).toBe(probe.id);
    const two = s.setup.state().servers.find((x) => !x.active)!;
    const use = await s.setup.setServer(two.id);
    expect(use.ok).toBe(true);
    expect(use.text).toContain('Piscord zeigt jetzt diesen Server');
    expect(use.text).toContain('Team');
    expect(s.setup.state().servers.find((x) => x.id === two.id)!.active).toBe(true);
    // Probe-Spieler hat kein Spieler-Token für Server 2
    expect(await s.setup.setMain(probe.id)).toMatchObject({ ok: false });
    expect((await s.setup.unlink(probe.id)).ok).toBe(true);
    expect(s.setup.state().accounts.map((a) => a.steamName)).toEqual(['Dresh']);
  });

  it('[AK E] Brücke: nur das Hauptfenster; Antworten ohne Code', async () => {
    const s = setup();
    await s.signIn();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let viewer: string | undefined = 'main';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => viewer,
      trusted: () => viewer !== undefined,
      serverSetup: s.setup,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(await call(CHANNELS.serverSetupLink, 'ja')).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    expect(await call(CHANNELS.serverSetupUnlink, '1')).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    const answers = [await call(CHANNELS.serverSetupLink, false), await call(CHANNELS.serverSetup)];
    await s.settle();
    answers.push(await call(CHANNELS.serverSetup));
    expect(answers[0]).toMatchObject({ ok: true });
    expect(JSON.stringify(answers)).not.toContain(FAKE_CODE);
    viewer = 'minimap';
    for (const c of [
      CHANNELS.serverSetup,
      CHANNELS.serverSetupLink,
      CHANNELS.serverSetupUnlink,
      CHANNELS.serverSetupMain,
      CHANNELS.serverSetupServer,
    ]) {
      expect(await call(c, c === CHANNELS.serverSetupLink ? false : 1), c).toEqual({
        ok: false,
        text: 'Nur im Hauptfenster.',
      });
    }
    viewer = undefined;
    expect(() => call(CHANNELS.serverSetup)).toThrow('Aufruf nicht erlaubt');
    expect(s.links).toHaveLength(1);
  });
});

// --- echte App gegen den echten Server ---

/** Proxy auf 127.0.0.1, der jede Anfrage samt Rumpf mitschreibt */
async function recordingProxy(target: () => string) {
  const seen: { method: string; path: string; body: string; auth: string }[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      seen.push({
        method: req.method ?? '',
        path: req.url ?? '',
        body: body.toString('utf8'),
        auth: String(req.headers.authorization ?? ''),
      });
      const up = new URL(target());
      const forward = http.request(
        { host: up.hostname, port: up.port, method: req.method, path: req.url, headers: req.headers },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      forward.on('error', () => res.writeHead(502).end());
      forward.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

describe('RCP-0057: echte App mit eigener Kopplung gegen den echten Companion-Server', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('[AK B] gesendet wird der Code des Fensters, nie das gespeicherte Token der App; nichts davon bleibt in der App', async () => {
    const APP_CODE = 'APP-EIGENE-ANMELDUNG-aaaaaaaaaaaa';
    const APP_TOKEN = 'APP-EIGENES-RUSTPLUS-TOKEN-geheim';
    const SERVER_CODE = 'SERVER-ANMELDUNG-bbbbbbbbbbbbbbbb';
    const SERVER_TOKEN = 'SERVER-RUSTPLUS-TOKEN-geheim';
    // Companion-Server: koppelt mit dem Code (gestelltes Facepunch)
    const serverAuth: RustPlusAuth = {
      loginUrl: () => 'https://login.example.invalid/',
      exchange: async (input) => {
        if (input !== SERVER_CODE) throw new RustPlusError('CODE_INVALID', 'ungültig');
        return { steamId: ALICE, token: SERVER_TOKEN, expiresAt: T0 + 14 * DAY };
      },
      steamName: async () => 'Alice',
      history: async () => [],
    };
    const serverPush: RustPlusPush = {
      register: async () => ({ push: 'SERVER-PUSH-geheim' }),
      unregister: async () => {},
      listen: async () => ({ stop: async () => {} }),
    };
    const h = await harness({
      auth: serverAuth,
      push: serverPush,
      relay: { connect: () => ({ request: async () => ({}), close() {} }) },
      setup: true,
    });
    closers.push(h.close);
    const proxy = await recordingProxy(() => h.base);
    closers.push(proxy.close);

    // Die App: eigene Rust+-Kopplung (eigenes Token in der Datenbank), echtes companionApi über den Proxy
    const time = { t: T0 };
    const db = openDb(':memory:');
    const appLogs: string[] = [];
    const appAuth: RustPlusAuth = {
      loginUrl: () => 'https://login.example.invalid/',
      exchange: async (input) => {
        if (!input.includes(APP_CODE)) throw new RustPlusError('CODE_INVALID', 'ungültig');
        return { steamId: BOB, token: APP_TOKEN, expiresAt: T0 + 30 * DAY };
      },
      steamName: async () => 'Bob',
      history: async () => [],
    };
    const appPush: RustPlusPush = {
      register: async () => ({ push: 'APP-PUSH-geheim' }),
      unregister: async () => {},
      listen: async (_c: unknown, _o: unknown, _cb: (p: PushNotification) => void) => ({ stop: async () => {} }),
    };
    const appRelay: RustPlusRelay = {
      connect: (_o, events) => {
        queueMicrotask(() => events.status('connecting'));
        return { request: async () => ({}), close() {} };
      },
    };
    let windowCalls = 0;
    const core = createDesktopCore({
      db,
      auth: appAuth,
      push: appPush,
      relay: appRelay,
      log: (area, text) => appLogs.push(`${area}: ${text}`),
      now: () => time.t,
      onChange: () => {},
      companionApi: (address, token) => companionApi(address, token),
      companionSetupWindow: async () => {
        windowCalls++;
        return returned(SERVER_CODE);
      },
    });
    expect((await core.link(async () => returned(APP_CODE))).ok).toBe(true);
    expect(db.select().from(accounts).get()).toMatchObject({ fingerprint: LOCAL_OWNER, token: APP_TOKEN });
    // Token der Kommandozeile (gilt am Server als Betreiber) als gespeicherte Anmeldung der App
    createStore(db).write('desktopServerToken', { address: proxy.base, token: h.cli, via: 'steam', steamId: BOB });
    await core.serverSetup.refresh();
    expect(core.serverSetup.state().role).toBe('operator');
    const r = await core.serverSetup.link(false);
    expect(r).toMatchObject({ ok: true });
    expect(windowCalls).toBe(1);
    const linkCalls = proxy.seen.filter((x) => x.path === '/api/v1/setup/accounts');
    expect(linkCalls).toHaveLength(1);
    expect(linkCalls[0]!.method).toBe('POST');
    expect(JSON.parse(linkCalls[0]!.body)).toEqual({ code: SERVER_CODE, allowOther: false });
    // nichts an den Server trägt das eigene Token, die eigene Anmeldung oder die eigenen Push-Daten der App
    for (const x of proxy.seen) {
      for (const own of [APP_TOKEN, APP_CODE, 'APP-PUSH-geheim']) {
        expect(`${x.path} ${x.body} ${x.auth}`).not.toContain(own);
      }
      // der Code steht nie in einer Adresse
      expect(x.path).not.toContain(SERVER_CODE);
    }
    // der Server hat gekoppelt; die App hat nichts davon gespeichert und nichts geloggt
    await sleep(20);
    expect(core.serverSetup.state().accounts.map((a) => [a.steamName, a.via])).toEqual([['Alice', 'app']]);
    const dump = JSON.stringify(db.$client.prepare('SELECT * FROM rust_state').all());
    for (const text of [dump, appLogs.join('\n'), JSON.stringify(core.serverSetup.state())]) {
      expect(text).not.toContain(SERVER_CODE);
      expect(text).not.toContain(SERVER_TOKEN);
    }
    expect(JSON.stringify(db.select().from(accounts).all())).not.toContain(SERVER_TOKEN);
    for (const s of [SERVER_CODE, SERVER_TOKEN, 'SERVER-PUSH-geheim', ALICE])
      expect(h.logs.join('\n')).not.toContain(s);
    await core.stop();
  });
});
