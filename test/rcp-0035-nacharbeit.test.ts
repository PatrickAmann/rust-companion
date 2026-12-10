// RCP-0035, Nacharbeit nach Review: doppelt gemeldete Tode, Lebensdauer, harte Grenzen, zurückgestellte Uhr, Fehler.
import { describe, expect, it } from 'vitest';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { createFakePorts } from '../apps/desktop/src/main/fake.js';
import { createOverview } from '../apps/desktop/src/main/overview.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import {
  createStats,
  DEATH_PLACE_MS,
  DEATH_SKEW_MS,
  SHOW_POINTS_MAX,
  TRACK_MAX,
  WIPES_KEEP,
  type WipeInfo,
} from '../apps/desktop/src/main/stats.js';
import type { StatsState, TeamMemberSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { statsBuckets, statsMembers, statsTrack, statsWipes } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const T0 = new Date(2026, 11, 10, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEP = 15_000;
const WIPE: WipeInfo = { key: '42:3750:1000', wipeAt: T0 - 5 * DAY, mapSize: 3750 };
const CTX = { relayId: 'relay-1', wipe: WIPE.key };
const A = '76561190000000011';
const B = '76561190000000012';

const member = (steamId: string, over: Partial<TeamMemberSummary> = {}): TeamMemberSummary => ({
  steamId,
  name: `Spieler ${steamId.slice(-2)}`,
  online: true,
  alive: true,
  leader: false,
  grid: null,
  x: 1000,
  y: 1000,
  deathAt: 0,
  spawnAt: T0 - 10 * HOUR,
  ...over,
});

function setup(db = openDb(':memory:'), start = T0) {
  const time = { t: start };
  const state = { wipe: WIPE as WipeInfo | undefined };
  const logs: string[] = [];
  const servers = {
    active: () => ({ relayId: 'relay-1', name: 'Server Eins' }),
    connected: () => true,
    connectionId: () => 1,
    reason: () => '',
  } as unknown as ServerLink;
  const stats = createStats({
    db,
    servers,
    now: () => time.t,
    log: (_area, text) => void logs.push(text),
    wipe: () => state.wipe,
    self: () => A,
    store: createStore(db),
  });
  const feed = (team: TeamMemberSummary[], step = STEP) => {
    stats.team('relay-1', team);
    time.t += step;
  };
  const of = (s: StatsState, steamId: string) => s.members.find((m) => m.steamId === steamId)!;
  const memberId = (steamId: string) =>
    db
      .select()
      .from(statsMembers)
      .all()
      .find((m) => m.steamId === steamId)!.id;
  return { stats, db, time, state, logs, feed, of, memberId };
}

describe('RCP-0035 Nacharbeit: derselbe Tod zählt einmal (M1)', () => {
  it('[M1] `isAlive` kippt einen Stand vor `deathTime`: ein Tod, auch bei leicht abweichender Uhr des Servers', () => {
    for (const skew of [-5_000, 0, 60_000]) {
      const s = setup();
      const old = T0 - DAY;
      s.feed([member(A, { deathAt: old })]);
      s.feed([member(A, { deathAt: old })]);
      const seen = s.time.t;
      s.feed([member(A, { deathAt: old, alive: false, x: 1200, y: 1300 })]);
      // erst jetzt meldet der Server den Zeitpunkt
      s.feed([member(A, { deathAt: seen + skew, alive: false, x: 1200, y: 1300 })]);
      s.feed([member(A, { deathAt: seen + skew, spawnAt: s.time.t, x: 500, y: 500 })]);
      expect(s.of(s.stats.read(), A).deaths).toBe(1);
      expect(s.stats.mapDeaths('relay-1', WIPE.key, 3750)).toMatchObject([{ x: 1200, y: 1300, at: seen }]);
    }
    expect(DEATH_SKEW_MS).toBe(120_000);
  });

  it('[M1] ein offline getöteter Schläfer, dessen `deathTime` erst beim Login kommt: ein Tod', () => {
    const s = setup();
    s.feed([member(A, { online: false })]);
    s.feed([member(A, { online: false })]);
    const seen = s.time.t;
    s.feed([member(A, { online: false, alive: false })]);
    s.feed([member(A, { online: false, alive: false })]);
    // Login eine Stunde später: der Server nennt den wahren Zeitpunkt (kurz vor der Beobachtung)
    s.time.t += HOUR;
    s.feed([member(A, { alive: false, deathAt: seen - 8_000 })]);
    s.feed([member(A, { deathAt: seen - 8_000, spawnAt: s.time.t })]);
    expect(s.of(s.stats.read(), A).deaths).toBe(1);
  });

  it('[M1] `deathTime` steigt einen Stand vor `isAlive`: ein Tod; der nächste echte Tod zählt wieder', () => {
    const s = setup();
    s.feed([member(A)]);
    s.feed([member(A)]);
    const first = s.time.t - 3_000;
    s.feed([member(A, { deathAt: first })]);
    s.feed([member(A, { deathAt: first, alive: false })]);
    s.feed([member(A, { deathAt: first, alive: false })]);
    expect(s.of(s.stats.read(), A).deaths).toBe(1);
    // Respawn, zehn Minuten später der zweite Tod (beides im selben Stand gemeldet)
    s.feed([member(A, { deathAt: first, spawnAt: s.time.t })]);
    const spawn = s.time.t - STEP;
    for (let i = 0; i < 40; i++) s.feed([member(A, { deathAt: first, spawnAt: spawn })]);
    s.feed([member(A, { deathAt: s.time.t - 1_000, spawnAt: spawn, alive: false })]);
    const r = s.stats.read();
    expect(s.of(r, A).deaths).toBe(2);
    expect(r.deaths[0]!.lifeMs).toBe(s.time.t - STEP - 1_000 - spawn);
  });
});

describe('RCP-0035 Nacharbeit: Lebensdauer und Ort (M2, N5)', () => {
  it('[M2] die Lebensdauer nimmt den Spawn aus dem vorigen Stand, auch wenn der Tote 0 oder schon den neuen meldet', () => {
    const spawnAt = T0 - 2 * HOUR;
    for (const reported of [0, T0 + DAY]) {
      const s = setup();
      s.feed([member(A, { spawnAt })]);
      s.feed([member(A, { spawnAt })]);
      const deathAt = s.time.t - 4_000;
      s.feed([member(A, { spawnAt: reported, deathAt, alive: false })]);
      expect(s.stats.read().deaths[0]).toMatchObject({ at: deathAt, lifeMs: deathAt - spawnAt });
    }
    // ohne Anschluss (Lücke) und mit schon neuem Spawn ist die Dauer unbekannt
    const s = setup();
    s.feed([member(A, { spawnAt })]);
    s.feed([member(A, { spawnAt })]);
    s.time.t += HOUR;
    s.feed([member(A, { spawnAt: s.time.t, deathAt: s.time.t - 60_000, alive: false })]);
    expect(s.stats.read().deaths[0]!.lifeMs).toBeNull();
  });

  it('[N5] Tod und Respawn in einer kurzen Lücke: der Ort ist die letzte bekannte Position, wenn sie jung genug ist', () => {
    const run = (gap: number) => {
      const s = setup();
      s.feed([member(A, { x: 700, y: 800 })]);
      s.feed([member(A, { x: 700, y: 800 })]);
      s.time.t += gap;
      s.feed([member(A, { x: 2500, y: 2500, deathAt: s.time.t - 30_000, spawnAt: s.time.t - 10_000 })]);
      return { deaths: s.of(s.stats.read(), A).deaths, map: s.stats.mapDeaths('relay-1', WIPE.key, 3750) };
    };
    expect(run(2 * 60_000)).toMatchObject({ deaths: 1, map: [{ x: 700, y: 800 }] });
    // zu alt: der Tod zählt, erscheint aber nicht auf der Karte
    expect(run(DEATH_PLACE_MS + 60_000)).toEqual({ deaths: 1, map: [] });
  });

  it('[Test] ein Mitglied verlässt das Team, stirbt und kommt zurück: ein Tod, keine Strecke über den Sprung', () => {
    const s = setup();
    s.feed([member(A), member(B, { x: 300, y: 400 })]);
    s.feed([member(A), member(B, { x: 300, y: 400 })]);
    for (let i = 0; i < 8; i++) s.feed([member(A)]);
    s.feed([member(A), member(B, { x: 2000, y: 2000, deathAt: s.time.t - 60_000, spawnAt: s.time.t - 30_000 })]);
    s.feed([member(A), member(B, { x: 2010, y: 2000, deathAt: s.time.t - 75_000, spawnAt: s.time.t - 45_000 })]);
    const r = s.stats.read();
    expect(s.of(r, B)).toMatchObject({ deaths: 1, meters: 10, onlineMs: 2 * STEP });
    expect(s.stats.mapDeaths('relay-1', WIPE.key, 3750)).toMatchObject([{ x: 300, y: 400 }]);
    s.stats.flush();
    const track = s.db
      .select()
      .from(statsTrack)
      .all()
      .filter((p) => p.memberId === s.memberId(B));
    expect(track.map((p) => [p.x, p.brk])).toEqual([
      [300, true],
      [2000, true],
    ]);
  });

  it('[Zeitraum] der Zeitraum der Wege gilt auch für Todesorte und Heatmap', () => {
    const s = setup();
    const [d1, d2, d3] = [T0 - 2 * DAY, T0 - 3 * HOUR, T0 + 4 * STEP];
    s.feed([member(A)]);
    s.feed([member(A, { alive: false, deathAt: d1, x: 100, y: 100 })]);
    s.feed([member(A, { deathAt: d1, spawnAt: T0 + STEP })]);
    s.feed([member(A, { alive: false, deathAt: d2, spawnAt: T0 + STEP, x: 900, y: 900 })]);
    s.feed([member(A, { deathAt: d2, spawnAt: T0 + 3 * STEP })]);
    s.feed([member(A, { alive: false, deathAt: d3, spawnAt: T0 + 3 * STEP, x: 2000, y: 2000 })]);
    const heat = () => s.stats.tracks(CTX, { paths: false, heat: true }).heat.reduce((n, c) => n + c.n, 0);
    const map = () => s.stats.mapDeaths('relay-1', WIPE.key, 3750).map((d) => d.x);
    expect([heat(), map()]).toEqual([3, [2000, 900, 100]]);
    s.stats.setPathOptions({ hours: 6 });
    expect([heat(), map()]).toEqual([2, [2000, 900]]);
    s.stats.setPathOptions({ hours: 1 });
    expect([heat(), map()]).toEqual([1, [2000]]);
    // die Statistik selbst zählt unabhängig davon
    expect(s.of(s.stats.read(), A).deaths).toBe(3);
  });
});

describe('RCP-0035 Nacharbeit: Grenzen der Wege (N1, N2)', () => {
  const fill = (s: ReturnType<typeof setup>, n: number, brk: (i: number) => boolean, from = T0 - DAY) => {
    s.feed([member(A, { x: 100, y: 100 })]);
    s.stats.flush();
    const id = s.memberId(A);
    const rows = Array.from({ length: n }, (_, i) => ({
      memberId: id,
      at: from + i * 1000,
      x: i % 3000,
      y: 7,
      brk: brk(i),
    }));
    for (let i = 0; i < rows.length; i += 500)
      s.db
        .insert(statsTrack)
        .values(rows.slice(i, i + 500))
        .run();
    return id;
  };
  const shown = (s: ReturnType<typeof setup>) => s.stats.tracks(CTX, { paths: true, heat: false }).tracks[0]!.segments;
  const total = (segments: number[][]) => segments.reduce((n, seg) => n + seg.length / 2, 0);

  it('[N1] höchstens SHOW_POINTS_MAX Punkte je Mitglied, auch bei sehr vielen kurzen Linienzügen', () => {
    // 400 Linienzüge zu 10 Punkten: alle bleiben, mit Anfang und Ende
    let s = setup();
    fill(s, 4000, (i) => i % 10 === 0, T0 + 1000);
    let segments = shown(s);
    expect(total(segments)).toBeLessThanOrEqual(SHOW_POINTS_MAX);
    expect(segments).toHaveLength(400);
    expect(segments[0]!.slice(0, 2)).toEqual([0, 7]);
    expect(segments[0]!.slice(-2)).toEqual([9, 7]);
    // 3000 Linienzüge zu 2 Punkten: nur die jüngsten passen
    s = setup();
    fill(s, 6000, (i) => i % 2 === 0, T0 + 1000);
    segments = shown(s);
    expect(total(segments)).toBe(SHOW_POINTS_MAX);
    expect(segments.at(-1)).toEqual([5998 % 3000, 7, 5999 % 3000, 7]);
    // derselbe Stand wird nicht neu gerechnet (dasselbe Ergebnis), ein neuer Punkt schon
    expect(shown(s)).toBe(segments);
    s.db
      .insert(statsTrack)
      .values({ memberId: s.memberId(A), at: T0 + DAY, x: 1, y: 1, brk: false })
      .run();
    expect(shown(s)).not.toBe(segments);
    expect(shown(s).at(-1)!.slice(-2)).toEqual([1, 1]);
  });

  it('[N2] Ausdünnen behält Anfang und Ende jedes Linienzugs; unter der Grenze passiert nichts mehr', () => {
    const s = setup();
    const id = fill(s, TRACK_MAX, (i) => i % 4 === 0);
    s.stats.stop();
    const next = setup(s.db, T0 + HOUR);
    next.feed([member(A, { x: 3500, y: 100 })]);
    next.stats.flush();
    const left = next.db
      .select()
      .from(statsTrack)
      .all()
      .filter((p) => p.memberId === id);
    // in der älteren Hälfte fällt von je vier Punkten einer (der zweite), Anfang und Ende bleiben
    const old = left.filter((p) => p.at >= T0 - DAY && p.at < T0 - DAY + 8000 * 1000);
    expect(old).toHaveLength(6000);
    expect(old.filter((p) => ((p.at - (T0 - DAY)) / 1000) % 4 === 1)).toHaveLength(0);
    expect(old.filter((p) => ((p.at - (T0 - DAY)) / 1000) % 4 === 3)).toHaveLength(2000);
    expect(left.length).toBeLessThanOrEqual(TRACK_MAX);
    // weitere Punkte unter der Grenze lösen kein Ausdünnen aus
    const before = left.length;
    next.feed([member(A, { x: 3600, y: 100 })]);
    next.stats.flush();
    expect(
      next.db
        .select()
        .from(statsTrack)
        .all()
        .filter((p) => p.memberId === id),
    ).toHaveLength(before + 1);
  });

  it('[N2] lässt sich nichts ausdünnen (lauter Linienzüge aus zwei Punkten), fallen die ältesten weg: die Grenze gilt', () => {
    const s = setup();
    const id = fill(s, TRACK_MAX, (i) => i % 2 === 0);
    s.stats.stop();
    const next = setup(s.db, T0 + HOUR);
    next.feed([member(A, { x: 3500, y: 100 })]);
    next.stats.flush();
    const left = next.db
      .select()
      .from(statsTrack)
      .all()
      .filter((p) => p.memberId === id)
      .sort((a, b) => a.at - b.at);
    expect(left).toHaveLength(TRACK_MAX * 0.9);
    expect(left[0]!.brk).toBe(true);
    expect(left.at(-1)).toMatchObject({ x: 3500, y: 100 });
  });
});

describe('RCP-0035 Nacharbeit: zurückgestellte Uhr (N3, N4)', () => {
  it('[N4] läuft dieselbe Stunde zweimal, trägt sie höchstens eine Stunde; `firstAt` folgt dem frühesten Stand', () => {
    const s = setup();
    for (let i = 0; i < 241; i++) s.feed([member(A)]);
    s.time.t = T0;
    for (let i = 0; i < 241; i++) s.feed([member(A)]);
    s.stats.flush();
    const rows = s.db.select().from(statsBuckets).all();
    expect(rows.length).toBeGreaterThan(0);
    for (const b of rows) {
      expect(b.seenMs).toBeLessThanOrEqual(HOUR);
      expect(b.onlineMs).toBeLessThanOrEqual(HOUR);
      expect(b.afkMs).toBeLessThanOrEqual(HOUR);
    }
    s.time.t = T0 + 2 * HOUR;
    const r = s.stats.read({ range: 'today' });
    expect(r.coverage.observedMs).toBeLessThanOrEqual(r.coverage.spanMs!);
    s.time.t = T0 - 2 * HOUR;
    s.feed([member(A)]);
    expect(s.stats.read().wipe).toMatchObject({ firstAt: T0 - 2 * HOUR });
  });

  it('[N3] ein neuer Wipe bei zurückgestellter Uhr räumt sich nicht selbst weg; keine verwaisten Zeilen', () => {
    const s = setup();
    for (let w = 0; w < WIPES_KEEP; w++) {
      s.state.wipe = { key: `${w}:3750:${w}`, wipeAt: s.time.t, mapSize: 3750 };
      s.feed([member(A)]);
      s.feed([member(A)]);
      s.time.t += DAY;
    }
    s.time.t = T0 - 10 * DAY;
    s.state.wipe = { key: 'neu:3750:1', wipeAt: 0, mapSize: 3750 };
    s.feed([member(A)]);
    s.feed([member(A)]);
    s.stats.flush();
    const wipes = s.db.select().from(statsWipes).all();
    expect(wipes).toHaveLength(WIPES_KEEP);
    expect(wipes.map((w) => w.wipe)).toContain('neu:3750:1');
    // der älteste der bisherigen ist gegangen
    expect(wipes.map((w) => w.wipe)).not.toContain('0:3750:0');
    const ids = new Set(wipes.map((w) => w.id));
    const members = s.db.select().from(statsMembers).all();
    expect(members.every((m) => ids.has(m.wipeId))).toBe(true);
    const memberIds = new Set(members.map((m) => m.id));
    expect(
      s.db
        .select()
        .from(statsBuckets)
        .all()
        .every((b) => memberIds.has(b.memberId)),
    ).toBe(true);
    expect(s.of(s.stats.read(), A).onlineMs).toBe(STEP);
  });
});

describe('RCP-0035 Nacharbeit: Fehler und Zustände (N6, N7)', () => {
  it('[N6] ein Fehler mitten im Stand hinterlässt keinen halben Stand; die Erfassung läuft weiter', () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.feed([member(A)]);
    const db = s.db as unknown as { insert: (...args: unknown[]) => unknown };
    const insert = db.insert;
    db.insert = () => {
      db.insert = insert;
      throw new Error('kaputt');
    };
    // B ist neu: sein Eintrag lässt sich nicht anlegen, nachdem A schon gerechnet ist
    s.feed([member(A), member(B)]);
    expect(s.logs.some((l) => l.includes('Team-Stand nicht erfasst: kaputt'))).toBe(true);
    for (let i = 0; i < 3; i++) s.feed([member(A), member(B)]);
    const r = s.stats.read();
    // das noch nicht Geschriebene ist verworfen, danach zählt jeder Abschnitt genau einmal
    expect(s.of(r, A)).toMatchObject({ onlineMs: 2 * STEP, seenMs: 2 * STEP, deaths: 0 });
    expect(s.of(r, B)).toMatchObject({ onlineMs: 2 * STEP, seenMs: 2 * STEP });
    expect(r.coverage.observedMs).toBe(2 * STEP);
  });

  it('[Test] scheitert das Schreiben, läuft die Erfassung weiter und nichts zählt doppelt', () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.feed([member(A, { x: 1000 + i * 20, y: 1000 })]);
    const db = s.db as unknown as { transaction: (...args: unknown[]) => unknown };
    const transaction = db.transaction;
    db.transaction = () => {
      db.transaction = transaction;
      throw new Error('Platte voll');
    };
    s.stats.flush();
    expect(s.logs.some((l) => l.includes('Statistik nicht gespeichert: Platte voll'))).toBe(true);
    for (let i = 3; i < 5; i++) s.feed([member(A, { x: 1000 + i * 20, y: 1000 })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ onlineMs: 2 * STEP, meters: 40 });
    expect(s.db.select().from(statsTrack).all()).toHaveLength(2);
  });

  it('[N7] nach dem Start gilt der jüngste Wipe erst mit dem ersten Team-Stand als bestätigt', () => {
    const s = setup();
    s.feed([member(A)]);
    s.feed([member(A)]);
    expect(s.stats.read()).toMatchObject({ confirmed: true, wipe: { latest: true } });
    s.stats.stop();
    const next = setup(s.db, T0 + 3 * DAY);
    expect(next.stats.read()).toMatchObject({ confirmed: false, recording: false, wipe: { latest: true } });
    next.feed([member(A)]);
    expect(next.stats.read()).toMatchObject({ confirmed: true, recording: true });
    // der Server hat inzwischen gewipt: der neue Wipe ist der bestätigte, der alte ein früherer
    next.state.wipe = { key: 'neu:3750:9', wipeAt: next.time.t, mapSize: 3750 };
    next.feed([member(A)]);
    const r = next.stats.read();
    expect(r).toMatchObject({ confirmed: true, wipe: { latest: true, wipeAt: next.state.wipe.wipeAt } });
    expect(r.wipes.map((w) => w.latest)).toEqual([true, false]);
  });

  it('[Test] Zurücksetzen eines früheren Wipes lässt ausstehende Summen des laufenden stehen', () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.feed([member(A)]);
    s.state.wipe = { key: 'neu:3750:9', wipeAt: s.time.t, mapSize: 3750 };
    for (let i = 0; i < 3; i++) s.feed([member(A)]);
    // zwei Abschnitte des laufenden Wipes sind noch nicht geschrieben
    const old = s.db
      .select()
      .from(statsWipes)
      .all()
      .find((w) => w.wipe === WIPE.key)!;
    expect(s.stats.reset(old.id)).toEqual({ ok: true });
    s.feed([member(A)]);
    const r = s.stats.read();
    expect(r.wipes).toHaveLength(1);
    expect(s.of(r, A).onlineMs).toBe(3 * STEP);
    expect(s.stats.tracks(CTX, { paths: true, heat: true })).toEqual({ members: [], tracks: [], heat: [] });
  });
});

describe('RCP-0035 Nacharbeit: Zeitrechnung an Grenzen', () => {
  it('[Test] AFK-Schwelle über die Stundengrenze: im Teilzeitraum nie mehr AFK als Online-Zeit', () => {
    const s = setup(undefined, T0 + HOUR - 2 * 60_000);
    // 12:58 bis 13:03 stehen: die Schwelle fällt um 13:01
    for (let i = 0; i < 21; i++) s.feed([member(A)]);
    expect(s.of(s.stats.read(), A)).toMatchObject({ onlineMs: 300_000, afkMs: 300_000 });
    // Zeitraum ab 13:00: die drei Minuten vor der Schwelle stehen in der Stunde ab 13:00, begrenzt auf die Online-Zeit
    s.time.t = T0 + HOUR + DAY - 60_000;
    const day = s.stats.read({ range: 'day' });
    expect(day.from).toBe(T0 + HOUR);
    expect(s.of(day, A)).toMatchObject({ onlineMs: 195_000, afkMs: 195_000 });
  });

  it('[Test] Abdeckung kurz nach Mitternacht: „heute“ zählt nur, was seit Mitternacht erfasst wurde', () => {
    const midnight = new Date(2026, 11, 11).getTime();
    const s = setup(undefined, midnight - 10 * 60_000);
    for (let i = 0; i < 49; i++) s.feed([member(A)]);
    expect(s.time.t).toBe(midnight + 135_000);
    const today = s.stats.read({ range: 'today' });
    expect(today.from).toBe(midnight);
    expect(today.coverage).toEqual({ observedMs: 135_000, spanMs: 135_000 });
    expect(s.of(today, A).onlineMs).toBe(135_000);
    expect(today.chart.starts).toEqual([midnight]);
    expect(s.of(s.stats.read(), A).onlineMs).toBe(12 * 60_000);
  });

  it('[Test] zwei Stände mit 0 bis 1 s Abstand (Abfrage und Broadcast): Zeit genau, kein neuer Linienzug', () => {
    const s = setup();
    s.feed([member(A, { x: 1000, y: 1000 })], 1000);
    s.feed([member(A, { x: 1005, y: 1000 })], 0);
    s.feed([member(A, { x: 1005, y: 1000 })], STEP);
    s.feed([member(A, { x: 1025, y: 1000 })], 1000);
    // 150 m in einer Sekunde ist ein Sprung
    s.feed([member(A, { x: 1175, y: 1000 })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ onlineMs: 1000 + STEP + 1000, meters: 25 });
    expect(
      s.db
        .select()
        .from(statsTrack)
        .all()
        .map((p) => [p.x, p.brk]),
    ).toEqual([
      [1000, true],
      [1025, false],
      [1175, true],
    ]);
  });
});

describe('RCP-0035 Nacharbeit: Verdrahtung', () => {
  it('[Test] `overview.currentInfo`: nur mit der Serverinfo der bestehenden Verbindung und nur für diesen Server', async () => {
    const state = { connectionId: 1, wipeTime: 1000 };
    const servers = {
      active: () => ({ relayId: 'relay-1', name: 'Server Eins' }),
      connected: () => true,
      connectionId: () => state.connectionId,
      reason: () => '',
      async request(body: Record<string, unknown>) {
        if ('getInfo' in body) return { info: { mapSize: 3750, seed: 42, wipeTime: state.wipeTime } };
        if ('getTeamInfo' in body) return { teamInfo: { members: [] } };
        return { time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 7, sunset: 20, time: 12 } };
      },
    } as unknown as ServerLink;
    const time = { t: T0 };
    const seen: (number | undefined)[] = [];
    const overview = createOverview({
      db: openDb(':memory:'),
      servers,
      now: () => time.t,
      log: () => {},
      // beim Team-Stand ist die Serverinfo dieser Verbindung schon da
      onTeam: (relayId) => void seen.push(overview.currentInfo(relayId)?.wipeAt),
    });
    expect(overview.currentInfo('relay-1')).toBeUndefined();
    await overview.read();
    expect(overview.currentInfo('relay-1')).toMatchObject({ mapSize: 3750, wipeAt: 1_000_000 });
    expect(overview.currentInfo('relay-2')).toBeUndefined();
    // neue Verbindung nach einem Wipe: die alte Serverinfo gilt nicht mehr, bis die neue gelesen ist
    state.connectionId = 2;
    state.wipeTime = 2000;
    expect(overview.currentInfo('relay-1')).toBeUndefined();
    time.t += 20_000;
    await overview.read();
    expect(overview.currentInfo('relay-1')).toMatchObject({ wipeAt: 2_000_000 });
    expect(seen).toEqual([1_000_000, 2_000_000]);
  });

  it('[Test] `core.stop()` schreibt Ausstehendes; spätere Stände werden ignoriert', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const db = openDb(':memory:');
      const core = createDesktopCore({ db, ...fake, log: () => {}, onChange: () => {} });
      await core.link(async () => `${fake.returnUrl}#code=probe-code-0123456789-abcdef`);
      const t0 = Date.now();
      while (!core.state().connection.connected || !(await core.overview()).team) {
        if (Date.now() - t0 > 3_000) throw new Error('Probe nicht verbunden');
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 20));
      // ein zweiter Stand per Broadcast: ein kurzer Abschnitt steht aus
      expect(fake.probe.team()).toBe(true);
      expect(db.select().from(statsBuckets).all()).toEqual([]);
      await core.stop();
      const rows = db.select().from(statsBuckets).all();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((b) => b.seenMs > 0 && b.seenMs < 3_000)).toBe(true);
      const members = db.select().from(statsMembers).all();
      core.stats.sample('probe-relay-1', WIPE, [member(A)], Date.now());
      core.stats.team('probe-relay-1', [member(A)]);
      expect(db.select().from(statsMembers).all()).toEqual(members);
      expect(db.select().from(statsBuckets).all()).toEqual(rows);
    } finally {
      fake.stop();
    }
  });
});
