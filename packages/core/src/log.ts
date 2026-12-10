export type Log = (area: string, text: string) => void;

/** Formatiert Zeilen `<ISO-Zeitstempel> <bereich>: <text>` und gibt sie an `write` (ohne Zeilenumbruch). */
export function createLog(write: (line: string) => void, now: () => number = Date.now): Log {
  return (area, text) => write(`${new Date(now()).toISOString()} ${area}: ${text}`);
}

export const log: Log = createLog((line) => process.stdout.write(`${line}\n`));
