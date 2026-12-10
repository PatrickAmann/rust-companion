// RCP-0035: „Heute“ und die Tages-Abschnitte an Tagen mit 23 und 25 Stunden (Zeitzone fest: Europe/Berlin).
// Eigene Datei: die Zeitzone gilt für den ganzen Prozess (vitest startet je Datei einen eigenen).
process.env.TZ = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createStats, type WipeInfo } from '../apps/desktop/src/main/stats.js';
import type { TeamMemberSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const HOUR = 3_600_000;
const STEP = 15_000;
const A = '76561190000000011';

function setup(start: number) {
  const time = { t: start };
  const wipe: WipeInfo = { key: '1:3750:1', wipeAt: start - 3 * 24 * HOUR, mapSize: 3750 };
  const db = openDb(':memory:');
  const servers = {
    active: () => ({ relayId: 'relay-1', name: 'Server' }),
    connected: () => true,
    connectionId: () => 1,
    reason: () => '',
  } as unknown as ServerLink;
  const stats = createStats({
    db,
    servers,
    now: () => time.t,
    log: () => {},
    wipe: () => wipe,
    self: () => A,
    store: createStore(db),
  });
  const who: TeamMemberSummary = {
    steamId: A,
    name: 'Alice',
    online: true,
    alive: true,
    leader: false,
    grid: null,
    x: 1000,
    y: 1000,
    deathAt: 0,
    spawnAt: 0,
  };
  /** zehn Minuten online ab `at` (Ortszeit) */
  const session = (at: number) => {
    time.t = at;
    for (let i = 0; i < 41; i++) {
      stats.team('relay-1', [who]);
      time.t += STEP;
    }
  };
  return { stats, time, session };
}

describe('RCP-0035 Sommerzeit', () => {
  it('die Zeitzone des Tests ist Europe/Berlin', () => {
    expect(new Date(2026, 2, 29, 12).getTimezoneOffset()).toBe(-120);
    expect(new Date(2026, 9, 25, 12).getTimezoneOffset()).toBe(-60);
  });

  it('[Test] Tag mit 23 Stunden (29.03.2026): „heute“ ab Mitternacht, Tages-Abschnitte ohne Lücke und Doppel', () => {
    const noon = new Date(2026, 2, 29, 12).getTime();
    const midnight = new Date(2026, 2, 29).getTime();
    expect(noon - midnight).toBe(11 * HOUR);
    const s = setup(noon);
    s.session(new Date(2026, 2, 28, 22, 0).getTime());
    s.session(new Date(2026, 2, 29, 1, 30).getTime());
    s.session(new Date(2026, 2, 29, 3, 30).getTime());
    s.time.t = noon;
    const today = s.stats.read({ range: 'today' });
    expect(today.from).toBe(midnight);
    // 00, 01, 03 … 12 Uhr: zwölf Stunden-Abschnitte
    expect(today.chart.starts).toHaveLength(12);
    expect(today.coverage).toEqual({ observedMs: 1_200_000, spanMs: 11 * HOUR });
    expect(today.members[0]!.onlineMs).toBe(1_200_000);
    const wipe = s.stats.read();
    expect(wipe.chart.starts).toEqual([new Date(2026, 2, 28).getTime(), midnight]);
    expect(wipe.chart.series[0]!.online).toEqual([600_000, 1_200_000]);
    expect(wipe.chart.observed).toEqual([600_000, 1_200_000]);
  });

  it('[Test] Tag mit 25 Stunden (25.10.2026): beide Stunden „2 Uhr“ zählen zu heute', () => {
    const noon = new Date(2026, 9, 25, 12).getTime();
    const midnight = new Date(2026, 9, 25).getTime();
    expect(noon - midnight).toBe(13 * HOUR);
    const s = setup(noon);
    s.session(new Date(2026, 9, 24, 23, 0).getTime());
    // 02:30 Sommerzeit und eine Stunde später 02:30 Winterzeit
    s.session(midnight + 2.5 * HOUR);
    s.session(midnight + 3.5 * HOUR);
    s.time.t = noon;
    const today = s.stats.read({ range: 'today' });
    expect(today.from).toBe(midnight);
    expect(today.chart.starts).toHaveLength(14);
    expect(today.coverage).toEqual({ observedMs: 1_200_000, spanMs: 13 * HOUR });
    const wipe = s.stats.read();
    expect(wipe.chart.starts).toEqual([new Date(2026, 9, 24).getTime(), midnight]);
    expect(wipe.chart.series[0]!.online).toEqual([600_000, 1_200_000]);
    // „letzte 24 h“ reicht in den Vortag
    const day = s.stats.read({ range: 'day' });
    expect(day.from).toBe(noon - 24 * HOUR);
    expect(day.members[0]!.onlineMs).toBe(1_800_000);
  });
});
