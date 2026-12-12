// RCP-0041: Spieler und Tracker der Desktop-App (Battlemetrics-Modul des Kerns ohne Chat, Token, Gruppen, Verlauf).
// Eigene Uhr, unechtes Battlemetrics; kein Netz.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createActivity } from '../apps/desktop/src/main/activity.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  createFakeBm,
  FAKE_BM_GUEST,
  FAKE_BM_SERVERS,
  FAKE_BM_TOKEN,
  fakeObserved,
} from '../apps/desktop/src/main/fake.js';
import { createSettings, createStore, DEFAULT_SETTINGS } from '../apps/desktop/src/main/settings.js';
import {
  aggregate,
  BM_TOKEN_URL,
  createTracker,
  GAP_MS,
  KEEP_DAYS,
  MAX_PLAYERS,
  PLAUSIBLE_MS,
  POLL_MS,
  SWITCH_MIN_MS,
  USER_MIN_MS,
  weekStart,
  type Offset,
  type TrackerEvent,
} from '../apps/desktop/src/main/tracker.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
} from '../packages/core/src/battlemetrics/ports.js';
import { openDb } from '../packages/core/src/db/index.js';
import { bmObserved, bmServers, bmTracked, rustState, servers as serverTable } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const T0 = Date.parse('2026-12-09T12:00:00Z'); // Mittwoch
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TOKEN = 'geheim-0123456789-abcdefghij';
const TOKEN2 = 'geheim-zweiter-token-9876543210';
const utc: Offset = () => 0;

/** Unechtes Battlemetrics mit einstellbaren Spielern und Fehlern; zählt die Anfragen je Art */
function fakeBm() {
  const calls = { search: 0, server: 0, player: 0 };
  const state = {
    players: [] as BmOnlinePlayer[],
    fail: undefined as BattlemetricsError | undefined,
    tokens: [] as string[],
    /** Hält jede Anfrage an, bis das Versprechen erfüllt ist (späte Antworten) */
    hold: undefined as Promise<void> | undefined,
  };
  const api = (token: string): Battlemetrics => {
    state.tokens.push(token);
    const check = async () => {
      if (state.hold) await state.hold;
      if (!token.startsWith('geheim-'))
        throw new BattlemetricsError('UNAUTHORIZED', 'Battlemetrics lehnt den Token ab (HTTP 401)');
      if (state.fail) throw state.fail;
    };
    return {
      async searchServers(name) {
        calls.search++;
        await check();
        return name.includes('Monthly') ? [{ id: '777', name: 'Monthly EU #2', players: 3, maxPlayers: 100 }] : [];
      },
      async server(id) {
        calls.server++;
        await check();
        if (id !== '777' && id !== '888') throw new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht');
        return {
          server: { id, name: `BM ${id}`, players: 0, maxPlayers: 100 },
          players: id === '777' ? state.players : [],
        };
      },
      async player(id) {
        calls.player++;
        await check();
        if (id !== '4242') throw new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht');
        return { id, name: 'Fern', online: false, lastSeen: T0 - HOUR };
      },
    };
  };
  return { api, calls, state };
}

function setup(opts: { db?: ReturnType<typeof openDb>; start?: number; noApi?: boolean } = {}) {
  const db = opts.db ?? openDb(':memory:');
  const time = { t: opts.start ?? T0 };
  const bm = fakeBm();
  const logs: string[] = [];
  const events: TrackerEvent[] = [];
  const active = { current: { relayId: 'r1', name: 'Monthly EU' } as { relayId: string; name: string } | undefined };
  const tracker = createTracker({
    db,
    store: createStore(db),
    active: () => active.current,
    now: () => time.t,
    log: (area, text) => void logs.push(`${area} ${text}`),
    api: opts.noApi ? undefined : bm.api,
    onEvent: (e) => void events.push(e),
    onChange: () => {},
    offset: utc,
  });
  /** Nächster fälliger Abruf: eine Minute später */
  const poll = async (ms = POLL_MS) => {
    time.t += ms;
    await tracker.tick();
  };
  return { db, time, bm, logs, events, active, tracker, poll };
}

/** Token hinterlegt, Server zugeordnet, erster Abruf gelaufen */
async function ready(opts: Parameters<typeof setup>[0] = {}) {
  const s = setup(opts);
  expect(await s.tracker.setToken(TOKEN)).toMatchObject({ ok: true });
  expect(await s.tracker.assign('777')).toMatchObject({ ok: true });
  return s;
}

const p = (id: string, name: string, minutesAgo: number | null, now = T0): BmOnlinePlayer => ({
  id,
  name,
  sessionStart: minutesAgo === null ? null : now - minutesAgo * MIN,
});

describe('RCP-0041 Verlauf rechnen', () => {
  it('[AK Verlauf] Sitzung über Mitternacht und Wochengrenze wird an vollen Stunden geteilt', () => {
    // Sonntag 22:30 bis Montag 01:15 UTC
    const start = Date.parse('2026-12-06T22:30:00Z');
    const end = Date.parse('2026-12-07T01:15:00Z');
    const h = aggregate([{ online: true, start, end }], T0, utc);
    expect(h.weeks).toHaveLength(8);
    expect(h.weeks.at(-1)).toEqual({ start: '2026-12-07', onlineMs: 75 * MIN, observedMs: 75 * MIN });
    expect(h.weeks.at(-2)).toEqual({ start: '2026-11-30', onlineMs: 90 * MIN, observedMs: 90 * MIN });
    expect(h.online[6]![22]).toBe(30 * MIN);
    expect(h.online[6]![23]).toBe(HOUR);
    expect(h.online[0]![0]).toBe(HOUR);
    expect(h.online[0]![1]).toBe(15 * MIN);
    expect(h.observedMs).toBe(165 * MIN);
    expect(h.since).toBe(start);
  });

  it('[AK Verlauf] offline beobachtet zählt nur als Beobachtung; ältere Wochen als das Fenster nur in der Summe', () => {
    const a = Date.parse('2026-12-08T18:00:00Z');
    const old = Date.parse('2026-09-20T10:00:00Z');
    const h = aggregate(
      [
        { online: false, start: old, end: old + HOUR },
        { online: false, start: a, end: a + 2 * HOUR },
        { online: true, start: a + 2 * HOUR, end: a + 3 * HOUR },
      ],
      T0,
      utc,
    );
    expect(h.weeks.at(-1)).toMatchObject({ onlineMs: HOUR, observedMs: 3 * HOUR });
    expect(h.observed[1]![18]).toBe(HOUR);
    expect(h.online[1]![18]).toBe(0);
    expect(h.online[1]![20]).toBe(HOUR);
    expect(h.observedMs).toBe(4 * HOUR);
    expect(h.weeks.reduce((n, w) => n + w.observedMs, 0)).toBe(3 * HOUR);
    expect(h.since).toBe(old);
  });

  it('[AK Verlauf] laufender Abschnitt endet bei jetzt; leere Liste', () => {
    const h = aggregate([{ online: true, start: T0 - HOUR, end: T0 + DAY }], T0, utc);
    expect(h.onlineMs).toBe(HOUR);
    expect(aggregate([], T0, utc)).toMatchObject({ since: null, observedMs: 0, onlineMs: 0 });
  });

  it('[AK Sommerzeit] Ende der Sommerzeit: die doppelte Stunde zählt doppelt, die Summe stimmt', () => {
    // Europa/Berlin 2026-10-25: 03:00 MESZ wird 02:00 MEZ (01:00 UTC)
    const change = Date.parse('2026-10-25T01:00:00Z');
    const berlin: Offset = (ms) => (ms < change ? 120 : 60);
    const start = Date.parse('2026-10-24T23:00:00Z'); // 01:00 MESZ
    const end = Date.parse('2026-10-25T03:00:00Z'); // 04:00 MEZ
    const h = aggregate([{ online: true, start, end }], Date.parse('2026-10-28T12:00:00Z'), berlin);
    // Sonntag: 01 Uhr eine Stunde, 02 Uhr zweimal, 03 Uhr eine Stunde
    expect(h.online[6]!.slice(0, 5)).toEqual([0, HOUR, 2 * HOUR, HOUR, 0]);
    expect(h.weeks.reduce((n, w) => n + w.onlineMs, 0)).toBe(4 * HOUR);
    // Beginn der Sommerzeit 2026-03-29: 02 Uhr gibt es nicht
    const spring = Date.parse('2026-03-29T01:00:00Z');
    const off: Offset = (ms) => (ms < spring ? 60 : 120);
    const g = aggregate(
      [{ online: true, start: Date.parse('2026-03-29T00:00:00Z'), end: Date.parse('2026-03-29T02:00:00Z') }],
      Date.parse('2026-04-01T12:00:00Z'),
      off,
    );
    expect(g.online[6]!.slice(0, 5)).toEqual([0, HOUR, 0, HOUR, 0]);
  });

  it('[AK Verlauf] Wochenbeginn ist Montag 00:00 Ortszeit, auch über die Zeitumstellung', () => {
    expect(weekStart(T0, utc)).toBe(Date.parse('2026-12-07T00:00:00Z'));
    expect(weekStart(Date.parse('2026-12-07T00:00:00Z'), utc)).toBe(Date.parse('2026-12-07T00:00:00Z'));
    const change = Date.parse('2026-10-25T01:00:00Z');
    const berlin: Offset = (ms) => (ms < change ? 120 : 60);
    // Mittwoch nach der Umstellung: der Montag davor begann in MEZ; Sonntag der Umstellung: Montag davor in MESZ
    expect(weekStart(Date.parse('2026-10-28T12:00:00Z'), berlin)).toBe(Date.parse('2026-10-25T23:00:00Z'));
    expect(weekStart(Date.parse('2026-10-25T12:00:00Z'), berlin)).toBe(Date.parse('2026-10-18T22:00:00Z'));
  });

  it('[AK Probe] gestellte Beobachtung: 40 Tage, lückenlos je Tag, endet vor heute', () => {
    const rows = fakeObserved(T0);
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.every((r) => r.end > r.start && r.end < T0)).toBe(true);
    const h = aggregate(rows, T0);
    expect(h.onlineMs).toBeGreaterThan(40 * HOUR);
    expect(h.weeks.filter((w) => w.onlineMs > 0).length).toBeGreaterThanOrEqual(5);
  });
});

describe('RCP-0041 Token', () => {
  it('[AK Token] ohne Token: Modul aus, keine Anfrage, Zustand ohne Geheimnis', async () => {
    const { tracker, bm, poll } = setup();
    await poll();
    await poll();
    expect(bm.calls).toEqual({ search: 0, server: 0, player: 0 });
    expect(bm.state.tokens).toEqual([]);
    expect(tracker.state()).toMatchObject({ available: true, token: false, online: [], groups: [], reason: null });
    expect(await tracker.search('Monthly')).toMatchObject({ ok: false });
    expect(await tracker.assign('777')).toMatchObject({ ok: false });
    expect(await tracker.track('123456', '')).toMatchObject({ ok: false });
    expect(tracker.removeToken()).toMatchObject({ ok: false });
    expect(tracker.alarmLines('r1', T0)).toEqual([]);
  });

  it('[AK Token] Form wird ohne Anfrage geprüft; abgelehnter Token wird nicht gespeichert', async () => {
    const { tracker, bm, db, logs } = setup();
    for (const bad of [
      '',
      'kurz',
      'mit leerzeichen 0123456789 abc',
      `zeile-0123456789\r\nX-Header: 1`,
      'x'.repeat(4001),
    ]) {
      expect(await tracker.setToken(bad)).toMatchObject({ ok: false });
    }
    expect(bm.calls.search).toBe(0);
    const wrong = 'falscher-token-0123456789';
    const r = await tracker.setToken(wrong);
    expect(r).toEqual({ ok: false, text: 'Battlemetrics lehnt den Token ab. Bitte den Token prüfen.' });
    expect(bm.calls.search).toBe(1);
    expect(tracker.state().token).toBe(false);
    expect(
      db
        .select()
        .from(rustState)
        .all()
        .some((x) => x.value.includes(wrong)),
    ).toBe(false);
    expect(logs.join('\n')).not.toContain(wrong);
  });

  it('[AK Token] nicht erreichbar oder Limit: nicht gespeichert, verständliche Meldung', async () => {
    const { tracker, bm } = setup();
    bm.state.fail = new BattlemetricsError('UNAVAILABLE', 'Battlemetrics nicht erreichbar (TypeError)');
    expect(await tracker.setToken(TOKEN)).toEqual({
      ok: false,
      text: 'Battlemetrics ist nicht erreichbar. Bitte später erneut versuchen. Der Token wurde nicht gespeichert.',
    });
    bm.state.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 30_000);
    expect((await tracker.setToken(TOKEN)).ok).toBe(false);
    // während der Pause keine weitere Anfrage
    const before = bm.calls.search;
    bm.state.fail = undefined;
    expect((await tracker.setToken(TOKEN)).ok).toBe(false);
    expect(bm.calls.search).toBe(before);
    expect(tracker.state().token).toBe(false);
  });

  it('[AK Token] gültig: in der Datenbank, nie in Zustand, Antworten oder Log; überlebt den Neustart; entfernen', async () => {
    const s = setup();
    const result = await s.tracker.setToken(`  ${TOKEN}\n`);
    expect(result).toEqual({ ok: true, text: 'Token geprüft und hinterlegt.' });
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .filter((x) => x.value.includes(TOKEN)),
    ).toHaveLength(1);
    await s.tracker.assign('777');
    s.bm.state.players = [p('1001', 'Anna', 30)];
    await s.poll();
    const everything = JSON.stringify([
      s.tracker.state(),
      await s.tracker.search('Monthly'),
      s.tracker.history('1001'),
      s.logs,
      s.events,
    ]);
    expect(everything).not.toContain(TOKEN);
    expect(s.tracker.state().token).toBe(true);

    const again = setup({ db: s.db });
    expect(again.tracker.state().token).toBe(true);
    await again.tracker.tick();
    expect(again.bm.calls.server).toBe(1);

    expect(again.tracker.removeToken()).toMatchObject({ ok: true });
    expect(
      again.db
        .select()
        .from(rustState)
        .all()
        .some((x) => x.value.includes(TOKEN)),
    ).toBe(false);
    expect(again.tracker.state()).toMatchObject({ token: false, online: [], at: null });
    await again.poll();
    expect(again.bm.calls.server).toBe(1);
    expect(again.logs.join('\n')).not.toContain(TOKEN);
  });

  it('[AK Token] ohne Zugang zur API (Tests ohne Netz) gibt es das Modul nicht', async () => {
    const { tracker } = setup({ noApi: true });
    expect(tracker.state().available).toBe(false);
    expect(await tracker.setToken(TOKEN)).toMatchObject({ ok: false });
  });

  it('[AK Token] die Adresse der Token-Seite steht fest und zeigt auf battlemetrics.com', () => {
    expect(BM_TOKEN_URL).toBe('https://www.battlemetrics.com/developers');
  });
});

describe('RCP-0041 Zuordnung', () => {
  it('[AK Zuordnung] Suche nach Namen, Zuordnen per ID oder Adresse, unbekannt, ungültig', async () => {
    const { tracker, bm, db, time } = setup();
    await tracker.setToken(TOKEN);
    // der Kern findet keinen Server mit genau gleichem Namen: keine Zuordnung
    expect(tracker.state()).toMatchObject({ mapping: null, reason: 'kein Server zugeordnet' });
    expect(await tracker.search('Mo')).toMatchObject({ ok: false });
    time.t += 5_000;
    expect(await tracker.search('Monthly')).toEqual({
      ok: true,
      servers: [{ id: '777', name: 'Monthly EU #2', players: 3, maxPlayers: 100 }],
    });
    // zu schnell hintereinander: keine Anfrage
    const n = bm.calls.search;
    expect(await tracker.search('Monthly')).toMatchObject({ ok: false });
    expect(bm.calls.search).toBe(n);
    time.t += 5_000;
    expect(await tracker.search('gibt es nicht')).toEqual({ ok: true, servers: [] });

    expect(await tracker.assign('keine id')).toMatchObject({ ok: false });
    expect(await tracker.assign('https://evil.example/servers/rust/777')).toMatchObject({ ok: false });
    expect(await tracker.assign('999')).toEqual({ ok: false, text: 'Battlemetrics kennt diesen Server nicht.' });
    // Nacharbeit: zwei Zuordnungen dicht hintereinander sind eine zu viel (keine Anfrage)
    const servers = bm.calls.server;
    expect(await tracker.assign('777')).toEqual({ ok: false, text: 'Bitte einen Augenblick warten.' });
    expect(bm.calls.server).toBe(servers);
    time.t += USER_MIN_MS;
    expect(await tracker.assign('https://www.battlemetrics.com/servers/rust/777')).toEqual({
      ok: true,
      text: 'Zugeordnet: BM 777 (ID 777)',
    });
    expect(db.select().from(bmServers).all()).toEqual([{ relayId: 'r1', bmId: '777', name: 'BM 777' }]);
    expect(tracker.state()).toMatchObject({ mapping: { bmId: '777', name: 'BM 777' }, reason: null });
    // ändern
    time.t += USER_MIN_MS;
    expect(await tracker.assign('888')).toMatchObject({ ok: true });
    expect(tracker.state().mapping).toEqual({ bmId: '888', name: 'BM 888' });
  });

  it('[AK Zuordnung] ohne aktiven Server keine Zuordnung und kein Abruf', async () => {
    const { tracker, bm, active, poll } = setup();
    await tracker.setToken(TOKEN);
    active.current = undefined;
    const n = { ...bm.calls };
    expect(await tracker.assign('777')).toEqual({ ok: false, text: 'Kein aktiver Server.' });
    await poll();
    expect(bm.calls).toEqual(n);
    expect(tracker.state()).toMatchObject({ relayId: null, server: null, mapping: null });
  });
});

describe('RCP-0041 Online-Liste und Tracker', () => {
  it('[AK Liste] längste Sitzung zuerst, Namen bereinigt, Alter des Stands, „Letzter Stand“ nach 5 Minuten', async () => {
    const s = await ready();
    s.bm.state.players = [p('1002', 'Bert', 5), p('1001', 'An\nna', 300), p('1003', 'Neu', null)];
    await s.poll();
    const state = s.tracker.state();
    expect(state.online.map((x) => [x.id, x.name, x.known])).toEqual([
      ['1001', 'An na', true],
      ['1002', 'Bert', true],
      ['1003', 'Neu', false],
    ]);
    expect(state).toMatchObject({ at: s.time.t, stale: false, reason: null });
    // Ausfall: der letzte Stand bleibt, mit Grund
    s.bm.state.fail = new BattlemetricsError('UNAVAILABLE', 'weg');
    await s.poll();
    s.time.t += 6 * MIN;
    expect(s.tracker.state()).toMatchObject({ stale: true, reason: 'nicht erreichbar' });
    expect(s.tracker.state().online).toHaveLength(3);
  });

  it('[AK Tracken] aus der Online-Liste ohne Anfrage, per ID mit einer Anfrage, Gruppe „Allgemein“ ohne Namen', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 300), p('1002', 'Bert', 5)];
    await s.poll();
    expect(await s.tracker.track('1002', 'Nachbarn Ost')).toEqual({
      ok: true,
      text: 'Getrackt: Bert (Gruppe Nachbarn Ost)',
    });
    expect(s.bm.calls.player).toBe(0);
    expect(await s.tracker.track('https://www.battlemetrics.com/players/4242', 'nachbarn ost')).toMatchObject({
      ok: true,
    });
    expect(s.bm.calls.player).toBe(1);
    expect(await s.tracker.track('1001', '')).toEqual({ ok: true, text: 'Getrackt: Anna (Gruppe Allgemein)' });
    expect(await s.tracker.track('1001', '')).toEqual({ ok: false, text: 'Schon getrackt: Anna (Allgemein)' });
    // Nacharbeit: per ID frühestens alle 2 s eine Anfrage; aus der Online-Liste ohne Wartezeit
    expect(await s.tracker.track('5555', 'x')).toEqual({ ok: false, text: 'Bitte einen Augenblick warten.' });
    expect(s.bm.calls.player).toBe(1);
    s.time.t += USER_MIN_MS;
    expect(await s.tracker.track('5555', 'x')).toEqual({
      ok: false,
      text: 'Battlemetrics kennt diesen Spieler nicht.',
    });
    for (const bad of ['', 'Bert', 'https://example.org/players/1', '1'.repeat(13)]) {
      expect(await s.tracker.track(bad, 'x')).toMatchObject({ ok: false });
    }
    expect(await s.tracker.track('1001', 'mit "Anführung"')).toMatchObject({ ok: false });
    expect(await s.tracker.track('1001', 'g'.repeat(33))).toMatchObject({ ok: false });

    const state = s.tracker.state();
    expect(state.groups.map((g) => [g.key, g.name, g.members.map((m) => m.name)])).toEqual([
      ['nachbarn ost', 'Nachbarn Ost', ['Bert', 'Fern']],
      ['allgemein', 'Allgemein', ['Anna']],
    ]);
    expect(state.groups[0]!.members[0]).toMatchObject({ online: true, since: T0 - 5 * MIN, known: true });
    expect(state.groups[0]!.members[1]).toMatchObject({ online: false, since: null, lastSeen: T0 - HOUR });
    expect(state.online.find((x) => x.id === '1002')!.groups).toEqual(['Nachbarn Ost']);
    expect(state.tracked).toBe(3);
  });

  it('[AK Tracken] Obergrenze getrackter Spieler', async () => {
    const s = await ready();
    s.db
      .insert(bmTracked)
      .values(
        Array.from({ length: MAX_PLAYERS }, (_, i) => ({
          bmPlayerId: String(200_000 + i),
          groupKey: 'g',
          groupName: 'G',
          name: `S${i}`,
        })),
      )
      .run();
    s.bm.state.players = [p('1001', 'Anna', 3)];
    await s.poll();
    expect(await s.tracker.track('1001', 'g')).toMatchObject({ ok: false, text: expect.stringContaining('Höchstens') });
    // ein schon getrackter Spieler darf in eine weitere Gruppe
    s.bm.state.players = [p('200000', 'S0', 3)];
    await s.poll();
    expect(await s.tracker.track('200000', 'zweite')).toMatchObject({ ok: true });
  });

  it('[AK Meldungen] Login, Logout und Namenswechsel gehen als Ereignis hinaus; der erste Stand wird nur übernommen', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 300)];
    await s.poll();
    await s.tracker.track('1001', 'Gegner');
    await s.tracker.track('https://www.battlemetrics.com/players/4242', 'Gegner');
    expect(s.events).toEqual([]);
    s.bm.state.players = [p('1001', 'Anna', 300), p('4242', 'Fern', 0, s.time.t + POLL_MS)];
    await s.poll();
    expect(s.events).toEqual([{ relayId: 'r1', type: 'login', text: 'Login: Fern (Gegner)' }]);
    s.bm.state.players = [p('4242', 'Fernando', 1, s.time.t + POLL_MS)];
    await s.poll();
    expect(s.events.slice(1).map((e) => [e.type, e.text])).toEqual([
      ['rename', 'Namenswechsel: Fern → Fernando (Gegner)'],
      ['logout', 'Logout: Anna (Gegner) nach 5 h 3 min'],
    ]);
    // Neustart der App: der erste Stand meldet nichts
    const again = setup({ db: s.db, start: s.time.t + HOUR });
    again.bm.state.players = [p('1001', 'Anna', 1, s.time.t + HOUR)];
    await again.tracker.tick();
    expect(again.events).toEqual([]);
  });

  it('[AK Gruppen] umbenennen, zusammenlegen, verschieben, einzeln und als Gruppe entfernen; Verlauf verwaister Spieler fällt weg', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 30), p('1002', 'Bert', 20), p('1003', 'Cem', 10)];
    await s.poll();
    await s.tracker.track('1001', 'Ost');
    await s.tracker.track('1002', 'Ost');
    await s.tracker.track('1002', 'West');
    await s.tracker.track('1003', 'West');
    await s.poll();
    const names = () => s.tracker.state().groups.map((g) => `${g.name}: ${g.members.map((m) => m.name).join(',')}`);
    expect(names()).toEqual(['Ost: Anna,Bert', 'West: Bert,Cem']);
    expect(s.db.select().from(bmObserved).all()).toHaveLength(3);

    expect(s.tracker.renameGroup('ost', 'Nachbarn Ost')).toEqual({ ok: true });
    expect(s.tracker.renameGroup('nachbarn ost', 'NACHBARN OST')).toEqual({ ok: true });
    expect(names()).toEqual(['NACHBARN OST: Anna,Bert', 'West: Bert,Cem']);
    expect(s.tracker.renameGroup('gibt es nicht', 'x')).toMatchObject({ ok: false });
    expect(s.tracker.renameGroup('west', ' ')).toMatchObject({ ok: false });
    expect(s.tracker.renameGroup('west', 'a"b')).toMatchObject({ ok: false });

    // verschieben: in eine neue Gruppe, in eine bestehende (dort schon vorhanden: der doppelte Eintrag fällt weg)
    expect(s.tracker.move('1003', 'west', 'Süd')).toEqual({ ok: true });
    expect(s.tracker.move('1002', 'west', 'nachbarn ost')).toEqual({ ok: true });
    expect(names()).toEqual(['NACHBARN OST: Anna,Bert', 'Süd: Cem']);
    expect(s.tracker.move('1002', 'west', 'x')).toMatchObject({ ok: false });

    // zusammenlegen durch Umbenennen
    expect(s.tracker.renameGroup('süd', 'Nachbarn Ost')).toEqual({
      ok: true,
      text: 'Mit Gruppe NACHBARN OST zusammengelegt.',
    });
    expect(names()).toEqual(['NACHBARN OST: Anna,Bert,Cem']);

    expect(s.tracker.untrack('1003', 'nachbarn ost')).toEqual({ ok: true, text: 'Nicht mehr getrackt: Cem' });
    expect(s.tracker.untrack('1003', null)).toMatchObject({ ok: false });
    expect(
      s.db
        .select()
        .from(bmObserved)
        .all()
        .map((r) => r.bmPlayerId)
        .sort(),
    ).toEqual(['1001', '1002']);
    expect(s.tracker.history('1003')).toBeNull();
    expect(s.tracker.removeGroup('nachbarn ost')).toEqual({
      ok: true,
      text: 'Gruppe NACHBARN OST entfernt (2 Spieler).',
    });
    expect(s.tracker.removeGroup('nachbarn ost')).toMatchObject({ ok: false });
    expect(s.tracker.state().groups).toEqual([]);
    expect(s.db.select().from(bmObserved).all()).toEqual([]);
  });
});

describe('RCP-0041 Verlauf aus den eigenen Abrufen', () => {
  const observed = (db: ReturnType<typeof openDb>, id = '1001') =>
    db
      .select()
      .from(bmObserved)
      .all()
      .filter((r) => r.bmPlayerId === id)
      .map((r) => [r.online ? 'on' : 'off', r.start - T0, r.end - T0]);

  it('[AK Verlauf] Abschnitte online/offline schließen lückenlos an; der Sitzungsbeginn zählt nur in der Lücke zweier Abrufe', async () => {
    const s = await ready();
    // schon 5 Stunden online, als das Tracken beginnt: gezählt wird erst ab der Beobachtung
    s.bm.state.players = [p('1001', 'Anna', 300)];
    await s.poll(); // T0 + 1 min
    await s.tracker.track('1001', 'G');
    await s.poll(); // + 2 min
    await s.poll(); // + 3 min
    expect(observed(s.db)).toEqual([['on', 2 * MIN, 3 * MIN]]);
    s.bm.state.players = [];
    await s.poll(); // + 4 min: Logout
    await s.poll(); // + 5 min
    // Login 20 s vor dem nächsten Abruf (laut Battlemetrics)
    s.bm.state.players = [{ id: '1001', name: 'Anna', sessionStart: T0 + 6 * MIN - 20_000 }];
    await s.poll(); // + 6 min
    await s.poll(); // + 7 min
    expect(observed(s.db)).toEqual([
      ['on', 2 * MIN, 4 * MIN],
      ['off', 4 * MIN, 6 * MIN - 20_000],
      ['on', 6 * MIN - 20_000, 7 * MIN],
    ]);
    const h = s.tracker.history('1001')!;
    expect(h).toMatchObject({
      id: '1001',
      name: 'Anna',
      since: T0 + 2 * MIN,
      observedMs: 5 * MIN,
      keepDays: KEEP_DAYS,
    });
    expect(h.onlineMs).toBe(3 * MIN + 20_000);
    const member = s.tracker.state().groups[0]!.members[0]!;
    expect(member).toMatchObject({ online: true, lastLogin: T0 + 6 * MIN - 20_000, weekMs: 3 * MIN + 20_000 });
  });

  it('[AK Neustart] App aus mitten in einer Sitzung: die Zeit dazwischen zählt nicht, auch wenn Battlemetrics dieselbe Sitzung meldet', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    await s.poll();
    await s.poll();
    // drei Stunden später startet die App neu; der Spieler ist laut Battlemetrics seit T0 - 10 min durchgehend online
    const again = setup({ db: s.db, start: T0 + 3 * HOUR });
    again.bm.state.players = [p('1001', 'Anna', 10)];
    await again.tracker.tick();
    await again.poll();
    expect(observed(s.db)).toEqual([
      ['on', 2 * MIN, 3 * MIN],
      ['on', 3 * HOUR, 3 * HOUR + MIN],
    ]);
    expect(again.tracker.history('1001')).toMatchObject({ observedMs: 2 * MIN, onlineMs: 2 * MIN });
  });

  it('[AK Verlauf] Ausfall länger als 5 Minuten unterbricht die Beobachtung; kürzer nicht', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    await s.poll(); // + 2
    s.bm.state.fail = new BattlemetricsError('UNAVAILABLE', 'weg');
    await s.poll(); // + 3: Fehler, Pause 60 s
    s.bm.state.fail = undefined;
    await s.poll(2 * MIN); // + 5: wieder da, Lücke 3 min
    expect(observed(s.db)).toEqual([['on', 2 * MIN, 5 * MIN]]);
    s.time.t += GAP_MS + MIN;
    await s.tracker.tick(); // + 11: Lücke 6 min
    expect(observed(s.db)).toEqual([
      ['on', 2 * MIN, 5 * MIN],
      ['on', 11 * MIN, 11 * MIN],
    ]);
  });

  it('[AK Serverwechsel] der Verlauf hängt am Battlemetrics-Server; die Liste der getrackten Spieler gilt überall', async () => {
    const s = await ready();
    s.db.insert(bmServers).values({ relayId: 'r2', bmId: '888', name: 'BM 888' }).run();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    await s.poll();
    await s.poll();
    s.active.current = { relayId: 'r2', name: 'Anderer' };
    expect(s.tracker.state()).toMatchObject({ relayId: 'r2', at: null, online: [] });
    expect(s.tracker.state().groups[0]!.members[0]).toMatchObject({ online: false, weekMs: 0, lastLogin: null });
    await s.poll();
    await s.poll();
    expect(
      s.db
        .select()
        .from(bmObserved)
        .all()
        .map((r) => [r.bmId, r.online]),
    ).toEqual([
      ['777', true],
      ['888', false],
    ]);
    expect(s.tracker.history('1001')).toMatchObject({ onlineMs: 0, observedMs: MIN });
    s.active.current = { relayId: 'r1', name: 'Monthly EU' };
    expect(s.tracker.history('1001')).toMatchObject({ onlineMs: MIN, observedMs: MIN });
  });

  it('[AK Aufbewahrung] Abschnitte, die vor mehr als 90 Tagen endeten, fallen weg', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    s.db
      .insert(bmObserved)
      .values([
        { bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 100 * DAY, end: T0 - 91 * DAY },
        { bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 89 * DAY, end: T0 - 89 * DAY + HOUR },
      ])
      .run();
    s.time.t += DAY;
    await s.tracker.tick();
    expect(
      s.db
        .select()
        .from(bmObserved)
        .all()
        .map((r) => r.start - T0),
    ).toEqual([-89 * DAY, DAY + MIN]);
  });

  it('[AK Probe] gestellte Abschnitte nur für getrackte Spieler mit Zuordnung', async () => {
    const s = await ready();
    expect(s.tracker.feed('1001', fakeObserved(T0))).toBe(false);
    s.db.insert(bmTracked).values({ bmPlayerId: '1001', groupKey: 'g', groupName: 'G', name: 'Anna' }).run();
    expect(s.tracker.feed('1001', fakeObserved(T0))).toBe(true);
    expect(s.tracker.history('1001')!.weeks.filter((w) => w.onlineMs > 0).length).toBeGreaterThanOrEqual(5);
  });
});

describe('RCP-0041 Takt und Last', () => {
  it('[AK Takt] höchstens ein Abruf je 60 s, egal wie oft `tick()` läuft; nach Serverwechsel frühestens nach 10 s', async () => {
    const s = await ready();
    const base = s.bm.calls.server;
    for (let i = 0; i < 24; i++) {
      s.time.t += 5_000;
      await s.tracker.tick();
    }
    // zwei Minuten: zwei Abrufe
    expect(s.bm.calls.server - base).toBe(2);
    s.db.insert(bmServers).values({ relayId: 'r2', bmId: '888', name: 'BM 888' }).run();
    s.active.current = { relayId: 'r2', name: 'Anderer' };
    s.time.t += 5_000;
    await s.tracker.tick();
    expect(s.bm.calls.server - base).toBe(2);
    s.time.t += SWITCH_MIN_MS;
    await s.tracker.tick();
    expect(s.bm.calls.server - base).toBe(3);
    // die Ansicht fragt nur den letzten Stand ab
    for (let i = 0; i < 50; i++) s.tracker.state();
    s.tracker.history('1001');
    expect(s.bm.calls.server - base).toBe(3);
  });

  it('[AK Takt] Limit erreicht: Pause wie im Kern, keine Anfrage auf Nutzeraktion, danach weiter', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    s.bm.state.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    await s.poll();
    const calls = { ...s.bm.calls };
    expect(s.tracker.state()).toMatchObject({ reason: 'Limit erreicht' });
    s.bm.state.fail = undefined;
    await s.poll();
    await s.poll();
    expect(await s.tracker.search('Monthly')).toMatchObject({ ok: false, text: expect.stringContaining('Limit') });
    expect(await s.tracker.track('4242', 'x')).toMatchObject({ ok: false, text: expect.stringContaining('Limit') });
    expect(await s.tracker.assign('888')).toMatchObject({ ok: false });
    expect(s.bm.calls).toEqual(calls);
    await s.poll(4 * MIN);
    expect(s.bm.calls.server).toBe(calls.server + 1);
    expect(s.tracker.state().reason).toBeNull();
  });

  it('[AK Takt] abgelehnter Token im Betrieb: Grund sichtbar, der Token bleibt geheim', async () => {
    const s = await ready();
    s.bm.state.fail = new BattlemetricsError('UNAUTHORIZED', 'Battlemetrics lehnt den Token ab (HTTP 401)');
    await s.poll();
    expect(s.tracker.state()).toMatchObject({ reason: 'Token abgelehnt', token: true });
    expect(s.logs.join('\n')).not.toContain(TOKEN);
  });

  it('[AK Beenden] nach `stop()` kein Abruf und keine Meldung mehr', async () => {
    const s = await ready();
    const n = s.bm.calls.server;
    s.tracker.stop();
    await s.poll();
    expect(s.bm.calls.server).toBe(n);
  });
});

describe('RCP-0041 Alarm-Kontext und Protokoll', () => {
  it('[AK Alarm] Zeilen wie im Bot: getrackte Gegner online, zuletzt eingeloggt; alte Daten; ohne Zuordnung nichts', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 300), p('1002', 'Bert', 3, T0 + MIN)];
    await s.poll();
    await s.tracker.track('1001', 'Gegner');
    await s.tracker.track('1002', 'Gegner');
    const lines = s.tracker.alarmLines('r1', s.time.t);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Getrackte Gegner online: Gegner 2 von 2: Anna (5 h 1 min), Bert (3 min)');
    expect(lines[1]).toMatch(/^Zuletzt eingeloggt: Bert \d\d:\d\d$/);
    expect(s.tracker.alarmLines('r2', s.time.t)).toEqual([]);
    s.time.t += 6 * MIN;
    expect(s.tracker.alarmLines('r1', s.time.t)).toEqual(['Battlemetrics: keine aktuellen Daten']);
    s.tracker.removeToken();
    expect(s.tracker.alarmLines('r1', s.time.t)).toEqual([]);
  });

  function activity(enemies?: (relayId: string, at: number) => string[]) {
    const db = openDb(':memory:');
    db.insert(serverTable).values({ relayId: 'r1', name: 'Monthly EU' }).run();
    const shown: { title: string; body: string }[] = [];
    const servers = {
      active: () => ({ relayId: 'r1', name: 'Monthly EU' }),
      team: async () => undefined,
      connected: () => false,
      connectionId: () => 0,
      playerId: () => undefined,
      reason: () => 'getrennt',
    } as unknown as ServerLink;
    const act = createActivity({
      db,
      servers,
      now: () => T0,
      log: () => {},
      onChange: () => {},
      notifier: { show: (n) => void shown.push(n) },
      speak: () => {},
      time: async () => '',
      lastTeam: () => [],
      enemies,
    });
    return { db, act, shown };
  }

  it('[AK Alarm] die Raid-Zeitleiste trägt die Zeilen des Moduls; ohne Modul bleibt sie wie bisher', () => {
    const { act } = activity(() => ['Getrackte Gegner online: keine', 'x'.repeat(900)]);
    act.pushAlarm('r1', 'Alarm Kern', 'Your base is under attack!');
    const alarm = act.api.events({ kinds: ['alarm'] }).events[0]!.alarm!;
    expect(alarm.enemies[0]).toBe('Getrackte Gegner online: keine');
    expect(alarm.enemies[1]).toHaveLength(400);

    const plain = activity();
    plain.act.pushAlarm('r1', 'Alarm Kern', '');
    expect(plain.act.api.events({ kinds: ['alarm'] }).events[0]!.alarm!.enemies).toEqual([]);
    // ein Fehler der Quelle verhindert den Alarm nicht
    const broken = activity(() => {
      throw new Error('kaputt');
    });
    broken.act.pushAlarm('r1', 'Alarm Kern', '');
    expect(broken.act.api.events({ kinds: ['alarm'] }).events).toHaveLength(1);
  });

  it('[AK Meldungen] Art „Tracker“ im Protokoll, Benachrichtigung einstellbar (Login/Logout, nicht Namenswechsel)', () => {
    const { act, shown, db } = activity();
    expect(DEFAULT_SETTINGS.tracker).toBe(true);
    act.tracker({ relayId: 'r1', type: 'login', text: 'Login: Anna (Gegner)' });
    act.tracker({ relayId: 'r1', type: 'rename', text: 'Namenswechsel: Anna → Anne (Gegner)' });
    act.tracker({ relayId: 'fremd', type: 'login', text: 'Login: X (Y)' });
    const page = act.api.events({ kinds: ['tracker'] });
    expect(page.events.map((e) => [e.kind, e.type, e.text])).toEqual([
      ['tracker', 'rename', 'Namenswechsel: Anna → Anne (Gegner)'],
      ['tracker', 'login', 'Login: Anna (Gegner)'],
    ]);
    expect(shown).toEqual([{ title: 'Login: Anna (Gegner)', body: 'Monthly EU', silent: false }]);
    createSettings(createStore(db)).set({ tracker: false });
    act.tracker({ relayId: 'r1', type: 'logout', text: 'Logout: Anna (Gegner) nach 5 min' });
    expect(shown).toHaveLength(1);
    expect(act.api.settings().tracker).toBe(false);
  });
});

describe('RCP-0041 Brücke', () => {
  function bridge(trusted = true) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const ok = { ok: true as const };
    const note =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push([name, ...args]);
        return ok;
      };
    const opened: number[] = [];
    const tracker: NonNullable<BridgeDeps['tracker']> = {
      state: () => ({ token: true }) as never,
      history: (id) => (calls.push(['history', id]), null),
      setToken: async (t) => (calls.push(['setToken', t]), ok),
      removeToken: note('removeToken'),
      search: async (q) => (calls.push(['search', q]), { ok: true, servers: [] }),
      assign: async (r) => (calls.push(['assign', r]), ok),
      track: async (r, g) => (calls.push(['track', r, g]), ok),
      untrack: note('untrack'),
      removeGroup: note('removeGroup'),
      renameGroup: note('renameGroup'),
      move: note('move'),
    };
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      tracker,
      openBmTokens: () => (opened.push(1), true),
      activity: {} as never,
      map: {} as never,
      minimap: {} as never,
      stats: {} as never,
      cameras: {} as never,
      autoServer: {} as never,
      update: {} as never,
      openRelease: () => false,
      viewer: () => 'main',
      trusted: () => trusted,
    } as never);
    return { handlers, calls, opened };
  }
  const bad = { ok: false, text: 'Ungültige Eingabe.' };

  it('[AK Brücke] Eingaben werden geprüft: IDs, Gruppen, Längen, Typen', async () => {
    const { handlers, calls, opened } = bridge();
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(call(CHANNELS.trackerHistory, '12; drop')).toBeNull();
    expect(call(CHANNELS.trackerHistory, 12)).toBeNull();
    expect(call(CHANNELS.setBmToken, 7)).toEqual(bad);
    expect(call(CHANNELS.setBmToken, 'x'.repeat(4101))).toEqual(bad);
    expect(call(CHANNELS.searchBmServers, 'x'.repeat(201))).toEqual(bad);
    expect(call(CHANNELS.assignBmServer, null)).toEqual(bad);
    expect(call(CHANNELS.trackPlayer, '1001', 'g'.repeat(201))).toEqual(bad);
    expect(call(CHANNELS.trackPlayer, 1001, 'g')).toEqual(bad);
    expect(call(CHANNELS.untrackPlayer, 'abc', null)).toEqual(bad);
    expect(call(CHANNELS.untrackPlayer, '1001', '')).toEqual(bad);
    expect(call(CHANNELS.untrackPlayer, '1001', 5)).toEqual(bad);
    expect(call(CHANNELS.removeTrackerGroup, 'g'.repeat(65))).toEqual(bad);
    expect(call(CHANNELS.renameTrackerGroup, 'g', { toString: () => 'x' })).toEqual(bad);
    expect(call(CHANNELS.moveTrackedPlayer, '1'.repeat(13), 'g', 'h')).toEqual(bad);
    expect(calls).toEqual([]);

    expect(call(CHANNELS.trackerHistory, '1001')).toBeNull();
    expect(await call(CHANNELS.setBmToken, 'tok')).toEqual({ ok: true });
    expect(call(CHANNELS.untrackPlayer, '1001', null)).toEqual({ ok: true });
    expect(call(CHANNELS.moveTrackedPlayer, '1001', 'g', 'Neu')).toEqual({ ok: true });
    // die Token-Seite: ohne Argument, eine mitgeschickte Adresse wird nicht gelesen
    expect(call(CHANNELS.openBmTokens, 'https://evil.example')).toBe(true);
    expect(opened).toEqual([1]);
    expect(calls).toEqual([
      ['history', '1001'],
      ['setToken', 'tok'],
      ['untrack', '1001', null],
      ['move', '1001', 'g', 'Neu'],
    ]);
  });

  it('[AK Brücke] fremde Fenster bekommen keine Antwort; kein Kanal gibt den Token heraus', () => {
    const { handlers } = bridge(false);
    for (const c of [CHANNELS.tracker, CHANNELS.setBmToken, CHANNELS.removeBmToken, CHANNELS.openBmTokens]) {
      expect(() => handlers.get(c)!({}, 'x')).toThrow('Aufruf nicht erlaubt');
    }
    const api = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/shared/api.ts'), 'utf8');
    // die Brücke kennt nur „Token hinterlegt“ als Wahrheitswert und den Weg hinein
    expect(api).toMatch(/token: boolean;/);
    expect(api).not.toMatch(/getBmToken|bmToken\(\)|token: string;/);
  });
});

describe('RCP-0041 Grenzen im Quelltext', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

  it('[AK Grenze] der Tracker kennt keine Rust+-Daten: keine Karte, keine Positionen, keine Kameras, kein Team', () => {
    const src = read('apps/desktop/src/main/tracker.ts');
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.filter((i) => /map|camera|overview|stats|devices|teamwatch|servers\.js|relay/.test(i!))).toEqual([]);
    // aus den Rust+-Ports nur die beiden Textfunktionen
    const ports = [...src.matchAll(/import ([^;]+) from '@rust-companion\/core\/rustplus\/[^']+';/g)].map((m) => m[0]);
    expect(ports).toEqual(["import { neutral, printable } from '@rust-companion/core/rustplus/ports.js';"]);
    expect(read('apps/desktop/src/renderer/views/TrackerView.tsx')).not.toMatch(/rc\.(map|overview|cameras|stats)\(/);
  });

  it('[AK Grenze] nur die offizielle API: die einzige Adresse der Website ist die feste Token-Seite; die Oberfläche nennt keine', () => {
    const src = read('apps/desktop/src/main/tracker.ts');
    const urls = [...src.matchAll(/https?:\/\/[^\s'"`<]+/g)].map((m) => m[0]);
    // die zweite Adresse ist kein Abruf: so nimmt der Kern eine Spieler-ID entgegen (`parseBmPlayerRef`)
    expect(urls).toEqual(['https://www.battlemetrics.com/developers', 'https://www.battlemetrics.com/players/${id}']);
    expect(src).not.toMatch(/fetch\(|openExternal/);
    for (const f of ['renderer/views/TrackerView.tsx', 'renderer/views/SettingsView.tsx']) {
      expect(read(`apps/desktop/src/${f}`)).not.toMatch(/https?:\/\//);
    }
    // echte API nur aus `index.ts`; der Kern der App hat ohne Angabe keinen Zugang
    expect(read('apps/desktop/src/main/core.ts')).not.toContain('BattlemetricsApi');
    expect(read('apps/desktop/src/main/index.ts')).toMatch(
      /'battlemetrics' in ports \? ports\.battlemetrics : \(token\) => new BattlemetricsApi\(token\)/,
    );
  });

  // RCP-0051 ändert das: der Bot zeichnet den Verlauf über `onSnapshot` auf (Abschnitt A); die Aufzeichnung selbst
  // liegt in `bmhistory.ts`, nicht im Battlemetrics-Modul und nicht in `app.ts`
  it('[AK Bot unverändert] der Kern ruft `onSnapshot` nur, wenn es jemand angibt; die Tabelle schreibt nur `bmhistory.ts`', () => {
    const bm = read('packages/core/src/bm.ts');
    expect(bm).toContain('opts.onSnapshot?.(');
    expect(bm).not.toContain('bmObserved');
    expect(read('packages/core/src/app.ts')).not.toMatch(/bmObserved/);
  });
});

describe('RCP-0041 unechtes Battlemetrics (Probe-Modus)', () => {
  it('[AK Probe] Token, Suche, Server, Spieler kommt und geht; nichts davon braucht Netz', async () => {
    const time = { t: T0 };
    const fake = createFakeBm(() => time.t);
    await expect(fake.api('echt-aussehender-token-123').searchServers('Probe')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    const api = fake.api(FAKE_BM_TOKEN);
    expect(await api.searchServers('Probe-Server | Solo/Duo | Monthly')).toEqual(FAKE_BM_SERVERS);
    expect(await api.searchServers('anderes')).toEqual([]);
    const before = await api.server('9000001');
    expect(before.players.some((x) => x.id === FAKE_BM_GUEST.id)).toBe(false);
    expect(before.players.some((x) => x.sessionStart === null)).toBe(true);
    fake.toggle();
    expect((await api.server('9000001')).players.find((x) => x.id === FAKE_BM_GUEST.id)).toMatchObject({
      name: 'Bärbel',
      sessionStart: T0,
    });
    await expect(api.server('1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await api.player('900199', '9000001')).toMatchObject({ online: false, name: 'sprinkles' });
    expect(fake.requests()).toBe(7);
  });
});

describe('RCP-0041 Token entfernen während eines Abrufs', () => {
  it('[AK Token] ein Abruf, der beim Entfernen noch läuft, schreibt nichts mehr und meldet nichts', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    await s.poll();
    const rows = s.db.select().from(bmObserved).all();
    s.bm.state.players = [];
    s.time.t += POLL_MS;
    const running = s.tracker.tick();
    s.tracker.removeToken();
    await running;
    expect(s.events).toEqual([]);
    expect(s.db.select().from(bmObserved).all()).toEqual(rows);
    expect(s.tracker.state()).toMatchObject({ token: false, at: null });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Nacharbeit nach Review (2026-12-11)

describe('RCP-0041 Nacharbeit: Limit und Token', () => {
  it('[Fund 1] „Limit erreicht“ bei einer Suche pausiert auch den Minuten-Abruf', async () => {
    const s = await ready();
    await s.poll();
    const servers = s.bm.calls.server;
    s.bm.state.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    s.time.t += 5_000;
    expect(await s.tracker.search('Monthly')).toMatchObject({ ok: false, text: expect.stringContaining('Limit') });
    s.bm.state.fail = undefined;
    await s.poll();
    await s.poll();
    await s.tracker.tick(true);
    expect(s.bm.calls.server).toBe(servers);
    await s.poll(3 * MIN);
    expect(s.bm.calls.server).toBe(servers + 1);
  });

  it('[Fund 1] „Limit erreicht“ beim Prüfen eines neuen Tokens: das alte Modul fragt in der Pause nicht weiter', async () => {
    const s = await ready();
    await s.poll();
    const calls = { ...s.bm.calls };
    s.bm.state.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 5 * MIN);
    expect((await s.tracker.setToken(TOKEN2)).ok).toBe(false);
    s.bm.state.fail = undefined;
    await s.poll();
    await s.poll();
    expect(s.bm.calls).toEqual({ ...calls, search: calls.search + 1 });
    expect(s.tracker.state().token).toBe(true);
    await s.poll(4 * MIN);
    expect(s.bm.calls.server).toBe(calls.server + 1);
  });

  it('[Fund 6] die Pause endet mit ihrer Frist, nicht erst mit dem nächsten erfolgreichen Abruf; Token-Prüfung beachtet sie', async () => {
    const s = await ready();
    s.bm.state.fail = new BattlemetricsError('RATE_LIMITED', 'Limit', 2 * MIN);
    await s.poll();
    s.bm.state.fail = undefined;
    const n = s.bm.calls.search;
    expect(await s.tracker.setToken(TOKEN2)).toMatchObject({ ok: false, text: expect.stringContaining('Limit') });
    expect(s.bm.calls.search).toBe(n);
    s.time.t += 2 * MIN + 1_000;
    expect(await s.tracker.search('Monthly')).toMatchObject({ ok: true });
  });

  it('[Fund 2] Entfernen während der Prüfung eines neuen Tokens: die Prüfung speichert nichts mehr', async () => {
    const s = await ready();
    let release = () => {};
    s.bm.state.hold = new Promise<void>((r) => (release = r));
    const saving = s.tracker.setToken(TOKEN2);
    expect(s.tracker.removeToken()).toMatchObject({ ok: true });
    s.bm.state.hold = undefined;
    release();
    expect(await saving).toEqual({
      ok: false,
      text: 'Der Token wurde inzwischen entfernt und deshalb nicht gespeichert.',
    });
    expect(s.tracker.state().token).toBe(false);
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .some((x) => x.value.includes('geheim-')),
    ).toBe(false);
    const n = s.bm.calls.server;
    await s.poll();
    expect(s.bm.calls.server).toBe(n);
  });

  it('[Fund 2] dasselbe ohne hinterlegten Token: „Entfernen“ bricht die laufende Prüfung ab', async () => {
    const s = setup();
    let release = () => {};
    s.bm.state.hold = new Promise<void>((r) => (release = r));
    const saving = s.tracker.setToken(TOKEN);
    expect(s.tracker.removeToken()).toMatchObject({ ok: false });
    s.bm.state.hold = undefined;
    release();
    expect((await saving).ok).toBe(false);
    expect(s.tracker.state().token).toBe(false);
  });

  it('[Fund 5] entfernter und ersetzter Token: Zeile gelöscht, kein Klartext in der Datei und im WAL', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0041-'));
    try {
      const file = path.join(dir, 'db.sqlite');
      const s = setup({ db: openDb(file) });
      const bytes = (needle: string) =>
        [file, `${file}-wal`].some((f) => existsSync(f) && readFileSync(f).includes(Buffer.from(needle)));
      await s.tracker.setToken(TOKEN);
      expect(bytes(TOKEN)).toBe(true);
      // ersetzen: der alte Token steht danach nirgends mehr
      expect(await s.tracker.setToken(TOKEN2)).toMatchObject({ ok: true });
      expect(bytes(TOKEN)).toBe(false);
      expect(bytes(TOKEN2)).toBe(true);
      // der Betrieb läuft weiter (Abruf, Schreiben in dieselbe Datenbank)
      await s.tracker.assign('777');
      await s.poll();
      expect(s.tracker.removeToken()).toMatchObject({ ok: true });
      expect(
        s.db
          .select()
          .from(rustState)
          .all()
          .map((r) => r.key),
      ).not.toContain('desktopBmToken');
      expect(bytes(TOKEN2)).toBe(false);
      expect(bytes('geheim-')).toBe(false);
      expect(s.db.$client.pragma('secure_delete', { simple: true })).toBe(1);
      s.db.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RCP-0041 Nacharbeit: Ruhezustand und verstellte Uhr', () => {
  const rowsOf = (db: ReturnType<typeof openDb>) =>
    db
      .select()
      .from(bmObserved)
      .all()
      .map((r) => [r.online ? 'on' : 'off', r.start - T0, r.end - T0]);

  async function tracked() {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10), p('1002', 'Bert', 10)];
    await s.poll(); // + 1 min
    await s.tracker.track('1001', 'G');
    await s.tracker.track('1002', 'G');
    await s.poll(); // + 2 min
    await s.poll(); // + 3 min
    return s;
  }

  it('[Fund 3] nach einer Lücke über 5 Minuten (Ruhezustand) wird der Stand nur übernommen: keine Flut von Meldungen', async () => {
    const s = await tracked();
    // der PC schläft 8 Stunden; inzwischen sind beide gegangen
    s.bm.state.players = [];
    s.time.t += 8 * HOUR;
    await s.tracker.tick();
    expect(s.events).toEqual([]);
    expect(s.tracker.state().groups[0]!.members.map((m) => m.online)).toEqual([false, false]);
    // danach wieder normal
    s.bm.state.players = [p('1001', 'Anna', 0, s.time.t + POLL_MS)];
    await s.poll();
    expect(s.events.map((e) => e.text)).toEqual(['Login: Anna (G)']);
    // eine Lücke bis 5 Minuten (ein, zwei verpasste Abrufe) meldet weiter
    s.bm.state.players = [];
    await s.poll(GAP_MS);
    expect(s.events.map((e) => e.type)).toEqual(['login', 'logout']);
  });

  it('[Fund 4] vorgestellte Uhr beim Start oder im Lauf löscht den Verlauf nicht', async () => {
    const s = await tracked();
    s.db
      .insert(bmObserved)
      .values({ bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 80 * DAY, end: T0 - 80 * DAY + HOUR })
      .run();
    const before = rowsOf(s.db);
    expect(before).toHaveLength(3);
    // Start mit einer Uhr, die 400 Tage vorgeht
    const far = setup({ db: s.db, start: s.time.t + 400 * DAY });
    expect(rowsOf(s.db)).toEqual(before);
    far.bm.state.players = [p('1001', 'Anna', 10, far.time.t)];
    await far.tracker.tick();
    far.time.t += DAY + MIN;
    await far.tracker.tick();
    expect(rowsOf(s.db).slice(0, 3)).toEqual(before);
    // im Lauf: die Uhr springt weiter als `PLAUSIBLE_MS`
    s.time.t += PLAUSIBLE_MS + 91 * DAY;
    await s.tracker.tick();
    expect(rowsOf(s.db).slice(0, 3)).toEqual(before);

    // wieder mit richtiger Uhr: die Beobachtung geht weiter, Abschnitte aus der „Zukunft“ zählen nicht mit
    const real = setup({ db: s.db, start: T0 + HOUR });
    real.bm.state.players = [p('1001', 'Anna', 10, T0 + HOUR)];
    await real.tracker.tick();
    await real.poll();
    expect(rowsOf(s.db).filter((r) => r[1] === HOUR)).toEqual([
      ['on', HOUR, HOUR + MIN],
      ['off', HOUR, HOUR + MIN],
    ]);
    expect(real.tracker.history('1001')).toMatchObject({ onlineMs: HOUR + 2 * MIN, observedMs: HOUR + 2 * MIN });
    // und die Aufbewahrung greift mit der richtigen Uhr wieder
    real.time.t += 11 * DAY;
    await real.tracker.tick();
    expect(rowsOf(s.db).some((r) => r[1] === -80 * DAY)).toBe(false);
    expect(rowsOf(s.db).some((r) => r[1] === 2 * MIN)).toBe(true);
  });

  it('[Fund 4] ein langer Ruhezustand bis 7 Tage gilt als glaubwürdig: die Aufbewahrung läuft', async () => {
    const s = await tracked();
    s.db
      .insert(bmObserved)
      .values({ bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 89 * DAY, end: T0 - 88 * DAY })
      .run();
    s.time.t += 6 * DAY;
    await s.tracker.tick();
    expect(rowsOf(s.db).some((r) => r[1] === -89 * DAY)).toBe(false);
  });

  it('[Fund 4] zurückgestellte Uhr: der Abschnitt wird bei jetzt gekappt und läuft weiter, der Takt bleibt nicht stehen', async () => {
    const s = await tracked();
    await s.poll(); // + 4 min
    await s.poll(); // + 5 min
    expect(rowsOf(s.db)).toEqual([
      ['on', 2 * MIN, 5 * MIN],
      ['on', 2 * MIN, 5 * MIN],
    ]);
    const n = s.bm.calls.server;
    s.time.t = T0 + 3 * MIN + 30_000;
    await s.tracker.tick();
    expect(s.bm.calls.server).toBe(n + 1);
    expect(rowsOf(s.db)).toEqual([
      ['on', 2 * MIN, 3 * MIN + 30_000],
      ['on', 2 * MIN, 3 * MIN + 30_000],
    ]);
    await s.poll();
    expect(rowsOf(s.db)[0]).toEqual(['on', 2 * MIN, 4 * MIN + 30_000]);
    // Nutzeraktionen sind nach dem Zurückstellen nicht gesperrt
    expect(await s.tracker.search('Monthly')).toMatchObject({ ok: true });
  });
});

describe('RCP-0041 Nacharbeit: fehlende Fälle', () => {
  it('[Review] späte Antwort nach `stop()` und nach dem Schließen der Datenbank wirft nicht nach außen', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 10)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    let release = () => {};
    s.bm.state.hold = new Promise<void>((r) => (release = r));
    s.time.t += POLL_MS;
    const running = s.tracker.tick();
    s.tracker.stop();
    s.db.$client.close();
    release();
    await expect(running).resolves.toBeUndefined();
    expect(s.events).toEqual([]);
    // auch die Aufrufe der Brücke nach dem Beenden lösen keine Anfrage aus
    const n = s.bm.calls.server;
    await s.tracker.tick(true);
    expect(s.bm.calls.server).toBe(n);
  });

  it('[Review] Relog innerhalb eines Abruf-Intervalls: Logout und Login gemeldet, der Abschnitt bleibt einer', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 30)];
    await s.poll();
    await s.tracker.track('1001', 'G');
    await s.poll();
    s.bm.state.players = [{ id: '1001', name: 'Anna', sessionStart: s.time.t + POLL_MS - 20_000 }];
    await s.poll();
    expect(s.events.map((e) => e.type)).toEqual(['logout', 'login']);
    expect(s.db.select().from(bmObserved).all()).toMatchObject([
      { online: true, start: T0 + 2 * MIN, end: T0 + 3 * MIN },
    ]);
  });

  it('[Review] Login mit Sitzungsbeginn vor oder genau am Ende des letzten Abschnitts: gezählt wird ab dem Abruf', async () => {
    for (const back of [0, 30 * MIN]) {
      const s = await ready();
      await s.poll(); // + 1 min
      s.time.t += USER_MIN_MS;
      await s.tracker.track('https://www.battlemetrics.com/players/4242', 'G');
      await s.poll(); // offline beobachtet
      await s.poll();
      const lastEnd = s.time.t;
      s.bm.state.players = [{ id: '4242', name: 'Fern', sessionStart: lastEnd - back }];
      await s.poll();
      const rows = s.db.select().from(bmObserved).all();
      expect(rows.map((r) => [r.online, r.start, r.end])).toEqual([
        [false, lastEnd - POLL_MS, lastEnd + POLL_MS],
        [true, lastEnd + POLL_MS, lastEnd + POLL_MS],
      ]);
    }
  });

  it('[Review] Gruppenname mit „<@“ und mit genau 32 Zeichen', async () => {
    const s = await ready();
    s.bm.state.players = [p('1001', 'Anna', 30), p('1002', 'Bert', 20)];
    await s.poll();
    expect(await s.tracker.track('1001', 'Clan <@everyone>')).toMatchObject({ ok: true });
    const group = s.tracker.state().groups[0]!;
    // wie im Bot abgelegt: die Erwähnung ist entschärft
    expect(group.name).toBe('Clan <​@everyone>');
    expect(group.key).toBe('clan <​@everyone>');
    // derselbe Name trifft dieselbe Gruppe; Verschieben, Umbenennen und Entfernen arbeiten mit ihrem Schlüssel
    expect(await s.tracker.track('1002', 'clan <@EVERYONE>')).toMatchObject({ ok: true });
    expect(s.tracker.state().groups).toHaveLength(1);
    const long = 'G'.repeat(32);
    expect(s.tracker.move('1002', group.key, long)).toEqual({ ok: true });
    expect(s.tracker.state().groups.map((g) => g.name)).toEqual(['Clan <​@everyone>', long]);
    expect(s.tracker.renameGroup(long.toLowerCase(), 'Neu <@x>')).toEqual({ ok: true });
    expect(s.tracker.move('1001', group.key, 'neu <@X>')).toEqual({ ok: true });
    expect(s.tracker.state().groups.map((g) => [g.name, g.members.length])).toEqual([['Neu <​@x>', 2]]);
    expect(s.tracker.removeGroup('neu <​@x>')).toMatchObject({ ok: true });
    s.bm.state.players = [p('1001', 'Anna', 30)];
    await s.poll();
    expect(await s.tracker.track('1001', long)).toEqual({ ok: true, text: `Getrackt: Anna (Gruppe ${long})` });
    expect(await s.tracker.track('1001', `${long}x`)).toMatchObject({ ok: false });
  });

  it('[Review Tempo] 300 Spieler online, 50 getrackt, 90 000 Abschnitte: die Ansicht fragt den Verlauf nur nach einem Abruf neu ab', async () => {
    const s = await ready();
    s.db
      .insert(bmTracked)
      .values(
        Array.from({ length: 50 }, (_, i) => ({
          bmPlayerId: String(300_000 + i),
          groupKey: `g${i % 5}`,
          groupName: `G${i % 5}`,
          name: `S${i}`,
        })),
      )
      .run();
    const insert = s.db.$client.prepare(
      'insert into bm_observed (bm_id, bm_player_id, online, start, end) values (?, ?, ?, ?, ?)',
    );
    s.db.$client.transaction(() => {
      // je Spieler 1800 Abschnitte von je 70 Minuten über die letzten 88 Tage
      for (let i = 0; i < 50; i++) {
        for (let k = 0; k < 1800; k++) {
          const start = T0 - 88 * DAY + k * 70 * MIN;
          insert.run('777', String(300_000 + i), k % 2, start, start + 70 * MIN);
        }
      }
    })();
    s.bm.state.players = Array.from({ length: 300 }, (_, i) => p(String(300_000 + i), `Spieler ${i}`, i + 1));
    await s.poll(DAY / 2);
    const time = (fn: () => unknown) => {
      const t0 = performance.now();
      fn();
      return performance.now() - t0;
    };
    const first = time(() => s.tracker.state());
    const state = s.tracker.state();
    expect(state.online).toHaveLength(300);
    expect(state.groups.flatMap((g) => g.members)).toHaveLength(50);
    expect(state.groups[0]!.members[0]!.weekMs).toBeGreaterThan(0);
    const cached = time(() => {
      for (let i = 0; i < 20; i++) s.tracker.state();
    });
    const history = time(() => s.tracker.history('300000'));
    // RC_TEST_TIMINGS=<datei> schreibt die gemessenen Zeiten (ms) dorthin
    if (process.env.RC_TEST_TIMINGS) {
      writeFileSync(process.env.RC_TEST_TIMINGS, JSON.stringify({ first, cached: cached / 20, history }));
    }
    // grobe Schranken (gemessen: siehe Spec); die gemerkten Wochenwerte machen den Aufruf deutlich billiger
    expect(cached / 20).toBeLessThan(50);
    expect(history).toBeLessThan(500);
    // ein neuer Abruf macht die gemerkten Werte ungültig
    const week = state.groups[0]!.members[0]!.weekMs;
    await s.poll();
    expect(s.tracker.state().groups[0]!.members[0]!.weekMs).toBe(week + POLL_MS);
  }, 30_000);
});
