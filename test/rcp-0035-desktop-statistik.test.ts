// RCP-0035: Session-Statistik der Desktop-App (Erfassung aus Team-Ständen, Wege, Todesorte, Zeiträume).
import { describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { createFakePorts, FAKE_STEAM_ID } from '../apps/desktop/src/main/fake.js';
import { DEFAULT_LAYERS } from '../apps/desktop/src/main/map.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import {
  AFK_AFTER_MS,
  cleanPathOptions,
  createStats,
  DEATHS_MAX,
  FLUSH_MS,
  GAP_MS,
  HEAT_CELL_M,
  SHOW_POINTS_MAX,
  TRACK_MAX,
  TRACK_STEP_M,
  WIPES_KEEP,
  type WipeInfo,
} from '../apps/desktop/src/main/stats.js';
import { CHANNELS, MAP_LAYERS, type StatsState, type TeamMemberSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { statsBuckets, statsDeaths, statsMembers, statsTrack, statsWipes } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';

// Mittag Ortszeit: „heute“ beginnt zwölf Stunden davor
const T0 = new Date(2026, 11, 10, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEP = 15_000;
const WIPE: WipeInfo = { key: '42:3750:1000', wipeAt: T0 - 5 * DAY, mapSize: 3750 };
const A = '76561190000000011';
const B = '76561190000000012';
const C = '76561190000000013';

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

function setup(db = openDb(':memory:')) {
  const time = { t: T0 };
  const state = {
    active: { relayId: 'relay-1', name: 'Server Eins' } as { relayId: string; name: string } | undefined,
    connected: true,
    wipe: WIPE as WipeInfo | undefined,
  };
  const logs: string[] = [];
  let changes = 0;
  const servers = {
    active: () => state.active,
    connected: () => state.connected,
    connectionId: () => (state.connected ? 1 : undefined),
    reason: () => 'Server nicht erreichbar',
    // die Statistik fragt nie selbst
    request: () => Promise.reject(new Error('keine Abfrage erwartet')),
  } as unknown as ServerLink;
  const stats = createStats({
    db,
    servers,
    now: () => time.t,
    log: (_area, text) => void logs.push(text),
    wipe: () => state.wipe,
    self: () => A,
    store: createStore(db),
    onChange: () => void changes++,
  });
  /** Ein Team-Stand jetzt, danach läuft die Uhr einen Takt weiter */
  const feed = (team: TeamMemberSummary[], step = STEP) => {
    stats.team('relay-1', team);
    time.t += step;
  };
  const of = (s: StatsState, steamId: string) => s.members.find((m) => m.steamId === steamId)!;
  return { stats, db, time, state, logs, feed, of, changes: () => changes };
}

describe('RCP-0035 Erfassung: Online-Zeit und Lücken', () => {
  it('[AK Online-Zeit] zusammenhängende Stände zählen, Lücken (App aus, Ruhezustand) nicht', () => {
    const s = setup();
    for (let i = 0; i < 5; i++) s.feed([member(A), member(B, { online: false, x: null, y: null })]);
    // 10 min ohne Stand
    s.time.t += 10 * 60_000;
    for (let i = 0; i < 3; i++) s.feed([member(A), member(B, { online: false, x: null, y: null })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ onlineMs: 6 * STEP, seenMs: 6 * STEP, self: true });
    // offline: erfasst, aber nicht online
    expect(s.of(r, B)).toMatchObject({ onlineMs: 0, seenMs: 6 * STEP, self: false });
    expect(r.coverage.observedMs).toBe(6 * STEP);
    // Abdeckung: erfasste Zeit gegen die Zeit seit dem Wipe
    expect(r.coverage.spanMs).toBe(s.time.t - WIPE.wipeAt);
    expect(r.wipe).toMatchObject({ wipeAt: WIPE.wipeAt, firstAt: T0, latest: true });
  });

  it('[AK Lücken] der Abstand an der Grenze zählt noch, knapp darüber nicht; eine zurückgestellte Uhr zählt nichts', () => {
    const s = setup();
    s.feed([member(A)], GAP_MS);
    s.feed([member(A)], GAP_MS + 1);
    s.feed([member(A)], 0);
    expect(s.of(s.stats.read(), A).onlineMs).toBe(GAP_MS);
    s.time.t -= HOUR;
    s.feed([member(A)]);
    s.feed([member(A)]);
    expect(s.of(s.stats.read(), A).onlineMs).toBe(GAP_MS + STEP);
  });

  it('[AK Online-Zeit] online gilt für den Abschnitt nach einem Stand: wer offline geht, zählt bis dahin', () => {
    const s = setup();
    s.feed([member(A)]);
    s.feed([member(A)]);
    s.feed([member(A, { online: false })]);
    s.feed([member(A, { online: false })]);
    s.feed([member(A)]);
    s.feed([member(A)]);
    expect(s.of(s.stats.read(), A)).toMatchObject({ onlineMs: 3 * STEP, seenMs: 5 * STEP });
  });

  it('[AK ohne Wipe] ohne bekannte Serverinfo wird nichts erfasst; ohne aktiven Server ist die Ansicht leer', () => {
    const s = setup();
    s.state.wipe = undefined;
    s.feed([member(A)]);
    s.feed([member(A)]);
    expect(s.stats.read()).toMatchObject({ wipe: null, members: [], recording: false, server: 'Server Eins' });
    s.state.active = undefined;
    expect(s.stats.read()).toMatchObject({ server: null, relayId: null, wipes: [] });
  });

  it('[AK Schreiblast] Summen werden gebündelt geschrieben: erst nach einer Minute, beim Lesen und beim Beenden', () => {
    const s = setup();
    const rows = () => s.db.select().from(statsBuckets).all().length;
    for (let i = 0; i < 3; i++) s.feed([member(A), member(B)]);
    expect(rows()).toBe(0);
    s.feed([member(A), member(B)]);
    // der fünfte Stand liegt eine Minute nach dem Start: ein Schreibvorgang für alles
    s.feed([member(A), member(B)]);
    expect(rows()).toBe(3);
    expect(
      s.db
        .select()
        .from(statsBuckets)
        .all()
        .map((b) => b.seenMs),
    ).toEqual([4 * STEP, 4 * STEP, 4 * STEP]);
    s.feed([member(A), member(B)]);
    expect(s.db.select().from(statsBuckets).all()[0]!.seenMs).toBe(4 * STEP);
    s.stats.stop();
    expect(s.db.select().from(statsBuckets).all()[0]!.seenMs).toBe(5 * STEP);
    expect(FLUSH_MS).toBe(60_000);
    // nach dem Beenden wird nichts mehr erfasst
    s.feed([member(A)]);
    expect(s.db.select().from(statsBuckets).all()[0]!.seenMs).toBe(5 * STEP);
  });
});

describe('RCP-0035 Erfassung: Strecke und Zeit ohne Bewegung', () => {
  it('[AK Strecke] Meter aus aufeinanderfolgenden Positionen; Zittern, Sprünge, unbekannte Position und Lücken zählen nicht', () => {
    const s = setup();
    s.feed([member(A, { x: 1000, y: 1000 })]);
    s.feed([member(A, { x: 1030, y: 1040 })]); // 50 m
    s.feed([member(A, { x: 1030.2, y: 1040.2 })]); // Zittern
    s.feed([member(A, { x: 1130, y: 1040 })]); // rund 100 m
    s.feed([member(A, { x: 3000, y: 3000 })]); // Sprung
    s.feed([member(A, { x: 3000, y: 3060 })]); // 60 m
    s.feed([member(A, { x: null, y: null })]); // Rust+ meldet 0/0
    s.feed([member(A, { x: 3000, y: 3100 })]);
    s.time.t += 5 * 60_000;
    s.feed([member(A, { x: 3000, y: 3300 })]); // nach der Lücke
    s.feed([member(A, { x: 3000, y: 3320 })]); // 20 m
    expect(s.of(s.stats.read(), A).meters).toBe(230);
  });

  it('[AK Strecke] schnelle Fahrt zählt (600 m in 15 s), Tod und Respawn dazwischen nicht, offline nicht', () => {
    const s = setup();
    s.feed([member(A, { x: 500, y: 500 }), member(B, { x: 100, y: 100 })]);
    s.feed([member(A, { x: 1100, y: 500 }), member(B, { x: 100, y: 100, online: false })]);
    // Tod: die Leiche liegt 30 m weiter; Respawn am Schlafsack 400 m entfernt
    s.feed([
      member(A, { x: 1130, y: 500, alive: false, deathAt: s.time.t }),
      member(B, { x: 160, y: 100, online: false }),
    ]);
    s.feed([
      member(A, { x: 1500, y: 500, spawnAt: s.time.t, deathAt: s.time.t - STEP }),
      member(B, { x: 160, y: 100 }),
    ]);
    s.feed([
      member(A, { x: 1510, y: 500, spawnAt: s.time.t - STEP, deathAt: s.time.t - 2 * STEP }),
      member(B, { x: 170, y: 100 }),
    ]);
    const r = s.stats.read();
    expect(s.of(r, A).meters).toBe(610);
    expect(s.of(r, B).meters).toBe(10);
  });

  it('[AK AFK] online, am Leben und länger als 3 min höchstens 3 m bewegt: die ganze Standzeit zählt', () => {
    const s = setup();
    const still = (n: number, over: Partial<TeamMemberSummary> = {}) => {
      for (let i = 0; i < n; i++) s.feed([member(A, { x: 2000 + (i % 2), y: 2000, ...over })]);
    };
    // 2 min 45 s stehen: noch kein AFK
    still(12);
    expect(s.of(s.stats.read(), A).afkMs).toBe(0);
    // ab 3 min zählt die Standzeit von Anfang an
    still(1);
    expect(AFK_AFTER_MS).toBe(180_000);
    expect(s.of(s.stats.read(), A).afkMs).toBe(180_000);
    still(4);
    expect(s.of(s.stats.read(), A).afkMs).toBe(240_000);
    // Bewegung beendet es; danach beginnt die Schwelle neu
    s.feed([member(A, { x: 2050, y: 2000 })]);
    for (let i = 0; i < 6; i++) s.feed([member(A, { x: 2050, y: 2000 })]);
    const r = s.stats.read();
    expect(s.of(r, A).afkMs).toBe(240_000);
    expect(s.of(r, A).afkMs).toBeLessThanOrEqual(s.of(r, A).onlineMs);
  });

  it('[AK AFK] tot, offline, ohne Position oder über eine Lücke hinweg zählt nicht', () => {
    const s = setup();
    for (let i = 0; i < 20; i++) {
      s.feed([member(A, { alive: false }), member(B, { online: false }), member(C, { x: null, y: null })]);
    }
    let r = s.stats.read();
    expect(r.members.map((m) => m.afkMs)).toEqual([0, 0, 0]);
    // zwei Minuten stehen, zehn Minuten Lücke, zwei Minuten stehen: nie drei am Stück
    const t = setup();
    for (let i = 0; i < 9; i++) t.feed([member(A)]);
    t.time.t += 10 * 60_000;
    for (let i = 0; i < 9; i++) t.feed([member(A)]);
    r = t.stats.read();
    expect(t.of(r, A).afkMs).toBe(0);
  });
});

describe('RCP-0035 Erfassung: Tode und Überlebenszeit', () => {
  it('[AK Tode] lebendig → tot im Anschluss: ein Tod mit Ort und Dauer des Lebens; der erste Stand zählt nicht', () => {
    const s = setup();
    const spawnAt = T0 - 2 * HOUR;
    // B ist beim ersten Stand schon tot: kein Tod
    s.feed([member(A, { spawnAt }), member(B, { alive: false, deathAt: T0 - 60_000 })]);
    s.feed([member(A, { spawnAt }), member(B, { alive: false, deathAt: T0 - 60_000 })]);
    const deathAt = s.time.t - 5_000;
    s.feed([
      member(A, { spawnAt, alive: false, deathAt, x: 1234, y: 2345 }),
      member(B, { alive: false, deathAt: T0 - 60_000 }),
    ]);
    // derselbe Tod in weiteren Ständen zählt nicht noch einmal
    s.feed([member(A, { spawnAt, alive: false, deathAt, x: 1234, y: 2345 })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({
      deaths: 1,
      lifeNow: null,
      lifeLongest: deathAt - spawnAt,
      lifeAvg: deathAt - spawnAt,
    });
    expect(s.of(r, B)).toMatchObject({ deaths: 0 });
    expect(r.deaths).toEqual([
      {
        id: expect.any(Number),
        at: deathAt,
        name: 'Spieler 11',
        grid: expect.stringMatching(/^[A-Z]+\d+$/),
        lifeMs: deathAt - spawnAt,
      },
    ]);
    expect(s.stats.mapDeaths('relay-1', WIPE.key, 3750)).toMatchObject([
      { name: 'Spieler 11', x: 1234, y: 2345, at: deathAt },
    ]);
    // ein Tod meldet sich sofort (Karte) und steht gleich in der Datenbank
    expect(s.changes()).toBe(1);
    expect(s.db.select().from(statsDeaths).all()).toHaveLength(1);
  });

  it('[AK Tode] Tod und Respawn zwischen zwei Ständen: Ort ist die Position davor, das Leben reicht vom alten Spawn', () => {
    const s = setup();
    const spawnAt = T0 - HOUR;
    s.feed([member(A, { spawnAt, x: 700, y: 800 })]);
    const deathAt = s.time.t - 10_000;
    s.feed([member(A, { spawnAt: s.time.t - 2_000, deathAt, x: 2500, y: 2500 })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ deaths: 1, lifeAvg: deathAt - spawnAt, meters: 0 });
    expect(s.stats.mapDeaths('relay-1', WIPE.key, 3750)).toMatchObject([{ x: 700, y: 800 }]);
    // das laufende Leben seit dem neuen Spawn
    expect(s.of(r, A).lifeNow).toBe(s.time.t - (s.time.t - STEP - 2_000));
  });

  it('[AK Tode] ein Tod während einer Lücke oder eines Neustarts zählt über `deathTime`, aber nur einmal', () => {
    const db = openDb(':memory:');
    const s = setup(db);
    s.feed([member(A, { deathAt: T0 - DAY })]);
    s.feed([member(A, { deathAt: T0 - DAY })]);
    s.stats.stop();
    // Neustart eine Stunde später: inzwischen gestorben und respawnt (Ort und Dauer unbekannt)
    const next = setup(db);
    next.time.t = T0 + HOUR;
    const deathAt = T0 + 30 * 60_000;
    next.feed([member(A, { deathAt, spawnAt: deathAt + 20_000 })]);
    next.feed([member(A, { deathAt, spawnAt: deathAt + 20_000 })]);
    let r = next.stats.read();
    expect(next.of(r, A)).toMatchObject({ deaths: 1, lifeAvg: null });
    expect(r.deaths).toMatchObject([{ at: deathAt, grid: null, lifeMs: null }]);
    expect(next.stats.mapDeaths('relay-1', WIPE.key, 3750)).toEqual([]);
    // noch ein Neustart; diesmal liegt das Mitglied noch tot da: Ort und Dauer sind bekannt
    next.stats.stop();
    const third = setup(db);
    third.time.t = T0 + 3 * HOUR;
    const second = T0 + 2 * HOUR;
    third.feed([member(A, { alive: false, deathAt: second, spawnAt: deathAt + 20_000, x: 900, y: 900 })]);
    third.feed([member(A, { alive: false, deathAt: second, spawnAt: deathAt + 20_000, x: 900, y: 900 })]);
    r = third.stats.read();
    expect(third.of(r, A)).toMatchObject({ deaths: 2, lifeLongest: second - deathAt - 20_000 });
    expect(third.stats.mapDeaths('relay-1', WIPE.key, 3750)).toMatchObject([{ x: 900, y: 900 }]);
  });

  it('[AK Tode] ohne `deathTime` (0) zählt der Wechsel lebendig → tot; über eine Lücke hinweg dann nicht', () => {
    const s = setup();
    s.feed([member(A, { spawnAt: 0 })]);
    s.feed([member(A, { spawnAt: 0, alive: false })]);
    s.feed([member(A, { spawnAt: 0 })]);
    s.time.t += HOUR;
    s.feed([member(A, { spawnAt: 0, alive: false })]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ deaths: 1, lifeNow: null, lifeLongest: null, lifeAvg: null });
  });

  it('[AK Überlebenszeit] laufendes Leben aus `spawnTime`, längstes und mittleres aus beendeten Leben', () => {
    const s = setup();
    let spawnAt = T0 - 3 * HOUR;
    let deathAt = 0;
    s.feed([member(A, { spawnAt })]);
    const die = (after: number) => {
      s.time.t += after;
      // im Anschluss an den vorigen Stand bleiben: Stände im Takt bis dahin
      deathAt = s.time.t;
      s.feed([member(A, { spawnAt, deathAt, alive: false })]);
      const life = deathAt - spawnAt;
      spawnAt = s.time.t;
      s.feed([member(A, { spawnAt, deathAt })]);
      return life;
    };
    const first = die(STEP);
    const second = die(STEP);
    const r = s.stats.read();
    expect(first).toBeGreaterThan(3 * HOUR);
    expect(second).toBe(2 * STEP);
    expect(s.of(r, A)).toMatchObject({
      deaths: 2,
      lifeNow: s.time.t - spawnAt,
      lifeLongest: first,
      lifeAvg: Math.round((first + second) / 2),
    });
    // ohne frischen Stand (Verbindung weg) gibt es kein laufendes Leben
    s.time.t += 10 * 60_000;
    expect(s.stats.read()).toMatchObject({ recording: false });
    expect(s.of(s.stats.read(), A).lifeNow).toBeNull();
  });

  it('[AK Obergrenze] höchstens DEATHS_MAX Tode je Wipe, die ältesten fallen weg', () => {
    const s = setup();
    s.feed([member(A)]);
    s.stats.flush();
    const id = s.db
      .select()
      .from(statsMembers)
      .all()
      .find((m) => m.steamId === A)!.id;
    const rows = Array.from({ length: DEATHS_MAX }, (_, i) => ({ memberId: id, at: T0 - DAY + i, x: 1, y: 1 }));
    for (let i = 0; i < rows.length; i += 500)
      s.db
        .insert(statsDeaths)
        .values(rows.slice(i, i + 500))
        .run();
    s.feed([member(A, { alive: false, deathAt: s.time.t })]);
    const all = s.db.select().from(statsDeaths).all();
    expect(all).toHaveLength(DEATHS_MAX);
    expect(Math.min(...all.map((d) => d.at))).toBe(T0 - DAY + 1);
  });
});

describe('RCP-0035 Mitglieder, Server und Wipes', () => {
  it('[AK Mitglieder] Beitritt, Austritt und Namenswechsel: Schlüssel ist die SteamID, Farben bleiben', () => {
    const s = setup();
    s.feed([member(A), member(B)]);
    s.feed([member(A), member(B)]);
    // B verlässt das Team, C kommt dazu, A heißt anders
    s.feed([member(A, { name: 'Neuer Name' }), member(C)]);
    s.feed([member(A, { name: 'Neuer Name' }), member(C)]);
    // B kommt zurück: die Zeit dazwischen zählt für B nicht
    s.feed([member(A, { name: 'Neuer Name' }), member(C), member(B)]);
    s.feed([member(A, { name: 'Neuer Name' }), member(C), member(B)]);
    const r = s.stats.read();
    expect(s.of(r, A)).toMatchObject({ name: 'Neuer Name', onlineMs: 5 * STEP, color: 0, online: true });
    expect(s.of(r, B)).toMatchObject({ onlineMs: 2 * STEP, color: 1 });
    expect(s.of(r, C)).toMatchObject({ onlineMs: 3 * STEP, color: 2 });
    expect(
      s.db
        .select()
        .from(statsMembers)
        .all()
        .filter((m) => m.steamId !== ''),
    ).toHaveLength(3);
    // unbrauchbare SteamIDs werden übergangen
    s.feed([member(A), member('0'), member(''), member('abc')]);
    expect(s.stats.read().members).toHaveLength(3);
    // wer nicht mehr im Team steht, hat keinen Live-Stand
    expect(s.of(s.stats.read(), C).online).toBeNull();
  });

  it('[AK Wipe] ein neuer Wipe beginnt eine neue Zählung; der frühere bleibt wählbar', () => {
    const s = setup();
    for (let i = 0; i < 4; i++) s.feed([member(A, { x: 1000 + i * 20, y: 1000 })]);
    s.state.wipe = { key: '43:4000:2000', wipeAt: s.time.t, mapSize: 4000 };
    for (let i = 0; i < 3; i++) s.feed([member(A, { x: 3000, y: 3000 })]);
    const r = s.stats.read();
    expect(r.wipes).toHaveLength(2);
    expect(r.wipe).toMatchObject({ latest: true, wipeAt: s.state.wipe.wipeAt });
    // der Sprung auf die neue Karte zählt nicht als Strecke, die alte Zeit nicht mit
    expect(s.of(r, A)).toMatchObject({ onlineMs: 2 * STEP, meters: 0 });
    const old = s.stats.read({ wipeId: r.wipes[1]!.id, range: 'today' });
    expect(old.wipe).toMatchObject({ latest: false, wipeAt: WIPE.wipeAt });
    // frühere Wipes nur als Ganzes, ohne bekannte Länge
    expect(old).toMatchObject({ range: 'wipe', from: null, coverage: { observedMs: 3 * STEP, spanMs: null } });
    expect(old.members[0]).toMatchObject({ onlineMs: 3 * STEP, meters: 60, lifeNow: null, online: null });
    // Wege und Todesorte gehören zum Wipe der Karte
    expect(s.stats.tracks({ relayId: 'relay-1', wipe: WIPE.key }, { paths: true, heat: true }).tracks).toHaveLength(1);
    expect(s.stats.tracks({ relayId: 'relay-1', wipe: 'fremd' }, { paths: true, heat: true }).members).toEqual([]);
  });

  it('[AK Serverwechsel] ein anderer Server zählt getrennt; die Ansicht zeigt nur den aktiven', () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.feed([member(A)]);
    s.state.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.stats.team('relay-2', [member(A)]);
    s.time.t += STEP;
    s.stats.team('relay-2', [member(A)]);
    let r = s.stats.read();
    expect(r).toMatchObject({ server: 'Server Zwei', relayId: 'relay-2' });
    expect(r.wipes).toHaveLength(1);
    expect(s.of(r, A).onlineMs).toBe(STEP);
    s.state.active = { relayId: 'relay-1', name: 'Server Eins' };
    r = s.stats.read();
    expect(s.of(r, A).onlineMs).toBe(2 * STEP);
    // der aktive Server ist nicht der, dessen Stand zuletzt kam: keine laufende Erfassung
    expect(r.recording).toBe(false);
    expect(s.db.select().from(statsWipes).all()).toHaveLength(2);
  });

  it('[AK Datenmenge] je Server bleiben höchstens WIPES_KEEP Wipes gespeichert', () => {
    const s = setup();
    for (let w = 0; w < WIPES_KEEP + 2; w++) {
      s.state.wipe = { key: `${w}:3750:${w}`, wipeAt: s.time.t, mapSize: 3750 };
      s.feed([member(A, { x: 1000, y: 1000 })]);
      s.feed([member(A, { x: 1100, y: 1000 })]);
      s.time.t += DAY;
    }
    s.stats.flush();
    const wipes = s.db.select().from(statsWipes).all();
    expect(wipes.map((w) => w.wipe)).toEqual(Array.from({ length: WIPES_KEEP }, (_, i) => `${i + 2}:3750:${i + 2}`));
    // mit dem Wipe gehen seine Mitglieder, Summen und Wege
    expect(s.db.select().from(statsMembers).all()).toHaveLength(WIPES_KEEP * 2);
    expect(s.db.select().from(statsTrack).all()).toHaveLength(WIPES_KEEP * 2);
    expect(s.db.select().from(statsBuckets).all()).toHaveLength(WIPES_KEEP * 2);
  });

  it('[AK Zurücksetzen] löscht Summen, Wege und Tode dieses Wipes; die Zählung beginnt mit dem nächsten Stand neu', () => {
    const s = setup();
    for (let i = 0; i < 4; i++) s.feed([member(A, { x: 1000 + i * 30, y: 1000 })]);
    s.feed([member(A, { alive: false, deathAt: s.time.t, x: 1090, y: 1000 })]);
    const before = s.stats.read();
    expect(before.members).toHaveLength(1);
    expect(s.stats.reset(9999)).toMatchObject({ ok: false });
    expect(s.stats.reset(before.wipe!.id)).toEqual({ ok: true });
    for (const t of [statsWipes, statsMembers, statsBuckets, statsTrack, statsDeaths]) {
      expect(s.db.select().from(t).all()).toEqual([]);
    }
    expect(s.stats.read()).toMatchObject({ wipe: null, members: [] });
    s.feed([member(A)]);
    s.feed([member(A)]);
    const after = s.stats.read();
    expect(after.wipe!.firstAt).toBe(s.time.t - 2 * STEP);
    expect(s.of(after, A)).toMatchObject({ onlineMs: STEP, deaths: 0, meters: 0 });
    // nur Wipes des aktiven Servers
    s.state.active = { relayId: 'relay-2', name: 'Server Zwei' };
    expect(s.stats.reset(after.wipe!.id)).toMatchObject({ ok: false });
  });
});

describe('RCP-0035 Wegpunkte', () => {
  const walk = (s: ReturnType<typeof setup>, from: number, steps: number, stepM: number, over = {}) => {
    for (let i = 0; i < steps; i++) s.feed([member(A, { x: from + i * stepM, y: 500, ...over })]);
  };
  const track = (s: ReturnType<typeof setup>) => {
    s.stats.flush();
    return s.db.select().from(statsTrack).all();
  };

  it('[AK Wegpunkte] ein Punkt erst ab 15 m Bewegung, höchstens einer je Stand, ganze Meter', () => {
    const s = setup();
    walk(s, 1000.4, 10, 4);
    // 36 m in 4-m-Schritten: Start, nach 16 m, nach 32 m
    expect(track(s).map((p) => [p.x, p.y, p.brk])).toEqual([
      [1000, 500, true],
      [1016, 500, false],
      [1032, 500, false],
    ]);
    expect(TRACK_STEP_M).toBe(15);
    // offline, tot und ohne Position entsteht kein Punkt
    s.feed([member(A, { x: 1500, y: 500, online: false })]);
    s.feed([member(A, { x: null, y: null })]);
    expect(track(s)).toHaveLength(3);
  });

  it('[AK Wegpunkte] Lücke, Sprung, Tod und Respawn beginnen einen neuen Linienzug', () => {
    const s = setup();
    walk(s, 1000, 3, 20);
    // Lücke mit Ortswechsel
    s.time.t += HOUR;
    walk(s, 2000, 2, 20);
    // Sprung ohne Lücke
    walk(s, 3500, 2, 20);
    // Tod und Respawn woanders
    s.feed([member(A, { x: 3530, y: 500, alive: false, deathAt: s.time.t })]);
    s.feed([member(A, { x: 600, y: 500, spawnAt: s.time.t, deathAt: s.time.t - STEP })]);
    s.feed([member(A, { x: 620, y: 500, spawnAt: s.time.t - STEP, deathAt: s.time.t - 2 * STEP })]);
    expect(track(s).map((p) => [p.x, p.brk])).toEqual([
      [1000, true],
      [1020, false],
      [1040, false],
      [2000, true],
      [2020, false],
      [3500, true],
      [3520, false],
      [600, true],
      [620, false],
    ]);
    const shown = s.stats.tracks({ relayId: 'relay-1', wipe: WIPE.key }, { paths: true, heat: false });
    expect(shown.tracks[0]!.segments).toEqual([
      [1000, 500, 1020, 500, 1040, 500],
      [2000, 500, 2020, 500],
      [3500, 500, 3520, 500],
      [600, 500, 620, 500],
    ]);
  });

  it('[AK Wegpunkte] nach Lücke oder Neustart am selben Ort geht der Linienzug weiter', () => {
    const db = openDb(':memory:');
    const s = setup(db);
    walk(s, 1000, 3, 20);
    s.time.t += HOUR;
    s.feed([member(A, { x: 1045, y: 500 })]);
    s.feed([member(A, { x: 1065, y: 500 })]);
    s.stats.stop();
    const next = setup(db);
    next.time.t = T0 + 3 * HOUR;
    next.feed([member(A, { x: 1070, y: 500 })]);
    next.feed([member(A, { x: 1090, y: 500 })]);
    expect(track(next).map((p) => [p.x, p.brk])).toEqual([
      [1000, true],
      [1020, false],
      [1040, false],
      [1065, false],
      [1090, false],
    ]);
  });

  it('[AK Obergrenze] über TRACK_MAX Punkten je Mitglied wird die ältere Hälfte ausgedünnt', () => {
    const s = setup();
    s.feed([member(A, { x: 100, y: 100 })]);
    s.stats.flush();
    const id = s.db
      .select()
      .from(statsMembers)
      .all()
      .find((m) => m.steamId === A)!.id;
    const rows = Array.from({ length: TRACK_MAX }, (_, i) => ({
      memberId: id,
      at: T0 - DAY + i * 1000,
      x: i % 3000,
      y: 7,
      brk: i % 1000 === 1,
    }));
    for (let i = 0; i < rows.length; i += 500)
      s.db
        .insert(statsTrack)
        .values(rows.slice(i, i + 500))
        .run();
    // neuer Lauf: zählt die vorhandenen Punkte, der nächste Punkt überschreitet die Grenze
    s.stats.stop();
    const next = setup(s.db);
    next.time.t = T0 + HOUR;
    next.feed([member(A, { x: 3500, y: 100 })]);
    next.stats.flush();
    const left = next.db.select().from(statsTrack).all();
    // die ältere Hälfte (10 001 Punkte) verliert jeden zweiten, Anfänge von Linienzügen bleiben
    expect(left.length).toBeLessThan(TRACK_MAX * 0.76);
    expect(left.length).toBeGreaterThan(TRACK_MAX * 0.74);
    expect(left.filter((p) => p.brk).length).toBe(22);
    // die jüngere Hälfte ist vollständig
    expect(left.filter((p) => p.at >= T0 - DAY + (TRACK_MAX / 2 + 1) * 1000 && p.at < T0).length).toBe(
      TRACK_MAX / 2 - 1,
    );
  });

  it('[AK Anzeige] Zeitraum, ausgeblendete Mitglieder und Ausdünnen für die Karte', () => {
    const s = setup();
    // drei Stunden gehen: 720 Stände, je 20 m hin und her
    for (let i = 0; i < 720; i++) {
      s.feed([
        member(A, { x: 1000 + (i % 100) * 20, y: 500 + Math.floor(i / 100) * 20 }),
        member(B, { x: 2000, y: 2000 + (i % 50) * 16 }),
        member(C, { online: false }),
      ]);
    }
    const ctx = { relayId: 'relay-1', wipe: WIPE.key };
    expect(s.stats.pathOptions()).toEqual({ hours: 0, hidden: [] });
    let t = s.stats.tracks(ctx, { paths: true, heat: false });
    // nur wer Wegpunkte hat; Farben wie in der Statistik
    expect(t.members).toEqual([
      { steamId: A, name: 'Spieler 11', color: 0 },
      { steamId: B, name: 'Spieler 12', color: 1 },
    ]);
    const count = (i: number) => t.tracks[i]!.segments.reduce((n, seg) => n + seg.length / 2, 0);
    expect(count(0)).toBeGreaterThan(700);
    // letzte Stunde: 240 Stände
    expect(s.stats.setPathOptions({ hours: 1, hidden: [B, 'x', B] })).toEqual({ hours: 1, hidden: [B] });
    t = s.stats.tracks(ctx, { paths: true, heat: false });
    expect(t.tracks.map((tr) => tr.steamId)).toEqual([A]);
    expect(t.members).toHaveLength(2);
    expect(count(0)).toBeGreaterThan(230);
    expect(count(0)).toBeLessThanOrEqual(241);
    // nicht angefragt: nichts gelesen
    expect(s.stats.tracks(ctx, { paths: false, heat: false })).toEqual({ members: [], tracks: [], heat: [] });
    // unbrauchbare Angaben ändern nichts
    expect(s.stats.setPathOptions({ hours: 5, hidden: 'alle' })).toEqual({ hours: 1, hidden: [B] });
    expect(cleanPathOptions(null)).toEqual({});
    // gemerkt über einen Neustart
    expect(setup(s.db).stats.pathOptions()).toEqual({ hours: 1, hidden: [B] });

    // viele Punkte: für die Anzeige höchstens SHOW_POINTS_MAX je Mitglied (plus Enden der Linienzüge)
    const id = s.db
      .select()
      .from(statsMembers)
      .all()
      .find((m) => m.steamId === A)!.id;
    const rows = Array.from({ length: 6000 }, (_, i) => ({
      memberId: id,
      at: s.time.t + i,
      x: i % 3000,
      y: 9,
      brk: i === 3000,
    }));
    for (let i = 0; i < rows.length; i += 500)
      s.db
        .insert(statsTrack)
        .values(rows.slice(i, i + 500))
        .run();
    s.stats.setPathOptions({ hours: 0, hidden: [] });
    t = s.stats.tracks(ctx, { paths: true, heat: false });
    expect(count(0)).toBeLessThanOrEqual(SHOW_POINTS_MAX + 2 * t.tracks[0]!.segments.length);
    expect(count(0)).toBeGreaterThan(SHOW_POINTS_MAX / 2);
    // Anfang und Ende jedes Linienzugs bleiben
    const last = t.tracks[0]!.segments.at(-1)!;
    expect(last.slice(0, 2)).toEqual([0, 9]);
    expect(last.slice(-2)).toEqual([2999, 9]);
  });

  it('[AK Heatmap] Todesorte gerastert und gewichtet; Tode ohne Ort oder außerhalb der Karte fehlen', () => {
    const s = setup();
    s.feed([member(A), member(B)]);
    s.stats.flush();
    const ids = s.db
      .select()
      .from(statsMembers)
      .all()
      .filter((m) => m.steamId !== '')
      .map((m) => m.id);
    s.db
      .insert(statsDeaths)
      .values([
        { memberId: ids[0]!, at: 1, x: 1001, y: 1001 },
        { memberId: ids[0]!, at: 2, x: 1011, y: 1021 },
        { memberId: ids[1]!, at: 3, x: 1021, y: 1011 },
        { memberId: ids[1]!, at: 4, x: 2500, y: 2500 },
        { memberId: ids[1]!, at: 5, x: null, y: null },
        { memberId: ids[1]!, at: 6, x: 9000, y: 100 },
      ])
      .run();
    const t = s.stats.tracks({ relayId: 'relay-1', wipe: WIPE.key }, { paths: false, heat: true });
    expect(HEAT_CELL_M).toBe(40);
    expect(t.heat).toEqual([
      { x: 1011, y: 1011, n: 3 },
      { x: 2500, y: 2500, n: 1 },
    ]);
    expect(t.tracks).toEqual([]);
    // die Karte zeigt die jüngsten Tode mit Ort, neueste zuerst
    expect(s.stats.mapDeaths('relay-1', WIPE.key, 3750).map((d) => d.at)).toEqual([4, 3, 2, 1]);
    expect(s.stats.mapDeaths('relay-1', 'fremd', 3750)).toEqual([]);
  });
});

describe('RCP-0035 Zeiträume und Grafik', () => {
  it('[AK Zeitraum] dieser Wipe, heute und letzte 24 h aus Stunden-Summen; Tode nach Zeitpunkt', () => {
    const s = setup();
    const session = (start: number, samples: number, over: Partial<TeamMemberSummary> = {}) => {
      s.time.t = start;
      for (let i = 0; i < samples; i++) s.feed([member(A, { x: 1000 + i * 10, y: 1000, ...over })]);
    };
    // vorgestern 20 Uhr, gestern 22 Uhr und heute 10 Uhr je 10 min; B nur vorgestern
    s.time.t = T0 - 40 * HOUR;
    for (let i = 0; i < 41; i++) s.feed([member(A, { x: 1000 + i * 10, y: 1000 }), member(B)]);
    session(T0 - 14 * HOUR, 41);
    s.feed([member(A, { x: 1400, y: 1000, alive: false, deathAt: s.time.t })]);
    session(T0 - 2 * HOUR, 41, { spawnAt: T0 - 13 * HOUR, deathAt: T0 - 14 * HOUR + 41 * STEP });
    s.time.t = T0;

    const wipe = s.stats.read();
    expect(wipe).toMatchObject({ range: 'wipe', from: null });
    expect(s.of(wipe, A)).toMatchObject({ onlineMs: 1_815_000, meters: 1200, deaths: 1 });
    expect(s.of(wipe, B).onlineMs).toBe(10 * 60_000);
    // je Tag (Ortszeit): vorgestern, gestern, heute
    expect(wipe.chart.unit).toBe('day');
    expect(wipe.chart.starts).toHaveLength(3);
    expect(wipe.chart.starts[2]).toBe(new Date(2026, 11, 10).getTime());
    expect(wipe.chart.series.find((x) => x.steamId === A)!.online).toEqual([600_000, 615_000, 600_000]);
    expect(wipe.chart.series.find((x) => x.steamId === B)!.online).toEqual([600_000, 0, 0]);
    expect(wipe.chart.observed).toEqual([600_000, 615_000, 600_000]);

    const today = s.stats.read({ range: 'today' });
    expect(today.from).toBe(new Date(2026, 11, 10).getTime());
    expect(today.members.map((m) => m.steamId)).toEqual([A]);
    expect(s.of(today, A)).toMatchObject({ onlineMs: 600_000, meters: 400, deaths: 0 });
    expect(today.deaths).toEqual([]);
    expect(today.coverage).toEqual({ observedMs: 600_000, spanMs: 12 * HOUR });
    // je Stunde von Mitternacht bis jetzt
    expect(today.chart.unit).toBe('hour');
    expect(today.chart.starts).toHaveLength(13);
    expect(today.chart.series[0]!.online[10]).toBe(600_000);

    const day = s.stats.read({ range: 'day' });
    expect(day.from).toBe(T0 - 24 * HOUR);
    expect(s.of(day, A)).toMatchObject({ onlineMs: 1_215_000, meters: 800, deaths: 1 });
    expect(day.deaths).toHaveLength(1);
    expect(day.chart.starts).toHaveLength(25);
    // unbekannter Zeitraum und unbekannter Wipe: Standard
    expect(s.stats.read({ range: 'woche', wipeId: 'x' })).toMatchObject({ range: 'wipe', wipe: { latest: true } });
  });

  it('[AK Abdeckung] ohne Wipe-Zeitpunkt des Servers zählt die Zeit seit dem ersten Stand', () => {
    const s = setup();
    s.state.wipe = { key: '1:3750:0', wipeAt: 0, mapSize: 3750 };
    s.feed([member(A)]);
    s.feed([member(A)]);
    s.time.t += HOUR;
    expect(s.stats.read().coverage).toEqual({ observedMs: STEP, spanMs: HOUR + 2 * STEP });
  });
});

describe('RCP-0035 Brücke, Karte und Probe-Daten', () => {
  it('[AK Ebenen] „Wege“ ist eine eigene Ebene und anfangs aus; die Todesorte bleiben eine Ebene', () => {
    expect(MAP_LAYERS).toEqual(['grid', 'monuments', 'team', 'paths', 'deaths', 'markers', 'own', 'shared']); // RCP-0054: Einträge von Teammitgliedern
    expect(DEFAULT_LAYERS).toMatchObject({ paths: false, deaths: true });
  });

  it('[AK Brücke] prüft Eingaben: Wipe als positive Ganzzahl, Karte mit Relay-ID und Wipe, Wünsche als Wahrheitswerte', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const deps = {
      stats: {
        read: (q: unknown) => (calls.push(['read', q]), 'stand'),
        reset: (id: number) => (calls.push(['reset', id]), { ok: true }),
        tracks: (ctx: unknown, want: unknown) => (calls.push(['tracks', ctx, want]), 'wege'),
        setPathOptions: (p: unknown) => (calls.push(['paths', p]), 'neu'),
      },
      trusted: (e: unknown) => e === 'fenster',
    };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, deps as never);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!('fenster', ...args);
    expect(call(CHANNELS.stats, { range: 'today' })).toBe('stand');
    expect(call(CHANNELS.resetStats, 3)).toEqual({ ok: true });
    for (const bad of [0, -1, 1.5, '3', null, undefined]) {
      expect(call(CHANNELS.resetStats, bad)).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    }
    expect(call(CHANNELS.mapTracks, { relayId: 'r', wipe: 'w', mehr: 1 }, { paths: true, heat: 'ja' })).toBe('wege');
    for (const bad of [null, {}, { relayId: 'r' }, { relayId: '', wipe: 'w' }, { relayId: 'r', wipe: 5 }]) {
      expect(call(CHANNELS.mapTracks, bad, { paths: true, heat: true })).toEqual({ members: [], tracks: [], heat: [] });
    }
    expect(call(CHANNELS.setMapPaths, { hours: 1 })).toBe('neu');
    expect(calls).toEqual([
      ['read', { range: 'today' }],
      ['reset', 3],
      ['tracks', { relayId: 'r', wipe: 'w' }, { paths: true, heat: false }],
      ['paths', { hours: 1 }],
    ]);
    for (const channel of [CHANNELS.stats, CHANNELS.resetStats, CHANNELS.mapTracks, CHANNELS.setMapPaths]) {
      expect(() => handlers.get(channel)!('login-fenster', 1)).toThrow('Aufruf nicht erlaubt');
    }
  });

  it('[AK Probemodus] gestellte Vorgeschichte: Strecke, Standzeit, Tode, Wege; nichts davon im Log', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    const logs: string[] = [];
    try {
      const db = openDb(':memory:');
      const core = createDesktopCore({ db, ...fake, log: (_a, text) => void logs.push(text), onChange: () => {} });
      // ohne Verbindung ist der Wipe unbekannt: nichts wird eingespeist
      expect(core.feedStats(fake.probe.session())).toBe(false);
      await core.link(async () => `${fake.returnUrl}#code=probe-code-0123456789-abcdef`);
      const t0 = Date.now();
      while (!core.state().connection.connected || !(await core.overview()).info) {
        if (Date.now() - t0 > 3_000) throw new Error('Probe nicht verbunden');
        await new Promise((r) => setTimeout(r, 5));
      }
      const samples = fake.probe.session();
      // 2 h + 3 h + 1,5 h im Takt von 15 s
      expect(samples.length).toBe(481 + 721 + 361);
      expect(core.feedStats(samples)).toBe(true);
      const r = core.stats.read();
      expect(r.recording).toBe(true);
      const named = (name: string) => r.members.find((m) => m.name === name)!;
      expect(r.members).toHaveLength(3);
      const [me, dresh, kalle] = [named('Probe-Spieler'), named('Dresh <b>Fumble</b>'), named('Kalle')];
      expect(me).toMatchObject({ self: true, deaths: 0, online: true });
      expect(me.onlineMs).toBeGreaterThanOrEqual(6.5 * HOUR);
      expect(me.onlineMs).toBeLessThan(6.6 * HOUR);
      // ganze Runden von 3,8 km mit rund 5 m/s; die letzten 10 min jeder Sitzung steht er
      expect(me.meters).toBeGreaterThan(100_000);
      expect(me.meters).toBeLessThan(120_000);
      expect(me.afkMs).toBeGreaterThanOrEqual(3 * 9 * 60_000);
      expect(me.afkMs).toBeLessThan(3 * 11 * 60_000);
      expect(me.lifeNow).toBeGreaterThan(49 * HOUR);
      expect(dresh).toMatchObject({ deaths: 4, lifeNow: null, online: true });
      expect(dresh.lifeLongest).toBeGreaterThan(20 * HOUR);
      expect(kalle).toMatchObject({ deaths: 0, online: false });
      // Kalle steht in der zweiten Sitzung eine Stunde still
      expect(kalle.afkMs).toBeGreaterThan(55 * 60_000);
      expect(kalle.afkMs).toBeLessThan(65 * 60_000);
      expect(r.coverage.observedMs).toBeGreaterThanOrEqual(6.5 * HOUR);
      expect(r.coverage.observedMs).toBeLessThan(6.6 * HOUR);
      expect(r.deaths).toHaveLength(4);

      // die Karte bekommt Todesorte und, wenn angefragt, Wege und Heatmap
      let map = await core.map.read();
      const t1 = Date.now();
      while (map.status !== 'ok') {
        if (Date.now() - t1 > 3_000) throw new Error('Probe-Karte nicht geladen');
        await new Promise((res) => setTimeout(res, 5));
        map = await core.map.read();
      }
      expect(map.deaths).toHaveLength(4);
      expect(map.paths).toEqual({ hours: 0, hidden: [] });
      const tracks = core.stats.tracks({ relayId: map.relayId!, wipe: map.map!.wipe }, { paths: true, heat: true });
      expect(tracks.members.map((m) => m.name)).toEqual(['Probe-Spieler', 'Dresh <b>Fumble</b>', 'Kalle']);
      expect(tracks.tracks).toHaveLength(3);
      expect(tracks.heat.reduce((n, c) => n + c.n, 0)).toBe(4);
      // das Probe-Team steht danach so wie im letzten Stand: der nächste echte Stand ändert nichts
      await core.overview();
      fake.probe.team();
      fake.probe.team();
      expect(core.stats.read().members.find((m) => m.steamId === FAKE_STEAM_ID)).toMatchObject({ deaths: 0 });
      expect(core.stats.read().deaths).toHaveLength(4);
      await core.stop();
      // SteamIDs der Teammitglieder stehen nur in der Datenbank
      expect(logs.join('\n')).not.toMatch(/7656119000000000[23]/);
      expect(logs.some((l) => l.includes('Statistik'))).toBe(true);
    } finally {
      fake.stop();
    }
  });
});
