// RCP-0069: Die Kopplung schont Facepunch: bestehendes Gerät wiederverwenden, Sperre nach HTTP 423/429.
// Facepunch, Google, Expo, Push und Relay sind gestellt; keine Anfrage nach außen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopCore, LINK_LOCK_KEY } from '../apps/desktop/src/main/core.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, rustState } from '../packages/core/src/db/schema.js';
import { FacepunchPush, retryAfter } from '../packages/core/src/rustplus/facepunch.js';
import {
  createLinkLock,
  LINK_LOCK_BASE_MS,
  LINK_LOCK_MAX_MS,
  lockText,
  waitText,
  type LinkLockState,
} from '../packages/core/src/rustplus/linklock.js';
import {
  RustPlusError,
  sameDevice,
  type PushCredentials,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';
import { ALICE, harness, signIn, T0 as SERVER_T0 } from './helpers/companion-login.js';

let fcmCalls = 0;
vi.mock('../packages/core/src/rustplus/fcm.js', () => ({
  registerFcm: async () => {
    fcmCalls++;
    return {
      gcm: { androidId: `android-${fcmCalls}`, securityToken: `FCM-geheim-${fcmCalls}` },
      fcm: { token: `fcmtoken-${fcmCalls}` },
    };
  },
}));

const MIN = 60_000;
const T0 = Date.parse('2026-12-16T10:00:00Z');
const http = (status: number, retryAfterMs?: number) =>
  new RustPlusError('UNAVAILABLE', `companion-rust.facepunch.com: HTTP ${status}`, {
    status,
    ...(retryAfterMs !== undefined && { retryAfterMs }),
  });

describe('RCP-0069 Sperre', () => {
  function lock(saved: LinkLockState | null = null) {
    const time = { t: T0 };
    const box = { saved };
    const make = () => createLinkLock({ now: () => time.t, load: () => box.saved, save: (s) => void (box.saved = s) });
    return { time, box, make, l: make() };
  }

  it('[AK Sperre] 423 und 429 sperren 30 min, jede weitere Ablehnung in Folge das Doppelte, höchstens 6 h', () => {
    const { time, l } = lock();
    expect(l.until()).toBeNull();
    expect(l.rejected(http(423))).toBe(T0 + LINK_LOCK_BASE_MS);
    expect(l.until()).toBe(T0 + 30 * MIN);
    time.t += 30 * MIN;
    expect(l.until()).toBeNull();
    expect(l.rejected(http(429))).toBe(time.t + 60 * MIN);
    time.t += 60 * MIN;
    for (let i = 0; i < 8; i++) {
      const until = l.rejected(http(423))!;
      expect(until - time.t).toBeLessThanOrEqual(LINK_LOCK_MAX_MS);
      time.t = until;
    }
    expect(l.rejected(http(423))! - time.t).toBe(LINK_LOCK_MAX_MS);
  });

  it('[AK Sperre] Retry-After gilt, wenn es länger ist, höchstens 24 h; andere Fehler sperren nicht', () => {
    const { l, time } = lock();
    expect(l.rejected(http(423, 2 * 3_600_000))).toBe(T0 + 2 * 3_600_000);
    time.t += 2 * 3_600_000;
    expect(l.rejected(http(423, 5 * MIN))).toBe(time.t + 60 * MIN);
    const far = lock();
    expect(far.l.rejected(http(429, 7 * 24 * 3_600_000))).toBe(T0 + 24 * 3_600_000);
    const none = lock();
    for (const e of [http(403), http(500), http(400), new RustPlusError('UNAVAILABLE', 'Netz'), new Error('x'), null]) {
      expect(none.l.rejected(e)).toBeNull();
    }
    expect(none.l.until()).toBeNull();
    expect(none.box.saved).toBeNull();
  });

  it('[AK Sperre, Neustart] der Stand wird gespeichert und gilt weiter; Erfolg setzt die Folge zurück', () => {
    const a = lock();
    a.l.rejected(http(423));
    expect(a.box.saved).toEqual({ until: T0 + 30 * MIN, count: 1 });
    const again = a.make();
    expect(again.until()).toBe(T0 + 30 * MIN);
    a.time.t += 31 * MIN;
    // nach Ablauf ohne Erfolg zählt die Folge weiter
    expect(again.rejected(http(423))).toBe(a.time.t + 60 * MIN);
    again.cleared();
    expect(a.box.saved).toBeNull();
    expect(again.until()).toBeNull();
    expect(again.rejected(http(423))).toBe(a.time.t + 30 * MIN);
  });

  it('[AK Sperre] unlesbarer oder unglaubhafter gespeicherter Stand gilt als keine Sperre', () => {
    expect(lock({ until: Number.NaN, count: 1 }).l.until()).toBeNull();
    expect(lock({ until: T0 + MIN, count: 0 }).l.until()).toBeNull();
    expect(lock({ until: T0 + 30 * 24 * 3_600_000, count: 1 }).l.until()).toBeNull();
    expect(lock('müll' as unknown as LinkLockState).l.until()).toBeNull();
    const throwing = createLinkLock({
      now: () => T0,
      load: () => {
        throw new Error('kaputt');
      },
      save: () => undefined,
    });
    expect(throwing.until()).toBeNull();
  });

  it('[AK Texte] Wartezeit in Worten, ohne Aufforderung zum sofortigen neuen Versuch', () => {
    expect(waitText(1)).toBe('in 1 Minute');
    expect(waitText(30 * MIN)).toBe('in 30 Minuten');
    expect(waitText(29 * MIN + 1)).toBe('in 30 Minuten');
    expect(waitText(2 * 3_600_000)).toBe('in 2 Stunden');
    expect(lockText(30 * MIN)).toContain('frühestens in 30 Minuten');
    expect(lockText(30 * MIN)).not.toContain('noch einmal koppeln');
  });

  it('Retry-After: Sekunden oder Datum, sonst ohne Angabe', () => {
    expect(retryAfter('120')).toEqual({ retryAfterMs: 120_000 });
    expect(retryAfter('Wed, 16 Dec 2026 10:10:00 GMT', T0)).toEqual({ retryAfterMs: 10 * MIN });
    expect(retryAfter('Wed, 16 Dec 2026 09:00:00 GMT', T0)).toEqual({});
    for (const h of [null, '', '0', '-5', 'bald', '1e9']) expect(retryAfter(h)).toEqual({});
  });
});

describe('RCP-0069 Gerät wiederverwenden (FacepunchPush)', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Gestelltes Netz: zählt Anfragen je Ziel; `register` liefert der Reihe nach die Statuscodes aus `statuses` */
  function net(statuses: number[] = [], headers: Record<string, string> = {}) {
    fcmCalls = 0;
    const calls = { expo: 0, register: [] as Record<string, unknown>[] };
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (url.startsWith('https://exp.host/')) {
        calls.expo++;
        return new Response(JSON.stringify({ data: { expoPushToken: `ExponentPushToken[${calls.expo}]` } }));
      }
      if (url.endsWith('/api/push/register')) {
        calls.register.push(body);
        const status = statuses[calls.register.length - 1] ?? 200;
        return new Response(status === 200 ? '' : '{"title":"geheimer Antworttext"}', { status, headers });
      }
      throw new Error(`unerwartete Anfrage: ${url}`);
    });
    return calls;
  }
  const DEVICE = {
    androidId: 'android-alt',
    securityToken: 'FCM-geheim-alt',
    expoPushToken: 'ExponentPushToken[alt]',
    deviceId: 'device-alt',
  };

  it('[AK Wiederverwenden] bestehendes Gerät: eine Anfrage an Facepunch, keine an Google und Expo', async () => {
    const calls = net();
    const creds = await new FacepunchPush().register('token-neu', DEVICE);
    expect(creds).toEqual(DEVICE);
    expect(sameDevice(creds, DEVICE)).toBe(true);
    expect([fcmCalls, calls.expo]).toEqual([0, 0]);
    expect(calls.register).toEqual([
      { AuthToken: 'token-neu', DeviceId: 'device-alt', PushKind: 3, PushToken: 'ExponentPushToken[alt]' },
    ]);
  });

  it('[AK Wiederverwenden] ohne oder mit unvollständigen Zugangsdaten entsteht ein neues Gerät', async () => {
    const calls = net();
    const push = new FacepunchPush();
    const a = await push.register('t1');
    const b = await push.register('t2', { secret: 'alt' });
    const c = await push.register('t3', { ...DEVICE, deviceId: '' });
    expect([fcmCalls, calls.expo, calls.register.length]).toEqual([3, 3, 3]);
    expect(new Set([a.deviceId, b.deviceId, c.deviceId]).size).toBe(3);
    expect(sameDevice(a, b)).toBe(false);
  });

  it('[AK Ausweichen] lehnt Facepunch das Gerät selbst ab, entsteht einmal ein neues', async () => {
    for (const status of [400, 404, 409, 410, 422]) {
      const calls = net([status]);
      const creds = await new FacepunchPush().register('token-neu', DEVICE);
      expect([fcmCalls, calls.expo, calls.register.length], String(status)).toEqual([1, 1, 2]);
      expect(creds.deviceId).not.toBe('device-alt');
      expect(calls.register[1]).toMatchObject({ AuthToken: 'token-neu', DeviceId: creds.deviceId });
    }
  });

  it('[AK Ausweichen] bei 403, 423, 429, 5xx kein neues Gerät; der Fehler trägt Statuscode und Retry-After', async () => {
    for (const status of [403, 423, 429, 500]) {
      const calls = net([status], { 'retry-after': '600' });
      const error = await new FacepunchPush().register('token-neu', DEVICE).catch((e: unknown) => e);
      expect(error, String(status)).toBeInstanceOf(RustPlusError);
      expect((error as RustPlusError).info).toEqual({ status, retryAfterMs: 600_000 });
      expect((error as RustPlusError).message).toBe(`companion-rust.facepunch.com: HTTP ${status}`);
      expect((error as RustPlusError).message).not.toContain('geheim');
      expect([fcmCalls, calls.expo, calls.register.length]).toEqual([0, 0, 1]);
    }
  });

  it('[AK Vorrat] ein neues Gerät, das Facepunch nicht annahm, dient dem nächsten Versuch', async () => {
    const calls = net([423, 423, 200]);
    const push = new FacepunchPush();
    await expect(push.register('t1')).rejects.toMatchObject({ info: { status: 423 } });
    await expect(push.register('t2')).rejects.toMatchObject({ info: { status: 423 } });
    const creds = await push.register('t3');
    expect([fcmCalls, calls.expo]).toEqual([1, 1]);
    expect(new Set(calls.register.map((r) => r.DeviceId))).toEqual(new Set([creds.deviceId]));
    // einmal angenommen, ist der Vorrat verbraucht
    await push.register('t4');
    expect([fcmCalls, calls.expo]).toEqual([2, 2]);
  });

  it('[AK Vorrat] ein als Gerät abgelehntes kommt nicht in den Vorrat', async () => {
    const calls = net([400, 200]);
    const push = new FacepunchPush();
    await expect(push.register('t1')).rejects.toMatchObject({ info: { status: 400 } });
    await push.register('t2');
    expect([fcmCalls, calls.expo]).toEqual([2, 2]);
    expect(calls.register[0]!.DeviceId).not.toBe(calls.register[1]!.DeviceId);
  });
});

// --- Desktop-App und Server mit gestellten Ports ---

const CODE_A = 'code-aaaaaaaaaaaaaaaaaaaaaaaa';
const CODE_A2 = 'code-a2aaaaaaaaaaaaaaaaaaaaaa';
const CODE_B = 'code-bbbbbbbbbbbbbbbbbbbbbbbb';
const STEAM_A = '76561190000000011';
const STEAM_B = '76561190000000022';

class FakeAuth implements RustPlusAuth {
  logins = new Map([
    [CODE_A, { steamId: STEAM_A, token: 'token-A-geheim' }],
    [CODE_A2, { steamId: STEAM_A, token: 'token-A2-geheim' }],
    [CODE_B, { steamId: STEAM_B, token: 'token-B-geheim' }],
  ]);
  exchanged = 0;
  failExchange: RustPlusError | undefined;
  constructor(private now: () => number) {}
  loginUrl() {
    return 'https://login.example.invalid/';
  }
  async exchange(input: string) {
    this.exchanged++;
    if (this.failExchange) throw this.failExchange;
    const login = this.logins.get(input);
    if (!login) throw new RustPlusError('CODE_INVALID', 'ungültig');
    return { ...login, expiresAt: this.now() + 14 * 24 * 3_600_000 };
  }
  async steamName() {
    return 'Alice';
  }
  async history() {
    return [];
  }
}

/** Push wie die echte Umsetzung: ein bestehendes Gerät wird wiederverwendet, sonst entsteht ein neues */
class FakePush implements RustPlusPush {
  calls: { token: string; reuse: PushCredentials | undefined }[] = [];
  unregistered: PushCredentials[] = [];
  listens: { creds: PushCredentials; persistentIds: string[]; onPush: (p: PushNotification) => void }[] = [];
  fail: RustPlusError | undefined;
  private n = 0;
  async register(token: string, reuse?: PushCredentials) {
    this.calls.push({ token, reuse });
    if (this.fail) throw this.fail;
    return reuse ? { ...reuse } : { deviceId: `device-${++this.n}`, securityToken: `FCM-geheim-${this.n}` };
  }
  async unregister(_token: string, creds: PushCredentials) {
    this.unregistered.push(creds);
  }
  async listen(creds: PushCredentials, opts: { persistentIds: string[] }, onPush: (p: PushNotification) => void) {
    this.listens.push({ creds, persistentIds: [...opts.persistentIds], onPush });
    return { stop: async () => undefined };
  }
}

class FakeRelay implements RustPlusRelay {
  connect(): RelayConnection {
    return { request: async () => ({}), close: () => undefined };
  }
}

describe('RCP-0069 Desktop-App', () => {
  function setup(db = openDb(':memory:'), time = { t: T0 }) {
    const now = () => time.t;
    const auth = new FakeAuth(now);
    const push = new FakePush();
    const logs: string[] = [];
    const core = createDesktopCore({
      db,
      auth,
      push,
      relay: new FakeRelay(),
      now,
      log: (area, text) => logs.push(`${area}: ${text}`),
      onChange: () => undefined,
    });
    let windows = 0;
    const link = (code: string) =>
      core.link(async () => {
        windows++;
        return code;
      });
    const row = () => db.select().from(accounts).all()[0];
    return { db, time, auth, push, logs, core, link, row, windows: () => windows };
  }

  it('[AK Wiederverwenden] Erneuern desselben Accounts meldet das bestehende Gerät neu an, ohne Abmelden', async () => {
    const s = setup();
    expect(await s.link(CODE_A)).toMatchObject({ ok: true });
    expect(s.push.calls[0]!.reuse).toBeUndefined();
    s.push.listens[0]!.onPush({ id: 'push-1', channel: 'x', title: '', message: '', body: {} });
    expect(s.row()!.pushIds).toEqual(['push-1']);

    expect(await s.link(CODE_A2)).toMatchObject({ ok: true });
    expect(s.push.calls[1]).toEqual({
      token: 'token-A2-geheim',
      reuse: { deviceId: 'device-1', securityToken: 'FCM-geheim-1' },
    });
    expect(s.push.unregistered).toEqual([]);
    expect(s.row()).toMatchObject({ token: 'token-A2-geheim', push: { deviceId: 'device-1' }, pushIds: ['push-1'] });
    // der neue Empfang kennt die schon zugestellten Pushes
    expect(s.push.listens.at(-1)!.persistentIds).toEqual(['push-1']);
  });

  it('[AK Wiederverwenden] ein anderer Steam-Account bekommt ein eigenes Gerät, das alte wird abgemeldet', async () => {
    const s = setup();
    await s.link(CODE_A);
    expect(await s.link(CODE_B)).toMatchObject({ ok: true });
    expect(s.push.calls[1]!.reuse).toBeUndefined();
    expect(s.push.unregistered).toEqual([{ deviceId: 'device-1', securityToken: 'FCM-geheim-1' }]);
    expect(s.row()).toMatchObject({ steamId: STEAM_B, push: { deviceId: 'device-2' }, pushIds: [] });
  });

  it('[AK Sperre] nach 423 bei der Registrierung: kein Fenster, keine Anfrage, bis die Zeit um ist', async () => {
    const s = setup();
    s.push.fail = http(423);
    const first = await s.link(CODE_A);
    expect(first).toMatchObject({ ok: false, reason: 'locked' });
    expect((first as { text: string }).text).toContain('frühestens in 30 Minuten');
    expect((first as { text: string }).text).not.toContain('noch einmal koppeln');
    expect(s.row()).toBeUndefined();
    expect([s.windows(), s.auth.exchanged, s.push.calls.length]).toEqual([1, 1, 1]);

    s.time.t += 10 * MIN;
    const second = await s.link(CODE_A);
    expect(second).toMatchObject({ ok: false, reason: 'locked' });
    expect((second as { text: string }).text).toContain('frühestens in 20 Minuten');
    expect([s.windows(), s.auth.exchanged, s.push.calls.length]).toEqual([1, 1, 1]);
    expect(s.core.state().linking).toBe(false);

    s.time.t += 20 * MIN;
    s.push.fail = undefined;
    expect(await s.link(CODE_A)).toMatchObject({ ok: true });
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .find((r) => r.key === LINK_LOCK_KEY)?.value,
    ).toBe('null');
  });

  it('[AK Sperre] auch 429 beim Einlösen des Logins sperrt; 403 und 5xx nicht', async () => {
    const s = setup();
    s.auth.failExchange = http(403);
    expect(await s.link(CODE_A)).toMatchObject({ ok: false, reason: 'unavailable' });
    s.auth.failExchange = undefined;
    s.push.fail = http(500);
    const failed = await s.link(CODE_A);
    expect(failed).toMatchObject({ ok: false, reason: 'push' });
    expect((failed as { text: string }).text).not.toContain('noch einmal koppeln');
    s.push.fail = undefined;
    s.auth.failExchange = http(429, 90 * MIN);
    const locked = await s.link(CODE_A);
    expect(locked).toMatchObject({ ok: false, reason: 'locked' });
    expect((locked as { text: string }).text).toContain('frühestens in 2 Stunden');
  });

  it('[AK Sperre, Neustart] die Sperre gilt nach einem Neustart weiter; das Log nennt nur Status und Wartezeit', async () => {
    const s = setup();
    await s.link(CODE_A);
    s.push.fail = http(423);
    expect(await s.link(CODE_A2)).toMatchObject({ ok: false, reason: 'locked' });
    // die bestehende Kopplung bleibt unberührt
    expect(s.row()).toMatchObject({ token: 'token-A-geheim', status: 'active' });
    const log = s.logs.join('\n');
    expect(log).toContain('HTTP 423');
    expect(log).toContain('nächster Kopplungsversuch frühestens in 30 Minuten');
    expect(log).not.toContain('geheim');

    const again = setup(s.db, s.time);
    expect(await again.link(CODE_A2)).toMatchObject({ ok: false, reason: 'locked' });
    expect([again.windows(), again.auth.exchanged, again.push.calls.length]).toEqual([0, 0, 0]);
  });
});

describe('RCP-0069 Companion-Server', () => {
  async function server() {
    const time = { t: SERVER_T0 };
    const auth = new FakeAuth(() => time.t);
    auth.logins.set(CODE_A, { steamId: ALICE, token: 'token-A-geheim' });
    auth.logins.set(CODE_A2, { steamId: ALICE, token: 'token-A2-geheim' });
    const push = new FakePush();
    const h = await harness({ auth, push, relay: new FakeRelay(), setup: true });
    Object.defineProperty(time, 't', { get: () => h.time.t, set: (v: number) => void (h.time.t = v) });
    const token = await signIn(h, ALICE);
    expect(h.users.setOperator(ALICE, true)).toBe('changed');
    const link = (code: string) =>
      h.call('POST', '/api/v1/setup/accounts', { auth: `Bearer ${token}`, body: { code, allowOther: false } });
    return { h, auth, push, link };
  }

  it('[AK API] 423 von Facepunch: 423 link_locked mit Retry-After, danach wird kein Code eingelöst', async () => {
    const { h, auth, push, link } = await server();
    push.fail = http(423);
    const first = await link(CODE_A);
    expect([first.status, first.json!.error]).toEqual([423, 'link_locked']);
    expect(first.headers.get('retry-after')).toBe('1800');
    expect(JSON.stringify(first.json)).not.toContain('noch einmal');

    h.time.t += 10 * MIN;
    push.fail = undefined;
    const second = await link(CODE_A2);
    expect([second.status, second.json!.error]).toEqual([423, 'link_locked']);
    expect(second.headers.get('retry-after')).toBe('1200');
    expect([auth.exchanged, push.calls.length]).toEqual([1, 1]);
    const log = h.logs.join('\n');
    expect(log).toContain('nächster Kopplungsversuch frühestens in 30 Minuten');
    expect(log).not.toContain('geheim');

    h.time.t += 20 * MIN;
    const third = await link(CODE_A2);
    expect([third.status, third.json!.result]).toEqual([201, 'linked']);
  });

  it('[AK Wiederverwenden] Erneuern am Server meldet dasselbe Gerät neu an, ohne Abmelden', async () => {
    const { h, push, link } = await server();
    expect((await link(CODE_A)).status).toBe(201);
    h.time.t += 61 * MIN;
    const renewed = await link(CODE_A2);
    expect([renewed.status, renewed.json!.result]).toEqual([200, 'renewed']);
    expect(push.calls[1]).toEqual({
      token: 'token-A2-geheim',
      reuse: { deviceId: 'device-1', securityToken: 'FCM-geheim-1' },
    });
    expect(push.unregistered).toEqual([]);
  });
});
