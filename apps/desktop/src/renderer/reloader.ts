// Gebremstes Neuladen (RCP-0045): höchstens alle `minMs` und nie überlappend. Ohne DOM und ohne Brücke, damit es
// sich allein prüfen lässt; `changed.ts` hängt es an `rc:changed`.

/** Mindestabstand zweier Ladevorgänge, die eine Meldung des Hauptprozesses auslöst */
export const CHANGED_MIN_MS = 300;

export interface ReloadClock {
  now: () => number;
  later: (fn: () => void, ms: number) => () => void;
}

const realClock: ReloadClock = {
  now: Date.now,
  later: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Baut den Auslöser: Der erste Aufruf lädt sofort; weitere innerhalb von `minMs` oder während ein Ladevorgang
 * läuft, werden zu einem einzigen danach. `load` darf ein Promise liefern (dann überlappt nichts); ein Fehler
 * darin hält nichts auf. `stop()` verwirft Ausstehendes.
 */
export function createReloader(
  load: () => unknown,
  minMs = CHANGED_MIN_MS,
  clock: ReloadClock = realClock,
): { trigger: () => void; stop: () => void } {
  let last: number | undefined;
  let running = false;
  let again = false;
  let cancel: (() => void) | undefined;
  let stopped = false;

  const run = () => {
    cancel = undefined;
    if (stopped) return;
    running = true;
    last = clock.now();
    const done = () => {
      running = false;
      if (again) {
        again = false;
        trigger();
      }
    };
    let result: unknown;
    try {
      result = load();
    } catch {
      return done();
    }
    void Promise.resolve(result).then(done, done);
  };
  const trigger = () => {
    if (stopped || cancel) return;
    if (running) return void (again = true);
    const t = clock.now();
    // eine zurückgestellte Uhr hält nichts auf
    const wait = last === undefined || t < last ? 0 : minMs - (t - last);
    if (wait <= 0) return run();
    cancel = clock.later(run, wait);
  };
  return {
    trigger,
    stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  };
}
