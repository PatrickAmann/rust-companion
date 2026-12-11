// Eigene Timer: laufen im Hauptprozess, die Endzeit steht in der Datenbank (Tabelle `timers`) und übersteht einen Neustart.
import { asc, eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { timers as timerTable } from '@rust-companion/core/db/schema.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { TimerSummary } from '../shared/api.js';

export const TIMER_LIMIT = 20;
/** Davon höchstens so viele aus dem Teamchat (`by` gesetzt): das Team kann die Liste des Nutzers nicht füllen */
export const CHAT_TIMER_LIMIT = 5;
export const TIMER_NAME_MAX = 40;
export const TIMER_MINUTES_MAX = 1440;
/** Ab dieser Verspätung gilt ein Timer als „abgelaufen, während die App aus war“ */
export const LATE_MS = 60_000;
/** Höchstens so lange schläft der Wecker am Stück (Uhr kann springen: Ruhezustand, Zeitumstellung) */
const SLEEP_MAX_MS = 30_000;
const SLEEP_MIN_MS = 20;

export type TimerResult = { ok: true; timer: TimerSummary } | { ok: false; text: string };

export interface Timers {
  /** Prüft sofort (abgelaufene Timer aus der Zeit vor dem Start) und stellt den Wecker */
  start(): void;
  stop(): void;
  create(relayId: string, name: string, ms: number, by: string | null): TimerResult;
  cancel(id: number): TimerSummary | undefined;
  /** Laufende Timer, der nächste zuerst */
  list(): TimerSummary[];
  /** Meldet fällige Timer; der Wecker ruft es auf, Tests mit eigener Uhr auch */
  check(): void;
}

export function createTimers(opts: {
  db: Db;
  now: () => number;
  /** `late`: die Endzeit liegt mehr als eine Minute zurück (App war aus) */
  onExpire: (timer: TimerSummary, late: boolean) => void;
  /** Fehler eines Rückrufs; der Timer ist dann trotzdem erledigt */
  onError?: (e: unknown) => void;
}): Timers {
  const { db, now, onExpire } = opts;
  let wake: NodeJS.Timeout | undefined;
  let running = false;

  const list = (): TimerSummary[] =>
    db.select().from(timerTable).orderBy(asc(timerTable.endsAt), asc(timerTable.id)).all();

  function arm(): void {
    clearTimeout(wake);
    wake = undefined;
    if (!running) return;
    const next = list()[0];
    if (!next) return;
    const delay = Math.min(SLEEP_MAX_MS, Math.max(SLEEP_MIN_MS, next.endsAt - now()));
    wake = setTimeout(check, delay);
    wake.unref();
  }

  function check(): void {
    try {
      const t = now();
      for (const timer of list()) {
        if (timer.endsAt > t) break;
        db.delete(timerTable).where(eq(timerTable.id, timer.id)).run();
        // ein Fehler beim Melden darf weder die übrigen Timer noch den Wecker aufhalten
        try {
          onExpire(timer, t - timer.endsAt > LATE_MS);
        } catch (e) {
          opts.onError?.(e);
        }
      }
    } catch (e) {
      // z. B. die Datenbank: der Wecker läuft aus einem Zeitgeber, ein Wurf wäre dort eine unbehandelte Ausnahme
      opts.onError?.(e);
    } finally {
      try {
        arm();
      } catch (e) {
        opts.onError?.(e);
        // der Wecker ließ sich nicht stellen: später noch einmal versuchen
        if (running) {
          wake = setTimeout(check, SLEEP_MAX_MS);
          wake.unref();
        }
      }
    }
  }

  return {
    start() {
      running = true;
      check();
    },
    stop() {
      running = false;
      clearTimeout(wake);
      wake = undefined;
    },
    create(relayId, rawName, ms, by) {
      const name = printable(rawName, TIMER_NAME_MAX + 1) || 'Timer';
      if (name.length > TIMER_NAME_MAX)
        return { ok: false, text: `Name zu lang (höchstens ${TIMER_NAME_MAX} Zeichen).` };
      if (!Number.isFinite(ms) || ms <= 0 || ms > TIMER_MINUTES_MAX * 60_000) {
        return { ok: false, text: `Dauer: 1 bis ${TIMER_MINUTES_MAX} Minuten.` };
      }
      const running = list();
      if (running.length >= TIMER_LIMIT) return { ok: false, text: `Höchstens ${TIMER_LIMIT} Timer gleichzeitig.` };
      if (by !== null && running.filter((x) => x.by !== null).length >= CHAT_TIMER_LIMIT) {
        return { ok: false, text: `Höchstens ${CHAT_TIMER_LIMIT} Timer aus dem Teamchat gleichzeitig.` };
      }
      const t = now();
      const timer = db
        .insert(timerTable)
        .values({ relayId, name, createdAt: t, endsAt: t + Math.round(ms), by })
        .returning()
        .get();
      arm();
      return { ok: true, timer };
    },
    cancel(id) {
      const timer = db.select().from(timerTable).where(eq(timerTable.id, id)).get();
      if (!timer) return undefined;
      db.delete(timerTable).where(eq(timerTable.id, id)).run();
      arm();
      return timer;
    },
    list,
    check,
  };
}
