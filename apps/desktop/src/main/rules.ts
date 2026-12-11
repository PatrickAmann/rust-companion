// Auslöser der Regeln (RCP-0042) als kleine, für sich prüfbare Bausteine: Zeitplan, Übergang Tag/Nacht, Spielernähe.
// Grundsatz: fehlen Daten oder sind sie alt, wird der Stand nur übernommen und nichts ausgelöst.
import type { TeamMemberSummary } from '../shared/api.js';

/** Ein Zeitplan löst höchstens so lange nach seinem Zeitpunkt noch aus (App hing, PC schlief) */
export const CLOCK_LATE_MS = 90_000;
/** Zwei Proben der Uhrzeit im Spiel gehören nur bis zu diesem Abstand zusammen (Takt der Probe: 30 s) */
export const PHASE_GAP_MS = 120_000;
/** Zwei Team-Stände gehören nur bis zu diesem Abstand zusammen (Takt: 15 s) */
export const TEAM_GAP_MS = 60_000;
/** So lange muss der Umkreis leer sein, bevor „alle weg“ gilt */
export const AWAY_DWELL_MS = 60_000;
/** Hysterese: „weg“ erst jenseits von Umkreis plus diesem Anteil (mindestens `HYSTERESIS_MIN` Meter) */
export const HYSTERESIS = 0.25;
export const HYSTERESIS_MIN = 10;

/**
 * Jüngster Zeitpunkt der Uhrzeit `minute` (Minuten seit Mitternacht, Ortszeit des PCs), der nicht nach `now` liegt,
 * und sein Wochentag (0 = Sonntag). Sommerzeit: eine Uhrzeit, die es in der Nacht der Umstellung nicht gibt, fällt
 * auf den ersten Zeitpunkt danach; eine doppelte Stunde zählt einmal (das erste Mal).
 */
export function lastOccurrence(now: number, minute: number): { at: number; day: number } {
  const d = new Date(now);
  const at = (back: number) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, Math.floor(minute / 60), minute % 60, 0, 0);
  let occ = at(0);
  if (occ.getTime() > now) occ = at(1);
  return { at: occ.getTime(), day: occ.getDay() };
}

/** Ist der Zeitplan seit der letzten Prüfung (`since`) fällig geworden? */
export function clockDue(since: number, now: number, minute: number, days: readonly number[]): boolean {
  const occ = lastOccurrence(now, minute);
  return occ.at > since && occ.at <= now && now - occ.at <= CLOCK_LATE_MS && days.includes(occ.day);
}

export interface PhaseWatch {
  /** Nimmt eine Probe auf; liefert die neue Phase, wenn sie gegenüber einer frischen vorigen Probe gewechselt hat */
  feed(s: { relayId: string; at: number; time: number; sunrise: number; sunset: number }): 'day' | 'night' | null;
}

/** Übergang Tag/Nacht: der erste Stand (Start, Serverwechsel, Lücke) wird nur übernommen */
export function createPhaseWatch(): PhaseWatch {
  let last: { relayId: string; at: number; phase: 'day' | 'night' } | undefined;
  return {
    feed(s) {
      const sane =
        [s.time, s.sunrise, s.sunset].every((v) => Number.isFinite(v) && v >= 0 && v <= 24) && s.sunrise < s.sunset;
      if (!sane) {
        last = undefined;
        return null;
      }
      const phase = s.sunrise <= s.time && s.time < s.sunset ? 'day' : 'night';
      const prev = last;
      last = { relayId: s.relayId, at: s.at, phase };
      if (!prev || prev.relayId !== s.relayId || s.at <= prev.at || s.at - prev.at > PHASE_GAP_MS) return null;
      return prev.phase === phase ? null : phase;
    },
  };
}

/**
 * Abstand des nächsten anwesenden Teammitglieds (online und am Leben) zum Punkt; `null`: niemand anwesend.
 * `undefined`: der Stand taugt nicht (ein anwesendes Mitglied ohne Position): dann gilt er als nicht vorhanden.
 */
export function nearest(team: readonly TeamMemberSummary[], x: number, y: number): number | null | undefined {
  let best: number | null = null;
  for (const m of team) {
    if (!m.online || !m.alive) continue;
    if (m.x === null || m.y === null) return undefined;
    const d = Math.hypot(m.x - x, m.y - y);
    if (best === null || d < best) best = d;
  }
  return best;
}

export interface Presence {
  status: 'present' | 'away';
  /** Zeitpunkt des letzten Stands */
  at: number;
  /** Seit wann der Umkreis (samt Hysterese) leer ist, solange noch „anwesend“ gilt */
  emptySince?: number;
}

/**
 * Führt die Anwesenheit am Bezugspunkt fort. Ohne vorigen Stand oder nach einer Lücke wird der Stand nur übernommen.
 * „Alle weg“ gilt erst, wenn der Umkreis samt Hysterese `AWAY_DWELL_MS` lang leer war; „jemand zurück“ sofort,
 * sobald jemand im Umkreis steht.
 */
export function presenceStep(
  prev: Presence | undefined,
  at: number,
  distance: number | null,
  radius: number,
): { state: Presence; event: 'away' | 'back' | null } {
  const outer = radius + Math.max(HYSTERESIS_MIN, radius * HYSTERESIS);
  if (!prev || at < prev.at || at - prev.at > TEAM_GAP_MS) {
    return { state: { status: distance !== null && distance <= outer ? 'present' : 'away', at }, event: null };
  }
  if (prev.status === 'away') {
    const back = distance !== null && distance <= radius;
    return { state: { status: back ? 'present' : 'away', at }, event: back ? 'back' : null };
  }
  if (distance !== null && distance <= outer) return { state: { status: 'present', at }, event: null };
  const emptySince = prev.emptySince ?? at;
  if (at - emptySince >= AWAY_DWELL_MS) return { state: { status: 'away', at }, event: 'away' };
  return { state: { status: 'present', at, emptySince }, event: null };
}
