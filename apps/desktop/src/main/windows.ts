// Die eigenen Fenster der App (Hauptfenster, Minimap) als kleine reine Funktionen: wer die Brücke rufen darf und
// wer Meldungen bekommt. Ohne Electron testbar; `index.ts` übergibt die gerade bestehenden Fenster.

/** Der Teil eines `BrowserWindow`, der hier zählt */
export interface AppWindow {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

const alive = (w: AppWindow | undefined): w is AppWindow => !!w && !w.isDestroyed();

/**
 * Kommt der Aufruf aus einem der eigenen, noch bestehenden Fenster? Verglichen wird der Absender (`webContents`)
 * mit denen der übergebenen Fenster: ein geschlossenes oder ersetztes Fenster zählt nicht mehr, das Login-Fenster nie.
 */
export function isOwnSender(sender: unknown, windows: (AppWindow | undefined)[]): boolean {
  return sender !== undefined && sender !== null && windows.some((w) => alive(w) && w.webContents === sender);
}

/** Meldung an alle übergebenen, noch bestehenden Fenster */
export function sendToWindows(windows: (AppWindow | undefined)[], channel: string, ...args: unknown[]): void {
  for (const w of windows) if (alive(w)) w.webContents.send(channel, ...args);
}

/** Mindestabstand zweier Meldungen `rc:changed` an die Fenster */
export const CHANGED_BATCH_MS = 150;

/**
 * Sammelt gehäufte Meldungen: die erste geht sofort hinaus, alle weiteren innerhalb von `ms` als eine einzige am
 * Ende der Frist. So lädt die Oberfläche nach einer Änderung ohne Verzug, aber nie öfter als einmal je Frist.
 */
export function createBatcher(
  send: () => void,
  ms = CHANGED_BATCH_MS,
  clock: { now: () => number; later: (fn: () => void, ms: number) => () => void } = {
    now: Date.now,
    later: (fn, wait) => {
      const timer = setTimeout(fn, wait);
      timer.unref();
      return () => clearTimeout(timer);
    },
  },
): { (): void; stop(): void } {
  let last: number | undefined;
  let cancel: (() => void) | undefined;
  let stopped = false;
  const fire = () => {
    cancel = undefined;
    last = clock.now();
    send();
  };
  const trigger = () => {
    if (stopped || cancel) return;
    const t = clock.now();
    // eine zurückgestellte Uhr hält nichts auf
    if (last === undefined || t < last || t - last >= ms) return fire();
    cancel = clock.later(fire, ms - (t - last));
  };
  return Object.assign(trigger, {
    stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
    },
  });
}
