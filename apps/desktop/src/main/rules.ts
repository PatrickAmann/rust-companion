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

export interface PhaseSample {
  relayId: string;
  at: number;
  time: number;
  sunrise: number;
  sunset: number;
  /** `false`: der Antwort fehlte ein Feld (es stünde hier als 0) */
  complete?: boolean;
}

export interface PhaseWatch {
  /** Nimmt eine Probe auf; liefert die neue Phase, wenn sie gegenüber einer frischen vorigen Probe gewechselt hat */
  feed(s: PhaseSample): 'day' | 'night' | null;
}

/**
 * Übergang Tag/Nacht: der erste Stand (Start, Serverwechsel, Lücke) wird nur übernommen. Eine unvollständige Probe
 * und eine Uhrzeit von genau 0 (so sähe ein fehlendes Feld aus) verwerfen den Stand, statt als Mitternacht zu gelten.
 */
export function createPhaseWatch(): PhaseWatch {
  let last: { relayId: string; at: number; phase: 'day' | 'night' } | undefined;
  return {
    feed(s) {
      const sane =
        s.complete !== false &&
        s.time !== 0 &&
        [s.time, s.sunrise, s.sunset].every((v) => Number.isFinite(v) && v >= 0 && v <= 24) &&
        s.sunrise < s.sunset;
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

/** Ein Alarm-Push gehört zum Broadcast eines stillen Empfängers (Oil Rig), wenn dieser höchstens so lange zurückliegt */
export const QUIET_WINDOW_MS = 10_000;
/** Kommt der Push vor dem Broadcast, wartet er höchstens so lange auf ihn */
export const PUSH_HOLD_MS = 2_000;

export interface PushGate {
  /** Ein stiller Empfänger hat sich über die Verbindung gemeldet */
  broadcast(relayId: string): void;
  /**
   * Ein Alarm-Push ist da. `decide(true)`: er gehört zu einem stillen Empfänger. Ohne passenden Broadcast kommt
   * `decide(false)` sofort oder, mit `canHold`, nach höchstens `PUSH_HOLD_MS`.
   */
  push(relayId: string, canHold: boolean, decide: (quiet: boolean) => void): void;
  /** Gibt zurückgehaltene Pushes als „nicht still“ frei */
  stop(): void;
}

/**
 * Ordnet Alarm-Pushes den Broadcasts stiller Empfänger zu, nur über die Zeit und nie über den Namen: Ein Push ist
 * still, wenn in den 10 s davor oder (zurückgehalten) in den 2 s danach ein solcher Broadcast kam. Jeder Broadcast
 * deckt höchstens einen Push; alles andere bleibt ein Raid-Alarm.
 */
export function createPushGate(opts: {
  now: () => number;
  /** Ruft `fn` nach `ms` auf und liefert das Abbrechen (Tests ersetzen es) */
  later?: (fn: () => void, ms: number) => () => void;
}): PushGate {
  const later =
    opts.later ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  /** Zeitpunkte noch nicht zugeordneter Broadcasts je Server */
  const credits = new Map<string, number[]>();
  let parked: { relayId: string; decide: (quiet: boolean) => void; cancel: () => void }[] = [];
  return {
    broadcast(relayId) {
      const waiting = parked.find((h) => h.relayId === relayId);
      if (waiting) {
        parked = parked.filter((h) => h !== waiting);
        waiting.cancel();
        return waiting.decide(true);
      }
      credits.set(relayId, [...(credits.get(relayId) ?? []), opts.now()]);
    },
    push(relayId, canHold, decide) {
      const t = opts.now();
      const fresh = (credits.get(relayId) ?? []).filter((at) => t >= at && t - at <= QUIET_WINDOW_MS);
      if (fresh.length > 0) {
        credits.set(relayId, fresh.slice(1));
        return decide(true);
      }
      credits.delete(relayId);
      if (!canHold) return decide(false);
      const entry = {
        relayId,
        decide,
        cancel: later(() => {
          parked = parked.filter((h) => h !== entry);
          decide(false);
        }, PUSH_HOLD_MS),
      };
      parked.push(entry);
    },
    stop() {
      const open = parked;
      parked = [];
      for (const h of open) {
        h.cancel();
        h.decide(false);
      }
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
