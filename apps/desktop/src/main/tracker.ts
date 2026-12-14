// Wochenrechnung für „Spieler & Tracker“ (RCP-0041): Spielzeit je Woche und Raster Wochentag × Uhrzeit aus
// beobachteten Abschnitten, in Ortszeit. Seit RCP-0061 kommen die Abschnitte nur noch vom Companion-Server (die App
// fragt Battlemetrics nicht mehr selbst); den eigenen Tracker der App gibt es nicht mehr.
import { KEEP_DAYS } from '@rust-companion/core/bmhistory.js';
import type { TrackerHistory, TrackerWeek } from '../shared/api.js';

/** Aufbewahrung des Verlaufs (wie am Companion-Server, Kern `bmhistory.ts`), falls der Server keine nennt */
export { KEEP_DAYS };
export const HISTORY_WEEKS = 8;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Interval = { online: boolean; start: number; end: number };
/** Minuten, die die Ortszeit vor UTC liegt (MEZ: 60) */
export type Offset = (ms: number) => number;
const systemOffset: Offset = (ms) => -new Date(ms).getTimezoneOffset();

/**
 * Spielzeit je Woche und Raster Wochentag × Uhrzeit aus beobachteten Abschnitten, in Ortszeit. Ein Abschnitt wird
 * an jeder vollen Stunde der Ortszeit geteilt (Mitternacht, Wochengrenze, Zeitumstellung fallen auf volle Stunden).
 */
export function aggregate(
  rows: Interval[],
  now: number,
  offset: Offset = systemOffset,
  weeks = HISTORY_WEEKS,
): Pick<TrackerHistory, 'since' | 'observedMs' | 'onlineMs' | 'weeks' | 'online' | 'observed'> {
  const local = (ms: number) => ms + offset(ms) * 60_000;
  const today = Math.floor(local(now) / DAY);
  const firstDay = today - ((today + 3) % 7) - (weeks - 1) * 7;
  const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
  const list: TrackerWeek[] = Array.from({ length: weeks }, (_, i) => ({
    start: iso(firstDay + i * 7),
    onlineMs: 0,
    observedMs: 0,
  }));
  const grid = () => Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const online = grid();
  const observed = grid();
  let since: number | null = null;
  let observedMs = 0;
  let onlineMs = 0;
  // einen Tag vor dem Fenster beginnen: der Abstand zu UTC ist nie größer
  const from = (firstDay - 1) * DAY;
  for (const row of rows) {
    const end = Math.min(row.end, now);
    if (end <= row.start) continue;
    since = since === null ? row.start : Math.min(since, row.start);
    observedMs += end - row.start;
    if (row.online) onlineMs += end - row.start;
    let t = Math.max(row.start, from);
    while (t < end) {
      const l = local(t);
      const next = Math.min(end, t + HOUR - (((l % HOUR) + HOUR) % HOUR));
      const day = Math.floor(l / DAY);
      const week = Math.floor((day - firstDay) / 7);
      if (week >= 0 && week < weeks) {
        const weekday = (((day + 3) % 7) + 7) % 7;
        const hour = Math.floor((l - day * DAY) / HOUR);
        const span = next - t;
        list[week]!.observedMs += span;
        observed[weekday]![hour]! += span;
        if (row.online) {
          list[week]!.onlineMs += span;
          online[weekday]![hour]! += span;
        }
      }
      t = next;
    }
  }
  return { since, observedMs, onlineMs, weeks: list, online, observed };
}

export interface TrackerEvent {
  relayId: string;
  type: 'login' | 'logout' | 'rename';
  text: string;
}
