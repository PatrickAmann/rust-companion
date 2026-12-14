// RCP-0045: Nacharbeit aus dem Gesamtreview der Desktop-App. Gemeinsame Drossel für Rust+ (eigene, gestellte Uhr),
// Verfall der Türcodes, gesammelte Meldungen an die Oberfläche, Start und Beenden, Zuordnung der Geräte zum Account.
// Kein Electron; alle Kennungen und Codes sind erfundene Probe-Werte.
// RCP-0061: Hinweis beim Entfernen der Kopplung ohne Battlemetrics-Token.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { describeError, fileLog } from '../apps/desktop/src/main/applog.js';
import { createAutomation } from '../apps/desktop/src/main/automation.js';
import { createBases, WIPE_CONFIRM_MS, type LiveWipe } from '../apps/desktop/src/main/bases.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { createDeviceOwners } from '../apps/desktop/src/main/deviceowners.js';
import { createDevices, DEVICE_GAP_MS, SWITCH_WAIT_MS } from '../apps/desktop/src/main/devices.js';
import { createJournal } from '../apps/desktop/src/main/journal.js';
import { findRustDir, type ClientFiles } from '../apps/desktop/src/main/rustclient.js';
import { createStore, secureDelete } from '../apps/desktop/src/main/settings.js';
import {
  BUCKET_MAX,
  costOf,
  createThrottle,
  isThrottled,
  MAX_WAIT_MS,
  priorityOf,
  QUEUE_MAX,
  REFILL_PER_S,
  RESERVE,
} from '../apps/desktop/src/main/throttle.js';
import { createTimers } from '../apps/desktop/src/main/timers.js';
import { CHANGED_BATCH_MS, createBatcher } from '../apps/desktop/src/main/windows.js';
import { createReloader } from '../apps/desktop/src/renderer/reloader.js';
import type { DeviceSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import {
  baseCodes,
  devices as deviceTable,
  rustState,
  servers as serverTable,
} from '../packages/core/src/db/schema.js';
import {
  RustPlusError,
  type PushNotification,
  type RelayConnection,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '../packages/core/src/rustplus/ports.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const T0 = Date.parse('2026-12-11T12:00:00Z');
const DAY = 24 * 3_600_000;
const CODE = 'code-aaaaaaaaaaaaaaaaaaaaaaaa';
const STEAM_A = '76561190000000021';
const STEAM_B = '76561190000000022';
const ROOT = path.resolve(import.meta.dirname, '..');
const source = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Lässt alles laufen, was ohne Zeitgeber ansteht (Promise-Ketten) */
const settle = () => new Promise<void>((r) => setImmediate(r));

/** Gestellte Uhr mit eigenen Zeitgebern: nichts läuft, bevor der Test die Zeit vorstellt */
function virtualClock(start = T0) {
  let t = start;
  let timers: { at: number; fn: () => void }[] = [];
  const later = (fn: () => void, ms: number) => {
    const entry = { at: t + Math.max(0, ms), fn };
    timers.push(entry);
    return () => void (timers = timers.filter((x) => x !== entry));
  };
  return {
    now: () => t,
    later,
    sleep: (ms: number) => new Promise<void>((r) => void later(r, ms)),
    pending: () => timers.length,
    /** Stellt die Uhr um `ms` vor und ruft fällige Zeitgeber in ihrer Reihenfolge; `each`: nach jedem Schritt */
    async advance(ms: number, each?: () => void) {
      const end = t + ms;
      // was eben angestoßen wurde, stellt seine Zeitgeber erst jetzt
      await settle();
      for (;;) {
        const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((x) => x !== next);
        t = Math.max(t, next.at);
        next.fn();
        await settle();
        each?.();
      }
      t = end;
      await settle();
      each?.();
    },
  };
}

/** Kleinster Stand eines Vorrats (Größe `max`, Nachschub `rate` je Sekunde), aus dem die Anfragen bezahlt werden */
function lowest(sent: { t: number; cost: number }[], max: number, rate: number): number {
  let tokens = max;
  let at = sent[0]?.t ?? 0;
  let min = max;
  for (const s of [...sent].sort((a, b) => a.t - b.t)) {
    tokens = Math.min(max, tokens + ((s.t - at) / 1000) * rate);
    at = s.t;
    tokens -= s.cost;
    min = Math.min(min, tokens);
  }
  return min;
}

type Body = Record<string, unknown>;
const kind = (body: Body) => Object.keys(body).find((k) => k !== 'entityId')!;

/** Unechter `ServerLink` für die Drossel allein: merkt, was wann hinausging */
function fakeLink(clock: { now: () => number }) {
  const state = {
    conn: 1 as number | undefined,
    relayId: 'relay-1',
    sent: [] as { t: number; kind: string; entityId?: number; conn: number | undefined }[],
    /** Antwort je Anfrage; ohne Angabe sofort `{}` */
    answer: undefined as ((body: Body) => Promise<Body>) | undefined,
  };
  const link = {
    active: () => ({ relayId: state.relayId, name: 'Server' }),
    connected: () => state.conn !== undefined,
    connectionId: () => state.conn,
    reason: () => 'nicht verbunden',
    playerId: () => STEAM_A,
    request: async (body: Body) => {
      if (state.conn === undefined) throw new RustPlusError('UNAVAILABLE', 'nicht verbunden');
      state.sent.push({
        t: clock.now(),
        kind: kind(body),
        entityId: body.entityId as number | undefined,
        conn: state.conn,
      });
      return (await state.answer?.(body)) ?? {};
    },
    team: async () => {
      state.sent.push({ t: clock.now(), kind: 'getTeamInfo', conn: state.conn });
      return [];
    },
    use: (n: number) => {
      state.relayId = `relay-${n}`;
      state.conn = (state.conn ?? 0) + 1;
      return `Server ${n}`;
    },
    reselect: () => {},
    forget: () => {},
    store: () => undefined,
    setMain: () => false,
    importHistory: async () => [],
    list: () => [],
    statusLines: () => [],
    stop: () => {},
  } as unknown as ServerLink;
  return { state, link };
}

describe('RCP-0045 M1 Drossel: Kosten, Vorrang, Vorrat', () => {
  it('[M1] Kosten und Klassen je Art der Anfrage', () => {
    expect([
      costOf({ getMap: {} }),
      costOf({ sendTeamMessage: { message: 'x' } }),
      costOf({ cameraInput: {} }),
      costOf({ entityId: 1, getEntityInfo: {} }),
      costOf({ getTeamInfo: {} }),
    ]).toEqual([5, 2, 0.01, 1, 1]);
    expect(
      [
        { entityId: 1, setEntityValue: { value: true } },
        { cameraUnsubscribe: {} },
        { getTeamInfo: {} },
        { getInfo: {} },
        { getTime: {} },
        { cameraSubscribe: {} },
        { cameraInput: {} },
        { sendTeamMessage: {} },
        { getTeamChat: {} },
        { entityId: 1, getEntityInfo: {} },
        { getMapMarkers: {} },
        { getMap: {} },
      ].map(priorityOf),
    ).toEqual([1, 1, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3]);
    // vorsichtiger als das bekannte Kontingent (25, 3 je Sekunde)
    expect(BUCKET_MAX).toBeLessThan(25);
    expect(REFILL_PER_S).toBeLessThan(3);
  });

  it('[M1] mit Vorrat geht eine Anfrage sofort hinaus, noch im selben Aufruf (Abbestellen vor dem Serverwechsel)', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const done = throttle.link.request({ cameraUnsubscribe: {} });
    expect(state.sent.map((s) => s.kind)).toEqual(['cameraUnsubscribe']);
    await expect(done).resolves.toEqual({});
    expect(clock.pending()).toBe(0);
  });

  it('[M1] ein Block von Anfragen überschreitet den Vorrat nie; niedrige Klassen lassen den höheren einen Rest', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const results: string[] = [];
    for (let i = 0; i < QUEUE_MAX; i++) {
      throttle.link.request({ entityId: i, getEntityInfo: {} }).then(
        () => results.push('ok'),
        (e: unknown) => results.push(isThrottled(e) ? e.reason : 'fehler'),
      );
    }
    // Klasse 3 nimmt nur, was über ihrem Rest liegt
    expect(state.sent).toHaveLength(BUCKET_MAX - RESERVE[3]);
    expect(throttle.state().tokens).toBe(RESERVE[3]);
    // Klasse 2 kommt trotzdem sofort durch, bis auf ihren Rest
    void throttle.link.request({ getTeamInfo: {} });
    void throttle.link.request({ getTime: {} });
    expect(state.sent.slice(-2).map((s) => s.kind)).toEqual(['getTeamInfo', 'getTime']);
    // und Klasse 1 nimmt auch den letzten Rest
    void throttle.link.request({ entityId: 7, setEntityValue: { value: true } });
    void throttle.link.request({ entityId: 8, setEntityValue: { value: true } });
    expect(state.sent.slice(-2).map((s) => s.kind)).toEqual(['setEntityValue', 'setEntityValue']);
    expect(throttle.state().tokens).toBe(0);
    await clock.advance(60_000);
    expect(
      lowest(
        state.sent.map((s) => ({ t: s.t, cost: 1 })),
        BUCKET_MAX,
        REFILL_PER_S,
      ),
    ).toBeGreaterThanOrEqual(0);
    // der Rest kam nach und nach durch, im Takt des Nachschubs
    expect(results).toEqual(Array(QUEUE_MAX).fill('ok'));
    const times = state.sent.map((s) => s.t - T0);
    expect(Math.max(...times)).toBeGreaterThan(5_000);
    expect(Math.max(...times)).toBeLessThan(MAX_WAIT_MS[3]);
    expect(clock.pending()).toBe(0);
  });

  it('[M1] eine wartende höhere Klasse geht vor; innerhalb einer Klasse der Reihe nach', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    for (let i = 0; i < BUCKET_MAX; i++) void throttle.link.request({ entityId: 99, setEntityValue: { value: true } });
    state.sent.length = 0;
    void throttle.link.request({ getMapMarkers: {} }).catch(() => undefined);
    void throttle.link.request({ getTeamInfo: {} });
    void throttle.link.request({ getTime: {} });
    void throttle.link.request({ entityId: 1, setEntityValue: { value: true } });
    expect(state.sent).toEqual([]);
    await clock.advance(10_000);
    expect(state.sent.map((s) => s.kind)).toEqual(['setEntityValue', 'getTeamInfo', 'getTime', 'getMapMarkers']);
    // Schalten nach 0,5 s (ein Punkt bei 2 je Sekunde), Marker erst mit Rest für die höheren Klassen
    expect(state.sent.map((s) => s.t - T0)).toEqual([500, 2000, 2500, 4000]);
  });

  it('[M1] Klasse 3 verfällt nach ihrer Frist mit `busy` und geht dann nicht mehr hinaus; die Warteschlange ist begrenzt', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const logs: string[] = [];
    const throttle = createThrottle({
      servers: link,
      now: clock.now,
      log: (a, t) => logs.push(`${a}: ${t}`),
      later: clock.later,
    });
    // Klasse 1 hält den Vorrat dauerhaft leer
    let feeding = true;
    const feed = () => {
      if (!feeding) return;
      void throttle.link.request({ entityId: 1, setEntityValue: { value: true } }).catch(() => undefined);
      void throttle.link.request({ entityId: 1, setEntityValue: { value: true } }).catch(() => undefined);
      clock.later(feed, 500);
    };
    for (let i = 0; i < BUCKET_MAX; i++) void throttle.link.request({ entityId: 1, setEntityValue: { value: true } });
    feed();
    const marker = throttle.link.request({ getMapMarkers: {} });
    const failed = marker.then(
      () => undefined,
      (e: unknown) => e,
    );
    await clock.advance(MAX_WAIT_MS[3] - 100);
    expect(throttle.state().queued[2]).toBe(1);
    await clock.advance(1_200);
    feeding = false;
    const error = await failed;
    expect(isThrottled(error) && error.reason).toBe('busy');
    expect(error).toBeInstanceOf(RustPlusError);
    expect(state.sent.some((s) => s.kind === 'getMapMarkers')).toBe(false);
    // gesammelt im Log, ohne Inhalt der Anfrage
    expect(logs.some((l) => /^rustplus: Drossel: \d+ Anfrage\(n\) verworfen, zuletzt \w+ \(Klasse \d\)$/.test(l))).toBe(
      true,
    );
    await clock.advance(30_000);
    // mehr als QUEUE_MAX der Klasse 3 warten nie: der Überschuss endet sofort
    for (let i = 0; i < BUCKET_MAX; i++) void throttle.link.request({ entityId: 1, setEntityValue: { value: true } });
    const outcomes: string[] = [];
    for (let i = 0; i < QUEUE_MAX + 5; i++) {
      throttle.link.request({ entityId: i, getEntityInfo: {} }).then(
        () => outcomes.push('ok'),
        (e: unknown) => outcomes.push(isThrottled(e) ? e.reason : 'fehler'),
      );
    }
    await settle();
    expect(outcomes).toEqual(Array(5).fill('busy'));
    expect(throttle.state().queued[2]).toBe(QUEUE_MAX);
    throttle.stop();
    await settle();
    expect(clock.pending()).toBe(0);
  });

  it('[M1] Klasse 1 wird nie verworfen, solange sie in ihrer Frist drankommt; danach ein klarer Fehler', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const outcomes: string[] = [];
    // 15 sofort, 6 weitere binnen 3 s (2 je Sekunde), der Rest wartete länger als 3 s
    for (let i = 0; i < BUCKET_MAX + 10; i++) {
      throttle.link.request({ entityId: i, setEntityValue: { value: true } }).then(
        () => outcomes.push('ok'),
        (e: unknown) => outcomes.push(isThrottled(e) ? `${e.reason}: ${e.message}` : 'fehler'),
      );
    }
    await clock.advance(10_000);
    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(BUCKET_MAX + 5);
    expect(outcomes.filter((o) => o !== 'ok')).toEqual(Array(5).fill('busy: Rust+ ausgelastet, Anfrage verworfen'));
    expect(Math.max(...state.sent.map((s) => s.t)) - T0).toBeLessThan(MAX_WAIT_MS[1]);
  });

  it('[M1] Serverwechsel mit voller Warteschlange: Wartende enden mit `changed`, nichts geht an die neue Verbindung', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const outcomes: string[] = [];
    const note = (p: Promise<unknown>) =>
      p.then(
        () => outcomes.push('ok'),
        (e: unknown) => outcomes.push(isThrottled(e) ? e.reason : 'fehler'),
      );
    for (let i = 0; i < BUCKET_MAX; i++) note(throttle.link.request({ entityId: 1, setEntityValue: { value: true } }));
    for (let i = 0; i < 5; i++) note(throttle.link.request({ entityId: 2, setEntityValue: { value: true } }));
    for (let i = 0; i < 10; i++) note(throttle.link.request({ getTeamInfo: {} }));
    for (let i = 0; i < QUEUE_MAX; i++) note(throttle.link.request({ entityId: i, getEntityInfo: {} }));
    expect(throttle.state().queued).toEqual([5, 10, QUEUE_MAX]);
    const before = state.sent.length;
    // die App wechselt den Server: die Hülle beendet die Wartenden sofort
    expect(throttle.link.use(2)).toBe('Server 2');
    await settle();
    expect(throttle.state().queued).toEqual([0, 0, 0]);
    expect(outcomes.filter((o) => o === 'changed')).toHaveLength(5 + 10 + QUEUE_MAX);
    await clock.advance(60_000);
    expect(state.sent).toHaveLength(before);
    expect(state.sent.every((s) => s.conn === 1)).toBe(true);
    expect(clock.pending()).toBe(0);
    // die neue Verbindung arbeitet normal; der Vorrat ist nicht zurückgesetzt, sondern nur nachgefüllt
    await expect(throttle.link.request({ getInfo: {} })).resolves.toEqual({});
    expect(state.sent.at(-1)).toMatchObject({ kind: 'getInfo', conn: 2 });
  });

  it('[M1] bricht das Relay ab (ohne Zutun der App), geht eine wartende Anfrage nicht an die nächste Verbindung', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    for (let i = 0; i < BUCKET_MAX; i++) void throttle.link.request({ entityId: 1, setEntityValue: { value: true } });
    const waiting = throttle.link.request({ getTeamInfo: {} }).then(
      () => 'ok',
      (e: unknown) => (isThrottled(e) ? e.reason : 'fehler'),
    );
    state.conn = undefined;
    await clock.advance(200);
    state.conn = 2;
    await clock.advance(5_000);
    expect(await waiting).toBe('changed');
    expect(state.sent.every((s) => s.conn === 1)).toBe(true);
    // ohne Verbindung meldet der Kern selbst, ohne Kosten
    state.conn = undefined;
    const tokens = throttle.state().tokens;
    await expect(throttle.link.request({ getInfo: {} })).rejects.toThrow('nicht verbunden');
    expect(throttle.state().tokens).toBe(tokens);
  });

  it('[M1] `connected()` zählt die Anfrage `getInfo` des Kerns mit; `stop()` beendet Wartende und räumt den Wecker ab', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    throttle.connected();
    expect(throttle.state().tokens).toBe(BUCKET_MAX - 1);
    for (let i = 0; i < BUCKET_MAX - 1; i++) {
      void throttle.link.request({ entityId: 1, setEntityValue: { value: true } });
    }
    const open = [
      throttle.link.request({ entityId: 2, setEntityValue: { value: true } }),
      throttle.link.team('relay-9'),
    ];
    const outcomes = open.map((p) =>
      p.then(
        () => 'ok',
        (e: unknown) => (isThrottled(e) ? e.reason : 'fehler'),
      ),
    );
    expect(clock.pending()).toBe(1);
    throttle.stop();
    expect(await Promise.all(outcomes)).toEqual(['stopped', 'stopped']);
    expect(clock.pending()).toBe(0);
    const sent = state.sent.length;
    await expect(throttle.link.request({ getInfo: {} })).rejects.toMatchObject({ reason: 'stopped' });
    await clock.advance(10_000);
    expect(state.sent).toHaveLength(sent);
  });

  it('[M1] `team()` (eigene Abfrage zum Alarm, auch über eine Kurzzeitverbindung) zählt wie eine Anfrage', async () => {
    const clock = virtualClock();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    await expect(throttle.link.team('relay-2')).resolves.toEqual([]);
    expect(throttle.state().tokens).toBe(BUCKET_MAX - 1);
    expect(state.sent.map((s) => s.kind)).toEqual(['getTeamInfo']);
  });

  it('[M1] kein Modul fragt am Kern vorbei: nur `core.ts` baut den `ServerLink`, alle Module bekommen die Hülle', () => {
    const dir = path.join(ROOT, 'apps/desktop/src/main');
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const text = readFileSync(path.join(dir, f), 'utf8');
      if (f !== 'core.ts') expect(text, f).not.toMatch(/createServerLink\(/);
      // die Verbindung des Relays öffnet nur der Kern (und die Probe)
      if (f !== 'fake.ts') expect(text, f).not.toMatch(/relay\.connect\(/);
    }
    const core = source('apps/desktop/src/main/core.ts');
    // der ungedrosselte Link dient nur der Drossel selbst und der Nummer der Verbindung in `onConnected`
    const uses = [...core.matchAll(/\bdirect\b[^\n]*/g)].map((m) => m[0].trim());
    expect(uses).toEqual([
      'direct = createServerLink({',
      'direct.connectionId();',
      'direct, now, log, later: opts.later });',
    ]);
    expect(core).toContain('const servers = throttle.link;');
  });
});

type Events = {
  status(s: 'connecting' | 'connected' | 'closed', reason?: string): void;
  broadcast(b: Record<string, unknown>): void;
};

/** Relay für die ganze App: antwortet auf alles sofort und merkt Zeit, Art und Server jeder Anfrage */
class TimedRelay implements RustPlusRelay {
  sent: { t: number; kind: string; entityId?: number; serverId: string; cost: number }[] = [];
  entities = new Map<string, Record<string, unknown>>();
  info: Record<string, unknown> = { players: 1, maxPlayers: 10, mapSize: 4000, seed: 111, wipeTime: 1000 };
  /** Hält die Antwort auf Anfragen dieser Art zurück */
  hold: string | undefined;
  constructor(private readonly now: () => number) {}
  connect(opts: { serverId: string }, events: Events): RelayConnection {
    let closed = false;
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => {
        if (closed) throw new RustPlusError('UNAVAILABLE', 'geschlossen');
        const k = kind(body);
        const entityId = body.entityId === undefined ? undefined : Number(body.entityId);
        this.sent.push({ t: this.now(), kind: k, entityId, serverId: opts.serverId, cost: costOf(body) });
        if (this.hold === k) return new Promise<never>(() => {});
        if (k === 'getInfo') return { info: { ...this.info } };
        if (k === 'getTeamInfo') return { teamInfo: { leaderSteamId: STEAM_A, members: [] } };
        if (k === 'getMapMarkers') return { mapMarkers: { markers: [] } };
        if (k === 'getMap') {
          const jpgImage = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
          return { map: { jpgImage, width: 2500, height: 2500, oceanMargin: 250, monuments: [] } };
        }
        if (k !== 'getEntityInfo' && k !== 'setEntityValue') return {};
        const payload = this.entities.get(`${opts.serverId}:${entityId}`);
        if (!payload) throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');
        if (k === 'setEntityValue') {
          payload.value = (body.setEntityValue as { value: boolean }).value;
          return { success: {} };
        }
        return { entityInfo: { type: 1, payload: { ...payload } } };
      },
      close: () => void (closed = true),
    };
  }
  of(k: string, entityId?: number) {
    return this.sent.filter((s) => s.kind === k && (entityId === undefined || s.entityId === entityId));
  }
}

/** Die ganze App mit gestellter Uhr: Kopplung, ein Server, `count` Geräte (erste Hälfte Schalter, zweite Behälter) */
async function app(o: { devices?: number; steam?: string; history?: () => Record<string, unknown>[] } = {}) {
  const clock = virtualClock();
  const db = openDb(':memory:');
  const relay = new TimedRelay(clock.now);
  let onPush!: (p: PushNotification) => void;
  const who = { steam: o.steam ?? STEAM_A };
  const auth: RustPlusAuth = {
    loginUrl: () => 'https://login.example/',
    exchange: async () => ({ steamId: who.steam, token: `token-${who.steam}`, expiresAt: clock.now() + 30 * DAY }),
    steamName: async () => 'Alice',
    history: async () =>
      (o.history?.() ?? []).map((body, i) => ({ id: `h${i}`, at: T0 - 1000 + i, title: '', message: '', body })),
  };
  const push: RustPlusPush = {
    register: async () => ({}),
    unregister: async () => {},
    listen: async (_c, _o, cb) => ((onPush = cb), { stop: async () => {} }),
  };
  const logs: string[] = [];
  let changes = 0;
  const clip = { text: '' };
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    now: clock.now,
    later: clock.later,
    sleep: clock.sleep,
    log: (a, t) => logs.push(`${a}: ${t}`),
    onChange: () => void changes++,
    clipboard: {
      read: async () => clip.text,
      write: async (text) => void (clip.text = text),
      clear: () => void (clip.text = ''),
    },
  });
  let pushes = 0;
  const send = (channel: string, title: string, body: Record<string, unknown>) =>
    onPush({ id: `p${pushes++}`, channel, title, message: '', body });
  const pairServer = (relayId: string, name: string, steam = who.steam) =>
    send('pairing', name, { id: relayId, type: 'server', name, playerId: steam, playerToken: '1' });
  const pairDevice = (relayId: string, entityId: number, entityType: number, entityName: string) =>
    send('pairing', entityName, { id: relayId, type: 'entity', entityId: String(entityId), entityType, entityName });
  const count = o.devices ?? 0;
  for (let i = 1; i <= count; i++) {
    relay.entities.set(`relay-1:${i}`, i <= count / 2 ? { value: false } : { value: false, capacity: 12, items: [] });
  }
  await core.link(async () => CODE);
  pairServer('relay-1', 'Server Eins');
  for (let i = 1; i <= count; i++) {
    pairDevice('relay-1', i, i <= count / 2 ? 1 : 3, i <= count / 2 ? `Licht ${i}` : `Kiste ${i}`);
  }
  await settle();
  const device = (entityId: number): DeviceSummary =>
    core.devices().devices.find((d) => d.entityId === String(entityId))!;
  return {
    clock,
    db,
    relay,
    core,
    logs,
    clip,
    who,
    send,
    pairServer,
    pairDevice,
    device,
    changes: () => changes,
  };
}

describe('RCP-0045 M1 Drossel in der ganzen App', () => {
  it('[M1] 40 Geräte, Start nach der Verbindung, laufende Szene: das Kontingent wird nie überschritten, ein Klick kommt schnell durch', async () => {
    const s = await app({ devices: 40 });
    const { clock, core, relay } = s;
    expect(core.state().connection.connected).toBe(true);
    core.activity.setSettings({ teamChat: true });
    // Takt des Hauptprozesses: alle 5 s beobachten; die Karte ist offen (Bild und Marker)
    let stopBeat = () => {};
    const beat = () => {
      core.watch();
      void core.map.read().catch(() => undefined);
      stopBeat = clock.later(beat, 5_000);
    };
    beat();
    await clock.advance(2_000);
    // Szene mit 15 Schaltern (alle an), während die Geräterunde läuft
    const steps = Array.from({ length: 15 }, (_, i) => ({ entityId: String(i + 1), on: true }));
    expect(core.automation.saveScene('relay-1', null, { name: 'Alles an', steps, hotkey: null }).ok).toBe(true);
    const sceneId = core.automation.state().scenes[0]!.id;
    const scene = core.automation.runScene('relay-1', sceneId);
    await clock.advance(3_000);
    // Klick des Nutzers auf einen Schalter, der nicht zur Szene gehört
    const clickedAt = clock.now();
    const click = core.switchDevice('relay-1', '20', true);
    await clock.advance(60_000);
    expect(await click).toEqual({ ok: true });
    expect(relay.of('setEntityValue', 20)[0]!.t - clickedAt).toBeLessThanOrEqual(1_000);
    expect(await scene).toMatchObject({ ok: true, text: expect.stringMatching(/^1\d von 1\d geschaltet/) });
    await clock.advance(60_000);
    // alle Geräte haben ihren Stand, trotz Szene und Klick
    expect(core.devices().devices.filter((d) => d.state === 'ok')).toHaveLength(40);
    // das bekannte Kontingent (25, 3 je Sekunde) und die eigene, engere Rechnung: nie im Minus
    expect(lowest(relay.sent, 25, 3)).toBeGreaterThanOrEqual(0);
    expect(lowest(relay.sent, BUCKET_MAX, REFILL_PER_S)).toBeGreaterThanOrEqual(0);
    // alle Arten sind durch die Drossel gegangen (auch `getTime` des Kerns und die Antwort der Teamchat-Anmeldung)
    for (const k of ['getInfo', 'getTime', 'getTeamInfo', 'getTeamChat', 'getMapMarkers', 'getMap', 'getEntityInfo']) {
      expect(relay.of(k).length, k).toBeGreaterThan(0);
    }
    // die Geräterunde kommt nie als Block: Behälter (nie geschaltet) im Abstand von mindestens 400 ms
    const round = relay.sent.filter((x) => x.kind === 'getEntityInfo' && x.entityId! > 20).map((x) => x.t);
    expect(round.length).toBeGreaterThanOrEqual(40);
    for (let i = 1; i < round.length; i++) expect(round[i]! - round[i - 1]!).toBeGreaterThanOrEqual(DEVICE_GAP_MS);
    // je Gerät weiterhin höchstens eine Abfrage je Minute
    const first = relay.of('getEntityInfo', 30).map((x) => x.t);
    for (let i = 1; i < first.length; i++) expect(first[i]! - first[i - 1]!).toBeGreaterThanOrEqual(60_000);
    stopBeat();
    await core.stop();
    expect(clock.pending()).toBe(0);
  });

  it('[M1] die Frist von 8 s beim Schalten zählt ab dem Klick, samt Wartezeit in der Drossel', async () => {
    const clock = virtualClock();
    const db = openDb(':memory:');
    db.insert(deviceTable).values({ relayId: 'relay-1', entityId: '1', type: 'Smart Switch', name: 'Licht' }).run();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const devices = createDevices({ db, servers: throttle.link, now: clock.now, log: () => {}, onChange: () => {} });
    // der Vorrat ist leer und zwei Schaltungen warten schon: der Klick geht erst nach 1,5 s hinaus
    for (let i = 0; i < BUCKET_MAX + 2; i++) {
      void throttle.link.request({ entityId: 9, setEntityValue: { value: true } }).catch(() => undefined);
    }
    state.answer = (body) => (body.entityId === 1 ? new Promise<never>(() => {}) : Promise.resolve({}));
    let result: unknown;
    void devices.setSwitch('relay-1', '1', true).then((r) => (result = r));
    await clock.advance(1_400);
    expect(state.sent.filter((x) => x.entityId === 1)).toEqual([]);
    await clock.advance(200);
    expect(state.sent.filter((x) => x.entityId === 1).map((x) => x.t - T0)).toEqual([1_500]);
    // 8 s nach dem Klick ist Schluss, nicht 8 s nach dem Absenden
    await clock.advance(SWITCH_WAIT_MS - 1_600 - 300);
    await realSleep(250);
    expect(result).toBeUndefined();
    await clock.advance(400);
    // die Frist prüft das Modul in echter Zeit alle 100 ms gegen die gestellte Uhr
    for (let i = 0; i < 100 && result === undefined; i++) await realSleep(50);
    expect(result).toEqual({ ok: false, text: 'Nicht geschaltet: Der Server antwortet nicht.' });
    throttle.stop();
  });

  it('[M1] wartet ein Klick länger als 3 s auf seinen Platz, endet er mit einer klaren Meldung statt später zu schalten', async () => {
    const clock = virtualClock();
    const db = openDb(':memory:');
    db.insert(deviceTable).values({ relayId: 'relay-1', entityId: '1', type: 'Smart Switch', name: 'Licht' }).run();
    const { state, link } = fakeLink(clock);
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const devices = createDevices({ db, servers: throttle.link, now: clock.now, log: () => {}, onChange: () => {} });
    for (let i = 0; i < BUCKET_MAX + 8; i++) {
      void throttle.link.request({ entityId: 9, setEntityValue: { value: true } }).catch(() => undefined);
    }
    const result = devices.setSwitch('relay-1', '1', true);
    await clock.advance(20_000);
    expect(await result).toEqual({
      ok: false,
      text: 'Nicht geschaltet: zu viele Anfragen an Rust+, bitte kurz warten.',
    });
    expect(state.sent.filter((x) => x.entityId === 1)).toEqual([]);
    expect(devices.read().devices[0]).toMatchObject({ busy: false });
    throttle.stop();
  });

  it('[M1] verwirft die Drossel eine Abfrage der Geräterunde, bleibt das Gerät fällig und die Runde endet ohne Log-Flut', async () => {
    const clock = virtualClock();
    const db = openDb(':memory:');
    for (const id of ['1', '2', '3']) {
      db.insert(deviceTable)
        .values({ relayId: 'relay-1', entityId: id, type: 'Smart Switch', name: `L${id}` })
        .run();
    }
    const { state, link } = fakeLink(clock);
    const logs: string[] = [];
    const throttle = createThrottle({ servers: link, now: clock.now, log: () => {}, later: clock.later });
    const devices = createDevices({
      db,
      servers: throttle.link,
      now: clock.now,
      log: (a, t) => logs.push(`${a}: ${t}`),
      onChange: () => {},
      sleep: clock.sleep,
    });
    state.answer = async (body) => (kind(body) === 'getEntityInfo' ? { entityInfo: { payload: { value: true } } } : {});
    // Klasse 1 hält den Vorrat 20 s lang leer
    let feeding = true;
    const feed = () => {
      if (!feeding) return;
      for (let i = 0; i < 2; i++) {
        void throttle.link.request({ entityId: 9, setEntityValue: { value: true } }).catch(() => undefined);
      }
      clock.later(feed, 500);
    };
    for (let i = 0; i < BUCKET_MAX; i++) void throttle.link.request({ entityId: 9, setEntityValue: { value: true } });
    feed();
    devices.read();
    await clock.advance(MAX_WAIT_MS[3] + 2_000);
    feeding = false;
    expect(state.sent.filter((x) => x.kind === 'getEntityInfo')).toEqual([]);
    expect(devices.read().devices.map((d) => d.state)).toEqual(['pending', 'pending', 'pending']);
    expect(logs).toEqual([]);
    // sobald wieder Platz ist, holt der nächste Takt alle drei nach (ohne die Minute abzuwarten)
    await clock.advance(10_000);
    devices.read();
    await clock.advance(5_000);
    expect(devices.read().devices.map((d) => d.state)).toEqual(['ok', 'ok', 'ok']);
    throttle.stop();
  });
});

describe('RCP-0045 M2 Verfall der Türcodes', () => {
  const WIPE1 = '111:4000:1000';
  const WIPE2 = '222:4000:2000';
  function setup() {
    const db = openDb(':memory:');
    const s = {
      t: T0,
      wipe: { key: WIPE1, mapSize: 4000, complete: true, askedAt: T0 } as LiveWipe | undefined,
      lines: [] as string[],
    };
    const bases = createBases({
      db,
      store: createStore(db),
      now: () => s.t,
      log: (a, t) => void s.lines.push(`${a} ${t}`),
      active: () => ({ relayId: 'r1', name: 'Probe-Server' }),
      wipe: () => s.wipe,
      connected: () => true,
      onChange: () => {},
    });
    const ctx = { relayId: 'r1', wipe: WIPE1 };
    const made = bases.save(ctx, null, { name: 'Hauptbasis', note: '', markerId: null, devices: [], cameras: [] });
    if (!made.ok) throw new Error(made.text);
    expect(bases.saveCode(ctx, made.id, null, { label: 'Tor', code: '4711' }).ok).toBe(true);
    const codes = () => db.select({ id: baseCodes.id }).from(baseCodes).all().length;
    /** Die nächste Serverinfo trifft ein (Anfrage `ms` nach der vorigen) */
    const info = async (ms: number, wipe: Partial<LiveWipe>) => {
      s.t += ms;
      s.wipe = { key: WIPE1, mapSize: 4000, complete: true, ...wipe, askedAt: s.t };
      await bases.tick();
    };
    return { s, db, bases, ctx, baseId: made.id, codes, info };
  }

  it('[M2] eine unvollständige Serverinfo (Seed oder Wipe-Zeit fehlt) löscht nichts, auch nicht wiederholt', async () => {
    const { s, bases, ctx, baseId, codes, info } = setup();
    for (let i = 0; i < 5; i++) await info(60_000, { key: '0:4000:0', complete: false });
    expect(codes()).toBe(1);
    // gezeigt wird weiter der gemerkte Wipe; geschrieben und herausgegeben wird nichts
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'pending', bases: [{ name: 'Hauptbasis' }] });
    expect(bases.reveal(ctx, baseId, 1).ok).toBe(false);
    expect(s.lines).toEqual(['app Basen: Serverinfo unvollständig, Wipe nicht übernommen']);
    // die nächste vollständige Antwort bringt alles zurück
    await info(60_000, {});
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'live' });
    expect(bases.reveal(ctx, baseId, 1)).toEqual({ ok: true, code: '4711' });
  });

  it('[M2] ein einmaliger Ausreißer (eine Serverinfo mit anderer Kennung) löscht nichts', async () => {
    const { bases, ctx, baseId, codes, info } = setup();
    await info(60_000, { key: WIPE2 });
    expect(codes()).toBe(1);
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'pending' });
    expect(bases.save(ctx, baseId, { name: 'Anders', note: '', markerId: null, devices: [], cameras: [] }).ok).toBe(
      false,
    );
    await info(60_000, {});
    expect(codes()).toBe(1);
    expect(bases.reveal(ctx, baseId, 1)).toEqual({ ok: true, code: '4711' });
    // die Folge beginnt neu: wieder ein Ausreißer, dann unvollständig, dann derselbe Ausreißer: keine zwei in Folge
    await info(60_000, { key: WIPE2 });
    await info(60_000, { key: '0:4000:0', complete: false });
    await info(60_000, { key: WIPE2 });
    expect(codes()).toBe(1);
    // zwei verschiedene neue Kennungen nacheinander bestätigen einander nicht
    await info(60_000, { key: '333:4000:3000' });
    expect(codes()).toBe(1);
  });

  it('[M2] dieselbe Serverinfo zweimal gelesen oder zwei Meldungen in weniger als 60 s zählen nicht als Bestätigung', async () => {
    const { bases, codes, info } = setup();
    await info(60_000, { key: WIPE2 });
    // dieselbe Antwort, mehrfach gelesen (Takt alle 5 s)
    for (let i = 0; i < 10; i++) await bases.tick();
    expect(codes()).toBe(1);
    // neue Verbindung fragt sofort wieder: zu dicht
    await info(WIPE_CONFIRM_MS - 1, { key: WIPE2 });
    expect(codes()).toBe(1);
    await info(1, { key: WIPE2 });
    expect(codes()).toBe(0);
  });

  it('[M2] ein echter Wipe (zwei gleiche Meldungen im Abstand von 60 s) löscht die Codes des alten', async () => {
    const { s, bases, codes, info } = setup();
    await info(60_000, { key: WIPE2 });
    expect(codes()).toBe(1);
    await info(WIPE_CONFIRM_MS, { key: WIPE2 });
    expect(codes()).toBe(0);
    expect(bases.state()).toMatchObject({ wipe: WIPE2, known: 'live', bases: [], previous: 1 });
    expect(s.lines).toEqual([
      'app Basen: Server meldet einen anderen Wipe, Türcodes bleiben bis zur Bestätigung',
      'app Basen: neuer Wipe bestätigt, Türcodes früherer Wipes gelöscht',
    ]);
  });

  it('[M2] ohne Türcodes gilt ein anderer Wipe sofort (nichts zu verlieren); in der ganzen App liefert `core` Vollständigkeit und Zeitpunkt', async () => {
    const db = openDb(':memory:');
    const s = { wipe: { key: WIPE1, mapSize: 4000, complete: true, askedAt: T0 } as LiveWipe };
    const bases = createBases({
      db,
      store: createStore(db),
      now: () => T0,
      log: () => {},
      active: () => ({ relayId: 'r1', name: 'Probe-Server' }),
      wipe: () => s.wipe,
      connected: () => true,
      onChange: () => {},
    });
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'live' });
    s.wipe = { ...s.wipe, key: WIPE2 };
    expect(bases.state()).toMatchObject({ wipe: WIPE2, known: 'live' });

    // die ganze App: der Server antwortet einmal ohne Seed und Wipe-Zeit
    const a = await app();
    await a.core.overview();
    const st = a.core.bases.state();
    expect(st).toMatchObject({ wipe: '111:4000:1000', known: 'live' });
    const ctx = { relayId: 'relay-1', wipe: st.wipe! };
    const made = a.core.bases.save(ctx, null, { name: 'Basis', note: '', markerId: null, devices: [], cameras: [] });
    if (!made.ok) throw new Error(made.text);
    expect(a.core.bases.saveCode(ctx, made.id, null, { label: 'Tor', code: '1234' }).ok).toBe(true);
    a.relay.info = { players: 1, maxPlayers: 10, mapSize: 4000 };
    await a.clock.advance(61_000);
    await a.core.overview();
    await a.core.bases.tick();
    expect(a.core.bases.state()).toMatchObject({ wipe: '111:4000:1000', known: 'pending' });
    expect(a.db.select().from(baseCodes).all()).toHaveLength(1);
    // die Karte und die Statistik nehmen die Kennung wie bisher (keine Änderung dort)
    a.relay.info = { players: 1, maxPlayers: 10, mapSize: 4000, seed: 111, wipeTime: 1000 };
    await a.clock.advance(61_000);
    await a.core.overview();
    expect(a.core.bases.reveal(ctx, made.id, 1)).toEqual({ ok: true, code: '1234' });
    await a.core.stop();
  });
});

describe('RCP-0045 M3 gepackte App', () => {
  const index = source('apps/desktop/src/main/index.ts');

  it('[M3] `ELECTRON_RENDERER_URL` wird nur ungepackt gelesen, an genau einer Stelle', () => {
    const reads = index.split('\n').filter((l) => l.includes('process.env.ELECTRON_RENDERER_URL'));
    expect(reads).toEqual(['const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;']);
    // Laden und `will-navigate` nutzen nur diesen Wert; verglichen wird der Ursprung, nicht der Anfang der Adresse
    expect(index).toMatch(/if \(devUrl\) void win\.loadURL/);
    expect(index).toMatch(/if \(!isDevUrl\(url\)\) \{\s+e\.preventDefault\(\);/);
    expect(index).toContain('new URL(url).origin === new URL(devUrl).origin');
    expect(index).not.toMatch(/startsWith\(dev/);
  });

  it('[M3] Umgebungsvariablen nur für die Entwicklung wirken gepackt nicht', () => {
    for (const name of ['RC_DESKTOP_FAKE', 'RC_DESKTOP_CAMERA_RECORD']) {
      const line = index.split('\n').find((l) => l.includes(`process.env.${name} `))!;
      expect(line, name).toContain('!app.isPackaged &&');
    }
    expect(index).toContain("const failStart = fake && process.env.RC_DESKTOP_FAKE_START_FAIL === '1';");
    // `RC_DESKTOP_FAKE_MAP` und `RC_DESKTOP_FAKE_RELEASE` werden nur im Probe-Modus gelesen
    expect(index).toMatch(
      /const ports = fake\s+\? await createFakePorts\(\{[^}]*RC_DESKTOP_FAKE_MAP[^}]*RC_DESKTOP_FAKE_RELEASE/,
    );
  });

  it('[M3] `RC_DESKTOP_RUST_DIR` nimmt keinen Netzwerkpfad: kein Zugriff auf die Datei', async () => {
    const asked: string[] = [];
    const files: ClientFiles = {
      stat: async (file) => (asked.push(file), { size: 10, mtimeMs: 1, dir: true }),
      read: async (file) => (asked.push(file), Buffer.from('')),
    };
    for (const dir of ['\\\\host\\share\\Rust', '//host/share/Rust', '\\\\?\\C:\\Rust', 'C:\\\\host\\Rust']) {
      const found = await findRustDir(files, { platform: 'win32', env: { RC_DESKTOP_RUST_DIR: dir }, home: 'C:\\U' });
      expect(found, dir).toBeUndefined();
    }
    expect(asked).toEqual([]);
    expect(source('apps/desktop/src/main/rustclient.ts')).toContain(
      'return isLocalPath(forced, e.platform) && (await isRustDir(files, forced, e.platform)) ? forced : undefined;',
    );
  });

  it('[M3] Electron-Fuses der gepackten App: kein Start als Node, keine `NODE_OPTIONS`, kein `--inspect`', () => {
    const pkg = JSON.parse(source('apps/desktop/package.json')) as {
      build: { electronFuses?: Record<string, boolean> };
    };
    expect(pkg.build.electronFuses).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    });
  });
});

describe('RCP-0045 M4 Meldungen an die Oberfläche', () => {
  it('[M4] der Hauptprozess sammelt `rc:changed`: sofort die erste, danach höchstens eine je 150 ms', async () => {
    const clock = virtualClock();
    const sent: number[] = [];
    const changed = createBatcher(() => sent.push(clock.now() - T0), CHANGED_BATCH_MS, clock);
    changed();
    for (let i = 0; i < 50; i++) changed();
    expect(sent).toEqual([0]);
    await clock.advance(149);
    expect(sent).toEqual([0]);
    await clock.advance(1);
    expect(sent).toEqual([0, 150]);
    // Ruhe: nichts weiter
    await clock.advance(1_000);
    expect(sent).toEqual([0, 150]);
    expect(clock.pending()).toBe(0);
    // 3 s lang alle 10 ms: eine je 150 ms
    for (let i = 0; i < 300; i++) {
      changed();
      await clock.advance(10);
    }
    expect(sent.length).toBeGreaterThanOrEqual(20);
    expect(sent.length).toBeLessThanOrEqual(23);
    for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(CHANGED_BATCH_MS);
    changed();
    changed.stop();
    await clock.advance(1_000);
    expect(clock.pending()).toBe(0);
    const n = sent.length;
    changed();
    expect(sent).toHaveLength(n);
    const index = source('apps/desktop/src/main/index.ts');
    expect(index).toContain('const changed = createBatcher(() => sendAll(CHANNELS.changed));');
    expect(index.match(/sendAll\(CHANNELS\.changed\)/g)).toHaveLength(1);
  });

  it('[M4] die Oberfläche lädt bei `rc:changed` höchstens alle n ms und nie überlappend', async () => {
    const clock = virtualClock();
    const loads: number[] = [];
    let finish: (() => void) | undefined;
    const reloader = createReloader(
      () => {
        loads.push(clock.now() - T0);
        return new Promise<void>((r) => (finish = r));
      },
      300,
      clock,
    );
    reloader.trigger();
    expect(loads).toEqual([0]);
    // während des Ladens: gemerkt, nicht überlappend
    for (let i = 0; i < 20; i++) reloader.trigger();
    await clock.advance(1_000);
    expect(loads).toEqual([0]);
    finish!();
    await settle();
    // der Mindestabstand ist schon um: sofort der eine nachgeholte Ladevorgang
    expect(loads).toEqual([0, 1_000]);
    finish!();
    await settle();
    // dicht danach: erst nach dem Mindestabstand, und nur einmal
    await clock.advance(50);
    for (let i = 0; i < 20; i++) reloader.trigger();
    expect(loads).toEqual([0, 1_000]);
    await clock.advance(250);
    expect(loads).toEqual([0, 1_000, 1_300]);
    finish!();
    await settle();
    // ein Fehler beim Laden hält nichts auf
    const failing = createReloader(
      () => {
        loads.push(-1);
        throw new Error('kaputt');
      },
      300,
      clock,
    );
    failing.trigger();
    await clock.advance(300);
    failing.trigger();
    expect(loads.filter((l) => l === -1)).toHaveLength(2);
    // `stop()` verwirft Ausstehendes
    reloader.trigger();
    reloader.trigger();
    reloader.stop();
    await clock.advance(5_000);
    expect(loads.filter((l) => l >= 0)).toHaveLength(4);
    expect(clock.pending()).toBe(0);
  });

  it('[M4] die genannten Lader der Oberfläche nutzen den gemeinsamen Helfer', () => {
    const dir = 'apps/desktop/src/renderer';
    const own = ['map/useTracks.ts', 'views/StatsView.tsx', 'views/TrackerView.tsx'];
    const shared = [
      'App.tsx',
      'alarms.tsx',
      'automation.tsx',
      'cameras.tsx',
      'devices.tsx',
      'views/BasesView.tsx',
      'views/SettingsView.tsx',
      'map/useMinimap.ts',
      'map/useMap.ts',
    ];
    for (const f of shared) {
      const text = source(`${dir}/${f}`);
      expect(text, f).toContain('onChangedReload(');
      expect(text, f).not.toContain('window.rc.onChanged(');
    }
    // nur der Helfer selbst und die drei Stellen mit eigener, längerer Bremse hören direkt zu
    const all = (readdirSync(path.join(ROOT, dir), { recursive: true }) as string[])
      .map((f) => f.replace(/\\/g, '/'))
      .filter((f) => /\.tsx?$/.test(f) && source(`${dir}/${f}`).includes('window.rc.onChanged('));
    expect(all.sort()).toEqual(['changed.ts', ...own].sort());
    expect(source(`${dir}/changed.ts`)).toContain('createReloader(load, minMs)');
  });

  it('[M4] die Geräteabfrage meldet nur einen geänderten Stand, nicht jede Antwort', async () => {
    const s = await app({ devices: 4 });
    await s.clock.advance(5_000);
    expect(s.core.devices().devices.map((d) => d.state)).toEqual(['ok', 'ok', 'ok', 'ok']);
    const before = s.changes();
    const asked = s.relay.of('getEntityInfo').length;
    // eine Minute später fragt die Runde alle wieder: gleiche Antworten, keine Meldung
    await s.clock.advance(61_000);
    s.core.devices();
    await s.clock.advance(5_000);
    expect(s.relay.of('getEntityInfo').length).toBe(asked + 4);
    expect(s.changes()).toBe(before);
    // ein anderer Stand meldet sich einmal
    s.relay.entities.get('relay-1:1')!.value = true;
    await s.clock.advance(61_000);
    s.core.devices();
    await s.clock.advance(5_000);
    expect(s.device(1).on).toBe(true);
    // (das Protokoll meldet den Wechsel des Schalters zusätzlich)
    expect(s.changes()).toBeGreaterThan(before);
    expect(s.changes()).toBeLessThanOrEqual(before + 2);
    await s.core.stop();
  });
});

describe('RCP-0045 Start, Beenden, Fehler einzelner Module', () => {
  const index = source('apps/desktop/src/main/index.ts');

  it('[L1] eine zweite Instanz während des Beendens öffnet kein Fenster', () => {
    expect(index).toMatch(
      /function showWindow\(\): void \{\n(\s*\/\/[^\n]*\n)*\s*if \(quitting \|\| mainClosed\) return;/,
    );
  });

  it('[L2] nach `stop()` schreibt nichts mehr: `tick()`, `watch()` und der Wecker der Timer vertragen die geschlossene Datenbank', async () => {
    const s = await app({ devices: 2 });
    await s.clock.advance(2_000);
    await s.core.stop();
    s.db.$client.close();
    expect(() => s.core.tick()).not.toThrow();
    expect(() => s.core.watch()).not.toThrow();
    expect(s.clock.pending()).toBe(0);

    const db = openDb(':memory:');
    const errors: unknown[] = [];
    const timers = createTimers({ db, now: () => T0, onExpire: () => {}, onError: (e) => errors.push(e) });
    timers.start();
    db.$client.close();
    expect(() => timers.check()).not.toThrow();
    expect(errors.length).toBeGreaterThan(0);
    timers.stop();
    // der Hauptprozess löscht seine Zeitgeber vor dem Schließen und merkt die Lage der Minimap vorher
    const quit = index.slice(index.indexOf("app.on('before-quit'"), index.indexOf("app.on('will-quit'"));
    expect(quit).toContain('for (const timer of intervals) clearInterval(timer);');
    expect(quit.indexOf('rememberMinimap?.()')).toBeLessThan(quit.indexOf('dbClosed = true'));
    expect(quit.indexOf('dbClosed = true')).toBeLessThan(quit.indexOf('db?.$client.close()'));
    expect(index).toContain('if (dbClosed || win.isDestroyed()) return;');
    expect(index).not.toMatch(/setInterval\((?!run, ms\))/);
  });

  it('[L3] das Fenster öffnet vor dem Start des Kerns; ein Wurf beim Start steht im Log und in der Oberfläche', async () => {
    const assemble = index.slice(index.indexOf('async function assemble'));
    expect(assemble.indexOf('createWindow();')).toBeGreaterThan(0);
    expect(assemble.indexOf('createWindow();')).toBeLessThan(assemble.indexOf('desktop.start();'));
    expect(assemble).toMatch(/try \{\s+if \(failStart\)[^\n]*\n\s+desktop\.start\(\);\s+\} catch \(e\) \{/);
    expect(index).toMatch(
      /await assemble\(db, log\);\s+\} catch \(e\) \{[\s\S]*?dialog\.showErrorBox[\s\S]*?app\.exit\(1\);/,
    );
    expect(source('apps/desktop/src/renderer/App.tsx')).toContain('data-testid="start-error"');

    // der Kern: scheitert ein Schritt des Starts, laufen die übrigen an, und der Aufrufer erfährt es
    const db = openDb(':memory:');
    const logs: string[] = [];
    let registered = 0;
    const core = createDesktopCore({
      db,
      auth: {} as RustPlusAuth,
      push: {} as RustPlusPush,
      relay: {} as RustPlusRelay,
      now: () => T0,
      log: (a, t) => logs.push(`${a}: ${t}`),
      onChange: () => {},
      hotkeys: { register: () => (registered++, true), unregister: () => {}, unregisterAll: () => {} },
    });
    db.run(sql`drop table rust_state`);
    expect(() => core.start()).toThrow(/^Start unvollständig \(Verbindung/);
    expect(logs.some((l) => l.startsWith('app: Verbindung fehlgeschlagen'))).toBe(true);
    // die übrigen Schritte liefen trotzdem: die Timer sind gestellt, nichts davon steht als Fehler im Log
    expect(logs.some((l) => l.startsWith('app: Timer fehlgeschlagen'))).toBe(false);
    expect(logs.some((l) => l.startsWith('app: Push-Empfang fehlgeschlagen'))).toBe(false);
    // und der Takt wirft auch mit der kaputten Datenbank nicht
    expect(() => core.watch()).not.toThrow();
    expect(registered).toBe(0);
    await core.stop();
  });

  it('[L4] wirft ein Modul im Takt, laufen die anderen weiter: die Zwischenablage wird trotzdem geleert', async () => {
    const s = await app({ devices: 2 });
    await s.core.overview();
    const st = s.core.bases.state();
    const ctx = { relayId: 'relay-1', wipe: st.wipe! };
    const made = s.core.bases.save(ctx, null, { name: 'Basis', note: '', markerId: null, devices: [], cameras: [] });
    if (!made.ok) throw new Error(made.text);
    expect(s.core.bases.saveCode(ctx, made.id, null, { label: 'Tor', code: '9182' }).ok).toBe(true);
    expect((await s.core.bases.copy(ctx, made.id, 1)).ok).toBe(true);
    expect(s.clip.text).toBe('9182');
    // die Tabelle der Geräte ist weg: Regeln und Geräte werfen bei jedem Takt
    s.db.run(sql`drop table devices`);
    await s.clock.advance(31_000);
    s.logs.length = 0;
    expect(() => s.core.watch()).not.toThrow();
    for (let i = 0; i < 100 && s.clip.text !== ''; i++) await realSleep(10);
    expect(s.clip.text).toBe('');
    expect(s.logs.some((l) => l.startsWith('app: Regeln fehlgeschlagen'))).toBe(true);
    // kein Code im Log
    expect(s.logs.join('\n')).not.toContain('9182');
    await s.core.stop();
  });

  it('[L4] `onConnected`: ein werfendes Modul hält die anderen nicht auf', () => {
    const core = source('apps/desktop/src/main/core.ts');
    const block = core.slice(core.indexOf('onConnected: () => {'), core.indexOf('onBroadcast:'));
    for (const call of [
      'automation.connected()',
      'devices.connected()',
      'activity.connected()',
      'cameras.connected()',
    ]) {
      expect(block, call).toMatch(new RegExp(`guard\\('[^']+', \\(\\) => ${call.replace(/[.()]/g, '\\$&')}\\)`));
    }
  });

  it('[L4] unbehandelte Ausnahmen gehen ins Log: Art, Code und Stelle, nie die Meldung', () => {
    const index2 = index;
    expect(index2).toContain("process.on('uncaughtException', unhandled('Unbehandelte Ausnahme'));");
    expect(index2).toContain("process.on('unhandledRejection', unhandled('Unbehandelte Ablehnung'));");
    const e = Object.assign(new TypeError('Token 12345-geheim in C:\\Users\\name\\x'), { code: 'SQLITE_BUSY' });
    const text = describeError(e);
    expect(text).toMatch(/^TypeError SQLITE_BUSY [\w.-]+:\d+/);
    expect(text).not.toMatch(/geheim|Users|name\\/);
    expect(text).not.toContain(path.sep === '/' ? ROOT : 'C:\\');
    expect(describeError('nur Text mit Geheimnis')).toBe('Fehler (kein Error-Objekt)');
    expect(describeError(Object.assign(new Error('x'), { name: 'Böse\nZeile', code: 'mit leerzeichen' }))).toMatch(
      /^Error /,
    );
  });

  it('[L6] Szenen kennen nach einer neuen Verbindung die frischen Gerätestände schon im ersten Takt', async () => {
    const make = () => {
      const time = { t: T0 };
      const db = openDb(':memory:');
      const dev: DeviceSummary = {
        entityId: '1',
        name: 'Licht',
        pairedName: 'Licht',
        type: 'Smart Switch',
        kind: 'switch',
        state: 'ok',
        on: true,
        at: T0 - 60_000,
        lastTriggered: null,
        storage: null,
        busy: false,
      };
      const env = { connection: 1, switched: 0 };
      const auto = createAutomation({
        store: createStore(db),
        now: () => time.t,
        log: () => {},
        onChange: () => {},
        active: () => ({ relayId: 'r1', name: 'Server' }),
        link: { connected: () => true, text: () => 'verbunden' },
        connectionId: () => env.connection,
        devices: () => [dev],
        setSwitch: async () => (env.switched++, { ok: true }),
        markers: () => [],
        record: () => {},
        notify: () => {},
        silent: () => false,
        startTimer: () => ({ ok: true }),
        timers: () => [],
        sleep: async () => {},
      });
      expect(
        auto.api.saveScene('r1', null, { name: 'An', steps: [{ entityId: '1', on: true }], hotkey: null }).ok,
      ).toBe(true);
      return { time, dev, env, auto, id: auto.api.state().scenes[0]!.id };
    };
    // neue Verbindung, der Stand trifft 100 ms später ein, die Szene läuft vor dem nächsten Takt
    const withHook = make();
    withHook.auto.tick();
    withHook.env.connection = 2;
    withHook.auto.connected();
    withHook.time.t += 100;
    withHook.dev.at = withHook.time.t;
    withHook.time.t += 100;
    expect(await withHook.auto.api.runScene('r1', withHook.id)).toEqual({
      ok: true,
      text: 'Nichts zu schalten, alle Schalter passen schon',
    });
    expect(withHook.env.switched).toBe(0);
    // ohne die Meldung hielte die Szene denselben Stand für älter als die Verbindung und schaltete
    const without = make();
    without.auto.tick();
    without.env.connection = 2;
    without.time.t += 100;
    without.dev.at = without.time.t;
    without.time.t += 100;
    await without.auto.api.runScene('r1', without.id);
    expect(without.env.switched).toBe(1);
    // ein Stand von vor der Verbindung gilt weiterhin nicht
    const stale = make();
    stale.auto.tick();
    stale.env.connection = 2;
    stale.time.t += 100;
    stale.auto.connected();
    await stale.auto.api.runScene('r1', stale.id);
    expect(stale.env.switched).toBe(1);
  });

  it('[L7] `secure_delete` gilt für die ganze Verbindung der App; `timers()` ohne den Alarm-Stand; eine Fassung „bestätigte Verbindung“', () => {
    const db = openDb(':memory:');
    expect(db.$client.pragma('secure_delete', { simple: true })).not.toBe(1);
    expect(secureDelete(db, () => {})).toBe(true);
    expect(db.$client.pragma('secure_delete', { simple: true })).toBe(1);
    const lines: string[] = [];
    db.$client.close();
    expect(secureDelete(db, (a, t) => lines.push(`${a}: ${t}`))).toBe(false);
    expect(lines).toEqual(['app: secure_delete nicht gesetzt (TypeError)']);
    expect(index).toMatch(/db = openDb\([\s\S]*?secureDelete\(db, log\);[\s\S]*?await assemble\(db, log\)/);
    const core = source('apps/desktop/src/main/core.ts');
    expect(core).toContain('timers: () => activity.timers(),');
    expect(core).not.toContain('activity.api.state().timers');
    const activity = source('apps/desktop/src/main/activity.ts');
    expect(activity).toContain('const confirmedLink = opts.link ?? linkState(servers, () => confirmedId);');
    expect(activity).not.toMatch(/servers\.connected\(\) && servers\.connectionId\(\) ===/);
  });

  it('[L8] Protokoll: Zähler und jüngster Alarm ohne erneute Abfrage, solange nichts geschrieben wurde', () => {
    const db = openDb(':memory:');
    const journal = createJournal({ db, now: () => T0 });
    let queries = 0;
    const client = db.$client;
    const prepare = client.prepare.bind(client);
    client.prepare = ((text: string) => {
      if (/from "event_log"/.test(text)) queries++;
      return prepare(text);
    }) as typeof client.prepare;
    expect(journal.latest('alarm')).toBeUndefined();
    expect(journal.countAfter('alarm', 0)).toBe(0);
    const a = journal.add({ relayId: 'r1', kind: 'alarm', text: 'Alarm 1', data: {} });
    journal.add({ relayId: 'r1', kind: 'team', text: 'Team', data: {} });
    queries = 0;
    for (let i = 0; i < 100; i++) {
      expect(journal.countAfter('alarm', 0)).toBe(1);
      expect(journal.latest('alarm')?.text).toBe('Alarm 1');
    }
    expect(queries).toBe(2);
    // jede Änderung gilt sofort
    const b = journal.add({ relayId: 'r1', kind: 'alarm', text: 'Alarm 2', data: {} });
    expect(journal.countAfter('alarm', 0)).toBe(2);
    expect(journal.countAfter('alarm', a.id)).toBe(1);
    expect(journal.latest('alarm')?.id).toBe(b.id);
    journal.patch(b.id, { text: 'Alarm 2 (3x)', data: { count: 3 } });
    expect(journal.latest('alarm')).toMatchObject({ text: 'Alarm 2 (3x)', data: { count: 3 } });
    // das Ergebnis lässt sich nicht von außen verändern
    journal.latest('alarm')!.data.count = 99;
    expect(journal.latest('alarm')!.data.count).toBe(3);
  });

  it('[L8] das App-Log rotiert auch im Lauf: Datei und Vorgänger bleiben begrenzt', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0045-log-'));
    try {
      const file = path.join(dir, 'app.log');
      const log = fileLog(file, 1_000);
      for (let i = 0; i < 100; i++) log(`Zeile ${String(i).padStart(3, '0')} ${'x'.repeat(40)}`);
      expect(existsSync(`${file}.1`)).toBe(true);
      // (unmittelbar nach dem Umbenennen gibt es die Datei noch nicht wieder)
      expect(existsSync(file) ? statSync(file).size : 0).toBeLessThanOrEqual(1_100);
      expect(statSync(`${file}.1`).size).toBeLessThanOrEqual(1_100);
      // nichts geht verloren zwischen Vorgänger und Datei; die jüngste Zeile steht in der Datei
      const both = readFileSync(`${file}.1`, 'utf8') + (existsSync(file) ? readFileSync(file, 'utf8') : '');
      expect(both).toContain('Zeile 099');
      expect(both.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(15);
      // beim nächsten Start gilt dieselbe Grenze
      const again = fileLog(file, 10);
      again('neu');
      expect(readFileSync(file, 'utf8')).toBe('neu\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RCP-0045 L9 Geräte eines anderen Accounts', () => {
  it('[L9] Vermerk je Gerät: gesetzt beim Koppeln, nachgetragen, wenn der Account geht; ohne Gerät kein Vermerk', () => {
    const db = openDb(':memory:');
    const store = createStore(db);
    const owners = createDeviceOwners({ db, store });
    db.insert(deviceTable).values({ relayId: 'r1', entityId: '1', type: 'Smart Switch', name: 'A' }).run();
    db.insert(deviceTable).values({ relayId: 'r1', entityId: '2', type: 'Smart Switch', name: 'B' }).run();
    // ohne Vermerk: nie fremd
    expect(owners.foreign('r1', '1', STEAM_A)).toBe(false);
    owners.set(STEAM_A, [
      { relayId: 'r1', entityId: '1' },
      { relayId: 'r9', entityId: '5' },
    ]);
    expect(owners.foreign('r1', '1', STEAM_A)).toBe(false);
    expect(owners.foreign('r1', '1', STEAM_B)).toBe(true);
    // ohne Account ist nichts „fremd“ (es wird ohnehin nichts gefragt)
    expect(owners.foreign('r1', '1', undefined)).toBe(false);
    // Geräte, die es nicht gibt, bekommen keinen Vermerk
    expect(store.read<Record<string, string>>('desktopDeviceOwners', {})).toEqual({ 'r1:1': STEAM_A });
    owners.stamp(STEAM_B);
    expect(store.read<Record<string, string>>('desktopDeviceOwners', {})).toEqual({
      'r1:1': STEAM_A,
      'r1:2': STEAM_B,
    });
    // ein zweites Exemplar liest denselben Stand; kaputte Einträge zählen nicht
    store.write('desktopDeviceOwners', { 'r1:1': STEAM_A, 'r1:2': 42, x: 'kein-steam' });
    const again = createDeviceOwners({ db, store });
    expect(again.foreign('r1', '1', STEAM_B)).toBe(true);
    expect(again.foreign('r1', '2', STEAM_A)).toBe(false);
  });

  it('[L9] nach dem Koppeln eines anderen Accounts fragt und schaltet die App die Geräte des alten nicht', async () => {
    const s = await app({
      devices: 2,
      // der zweite Account hat denselben Server und ein eigenes Gerät gekoppelt
      history: () =>
        s?.who.steam === STEAM_B
          ? [
              { id: 'relay-1', type: 'server', name: 'Server Eins', playerId: STEAM_B, playerToken: '2' },
              { id: 'relay-1', type: 'entity', entityId: '7', entityType: 1, entityName: 'Licht B' },
            ]
          : [],
    });
    await s.clock.advance(3_000);
    expect(s.core.devices().devices.map((d) => [d.entityId, d.state, d.foreign ?? false])).toEqual([
      ['1', 'ok', false],
      ['2', 'ok', false],
    ]);
    s.relay.entities.set('relay-1:7', { value: true });
    s.who.steam = STEAM_B;
    expect((await s.core.link(async () => CODE)).ok).toBe(true);
    await settle();
    expect(s.core.state().connection.connected).toBe(true);
    s.relay.sent.length = 0;
    s.core.devices();
    await s.clock.advance(70_000, () => void s.core.devices());
    // nur das Gerät des neuen Accounts wird gefragt
    expect([...new Set(s.relay.of('getEntityInfo').map((x) => x.entityId))]).toEqual([7]);
    expect(s.core.devices().devices.map((d) => [d.entityId, d.state, d.foreign ?? false])).toEqual([
      ['1', 'unknown', true],
      ['2', 'unknown', true],
      ['7', 'ok', false],
    ]);
    expect(await s.core.switchDevice('relay-1', '1', true)).toEqual({
      ok: false,
      text: 'Nicht geschaltet: Das Gerät hat ein anderer Account gekoppelt (im Spiel neu koppeln).',
    });
    expect(s.relay.of('setEntityValue')).toEqual([]);
    // umbenennen und entfernen bleiben möglich
    expect(s.core.renameDevice('relay-1', '2', 'Alt').ok).toBe(true);
    // koppelt der neue Account das Gerät im Spiel neu, gehört es ihm
    s.pairDevice('relay-1', 1, 1, 'Licht 1');
    await s.clock.advance(3_000, () => void s.core.devices());
    expect(s.device(1)).toMatchObject({ state: 'ok', on: false });
    expect(s.device(1).foreign).toBeUndefined();
    // die Erneuerung desselben Accounts ändert nichts
    expect((await s.core.link(async () => CODE)).ok).toBe(true);
    await settle();
    expect(s.device(2).foreign).toBe(true);
    expect(s.device(7).foreign).toBeUndefined();
    await s.core.stop();
  });

  it('[L9] „Kopplung entfernen“ lässt Server, Geräte und Einstellungen liegen und sagt es in der Oberfläche', async () => {
    const s = await app({ devices: 2 });
    await s.clock.advance(2_000);
    expect(await s.core.unlink()).toBe(true);
    expect(s.db.select().from(serverTable).all()).toHaveLength(1);
    expect(s.db.select().from(deviceTable).all()).toHaveLength(2);
    // die Geräte tragen jetzt den Vermerk des entfernten Accounts
    const owners = JSON.parse(
      s.db
        .select()
        .from(rustState)
        .all()
        .find((r) => r.key === 'desktopDeviceOwners')!.value,
    ) as Record<string, string>;
    expect(owners).toEqual({ 'relay-1:1': STEAM_A, 'relay-1:2': STEAM_A });
    const settings = source('apps/desktop/src/renderer/views/SettingsView.tsx');
    expect(settings.replace(/\s+/g, ' ')).toContain(
      'Server, Geräte, Protokoll, Statistik, Marker, Basen und Kameralisten bleiben auf diesem PC.',
    );
    await s.core.stop();
  });
});
