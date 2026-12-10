import { appendFileSync, renameSync, statSync } from 'node:fs';

const MAX_BYTES = 1_000_000;

/**
 * Schreibt fertige Log-Zeilen in eine Datei im Datenordner. Ist sie beim Start größer als 1 MB,
 * wird sie zu `<datei>.1` (eine ältere wird ersetzt). Schreibfehler stören die App nicht.
 */
export function fileLog(file: string): (line: string) => void {
  try {
    if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
  } catch {
    // Datei fehlt noch
  }
  return (line) => {
    try {
      appendFileSync(file, `${line}\n`);
    } catch {
      // Datenordner nicht beschreibbar: ohne Log weiter
    }
  };
}
