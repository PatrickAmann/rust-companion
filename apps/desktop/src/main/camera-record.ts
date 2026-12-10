// Aufzeichnung echter Kamera-Broadcasts zum Prüfen des Dekodierers (RCP-0036, Felder nach RCP-0040). Nur für die Entwicklung: der
// Hauptprozess schaltet sie nur ungepackt mit `RC_DESKTOP_CAMERA_RECORD=1` ein. Eine Datei je Abo im Datenordner
// (`camera-recordings/`), eine JSON-Zeile je Eintrag. Kennung der Kamera, Servername, Namen und Positionen von
// Spielern stehen nicht darin (nur die Zahl der gemeldeten Objekte je Art). Das Bild selbst zeigt, was die Kamera
// sieht: Aufzeichnungen gehören nicht ins Repo.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Log } from '@rust-companion/core/log.js';
import { applyRays, createRayImage, RayDataError, validSize, type RayImage } from './camera-rays.js';
import type { CameraRecord } from './cameras.js';

/** Höchstens so viele Broadcasts und Bytes je Datei; danach endet die Aufzeichnung dieses Abos */
export const RECORD_MAX_RAYS = 600;
export const RECORD_MAX_BYTES = 20 * 1024 * 1024;

export function recordLine(entry: CameraRecord, at: number): string {
  return JSON.stringify(
    entry.t === 'info' ? { ...entry, at } : { ...entry, at, rayData: Buffer.from(entry.rayData).toString('base64') },
  );
}

/** Schreibt Einträge in den Ordner `dir`; jeder Eintrag `info` beginnt eine neue Datei */
export function createCameraRecorder(dir: string, now: () => number, log: Log): (entry: CameraRecord) => void {
  let file: string | undefined;
  let rays = 0;
  let bytes = 0;
  let files = 0;
  return (entry) => {
    try {
      if (entry.t === 'info') {
        mkdirSync(dir, { recursive: true });
        file = path.join(dir, `kamera-${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${++files}.jsonl`);
        rays = 0;
        bytes = 0;
        log('app', `Kamera-Aufzeichnung: ${file}`);
      } else if (!file || rays >= RECORD_MAX_RAYS || bytes >= RECORD_MAX_BYTES) return;
      else rays++;
      const line = `${recordLine(entry, now())}\n`;
      bytes += line.length;
      appendFileSync(file!, line);
    } catch (e) {
      file = undefined;
      log('app', `Kamera-Aufzeichnung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

/**
 * Spielt eine Aufzeichnung ab: liefert das Bild nach allen Broadcasts (oder nach den ersten `limit`) und die Zahl der
 * Broadcasts, die sich nicht lesen ließen (`bad`). `undefined`, wenn die Datei nicht mit brauchbaren Maßen beginnt.
 * Zum Vergleichen mit dem Spiel und für Tests.
 */
export function replayRecording(
  text: string,
  limit = Infinity,
): { image: RayImage; rays: number; bad: number } | undefined {
  let image: RayImage | undefined;
  let rays = 0;
  let bad = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.t === 'info') {
      if (image || !validSize(entry.width, entry.height)) continue;
      image = createRayImage(entry.width as number, entry.height as number);
    } else if (entry.t === 'rays' && image && rays < limit && typeof entry.rayData === 'string') {
      rays++;
      try {
        applyRays(
          image,
          Number(entry.sampleOffset ?? 0),
          new Uint8Array(Buffer.from(entry.rayData, 'base64')),
          typeof entry.sampleCount === 'number' ? entry.sampleCount : undefined,
        );
      } catch (e) {
        if (!(e instanceof RayDataError)) throw e;
        bad++;
      }
    }
  }
  return image && { image, rays, bad };
}
