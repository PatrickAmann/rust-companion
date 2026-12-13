// RCP-0032: Ereignisprotokoll, Alarme, Benachrichtigungen, Timer und Teamchat-Befehle der Desktop-App
// (Module mit eigener Uhr; Verdrahtung in `createDesktopCore` mit Fake-Relay).
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  ALARM_FRESH_MS,
  ALARM_MERGE_MS,
  CONNECTION_DEBOUNCE_MS,
  createActivity,
} from '../apps/desktop/src/main/activity.js';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { COMMAND_COOLDOWN_MS, isAnswer, parseTimerCommand } from '../apps/desktop/src/main/chatcommands.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { DEVICE_MS } from '../apps/desktop/src/main/devices.js';
import { createFakePorts } from '../apps/desktop/src/main/fake.js';
import { createJournal } from '../apps/desktop/src/main/journal.js';
import type { Notice } from '../apps/desktop/src/main/notify.js';
import { INFO_MS, TEAM_MS, TIME_MS } from '../apps/desktop/src/main/overview.js';
import { createSettings, createStore, DEFAULT_SETTINGS } from '../apps/desktop/src/main/settings.js';
import { diffTeam } from '../apps/desktop/src/main/teamwatch.js';
import { CHAT_TIMER_LIMIT, createTimers, TIMER_LIMIT } from '../apps/desktop/src/main/timers.js';
import { CHANNELS, type TeamMemberSummary, type TimerSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import {
  devices as deviceTable,
  eventLog,
  rustState,
  servers as serverTable,
  timers as timerTable,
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

const T0 = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 3_600_000;
const STEAM = '76561190000000011';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}

async function until2(cond: () => boolean, what: string, ms: number): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(10);
  }
}

const member = (steamId: string, name: string, m: Partial<TeamMemberSummary> = {}): TeamMemberSummary => ({
  steamId,
  name,
  online: true,
  alive: true,
  leader: false,
  grid: 'K14',
  x: null,
  y: null,
  deathAt: 0,
  spawnAt: 0,
  ...m,
});

describe('RCP-0032 Ereignisprotokoll', () => {
  it('[AK Protokoll] je Server, neueste zuerst, Filter nach Art, „mehr laden“ über die ID', () => {
    const time = { t: T0 };
    const journal = createJournal({ db: openDb(':memory:'), now: () => time.t });
    for (let i = 0; i < 5; i++) {
      time.t += 1000;
      journal.add({ relayId: 'r1', kind: i % 2 ? 'team' : 'device', text: `e${i}`, data: { type: 'x', i } });
    }
    journal.add({ relayId: 'r2', kind: 'alarm', text: 'fremd\nzweite Zeile', data: {} });
    const first = journal.list({ relayId: 'r1', limit: 2 });
    expect(first.entries.map((e) => e.text)).toEqual(['e4', 'e3']);
    expect(first.more).toBe(true);
    expect(first.entries[0]).toMatchObject({ relayId: 'r1', at: T0 + 5000, kind: 'device', data: { i: 4 } });
    const next = journal.list({ relayId: 'r1', limit: 10, before: first.entries[1]!.id });
    expect(next.entries.map((e) => e.text)).toEqual(['e2', 'e1', 'e0']);
    expect(next.more).toBe(false);
    expect(journal.list({ relayId: 'r1', kinds: ['team'], limit: 10 }).entries.map((e) => e.text)).toEqual([
      'e3',
      'e1',
    ]);
    // ohne Server: alle; Text ist eine druckbare Zeile
    expect(journal.list({ limit: 1 }).entries[0]).toMatchObject({ relayId: 'r2', text: 'fremd zweite Zeile' });
    expect(journal.countAfter('alarm', 0)).toBe(1);
    expect(journal.latest('alarm')?.relayId).toBe('r2');
    expect(journal.latest('timer')).toBeUndefined();
  });

  it('[AK Aufbewahrung] je Server bleiben nur die neuesten Einträge; andere Server sind nicht betroffen', () => {
    const db = openDb(':memory:');
    const journal = createJournal({ db, now: () => T0, keep: 3 });
    journal.add({ relayId: 'r2', kind: 'team', text: 'bleibt', data: {} });
    for (let i = 0; i < 7; i++) journal.add({ relayId: 'r1', kind: 'team', text: `e${i}`, data: {} });
    expect(journal.list({ relayId: 'r1', limit: 10 }).entries.map((e) => e.text)).toEqual(['e6', 'e5', 'e4']);
    expect(journal.list({ relayId: 'r2', limit: 10 }).entries).toHaveLength(1);
    expect(db.select().from(eventLog).all()).toHaveLength(4);
  });

  it('[AK Protokoll] `patch` ergänzt Daten und ersetzt den Text', () => {
    const journal = createJournal({ db: openDb(':memory:'), now: () => T0 });
    const e = journal.add({ relayId: 'r1', kind: 'alarm', text: 'a', data: { count: 1, name: 'x' } });
    expect(journal.patch(e.id, { data: { count: 2 } })).toMatchObject({ text: 'a', data: { count: 2, name: 'x' } });
    expect(journal.patch(e.id, { text: 'b' })).toMatchObject({ text: 'b', data: { count: 2 } });
    expect(journal.patch(999, { text: 'c' })).toBeUndefined();
  });
});

describe('RCP-0032 Ereignisprotokoll: Reihenfolge und Flut', () => {
  it('[Review 12] sortiert nach Zeit, dann ID; „mehr laden“ bleibt dabei lückenlos und ohne Doppelte', () => {
    const journal = createJournal({ db: openDb(':memory:'), now: () => T0 });
    // nachgetragene Einträge tragen eine frühere Zeit als ihre ID vermuten lässt
    const ats = [50, 10, 30, 30, 5, 40, 30, 20];
    ats.forEach((at, i) => journal.add({ relayId: 'r1', kind: 'team', text: `e${i}`, data: {}, at: T0 + at }));
    const all = journal.list({ relayId: 'r1', limit: 20 }).entries.map((e) => e.text);
    expect(all).toEqual(['e0', 'e5', 'e6', 'e3', 'e2', 'e7', 'e1', 'e4']);
    const paged: string[] = [];
    let before: number | undefined;
    for (;;) {
      const page = journal.list({ relayId: 'r1', limit: 3, before });
      paged.push(...page.entries.map((e) => e.text));
      if (!page.more) break;
      before = page.entries.at(-1)!.id;
    }
    expect(paged).toEqual(all);
  });

  it('[Review 4] eine Flut anderer Ereignisse verdrängt keine Alarme; Alarme haben ihre eigene Obergrenze', () => {
    const db = openDb(':memory:');
    const journal = createJournal({ db, now: () => T0, keep: 3, keepAlarms: 2 });
    journal.add({ relayId: 'r1', kind: 'alarm', text: 'a0', data: {} });
    for (let i = 0; i < 20; i++) journal.add({ relayId: 'r1', kind: 'timer', text: `t${i}`, data: {} });
    expect(journal.list({ relayId: 'r1', kinds: ['alarm'], limit: 10 }).entries.map((e) => e.text)).toEqual(['a0']);
    expect(journal.list({ relayId: 'r1', kinds: ['timer'], limit: 10 }).entries.map((e) => e.text)).toEqual([
      't19',
      't18',
      't17',
    ]);
    for (let i = 1; i < 4; i++) journal.add({ relayId: 'r1', kind: 'alarm', text: `a${i}`, data: {} });
    expect(journal.list({ relayId: 'r1', kinds: ['alarm'], limit: 10 }).entries.map((e) => e.text)).toEqual([
      'a3',
      'a2',
    ]);
    expect(db.select().from(eventLog).all()).toHaveLength(5);
  });
});

describe('RCP-0032 Einstellungen', () => {
  it('[AK Einstellungen] Standardwerte; nur bekannte Schalter mit Wahrheitswert; dauerhaft in rust_state', () => {
    const db = openDb(':memory:');
    const settings = createSettings(createStore(db));
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
    // RCP-0056: Befehle im Teamchat standardmäßig an
    expect(DEFAULT_SETTINGS).toMatchObject({ speech: false, silent: false, teamChat: true, death: true });
    expect(settings.set({ speech: true, silent: 'ja', fremd: true, teamChat: 1 })).toEqual({
      ...DEFAULT_SETTINGS,
      speech: true,
    });
    expect(settings.set(null)).toMatchObject({ speech: true });
    expect(createSettings(createStore(db)).get()).toMatchObject({ speech: true, teamChat: true });
    // kaputter Eintrag: Standardwerte statt Absturz
    db.update(rustState).set({ value: '{kaputt' }).where(eq(rustState.key, 'desktopSettings')).run();
    expect(settings.get()).toEqual(DEFAULT_SETTINGS);
  });
});

describe('RCP-0056 Einstellung „Befehle im Teamchat beantworten“', () => {
  const stored = (db: ReturnType<typeof openDb>) =>
    JSON.parse(db.select().from(rustState).where(eq(rustState.key, 'desktopSettings')).get()!.value) as unknown;
  const legacy = (db: ReturnType<typeof openDb>, value: Record<string, unknown>) =>
    db
      .insert(rustState)
      .values({ key: 'desktopSettings', value: JSON.stringify(value) })
      .run();
  const OLD_FULL = { ...DEFAULT_SETTINGS, teamChat: false };

  it('[AK B] nie gesetzt: an; ein anderer Schalter schreibt teamChat nicht mit', () => {
    const db = openDb(':memory:');
    const settings = createSettings(createStore(db));
    expect(settings.get().teamChat).toBe(true);
    settings.set({ speech: true });
    expect(stored(db)).toEqual({ speech: true, v: 2 });
    expect(createSettings(createStore(db)).get().teamChat).toBe(true);
  });

  it('[AK B] von Hand aus gesetzt: bleibt aus, auch nach weiteren Änderungen und Neustart', () => {
    const db = openDb(':memory:');
    createSettings(createStore(db)).set({ teamChat: false });
    const again = createSettings(createStore(db));
    again.set({ speech: true });
    expect(createSettings(createStore(db)).get()).toMatchObject({ teamChat: false, speech: true });
    expect(stored(db)).toEqual({ teamChat: false, speech: true, v: 2 });
  });

  it('[AK B] Eintrag einer früheren Fassung: teamChat true bleibt an, false (nicht unterscheidbar) wird an', () => {
    const on = openDb(':memory:');
    legacy(on, { ...OLD_FULL, teamChat: true, speech: true });
    expect(createSettings(createStore(on)).get()).toMatchObject({ teamChat: true, speech: true });
    const off = openDb(':memory:');
    legacy(off, { ...OLD_FULL, death: false });
    const settings = createSettings(createStore(off));
    expect(settings.get()).toMatchObject({ teamChat: true, death: false });
    // die nächste Änderung schreibt die neue Fassung; teamChat bleibt dabei „nie gesetzt“
    settings.set({ silent: true });
    expect(stored(off)).toMatchObject({ v: 2, death: false, silent: true });
    expect((stored(off) as Record<string, unknown>).teamChat).toBeUndefined();
  });
});

describe('RCP-0032 Team vergleichen', () => {
  it('[AK Team] online/offline, Tod mit Planquadrat, Respawn, Beitritt, Austritt, Leader, Name', () => {
    const prev = [
      member('1', 'Alice', { leader: true }),
      member('2', 'Bob', { online: false, grid: null }),
      member('3', 'Carl'),
      member('4', 'Dora', { alive: false }),
    ];
    const next = [
      member('1', 'Alice', { alive: false, grid: 'M10' }),
      member('2', 'Bobby', { online: true, leader: true }),
      member('4', 'Dora', { alive: true }),
      member('5', 'Eve'),
    ];
    expect(diffTeam(prev, next).map((c) => [c.type, c.text])).toEqual([
      ['join', 'Eve ist dem Team beigetreten'],
      ['leave', 'Carl hat das Team verlassen'],
      ['death', 'Alice ist gestorben (M10)'],
      ['name', 'Bob heißt jetzt Bobby'],
      ['online', 'Bobby ist online'],
      ['respawn', 'Dora ist respawnt'],
      ['leader', 'Bobby ist jetzt Teamleader'],
    ]);
    expect(diffTeam(prev, prev)).toEqual([]);
  });

  it('[AK Team] Tod und Respawn zwischen zwei Ständen (Zeitstempel); Ort ist dann der vorige Stand', () => {
    const prev = [member('1', 'Alice', { grid: 'B2', deathAt: 1000, spawnAt: 1000 })];
    const next = [member('1', 'Alice', { grid: 'Q20', deathAt: 5000, spawnAt: 6000 })];
    expect(diffTeam(prev, next).map((c) => c.text)).toEqual(['Alice ist gestorben (B2)', 'Alice ist respawnt']);
    const gone = [member('1', 'Alice', { alive: false, grid: null })];
    expect(diffTeam([member('1', 'Alice', { grid: null })], gone)[0]).toMatchObject({
      type: 'death',
      text: 'Alice ist gestorben (Position unbekannt)',
      grid: null,
    });
    expect(diffTeam([member('1', 'Alice')], [member('1', 'Alice', { online: false })])[0]!.text).toBe(
      'Alice ist offline',
    );
  });
});

describe('RCP-0032 Timer (Modul)', () => {
  function setup(db = openDb(':memory:'), t = T0) {
    const time = { t };
    const expired: [TimerSummary, boolean][] = [];
    const timers = createTimers({ db, now: () => time.t, onExpire: (timer, late) => expired.push([timer, late]) });
    return { db, time, timers, expired };
  }

  it('[AK Timer] anlegen, Reihenfolge nach Endzeit, abbrechen, Ablauf nach der Uhr der App', () => {
    const s = setup();
    s.timers.start();
    expect(s.timers.create('r1', ' Ofen\n2 ', 10 * 60_000, null)).toMatchObject({
      ok: true,
      timer: { name: 'Ofen 2', relayId: 'r1', endsAt: T0 + 600_000, createdAt: T0, by: null },
    });
    s.timers.create('r1', 'Recycler', 5 * 60_000, 'Dresh');
    s.timers.create('r1', '', 60_000, null);
    expect(s.timers.list().map((t) => [t.name, t.by])).toEqual([
      ['Timer', null],
      ['Recycler', 'Dresh'],
      ['Ofen 2', null],
    ]);
    const id = s.timers.list()[0]!.id;
    expect(s.timers.cancel(id)?.name).toBe('Timer');
    expect(s.timers.cancel(id)).toBeUndefined();
    s.time.t = T0 + 5 * 60_000 - 1;
    s.timers.check();
    expect(s.expired).toEqual([]);
    s.time.t += 1;
    s.timers.check();
    expect(s.expired.map(([t, late]) => [t.name, late])).toEqual([['Recycler', false]]);
    expect(s.timers.list().map((t) => t.name)).toEqual(['Ofen 2']);
    s.timers.stop();
  });

  it('[AK Timer] der Wecker meldet einen kurzen Timer von selbst', async () => {
    const expired: string[] = [];
    const timers = createTimers({ db: openDb(':memory:'), now: Date.now, onExpire: (t) => expired.push(t.name) });
    timers.start();
    timers.create('r1', 'kurz', 40, null);
    await until(() => expired.length === 1, 'Ablauf');
    expect(timers.list()).toEqual([]);
    timers.stop();
  });

  it('[AK Neustart] die Endzeit steht in der Datenbank; nach dem Start läuft der Timer weiter oder ist verspätet abgelaufen', () => {
    const a = setup();
    a.timers.start();
    a.timers.create('r1', 'kurz', 60_000, null);
    a.timers.create('r1', 'lang', 30 * 60_000, null);
    a.timers.stop();
    expect(a.db.select().from(timerTable).all()).toHaveLength(2);
    // neue Instanz auf derselben Datenbank, zehn Minuten später
    const b = setup(a.db, T0 + 10 * 60_000);
    expect(b.timers.list().map((t) => t.name)).toEqual(['kurz', 'lang']);
    b.timers.start();
    expect(b.expired.map(([t, late]) => [t.name, late, t.endsAt])).toEqual([['kurz', true, T0 + 60_000]]);
    expect(b.timers.list().map((t) => t.name)).toEqual(['lang']);
    b.timers.stop();
  });

  it('[Review 8] wirft `onExpire`, sind die übrigen Timer trotzdem gemeldet und der Wecker läuft weiter', async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const timers = createTimers({
      db: openDb(':memory:'),
      now: Date.now,
      onExpire: (t) => {
        seen.push(t.name);
        if (t.name.startsWith('kaputt')) throw new Error('Melden scheitert');
      },
      onError: (e) => errors.push(e),
    });
    timers.start();
    timers.create('r1', 'kaputt 1', 30, null);
    timers.create('r1', 'kaputt 2', 30, null);
    timers.create('r1', 'gleichzeitig', 30, null);
    // erst später fällig: nur ein neu gestellter Wecker meldet ihn
    timers.create('r1', 'danach', 120, null);
    await until(() => seen.length === 4, 'Wecker nach dem Fehler');
    expect(seen).toEqual(['kaputt 1', 'kaputt 2', 'gleichzeitig', 'danach']);
    expect(errors).toHaveLength(2);
    expect(timers.list()).toEqual([]);
    expect(() => timers.check()).not.toThrow();
    timers.stop();
  });

  it('[Review 8] `cancel` des nächsten Timers stellt den Wecker auf den übernächsten; nach `stop()` weckt nichts mehr', async () => {
    const expired: string[] = [];
    const timers = createTimers({ db: openDb(':memory:'), now: Date.now, onExpire: (t) => expired.push(t.name) });
    timers.start();
    const first = timers.create('r1', 'erster', 40, null);
    timers.create('r1', 'zweiter', 90, null);
    expect(first.ok && timers.cancel(first.timer.id)?.name).toBe('erster');
    await until(() => expired.length === 1, 'zweiter Timer');
    expect(expired).toEqual(['zweiter']);
    timers.stop();
    // nach `stop()` angelegt: gespeichert, aber kein Wecker
    expect(timers.create('r1', 'nach stop', 30, null).ok).toBe(true);
    await sleep(120);
    expect(expired).toEqual(['zweiter']);
    expect(timers.list().map((t) => t.name)).toEqual(['nach stop']);
  });

  it('[Review 4] aus dem Teamchat höchstens 5 Timer gleichzeitig, getrennt von der Grenze des Nutzers', () => {
    const s = setup();
    for (let i = 0; i < CHAT_TIMER_LIMIT; i++) expect(s.timers.create('r1', `c${i}`, 60_000, 'Dresh').ok).toBe(true);
    expect(s.timers.create('r1', 'zu viel', 60_000, 'Bob')).toMatchObject({ ok: false, text: /Höchstens 5 Timer aus/ });
    for (let i = 0; i < TIMER_LIMIT - CHAT_TIMER_LIMIT; i++) {
      expect(s.timers.create('r1', `n${i}`, 60_000, null).ok).toBe(true);
    }
    // der 21. Timer
    expect(s.timers.create('r1', 'voll', 60_000, null)).toMatchObject({ ok: false, text: /Höchstens 20/ });
    expect(s.timers.list()).toHaveLength(TIMER_LIMIT);
  });

  it('[AK Timer] Grenzen: Name, Dauer, Anzahl', () => {
    const s = setup();
    expect(s.timers.create('r1', 'x'.repeat(41), 60_000, null)).toMatchObject({ ok: false, text: /Name zu lang/ });
    for (const ms of [0, -5, Number.NaN, Infinity, 1441 * 60_000]) {
      expect(s.timers.create('r1', 'a', ms, null)).toMatchObject({ ok: false, text: /1 bis 1440 Minuten/ });
    }
    for (let i = 0; i < TIMER_LIMIT; i++) expect(s.timers.create('r1', `t${i}`, 60_000, null).ok).toBe(true);
    expect(s.timers.create('r1', 'zu viel', 60_000, null)).toMatchObject({ ok: false, text: /Höchstens 20/ });
  });
});

/** `createActivity` mit einer nachgestellten Verbindung (ohne Relay) */
function activitySetup(db = openDb(':memory:')) {
  const time = { t: T0 };
  if (db.select().from(serverTable).all().length === 0) {
    db.insert(serverTable)
      .values([
        { relayId: 'r1', name: 'Server Eins' },
        { relayId: 'r2', name: 'Server Zwei' },
      ])
      .run();
  }
  const link = {
    active: { relayId: 'r1', name: 'Server Eins' } as { relayId: string; name: string } | undefined,
    connected: true,
    connectionId: 1,
    reason: 'getrennt',
    playerId: 'me',
    team: undefined as { steamId: string; name: string; online: boolean }[] | undefined,
    teamCalls: [] as string[],
    requests: [] as Record<string, unknown>[],
    fail: false,
    /** hält Antworten an, bis es aufgelöst wird */
    hold: undefined as Promise<void> | undefined,
  };
  const servers = {
    active: () => link.active,
    connected: () => link.connected,
    connectionId: () => (link.connected ? link.connectionId : undefined),
    reason: () => link.reason,
    playerId: () => (link.connected ? link.playerId : undefined),
    team: async (relayId: string) => (link.teamCalls.push(relayId), link.team),
    request: async (body: Record<string, unknown>) => {
      if (!link.connected || link.fail) throw new RustPlusError('UNAVAILABLE', 'nicht verbunden');
      link.requests.push(body);
      await link.hold;
      return {};
    },
  } as unknown as ServerLink;
  const shown: Notice[] = [];
  const spoken: string[] = [];
  const logs: string[] = [];
  const cached = { team: undefined as TeamMemberSummary[] | undefined };
  /** Wartezeit vor Antworten im Teamchat (RCP-0056); in den meisten Tests 0 */
  const delay = { ms: 0 };
  let changes = 0;
  const activity = createActivity({
    db,
    servers,
    now: () => time.t,
    log: (a, t) => logs.push(`${a}: ${t}`),
    onChange: () => void changes++,
    notifier: { show: (n) => shown.push(n) },
    speak: (t) => spoken.push(t),
    time: async () => '14:22 – 31 Minuten bis Nacht',
    lastTeam: (relayId) => (relayId === 'r1' ? cached.team : undefined),
    answerDelay: () => delay.ms,
  });
  const events = (q: Record<string, unknown> = {}) => activity.api.events({ limit: 200, ...q }).events;
  const texts = (q: Record<string, unknown> = {}) => events(q).map((e) => e.text);
  const sent = () =>
    link.requests.filter((r) => 'sendTeamMessage' in r).map((r) => (r.sendTeamMessage as { message: string }).message);
  const chat = (text: string, name = 'Dresh') =>
    activity.broadcast({ teamMessage: { message: { steamId: '2', name, message: text } } });
  /** wartet, bis die Antworten im Teamchat verschickt sind */
  const flush = () => sleep(10);
  return {
    db,
    time,
    link,
    activity,
    api: activity.api,
    shown,
    spoken,
    logs,
    cached,
    events,
    texts,
    sent,
    chat,
    flush,
    delay,
    changes: () => changes,
  };
}

describe('RCP-0032 Alarme', () => {
  it('[AK Alarm] Push: Ereignis, Benachrichtigung, Zähler, frischer Alarm; Team-Kontext über eine eigene Abfrage', async () => {
    const s = activitySetup();
    s.link.team = [
      { steamId: '1', name: 'Alice', online: true },
      { steamId: '2', name: 'Bob', online: false },
    ];
    s.activity.pushAlarm('r1', 'Hauptbase', 'Your base is under attack!');
    expect(s.events()).toMatchObject([
      { kind: 'alarm', type: 'alarm', text: 'Raid-Alarm „Hauptbase“', relayId: 'r1', server: null, at: T0 },
    ]);
    expect(s.events()[0]!.alarm).toEqual({
      message: 'Your base is under attack!',
      count: 1,
      last: T0,
      teamOnline: null,
      teamTotal: null,
      // RCP-0041: ohne Battlemetrics-Modul keine Zeilen
      enemies: [],
    });
    expect(s.shown).toEqual([
      { title: 'Raid-Alarm „Hauptbase“', body: 'Your base is under attack! · Server Eins', silent: false },
    ]);
    expect(s.spoken).toEqual([]);
    await until(() => s.events()[0]!.alarm!.teamOnline !== null, 'Team-Kontext');
    expect(s.events()[0]!.alarm).toMatchObject({ teamOnline: ['Alice'], teamTotal: 2 });
    expect(s.link.teamCalls).toEqual(['r1']);
    expect(s.api.state()).toMatchObject({ unread: 1, alarm: { text: 'Raid-Alarm „Hauptbase“' } });
  });

  it('[AK Alarm] der letzte Team-Stand der Übersicht ist der Kontext, ohne weitere Abfrage', () => {
    const s = activitySetup();
    s.cached.team = [member('1', 'Alice'), member('2', 'Bob', { online: false }), member('3', 'Carl')];
    s.activity.pushAlarm('r1', 'Kern', '');
    expect(s.events()[0]!.alarm).toMatchObject({ teamOnline: ['Alice', 'Carl'], teamTotal: 3, message: '' });
    expect(s.link.teamCalls).toEqual([]);
    expect(s.shown[0]!.body).toBe('Server Eins');
  });

  it('[AK Doppelmeldung] Push und Broadcast kurz nacheinander sind ein Ereignis und eine Benachrichtigung', () => {
    const s = activitySetup();
    s.cached.team = [];
    // Titel des Pushs und Name des Geräts weichen ab: trotzdem dasselbe Auslösen
    s.activity.pushAlarm('r1', 'Alarm', 'Angriff');
    s.time.t += 800;
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '2', name: 'Alarm Kern' });
    expect(s.events()).toHaveLength(1);
    // der Name des Geräts ist genauer als der Titel
    expect(s.events()[0]).toMatchObject({ text: 'Raid-Alarm „Alarm Kern“', alarm: { message: 'Angriff', count: 1 } });
    expect(s.shown).toHaveLength(1);
    // umgekehrte Reihenfolge, gleicher Name
    s.time.t += ALARM_MERGE_MS + 1;
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '3', name: 'Tor' });
    s.activity.pushAlarm('r1', 'Tor', 'Angriff am Tor');
    expect(s.texts()).toEqual(['Raid-Alarm „Tor“', 'Raid-Alarm „Alarm Kern“']);
    expect(s.events()[0]!.alarm).toMatchObject({ message: 'Angriff am Tor', count: 1 });
    expect(s.shown).toHaveLength(2);
  });

  it('[AK Doppelmeldung] erneutes Auslösen in 10 s zählt hoch; danach ist es ein neuer Alarm', () => {
    const s = activitySetup();
    s.cached.team = [];
    s.activity.pushAlarm('r1', 'Kern', 'a');
    s.time.t += 3000;
    s.activity.pushAlarm('r1', 'Kern', 'a');
    expect(s.events()).toHaveLength(1);
    expect(s.events()[0]!.alarm).toMatchObject({ count: 2, last: T0 + 3000 });
    expect(s.shown).toHaveLength(1);
    // Push und Broadcast derselben Auslösung zählen nicht doppelt
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '2', name: 'Kern' });
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '2', name: 'Kern' });
    expect(s.events()[0]!.alarm).toMatchObject({ count: 2 });
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '2', name: 'Kern' });
    expect(s.events()[0]!.alarm).toMatchObject({ count: 3 });
    s.time.t += ALARM_MERGE_MS + 1;
    s.activity.pushAlarm('r1', 'Kern', 'a');
    expect(s.events()).toHaveLength(2);
    expect(s.shown).toHaveLength(2);
    // zwei verschiedene Alarme über dieselbe Quelle bleiben zwei
    s.activity.pushAlarm('r1', 'Tor', 'b');
    expect(s.events()).toHaveLength(3);
  });

  const alarmDevice = (s: ReturnType<typeof activitySetup>, entityId: string, name: string, alias?: string) =>
    s.db
      .insert(deviceTable)
      .values({ relayId: 'r1', entityId, type: 'Smart Alarm', name, alias } as typeof deviceTable.$inferInsert)
      .run();

  it('[Review 2] zwei Smart Alarms mit gleichem Kopplungsnamen binnen 10 s bleiben zwei Alarme', () => {
    const s = activitySetup();
    s.cached.team = [];
    // real heißen gekoppelte Alarme oft alle „Smart Alarm“
    alarmDevice(s, '11', 'Smart Alarm');
    alarmDevice(s, '12', 'Smart Alarm');
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '11', name: 'Smart Alarm' });
    s.time.t += 2000;
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '12', name: 'Smart Alarm' });
    expect(s.events()).toHaveLength(2);
    expect(s.shown).toHaveLength(2);
    // die beiden Pushs (Titel = Kopplungsname) verteilen sich auf die beiden Alarme, ohne neue Ereignisse
    s.activity.pushAlarm('r1', 'Smart Alarm', 'eins');
    s.activity.pushAlarm('r1', 'Smart Alarm', 'zwei');
    expect(s.events()).toHaveLength(2);
    expect(s.shown).toHaveLength(2);
    expect(
      s
        .events()
        .map((e) => [e.alarm!.message, e.alarm!.count])
        .sort(),
    ).toEqual([
      ['eins', 1],
      ['zwei', 1],
    ]);
    // dasselbe Gerät noch einmal: zählt bei seinem Alarm hoch, nicht beim anderen
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '11', name: 'Smart Alarm' });
    expect(
      s
        .events()
        .map((e) => e.alarm!.count)
        .sort(),
    ).toEqual([1, 2]);
  });

  it('[Review 2] Push für Gerät B, während bei A nur der Push fehlt: eigener Alarm, der Broadcast von B gehört dazu', () => {
    const s = activitySetup();
    s.cached.team = [];
    alarmDevice(s, '11', 'Smart Alarm', 'Kern');
    alarmDevice(s, '12', 'Smart Alarm', 'Tor');
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '11', name: 'Kern' });
    s.activity.pushAlarm('r1', 'Tor', 'Angriff am Tor');
    expect(s.texts()).toEqual(['Raid-Alarm „Tor“', 'Raid-Alarm „Kern“']);
    expect(s.shown).toHaveLength(2);
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '12', name: 'Tor' });
    expect(s.events()).toHaveLength(2);
    expect(s.events()[0]!.alarm).toMatchObject({ message: 'Angriff am Tor', count: 1 });
    // der Push von A kommt zuletzt und landet bei A
    s.activity.pushAlarm('r1', 'Kern', 'Angriff am Kern');
    expect(s.events()).toHaveLength(2);
    expect(s.events()[1]!.alarm).toMatchObject({ message: 'Angriff am Kern', count: 1 });
    expect(s.shown).toHaveLength(2);
  });

  it('[Review 2] Broadcast vor Push mit frei gewähltem Titel: ein Alarm mit dem Namen des Geräts', () => {
    const s = activitySetup();
    s.cached.team = [];
    alarmDevice(s, '11', 'Smart Alarm', 'Kern');
    s.activity.device({ type: 'alarm', relayId: 'r1', entityId: '11', name: 'Kern' });
    s.time.t += 1500;
    s.activity.pushAlarm('r1', 'ALARM!!', 'Base wird geraidet');
    expect(s.events()).toHaveLength(1);
    expect(s.events()[0]).toMatchObject({
      text: 'Raid-Alarm „Kern“',
      alarm: { message: 'Base wird geraidet', count: 1 },
    });
    expect(s.shown).toHaveLength(1);
  });

  it('[Review] Eintrag des laufenden Alarms schon gelöscht (Aufbewahrung): das nächste Signal ist ein neuer Alarm', () => {
    const s = activitySetup();
    s.cached.team = [];
    s.activity.pushAlarm('r1', 'Kern', 'a');
    s.db.delete(eventLog).run();
    s.time.t += 1000;
    expect(() => s.activity.pushAlarm('r1', 'Kern', 'a')).not.toThrow();
    expect(s.events()).toHaveLength(1);
    expect(s.events()[0]!.alarm).toMatchObject({ count: 1 });
    expect(s.shown).toHaveLength(2);
  });

  it('[Review 9] Alarm-Push für einen nicht gekoppelten Server wird verworfen; die ID steht nicht im Log', () => {
    const s = activitySetup();
    s.activity.pushAlarm('fremd-relay-4711', 'Kern', 'a');
    expect(s.events({ scope: 'all' })).toEqual([]);
    expect(s.shown).toEqual([]);
    expect(s.api.state().unread).toBe(0);
    expect(s.logs).toEqual(['app: Alarm-Push für einen unbekannten Server verworfen']);
  });

  it('[AK anderer Server] der Alarm eines nicht aktiven Servers steht in dessen Protokoll und wird gemeldet', async () => {
    const s = activitySetup();
    s.link.team = [{ steamId: '9', name: 'Zed', online: true }];
    s.activity.pushAlarm('r2', 'Außenposten', 'Angriff');
    expect(s.shown[0]).toMatchObject({ title: 'Raid-Alarm „Außenposten“', body: 'Angriff · Server Zwei' });
    // das Protokoll des aktiven Servers bleibt leer, die Zeitleiste (alle Server) zeigt ihn mit Servernamen
    expect(s.events()).toEqual([]);
    expect(s.events({ scope: 'all', kinds: ['alarm'] })).toMatchObject([{ relayId: 'r2', server: 'Server Zwei' }]);
    await until(() => s.events({ scope: 'all' })[0]!.alarm!.teamOnline !== null, 'Team des anderen Servers');
    expect(s.link.teamCalls).toEqual(['r2']);
    expect(s.api.state()).toMatchObject({ unread: 1, alarm: { server: 'Server Zwei' } });
  });

  it('[AK Zähler] „gelesen“ setzt den Zähler zurück und blendet den Alarm aus; nach 10 min ist er nicht mehr frisch', () => {
    const s = activitySetup();
    s.cached.team = [];
    s.activity.pushAlarm('r1', 'Kern', '');
    s.time.t += ALARM_MERGE_MS + 1;
    s.activity.pushAlarm('r1', 'Tor', '');
    expect(s.api.state()).toMatchObject({ unread: 2, alarm: { text: 'Raid-Alarm „Tor“' } });
    s.time.t += ALARM_FRESH_MS;
    expect(s.api.state()).toMatchObject({ unread: 2, alarm: { text: 'Raid-Alarm „Tor“' } });
    s.time.t += 1;
    expect(s.api.state()).toMatchObject({ unread: 2, alarm: null });
    s.api.markRead();
    expect(s.api.state()).toMatchObject({ unread: 0, alarm: null });
    s.activity.pushAlarm('r1', 'Kern', '');
    expect(s.api.state()).toMatchObject({ unread: 1, alarm: { text: 'Raid-Alarm „Kern“' } });
    s.api.markRead();
    expect(s.api.state()).toMatchObject({ unread: 0, alarm: null });
    // der Merker ist dauerhaft
    expect(activitySetup(s.db).api.state().unread).toBe(0);
  });

  it('[AK Sprachausgabe] nur eingeschaltet; „stumm“ gilt für den Ton der Benachrichtigung', () => {
    const s = activitySetup();
    s.cached.team = [];
    s.api.setSettings({ speech: true, silent: true });
    s.activity.pushAlarm('r1', 'Hauptbase', '');
    expect(s.spoken).toEqual(['Raid-Alarm Hauptbase']);
    expect(s.shown[0]!.silent).toBe(true);
    s.api.testNotification();
    expect(s.shown[1]).toMatchObject({ title: 'Test-Benachrichtigung', silent: true });
    expect(s.spoken).toHaveLength(2);
  });
});

describe('RCP-0032 Team, Geräte, Verbindung im Protokoll', () => {
  it('[AK Team] der erste Stand je Verbindung wird nur übernommen; danach Ereignisse', () => {
    const s = activitySetup();
    const a = [member('me', 'Ich'), member('2', 'Bob'), member('3', 'Carl', { online: false })];
    s.activity.team('r1', 1, a);
    expect(s.events()).toEqual([]);
    s.activity.team('r1', 1, [
      member('me', 'Ich', { alive: false, grid: 'C3' }),
      member('2', 'Bob', { alive: false, grid: 'Q20' }),
      member('3', 'Carl'),
    ]);
    expect(s.texts()).toEqual(['Carl ist online', 'Bob ist gestorben (Q20)', 'Ich ist gestorben (C3)']);
    expect(s.events()[1]).toMatchObject({ kind: 'team', type: 'death' });
    // Standard: Tod ja (außer dem eigenen), online/offline nein
    expect(s.shown.map((n) => n.title)).toEqual(['Bob ist gestorben (Q20)']);
    s.api.setSettings({ teamOnline: true, death: false });
    s.activity.team('r1', 1, [member('me', 'Ich'), member('2', 'Bob'), member('3', 'Carl', { online: false })]);
    expect(s.shown.map((n) => n.title)).toEqual(['Bob ist gestorben (Q20)', 'Carl ist offline']);
  });

  it('[AK Serverwechsel] neue Verbindung oder anderer Server: der alte Stand löst nichts aus', () => {
    const s = activitySetup();
    s.activity.team('r1', 1, [member('1', 'Alice')]);
    // neue Verbindung zum selben Server
    s.activity.team('r1', 2, [member('1', 'Alice', { online: false })]);
    // anderer Server mit anderem Team
    s.activity.team('r2', 3, [member('7', 'Zed')]);
    expect(s.events({ scope: 'all' })).toEqual([]);
    s.activity.team('r2', 3, [member('7', 'Zed', { online: false })]);
    expect(s.events({ scope: 'all' })).toMatchObject([{ relayId: 'r2', text: 'Zed ist offline' }]);
  });

  it('[AK Geräte] Schalter (über die App oder ohne Angabe), nicht erreichbar/wieder da, Upkeep', () => {
    const s = activitySetup();
    const base = { relayId: 'r1', entityId: '1', name: 'Licht' };
    s.activity.device({ ...base, type: 'switch', on: true, byApp: true });
    s.activity.device({ ...base, type: 'switch', on: false, byApp: false });
    s.activity.device({ ...base, type: 'unreachable' });
    s.activity.device({ ...base, type: 'reachable' });
    s.activity.device({ relayId: 'r1', entityId: '3', name: 'Haupt-TC', type: 'upkeep', left: 7 * 3_600_000 + 60_000 });
    s.activity.device({ relayId: 'r1', entityId: '3', name: 'Haupt-TC', type: 'upkeep', left: 0 });
    expect(s.texts().reverse()).toEqual([
      'Licht eingeschaltet (App)',
      'Licht ausgeschaltet',
      'Licht ist nicht erreichbar',
      'Licht ist wieder erreichbar',
      'Upkeep von Haupt-TC reicht nur noch 7 h 1 min',
      'Upkeep von Haupt-TC verfällt',
    ]);
    expect(s.events({ kinds: ['device'] })).toHaveLength(6);
    expect(s.shown.map((n) => n.title)).toEqual([
      'Upkeep von Haupt-TC reicht nur noch 7 h 1 min',
      'Upkeep von Haupt-TC verfällt',
    ]);
    s.api.setSettings({ upkeep: false });
    s.activity.device({ relayId: 'r1', entityId: '3', name: 'Haupt-TC', type: 'upkeep', left: 1 });
    expect(s.shown).toHaveLength(2);
  });

  it('[AK Verbindung] kurze Aussetzer erzeugen keinen Eintrag; längere „getrennt“ und „wieder verbunden“', () => {
    const s = activitySetup();
    s.activity.connected();
    // kurzer Aussetzer
    s.link.connected = false;
    s.time.t += 5_000;
    s.activity.watch();
    s.time.t += CONNECTION_DEBOUNCE_MS - 1;
    s.activity.watch();
    s.link.connected = true;
    s.activity.connected();
    expect(s.events()).toEqual([]);
    // langer Ausfall: der Eintrag trägt den Zeitpunkt, an dem er zuerst auffiel
    s.link.connected = false;
    s.link.reason = 'Server antwortet nicht';
    s.time.t += 1000;
    const lostAt = s.time.t;
    s.activity.watch();
    s.time.t += CONNECTION_DEBOUNCE_MS;
    s.activity.watch();
    s.activity.watch();
    expect(s.events()).toMatchObject([
      { kind: 'connection', type: 'lost', text: 'Verbindung getrennt: Server antwortet nicht', at: lostAt },
    ]);
    s.time.t += 5 * 60_000;
    s.link.connected = true;
    s.activity.connected();
    s.activity.watch();
    expect(s.texts()).toEqual(['Wieder verbunden (nach 5 min)', 'Verbindung getrennt: Server antwortet nicht']);
    expect(s.shown).toEqual([]);
  });

  it('[Review 1] offener WebSocket ohne Antwort des Spielservers gilt nicht als Verbindung', () => {
    const s = activitySetup();
    // Start bei abgeschaltetem Spielserver: das Relay nimmt an, `onConnected` kommt nie
    for (let i = 0; i < 6; i++) {
      s.link.connected = i % 2 === 0;
      s.link.connectionId += 1;
      s.time.t += 35_000;
      s.activity.watch();
    }
    expect(s.events()).toEqual([]);
    // einmal bestätigt, dann fällt der Spielserver aus: ein „getrennt“, danach trotz Flattern nichts mehr
    s.link.connected = true;
    s.activity.connected();
    s.link.connected = false;
    s.time.t += 1000;
    s.activity.watch();
    for (let i = 0; i < 6; i++) {
      s.link.connected = i % 2 === 0;
      s.link.connectionId += 1;
      s.time.t += 35_000;
      s.activity.watch();
    }
    expect(s.texts()).toEqual(['Verbindung getrennt: Server antwortet nicht']);
    // erst die bestätigte Verbindung meldet „wieder verbunden“
    s.link.connected = true;
    s.link.connectionId += 1;
    s.activity.watch();
    expect(s.events()).toHaveLength(1);
    s.activity.connected();
    expect(s.texts()[0]).toMatch(/^Wieder verbunden \(nach 3 min\)$/);
    expect(s.events()).toHaveLength(2);
  });

  it('[AK Verbindung] ohne vorherige Verbindung (Start) und nach einem Serverwechsel steht nichts im Protokoll', () => {
    const s = activitySetup();
    s.link.connected = false;
    s.activity.watch();
    s.time.t += 10 * CONNECTION_DEBOUNCE_MS;
    s.activity.watch();
    s.link.connected = true;
    s.activity.connected();
    // Wechsel: der neue Server ist noch nicht verbunden
    s.link.active = { relayId: 'r2', name: 'Server Zwei' };
    s.link.connected = false;
    s.activity.watch();
    s.time.t += 10 * CONNECTION_DEBOUNCE_MS;
    s.activity.watch();
    expect(s.events({ scope: 'all' })).toEqual([]);
  });
});

describe('RCP-0032 Timer und Teamchat', () => {
  it('[AK Timer] anlegen und abbrechen über die App: Ereignisse; Ablauf: Ereignis, Benachrichtigung, Sprachausgabe', () => {
    const s = activitySetup();
    s.activity.start();
    expect(s.api.createTimer('Recycler', 10)).toEqual({ ok: true });
    expect(s.api.createTimer('Ofen', 5)).toEqual({ ok: true });
    expect(s.api.state().timers.map((t) => [t.name, t.endsAt - T0, t.relayId])).toEqual([
      ['Ofen', 300_000, 'r1'],
      ['Recycler', 600_000, 'r1'],
    ]);
    expect(s.api.cancelTimer(s.api.state().timers[1]!.id)).toEqual({ ok: true });
    expect(s.api.cancelTimer(999)).toMatchObject({ ok: false, text: /läuft nicht mehr/ });
    s.api.setSettings({ speech: true });
    s.time.t += 300_000;
    s.activity.watch();
    expect(s.texts({ kinds: ['timer'] })).toEqual([
      'Timer „Ofen“ ist abgelaufen',
      'Timer „Recycler“ abgebrochen',
      'Timer „Ofen“ gestartet (5 min)',
      'Timer „Recycler“ gestartet (10 min)',
    ]);
    expect(s.events()[0]).toMatchObject({ kind: 'timer', type: 'expired', at: T0 + 300_000 });
    expect(s.shown.map((n) => n.title)).toEqual(['Timer „Ofen“ ist abgelaufen']);
    expect(s.spoken).toEqual(['Timer Ofen abgelaufen']);
    expect(s.api.state().timers).toEqual([]);
    // im Teamchat nichts: die Einstellung ist aus
    expect(s.sent()).toEqual([]);
    s.api.setSettings({ timer: false });
    s.api.createTimer('still', 1);
    s.time.t += 60_000;
    s.activity.watch();
    expect(s.shown).toHaveLength(1);
    s.activity.stop();
  });

  it('[AK Timer] Eingaben: ganze Minuten von 1 bis 1440, ohne aktiven Server kein Timer', () => {
    const s = activitySetup();
    for (const m of [0, 1.5, -1, 1441, Number.NaN]) {
      expect(s.api.createTimer('a', m)).toMatchObject({ ok: false, text: /1 bis 1440/ });
    }
    s.link.active = undefined;
    expect(s.api.createTimer('a', 5)).toEqual({ ok: false, text: 'Kein aktiver Server.' });
    expect(s.api.state()).toMatchObject({ relayId: null, timers: [], wipeAt: null });
    expect(s.api.events({})).toEqual({ relayId: null, events: [], more: false });
  });

  it('[AK Teamchat] ausgeschaltet: keine Antwort, kein Timer, keine Anmeldung am Teamchat', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: false });
    s.activity.connected();
    s.chat('!timer Recycler 10');
    s.chat('!time');
    await s.flush();
    expect(s.link.requests).toEqual([]);
    expect(s.api.state().timers).toEqual([]);
  });

  it('[AK Teamchat] eingeschaltet: !timer <name> <min>, !timer (Liste), !time; Anmeldung einmal je Verbindung', async () => {
    const s = activitySetup();
    s.activity.start();
    s.api.setSettings({ teamChat: true });
    s.activity.connected();
    s.api.setSettings({ death: true });
    expect(s.link.requests).toEqual([{ getTeamChat: {} }]);
    s.chat('  !Timer Recycler groß 10 ');
    await s.flush();
    expect(s.sent()).toEqual(['Timer „Recycler groß“ läuft: 10 min']);
    expect(s.api.state().timers).toMatchObject([{ name: 'Recycler groß', endsAt: T0 + 600_000, by: 'Dresh' }]);
    expect(s.texts()[0]).toBe('Timer „Recycler groß“ gestartet (10 min) von Dresh');
    s.time.t += 19_000;
    s.chat('!timer');
    await s.flush();
    s.chat('!time');
    await s.flush();
    // je Art gilt eine Abklingzeit von 3 s
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer 5');
    await s.flush();
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer zehn Minuten');
    await s.flush();
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer Ofen 0');
    await s.flush();
    expect(s.sent().slice(1)).toEqual([
      'Timer: Recycler groß 9:41',
      '14:22 – 31 Minuten bis Nacht',
      'Timer „Timer“ läuft: 5 min',
      'Aufruf: !timer <Name> <Minuten> oder !timer für die Liste',
      'Timer: 1 bis 1440 Minuten',
    ]);
    // gewöhnliche Nachrichten und fremde Befehle bleiben unbeantwortet
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('hallo !timer');
    s.chat('!timerx 5');
    // die eigene Antwort kommt als Broadcast zurück und löst nichts aus
    s.chat('Timer „Recycler groß“ läuft: 10 min', 'Ich');
    s.chat('Aufruf: !timer <Name> <Minuten> oder !timer für die Liste', 'Ich');
    s.chat('!rust status');
    await s.flush();
    expect(s.sent()).toHaveLength(6);
    // im Log stehen weder Inhalte noch Namen aus dem Teamchat
    expect(s.logs.join('\n')).not.toMatch(/Recycler|Dresh|hallo/);
    expect(s.logs).toContain('teamchat: Timer über den Teamchat angelegt');
    s.activity.stop();
  });

  // RCP-0056: angesagt werden nur Timer aus `!timer`, deren Anlegen diese App bestätigt hat (späte Antwort)
  it('[AK Teamchat] Ansage bei Ablauf nur für bestätigte Chat-Timer, für den aktiven Server und nicht verspätet', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: true });
    s.activity.connected();
    s.activity.start();
    s.chat('!timer Ofen 1');
    await s.flush();
    expect(s.sent()).toEqual(['Timer „Ofen“ läuft: 1 min']);
    // in der App angelegt: nie im Teamchat
    s.api.createTimer('Eigener', 1);
    s.time.t += 60_000;
    s.activity.watch();
    await s.flush();
    expect(s.sent()).toEqual(['Timer „Ofen“ läuft: 1 min', 'Timer „Ofen“ ist abgelaufen']);
    expect(s.texts().slice(0, 2).sort()).toEqual(['Timer „Eigener“ ist abgelaufen', 'Timer „Ofen“ ist abgelaufen']);
    // anderer Server aktiv: keine Ansage dort
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer Recycler 1');
    await s.flush();
    s.link.active = { relayId: 'r2', name: 'Server Zwei' };
    s.time.t += 60_000;
    s.activity.watch();
    await s.flush();
    expect(s.sent()).toHaveLength(3);
    expect(s.events({ scope: 'all', kinds: ['timer'] })[0]).toMatchObject({ relayId: 'r1', type: 'expired' });
    // abgebrochen: keine Ansage
    s.link.active = { relayId: 'r1', name: 'Server Eins' };
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer Weg 1');
    await s.flush();
    s.api.cancelTimer(s.api.state().timers[0]!.id);
    s.time.t += 60_000;
    s.activity.watch();
    await s.flush();
    expect(s.sent()).toHaveLength(4);
    // abgelaufen, während die App aus war: Ereignis und Benachrichtigung, aber keine Ansage
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer Spät 1');
    await s.flush();
    s.activity.stop();
    const b = activitySetup(s.db);
    b.activity.connected();
    b.time.t = s.time.t + 10 * 60_000;
    b.activity.start();
    await b.flush();
    expect(b.texts()[0]).toBe('Timer „Spät“ ist abgelaufen');
    expect(b.shown).toHaveLength(1);
    expect(b.sent()).toEqual([]);
    b.activity.stop();
  });

  it('[RCP-0056] steht in der Wartezeit schon eine Antwort im Chat, schweigt die App; der Timer entsteht trotzdem', async () => {
    const s = activitySetup();
    s.activity.connected();
    s.activity.start();
    s.delay.ms = 80;
    // Frage und Antwort einer anderen App (anderer Absender) innerhalb der Wartezeit
    s.chat('!time', 'Bob');
    s.chat('09:15 – 3 Minuten bis Tag', 'Carla');
    s.chat('!timer Ofen 5', 'Bob');
    s.chat('Timer „Ofen“ läuft: 5 min', 'Carla');
    await sleep(200);
    expect(s.sent()).toEqual([]);
    expect(s.link.requests.filter((r) => 'getTime' in r)).toEqual([]);
    expect(s.api.state().timers).toMatchObject([{ name: 'Ofen', by: 'Bob' }]);
    expect(s.logs).toContain('teamchat: !time schon von einer anderen App beantwortet');
    // eine Antwort, die nicht passt, hält die eigene nicht auf
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!time', 'Bob');
    s.chat('14:22 Uhr ist es', 'Carla');
    s.chat('!timer', 'Bob');
    s.chat('Timer abgelaufen', 'Carla');
    await sleep(200);
    expect(s.sent()).toEqual(['14:22 – 31 Minuten bis Nacht', 'Timer: Ofen 4:57']);
    // die Ansage beim Ablauf macht nur, wer bestätigt hat: hier niemand von dieser App
    s.time.t += 5 * 60_000;
    s.activity.watch();
    await sleep(50);
    expect(s.sent()).toHaveLength(2);
    s.activity.stop();
  });

  it('[RCP-0056] die Wartezeit liegt zwischen 0,3 und 1,5 s; ausgeschaltet während der Wartezeit: keine Antwort', async () => {
    const { ANSWER_DELAY_MIN_MS, ANSWER_DELAY_MAX_MS } = await import('../apps/desktop/src/main/chatcommands.js');
    expect([ANSWER_DELAY_MIN_MS, ANSWER_DELAY_MAX_MS]).toEqual([300, 1_500]);
    const s = activitySetup();
    s.activity.connected();
    s.delay.ms = 60;
    s.chat('!time');
    s.api.setSettings({ teamChat: false });
    await sleep(150);
    expect(s.sent()).toEqual([]);
  });

  it('[RCP-0056] Form der Antworten: `!time` wie beim Bot, `!timer` wie die App sie schreibt, unabhängig vom Absender', () => {
    for (const t of [
      '14:22 – 31 Minuten bis Nacht',
      '06:01 – 1 Minute bis Tag',
      '23:59 (Tag-/Nacht-Länge wird noch gemessen)',
    ]) {
      expect(isAnswer('time', t), t).toBe(true);
    }
    for (const t of ['14:22', 'Keine Zeit: Server antwortet nicht', '!time', 'es ist 14:22 – 31 Minuten bis Nacht']) {
      expect(isAnswer('time', t), t).toBe(false);
    }
    for (const t of [
      'Timer „Ofen“ läuft: 3 min',
      'Timer: Ofen 2:59, Recycler 1:02:00',
      'Timer: 1 bis 1440 Minuten',
      'Timer: Höchstens 5 Timer aus dem Teamchat gleichzeitig.',
      'Keine Timer. Anlegen: !timer <Name> <Minuten>',
      'Aufruf: !timer <Name> <Minuten> oder !timer für die Liste',
    ]) {
      expect(isAnswer('timer', t), t).toBe(true);
    }
    for (const t of ['Timer „Ofen“ ist abgelaufen', '!timer Ofen 3', '14:22 – 31 Minuten bis Nacht']) {
      expect(isAnswer('timer', t), t).toBe(false);
    }
  });

  it('[AK Teamchat] lange Antworten sind auf 128 Zeichen gekürzt; ohne Verbindung nur ein Eintrag im Log', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: true });
    s.activity.connected();
    for (let i = 0; i < 8; i++) s.api.createTimer(`Ein ziemlich langer Name ${i}`, 60);
    s.chat('!timer');
    await s.flush();
    expect([...s.sent()[0]!]).toHaveLength(128);
    expect(s.sent()[0]!.endsWith('…')).toBe(true);
    s.link.connected = false;
    s.chat('!time');
    await s.flush();
    expect(s.sent()).toHaveLength(1);
    expect(s.logs.at(-1)).toBe('teamchat: !time nicht beantwortet: keine Verbindung');
  });

  it('[Review 4] Abklingzeit: viele Befehle hintereinander ergeben eine Antwort und einen Timer', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: true });
    s.activity.connected();
    for (let i = 0; i < 30; i++) {
      s.chat(`!timer Flut${i} 1`);
      s.chat('!time');
      s.time.t += 50;
    }
    await s.flush();
    expect(s.sent()).toEqual(['Timer „Flut0“ läuft: 1 min', '14:22 – 31 Minuten bis Nacht']);
    expect(s.api.state().timers.map((t) => t.name)).toEqual(['Flut0']);
    expect(s.events({ kinds: ['timer'] })).toHaveLength(1);
    // nach der Abklingzeit geht der nächste durch
    s.time.t += COMMAND_COOLDOWN_MS;
    s.chat('!timer Danach 1');
    await s.flush();
    expect(s.api.state().timers.map((t) => t.name)).toEqual(['Flut0', 'Danach']);
  });

  it('[Review 4] ein zweites `!timer`, während die Antwort auf das erste aussteht, wird verworfen', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: true });
    s.activity.connected();
    let release!: () => void;
    s.link.hold = new Promise<void>((r) => (release = r));
    s.chat('!timer Erster 1');
    await s.flush();
    // die Abklingzeit ist um, die Antwort hängt aber noch
    s.time.t += 10 * COMMAND_COOLDOWN_MS;
    s.chat('!timer Zweiter 1');
    await s.flush();
    expect(s.api.state().timers.map((t) => t.name)).toEqual(['Erster']);
    release();
    s.link.hold = undefined;
    await s.flush();
    s.chat('!timer Dritter 1');
    await s.flush();
    expect(s.api.state().timers.map((t) => t.name)).toEqual(['Erster', 'Dritter']);
    expect(s.sent()).toEqual(['Timer „Erster“ läuft: 1 min', 'Timer „Dritter“ läuft: 1 min']);
  });

  it('[Review 4] höchstens 5 Timer aus dem Teamchat; der Nutzer kann weiter anlegen; Sprachausgabe ohne den Namen', async () => {
    const s = activitySetup();
    s.api.setSettings({ teamChat: true, speech: true });
    s.activity.connected();
    s.activity.start();
    for (let i = 0; i < CHAT_TIMER_LIMIT + 1; i++) {
      s.chat(`!timer Chat${i} ${i + 1}`);
      await s.flush();
      s.time.t += COMMAND_COOLDOWN_MS;
    }
    expect(s.sent().at(-1)).toBe('Timer: Höchstens 5 Timer aus dem Teamchat gleichzeitig.');
    expect(s.api.state().timers).toHaveLength(CHAT_TIMER_LIMIT);
    expect(s.api.createTimer('Eigener', 30)).toEqual({ ok: true });
    // Ablauf eines Chat-Timers: gesprochen wird nicht der frei gewählte Name
    s.time.t = T0 + 60_000;
    s.activity.watch();
    expect(s.texts()[0]).toBe('Timer „Chat0“ ist abgelaufen');
    expect(s.spoken).toEqual(['Timer abgelaufen']);
    s.activity.stop();
  });

  it('[AK Teamchat] Aufruf zerlegen', () => {
    expect(parseTimerCommand('')).toEqual({ list: true });
    expect(parseTimerCommand('  Ofen  12 ')).toEqual({ name: 'Ofen', minutes: 12 });
    expect(parseTimerCommand('Ofen 2 15')).toEqual({ name: 'Ofen 2', minutes: 15 });
    expect(parseTimerCommand('7')).toEqual({ name: 'Timer', minutes: 7 });
    expect(parseTimerCommand('Ofen')).toBeNull();
    expect(parseTimerCommand('Ofen 1.5')).toBeNull();
    expect(parseTimerCommand('Ofen 123456')).toBeNull();
  });
});

describe('RCP-0032 Wipe und Brücke', () => {
  it('[AK Wipe] Zeitpunkt je Server eintragen, ändern, löschen; nur Zukunft und nur bekannte Server', () => {
    const s = activitySetup();
    const at = T0 + 7 * DAY;
    expect(s.api.setWipe('r1', at)).toEqual({ ok: true });
    expect(s.api.setWipe('r2', at + DAY)).toEqual({ ok: true });
    expect(s.api.state().wipeAt).toBe(at);
    expect(s.api.setWipe('r1', T0 - 1)).toMatchObject({ ok: false, text: /Zukunft/ });
    expect(s.api.setWipe('r1', T0 + 401 * DAY)).toMatchObject({ ok: false });
    expect(s.api.setWipe('fremd', at)).toEqual({ ok: false, text: 'Server unbekannt.' });
    // dauerhaft, je Server
    const b = activitySetup(s.db);
    expect(b.api.state().wipeAt).toBe(at);
    b.link.active = { relayId: 'r2', name: 'Server Zwei' };
    expect(b.api.state().wipeAt).toBe(at + DAY);
    expect(b.api.setWipe('r2', null)).toEqual({ ok: true });
    expect(b.api.state().wipeAt).toBeNull();
  });

  it('[AK Brücke] Abfrage der Ereignisse wird bereinigt (Arten, Grenze, Bereich)', () => {
    const s = activitySetup();
    for (let i = 0; i < 3; i++) s.activity.device({ relayId: 'r1', entityId: '1', name: 'L', type: 'reachable' });
    expect(s.api.events(undefined).events).toHaveLength(3);
    expect(s.api.events('x').events).toHaveLength(3);
    expect(s.api.events({ limit: 0 }).events).toHaveLength(1);
    expect(s.api.events({ limit: 1 })).toMatchObject({ relayId: 'r1', more: true });
    expect(s.api.events({ limit: 'viele', before: -3, kinds: 'alarm' }).events).toHaveLength(3);
    expect(s.api.events({ kinds: ['fremd', 'device'] }).events).toHaveLength(3);
    expect(s.api.events({ kinds: ['alarm'] }).events).toHaveLength(0);
  });

  it('[AK Brücke] Kanäle prüfen Typen, bevor etwas geschieht; der Probe-Kanal fehlt ohne Probe-Modus', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => (calls.push([name, ...args]), { ok: true as const });
    const deps = {
      activity: {
        state: () => ({}) as never,
        events: (q: unknown) => (calls.push(['events', q]), { relayId: null, events: [], more: false }),
        markRead: () => void calls.push(['read']),
        createTimer: record('create'),
        cancelTimer: record('cancel'),
        setWipe: record('wipe'),
        settings: () => DEFAULT_SETTINGS,
        setSettings: (p: unknown) => (calls.push(['settings', p]), DEFAULT_SETTINGS),
        testNotification: record('test'),
      },
      trusted: () => true,
    };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, deps as never);
    expect(handlers.has(CHANNELS.probe)).toBe(false);
    const bad = { ok: false, text: 'Ungültige Eingabe.' };
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(call(CHANNELS.createTimer, 'Ofen', 5)).toEqual({ ok: true });
    expect(call(CHANNELS.cancelTimer, 3)).toEqual({ ok: true });
    expect(call(CHANNELS.setWipe, 'r1', null)).toEqual({ ok: true });
    expect(call(CHANNELS.setWipe, 'r1', 5)).toEqual({ ok: true });
    expect(calls).toEqual([
      ['create', 'Ofen', 5],
      ['cancel', 3],
      ['wipe', 'r1', null],
      ['wipe', 'r1', 5],
    ]);
    calls.length = 0;
    for (const args of [['Ofen', '5'], [5, 5], ['x'.repeat(201), 5], ['Ofen'], []]) {
      expect(call(CHANNELS.createTimer, ...args)).toEqual(bad);
    }
    for (const arg of ['1', 0, -1, 1.5, null, undefined]) expect(call(CHANNELS.cancelTimer, arg)).toEqual(bad);
    for (const args of [
      ['', 5],
      [7, 5],
      ['r1', '5'],
      ['r1', Number.NaN],
      ['r1', undefined],
    ]) {
      expect(call(CHANNELS.setWipe, ...args)).toEqual(bad);
    }
    expect(calls).toEqual([]);
    // mit Probe-Modus gibt es den Kanal
    const withProbe = new Map<string, unknown>();
    registerBridge({ handle: (c, l) => void withProbe.set(c, l) }, { ...deps, probe: () => true } as never);
    expect(withProbe.has(CHANNELS.probe)).toBe(true);
  });
});

type Events = {
  status(s: 'connecting' | 'connected' | 'closed', reason?: string): void;
  broadcast(b: Record<string, unknown>): void;
};

/** Relay mit Team, Geräten und Teamchat */
class FakeRelay implements RustPlusRelay {
  requests: string[] = [];
  sent: string[] = [];
  team = [
    { steamId: STEAM, name: 'Alice', x: 1800, y: 2300, isOnline: true, isAlive: true },
    { steamId: '2', name: 'Bob', x: 2100, y: 2200, isOnline: true, isAlive: true },
  ];
  entities = new Map<string, Record<string, unknown>>();
  current: { serverId: string; events: Events } | undefined;
  connects = 0;
  /** `getInfo` wartet darauf (Spielserver antwortet nicht) */
  infoGate: Promise<void> | undefined;
  /** `getInfo`, `getTime`, `getTeamInfo` scheitern */
  failData = false;
  /** Fehler des Servers für jede Geräte-Anfrage, z. B. `rate_limit` */
  deviceError: string | undefined;
  /** Der Server beendet die bestehende Verbindung */
  drop(why: string) {
    this.current!.events.status('closed', why);
  }
  connect(opts: { serverId: string }, events: Events): RelayConnection {
    let closed = false;
    this.connects += 1;
    this.current = { serverId: opts.serverId, events };
    queueMicrotask(() => events.status('connected'));
    return {
      request: async (body) => {
        if (closed) throw new RustPlusError('UNAVAILABLE', 'geschlossen');
        const kind = Object.keys(body).find((k) => k !== 'entityId')!;
        this.requests.push(`${opts.serverId} ${kind}`);
        if (kind === 'getInfo') await this.infoGate;
        if (this.failData && ['getInfo', 'getTime', 'getTeamInfo'].includes(kind)) {
          throw new RustPlusError('UNAVAILABLE', 'keine Antwort vom Relay');
        }
        if (this.deviceError && (kind === 'getEntityInfo' || kind === 'setEntityValue')) {
          throw new RustPlusError('UNAVAILABLE', `Relay-Fehler: {"error":"${this.deviceError}"}`);
        }
        if (kind === 'getInfo') return { info: { players: 1, maxPlayers: 10, mapSize: 3750 } };
        if (kind === 'getTime') {
          return { time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 7, sunset: 20, time: 14.37 } };
        }
        if (kind === 'getTeamInfo') {
          return { teamInfo: { leaderSteamId: STEAM, members: structuredClone(this.team) } };
        }
        if (kind === 'sendTeamMessage') {
          this.sent.push((body.sendTeamMessage as { message: string }).message);
          return { success: {} };
        }
        if (kind === 'getEntityInfo' || kind === 'setEntityValue') {
          const payload = this.entities.get(`${opts.serverId}:${Number(body.entityId)}`);
          if (!payload) throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');
          if (kind === 'setEntityValue') {
            payload.value = (body.setEntityValue as { value: boolean }).value;
            return { success: {} };
          }
          return { entityInfo: { type: 1, payload: { ...payload } } };
        }
        return {};
      },
      close: () => void (closed = true),
    };
  }
  count(kind: string, serverId = 'relay-1') {
    return this.requests.filter((r) => r === `${serverId} ${kind}`).length;
  }
  broadcast(b: Record<string, unknown>) {
    this.current!.events.broadcast(b);
  }
}

async function coreSetup(db = openDb(':memory:'), t = T0, prepare?: (relay: FakeRelay) => void) {
  const time = { t };
  const now = () => time.t;
  const relay = new FakeRelay();
  relay.entities.set('relay-1:1', { value: false });
  relay.entities.set('relay-1:2', { value: false });
  relay.entities.set('relay-1:3', {
    value: false,
    capacity: 24,
    hasProtection: true,
    protectionExpiry: (T0 + 30 * 3_600_000) / 1000,
    items: [],
  });
  prepare?.(relay);
  let onPush!: (p: PushNotification) => void;
  const auth: RustPlusAuth = {
    loginUrl: () => 'https://login.example/',
    exchange: async () => ({ steamId: STEAM, token: 'geheimes-token', expiresAt: now() + 30 * DAY }),
    steamName: async () => 'Alice',
    history: async () => [],
  };
  const push: RustPlusPush = {
    register: async () => ({}),
    unregister: async () => {},
    listen: async (_c, _o, cb) => ((onPush = cb), { stop: async () => {} }),
  };
  const logs: string[] = [];
  const shown: Notice[] = [];
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    now,
    log: (a, text) => logs.push(`${a}: ${text}`),
    onChange: () => {},
    notifier: { show: (n) => shown.push(n) },
  });
  let pushes = 0;
  const send = (channel: string, title: string, message: string, body: Record<string, unknown>) =>
    onPush({ id: `p${t}-${pushes++}`, channel, title, message, body });
  const fresh = db.select().from(serverTable).all().length === 0;
  if (fresh) {
    await core.link(async () => 'code-aaaaaaaaaaaaaaaaaaaaaaaa');
    for (const [relayId, name] of [
      ['relay-1', 'Server Eins'],
      ['relay-2', 'Server Zwei'],
    ]) {
      send('pairing', name!, '', { id: relayId, type: 'server', name, playerId: STEAM, playerToken: '1' });
    }
    for (const [entityId, entityType, entityName] of [
      [1, 1, 'Licht'],
      [2, 2, 'Alarm Kern'],
      [3, 3, 'Haupt-TC'],
    ] as const) {
      send('pairing', entityName, '', {
        id: 'relay-1',
        type: 'entity',
        entityId: String(entityId),
        entityType,
        entityName,
      });
    }
  }
  core.start();
  await until(() => core.state().connection.connected, 'verbunden');
  const events = (q: Record<string, unknown> = {}) => core.activity.events({ limit: 200, ...q }).events;
  const texts = (q: Record<string, unknown> = {}) => events(q).map((e) => e.text);
  const settled = () =>
    until(() => core.devices().devices.every((d) => d.state === 'ok' || d.state === 'unreachable'), 'Geräte gelesen');
  return { db, time, relay, core, logs, shown, send, events, texts, settled };
}

describe('RCP-0032 Verdrahtung im Kern der App', () => {
  it('[AK Alarm] Push und Broadcast des Smart Alarms ergeben ein Ereignis mit Team-Kontext; „zuletzt ausgelöst“ bleibt', async () => {
    const s = await coreSetup();
    await s.core.overview();
    await s.settled();
    s.send('alarm', 'Alarm Kern', 'Your base is under attack!', { id: 'relay-1', type: 'alarm' });
    s.relay.broadcast({ entityChanged: { entityId: 2, payload: { value: true } } });
    expect(s.events({ kinds: ['alarm'] })).toMatchObject([
      {
        text: 'Raid-Alarm „Alarm Kern“',
        alarm: { message: 'Your base is under attack!', count: 1, teamOnline: ['Alice', 'Bob'], teamTotal: 2 },
      },
    ]);
    expect(s.shown).toHaveLength(1);
    expect(s.core.devices().devices[1]).toMatchObject({ on: true, lastTriggered: T0 });
    expect(s.core.activity.state().unread).toBe(1);
    // Alarm eines anderen Servers: eigenes Protokoll, eigene Abfrage des Teams
    s.send('alarm', 'Außen', 'Angriff', { id: 'relay-2', type: 'alarm' });
    await until(() => s.events({ scope: 'all', kinds: ['alarm'] })[0]!.alarm!.teamOnline !== null, 'Team relay-2');
    expect(s.events({ scope: 'all', kinds: ['alarm'] })[0]).toMatchObject({
      relayId: 'relay-2',
      server: 'Server Zwei',
    });
    expect(s.relay.count('getTeamInfo', 'relay-2')).toBe(1);
    expect(s.shown[1]!.body).toBe('Angriff · Server Zwei');
    // weder Token noch Push-Inhalt im Log
    expect(s.logs.join('\n')).not.toMatch(/geheimes-token|under attack|Angriff/);
    await s.core.stop();
  });

  it('[AK Team] eine Quelle: Übersicht und Beobachtung fragen zusammen höchstens alle 15 s; erster Stand ohne Ereignis', async () => {
    const s = await coreSetup();
    s.core.watch();
    await s.core.overview();
    await s.core.overview();
    s.core.watch();
    await until(() => s.relay.count('getTeamInfo') === 1, 'erste Abfrage');
    s.time.t += TEAM_MS - 1;
    s.core.watch();
    await s.core.overview();
    expect(s.relay.count('getTeamInfo')).toBe(1);
    expect(s.events()).toEqual([]);
    // Bob stirbt; die Beobachtung allein (ohne offene Übersicht) bemerkt es
    s.relay.team[1]!.isAlive = false;
    s.time.t += 1;
    s.core.watch();
    await until(() => s.events().length === 1, 'Ereignis');
    expect(s.relay.count('getTeamInfo')).toBe(2);
    expect(s.events()[0]).toMatchObject({
      kind: 'team',
      type: 'death',
      text: expect.stringMatching(/^Bob ist gestorben \([A-Z]+\d+\)$/),
    });
    expect(s.shown.map((n) => n.title)).toEqual([s.events()[0]!.text]);
    // Broadcast `teamChanged`: sofort, ohne Abfrage
    s.relay.team[1]!.isOnline = false;
    s.relay.broadcast({ teamChanged: { teamInfo: { leaderSteamId: STEAM, members: s.relay.team } } });
    expect(s.texts()[0]).toBe('Bob ist offline');
    expect(s.relay.count('getTeamInfo')).toBe(2);
    await s.core.stop();
  });

  it('[AK Serverwechsel] der Team-Stand des alten Servers löst beim neuen nichts aus', async () => {
    const s = await coreSetup();
    await s.core.overview();
    const other = s.core.state().servers.find((x) => x.relayId === 'relay-2')!;
    s.relay.team = [{ steamId: '9', name: 'Zed', x: 5, y: 5, isOnline: true, isAlive: true }];
    expect(s.core.useServer(other.id)).toBe(true);
    await until(() => s.core.state().connection.connected, 'verbunden mit relay-2');
    s.time.t += TEAM_MS;
    await s.core.overview();
    expect(s.relay.count('getTeamInfo', 'relay-2')).toBe(1);
    expect(s.events({ scope: 'all' })).toEqual([]);
    await s.core.stop();
  });

  it('[AK Geräte] Schalten über die App und im Spiel, „nicht erreichbar“ und zurück', async () => {
    const s = await coreSetup();
    await s.settled();
    expect(s.events()).toEqual([]);
    expect(await s.core.switchDevice('relay-1', '1', true)).toEqual({ ok: true });
    expect(s.texts()).toEqual(['Licht eingeschaltet (App)']);
    // im Spiel (oder über ein anderes Rust+-Gerät) geschaltet: ohne Angabe
    s.relay.broadcast({ entityChanged: { entityId: 1, payload: { value: false } } });
    expect(s.texts()[0]).toBe('Licht ausgeschaltet');
    // derselbe Wert noch einmal: kein Ereignis
    s.relay.broadcast({ entityChanged: { entityId: 1, payload: { value: false } } });
    expect(s.texts()).toHaveLength(2);
    // zerstört: einmal „nicht erreichbar“, auch bei weiteren Abfragen
    const payload = s.relay.entities.get('relay-1:1')!;
    s.relay.entities.delete('relay-1:1');
    for (let i = 0; i < 2; i++) {
      s.time.t += DEVICE_MS;
      s.core.watch();
      await until(() => s.relay.count('getEntityInfo') >= 4 + 3 * (i + 1), 'Runde');
      await s.settled();
    }
    expect(s.texts()[0]).toBe('Licht ist nicht erreichbar');
    expect(s.texts()).toHaveLength(3);
    s.relay.entities.set('relay-1:1', { ...payload, value: false });
    s.time.t += DEVICE_MS;
    s.core.watch();
    await until(() => s.texts()[0] === 'Licht ist wieder erreichbar', 'wieder da');
    expect(s.events({ kinds: ['device'] })).toHaveLength(4);
    await s.core.stop();
  });

  it('[AK Geräte] ein Gerät, das schon beim Start fehlt, erzeugt keinen Eintrag', async () => {
    const s = await coreSetup(undefined, T0, (relay) => relay.entities.delete('relay-1:1'));
    await s.settled();
    expect(s.core.devices().devices[0]).toMatchObject({ state: 'unreachable' });
    s.time.t += DEVICE_MS;
    s.core.watch();
    await sleep(20);
    expect(s.texts()).toEqual([]);
    await s.core.stop();
  });

  it('[AK Upkeep] unter 24 h einmal je Unterschreitung, auch über einen Neustart; nach dem Auffüllen wieder', async () => {
    const s = await coreSetup();
    await s.settled();
    expect(s.texts()).toEqual([]);
    // 30 h Upkeep: nach 7 h sind es 23 h
    s.time.t += 7 * 3_600_000;
    s.core.watch();
    await until(() => s.texts().length === 1, 'Warnung');
    expect(s.texts()).toEqual(['Upkeep von Haupt-TC reicht nur noch 23 h']);
    expect(s.shown.map((n) => n.title)).toEqual(['Upkeep von Haupt-TC reicht nur noch 23 h']);
    s.time.t += DEVICE_MS;
    s.core.watch();
    await until(() => s.relay.count('getEntityInfo') >= 9, 'dritte Runde');
    await sleep(10);
    expect(s.texts()).toHaveLength(1);
    await s.core.stop();
    // Neustart: keine zweite Warnung für dieselbe Unterschreitung
    const b = await coreSetup(s.db, s.time.t + 60_000);
    await b.settled();
    expect(b.texts()).toHaveLength(1);
    // aufgefüllt, später wieder knapp
    b.relay.entities.get('relay-1:3')!.protectionExpiry = (b.time.t + 48 * 3_600_000) / 1000;
    b.time.t += DEVICE_MS;
    b.core.watch();
    await until(() => b.relay.count('getEntityInfo') >= 6, 'aufgefüllt gelesen');
    await sleep(10);
    b.time.t += 25 * 3_600_000;
    b.core.watch();
    await until(() => b.texts().length === 2, 'zweite Warnung');
    expect(b.texts()[0]).toMatch(/^Upkeep von Haupt-TC reicht nur noch 22 h \d+ min$/);
    await b.core.stop();
  });

  it('[Review 1] Spielserver aus: der offene WebSocket gilt nicht als verbunden, die App fragt nichts; nach der Rückkehr löst der Team-Stand von vorher nichts aus', async () => {
    const s = await coreSetup();
    await s.core.overview();
    await s.settled();
    s.core.watch();
    // der Spielserver fällt aus: das Relay nimmt die nächste Verbindung an, `getInfo` bleibt ohne Antwort
    let answer!: () => void;
    s.relay.infoGate = new Promise<void>((r) => (answer = r));
    s.relay.drop('Server weg');
    expect(s.core.state().connection.connected).toBe(false);
    await until2(() => s.relay.connects === 2, 'neuer Versuch des Kerns', 8_000);
    await sleep(20);
    expect(s.core.state().connection).toEqual({ connected: false, text: 'verbindet' });
    expect((await s.core.overview()).connection).toEqual({ connected: false, text: 'verbindet' });
    expect(s.core.devices().connection).toEqual({ connected: false, text: 'verbindet' });
    const before = s.relay.requests.length;
    for (let i = 0; i < 8; i++) {
      s.time.t += 20_000;
      s.core.watch();
      await s.core.overview();
      s.core.devices();
    }
    await sleep(20);
    expect(s.relay.requests.length).toBe(before);
    expect(await s.core.switchDevice('relay-1', '1', true)).toMatchObject({ ok: false, text: /verbindet/ });
    // genau ein „getrennt“, kein „wieder verbunden“
    expect(s.texts()).toEqual(['Verbindung getrennt: Server antwortet nicht']);
    // währenddessen ändert sich das Team; der Spielserver kommt zurück
    s.relay.team[1]!.isAlive = false;
    s.relay.team[1]!.isOnline = false;
    s.relay.infoGate = undefined;
    answer();
    await until(() => s.core.state().connection.connected, 'bestätigt verbunden');
    expect(s.texts()[0]).toMatch(/^Wieder verbunden/);
    s.time.t += TEAM_MS;
    s.core.watch();
    const overview = await s.core.overview();
    expect(overview.team?.find((m) => m.name === 'Bob')).toMatchObject({ online: false, alive: false });
    await sleep(20);
    // erster Stand der neuen Verbindung: nur übernommen
    expect(s.events({ kinds: ['team'] })).toEqual([]);
    expect(s.events()).toHaveLength(2);
    // danach wird wieder gemeldet
    s.relay.team[1]!.isOnline = true;
    s.time.t += TEAM_MS;
    await s.core.overview();
    expect(s.texts()[0]).toBe('Bob ist online');
    await s.core.stop();
  }, 20_000);

  for (const failing of [false, true]) {
    it(`[Review 5] Takt unter watch() plus offener Übersicht${failing ? ', auch wenn jede Abfrage scheitert' : ''}: Info 60 s, Zeit 30 s, Team 15 s`, async () => {
      const s = await coreSetup();
      s.relay.failData = failing;
      const base = {
        info: s.relay.count('getInfo'),
        time: s.relay.count('getTime'),
        team: s.relay.count('getTeamInfo'),
      };
      // eine Minute lang alle 5 s der Hintergrundtakt und die offene Übersicht
      for (let i = 0; i < 12; i++) {
        s.time.t += 5_000;
        s.core.watch();
        await Promise.all([s.core.overview(), s.core.overview()]);
      }
      expect({
        info: s.relay.count('getInfo') - base.info,
        time: s.relay.count('getTime') - base.time,
        team: s.relay.count('getTeamInfo') - base.team,
      }).toEqual({ info: 60_000 / INFO_MS, time: 60_000 / TIME_MS, team: 60_000 / TEAM_MS });
      if (failing) expect((await s.core.overview()).team).toBeNull();
      await s.core.stop();
    });
  }

  it('[Review 6] lehnt der Server alle Geräte-Abfragen pauschal ab (kein `not_found`), gilt kein Gerät als weg', async () => {
    const s = await coreSetup();
    await s.settled();
    s.relay.deviceError = 'rate_limit';
    for (let i = 1; i <= 3; i++) {
      s.time.t += DEVICE_MS;
      s.core.watch();
      await until(() => s.relay.count('getEntityInfo') >= 3 + 3 * i, 'Runde mit Fehlern');
      await sleep(10);
    }
    expect(s.core.devices().devices.map((d) => d.state)).toEqual(['ok', 'ok', 'ok']);
    expect(s.events()).toEqual([]);
    expect(await s.core.switchDevice('relay-1', '1', true)).toEqual({
      ok: false,
      text: 'Nicht geschaltet: Der Server hat die Anfrage abgelehnt.',
    });
    expect(s.core.devices().devices[0]).toMatchObject({ state: 'ok', on: false });
    expect(s.events()).toEqual([]);
    await s.core.stop();
  });

  it('[Review 7] Upkeep pendelt um 24 h: eine Warnung; erst ab 25 h gilt die Unterschreitung als beendet', async () => {
    const s = await coreSetup();
    await s.settled();
    let rounds = 1;
    const read = async (hoursLeft: number) => {
      s.time.t += DEVICE_MS;
      s.relay.entities.get('relay-1:3')!.protectionExpiry = (s.time.t + hoursLeft * 3_600_000) / 1000;
      s.core.watch();
      rounds += 1;
      await until(() => s.relay.count('getEntityInfo') >= 3 * rounds, 'Runde');
      await sleep(10);
      return s.texts().length;
    };
    expect(await read(23.9)).toBe(1);
    expect(await read(24.2)).toBe(1);
    expect(await read(23.8)).toBe(1);
    expect(await read(24.9)).toBe(1);
    expect(await read(23.5)).toBe(1);
    // aufgefüllt (ab 25 h), später wieder knapp: neue Warnung
    expect(await read(25)).toBe(1);
    expect(await read(23.9)).toBe(2);
    await s.core.stop();
  });

  it('[AK Teamchat] `!time` und `!timer` über die Verbindung, nur eingeschaltet', { timeout: 15_000 }, async () => {
    const s = await coreSetup();
    const say = (message: string) =>
      s.relay.broadcast({ teamMessage: { message: { steamId: '2', name: 'Bob', message } } });
    // RCP-0056: standardmäßig an (Anmeldung am Teamchat nach der Verbindung); ausgeschaltet keine Antwort
    await until(() => s.relay.count('getTeamChat') === 1, 'Teamchat angemeldet');
    s.core.activity.setSettings({ teamChat: false });
    say('!time');
    await sleep(1_700);
    expect(s.relay.sent).toEqual([]);
    s.core.activity.setSettings({ teamChat: true });
    say('!time');
    await until(() => s.relay.sent.length === 1, 'Antwort auf !time');
    expect(s.relay.sent[0]).toMatch(/^14:22/);
    say('!timer Ofen 3');
    await until(() => s.relay.sent.length === 2, 'Antwort auf !timer');
    expect(s.relay.sent[1]).toBe('Timer „Ofen“ läuft: 3 min');
    expect(s.core.activity.state().timers).toMatchObject([{ name: 'Ofen', by: 'Bob', relayId: 'relay-1' }]);
    await s.core.stop();
  });

  it('[AK Probemodus] Probe-Alarm (Push und Broadcast), Team-Änderung, `!timer` im Teamchat', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const shown: Notice[] = [];
      const core = createDesktopCore({
        db: openDb(':memory:'),
        ...fake,
        log: () => {},
        onChange: () => {},
        notifier: { show: (n) => shown.push(n) },
      });
      core.start();
      expect(fake.probe.alarm()).toBe(false);
      expect(await core.link(async () => `${fake.returnUrl}#code=probe-code-0123456789-abcdef`)).toMatchObject({
        ok: true,
      });
      await until(() => core.state().connection.connected, 'Probe verbunden');
      await until(() => core.devices().devices.length === 4, 'Probe-Geräte');
      await core.overview();
      await until(() => shown.length === 1, 'Upkeep-Warnung des Probe-TC');
      expect(fake.probe.alarm()).toBe(true);
      const alarms = () => core.activity.events({ kinds: ['alarm'] }).events;
      expect(alarms()).toMatchObject([
        { text: 'Raid-Alarm „Alarm Kern“', alarm: { teamOnline: ['Probe-Spieler', 'Dresh <b>Fumble</b>'] } },
      ]);
      // dazu die Upkeep-Warnung des Probe-TC (7 h 40 min)
      expect(shown.map((n) => n.title)).toEqual([
        'Upkeep von Haupt-TC reicht nur noch 7 h 39 min',
        'Raid-Alarm „Alarm Kern“',
      ]);
      expect(fake.probe.team()).toBe(true);
      expect(core.activity.events({ kinds: ['team'] }).events.map((e) => e.text)).toEqual(['Kalle ist online']);
      core.activity.setSettings({ teamChat: true });
      expect(fake.probe.chat('!timer Probe 1')).toBe(true);
      await until(() => fake.probe.sent().length === 1, 'Antwort der App');
      expect(fake.probe.sent()).toEqual(['Timer „Probe“ läuft: 1 min']);
      expect(core.startTimer('kurz', 30)).toEqual({ ok: true });
      await until(
        () => core.activity.events({ kinds: ['timer'] }).events.some((e) => e.type === 'expired'),
        'kurzer Timer abgelaufen',
      );
      await core.stop();
    } finally {
      fake.stop();
    }
  });
});
