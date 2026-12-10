// Kodierer für Kamera-Strahlen (Gegenstück zu `decodeRays` in `camera-rays.ts`). Nur für das Probe-Relay
// (`fake.ts`) und die Tests: die App selbst kodiert nie.
//
// Nach TypeScript übertragen aus `tests/RustPlusApi.Camera.UnitTests/RayDataEncoder.cs` von RustPlusApi
// (https://github.com/HandyS11/RustPlusApi, Commit 0501b2a169d8e688b30c8fda545b0bbbee7d7e5d), Copyright (c) 2024
// Clergue Valentin, MIT-Lizenz (`camera-rays.LICENSE-rustplusapi`). Dort ist es die möglichst wörtliche Übertragung
// des Kodierers aus dem Server (`RaycastOutputRangeCodeJob`); die Namen `num…` und `flag…` stammen von dort und
// bleiben, damit sich die Fassungen Zeile für Zeile vergleichen lassen.
import { packRay, SKY_RAY, type SamplePattern } from './camera-rays.js';

const CLASS_SKY = 8;
const CLASS_ESCAPE = 9;
const CLASS_NONE = 10;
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
const GAMMA_SIZE = 80;

const distanceOf = (ray: number): number => (ray >> 16) & 0x3ff;
const alignmentOf = (ray: number): number => (ray >> 8) & 0x3f;
const materialOf = (ray: number): number => ray & 0xff;
const classOf = (ray: number): number => {
  if (ray === SKY_RAY) return CLASS_SKY;
  const material = materialOf(ray);
  return material >= 8 ? CLASS_ESCAPE : material;
};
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

function medianPredictor(num17: number, num18: number, num19: number): number {
  const num20 = Math.max(num17, num18);
  const num21 = Math.min(num17, num18);
  if (num19 >= num20) return num21;
  return num19 <= num21 ? num20 : num17 + num18 - num19;
}

/**
 * Der adaptive binäre Bereichskodierer des Servers (Art LZMA mit Übertrag). `low` ist im Original `ulong` und bleibt
 * unter 2^33, `range` ist `uint`: beides passt genau in eine Zahl.
 */
export class RangeEncoder {
  private readonly bytes: number[] = [];
  private readonly probabilities = new Uint16Array(7593).fill(2048);
  private cache = 0;
  private cacheSize = 1;
  private low = 0;
  private range = 0xffffffff;

  bit(context: number, one: boolean): void {
    const probability = this.probabilities[context]!;
    const bound = (this.range >>> 12) * probability;
    if (!one) {
      this.range = bound;
      this.probabilities[context] = probability + ((4096 - probability) >> 4);
    } else {
      this.low += bound;
      this.range -= bound;
      this.probabilities[context] = probability - (probability >> 4);
    }
    this.normalize();
  }

  direct(value: number, bits: number): void {
    for (let num = bits - 1; num >= 0; num--) {
      this.range >>>= 1;
      if (((value >> num) & 1) !== 0) this.low += this.range;
      this.normalize();
    }
  }

  tree(contexts: number, bits: number, value: number): void {
    let num = 1;
    for (let num2 = bits - 1; num2 >= 0; num2--) {
      const num3 = (value >> num2) & 1;
      this.bit(contexts + num, num3 !== 0);
      num = (num << 1) | num3;
    }
  }

  gamma(contexts: number, value: number): void {
    const num = value + 1;
    const num2 = 31 - Math.clz32(num);
    for (let i = 0; i <= num2; i++) this.bit(contexts + Math.min(i, 15), i < num2);
    const num3 = contexts + 16 + Math.min(num2, 15) * 4;
    let num4 = 1;
    for (let num5 = num2 - 1; num5 >= 0; num5--) {
      const num6 = (num >> num5) & 1;
      const step = num2 - 1 - num5;
      if (step === 0) this.bit(num3, num6 !== 0);
      else if (step === 1) this.bit(num3 + 1 + (num4 & 1), num6 !== 0);
      else this.direct(num6, 1);
      num4 = (num4 << 1) | num6;
    }
  }

  /** Schließt ab (fünfmal schieben, wie der Server) und liefert alle Bytes */
  finish(): Uint8Array {
    for (let i = 0; i < 5; i++) this.shiftLow();
    return Uint8Array.from(this.bytes);
  }

  private normalize(): void {
    while (this.range < 16777216) {
      this.range = (this.range << 8) >>> 0;
      this.shiftLow();
    }
  }

  private shiftLow(): void {
    if (this.low < 4278190080 || this.low >= 4294967296) {
      const b = Math.floor(this.low / 4294967296) & 0xff;
      let b2 = this.cache;
      do {
        this.bytes.push((b2 + b) & 0xff);
        b2 = 255;
      } while (--this.cacheSize !== 0);
      this.cache = Math.floor(this.low / 16777216) & 0xff;
    }
    this.cacheSize++;
    this.low = ((this.low & 0xffffff) << 8) >>> 0;
  }
}

/** Unverdichtete Form „stored“: eine 1, dann 3 Bytes je Strahl */
export function encodeStored(rays: ArrayLike<number>): Uint8Array {
  const data = new Uint8Array(1 + rays.length * 3);
  data[0] = 1;
  for (let k = 0; k < rays.length; k++) {
    const distance = distanceOf(rays[k]!);
    data[1 + k * 3] = distance >> 2;
    data[2 + k * 3] = ((distance & 3) << 6) | alignmentOf(rays[k]!);
    data[3 + k * 3] = materialOf(rays[k]!);
  }
  return data;
}

/**
 * Kodiert die Strahlen eines Broadcasts, der an der Stelle `sampleOffset` des Abtastkreises beginnt, so wie der
 * Server: bereichskodiert, und „stored“, wenn das nicht kleiner wäre.
 */
export function encodeRays(rays: ArrayLike<number>, sampleOffset: number, pattern: SamplePattern): Uint8Array {
  const length = rays.length;
  const storedLength = 1 + length * 3;
  const { tilesX, tilesPerPhase, cycleLength } = pattern;
  const encoder = new RangeEncoder();
  for (let j = 0; j < length; j++) {
    let num2 = sampleOffset + j;
    if (num2 >= cycleLength) num2 -= cycleLength;
    const num3 = num2 % tilesPerPhase;
    const num4 = num3 % tilesX;
    const num5 = j >= 1 && num4 > 0 ? j - 1 : -1;
    const num6 = j >= tilesX && num3 >= tilesX ? j - tilesX : -1;
    const num7 = num6 >= 0 && num4 > 0 ? num6 - 1 : -1;
    const num8 = num5 >= 0 ? 2 : 3;
    const num9 = rays[j]!;
    const num10 = num5 >= 0 ? classOf(rays[num5]!) : CLASS_NONE;
    const num11 = num6 >= 0 ? classOf(rays[num6]!) : CLASS_NONE;
    const num12 = num10 * 11 + num11;
    if (num5 >= 0) {
      const num13 = num6 >= 0 && rays[num5] === rays[num6] ? 1 : 0;
      let flag = num9 === rays[num5];
      encoder.bit(num12 * 2 + num13, flag);
      if (flag) continue;
      if (num6 >= 0 && num13 === 0) {
        flag = num9 === rays[num6];
        encoder.bit(COPY_UP_CONTEXTS + num12, flag);
        if (flag) continue;
      }
    }

    const num14 = distanceOf(num9);
    const num15 = alignmentOf(num9);
    const num16 = classOf(num9);
    encoder.tree(CLASS_CONTEXTS + num12 * 16, 4, num16);
    if (num16 === CLASS_ESCAPE) {
      encoder.direct(num14, 10);
      encoder.direct(num15, 6);
      encoder.direct(materialOf(num9), 8);
      continue;
    }
    if (num16 === CLASS_SKY) continue;

    const flag2 = num5 >= 0 && num10 === num16;
    const flag3 = num6 >= 0 && num11 === num16;
    const flag4 = num7 >= 0 && classOf(rays[num7]!) === num16;
    let num22: number;
    let num23: number;
    if (flag2 && flag3) {
      const num17 = distanceOf(rays[num5]!);
      const num18 = distanceOf(rays[num6]!);
      num22 = flag4 ? medianPredictor(num17, num18, distanceOf(rays[num7]!)) : (num17 + num18) >> 1;
      num23 = activityOf(Math.abs(num17 - num18));
    } else if (flag2) {
      num22 = distanceOf(rays[num5]!);
      num23 = num8 === 3 ? 7 : Math.min(7, 1 + num8);
    } else if (flag3) {
      num22 = distanceOf(rays[num6]!);
      num23 = Math.min(7, 1 + num8);
    } else {
      num22 = -1;
      num23 = 0;
    }

    if (num22 >= 0) {
      const num24 = num14 - num22;
      encoder.bit(DISTANCE_ZERO_CONTEXTS + ((num16 * 8 + num23) * 4 + num8), num24 !== 0);
      if (num24 !== 0) {
        encoder.bit(DISTANCE_SIGN_CONTEXTS + num16 * 8 + num23, num24 < 0);
        encoder.gamma(DISTANCE_GAMMAS + (num23 * 4 + num8) * GAMMA_SIZE, Math.abs(num24) - 1);
      }
    } else {
      encoder.gamma(DISTANCE_DIRECT_GAMMAS + num16 * GAMMA_SIZE, num14);
    }

    if (flag2 || flag3) {
      const single = flag2 ? num5 : num6;
      const num25 =
        flag2 && flag3 ? (alignmentOf(rays[num5]!) + alignmentOf(rays[num6]!) + 1) >> 1 : alignmentOf(rays[single]!);
      const num26 = num15 - num25;
      encoder.bit(ALIGNMENT_ZERO_CONTEXTS + num16 * 2 + (num14 === num22 ? 1 : 0), num26 !== 0);
      if (num26 !== 0) {
        encoder.bit(ALIGNMENT_SIGN_CONTEXTS + num16, num26 < 0);
        encoder.gamma(ALIGNMENT_GAMMAS + num16 * GAMMA_SIZE, Math.abs(num26) - 1);
      }
    } else {
      encoder.tree(ALIGNMENT_TREES + num16 * 64, 6, num15);
    }
  }
  const encoded = encoder.finish();
  return encoded.length >= storedLength ? encodeStored(rays) : encoded;
}

/**
 * Die Strahlen, die der Server für einen Broadcast wirft: Strahl `j` sieht auf den Bildpunkt an der Stelle
 * `offset + j` des Kreises; Füllstellen treffen nichts und kommen als Himmel. `rayAt(x, y)` ist die Szene (gepackter
 * Strahl je Bildpunkt, `y` von unten gezählt).
 */
export function sampleScene(
  pattern: SamplePattern,
  offset: number,
  count: number,
  rayAt: (x: number, y: number) => number,
): Int32Array {
  const rays = new Int32Array(count);
  for (let j = 0; j < count; j++) {
    const pixel = pattern.pixels[(offset + j) % pattern.cycleLength]!;
    rays[j] = pixel < 0 ? SKY_RAY : rayAt(pixel % pattern.width, Math.floor(pixel / pattern.width));
  }
  return rays;
}

export { packRay };
