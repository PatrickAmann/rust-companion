// RCP-0036: Dekodieren der Kamera-Strahlen (`camera-rays.ts`), geprüft gegen Werte des Originals.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyRays,
  CAMERA_MAX_PIXELS,
  createRayImage,
  encodeRays,
  samplePositions,
  shrink,
  SKY_SAMPLE,
  validSize,
  type RayImage,
} from '../apps/desktop/src/main/camera-rays.js';

/**
 * Gestellter Datenstrom: alle fünf Formen eines Strahls in zufälliger Folge (fester Startwert), Material 0…7.
 * Genau diese Ströme hat `_renderCameraFrame` aus `camera.js` (rustplus.js 2.5.0, npm-Paket mit geprüfter Prüfsumme)
 * am 2026-12-10 gerechnet, mit einem RGBA-Feld an Stelle von `jimp`; die Prüfsummen unten sind dessen Ergebnis.
 */
function stream(seed: number, w: number, h: number, frames: number, codes: number) {
  let s = seed >>> 0;
  const rnd = (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
  const out: { sampleOffset: number; rayData: Uint8Array }[] = [];
  for (let f = 0; f < frames; f++) {
    const bytes: number[] = [];
    for (let c = 0; c < codes; c++) {
      const op = rnd(5);
      if (op === 0) bytes.push(255, rnd(256), rnd(256), rnd(8));
      else if (op === 1) bytes.push(rnd(64));
      else if (op === 2) bytes.push(64 | rnd(64), rnd(256));
      else if (op === 3) bytes.push(128 | rnd(64), rnd(256));
      else bytes.push(192 | rnd(8), rnd(256), rnd(256));
    }
    out.push({ sampleOffset: rnd(w * h), rayData: Uint8Array.from(bytes) });
  }
  return out;
}
const sha = (image: RayImage) => createHash('sha256').update(image.rgba).digest('hex');

describe('RCP-0036 Kamera-Strahlen', () => {
  it.each([
    [1, 160, 90, 10, 3000, '7e2427e5bdedb396d53096144d396d9f63150106bc5196959965d2cc4c104308', 12453],
    [7, 16, 9, 3, 40, 'cd8a4ab0758ccee02919443e53b99ddbaec4a3f3019f7c9e20892018adbc1b75', 100],
    [42, 64, 64, 12, 1000, '65bdf44cd664647b69df5d82e78a7986019d23436bcdce960d6010a08211f376', 4096],
  ])(
    '[AK Bild] gleiches Bild wie das Original (Startwert %i, %i × %i)',
    (seed, w, h, frames, codes, expected, opaque) => {
      const image = createRayImage(w, h);
      for (const f of stream(seed, w, h, frames, codes)) applyRays(image, f.sampleOffset, f.rayData);
      expect(sha(image)).toBe(expected);
      let set = 0;
      for (let i = 3; i < image.rgba.length; i += 4) if (image.rgba[i]) set++;
      expect(set).toBe(opaque);
    },
  );

  it('[AK Bild] die Reihenfolge der Bildpunkte trifft jeden genau einmal', () => {
    const positions = samplePositions(160, 90);
    const seen = new Set<number>();
    for (let i = 0; i < positions.length; i += 2) seen.add(positions[i]! + positions[i + 1]! * 160);
    expect(seen.size).toBe(160 * 90);
    // gemischt, nicht zeilenweise
    expect([...positions.slice(0, 6)]).not.toEqual([0, 0, 1, 0, 2, 0]);
  });

  it('[AK Probe] `encodeRays` ist das Gegenstück: Himmel, Material, Helligkeit, Zeile 0 unten', () => {
    const w = 8;
    const h = 4;
    const positions = samplePositions(w, h);
    const samples = [];
    for (let k = 0; k < w * h; k++) {
      const y = positions[2 * k + 1]!;
      samples.push(y >= 2 ? SKY_SAMPLE : { distance: 100, alignment: 63, material: 7 });
    }
    const image = createRayImage(w, h);
    expect(applyRays(image, 0, encodeRays(samples))).toBe(w * h);
    // obere Bildhälfte Himmel, untere rot (Material 7 bei voller Helligkeit)
    expect([...image.rgba.slice(0, 4)]).toEqual([208, 230, 252, 255]);
    const bottom = (h - 1) * w * 4;
    expect([...image.rgba.slice(bottom, bottom + 4)]).toEqual([255, 25, 25, 255]);
    // ein Broadcast ab der Mitte der Folge setzt nur seinen Teil und läuft am Ende von vorn weiter
    const part = createRayImage(w, h);
    expect(applyRays(part, w * h - 2, encodeRays(samples.slice(0, 4)))).toBe(4);
    let set = 0;
    for (let i = 3; i < part.rgba.length; i += 4) if (part.rgba[i]) set++;
    expect(set).toBe(4);
  });

  it('[AK Eingaben] unbrauchbare Daten: kein Absturz, nichts außerhalb des Bildes', () => {
    const image = createRayImage(16, 9);
    expect(applyRays(image, -1, Uint8Array.from([255, 1, 2, 3, 0]))).toBe(0);
    expect(applyRays(image, 1.5, Uint8Array.from([255, 1, 2, 3, 0]))).toBe(0);
    expect(applyRays(image, 0, new Uint8Array(0))).toBe(0);
    // abgeschnittener Strahl und unbekanntes Material
    expect(applyRays(image, 5_000_000, Uint8Array.from([255, 200, 200, 99, 255, 1]))).toBe(2);
    // beliebige Bytes
    let s = 5;
    const noise = Uint8Array.from({ length: 5000 }, () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 24);
    // mehr Strahlen als Bildpunkte: nach einem ganzen Bild ist Schluss
    expect(applyRays(image, 3, noise)).toBe(16 * 9);
    expect(image.rgba.length).toBe(16 * 9 * 4);
    expect(validSize(160, 90)).toBe(true);
    for (const [w, h] of [
      [0, 90],
      [160.5, 90],
      [-1, 5],
      [4000, 1],
      [1000, 1000],
      ['160', 90],
    ]) {
      expect(validSize(w, h)).toBe(false);
    }
    expect(() => createRayImage(1000, 1000)).toThrow();
    expect(validSize(320, 320)).toBe(true);
    expect(validSize(321, 320)).toBe(false);
    expect(validSize(1025, 1)).toBe(false);
    expect(CAMERA_MAX_PIXELS).toBe(102_400);
  });

  it('[N6] mehr Strahlen als Bildpunkte: 512 kB und 2 MB Rauschen kosten kaum Zeit', () => {
    let s = 9;
    const noise = Uint8Array.from(
      { length: 2 * 1024 * 1024 },
      () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 24,
    );
    const one = createRayImage(1, 1);
    let t0 = performance.now();
    expect(applyRays(one, 0, noise)).toBe(1);
    expect(performance.now() - t0).toBeLessThan(50);
    const large = createRayImage(320, 320);
    samplePositions(320, 320);
    t0 = performance.now();
    expect(applyRays(large, 12_345, noise)).toBe(320 * 320);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(200);
    // ein gültiger Broadcast mit genau einem ganzen Bild bleibt vollständig
    const exact = encodeRays(Array.from({ length: 16 * 9 }, () => ({ distance: 1, alignment: 63, material: 7 })));
    expect(applyRays(createRayImage(16, 9), 7, exact)).toBe(16 * 9);
  });

  it('[AK Vorschau] `shrink` lässt kleine Bilder ganz und verkleinert große', () => {
    const small = createRayImage(160, 90);
    small.rgba.fill(7);
    const same = shrink(small, 320 * 180);
    expect([same.width, same.height]).toEqual([160, 90]);
    expect(same.rgba).not.toBe(small.rgba);
    // größer, als die App je abonniert: von Hand gebaut
    const big = { width: 640, height: 360, rgba: new Uint8Array(640 * 360 * 4).fill(9) };
    const less = shrink(big, 320 * 180);
    expect([less.width, less.height]).toEqual([320, 180]);
    expect(less.rgba.every((v) => v === 9)).toBe(true);
  });

  it('[AK CPU] ein ganzes Bild 160 × 90 dekodiert in wenigen Millisekunden', () => {
    const w = 160;
    const h = 90;
    const samples = Array.from({ length: w * h }, (_, k) => ({
      distance: k % 1024,
      alignment: k % 64,
      material: k % 8,
    }));
    const data = encodeRays(samples);
    const image = createRayImage(w, h);
    applyRays(image, 0, data);
    const rounds = 50;
    const t0 = performance.now();
    for (let i = 0; i < rounds; i++) applyRays(image, i * 97, data);
    const each = (performance.now() - t0) / rounds;
    // zum Nachlesen im Testlauf; die Grenze ist großzügig (langsame Rechner, Last)
    console.log(`RCP-0036: ${w} × ${h} (${data.length} Bytes) dekodiert in ${each.toFixed(3)} ms`);
    expect(each).toBeLessThan(20);
    // größtes erlaubtes Bild
    const large = createRayImage(320, 320);
    const all = encodeRays(
      Array.from({ length: 320 * 320 }, (_, k) => ({ distance: 5, alignment: k % 64, material: 3 })),
    );
    const t1 = performance.now();
    applyRays(large, 0, all);
    const ms = performance.now() - t1;
    console.log(
      `RCP-0036: 320 × 320 (${all.length} Bytes) dekodiert in ${ms.toFixed(1)} ms (mit Mischen der Reihenfolge)`,
    );
    expect(ms).toBeLessThan(500);
  });
});
