// Bild einer Rust+-Kamera aus den Strahlen der Broadcasts `cameraRays` (`AppCameraRays.rayData`), Kamera-Protokoll
// Version 1 (Rust-Server ab Build 27096015, Dezember 2026; RCP-0040).
//
// Abtastmuster (`samplePattern`), Dekodierer (`decodeRays`: Bereichskodierer mit Nachbar-Vorhersage und die
// unverdichtete Form „stored“) und Einfärbung sind nach TypeScript übertragen aus `SamplePattern.cs`,
// `RayDataDecoder.cs` und `CameraRenderer.cs` von RustPlusApi (https://github.com/HandyS11/RustPlusApi, Ordner
// `src/RustPlusApi.Camera`, Commit 0501b2a169d8e688b30c8fda545b0bbbee7d7e5d), Copyright (c) 2024 Clergue Valentin,
// MIT-Lizenz: Lizenztext in `camera-rays.LICENSE-rustplusapi` neben dieser Datei. Die Farbtabelle stammt dort wie
// hier aus `camera.js` von rustplus.js (Copyright (c) Liam Cottle, MIT, `camera-rays.LICENSE`).
//
// Statt eines PNG entsteht ein RGBA-Feld, das über die Broadcasts hinweg bestehen bleibt. Die Daten kommen vom Server
// und sind fremde Eingaben: was ein richtiger Kodierer nicht erzeugt, wirft `RayDataError`; jede Schleife ist durch
// die Zahl der Strahlen begrenzt, und ein Broadcast wird erst ganz dekodiert, bevor er das Bild ändert.
//
// Nicht übernommen: Spieler (`entities`), Bäume (`cameraTrees`) und die Objekte der Version 2 (`cameraView`).
//
// RCP-0049: `applyRays` legt auf Wunsch zusätzlich die Strahlen selbst ab (3 Bytes je Bildpunkt); daraus zeichnet
// `shared/camera-paint.ts` das Bild „Klar“. Das RGBA-Feld hier bleibt das Bild „Original“.

/**
 * Größtes Bild, das die App rechnet (Bildpunkte); Rust+ meldet die Maße in `AppCameraInfo` (echte Kameras laut den
 * Aufzeichnungen der Quelle: 320 × 180). Ein Bild geht mit 4 Bytes je Bildpunkt über die Brücke (höchstens 410 kB).
 */
export const CAMERA_MAX_PIXELS = 320 * 320;
/** Größte Kantenlänge */
export const CAMERA_MAX_SIDE = 1024;

export interface RayImage {
  width: number;
  height: number;
  /** RGBA, Zeile 0 oben; noch nicht empfangene Bildpunkte sind durchsichtig (0) */
  rgba: Uint8Array;
}

/** `rayData` ist nichts, was der Kodierer des Servers erzeugt (abgeschnitten, unbekannte Form, Werte außer Bereich) */
export class RayDataError extends Error {}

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

// ---- Abtastmuster (`SamplePattern.cs`, dort nach `RaycastSamplePositionsJob` des Servers) ----

const TILE_WIDTH = 4;
const TILE_HEIGHT = 5;
const PHASES = 20;
const PHASE_X = [0, 2, 2, 0, 1, 3, 1, 3, 1, 3, 0, 2, 1, 3, 0, 2, 0, 1, 2, 3];
const PHASE_Y = [0, 2, 0, 2, 1, 1, 3, 3, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4];

/**
 * Reihenfolge, in der der Server seine Strahlen wirft: Das Bild ist in Kacheln von 4 × 5 Bildpunkten geteilt, und
 * jede von 20 Phasen besucht in jeder Kachel eine feste Stelle, Kachel für Kachel, zeilenweise. Die Broadcasts
 * laufen diesen Kreis fortlaufend ab.
 */
export interface SamplePattern {
  width: number;
  height: number;
  /** Kacheln je Zeile */
  tilesX: number;
  /** Kacheln im Bild, also Strahlen je Phase */
  tilesPerPhase: number;
  /** Länge des ganzen Kreises (`tilesPerPhase` × 20, samt Füllstellen) */
  cycleLength: number;
  /** Bildpunkt (`y * width + x`, Zeile 0 unten) je Stelle des Kreises; -1, wo eine Kachel über das Bild hinausragt */
  pixels: Int32Array;
}

let cached: SamplePattern | undefined;

/** Abtastmuster einer Bildgröße; je Größe einmal gerechnet (die letzte bleibt gemerkt) */
export function samplePattern(width: number, height: number): SamplePattern {
  if (cached && cached.width === width && cached.height === height) return cached;
  if (!validSize(width, height)) throw new RangeError('Bildgröße nicht unterstützt');
  const tilesX = Math.floor((width + TILE_WIDTH - 1) / TILE_WIDTH);
  const tilesPerPhase = tilesX * Math.floor((height + TILE_HEIGHT - 1) / TILE_HEIGHT);
  const pixels = new Int32Array(tilesPerPhase * PHASES);
  let index = 0;
  for (let phase = 0; phase < PHASES; phase++) {
    for (let tile = 0; tile < tilesPerPhase; tile++) {
      const x = (tile % tilesX) * TILE_WIDTH + PHASE_X[phase]!;
      const y = Math.floor(tile / tilesX) * TILE_HEIGHT + PHASE_Y[phase]!;
      pixels[index++] = x < width && y < height ? y * width + x : -1;
    }
  }
  cached = { width, height, tilesX, tilesPerPhase, cycleLength: pixels.length, pixels };
  return cached;
}

// ---- Dekodierer (`RayDataDecoder.cs`, dort das Gegenstück zu `RaycastOutputRangeCodeJob` des Servers) ----

/** Ein Strahl, der nichts trifft: Entfernung 1023, Ausrichtung 0, Material 0 (gepackt wie alle Strahlen) */
export const SKY_RAY = 1023 << 16;

const RANGE_CODED_MODE = 0;
const STORED_MODE = 1;
const MAX_DISTANCE = 1023;
const MAX_ALIGNMENT = 63;
/** Längster Gamma-Vorspann eines gültigen Stroms: Entfernungen (höchstens 1023) brauchen höchstens 10 Bits */
const MAX_GAMMA_BITS = 10;

const CLASS_SKY = 8;
const CLASS_ESCAPE = 9;
const CLASS_NONE = 10;

// Nummern der Kontexte wie beim Server
const COPY_UP_CONTEXTS = 242;
const CLASS_CONTEXTS = 363;
const DISTANCE_ZERO_CONTEXTS = 2299;
const DISTANCE_SIGN_CONTEXTS = 2619;
const DISTANCE_GAMMAS = 2699;
const DISTANCE_DIRECT_GAMMAS = 5259;
const ALIGNMENT_ZERO_CONTEXTS = 6059;
const ALIGNMENT_SIGN_CONTEXTS = 6079;
const ALIGNMENT_GAMMAS = 6089;
const ALIGNMENT_TREES = 6889;
const PROBABILITY_COUNT = 7593;
const GAMMA_SIZE = 80;

const PROBABILITY_BITS = 12;
const PROBABILITY_ONE = 1 << PROBABILITY_BITS;
const ADAPT_SHIFT = 4;
const TOP = 1 << 24;

/** Gepackter Strahl: `Entfernung << 16 | Ausrichtung << 8 | Material` */
export const packRay = (distance: number, alignment: number, material: number): number =>
  (distance << 16) | (alignment << 8) | material;
const distanceOf = (ray: number): number => ray >> 16;
const alignmentOf = (ray: number): number => (ray >> 8) & MAX_ALIGNMENT;
const classOf = (ray: number): number => {
  if (ray === SKY_RAY) return CLASS_SKY;
  const material = ray & 0xff;
  return material >= 8 ? CLASS_ESCAPE : material;
};

/**
 * Die lesende Hälfte des adaptiven binären Bereichskodierers des Servers (Art LZMA). `code` und `range` sind im
 * Original `uint`: hier Zahlen von 0 bis 2^32 - 1, nach jedem Schieben mit `>>> 0` zurück in diesen Bereich.
 */
class RangeDecoder {
  private readonly probabilities = new Uint16Array(PROBABILITY_COUNT).fill(PROBABILITY_ONE / 2);
  private code = 0;
  /** Nächstes Byte; Byte 0 ist die Kennung der Form und zugleich das erste Byte des Kodierers */
  private position = 1;
  private range = 0xffffffff;

  constructor(private readonly data: Uint8Array) {
    for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | this.nextByte()) >>> 0;
  }

  bit(context: number): boolean {
    const probability = this.probabilities[context]!;
    // (range >>> 12) < 2^20 und probability < 2^12: das Produkt bleibt unter 2^32
    const bound = (this.range >>> PROBABILITY_BITS) * probability;
    let one: boolean;
    if (this.code < bound) {
      this.range = bound;
      this.probabilities[context] = probability + ((PROBABILITY_ONE - probability) >> ADAPT_SHIFT);
      one = false;
    } else {
      this.code -= bound;
      this.range -= bound;
      this.probabilities[context] = probability - (probability >> ADAPT_SHIFT);
      one = true;
    }
    this.normalize();
    return one;
  }

  direct(bits: number): number {
    let value = 0;
    for (let i = 0; i < bits; i++) {
      this.range >>>= 1;
      let bit = 0;
      if (this.code >= this.range) {
        this.code -= this.range;
        bit = 1;
      }
      value = (value << 1) | bit;
      this.normalize();
    }
    return value;
  }

  tree(contexts: number, bits: number): number {
    let node = 1;
    for (let i = 0; i < bits; i++) node = (node << 1) | (this.bit(contexts + node) ? 1 : 0);
    return node - (1 << bits);
  }

  /**
   * Elias-Gamma-Code von `Wert + 1`: die Bitlänge unär, dann die Bits unter der führenden Eins (die ersten beiden
   * über Kontexte, der Rest direkt).
   */
  gamma(contexts: number): number {
    let bits = 0;
    while (this.bit(contexts + bits)) {
      if (++bits > MAX_GAMMA_BITS) throw new RayDataError(`Gamma-Code länger als ${MAX_GAMMA_BITS} Bits`);
    }
    const group = contexts + 16 + bits * 4;
    let value = 1;
    for (let k = 0; k < bits; k++) {
      const bit = k === 0 ? this.bit(group) : k === 1 ? this.bit(group + 1 + (value & 1)) : this.direct(1) === 1;
      value = (value << 1) | (bit ? 1 : 0);
    }
    return value - 1;
  }

  private normalize(): void {
    while (this.range < TOP) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this.nextByte()) >>> 0;
    }
  }

  /** Ein richtiger Strom wird nie über sein Ende hinaus gelesen: fehlt ein Byte, sind die Daten abgeschnitten */
  private nextByte(): number {
    if (this.position >= this.data.length) throw new RayDataError('Strahlendaten enden vor dem letzten Strahl');
    return this.data[this.position++]!;
  }
}

const activityOf = (difference: number): number =>
  difference <= 2
    ? difference
    : difference <= 4
      ? 3
      : difference <= 8
        ? 4
        : difference <= 16
          ? 5
          : difference <= 64
            ? 6
            : 7;

/** Kantenerkennung über den Median: liegt der Nachbar links oben außerhalb von links/oben, gilt der fernere Nachbar */
function median(left: number, up: number, upLeft: number): number {
  if (upLeft >= Math.max(left, up)) return Math.min(left, up);
  return upLeft <= Math.min(left, up) ? Math.max(left, up) : left + up - upLeft;
}

function checkRange(value: number, max: number, name: string): void {
  if (value < 0 || value > max) throw new RayDataError(`${name} ${value} außerhalb des Bereichs`);
}

/** Ein Strahl, dessen Material 8 oder größer ist: Entfernung, Ausrichtung und Material stehen unverändert da */
function decodeEscaped(decoder: RangeDecoder): number {
  const distance = decoder.direct(10);
  const alignment = decoder.direct(6);
  return packRay(distance, alignment, decoder.direct(8));
}

/** Dekodiert einen Strahl; `left` und `up` sind die Stellen seiner Nachbarn links und oben in `rays` oder -1 */
function decodeRay(decoder: RangeDecoder, rays: Int32Array, left: number, up: number): number {
  const leftClass = left >= 0 ? classOf(rays[left]!) : CLASS_NONE;
  const upClass = up >= 0 ? classOf(rays[up]!) : CLASS_NONE;
  const neighbours = leftClass * 11 + upClass;

  if (left >= 0) {
    const leftIsUp = up >= 0 && rays[left] === rays[up];
    if (decoder.bit(neighbours * 2 + (leftIsUp ? 1 : 0))) return rays[left]!;
    if (up >= 0 && !leftIsUp && decoder.bit(COPY_UP_CONTEXTS + neighbours)) return rays[up]!;
  }

  const rayClass = decoder.tree(CLASS_CONTEXTS + neighbours * 16, 4);
  if (rayClass === CLASS_ESCAPE) return decodeEscaped(decoder);
  if (rayClass === CLASS_SKY) return SKY_RAY;
  if (rayClass > CLASS_ESCAPE) throw new RayDataError(`Ungültige Klasse ${rayClass}`);

  // ab hier ist die Klasse das Material (0 bis 7)
  const fromLeft = left >= 0 && leftClass === rayClass;
  const fromUp = up >= 0 && upClass === rayClass;
  const leftBucket = left >= 0 ? 2 : 3;

  // Vorhersage der Entfernung aus den Nachbarn gleicher Klasse; `activity` wählt den Kontext der Abweichung
  let predicted = -1;
  let activity = 0;
  if (fromLeft && fromUp) {
    const leftDistance = distanceOf(rays[left]!);
    const upDistance = distanceOf(rays[up]!);
    // es gibt einen linken Nachbarn, also hat auch der obere einen
    const upLeft = up - 1;
    predicted =
      upLeft >= 0 && classOf(rays[upLeft]!) === rayClass
        ? median(leftDistance, upDistance, distanceOf(rays[upLeft]!))
        : (leftDistance + upDistance) >> 1;
    activity = activityOf(Math.abs(leftDistance - upDistance));
  } else if (fromLeft) {
    predicted = distanceOf(rays[left]!);
    activity = 3;
  } else if (fromUp) {
    predicted = distanceOf(rays[up]!);
    activity = 1 + leftBucket;
  }

  let distance: number;
  if (predicted < 0) {
    distance = decoder.gamma(DISTANCE_DIRECT_GAMMAS + rayClass * GAMMA_SIZE);
  } else if (decoder.bit(DISTANCE_ZERO_CONTEXTS + (rayClass * 8 + activity) * 4 + leftBucket)) {
    const negative = decoder.bit(DISTANCE_SIGN_CONTEXTS + rayClass * 8 + activity);
    const magnitude = decoder.gamma(DISTANCE_GAMMAS + (activity * 4 + leftBucket) * GAMMA_SIZE) + 1;
    distance = predicted + (negative ? -magnitude : magnitude);
  } else {
    distance = predicted;
  }
  checkRange(distance, MAX_DISTANCE, 'Entfernung');

  let alignment: number;
  if (!fromLeft && !fromUp) {
    alignment = decoder.tree(ALIGNMENT_TREES + rayClass * 64, 6);
  } else {
    alignment =
      fromLeft && fromUp
        ? (alignmentOf(rays[left]!) + alignmentOf(rays[up]!) + 1) >> 1
        : alignmentOf(rays[fromLeft ? left : up]!);
    if (decoder.bit(ALIGNMENT_ZERO_CONTEXTS + rayClass * 2 + (distance === predicted ? 1 : 0))) {
      const negative = decoder.bit(ALIGNMENT_SIGN_CONTEXTS + rayClass);
      const magnitude = decoder.gamma(ALIGNMENT_GAMMAS + rayClass * GAMMA_SIZE) + 1;
      alignment += negative ? -magnitude : magnitude;
      checkRange(alignment, MAX_ALIGNMENT, 'Ausrichtung');
    }
  }
  return packRay(distance, alignment, rayClass);
}

function checkCount(count: number, pattern: SamplePattern): number {
  if (!Number.isInteger(count) || count < 0 || count > pattern.cycleLength) {
    throw new RayDataError(`Zahl der Strahlen ${count} außerhalb von 0 bis ${pattern.cycleLength}`);
  }
  return count;
}

/**
 * Dekodiert die Strahlen eines Broadcasts zu gepackten Strahlen (`packRay`). Das erste Byte nennt die Form:
 * 1 = „stored“ (3 Bytes je Strahl), 0 = Bereichskodierer, der jeden Strahl aus seinen Nachbarn links und oben im
 * Kachelraster vorhersagt.
 * @param sampleCount `AppCameraRays.sampleCount`; nötig für den Bereichskodierer (er nennt seine Länge nicht),
 *   „stored“ nimmt ohne Angabe seine Länge
 * @param start erste Stelle des Broadcasts im Kreis, schon auf `[0, cycleLength)` gebracht
 */
export function decodeRays(
  rayData: Uint8Array,
  sampleCount: number | undefined,
  start: number,
  pattern: SamplePattern,
): Int32Array {
  if (rayData.length === 0) throw new RayDataError('Strahlendaten ohne Kennung der Form');
  if (!Number.isInteger(start) || start < 0 || start >= pattern.cycleLength) {
    throw new RayDataError('Beginn außerhalb des Abtastkreises');
  }
  if (rayData[0] === STORED_MODE) {
    const count = checkCount(sampleCount ?? (rayData.length - 1) / 3, pattern);
    // der Server schreibt genau die Kennung und 3 Bytes je Strahl
    if (rayData.length !== 1 + 3 * count) {
      throw new RayDataError(`${rayData.length} Bytes passen nicht zu ${count} Strahlen`);
    }
    const rays = new Int32Array(count);
    for (let k = 0; k < count; k++) {
      const high = rayData[1 + 3 * k]!;
      const middle = rayData[2 + 3 * k]!;
      rays[k] = packRay((high << 2) | (middle >> 6), middle & MAX_ALIGNMENT, rayData[3 + 3 * k]!);
    }
    return rays;
  }
  if (rayData[0] !== RANGE_CODED_MODE) throw new RayDataError(`Unbekannte Form ${rayData[0]}`);
  if (sampleCount === undefined) throw new RayDataError('Bereichskodierte Strahlen brauchen die Zahl der Strahlen');
  const count = checkCount(sampleCount, pattern);
  const decoder = new RangeDecoder(rayData);
  const rays = new Int32Array(count);
  for (let j = 0; j < count; j++) {
    const inPhase = ((start + j) % pattern.cycleLength) % pattern.tilesPerPhase;
    const column = inPhase % pattern.tilesX;
    const left = column > 0 && j >= 1 ? j - 1 : -1;
    const up = inPhase >= pattern.tilesX && j >= pattern.tilesX ? j - pattern.tilesX : -1;
    rays[j] = decodeRay(decoder, rays, left, up);
  }
  return rays;
}

// ---- Bild (`CameraRenderer.cs`) ----

export function createRayImage(width: number, height: number): RayImage {
  if (!validSize(width, height)) throw new RangeError('Bildgröße nicht unterstützt');
  return { width, height, rgba: new Uint8Array(width * height * 4) };
}

/** Farbe je Material (Anteile von Rot, Grün, Blau) */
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

/**
 * Farbe je Ausrichtung (0 bis 63) und Material (0 bis 7): die Farbe des Materials, abgedunkelt danach, wie weit die
 * Fläche von der Kamera weg zeigt. Das Original rechnet in `float` und schneidet beim Umwandeln ab; `Math.fround`
 * bildet jeden Zwischenschritt nach.
 */
const SHADES = (() => {
  const table = new Uint8Array(64 * 8 * 3);
  for (let a = 0; a < 64; a++) {
    const alignment = Math.fround(a / Math.fround(63));
    for (let m = 0; m < 8; m++) {
      for (let c = 0; c < 3; c++) {
        const part = Math.fround(alignment * Math.fround(COLOURS[m]![c]!));
        table[(a * 8 + m) * 3 + c] = Math.trunc(Math.fround(part * Math.fround(255)));
      }
    }
  }
  return table;
})();

/**
 * Dekodiert einen Broadcast und trägt seine Strahlen in das Bild ein; liefert die Zahl der gesetzten Bildpunkte.
 * `sampleOffset` ist die Stelle im Abtastkreis, an der der Broadcast beginnt. Wirft `RayDataError`, wenn die Daten
 * nicht lesbar sind; das Bild bleibt dann, wie es war. Leere `rayData` ändern nichts.
 * @param raw nimmt zusätzlich die Strahlen auf, 3 Bytes je Bildpunkt (Zeile 0 oben, Form `RayField` aus
 *   `shared/camera-paint.ts`: `Entfernung >> 2`, `(Entfernung & 3) << 6 | Ausrichtung`, Material)
 */
export function applyRays(
  image: RayImage,
  sampleOffset: number,
  rayData: Uint8Array,
  sampleCount?: number,
  raw?: Uint8Array,
): number {
  if (rayData.length === 0) return 0;
  const { width, height, rgba } = image;
  const pattern = samplePattern(width, height);
  const cycle = pattern.cycleLength;
  if (!Number.isInteger(sampleOffset)) throw new RayDataError('Beginn ist keine ganze Zahl');
  const start = ((sampleOffset % cycle) + cycle) % cycle;
  const rays = decodeRays(rayData, sampleCount, start, pattern);
  let written = 0;
  for (let j = 0; j < rays.length; j++) {
    const pixel = pattern.pixels[(start + j) % cycle]!;
    if (pixel < 0) continue;
    const ray = rays[j]!;
    // Zeile 0 der Strahlen ist unten
    const at = ((height - 1 - Math.floor(pixel / width)) * width + (pixel % width)) * 4;
    if (raw) {
      const to = (at / 4) * 3;
      raw[to] = ray >> 18;
      raw[to + 1] = (((ray >> 16) & 3) << 6) | ((ray >> 8) & MAX_ALIGNMENT);
      raw[to + 2] = ray & 0xff;
    }
    if (ray === SKY_RAY) {
      rgba[at] = SKY[0];
      rgba[at + 1] = SKY[1];
      rgba[at + 2] = SKY[2];
    } else {
      // Material ab 8 läuft wie im Original im Kreis durch die acht Farben
      const shade = (((ray >> 8) & MAX_ALIGNMENT) * 8 + ((ray & 0xff) % 8)) * 3;
      rgba[at] = SHADES[shade]!;
      rgba[at + 1] = SHADES[shade + 1]!;
      rgba[at + 2] = SHADES[shade + 2]!;
    }
    rgba[at + 3] = 255;
    written++;
  }
  return written;
}

/** Jeder Bildpunkt wurde schon einmal gesetzt (das Bild hat keine Löcher mehr) */
export function isComplete(image: RayImage): boolean {
  const { rgba } = image;
  for (let at = 3; at < rgba.length; at += 4) if (rgba[at] === 0) return false;
  return true;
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
