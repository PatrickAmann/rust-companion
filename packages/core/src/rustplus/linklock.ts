// RCP-0069: Nach einer Ablehnung durch Facepunch (HTTP 423/429) nimmt die Kopplung eine Zeit lang keinen Versuch an.
import { RustPlusError } from './ports.js';

export interface LinkLockState {
  /** ms seit Epoche: bis dahin kein Versuch */
  until: number;
  /** Ablehnungen in Folge */
  count: number;
}

export const LINK_LOCK_BASE_MS = 30 * 60_000;
export const LINK_LOCK_MAX_MS = 6 * 3_600_000;
export const LINK_LOCK_RETRY_AFTER_MAX_MS = 24 * 3_600_000;
const LOCK_STATUSES = [423, 429];

export interface LinkLock {
  /** Ende der Sperre (ms seit Epoche); `null`: keine */
  until(): number | null;
  /** Wertet einen Fehler von Facepunch aus; sperrt bei 423/429 und liefert dann das Ende, sonst `null` */
  rejected(error: unknown): number | null;
  /** Eine Kopplung ist gelungen: die Folge beginnt neu */
  cleared(): void;
}

function valid(s: LinkLockState | null): LinkLockState | null {
  if (!s || typeof s !== 'object') return null;
  const { until, count } = s;
  if (!Number.isFinite(until) || !Number.isInteger(count) || count < 1) return null;
  return { until, count };
}

export function createLinkLock(o: {
  now: () => number;
  load: () => LinkLockState | null;
  save: (s: LinkLockState | null) => void;
}): LinkLock {
  let state: LinkLockState | null = null;
  try {
    state = valid(o.load());
  } catch {
    state = null;
  }
  return {
    until() {
      // ein Ende weiter weg als die längste Sperre kann nur eine verstellte Uhr sein
      if (!state || state.until <= o.now() || state.until - o.now() > LINK_LOCK_RETRY_AFTER_MAX_MS) return null;
      return state.until;
    },
    rejected(error) {
      if (!(error instanceof RustPlusError)) return null;
      const status = error.info?.status;
      if (status === undefined || !LOCK_STATUSES.includes(status)) return null;
      const count = (state?.count ?? 0) + 1;
      const step = Math.min(LINK_LOCK_BASE_MS * 2 ** Math.min(count - 1, 10), LINK_LOCK_MAX_MS);
      const asked = Math.min(error.info?.retryAfterMs ?? 0, LINK_LOCK_RETRY_AFTER_MAX_MS);
      state = { until: o.now() + Math.max(step, asked), count };
      o.save(state);
      return state.until;
    },
    cleared() {
      if (!state) return;
      state = null;
      o.save(null);
    },
  };
}

/** Wartezeit in Worten, aufgerundet: „in 30 Minuten“, „in 2 Stunden“ */
export function waitText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 90) return `in ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'}`;
  const hours = Math.ceil(minutes / 60);
  return `in ${hours} Stunden`;
}

/** Fester Satz für die Antwort an den Nutzer; `ms`: verbleibende Wartezeit */
export function lockText(ms: number): string {
  return `Facepunch nimmt gerade keine Registrierung an. Nächster Versuch frühestens ${waitText(ms)}; weitere Versuche können die Sperre verlängern.`;
}
