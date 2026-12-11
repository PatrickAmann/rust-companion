import { appendFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export const MAX_BYTES = 1_000_000;

/**
 * Schreibt fertige Log-Zeilen in eine Datei im Datenordner. Ist sie größer als 1 MB (beim Start oder im Lauf),
 * wird sie zu `<datei>.1` (eine ältere wird ersetzt): Datei und Vorgänger zusammen bleiben bei rund 2 MB.
 * Schreibfehler stören die App nicht.
 */
export function fileLog(file: string, maxBytes = MAX_BYTES): (line: string) => void {
  let size = 0;
  const rotate = () => {
    try {
      renameSync(file, `${file}.1`);
      size = 0;
    } catch {
      // nicht umbenennbar: in dieselbe Datei weiter
    }
  };
  try {
    size = statSync(file).size;
    if (size > maxBytes) rotate();
  } catch {
    // Datei fehlt noch
  }
  return (line) => {
    try {
      const text = `${line}\n`;
      appendFileSync(file, text);
      size += Buffer.byteLength(text);
      if (size > maxBytes) rotate();
    } catch {
      // Datenordner nicht beschreibbar: ohne Log weiter
    }
  };
}

/**
 * Beschreibt einen unerwarteten Fehler fürs Log, ohne seine Meldung: Meldungen können Pfade, Adressen oder Werte
 * enthalten. Es bleiben die Art (`TypeError`), ein Code (`SQLITE_BUSY`, `ENOENT`) und die obersten Stellen im Code
 * als Dateiname mit Zeile (ohne Ordner: der Pfad der App enthält den Benutzernamen).
 */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) return 'Fehler (kein Error-Objekt)';
  const code = (e as { code?: unknown }).code;
  const frames = (e.stack ?? '')
    .split('\n')
    .map((l) => /\(?([^()\s]+):(\d+):\d+\)?$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .slice(0, 3)
    .map((m) => `${path.basename(m[1]!.replace(/\\/g, '/'))}:${m[2]}`);
  const name = /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
  return [name, typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : '', frames.join(' < ')]
    .filter(Boolean)
    .join(' ');
}
