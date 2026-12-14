// RCP-0041: Spieler und Tracker der Desktop-App. RCP-0061: der eigene Tracker der App (Token, Zuordnung, Abruf,
// Gruppen, Brücke, unechtes Battlemetrics) ist entfallen; hier bleiben die Wochenrechnung der App (`aggregate`) und
// die Regeln des Verlaufs im Kern (`createBmHistory`), die der Bot nutzt, soweit `rcp-0051-*.test.ts` sie nicht
// schon prüft. Eigene Uhr; kein Netz.
import { describe, expect, it } from 'vitest';
import { fakeObserved } from '../apps/desktop/src/main/fake.js';
import { aggregate, type Offset } from '../apps/desktop/src/main/tracker.js';
import type { BmSnapshot } from '../packages/core/src/bm.js';
import { createBmHistory, GAP_MS, PLAUSIBLE_MS } from '../packages/core/src/bmhistory.js';
import { openDb } from '../packages/core/src/db/index.js';
import { bmObserved, bmTracked } from '../packages/core/src/db/schema.js';

const T0 = Date.parse('2026-12-09T12:00:00Z'); // Mittwoch
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const utc: Offset = () => 0;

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
    // Wochenbeginn nach der Umstellung: Montag 26.10. (die Woche zuvor trägt die doppelte Stunde)
    expect(h.weeks.at(-1)).toMatchObject({ start: '2026-10-26', onlineMs: 0 });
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

  it('[AK Probe] gestellte Beobachtung: 40 Tage, lückenlos je Tag, endet vor heute', () => {
    const rows = fakeObserved(T0);
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.every((r) => r.end > r.start && r.end < T0)).toBe(true);
    const h = aggregate(rows, T0);
    expect(h.onlineMs).toBeGreaterThan(40 * HOUR);
    expect(h.weeks.filter((w) => w.onlineMs > 0).length).toBeGreaterThanOrEqual(5);
  });
});

/** Verlauf des Kerns mit eigener Uhr; getrackt sind `ids` (Standard 1001, 1002 und 4242) */
function setup(opts: { db?: ReturnType<typeof openDb>; start?: number; ids?: string[] } = {}) {
  const db = opts.db ?? openDb(':memory:');
  if (!opts.db) {
    db.insert(bmTracked)
      .values(
        (opts.ids ?? ['1001', '1002', '4242']).map((id) => ({
          bmPlayerId: id,
          groupKey: 'g',
          groupName: 'G',
          name: `S${id}`,
        })),
      )
      .run();
  }
  const time = { t: opts.start ?? T0 };
  const history = createBmHistory({ db, now: () => time.t });
  /** Ein erfolgreicher Abruf jetzt; `since` in ms seit Epoche, `null`: Sitzungsbeginn unbekannt */
  const record = (online: [id: string, since: number | null][], bmId = '777') => {
    const snap: BmSnapshot = {
      relayId: 'r1',
      bmId,
      serverName: `BM ${bmId}`,
      at: time.t,
      players: online.map(([id, since]) => ({ id, name: `S${id}`, since: since ?? time.t, known: since !== null })),
    };
    history.record(snap);
  };
  /** Abruf eine Minute später */
  const poll = (online: [string, number | null][], bmId = '777') => {
    time.t += MIN;
    record(online, bmId);
  };
  const rows = (id?: string) =>
    db
      .select()
      .from(bmObserved)
      .all()
      .filter((r) => id === undefined || r.bmPlayerId === id)
      .map((r) => [r.online ? 'on' : 'off', r.start - T0, r.end - T0]);
  return { db, time, history, record, poll, rows };
}

describe('RCP-0041 Verlauf aus den eigenen Abrufen (Kern)', () => {
  it('[AK Verlauf] Abschnitte online/offline schließen lückenlos an; der Sitzungsbeginn zählt nur in der Lücke zweier Abrufe', () => {
    const s = setup({ start: T0 + MIN });
    // schon 5 Stunden online, als die Beobachtung beginnt: gezählt wird erst ab dem ersten Abruf
    s.poll([['1001', T0 - 300 * MIN]]); // + 2 min
    s.poll([['1001', T0 - 300 * MIN]]); // + 3 min
    expect(s.rows('1001')).toEqual([['on', 2 * MIN, 3 * MIN]]);
    s.poll([]); // + 4 min: Logout
    s.poll([]); // + 5 min
    // Login 20 s vor dem nächsten Abruf (laut Battlemetrics)
    s.poll([['1001', T0 + 6 * MIN - 20_000]]); // + 6 min
    s.poll([['1001', T0 + 6 * MIN - 20_000]]); // + 7 min
    expect(s.rows('1001')).toEqual([
      ['on', 2 * MIN, 4 * MIN],
      ['off', 4 * MIN, 6 * MIN - 20_000],
      ['on', 6 * MIN - 20_000, 7 * MIN],
    ]);
    expect(s.history.summary(['1001'], '777', 0).get('1001')).toEqual({
      lastLogin: T0 + 6 * MIN - 20_000,
      onlineMs: 3 * MIN + 20_000,
    });
  });

  it('[AK Neustart] Prozess aus mitten in einer Sitzung: die Zeit dazwischen zählt nicht, auch wenn Battlemetrics dieselbe Sitzung meldet', () => {
    const s = setup({ start: T0 + MIN });
    s.poll([['1001', T0 - 10 * MIN]]);
    s.poll([['1001', T0 - 10 * MIN]]);
    // drei Stunden später startet der Prozess neu; der Spieler ist laut Battlemetrics seit T0 - 10 min durchgehend online
    const again = setup({ db: s.db, start: T0 + 3 * HOUR });
    again.record([['1001', T0 - 10 * MIN]]);
    again.poll([['1001', T0 - 10 * MIN]]);
    expect(s.rows('1001')).toEqual([
      ['on', 2 * MIN, 3 * MIN],
      ['on', 3 * HOUR, 3 * HOUR + MIN],
    ]);
    expect(again.history.summary(['1001'], '777', 0).get('1001')).toMatchObject({ onlineMs: 2 * MIN });
  });

  it('[AK Verlauf] Ausfall länger als 5 Minuten unterbricht die Beobachtung; kürzer nicht', () => {
    const s = setup({ start: T0 + 2 * MIN });
    s.record([['1001', T0 - 10 * MIN]]); // + 2
    // + 3 und + 4: Abrufe gescheitert, nichts geschrieben
    s.time.t += 3 * MIN;
    s.record([['1001', T0 - 10 * MIN]]); // + 5: Lücke 3 min
    expect(s.rows('1001')).toEqual([['on', 2 * MIN, 5 * MIN]]);
    s.time.t += GAP_MS + MIN;
    s.record([['1001', T0 - 10 * MIN]]); // + 11: Lücke 6 min
    expect(s.rows('1001')).toEqual([
      ['on', 2 * MIN, 5 * MIN],
      ['on', 11 * MIN, 11 * MIN],
    ]);
  });

  it('[AK Serverwechsel] der Verlauf hängt am Battlemetrics-Server', () => {
    const s = setup({ start: T0 + MIN });
    s.poll([['1001', T0 - 10 * MIN]], '777');
    s.poll([['1001', T0 - 10 * MIN]], '777');
    // derselbe Spieler auf einem anderen Battlemetrics-Server: dort offline
    s.poll([], '888');
    s.poll([], '888');
    expect(
      s.db
        .select()
        .from(bmObserved)
        .all()
        .filter((r) => r.bmPlayerId === '1001')
        .map((r) => [r.bmId, r.online]),
    ).toEqual([
      ['777', true],
      ['888', false],
    ]);
    expect(s.history.summary(['1001'], '888', 0).get('1001')).toEqual({ lastLogin: null, onlineMs: 0 });
    expect(s.history.summary(['1001'], '777', 0).get('1001')).toEqual({ lastLogin: T0 + 2 * MIN, onlineMs: MIN });
    expect(s.history.sections('1001', '888', 0, 10).sections).toEqual([
      { online: false, start: T0 + 4 * MIN, end: T0 + 5 * MIN },
    ]);
  });
});

describe('RCP-0041 Nacharbeit: Ruhezustand und verstellte Uhr (Kern)', () => {
  /** 1001 und 1002 online beobachtet von + 2 bis + 3 min */
  function tracked() {
    const s = setup({ start: T0 + MIN, ids: ['1001', '1002'] });
    s.poll([
      ['1001', T0 - 10 * MIN],
      ['1002', T0 - 10 * MIN],
    ]);
    s.poll([
      ['1001', T0 - 10 * MIN],
      ['1002', T0 - 10 * MIN],
    ]);
    return s;
  }
  const twoOnline = (): [string, number | null][] => [
    ['1001', T0 - 10 * MIN],
    ['1002', T0 - 10 * MIN],
  ];

  it('[Fund 4] vorgestellte Uhr beim Start oder im Lauf löscht den Verlauf nicht', () => {
    const s = tracked();
    s.db
      .insert(bmObserved)
      .values({ bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 80 * DAY, end: T0 - 80 * DAY + HOUR })
      .run();
    const before = s.rows();
    expect(before).toHaveLength(3);
    // Start mit einer Uhr, die 400 Tage vorgeht: die bekannte Zeit kommt aus `bm_observed`
    const far = setup({ db: s.db, start: s.time.t + 400 * DAY });
    expect(far.history.prune()).toBe(false);
    far.record([['1001', far.time.t - 10 * MIN]]);
    far.time.t += DAY + MIN;
    far.record([['1001', far.time.t - 10 * MIN]]);
    expect(far.history.prune()).toBe(false);
    expect(s.rows().slice(0, 3)).toEqual(before);
    // im Lauf (der Bot räumt nach jedem Abruf auf): die Uhr springt weiter als `PLAUSIBLE_MS`
    expect(s.history.prune()).toBe(true);
    s.time.t += PLAUSIBLE_MS + 91 * DAY;
    expect(s.history.prune()).toBe(false);
    expect(s.rows().slice(0, 3)).toEqual(before);

    // wieder mit richtiger Uhr: die Beobachtung geht weiter, Abschnitte aus der „Zukunft“ zählen nicht mit
    const real = setup({ db: s.db, start: T0 + HOUR });
    real.record([['1001', T0 + HOUR - 10 * MIN]]);
    real.poll([['1001', T0 + HOUR - 10 * MIN]]);
    expect(s.rows().filter((r) => r[1] === HOUR)).toEqual([
      ['on', HOUR, HOUR + MIN],
      ['off', HOUR, HOUR + MIN],
    ]);
    expect(real.history.summary(['1001'], '777', 0).get('1001')).toMatchObject({ onlineMs: HOUR + 2 * MIN });
    // und die Aufbewahrung greift mit der richtigen Uhr wieder
    real.time.t += 11 * DAY;
    expect(real.history.prune()).toBe(true);
    expect(s.rows().some((r) => r[1] === -80 * DAY)).toBe(false);
    expect(s.rows().some((r) => r[1] === 2 * MIN)).toBe(true);
  });

  it('[Fund 4] ein langer Ruhezustand bis 7 Tage gilt als glaubwürdig: die Aufbewahrung läuft, höchstens einmal am Tag', () => {
    const s = tracked();
    s.db
      .insert(bmObserved)
      .values({ bmId: '777', bmPlayerId: '1001', online: true, start: T0 - 89 * DAY, end: T0 - 88 * DAY })
      .run();
    s.time.t += 6 * DAY;
    expect(s.history.prune()).toBe(true);
    expect(s.rows().some((r) => r[1] === -89 * DAY)).toBe(false);
    s.time.t += HOUR;
    expect(s.history.prune()).toBe(false);
  });

  it('[Fund 4] zurückgestellte Uhr: der Abschnitt wird bei jetzt gekappt und läuft weiter', () => {
    const s = tracked();
    s.poll(twoOnline()); // + 4 min
    s.poll(twoOnline()); // + 5 min
    expect(s.rows()).toEqual([
      ['on', 2 * MIN, 5 * MIN],
      ['on', 2 * MIN, 5 * MIN],
    ]);
    s.time.t = T0 + 3 * MIN + 30_000;
    s.record(twoOnline());
    expect(s.rows()).toEqual([
      ['on', 2 * MIN, 3 * MIN + 30_000],
      ['on', 2 * MIN, 3 * MIN + 30_000],
    ]);
    s.poll(twoOnline());
    expect(s.rows()[0]).toEqual(['on', 2 * MIN, 4 * MIN + 30_000]);
  });
});

describe('RCP-0041 Nacharbeit: fehlende Fälle (Kern)', () => {
  it('[Review] Relog innerhalb eines Abruf-Intervalls: der Abschnitt bleibt einer', () => {
    const s = setup({ start: T0 + MIN });
    s.poll([['1001', T0 - 30 * MIN]]); // + 2
    s.poll([['1001', T0 + 3 * MIN - 20_000]]); // + 3: neue Sitzung seit 20 s
    expect(s.rows('1001')).toEqual([['on', 2 * MIN, 3 * MIN]]);
  });

  it('[Review] Login mit Sitzungsbeginn vor oder genau am Ende des letzten Abschnitts: gezählt wird ab dem Abruf', () => {
    for (const back of [0, 30 * MIN]) {
      const s = setup({ start: T0 + 2 * MIN });
      s.record([]); // offline beobachtet
      s.poll([]);
      const lastEnd = s.time.t;
      s.poll([['4242', lastEnd - back]]);
      expect(
        s.db
          .select()
          .from(bmObserved)
          .all()
          .filter((r) => r.bmPlayerId === '4242')
          .map((r) => [r.online, r.start, r.end]),
      ).toEqual([
        [false, lastEnd - MIN, lastEnd + MIN],
        [true, lastEnd + MIN, lastEnd + MIN],
      ]);
    }
  });
});
