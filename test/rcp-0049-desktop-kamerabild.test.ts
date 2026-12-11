// RCP-0049: lesbareres Kamerabild. Geprüft wird die Aufbereitung (`shared/camera-paint.ts`) an gestellten Feldern,
// an der gestellten Innenraum-Szene und an den Aufzeichnungen aus RustPlusApi (echter Server), dazu die Übergabe
// der Strahlen durch `cameras.ts` und die Brücke.
//
// Golden-Bilder neu schreiben (nach einer gewollten Änderung der Darstellung, danach ansehen):
//   RC_UPDATE_GOLDEN=1 pnpm exec vitest run rcp-0049
// RC_TEST_SHOTS=<ordner> legt zusätzlich Vorher/Nachher-Bilder in voller Größe ab.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyRays, createRayImage, packRay, samplePattern, SKY_RAY } from '../apps/desktop/src/main/camera-rays.js';
import { encodeStored } from '../apps/desktop/src/main/camera-rays-encode.js';
import { SCENE_FAR, scenePlayerX, sceneRay } from '../apps/desktop/src/main/camera-scene.js';
import { createCameras } from '../apps/desktop/src/main/cameras.js';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createFakePorts, FAKE_CAMERA_SIZE, FAKE_INDOOR_CAMERA } from '../apps/desktop/src/main/fake.js';
import type { Store } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import {
  CAMERA_MATERIALS,
  CLEAR_OUTPUT_MAX,
  clearScale,
  depthRange,
  findPlayers,
  MATERIAL_PLAYER,
  metresOf,
  metresText,
  paintClear,
  paintOriginal,
  PLAYER_BLOBS_MAX,
  probeAt,
  putRay,
  rayAlignment,
  rayDistance,
  rayIsSky,
  rayMaterial,
  validField,
  type ClearState,
  type RayField,
} from '../apps/desktop/src/shared/camera-paint.js';
import { readPng, writePng } from './helpers/png.js';

const root = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(root, 'test/fixtures/rustplusapi-camera');
const GOLDEN = path.join(root, 'test/fixtures/rcp-0049-kamerabild');
const DEVICES = ['cam01', 'ptz01', 'turret01', 'drone01'] as const;
const shotDir = process.env.RC_TEST_SHOTS ? path.resolve(process.env.RC_TEST_SHOTS) : undefined;

interface Fixture {
  Width: number;
  Height: number;
  Frames: { SampleOffset: number; SampleCount: number; RayDataBase64: string }[];
}

/** Die Aufzeichnung eines Geräts, dekodiert: das Original-Bild und die Strahlen */
function recorded(id: string) {
  const fx = JSON.parse(readFileSync(path.join(SOURCE, `${id}-frames.json`), 'utf8')) as Fixture;
  const image = createRayImage(fx.Width, fx.Height);
  const data = new Uint8Array(fx.Width * fx.Height * 3);
  for (const f of fx.Frames) {
    applyRays(image, f.SampleOffset, new Uint8Array(Buffer.from(f.RayDataBase64, 'base64')), f.SampleCount, data);
  }
  return { image, field: { width: fx.Width, height: fx.Height, data } satisfies RayField };
}

/** Feld aus einer Funktion (`y` von oben gezählt) */
function fieldOf(width: number, height: number, ray: (x: number, y: number) => number): RayField {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) putRay(data, y * width + x, ray(x, y));
  return { width, height, data };
}

/** Die gestellte Innenraum-Szene als Feld */
const indoor = (width = 320, height = 180, t = 0, player = true): RayField =>
  fieldOf(width, height, (x, y) => sceneRay(x, height - 1 - y, width, height, t, player));

const pixel = (image: { width: number; rgba: Uint8ClampedArray | Uint8Array }, x: number, y: number) =>
  [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)] as [number, number, number];
const luma = (c: ArrayLike<number>) => 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
/** Anteil der Bildpunkte, die dunkler sind als `below` */
function darkShare(image: { rgba: Uint8ClampedArray | Uint8Array }, below: number): number {
  let dark = 0;
  for (let at = 0; at < image.rgba.length; at += 4) if (luma(image.rgba.subarray(at, at + 3)) < below) dark++;
  return dark / (image.rgba.length / 4);
}
const isSignal = (c: readonly number[]) => c[0]! > 190 && c[1]! < 90 && c[2]! > 110;

function save(name: string, image: { width: number; height: number; rgba: Uint8ClampedArray | Uint8Array }) {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  writePng(path.join(shotDir, `${name}.png`), image.width, image.height, image.rgba);
}

describe('RCP-0049 Strahlen und Meter', () => {
  it('[AK Daten] die drei Werte je Bildpunkt überstehen das Ablegen; Himmel ist nur der Strahl ohne Treffer', () => {
    const data = new Uint8Array(4 * 3);
    putRay(data, 0, packRay(1022, 63, 7));
    putRay(data, 1, packRay(0, 0, 0));
    putRay(data, 2, SKY_RAY);
    putRay(data, 3, packRay(1023, 0, 6));
    expect([rayDistance(data, 0), rayAlignment(data, 0), rayMaterial(data, 0)]).toEqual([1022, 63, 7]);
    expect([rayDistance(data, 1), rayAlignment(data, 1), rayMaterial(data, 1)]).toEqual([0, 0, 0]);
    expect([0, 1, 2, 3].map((i) => rayIsSky(data, i))).toEqual([false, false, true, false]);
    expect(validField({ width: 2, height: 2, data })).toBe(true);
    expect(validField({ width: 2, height: 3, data })).toBe(false);
    expect(validField({ width: 0, height: 2, data: new Uint8Array(0) })).toBe(false);
    expect(validField({ width: 1.5, height: 2, data: new Uint8Array(9) })).toBe(false);
  });

  it('[AK Meter] Entfernung = Stufen / 1023 mal Reichweite; ohne brauchbare Reichweite keine Angabe', () => {
    // der Spieler der Quelle lag 6,0 m vor der Kamera und kam in den Stufen 23 bis 25 an: das passt zu 250 m
    expect(metresOf(24, 250)).toBeCloseTo(5.87, 2);
    expect(metresOf(23, 250)!).toBeGreaterThan(5.5);
    expect(metresOf(25, 250)!).toBeLessThan(6.2);
    expect(metresOf(1023, 250)).toBe(250);
    for (const far of [0, -1, Number.NaN, Infinity, 1e9]) expect(metresOf(10, far)).toBeNull();
    expect(metresText(0.2)).toBe('unter 0,5 m');
    expect(metresText(2.93)).toBe('3 m');
    expect(metresText(5.87)).toBe('6 m');
    expect(metresText(5.6)).toBe('5,5 m');
    expect(metresText(48.4)).toBe('48 m');
  });

  it('[AK Meter] unter dem Mauszeiger: Entfernung und Material, Himmel, außerhalb nichts', () => {
    const f = fieldOf(4, 2, (x, y) => (y === 0 ? SKY_RAY : packRay(40 + x, 5, x === 3 ? 12 : 6)));
    expect(probeAt(f, 0, 0)).toEqual({ sky: true });
    expect(probeAt(f, 1, 1)).toEqual({ sky: false, steps: 41, material: 6 });
    // unbekanntes Material zählt als „sonstiges“
    expect(probeAt(f, 3, 1)).toEqual({ sky: false, steps: 43, material: 0 });
    for (const [x, y] of [
      [-1, 0],
      [4, 0],
      [0, 2],
      [0.5, 0],
    ]) {
      expect(probeAt(f, x!, y!)).toBeUndefined();
    }
  });
});

describe('RCP-0049 Darstellung „Original“', () => {
  it.each(DEVICES)('[AK Original] %s: aus den Strahlen entsteht Byte für Byte das bisherige Bild', (id) => {
    const { image, field } = recorded(id);
    const painted = paintOriginal(field);
    expect(Buffer.from(painted.rgba.buffer).equals(Buffer.from(image.rgba))).toBe(true);
    // und das ist das Golden-Bild der Quelle
    const golden = readPng(path.join(SOURCE, `${id}-golden.png`));
    expect(Buffer.from(painted.rgba.buffer).equals(Buffer.from(golden.rgba))).toBe(true);
  });
});

describe('RCP-0049 Befund: warum das Original schwarz ist', () => {
  it('[AK Befund] in den Aufzeichnungen haben große Flächen Ausrichtung 0; sie sind getroffen, nicht Himmel', () => {
    const share = (id: string) => {
      const { field } = recorded(id);
      let hits = 0;
      let zero = 0;
      for (let i = 0; i < field.width * field.height; i++) {
        if (rayIsSky(field.data, i)) continue;
        hits++;
        if (rayAlignment(field.data, i) === 0) zero++;
      }
      return zero / hits;
    };
    // Drohne auf einem Metallboden: fast alles; feste Kamera über Gelände: knapp die Hälfte
    expect(share('drone01')).toBeGreaterThan(0.7);
    expect(share('cam01')).toBeGreaterThan(0.4);
    expect(share('turret01')).toBeGreaterThan(0.25);
    expect(share('ptz01')).toBeLessThan(0.05);
  });

  it.each([
    ['drone01', 0.5],
    ['cam01', 0.15],
    ['turret01', 0.2],
  ] as const)('[AK Befund] %s: das Original säuft ab, „Klar“ nicht', (id, least) => {
    const { field } = recorded(id);
    expect(darkShare(paintOriginal(field), 12)).toBeGreaterThan(least);
    // in „Klar“ sind nur Konturen dunkel
    expect(darkShare(paintClear(field, { scale: 1 }), 40)).toBeLessThan(0.06);
  });

  it('[AK Innenraum] Wände und Decke längs zum Blick: im Original schwarz, in „Klar“ sichtbar', () => {
    const f = indoor(320, 180, 0, false);
    const before = paintOriginal(f);
    const after = paintClear(f, { scale: 1 });
    // linke Wand, Decke, rechte Wand: Ausrichtung 0
    for (const [x, y] of [
      [10, 90],
      [160, 4],
      [310, 90],
    ] as const) {
      expect(rayAlignment(f.data, y * 320 + x)).toBe(0);
      expect(pixel(before, x, y)).toEqual([0, 0, 0]);
      expect(luma(pixel(after, x, y))).toBeGreaterThan(90);
    }
    expect(darkShare(before, 12)).toBeGreaterThan(0.5);
    expect(darkShare(after, 40)).toBeLessThan(0.02);
    save('innenraum-vorher', before);
    save('innenraum-klar', paintClear(indoor(), { day: 0 }));
    save('innenraum-original-mit-spieler', paintOriginal(indoor()));
  });
});

describe('RCP-0049 Darstellung „Klar“', () => {
  it('[AK Tiefe] nah kräftig, fern blass: dieselbe Fläche wird mit der Entfernung heller und farbloser', () => {
    // Metallwand, nach rechts immer ferner (ohne Sprünge), Ausrichtung überall 0
    const f = fieldOf(64, 8, (x) => packRay(4 + x * 3, 0, 6));
    const image = paintClear(f, { scale: 1 });
    const near = pixel(image, 2, 4);
    const far = pixel(image, 61, 4);
    const chroma = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(luma(far)).toBeGreaterThan(luma(near) + 25);
    expect(chroma(far)).toBeLessThan(chroma(near));
    // auch ganz nah nicht schwarz, obwohl die Ausrichtung 0 ist
    expect(luma(near)).toBeGreaterThan(80);
    // ein gleichmäßiges Gefälle ist keine Kante: keine dunkle Linie
    for (let x = 1; x < 63; x++) expect(luma(pixel(image, x, 4))).toBeGreaterThan(luma(near) - 2);
  });

  it('[AK Tiefe] die Spanne kommt aus Perzentilen: ein einzelner ferner Punkt macht das Bild nicht flach', () => {
    const wall = (x: number, y: number) => packRay(8 + ((x + y) % 24), 20, 6);
    const plain = fieldOf(80, 45, wall);
    const speck = fieldOf(80, 45, (x, y) => (x === 40 && y === 20 ? packRay(1000, 20, 3) : wall(x, y)));
    expect(depthRange(speck)).toEqual(depthRange(plain));
    const a = paintClear(plain, { scale: 1 });
    const b = paintClear(speck, { scale: 1 });
    expect(pixel(b, 5, 5)).toEqual(pixel(a, 5, 5));
    // eine flache Wand wird nicht aufgebläht: mindestens Faktor 4 zwischen nah und fern
    const flat = depthRange(fieldOf(20, 20, () => packRay(30, 10, 6)))!;
    expect(flat.far - flat.near).toBeCloseTo(Math.log(4), 6);
    expect(depthRange(fieldOf(4, 4, () => SKY_RAY))).toBeUndefined();
  });

  it('[AK Tiefe] die Spanne folgt über die Bilder hinweg nur allmählich (kein Pumpen)', () => {
    const at = (d: number) => fieldOf(40, 20, (x) => packRay(d + (x % 8), 10, 6));
    const state: ClearState = { near: Number.NaN, far: Number.NaN };
    paintClear(at(20), { scale: 1, state });
    const first = { ...state };
    expect(first).toEqual(depthRange(at(20)));
    paintClear(at(200), { scale: 1, state });
    const target = depthRange(at(200))!;
    expect(state.near).toBeCloseTo(first.near + (target.near - first.near) * 0.25, 6);
    expect(state.near).toBeLessThan(target.near);
    for (let i = 0; i < 30; i++) paintClear(at(200), { scale: 1, state });
    expect(state.near).toBeCloseTo(target.near, 2);
    // ohne gemerkten Stand gilt jedes Bild für sich
    expect(paintClear(at(200), { scale: 1 }).nearSteps).toBe(Math.round(Math.exp(target.near) - 1));
  });

  it('[AK Konturen] Tiefensprung, Materialgrenze und Knick ergeben Linien; ein Sprung kleiner als das Gefälle nicht', () => {
    // links nahe Wand, rechts ferne Wand (Sprung), unten ein Streifen Holz (Materialgrenze)
    const f = fieldOf(40, 20, (x, y) =>
      y >= 15 ? packRay(20, 30, 5) : x < 20 ? packRay(20, 30, 6) : packRay(60, 30, 6),
    );
    const image = paintClear(f, { scale: 3 });
    expect([image.width, image.height, image.scale]).toEqual([120, 60, 3]);
    const face = luma(pixel(image, 30, 15));
    // die Kontur liegt auf der Seite der näheren Fläche: letzte Spalte des Bildpunkts 19
    expect(luma(pixel(image, 59, 15))).toBeLessThan(face * 0.35);
    expect(luma(pixel(image, 58, 15))).toBeCloseTo(face, 0);
    // Materialgrenze: blasser als ein Tiefensprung
    const seam = luma(pixel(image, 30, 44));
    expect(seam).toBeLessThan(face * 0.75);
    expect(seam).toBeGreaterThan(face * 0.4);
    // Knick: gleiche Entfernung und gleiches Material, andere Ausrichtung (nur an Bauteilen, Holz, Metall)
    const crease = paintClear(
      fieldOf(40, 20, (x) => packRay(30, x < 20 ? 10 : 40, 6)),
      { scale: 1 },
    );
    expect(luma(pixel(crease, 19, 10))).toBeLessThan(luma(pixel(crease, 18, 10)) * 0.75);
    const hill = paintClear(
      fieldOf(40, 20, (x) => packRay(30, x < 20 ? 10 : 40, 1)),
      { scale: 1 },
    );
    expect(luma(pixel(hill, 19, 10))).toBeCloseTo(luma(pixel(hill, 18, 10)), 0);
    // Boden zum Horizont hin: große Schritte, aber gleichmäßig
    const floor = paintClear(
      fieldOf(20, 30, (_x, y) => packRay(Math.round(600 / (y + 1)), 0, 6)),
      { scale: 1 },
    );
    for (let y = 3; y < 29; y++) {
      expect(luma(pixel(floor, 10, y)), `Zeile ${y}`).toBeGreaterThan(luma(pixel(floor, 10, y + 1)) * 0.9);
    }
  });

  it('[AK Konturen] Strukturen von einem Bildpunkt Breite behalten ihre Farbe und bekommen nur einen blassen Umriss', () => {
    // ein Pfahl aus Holz vor fernem Gelände
    const f = fieldOf(21, 12, (x) => (x === 10 ? packRay(40, 40, 5) : packRay(300, 20, 1)));
    const image = paintClear(f, { scale: 3 });
    const pole = [30, 31, 32].map((x) => pixel(image, x, 18));
    const wood = pixel(
      paintClear(
        fieldOf(21, 12, () => packRay(40, 40, 5)),
        { scale: 1, state: undefined },
      ),
      5,
      5,
    );
    // alle drei Spalten des Pfahls sind Holz, keine ist geschwärzt
    for (const c of pole) expect(Math.abs(luma(c) - luma(pole[1]!))).toBeLessThan(3);
    expect(pole[1]![0]).toBeGreaterThan(pole[1]![2]);
    expect(wood[0]).toBeGreaterThan(wood[2]);
    // der Umriss liegt außen und ist blass
    const ground = luma(pixel(image, 20, 18));
    expect(luma(pixel(image, 29, 18))).toBeLessThan(ground);
    expect(luma(pixel(image, 29, 18))).toBeGreaterThan(ground * 0.7);
  });

  it('[AK Vergrößern] Farben gehen innerhalb einer Fläche weich über, über Kanten hinweg nie', () => {
    const f = fieldOf(8, 4, (x) => (x < 4 ? packRay(10 + x * 2, 0, 6) : packRay(200, 0, 3)));
    const image = paintClear(f, { scale: 4 });
    // innerhalb der Metallfläche: zwischen den Mitten zweier Bildpunkte liegen Zwischenwerte
    const a = luma(pixel(image, 4 + 1, 8));
    const b = luma(pixel(image, 8 + 2, 8));
    const between = luma(pixel(image, 8, 8));
    expect(between).toBeGreaterThanOrEqual(Math.min(a, b) - 1);
    expect(between).toBeLessThanOrEqual(Math.max(a, b) + 1);
    // rechts der Kante ist der Fels ganz Fels: keine Mischfarbe aus dem Metall
    const rock = pixel(image, 26, 8);
    expect(pixel(image, 16, 8)).toEqual(rock);
    expect(pixel(image, 17, 8)).toEqual(rock);
  });

  it('[AK Vergrößern] Maße: Ziel rund 960 Bildpunkte Breite, höchstens vierfach, nie über der Höchstgröße', () => {
    expect(clearScale(320, 180)).toBe(3);
    expect(clearScale(160, 90)).toBe(4);
    expect(clearScale(640, 100)).toBe(2);
    expect(clearScale(1024, 100)).toBe(1);
    // größtes Bild, das die App rechnet
    expect(clearScale(320, 320)).toBe(3);
    for (const [w, h] of [
      [320, 320],
      [1024, 100],
      [100, 1024],
      [1, 1],
    ] as const) {
      const image = paintClear(fieldOf(w, h, (x, y) => packRay((x + y) % 900, x % 64, y % 8)));
      expect(image.width * image.height).toBeLessThanOrEqual(CLEAR_OUTPUT_MAX);
      expect(image.rgba.length).toBe(image.width * image.height * 4);
      expect([image.width, image.height]).toEqual([w * image.scale, h * image.scale]);
    }
    // unsinnige Angaben: auf 1 bis 4 begrenzt
    const f = fieldOf(4, 4, () => packRay(10, 10, 6));
    expect(paintClear(f, { scale: 99 }).scale).toBe(4);
    expect(paintClear(f, { scale: -2 }).scale).toBe(1);
    expect(paintClear(f, { scale: Number.NaN }).scale).toBe(1);
  });

  it('[AK Nacht] die Tageszeit ändert nur den Himmel; die Szene bleibt Bildpunkt für Bildpunkt gleich hell', () => {
    const f = fieldOf(40, 30, (x, y) => (y < 12 ? SKY_RAY : packRay(20 + y * 2, x % 64, x < 20 ? 1 : 6)));
    const day = paintClear(f, { scale: 1, day: 1 });
    const night = paintClear(f, { scale: 1, day: 0 });
    expect(paintClear(f, { scale: 1 }).rgba).toEqual(day.rgba);
    expect(paintClear(f, { scale: 1, day: null }).rgba).toEqual(day.rgba);
    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 40; x++) {
        if (y < 11) expect(luma(pixel(night, x, y))).toBeLessThan(luma(pixel(day, x, y)) - 80);
        // Zeile 12 trägt die Kontur zum Himmel, darunter ist alles gleich
        if (y >= 12) expect(pixel(night, x, y)).toEqual(pixel(day, x, y));
      }
    }
    // Himmel als ruhiger Verlauf: oben kräftiger als am Horizont
    expect(pixel(day, 5, 0)[2]).toBeGreaterThan(pixel(day, 5, 0)[0]);
    expect(luma(pixel(day, 5, 10))).toBeGreaterThan(luma(pixel(day, 5, 0)));
  });

  it('[AK Leer] nur Himmel, ein einzelner Bildpunkt, unbekannte Materialien: es entsteht immer ein ganzes Bild', () => {
    const sky = paintClear(fieldOf(8, 6, () => SKY_RAY));
    expect(sky.rgba.length).toBe(sky.width * sky.height * 4);
    for (let at = 3; at < sky.rgba.length; at += 4) expect(sky.rgba[at]).toBe(255);
    expect(paintClear(fieldOf(1, 1, () => packRay(5, 5, 5))).rgba.length).toBe(4 * 4 * 4);
    // Material ab 8 kommt beim Server nicht vor; es wird wie „sonstiges“ gezeichnet
    const odd = paintClear(
      fieldOf(6, 6, () => packRay(30, 20, 200)),
      { scale: 1 },
    );
    const plain = paintClear(
      fieldOf(6, 6, () => packRay(30, 20, 0)),
      { scale: 1 },
    );
    expect(odd.rgba).toEqual(plain.rgba);
    expect(findPlayers(fieldOf(6, 6, () => SKY_RAY))).toEqual([]);
  });

  it('[AK Palette] acht ruhige Farben; nur der Spieler trägt die Signalfarbe', () => {
    expect(CAMERA_MATERIALS).toHaveLength(8);
    expect(CAMERA_MATERIALS[MATERIAL_PLAYER]!.label).toBe('Spieler');
    CAMERA_MATERIALS.forEach((m, i) => expect(isSignal(m.klar), m.label).toBe(i === MATERIAL_PLAYER));
    // Bauteile und Metall sind nicht mehr rötlich (im Original: Metall lachsrot, Spieler rot)
    for (const i of [0, 6]) expect(CAMERA_MATERIALS[i]!.klar[0]).toBeLessThanOrEqual(CAMERA_MATERIALS[i]!.klar[2]);
    expect(CAMERA_MATERIALS[6]!.original).toEqual([255, 102, 102]);
    expect(CAMERA_MATERIALS[7]!.original).toEqual([255, 26, 26]);
    // je zwei Farben sind deutlich verschieden
    for (let a = 0; a < 8; a++) {
      for (let b = a + 1; b < 8; b++) {
        const [x, y] = [CAMERA_MATERIALS[a]!.klar, CAMERA_MATERIALS[b]!.klar];
        expect(Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]), `${a}/${b}`).toBeGreaterThan(40);
      }
    }
  });
});

describe('RCP-0049 Spieler', () => {
  it('[Review] zwei Flecken nebeneinander: bei ähnlicher Entfernung ein Spieler, bei sehr verschiedener zwei', () => {
    const two = (far: number) =>
      fieldOf(320, 180, (x, y) => {
        if (y < 60 || y > 80) return packRay(600, 20, 0);
        if (x >= 100 && x <= 105) return packRay(25, 20, MATERIAL_PLAYER);
        if (x >= 114 && x <= 119) return packRay(far, 20, MATERIAL_PLAYER);
        return packRay(600, 20, 0);
      });
    // ausgefranst: dieselbe Entfernung
    expect(findPlayers(two(27)).map((b) => [b.x, b.width, b.steps])).toEqual([[100, 20, 25]]);
    // hintereinander: der ferne Spieler behält seine eigene Marke und Entfernung
    expect(
      findPlayers(two(400))
        .map((b) => [b.x, b.width, b.steps])
        .sort((a, b) => a[0]! - b[0]!),
    ).toEqual([
      [100, 6, 25],
      [114, 6, 400],
    ]);
  });

  it('[AK Spieler] Innenraum: ein Fleck in Signalfarbe mit Umriss und Entfernung; sonst trägt nichts diese Farbe', () => {
    const f = indoor();
    const blobs = findPlayers(f);
    expect(blobs).toHaveLength(1);
    const blob = blobs[0]!;
    // der Spieler steht 3 m hinter der Kamera-Wand, die Kamera hängt 2,4 m hoch: gut 3 m bis zur Kapsel
    const metres = metresOf(blob.steps, SCENE_FAR)!;
    expect(metres).toBeGreaterThan(2.5);
    expect(metres).toBeLessThan(3.5);
    expect(blob.height).toBeGreaterThan(blob.width * 2);
    expect(blob.pixels).toBeGreaterThan(1500);
    const image = paintClear(f, { scale: 1 });
    let signal = 0;
    for (let y = 0; y < f.height; y++) {
      for (let x = 0; x < f.width; x++) {
        const player = rayMaterial(f.data, y * f.width + x) === MATERIAL_PLAYER;
        const inside = x > blob.x && x < blob.x + blob.width - 1 && y > blob.y && y < blob.y + blob.height - 1;
        if (isSignal(pixel(image, x, y))) {
          signal++;
          expect(player).toBe(true);
        } else if (player && inside) {
          // nur die Kontur am Rand des Flecks darf dunkler sein
          const edge = [-1, 1, -f.width, f.width].some((d) => rayMaterial(f.data, y * f.width + x + d) !== 7);
          expect(edge, `${x},${y}`).toBe(true);
        }
      }
    }
    expect(signal).toBeGreaterThan(blob.pixels * 0.85);
    // im Original hebt sich der Spieler kaum vom Metall dahinter ab (beides rot)
    const before = paintOriginal(f);
    const cx = blob.x + (blob.width >> 1);
    const [pr, , pb] = pixel(before, cx, blob.y + 10);
    expect(pr).toBeGreaterThan(pb * 3);
    // der Spieler bewegt sich mit der Zeit
    expect(scenePlayerX(0)).not.toBeCloseTo(scenePlayerX(1500), 1);
    expect(findPlayers(indoor(320, 180, 1500))[0]!.x).toBeGreaterThan(blob.x + 10);
    expect(findPlayers(indoor(320, 180, 0, false))).toEqual([]);
  });

  it('[AK Spieler] mehrere Flecken: getrennt gemeldet, größte zuerst, über Eck verbunden, einzelne Punkte nicht', () => {
    const f = fieldOf(40, 20, (x, y) => {
      const player = (d: number) => packRay(d, 50, 7);
      if (x >= 2 && x < 6 && y >= 2 && y < 12) return player(24);
      if (x >= 20 && x < 22 && y >= 5 && y < 8) return player(100);
      // über Eck verbunden: ein Fleck
      if ((x === 30 && y === 3) || (x === 31 && y === 4)) return player(400);
      // einzelner Bildpunkt: Rest eines Spielers, der weitergegangen ist
      if (x === 36 && y === 16) return player(50);
      return packRay(500, 10, 1);
    });
    expect(findPlayers(f)).toEqual([
      { x: 2, y: 2, width: 4, height: 10, pixels: 40, steps: 24 },
      { x: 20, y: 5, width: 2, height: 3, pixels: 6, steps: 100 },
      { x: 30, y: 3, width: 2, height: 2, pixels: 2, steps: 400 },
    ]);
    // die mittlere Entfernung ist der Median: ein Ausreißer am Rand zählt nicht
    const edge = fieldOf(10, 10, (x, y) => (x < 3 && y < 3 ? packRay(x === 0 && y === 0 ? 900 : 30, 50, 7) : SKY_RAY));
    expect(findPlayers(edge)[0]).toMatchObject({ pixels: 9, steps: 30 });
    // höchstens acht Marken
    const many = fieldOf(160, 4, (x, y) => (x % 12 < 2 && y < 2 ? packRay(40, 50, 7) : packRay(300, 10, 1)));
    expect(findPlayers(many)).toHaveLength(PLAYER_BLOBS_MAX);
    // ein Spieler in Bewegung franst aus (das Bild baut sich in Durchgängen auf): nahe Reste gehören zum selben Fleck
    const frayed = fieldOf(160, 90, (x, y) => {
      const body = x >= 60 && x < 70 && y >= 30 && y < 70;
      const trail = (x === 73 || x === 56) && y % 5 === 0 && y >= 30 && y < 70;
      return body || trail ? packRay(12, 50, 7) : packRay(60, 0, 6);
    });
    expect(findPlayers(frayed)).toEqual([{ x: 56, y: 30, width: 18, height: 40, pixels: 416, steps: 12 }]);
  });

  it('[AK Spieler] die Aufbereitung kennt keine Namen: sie liest nur die Strahlen', () => {
    const paint = readFileSync(path.join(root, 'apps/desktop/src/shared/camera-paint.ts'), 'utf8');
    expect(paint).not.toMatch(/^import /m);
    expect(paint).not.toMatch(/entities|entityId|steam/i);
    for (const f of ['renderer/cameras.tsx', 'renderer/views/CamerasSection.tsx']) {
      const text = readFileSync(path.join(root, 'apps/desktop/src', f), 'utf8');
      expect(text, f).not.toMatch(/entities|entityId|steamId/);
    }
    // der Hauptprozess zählt die gemeldeten Spieler weiter nur
    const cams = readFileSync(path.join(root, 'apps/desktop/src/main/cameras.ts'), 'utf8');
    expect(cams.match(/r\.entities/g)!.length).toBe(4);
    expect(cams).not.toMatch(/\.name\b(?!\s*=)(?=.*entit)/);
  });
});

describe('RCP-0049 Aufzeichnungen der Quelle in „Klar“', () => {
  it.each(['original', 'klar'] as const)('[AK Golden] Innenraum mit Spieler, Darstellung %s', (view) => {
    const f = indoor();
    const image = view === 'klar' ? paintClear(f, { scale: 1, day: 0 }) : paintOriginal(f);
    const file = path.join(GOLDEN, `innenraum-${view}.png`);
    if (process.env.RC_UPDATE_GOLDEN === '1') {
      mkdirSync(GOLDEN, { recursive: true });
      writePng(file, image.width, image.height, image.rgba);
    }
    expect(existsSync(file)).toBe(true);
    expect(Buffer.from(image.rgba.buffer).equals(Buffer.from(readPng(file).rgba))).toBe(true);
  });

  it.each(DEVICES)('[AK Golden] %s: das Bild in „Klar“ (einfache Größe) stimmt mit dem abgenommenen überein', (id) => {
    const { field } = recorded(id);
    const image = paintClear(field, { scale: 1 });
    const file = path.join(GOLDEN, `${id}-klar.png`);
    if (process.env.RC_UPDATE_GOLDEN === '1') {
      mkdirSync(GOLDEN, { recursive: true });
      writePng(file, image.width, image.height, image.rgba);
    }
    expect(existsSync(file)).toBe(true);
    const golden = readPng(file);
    expect([golden.width, golden.height]).toEqual([field.width, field.height]);
    expect(Buffer.from(image.rgba.buffer).equals(Buffer.from(golden.rgba))).toBe(true);
    save(`${id}-vorher`, paintOriginal(field));
    save(`${id}-klar`, paintClear(field));
    save(`${id}-klar-nacht`, paintClear(field, { day: 0 }));
  });

  it('[AK Leistung] ein ganzes Bild in wenigen Millisekunden: 320 × 180 und die Höchstgröße', () => {
    const { field } = recorded('ptz01');
    const big = fieldOf(320, 320, (x, y) => packRay(10 + ((x * 3 + y * 5) % 600), (x + y) % 64, (x >> 4) % 7));
    const time = (run: () => void, rounds: number) => {
      run();
      const times: number[] = [];
      for (let i = 0; i < rounds; i++) {
        const t0 = performance.now();
        run();
        times.push(performance.now() - t0);
      }
      return times.sort((a, b) => a - b)[rounds >> 1]!;
    };
    const normal = time(() => paintClear(field), 15);
    const players = time(() => findPlayers(field), 15);
    const original = time(() => paintOriginal(field), 15);
    const largest = time(() => paintClear(big), 9);
    if (process.env.RC_TEST_TIMES) {
      process.stdout.write(
        `RCP-0049 Zeiten (Median): Klar 320×180→960×540 ${normal.toFixed(1)} ms, Spieler ${players.toFixed(2)} ms, ` +
          `Original ${original.toFixed(2)} ms, Klar 320×320→960×960 ${largest.toFixed(1)} ms\n`,
      );
    }
    // großzügige Grenzen (gemessen: einstellig bzw. rund 15 ms); sie fangen nur grobe Ausreißer
    expect(normal).toBeLessThan(60);
    expect(largest).toBeLessThan(150);
    expect(players).toBeLessThan(10);
  });
});

// ---- Hauptprozess: Übergabe der Strahlen, gemerkte Darstellung ----

const T0 = Date.parse('2026-12-11T20:00:00Z');
const RELAY = 'relay-1';

function setup(stored: Record<string, unknown> = {}) {
  const state = { t: T0 };
  const data = new Map<string, string>(Object.entries(stored).map(([k, v]) => [k, JSON.stringify(v)]));
  const store: Store = {
    read: (key, fallback) => (data.has(key) ? (JSON.parse(data.get(key)!) as typeof fallback) : fallback),
    write: (key, value) => void data.set(key, JSON.stringify(value)),
  };
  const requests: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const cams = createCameras({
    store,
    servers: {
      active: () => ({ relayId: RELAY, name: 'Probe' }),
      request: (body) => {
        requests.push(body);
        return Promise.resolve(
          'cameraSubscribe' in body
            ? {
                cameraSubscribeInfo: {
                  width: 16,
                  height: 10,
                  nearPlane: 0.1,
                  farPlane: 250,
                  controlFlags: 0,
                  version: 1,
                },
              }
            : { success: {} },
        );
      },
      connectionId: () => 1,
    },
    link: { connected: () => true, text: () => 'verbunden' },
    now: () => state.t,
    log: (_area, text) => void logs.push(text),
    onChange: () => {},
    schedule: () => () => {},
  });
  /** Ein ganzes Bild 16 × 10: oben Himmel, unten Metall mit Ausrichtung 0, in der Mitte ein Spieler */
  const scene = (x: number, y: number) =>
    y >= 6 ? SKY_RAY : x >= 7 && x < 9 && y < 4 ? packRay(12, 50, 7) : packRay(20 + y, 0, 6);
  const send = (extra: Record<string, unknown> = {}) => {
    const pattern = samplePattern(16, 10);
    const rays = Array.from(pattern.pixels, (p) => (p < 0 ? SKY_RAY : scene(p % 16, Math.floor(p / 16))));
    cams.broadcast({ cameraRays: { sampleOffset: 0, rayData: encodeStored(rays), distance: 0, ...extra } });
  };
  return { cams, state, data, requests, logs, send };
}

describe('RCP-0049 Hauptprozess', () => {
  it('[AK Übergabe] mit Darstellung gefragt kommen die Strahlen (3 Bytes je Bildpunkt) statt des Bildes', async () => {
    const { cams, send, logs } = setup();
    expect(cams.add(RELAY, 'A', '')).toEqual({ ok: true });
    cams.open('main', RELAY, 'A');
    await cams.idle();
    expect(cams.frame('main', 0, 'klar')).toMatchObject({ state: 'connecting', image: null, rays: null });
    send({ timeOfDay: 0.25 });
    const f = cams.frame('main', 0, 'klar');
    expect(f).toMatchObject({ state: 'live', image: null });
    expect(f.rays).toMatchObject({ width: 16, height: 10, far: 250, day: 0.25, at: T0 });
    expect(f.rays!.data).toBeInstanceOf(Uint8Array);
    expect(f.rays!.data.length).toBe(16 * 10 * 3);
    // Zeile 0 ist oben: dort Himmel, unten Metall, in der Mitte der Spieler
    const field = f.rays!;
    expect(rayIsSky(field.data, 0)).toBe(true);
    expect([
      rayDistance(field.data, 9 * 16),
      rayAlignment(field.data, 9 * 16),
      rayMaterial(field.data, 9 * 16),
    ]).toEqual([20, 0, 6]);
    expect(findPlayers(field)).toEqual([{ x: 7, y: 6, width: 2, height: 4, pixels: 8, steps: 12 }]);
    // eine Kopie: spätere Broadcasts ändern sie nicht; ohne Neues kommt nichts
    expect(cams.frame('main', f.seq, 'klar').rays).toBeNull();
    // ohne Darstellung gefragt bleibt alles wie vor RCP-0049
    const old = cams.frame('main', 0);
    expect(old.image).toMatchObject({ width: 16, height: 10 });
    expect('rays' in old).toBe(false);
    // die Reichweite steht im Log (zum Nachprüfen der Meter-Angabe am echten Server), sonst nichts Neues
    expect(logs).toContain('Kamera abonniert (16 × 10, Steuerung 0, Reichweite 250 m)');
    // Tageszeit: fehlt sie, gilt „nicht gemeldet“; unsinnige Werte werden begrenzt
    send();
    expect(cams.frame('main', 0, 'klar').rays!.day).toBeNull();
    send({ timeOfDay: 7 });
    expect(cams.frame('main', 0, 'klar').rays!.day).toBe(1);
    send({ timeOfDay: 'x' });
    expect(cams.frame('main', 0, 'klar').rays!.day).toBeNull();
    await cams.stop();
  });

  it('[AK Umschalter] die Darstellung wird ohne Migration gemerkt; unbekannte Werte gelten nicht', async () => {
    const { cams, data } = setup();
    expect(cams.read().view).toBe('klar');
    expect(data.has('desktopCameraView')).toBe(false);
    cams.frame('main', 0, 'original');
    expect(JSON.parse(data.get('desktopCameraView')!)).toBe('original');
    expect(cams.read().view).toBe('original');
    cams.frame('main', 0, 'klar');
    expect(cams.read().view).toBe('klar');
    cams.frame('main', 0, 'bunt' as never);
    expect(cams.read().view).toBe('klar');
    // nach dem Neustart
    expect(setup({ desktopCameraView: 'original' }).cams.read().view).toBe('original');
    expect(setup({ desktopCameraView: 'bunt' }).cams.read().view).toBe('klar');
    expect(setup({ desktopCameraView: { a: 1 } }).cams.read().view).toBe('klar');
    await cams.stop();
  });

  it('[AK Vorschau] Vorschaubilder folgen der gemerkten Darstellung', async () => {
    const thumbOf = async (view: 'klar' | 'original' | undefined) => {
      const { cams, send, state } = setup(view ? { desktopCameraView: view } : {});
      cams.add(RELAY, 'A', '');
      // die Liste ist gelesen (wie in der App, bevor jemand eine Kamera öffnet)
      cams.read();
      cams.open('main', RELAY, 'A');
      await cams.idle();
      send();
      state.t += 1000;
      cams.close('main');
      await cams.idle();
      const thumb = cams.thumb(RELAY, 'A')!;
      expect(thumb).toMatchObject({ width: 16, height: 10 });
      await cams.stop();
      // unten links: Metall mit Ausrichtung 0
      return [...thumb.data.subarray(9 * 16 * 4, 9 * 16 * 4 + 4)];
    };
    expect(await thumbOf('original')).toEqual([0, 0, 0, 255]);
    // ohne gemerkte Darstellung wie bisher
    expect(await thumbOf(undefined)).toEqual([0, 0, 0, 255]);
    const klar = await thumbOf('klar');
    expect(luma(klar)).toBeGreaterThan(80);
    expect(klar[3]).toBe(255);
  });

  it('[AK Brücke] die Darstellung geht nur als bekannter Wert an den Kern; sonst wie bisher ohne', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const deps = {
      cameras: { frame: (...args: unknown[]) => (calls.push(args), { id: null }) },
      trusted: () => true,
      viewer: () => 'main',
    };
    registerBridge({ handle: (channel, fn) => void handlers.set(channel, fn) }, deps as never);
    const frame = handlers.get(CHANNELS.cameraFrame);
    expect(frame).toBeDefined();
    frame!({}, 3, 'klar');
    frame!({}, 3, 'original');
    frame!({}, 3, 'bunt');
    frame!({}, 3, { toString: () => 'klar' });
    frame!({}, 3);
    expect(calls).toEqual([
      ['main', 3, 'klar'],
      ['main', 3, 'original'],
      ['main', 3],
      ['main', 3],
      ['main', 3],
    ]);
  });

  it('[AK Probe] die feste Probe-Kamera zeigt den Innenraum bei Nacht mit einem Spieler aus Material 7', async () => {
    const ports = await createFakePorts({ pushDelayMs: 1 });
    try {
      const got: Record<string, unknown>[] = [];
      const conn = ports.relay.connect(
        { serverId: 'probe-relay-1', token: 't', playerId: '1', playerToken: '2' },
        { status: () => {}, broadcast: (b) => void got.push(b) },
      );
      await new Promise((r) => setTimeout(r, 80));
      const info = await conn.request({ cameraSubscribe: { cameraId: FAKE_INDOOR_CAMERA, version: 1 } });
      expect(info.cameraSubscribeInfo).toMatchObject({ ...FAKE_CAMERA_SIZE, farPlane: SCENE_FAR, controlFlags: 0 });
      const { width, height } = FAKE_CAMERA_SIZE;
      const image = createRayImage(width, height);
      const data = new Uint8Array(width * height * 3);
      const t0 = Date.now();
      let seen = 0;
      while (seen < 8) {
        if (Date.now() - t0 > 5_000) throw new Error('Zeitüberschreitung: Probe-Strahlen');
        await new Promise((r) => setTimeout(r, 40));
        for (const b of got.splice(0)) {
          const r = b.cameraRays as
            { sampleOffset: number; sampleCount: number; rayData: Uint8Array; timeOfDay?: number } | undefined;
          if (!r) continue;
          expect(r.timeOfDay).toBe(0);
          applyRays(image, r.sampleOffset, r.rayData, r.sampleCount, data);
          seen++;
        }
      }
      await conn.request({ cameraUnsubscribe: {} });
      conn.close();
      const field = { width, height, data };
      const blobs = findPlayers(field);
      expect(blobs.length).toBeGreaterThanOrEqual(1);
      const metres = metresOf(blobs[0]!.steps, SCENE_FAR)!;
      expect(metres).toBeGreaterThan(2.5);
      expect(metres).toBeLessThan(3.5);
      // die Wände längs zum Blick: Ausrichtung 0, im Original schwarz
      expect(darkShare(paintOriginal(field), 12)).toBeGreaterThan(0.4);
      expect(darkShare(paintClear(field, { scale: 1, day: 0 }), 40)).toBeLessThan(0.03);
    } finally {
      await ports.stop();
    }
  });
});
