// RCP-0035: Dauer der Abrufe an der Obergrenze (8 Mitglieder × 20 000 Wegpunkte, 10 000 Tode, ein Monat Stunden-Summen).
import { describe, expect, it } from 'vitest';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createStats, DEATHS_MAX, SHOW_POINTS_MAX, TRACK_MAX, type WipeInfo } from '../apps/desktop/src/main/stats.js';
import type { TeamMemberSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { statsMembers } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';

const T0 = new Date(2026, 11, 10, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const WIPE: WipeInfo = { key: '42:4500:1000', wipeAt: T0 - 31 * 24 * HOUR, mapSize: 4500 };

describe('RCP-0035 Tempo an der Obergrenze', () => {
  it('[AK Leistung] Wege, Heatmap und Statistik bleiben bei vollen Tabellen schnell', () => {
    const db = openDb(':memory:');
    const time = { t: T0 };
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
      wipe: () => WIPE,
      self: () => undefined,
      store: createStore(db),
    });
    const team = Array.from({ length: 8 }, (_, i): TeamMemberSummary => ({
      steamId: `7656119000000010${i}`,
      name: `Spieler ${i}`,
      online: true,
      alive: true,
      leader: false,
      grid: null,
      x: 1000 + i,
      y: 1000,
      deathAt: 0,
      spawnAt: T0 - HOUR,
    }));
    stats.team('relay-1', team);
    stats.flush();
    const rows = db.select().from(statsMembers).all();
    const ids = rows.filter((m) => m.steamId !== '').map((m) => m.id);
    const sqlite = db.$client;
    const point = sqlite.prepare('insert into stats_track (member_id, at, x, y, brk) values (?,?,?,?,?)');
    const bucket = sqlite.prepare(
      'insert or replace into stats_buckets (member_id, hour, seen_ms, online_ms, afk_ms, meters) values (?,?,?,?,?,?)',
    );
    const death = sqlite.prepare('insert into stats_deaths (member_id, at, x, y, life_ms) values (?,?,?,?,?)');
    sqlite.transaction(() => {
      for (const id of ids) {
        for (let i = 0; i < TRACK_MAX - 1; i++) {
          point.run(
            id,
            T0 - 30 * 24 * HOUR + i * 120_000,
            (i * 37 + id * 11) % 4500,
            (i * 91) % 4500,
            i % 200 === 0 ? 1 : 0,
          );
        }
      }
      for (const m of rows)
        for (let h = 0; h < 744; h++) bucket.run(m.id, Math.floor(T0 / HOUR) - h, HOUR, HOUR / 2, 60_000, 500);
      for (let i = 0; i < DEATHS_MAX; i++) {
        death.run(ids[i % 8], T0 - 30 * 24 * HOUR + i * 200_000, (i * 53) % 4500, (i * 29) % 4500, 600_000 + i);
      }
    })();
    stats.setPathOptions({ hours: 0, hidden: [] });
    const ctx = { relayId: 'relay-1', wipe: WIPE.key };
    const measure = (fn: () => unknown, n = 5) => {
      const times: number[] = [];
      for (let i = 0; i < n; i++) {
        const t = performance.now();
        fn();
        times.push(performance.now() - t);
      }
      return { first: Math.round(times[0]! * 10) / 10, later: Math.round(Math.min(...times.slice(1)) * 10) / 10 };
    };
    const both = measure(() => stats.tracks(ctx, { paths: true, heat: true }));
    const heat = measure(() => stats.tracks(ctx, { paths: false, heat: true }));
    const read = measure(() => stats.read());
    const day = measure(() => stats.read({ range: 'day' }));
    // ein Mitglied bekommt einen neuen Punkt: nur dessen Weg wird neu gerechnet
    point.run(ids[0], T0 - 1000, 10, 10, 0);
    const one = measure(() => stats.tracks(ctx, { paths: true, heat: false }), 2);
    console.log(`RCP-0035 Tempo (ms): ${JSON.stringify({ both, heat, read, day, one })}`);
    const t = stats.tracks(ctx, { paths: true, heat: true });
    expect(t.tracks).toHaveLength(8);
    for (const tr of t.tracks) {
      expect(tr.segments.reduce((n, s) => n + s.length / 2, 0)).toBeLessThanOrEqual(SHOW_POINTS_MAX);
    }
    // höchstens 1500 Zellen, die vollsten zuerst
    expect(t.heat.length).toBeLessThanOrEqual(1500);
    expect(t.heat.reduce((n, c) => n + c.n, 0)).toBeGreaterThan(1500);
    expect(stats.read().members.reduce((n, m) => n + m.deaths, 0)).toBe(DEATHS_MAX);
    expect(stats.read().members).toHaveLength(8);
    // großzügige Grenzen (langsame Rechner): der wiederholte Abruf darf die Oberfläche nicht merklich anhalten
    expect(both.later).toBeLessThan(60);
    expect(read.later).toBeLessThan(60);
  });
});
