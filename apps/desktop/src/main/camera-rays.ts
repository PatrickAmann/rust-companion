// Bild einer Rust+-Kamera aus den Strahlen der Broadcasts `cameraRays` (`AppCameraRays.rayData`).
//
// Das Verfahren (Reihenfolge der Bildpunkte, Entpacken der Strahlen, Farben) ist nach TypeScript übertragen aus
// `camera.js` von rustplus.js 2.5.0 (https://github.com/liamcottle/rustplus.js), Copyright (c) Liam Cottle,
// MIT-Lizenz: Lizenztext in `camera-rays.LICENSE` neben dieser Datei (derselbe Text liegt der App als
// `proto/LICENSE-rustplus` bei). Statt `jimp` entsteht ein RGBA-Feld; ein Bild bleibt über die Broadcasts hinweg
// bestehen, statt je Bild die letzten zehn Broadcasts neu zu rechnen.
//
// Nicht übernommen: `entities` (Spieler, Bäume) zeichnet auch das Original nicht ein.

/**
 * Größtes Bild, das die App rechnet (Bildpunkte); Rust+ meldet die Maße in `AppCameraInfo`. Bewusst knapp, bis die
 * Maße echter Kameras bekannt sind: ein Bild geht mit 4 Bytes je Bildpunkt über die Brücke (höchstens 410 kB).
 */
export const CAMERA_MAX_PIXELS = 320 * 320;
/** Größte Kantenlänge (die Positionen stehen in einem `Int16Array`) */
export const CAMERA_MAX_SIDE = 1024;

export interface RayImage {
  width: number;
  height: number;
  /** RGBA, Zeile 0 oben; noch nicht empfangene Bildpunkte sind durchsichtig (0) */
  rgba: Uint8Array;
}

export function validSize(width: unknown, height: unknown): boolean {
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= CAMERA_MAX_SIDE &&
    height <= CAMERA_MAX_SIDE &&
    width * height <= CAMERA_MAX_PIXELS
  );
}

/** Zufallsfolge des Originals (`IndexGenerator`), mit der Rust die Reihenfolge der Bildpunkte mischt */
class IndexGenerator {
  private state: number;
  constructor(seed: number) {
    this.state = seed | 0;
    this.nextState();
  }
  nextInt(max: number): number {
    let t = ((this.nextState() * (max | 0)) / 4294967295) | 0;
    if (t < 0) t = max + t - 1;
    return t | 0;
  }
  private nextState(): number {
    let e = this.state;
    const t = e;
    e = (e ^ ((e << 13) | 0)) | 0;
    e = (e ^ ((e >>> 17) | 0)) | 0;
    e = (e ^ ((e << 5) | 0)) | 0;
    this.state = e;
    return t >= 0 ? t : 4294967295 + t - 1;
  }
}

let cached: { width: number; height: number; positions: Int16Array } | undefined;

/**
 * Reihenfolge, in der der Server die Bildpunkte schickt: Paare (x, y), Zeile 0 unten. Gemischt mit festem
 * Startwert 1337 wie im Original; je Bildgröße einmal gerechnet (die letzte Größe bleibt gemerkt).
 */
export function samplePositions(width: number, height: number): Int16Array {
  if (cached && cached.width === width && cached.height === height) return cached.positions;
  if (!validSize(width, height)) throw new RangeError('Bildgröße nicht unterstützt');
  const positions = new Int16Array(width * height * 2);
  for (let w = 0, y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      positions[w++] = x;
      positions[w++] = y;
    }
  }
  const generator = new IndexGenerator(1337);
  for (let r = width * height - 1; r >= 1; r--) {
    const c = 2 * r;
    const i = 2 * generator.nextInt(r + 1);
    const px = positions[c]!;
    const py = positions[c + 1]!;
    positions[c] = positions[i]!;
    positions[c + 1] = positions[i + 1]!;
    positions[i] = px;
    positions[i + 1] = py;
  }
  cached = { width, height, positions };
  return positions;
}

export function createRayImage(width: number, height: number): RayImage {
  if (!validSize(width, height)) throw new RangeError('Bildgröße nicht unterstützt');
  return { width, height, rgba: new Uint8Array(width * height * 4) };
}

/** Farbe je Material (Anteile von Rot, Grün, Blau), wie im Original */
const COLOURS: readonly (readonly [number, number, number])[] = [
  [0.5, 0.5, 0.5],
  [0.8, 0.7, 0.7],
  [0.3, 0.7, 1],
  [0.6, 0.6, 0.6],
  [0.7, 0.7, 0.7],
  [0.8, 0.6, 0.4],
  [1, 0.4, 0.4],
  [1, 0.1, 0.1],
];
const SKY = [208, 230, 252] as const;
const lookback = new Int32Array(64 * 3);

/**
 * Trägt die Strahlen eines Broadcasts in das Bild ein und liefert die Zahl der gesetzten Bildpunkte.
 * `sampleOffset` ist die Stelle in der gemischten Reihenfolge, an der der Broadcast beginnt.
 * Je Strahl stehen Entfernung (10 Bit), Ausrichtung zur Kamera (6 Bit, bestimmt die Helligkeit) und Material in
 * 1 bis 4 Bytes; kurze Formen verweisen auf einen der 64 zuletzt gemerkten Strahlen.
 */
export function applyRays(image: RayImage, sampleOffset: number, rayData: Uint8Array): number {
  const { width, height, rgba } = image;
  if (!Number.isInteger(sampleOffset) || sampleOffset < 0) return 0;
  const positions = samplePositions(width, height);
  const total = 2 * width * height;
  let offset = 2 * sampleOffset;
  let pointer = 0;
  let written = 0;
  lookback.fill(0);
  const end = rayData.length - 1;
  // ein Broadcast trägt höchstens ein ganzes Bild: was darüber hinausgeht, wird nicht mehr gelesen
  const limit = width * height;
  while (pointer < end && written < limit) {
    let t: number;
    let r: number;
    let i: number;
    const n = rayData[pointer++]!;
    if (n === 255) {
      const l = rayData[pointer++] ?? 0;
      const o = rayData[pointer++] ?? 0;
      const s = rayData[pointer++] ?? 0;
      t = (l << 2) | (o >> 6);
      r = 63 & o;
      i = s;
      const u = ((3 * ((t / 128) | 0) + 5 * ((r / 16) | 0) + 7 * i) & 63) * 3;
      lookback[u] = t;
      lookback[u + 1] = r;
      lookback[u + 2] = i;
    } else {
      const c = 192 & n;
      const u = (63 & n) * 3;
      if (c === 0) {
        t = lookback[u]!;
        r = lookback[u + 1]!;
        i = lookback[u + 2]!;
      } else if (c === 64) {
        const g = rayData[pointer++] ?? 0;
        t = lookback[u]! + ((g >> 3) - 15);
        r = lookback[u + 1]! + ((7 & g) - 3);
        i = lookback[u + 2]!;
      } else if (c === 128) {
        t = lookback[u]! + ((rayData[pointer++] ?? 0) - 127);
        r = lookback[u + 1]!;
        i = lookback[u + 2]!;
      } else {
        const a = rayData[pointer++] ?? 0;
        const f = rayData[pointer++] ?? 0;
        t = (a << 2) | (f >> 6);
        r = 63 & f;
        i = 63 & n;
        const d = ((3 * ((t / 128) | 0) + 5 * ((r / 16) | 0) + 7 * i) & 63) * 3;
        lookback[d] = t;
        lookback[d + 1] = r;
        lookback[d + 2] = i;
      }
    }
    offset %= total;
    const x = positions[offset++]!;
    const y = positions[offset++]!;
    // Zeile 0 der Strahlen ist unten
    const at = ((height - 1 - y) * width + x) * 4;
    if (t === 1023 && r === 0 && i === 0) {
      rgba[at] = SKY[0];
      rgba[at + 1] = SKY[1];
      rgba[at + 2] = SKY[2];
    } else {
      // unbekanntes Material (das Original kennt acht): wie Material 0
      const colour = COLOURS[i] ?? COLOURS[0]!;
      const alignment = r / 63;
      // Nachkommastellen fallen weg (wie beim Zusammensetzen der Farbe im Original)
      rgba[at] = alignment * colour[0] * 255;
      rgba[at + 1] = alignment * colour[1] * 255;
      rgba[at + 2] = alignment * colour[2] * 255;
    }
    rgba[at + 3] = 255;
    written++;
  }
  return written;
}

/** Ein Strahl für `encodeRays`: Entfernung 0…1023, Ausrichtung 0…63, Material 0…7 */
export interface RaySample {
  distance: number;
  alignment: number;
  material: number;
}

/** Himmel: größte Entfernung ohne Ausrichtung und Material */
export const SKY_SAMPLE: RaySample = { distance: 1023, alignment: 0, material: 0 };

/**
 * Packt Strahlen in der ausführlichen Drei-Byte-Form (Gegenstück zu `applyRays`; für Probe-Daten und Tests).
 * Ein Füllbyte am Ende gleicht aus, dass der Dekodierer das letzte Byte nie als Anfang eines Strahls liest.
 */
export function encodeRays(samples: readonly RaySample[]): Uint8Array {
  const out = new Uint8Array(samples.length * 3 + 1);
  let w = 0;
  for (const s of samples) {
    const t = Math.min(1023, Math.max(0, Math.trunc(s.distance)));
    const r = Math.min(63, Math.max(0, Math.trunc(s.alignment)));
    out[w++] = 192 | Math.min(7, Math.max(0, Math.trunc(s.material)));
    out[w++] = t >> 2;
    out[w++] = ((t & 3) << 6) | r;
  }
  return out;
}

/** Verkleinert ein Bild durch Auslassen auf höchstens `maxPixels` Bildpunkte (Vorschaubild) */
export function shrink(image: RayImage, maxPixels: number): RayImage {
  const step = Math.max(1, Math.ceil(Math.sqrt((image.width * image.height) / maxPixels)));
  if (step === 1) return { width: image.width, height: image.height, rgba: image.rgba.slice() };
  const width = Math.max(1, Math.floor(image.width / step));
  const height = Math.max(1, Math.floor(image.height / step));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * step * image.width + x * step) * 4;
      rgba.set(image.rgba.subarray(from, from + 4), (y * width + x) * 4);
    }
  }
  return { width, height, rgba };
}
