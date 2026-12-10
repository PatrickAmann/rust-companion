// RCP-0040: Kamera-Protokoll Version 1 (`camera-rays.ts`): Abtastmuster, Dekodierer und Einfärbung, geprüft gegen
// die Aufzeichnungen und Golden-Bilder aus RustPlusApi (`test/fixtures/rustplusapi-camera`) und im Rundlauf durch
// den von dort übertragenen Kodierer des Servers (`camera-rays-encode.ts`). Die Fälle folgen den Tests der Quelle
// (`SamplePatternTests.cs`, `RayDataDecoderTests.cs`, `CameraRendererTests.cs`, `CameraRendererGoldenTests.cs`).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeRays, encodeStored, RangeEncoder, sampleScene } from '../apps/desktop/src/main/camera-rays-encode.js';
import {
  applyRays,
  CAMERA_MAX_PIXELS,
  createRayImage,
  decodeRays,
  isComplete,
  packRay,
  RayDataError,
  samplePattern,
  shrink,
  SKY_RAY,
  validSize,
} from '../apps/desktop/src/main/camera-rays.js';
import { decodeMessage, encodeRequest } from '../packages/core/src/rustplus/relay.js';
import { readPng } from './helpers/png.js';

const root = path.resolve(import.meta.dirname, '..');
/** Was der Test von protobufjs braucht (eine Abhängigkeit des Kerns, nicht des Wurzelpakets: deshalb ohne dessen Typen) */
interface ProtoType {
  fields: Record<string, { id: number; repeated: boolean; type: string } | undefined>;
  decode(data: Uint8Array): unknown;
  encode(message: unknown): { finish(): Uint8Array };
  fromObject(object: Record<string, unknown>): unknown;
  toObject(message: unknown, options?: Record<string, unknown>): Record<string, unknown>;
}
const protobuf = createRequire(path.join(root, 'packages/core/package.json'))('protobufjs') as {
  parse(text: string): { root: { lookupType(name: string): ProtoType } };
};
const FIXTURES = path.join(root, 'test/fixtures/rustplusapi-camera');
const DEVICES = ['cam01', 'ptz01', 'turret01', 'drone01'] as const;

interface Fixture {
  CameraId: string;
  Width: number;
  Height: number;
  Version: number;
  Frames: {
    SampleOffset: number;
    SampleCount: number;
    SampleJitter: number;
    JitterSeed: number;
    RayDataBase64: string;
  }[];
}
const fixture = (id: string): Fixture =>
  JSON.parse(readFileSync(path.join(FIXTURES, `${id}-frames.json`), 'utf8')) as Fixture;
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'));

/** Streuwert der Szenen aus den Tests der Quelle (`int` mit Überlauf) */
function hash(a: number, b: number): number {
  let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663);
  h ^= h >> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >> 15;
  return h & 0x7fffffff;
}
const div = (a: number, b: number) => Math.floor(a / b);
/** Szenen aus den Tests der Quelle: jede übt andere Kontexte des Kodierers */
const SCENES: Record<string, (x: number, y: number) => number> = {
  flat: () => packRay(300, 40, 1),
  sky: () => SKY_RAY,
  slope: (x, y) => packRay(100 + 2 * x + y, 30, 1),
  steps: (x, y) => packRay(300 + div(x, 4) + div(y, 5), 20, 0),
  rough: (x, y) => packRay(300 + (hash(x, y) % 160), 20 + (hash(y, x) % 8), 1),
  gradients: (x, y) => packRay((200 + 3 * x + 5 * y) % 1024, (x + 2 * y) % 64, (div(x, 6) + div(y, 5)) % 8),
  escape: (x, y) => packRay((500 + x) % 1024, y % 64, 8 + ((x * 7 + y) % 248)),
  regions: (x, y) =>
    x % 30 < 10
      ? SKY_RAY
      : x % 30 < 20
        ? packRay(Math.min(1023, 100 + y * 9), 20 + (x % 5), 1)
        : hash(x, y) % 4 === 0
          ? packRay(hash(x, y) % 1024, hash(y, x) % 64, hash(x, x) % 8)
          : packRay(700, 63, 7),
  steep: (x, y) => packRay((x * 200 + y * 37) % 1024, (x * 13 + y * 29) % 64, x % 2 === 0 ? 3 : 5),
  noise: (x, y) => (hash(x, y) % 9 === 0 ? SKY_RAY : packRay(hash(x, y) % 1024, hash(y, x) % 64, hash(x + y, x) % 12)),
};
const SIZES = [
  [160, 90],
  [320, 180],
  [7, 6],
  [8, 10],
] as const;

/** Der Kontext des Klassenbaums für den ersten Strahl eines Broadcasts: kein Nachbar links (10), keiner oben (10) */
const FIRST_CLASS_CONTEXTS = 363 + (10 * 11 + 10) * 16;
const crafted = (write: (encoder: RangeEncoder) => void): Uint8Array => {
  const encoder = new RangeEncoder();
  write(encoder);
  return encoder.finish();
};
const small = () => samplePattern(8, 10);
const invalid = (part: string, data: Uint8Array | number[], count: number | undefined, pattern = small()) => {
  let error: unknown;
  try {
    decodeRays(Uint8Array.from(data), count, 0, pattern);
  } catch (e) {
    error = e;
  }
  expect(error, part).toBeInstanceOf(RayDataError);
  expect((error as Error).message).toContain(part);
};
const writeFirstSample = (encoder: RangeEncoder, distance: number, alignment: number) => {
  encoder.tree(FIRST_CLASS_CONTEXTS, 4, 0);
  encoder.gamma(5259, distance);
  encoder.tree(6889, 6, alignment);
};
/** Zweiter Strahl im Muster 8 × 10 ab Stelle 0: Nachbar links ist Strahl 0 (Klasse 0), keiner oben; keine Kopie */
const writeSecondSampleHeader = (encoder: RangeEncoder) => {
  encoder.bit((0 * 11 + 10) * 2 + 0, false);
  encoder.tree(363 + (0 * 11 + 10) * 16, 4, 0);
};
const pixels = (w: number, h: number) => Array.from(samplePattern(w, h).pixels);
const lcg = (seed: number) => {
  let s = seed;
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 24;
};

describe('RCP-0040 Aufzeichnungen der Quelle (echter Server, Build 27133316)', () => {
  it.each(DEVICES)('[AK Golden] %s: das Bild stimmt Bildpunkt für Bildpunkt mit dem Golden-Bild der Quelle', (id) => {
    const fx = fixture(id);
    const image = createRayImage(fx.Width, fx.Height);
    let painted = 0;
    for (const frame of fx.Frames) {
      painted += applyRays(image, frame.SampleOffset, bytes(frame.RayDataBase64), frame.SampleCount);
    }
    const golden = readPng(path.join(FIXTURES, `${id}-golden.png`));
    expect([golden.width, golden.height]).toEqual([fx.Width, fx.Height]);
    expect(Buffer.from(image.rgba).equals(Buffer.from(golden.rgba))).toBe(true);
    // gut zwei ganze Abtastkreise ohne Füllstellen: jeder Bildpunkt ist da, jeder Strahl hat einen gesetzt
    expect(isComplete(image)).toBe(true);
    expect(painted).toBe(40 * 3000);
  });

  it.each(DEVICES)('[AK Golden] %s: dekodiert und neu kodiert ergibt genau die Bytes des Servers', (id) => {
    const fx = fixture(id);
    const pattern = samplePattern(fx.Width, fx.Height);
    for (const frame of fx.Frames) {
      const data = bytes(frame.RayDataBase64);
      const start = frame.SampleOffset % pattern.cycleLength;
      const rays = decodeRays(data, frame.SampleCount, start, pattern);
      expect(rays).toHaveLength(frame.SampleCount);
      expect(Buffer.from(encodeRays(rays, start, pattern)).equals(Buffer.from(data))).toBe(true);
    }
  });

  it.each(DEVICES)('[AK Golden] %s: lückenlose Aufzeichnung der Version 1, ohne fremde Angaben', (id) => {
    const fx = fixture(id);
    const cycle = samplePattern(fx.Width, fx.Height).cycleLength;
    // nur Maße und Strahlen: keine Namen, Positionen, SteamIDs oder Adressen
    expect(Object.keys(fx)).toEqual(['CameraId', 'Width', 'Height', 'Version', 'Frames']);
    expect(fx.CameraId).toMatch(/^(CAM|PTZ|TURRET|DRONE)01$/);
    expect([fx.Width, fx.Height, fx.Version, cycle]).toEqual([320, 180, 1, 57_600]);
    expect(fx.Frames).toHaveLength(40);
    expect(fx.Frames[0]!.SampleOffset).toBe(0);
    for (const [i, frame] of fx.Frames.entries()) {
      expect(Object.keys(frame)).toEqual([
        'SampleOffset',
        'SampleCount',
        'SampleJitter',
        'JitterSeed',
        'RayDataBase64',
      ]);
      // bereichskodiert, wie es ein echter Server schickt
      expect(bytes(frame.RayDataBase64)[0]).toBe(0);
      if (i === 0) continue;
      const previous = fx.Frames[i - 1]!;
      expect(frame.SampleOffset).toBe((previous.SampleOffset + previous.SampleCount) % cycle);
    }
  });

  it('[AK Fehlerfest] abgeschnittene und verfälschte echte Broadcasts werfen oder liefern Strahlen, nie anderes', () => {
    const fx = fixture('ptz01');
    const pattern = samplePattern(fx.Width, fx.Height);
    const frame = fx.Frames[3]!;
    const data = bytes(frame.RayDataBase64);
    const image = createRayImage(fx.Width, fx.Height);
    let threw = 0;
    let tried = 0;
    for (let length = 1; length < data.length - 5; length += 7) {
      // abgeschnitten: fehlt ein Byte, das der Kodierer braucht, ist es ein Fehler; das Bild bleibt leer
      tried++;
      try {
        applyRays(image, frame.SampleOffset, data.subarray(0, length), frame.SampleCount);
      } catch (e) {
        expect(e).toBeInstanceOf(RayDataError);
        threw++;
      }
    }
    expect(tried).toBeGreaterThan(100);
    expect(threw).toBe(tried);
    expect(image.rgba.every((v) => v === 0)).toBe(true);
    const next = lcg(11);
    for (let round = 0; round < 300; round++) {
      // einzelne Bytes verfälscht
      const broken = data.slice();
      const at = 1 + ((next() * 256 + next()) % (broken.length - 1));
      broken[at] = broken[at]! ^ (1 + (next() % 255));
      try {
        const rays = decodeRays(broken, frame.SampleCount, frame.SampleOffset % pattern.cycleLength, pattern);
        expect(rays).toHaveLength(frame.SampleCount);
        expect(rays.every((ray) => ray >= 0 && ray >> 16 <= 1023 && ((ray >> 8) & 0xff) <= 63)).toBe(true);
      } catch (e) {
        expect(e).toBeInstanceOf(RayDataError);
      }
    }
  });
});

describe('RCP-0040 Abtastmuster', () => {
  it('[AK Muster] Bild aus ganzen Kacheln: keine Füllstellen, jeder Bildpunkt einmal', () => {
    const pattern = samplePattern(8, 10);
    expect([pattern.tilesX, pattern.tilesPerPhase, pattern.cycleLength]).toEqual([2, 4, 80]);
    expect(pixels(8, 10).sort((a, b) => a - b)).toEqual(Array.from({ length: 80 }, (_, i) => i));
  });

  it('[AK Muster] überstehende Kacheln sind mit -1 gefüllt, jeder Bildpunkt kommt einmal vor', () => {
    const pattern = samplePattern(7, 6);
    expect([pattern.tilesX, pattern.tilesPerPhase, pattern.cycleLength]).toEqual([2, 4, 80]);
    const all = pixels(7, 6);
    expect(all.filter((p) => p === -1)).toHaveLength(38);
    expect(all.filter((p) => p >= 0).sort((a, b) => a - b)).toEqual(Array.from({ length: 42 }, (_, i) => i));
  });

  it('[AK Muster] Phasen: erste Stelle jeder Kachel, dann die Versätze der Tabellen des Servers', () => {
    const all = pixels(8, 10);
    // Phase 0, Versatz (0, 0): Kacheln (0,0), (4,0), (0,5), (4,5) als y * Breite + x
    expect(all.slice(0, 4)).toEqual([0, 4, 40, 44]);
    // Phase 1 beginnt bei (2, 2), die letzte Stelle des Kreises ist Kachel (4, 5) + (3, 4) = (7, 9)
    expect(all[4]).toBe(2 * 8 + 2);
    expect(all[79]).toBe(9 * 8 + 7);
  });

  it('[AK Muster] echte Größe 320 × 180 und Grenzen: jeder Bildpunkt genau einmal', () => {
    for (const [w, h] of [
      [320, 180],
      [160, 90],
      [1, 1],
      [1024, 1],
      [1, 1024],
      [320, 320],
      [319, 321],
    ] as const) {
      const all = pixels(w, h);
      const seen = new Uint8Array(w * h);
      for (const p of all) if (p >= 0) seen[p]!++;
      expect(
        seen.every((n) => n === 1),
        `${w} × ${h}`,
      ).toBe(true);
      expect(all.length).toBe(Math.ceil(w / 4) * Math.ceil(h / 5) * 20);
    }
    expect(samplePattern(320, 180).cycleLength).toBe(57_600);
    expect(() => samplePattern(1025, 1)).toThrow(RangeError);
    expect(() => samplePattern(0, 5)).toThrow(RangeError);
  });
});

describe('RCP-0040 Dekodierer im Rundlauf durch den Kodierer des Servers', () => {
  it('[AK Rundlauf] jede Szene, jede Größe, auch über das Ende des Kreises: Bit für Bit zurück', () => {
    let ranged = 0;
    let stored = 0;
    for (const [name, scene] of Object.entries(SCENES)) {
      for (const [w, h] of SIZES) {
        const pattern = samplePattern(w, h);
        const cycle = pattern.cycleLength;
        for (const [count, offset] of [
          [1, 0],
          [Math.min(37, cycle), 1],
          [Math.min(3000, cycle), 777 % cycle],
          [cycle, 0],
          [40, cycle - 5],
        ] as const) {
          const rays = sampleScene(pattern, offset, count, scene);
          const encoded = encodeRays(rays, offset, pattern);
          if (encoded[0] === 0) ranged++;
          else stored++;
          const decoded = decodeRays(encoded, count, offset, pattern);
          expect(
            Buffer.from(decoded.buffer).equals(Buffer.from(rays.buffer)),
            `${name} ${w}×${h} ${count}@${offset}`,
          ).toBe(true);
        }
      }
    }
    // beide Formen kommen vor
    expect(ranged).toBeGreaterThan(100);
    expect(stored).toBeGreaterThan(10);
  });

  it('[AK Rundlauf] eine Szene mit Horizont wird bereichskodiert, eine unverdichtbare kommt als „stored“', () => {
    const pattern = samplePattern(160, 90);
    const skyline = encodeRays(sampleScene(pattern, 0, 3000, SCENES.regions!), 0, pattern);
    expect(skyline[0]).toBe(0);
    expect(skyline.length).toBeLessThan(3000);
    const escape = sampleScene(pattern, 0, 3000, SCENES.escape!);
    const raw = encodeRays(escape, 0, pattern);
    expect(raw[0]).toBe(1);
    expect(raw.length).toBe(1 + 3 * 3000);
    expect(Array.from(decodeRays(raw, 3000, 0, pattern))).toEqual(Array.from(escape));
    // über das Ende des Kreises, bereichskodiert: die Nachbarn laufen wirklich um
    const offset = pattern.cycleLength - 5;
    const wrap = sampleScene(pattern, offset, 40, SCENES.steep!);
    const encoded = encodeRays(wrap, offset, pattern);
    expect(encoded[0]).toBe(0);
    expect(Array.from(decodeRays(encoded, 40, offset, pattern))).toEqual(Array.from(wrap));
  });

  it('[AK Rundlauf] „stored“: 3 Bytes je Strahl, die Zahl notfalls aus der Länge', () => {
    // Entfernung = 0x80 << 2 | 0xFF >> 6 = 515, Ausrichtung = 0xFF & 63 = 63, Material = 2
    expect(Array.from(decodeRays(Uint8Array.from([1, 0x80, 0xff, 0x02]), 1, 0, small()))).toEqual([
      packRay(515, 63, 2),
    ]);
    const rays = [packRay(1, 2, 3), SKY_RAY, packRay(1023, 63, 255)];
    expect(Array.from(decodeRays(encodeStored(rays), undefined, 0, small()))).toEqual(rays);
    expect(decodeRays(Uint8Array.from([1]), 0, 0, small())).toHaveLength(0);
  });
});

describe('RCP-0040 unbrauchbare Daten', () => {
  it('[AK Fehlerfest] leer, unbekannte Form, fehlende oder unmögliche Zahl der Strahlen', () => {
    invalid('ohne Kennung', [], 1);
    invalid('Unbekannte Form 2', [2, 0, 0, 0], 1);
    const pattern = samplePattern(160, 90);
    const encoded = encodeRays(sampleScene(pattern, 0, 3000, SCENES.gradients!), 0, pattern);
    expect(encoded[0]).toBe(0);
    invalid('brauchen die Zahl', encoded, undefined, pattern);
    invalid('außerhalb von 0 bis 80', [1], -1);
    invalid('außerhalb von 0 bis 80', [1], 81);
    invalid('außerhalb von 0 bis 80', [1], 1.5);
    invalid('außerhalb von 0 bis 80', [0, 0, 0, 0, 0, 0], Number.NaN);
    // Beginn außerhalb des Kreises
    expect(() => decodeRays(Uint8Array.from([1]), 0, 80, small())).toThrow(RayDataError);
    expect(() => decodeRays(Uint8Array.from([1]), 0, -1, small())).toThrow(RayDataError);
  });

  it('[AK Fehlerfest] „stored“ mit falscher Länge, abgeschnittener Bereichskodierer', () => {
    invalid('6 Bytes passen nicht zu 2', [1, 0x80, 0xff, 0x02, 0x80, 0xff], 2);
    invalid('5 Bytes passen nicht zu 1', [1, 0x80, 0xff, 0x02, 0x00], 1);
    // ohne Angabe kommt die Zahl aus der Länge: es bleibt ein angebrochener Strahl
    invalid('außerhalb', [1, 0x80, 0xff, 0x02, 0x00], undefined);
    const pattern = samplePattern(160, 90);
    const encoded = encodeRays(sampleScene(pattern, 0, 3000, SCENES.gradients!), 0, pattern);
    invalid('enden vor', encoded.subarray(0, encoded.length - 1), 3000, pattern);
    invalid('enden vor', [0, 0, 0], 1);
  });

  it('[AK Fehlerfest] Klasse, Gamma-Code, Entfernung und Ausrichtung außerhalb des Bereichs', () => {
    invalid(
      'Klasse',
      crafted((e) => e.tree(FIRST_CLASS_CONTEXTS, 4, 12)),
      1,
    );
    invalid(
      'Gamma',
      crafted((e) => {
        e.tree(FIRST_CLASS_CONTEXTS, 4, 0);
        // unmittelbare Entfernung der Klasse 0 mit einem Gamma-Code von 12 Bits
        e.gamma(5259, 5000);
      }),
      1,
    );
    invalid(
      'Entfernung',
      crafted((e) => {
        e.tree(FIRST_CLASS_CONTEXTS, 4, 0);
        e.gamma(5259, 1500);
      }),
      1,
    );
    for (const [negative, magnitude] of [
      [false, 99], // 1000 + 100 = 1100
      [true, 1000], // 1000 - 1001 = -1
    ] as const) {
      invalid(
        'Entfernung',
        crafted((e) => {
          writeFirstSample(e, 1000, 10);
          writeSecondSampleHeader(e);
          e.bit(2299 + (0 * 8 + 3) * 4 + 2, true);
          e.bit(2619 + 0 * 8 + 3, negative);
          e.gamma(2699 + (3 * 4 + 2) * 80, magnitude);
        }),
        2,
      );
    }
    for (const [negative, magnitude] of [
      [false, 60], // 10 + 61 = 71
      [true, 10], // 10 - 11 = -1
    ] as const) {
      invalid(
        'Ausrichtung',
        crafted((e) => {
          writeFirstSample(e, 1000, 10);
          writeSecondSampleHeader(e);
          e.bit(2299 + (0 * 8 + 3) * 4 + 2, false);
          e.bit(6059 + 0 * 2 + 1, true);
          e.bit(6079 + 0, negative);
          e.gamma(6089 + 0 * 80, magnitude);
        }),
        2,
      );
    }
  });

  it('[AK Fehlerfest] Rauschen: jede Länge und Zahl endet schnell, mit Strahlen im Bereich oder `RayDataError`', () => {
    const next = lcg(5);
    const pattern = samplePattern(320, 320);
    const t0 = performance.now();
    let decoded = 0;
    let failed = 0;
    for (let round = 0; round < 400; round++) {
      const length = round < 20 ? round : 1 + ((next() * 256 + next()) % 6000);
      const noise = Uint8Array.from({ length }, next);
      // bereichskodiert, „stored“ und unbekannte Formen
      if (length > 0) noise[0] = round % 3 === 0 ? 1 : round % 17 === 0 ? next() : 0;
      const count = round % 5 === 0 ? pattern.cycleLength : (next() * 256 + next()) % 4000;
      try {
        const rays = decodeRays(
          noise,
          round % 11 === 0 ? undefined : count,
          (next() * 251) % pattern.cycleLength,
          pattern,
        );
        expect(rays.every((ray) => ray >= 0 && ray >> 16 <= 1023 && ((ray >> 8) & 0xff) <= 63)).toBe(true);
        decoded++;
      } catch (e) {
        expect(e).toBeInstanceOf(RayDataError);
        failed++;
      }
    }
    expect(decoded + failed).toBe(400);
    expect(failed).toBeGreaterThan(300);
    expect(performance.now() - t0).toBeLessThan(3000);
    // 2 MB Rauschen: nach höchstens einem Abtastkreis ist Schluss, das Bild bleibt bei einem Fehler unverändert
    const big = Uint8Array.from({ length: 2 * 1024 * 1024 }, next);
    big[0] = 0;
    const image = createRayImage(320, 320);
    const t1 = performance.now();
    try {
      applyRays(image, 12_345, big, pattern.cycleLength);
    } catch (e) {
      expect(e).toBeInstanceOf(RayDataError);
      expect(image.rgba.every((v) => v === 0)).toBe(true);
    }
    expect(performance.now() - t1).toBeLessThan(500);
  });
});

describe('RCP-0040 Bild', () => {
  it('[AK Bild] Stelle im Kreis, Zeile 0 unten, Umlauf, Füllstellen, Überschreiben', () => {
    // erster Strahl des Kreises: Bildpunkt unten links
    const image = createRayImage(8, 10);
    expect(applyRays(image, 0, encodeStored([packRay(10, 63, 7)]), 1)).toBe(1);
    const at = (x: number, y: number) => Array.from(image.rgba.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4));
    expect(at(0, 9)).toEqual([255, 25, 25, 255]);
    expect(image.rgba.filter((v) => v !== 0)).toHaveLength(4);
    // Stelle 4 ist Bildpunkt (2, 2) von unten, also Zeile 7 von oben; Himmel hat eine feste Farbe
    expect(applyRays(image, 4, encodeStored([SKY_RAY]))).toBe(1);
    expect(at(2, 7)).toEqual([208, 230, 252, 255]);
    // weit entfernt, aber kein Himmel: Farbe des Materials
    expect(applyRays(image, 4, encodeStored([packRay(1023, 63, 2)]))).toBe(1);
    expect(at(2, 7)).toEqual([76, 178, 255, 255]);
    // über das Ende des Kreises: Stelle 79 und danach wieder Stelle 0; negative Stellen zählen vom Ende
    expect(applyRays(image, 79, encodeStored([packRay(5, 63, 0), packRay(5, 63, 0)]))).toBe(2);
    expect(at(7, 0)).toEqual([127, 127, 127, 255]);
    expect(at(0, 9)).toEqual([127, 127, 127, 255]);
    expect(applyRays(image, -1 - 80, encodeStored([packRay(5, 63, 7)]))).toBe(1);
    expect(at(7, 0)).toEqual([255, 25, 25, 255]);
    // Füllstellen (Kachel ragt über das Bild) setzen nichts
    const odd = createRayImage(7, 6);
    const cycle = samplePattern(7, 6).cycleLength;
    expect(applyRays(odd, 0, encodeStored(new Array<number>(cycle).fill(packRay(1, 63, 4))))).toBe(42);
    expect(isComplete(odd)).toBe(true);
    // leere Daten ändern nichts; ein Fehler lässt das Bild, wie es war
    const before = image.rgba.slice();
    expect(applyRays(image, 0, new Uint8Array(0))).toBe(0);
    expect(() => applyRays(image, 0, Uint8Array.from([2, 0, 0, 0]), 1)).toThrow(RayDataError);
    expect(() => applyRays(image, 0.5, encodeStored([SKY_RAY]))).toThrow(RayDataError);
    expect(() => applyRays(image, 0, Uint8Array.from([0, 1, 2, 3, 4, 5]))).toThrow(RayDataError);
    expect(Array.from(image.rgba)).toEqual(Array.from(before));
  });

  it('[AK Bild] Farbe: Material mal Ausrichtung in einfacher Genauigkeit, Material ab 8 läuft im Kreis', () => {
    const colour = (ray: number) => {
      const image = createRayImage(1, 1);
      applyRays(image, 0, encodeStored([ray]));
      return Array.from(image.rgba);
    };
    // Werte aus `CameraRendererTests.cs` der Quelle (`Material_FullAlignment_ExactPixelColour`,
    // `Alignment_ScalesThePaletteColour`)
    expect(colour(packRay(512, 63, 6))).toEqual([255, 102, 102, 255]);
    expect(colour(packRay(512, 63, 7))).toEqual([255, 25, 25, 255]);
    expect(colour(packRay(512, 63, 10))).toEqual([76, 178, 255, 255]);
    expect(colour(packRay(512, 63, 255))).toEqual([255, 25, 25, 255]);
    expect(colour(packRay(512, 0, 2))).toEqual([0, 0, 0, 255]);
    expect(colour(packRay(512, 32, 2))).toEqual([38, 90, 129, 255]);
    // weitere Materialien bei voller Ausrichtung
    expect(colour(packRay(10, 63, 0))).toEqual([127, 127, 127, 255]);
    expect(colour(packRay(10, 63, 5))).toEqual([204, 153, 102, 255]);
    expect(colour(packRay(10, 63, 8 + 5))).toEqual(colour(packRay(10, 63, 5)));
    // dunkler mit kleinerer Ausrichtung, nie über dem vollen Wert
    for (let m = 0; m < 8; m++) {
      let last = -1;
      for (let a = 0; a < 64; a++) {
        const [r] = colour(packRay(10, a, m));
        expect(r!).toBeGreaterThanOrEqual(last);
        last = r!;
      }
    }
    // Himmel nur bei genau Entfernung 1023, Ausrichtung 0, Material 0
    expect(colour(SKY_RAY)).toEqual([208, 230, 252, 255]);
    expect(colour(packRay(1023, 0, 1))).toEqual([0, 0, 0, 255]);
  });

  it('[AK Bild] bereichskodiert und „stored“ ergeben dasselbe Bild; Teile ergeben das ganze', () => {
    const pattern = samplePattern(160, 90);
    const whole = createRayImage(160, 90);
    applyRays(whole, 0, encodeStored(sampleScene(pattern, 0, pattern.cycleLength, SCENES.regions!)));
    const parts = createRayImage(160, 90);
    let offset = 0;
    while (offset < pattern.cycleLength) {
      const count = Math.min(3000, pattern.cycleLength - offset);
      const data = encodeRays(sampleScene(pattern, offset, count, SCENES.regions!), offset, pattern);
      expect(isComplete(parts)).toBe(false);
      applyRays(parts, offset, data, count);
      offset += count;
    }
    expect(isComplete(parts)).toBe(true);
    expect(Buffer.from(parts.rgba).equals(Buffer.from(whole.rgba))).toBe(true);
  });

  it('[AK Bild] Maße sind fremde Eingaben: Grenzen wie bisher', () => {
    expect(validSize(160, 90)).toBe(true);
    expect(validSize(320, 180)).toBe(true);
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

  it('[AK Vorschau] `shrink` lässt kleine Bilder ganz und verkleinert große', () => {
    const little = createRayImage(160, 90);
    little.rgba.fill(7);
    const same = shrink(little, 320 * 180);
    expect([same.width, same.height]).toEqual([160, 90]);
    expect(same.rgba).not.toBe(little.rgba);
    // größer, als die App je abonniert: von Hand gebaut
    const big = { width: 640, height: 360, rgba: new Uint8Array(640 * 360 * 4).fill(9) };
    const less = shrink(big, 320 * 180);
    expect([less.width, less.height]).toEqual([320, 180]);
    expect(less.rgba.every((v) => v === 9)).toBe(true);
  });

  it('[AK CPU] Dauer je Broadcast: echte Größe und größtes erlaubtes Bild', () => {
    // echter Broadcast: 3000 Strahlen eines Bildes 320 × 180, bereichskodiert
    const fx = fixture('cam01');
    const real = createRayImage(fx.Width, fx.Height);
    const frames = fx.Frames.map((f) => ({ ...f, data: bytes(f.RayDataBase64) }));
    for (const f of frames) applyRays(real, f.SampleOffset, f.data, f.SampleCount);
    const rounds = 10;
    const t0 = performance.now();
    for (let i = 0; i < rounds; i++) for (const f of frames) applyRays(real, f.SampleOffset, f.data, f.SampleCount);
    const each = (performance.now() - t0) / (rounds * frames.length);
    // zum Nachlesen im Testlauf; die Grenzen sind großzügig (langsame Rechner, Last)
    console.log(`RCP-0040: echter Broadcast (3000 Strahlen, 320 × 180) dekodiert in ${each.toFixed(3)} ms`);
    expect(each).toBeLessThan(20);
    // größtes erlaubtes Bild, ein ganzer Abtastkreis in einem Broadcast: bereichskodiert und „stored“
    const pattern = samplePattern(320, 320);
    const rays = sampleScene(pattern, 0, pattern.cycleLength, SCENES.rough!);
    const ranged = encodeRays(rays, 0, pattern);
    expect(ranged[0]).toBe(0);
    const stored = encodeStored(rays);
    const large = createRayImage(320, 320);
    const t1 = performance.now();
    expect(applyRays(large, 0, ranged, pattern.cycleLength)).toBe(320 * 320);
    const msRanged = performance.now() - t1;
    const t2 = performance.now();
    expect(applyRays(large, 0, stored)).toBe(320 * 320);
    const msStored = performance.now() - t2;
    console.log(
      `RCP-0040: 320 × 320 in einem Broadcast: bereichskodiert (${ranged.length} Bytes) ${msRanged.toFixed(1)} ms, ` +
        `„stored“ (${stored.length} Bytes) ${msStored.toFixed(1)} ms`,
    );
    expect(msRanged).toBeLessThan(500);
    expect(msStored).toBeLessThan(500);
  });
});

describe('RCP-0040 Protokoll (`packages/core/proto/rustplus.proto`)', () => {
  const proto = protobuf.parse(
    readFileSync(path.join(root, 'packages/core/proto/rustplus.proto'), 'utf8').replace(/\brequired\b/g, 'optional'),
  ).root;
  const AppRequest = proto.lookupType('rustplus.AppRequest');
  const AppMessage = proto.lookupType('rustplus.AppMessage');
  const field = (type: string, name: string) => {
    const f = proto.lookupType(`rustplus.${type}`).fields[name];
    return f && `${f.id} ${f.repeated ? 'repeated ' : ''}${f.type}`;
  };

  it('[AK Protokoll] neue Felder mit den Nummern der Quelle; bestehende unverändert', () => {
    expect(field('AppCameraSubscribe', 'cameraId')).toBe('1 string');
    expect(field('AppCameraSubscribe', 'version')).toBe('2 uint32');
    expect(field('AppCameraSubscribe', 'knownTreeCells')).toBe('3 repeated uint64');
    expect(field('AppCameraSubscribe', 'skipRays')).toBe('4 bool');
    expect(field('AppCameraInfo', 'controlFlags')).toBe('5 int32');
    expect(field('AppCameraInfo', 'version')).toBe('6 uint32');
    expect(field('AppCameraRays', 'rayData')).toBe('3 bytes');
    expect(field('AppCameraRays', 'timeOfDay')).toBe('6 float');
    expect(field('AppCameraRays', 'cameraPosition')).toBe('7 Vector3');
    expect(field('AppCameraRays', 'cameraRotation')).toBe('8 Vector3');
    expect(field('AppCameraRays', 'sampleRotation')).toBe('9 Vector3');
    expect(field('AppCameraRays', 'sampleCount')).toBe('10 int32');
    expect(field('AppCameraRays', 'sampleJitter')).toBe('11 float');
    expect(field('AppCameraRays', 'jitterSeed')).toBe('12 uint32');
    expect(field('AppBroadcast', 'cameraRays')).toBe('10 AppCameraRays');
    expect(field('AppBroadcast', 'cameraTrees')).toBe('11 AppTreeCells');
    expect(field('AppBroadcast', 'cameraView')).toBe('12 AppCameraView');
    expect(field('AppTreeCells', 'cells')).toBe('4 repeated AppTreeCells.Cell');
    expect(field('AppTreeCells.Cell', 'index')).toBe('1 uint32');
    expect(field('AppTreeCells.Cell', 'version')).toBe('2 uint32');
    // nicht angefasst (der Bot liest sie)
    expect(field('AppMarker', 'id')).toBe('1 uint32');
    expect(field('AppCameraRays.Entity', 'entityId')).toBe('1 uint32');
  });

  it('[AK Protokoll] Abo mit Version und bekannten Baum-Zellen geht verlustfrei über die Leitung', () => {
    const cell = ((815n << 32n) | 3n).toString();
    const huge = ((0xffffffffn << 32n) | 0xffffffffn).toString();
    const wire = encodeRequest({
      seq: 7,
      playerId: '76561190000000001',
      playerToken: 12345,
      cameraSubscribe: { cameraId: 'CAM01', version: 1, knownTreeCells: [cell, huge] },
    });
    const back = AppRequest.toObject(AppRequest.decode(wire), { longs: String }) as {
      cameraSubscribe: Record<string, unknown>;
    };
    expect(back.cameraSubscribe).toEqual({ cameraId: 'CAM01', version: 1, knownTreeCells: [cell, huge] });
    // ohne die neuen Felder bleibt das Abo Byte für Byte, wie es war
    const plain = encodeRequest({ seq: 7, cameraSubscribe: { cameraId: 'CAM01' } });
    expect(Buffer.from(plain).toString('hex')).toBe('0807f201070a0543414d3031');
  });

  it('[AK Protokoll] Antwort und Broadcasts des Servers: neue Felder kommen an, Unbekanntes stört nicht', () => {
    const encode = (message: Record<string, unknown>) => AppMessage.encode(AppMessage.fromObject(message)).finish();
    expect(
      decodeMessage(
        encode({
          response: { seq: 1, cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 10, version: 1 } },
        }),
      ).response,
    ).toEqual({ seq: 1, cameraSubscribeInfo: { width: 320, height: 180, controlFlags: 10, version: 1 } });
    const rays = decodeMessage(
      encode({
        broadcast: {
          cameraRays: {
            verticalFov: 65,
            sampleOffset: 3000,
            rayData: Uint8Array.from([1, 2, 3, 4]),
            distance: 0,
            sampleCount: 1,
            sampleJitter: 0.5,
            jitterSeed: 4_000_000_000,
          },
        },
      }),
    ).broadcast!.cameraRays as Record<string, unknown>;
    expect(rays).toMatchObject({ sampleOffset: 3000, sampleCount: 1, sampleJitter: 0.5, jitterSeed: 4_000_000_000 });
    expect(Array.from(rays.rayData as Uint8Array)).toEqual([1, 2, 3, 4]);
    // Baum-Zellen: Nummer und Stand; die Bäume selbst (Felder 3 bis 6 der Zelle) werden übersprungen.
    // Von Hand kodiert: cells(4) { index(1)=815, version(2)=3, trees(5)=<3 Bytes> }
    const cellBytes = [0x08, 0xaf, 0x06, 0x10, 0x03, 0x2a, 0x03, 9, 9, 9];
    const treeBytes = [0x22, cellBytes.length, ...cellBytes];
    const broadcastBytes = [0x5a, treeBytes.length, ...treeBytes];
    const trees = decodeMessage(Uint8Array.from([0x12, broadcastBytes.length, ...broadcastBytes]));
    expect(trees.broadcast).toEqual({ cameraTrees: { cells: [{ index: 815, version: 3 }] } });
    // Objekte im Bild (Version 2): als Broadcast erkannt, ohne Inhalt. Von Hand: cameraView(12) { hour(4)=12.5 }
    const view = decodeMessage(Uint8Array.from([0x12, 0x07, 0x62, 0x05, 0x25, 0, 0, 0x48, 0x41]));
    expect(view.broadcast).toEqual({ cameraView: {} });
    // ein Broadcast, den die Datei gar nicht kennt (Feld 15), bleibt ein leerer Broadcast
    expect(decodeMessage(Uint8Array.from([0x12, 0x02, 0x7a, 0x00])).broadcast).toEqual({});
  });
});
