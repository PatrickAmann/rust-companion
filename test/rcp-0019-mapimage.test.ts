// RCP-0019-karte: Verhaltenstests für renderMap (Raster, Team, Marker, Größe, Verkleinerung).
// Eingabe ist ein kleines synthetisches JPEG, das im Test mit @napi-rs/canvas erzeugt wird; geprüft wird durch
// Dekodieren des Ergebnisses und Vergleich mit einer Referenz-Darstellung ohne Team und Marker.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderMap } from '../src/mapimage.js';

type Input = Parameters<typeof renderMap>[0];
type Member = Input['team'][number];
type Marker = Input['markers'][number];

function solidJpeg(w: number, h: number): Uint8Array {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, w, h);
  return new Uint8Array(c.toBuffer('image/jpeg', 90));
}

interface Pixels {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}
async function decode(bytes: Uint8Array): Promise<Pixels> {
  const img = await loadImage(Buffer.from(bytes));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, data: ctx.getImageData(0, 0, img.width, img.height).data };
}

/** Anzahl der Pixel im Quadrat um (cx, cy) mit Radius r, die sich von der Referenz deutlich unterscheiden */
function changed(ref: Pixels, img: Pixels, cx: number, cy: number, r: number): number {
  let n = 0;
  for (let y = Math.max(0, Math.round(cy) - r); y <= Math.min(img.h - 1, Math.round(cy) + r); y++) {
    for (let x = Math.max(0, Math.round(cx) - r); x <= Math.min(img.w - 1, Math.round(cx) + r); x++) {
      const i = (y * img.w + x) * 4;
      const d =
        Math.abs(ref.data[i]! - img.data[i]!) +
        Math.abs(ref.data[i + 1]! - img.data[i + 1]!) +
        Math.abs(ref.data[i + 2]! - img.data[i + 2]!);
      if (d > 60) n++;
    }
  }
  return n;
}

const SIZE = 1000;
const MARGIN = 100;
const MAPSIZE = 1000;
// Weltkoordinate -> Bild (Spec): px = m + x*(W-2m)/mapSize, py = H - (m + y*(H-2m)/mapSize)
const px = (x: number) => MARGIN + (x * (SIZE - 2 * MARGIN)) / MAPSIZE;
const py = (y: number) => SIZE - (MARGIN + (y * (SIZE - 2 * MARGIN)) / MAPSIZE);

let jpg: Uint8Array;
beforeAll(() => {
  jpg = solidJpeg(SIZE, SIZE);
});

const base = (o: Partial<Input> = {}): Input => ({
  jpg,
  width: SIZE,
  height: SIZE,
  oceanMargin: MARGIN,
  mapSize: MAPSIZE,
  team: [],
  markers: [],
  ...o,
});
const member = (o: Partial<Member> = {}): Member => ({
  name: 'Alice',
  x: 250,
  y: 750,
  online: true,
  alive: true,
  ...o,
});
const marker = (kind: Marker['kind'], x = 250, y = 750): Marker => ({ kind, x, y });

describe('RCP-0019-karte renderMap', () => {
  it('[AK Bild] Ergebnis ist ein gültiges JPEG in der Größe der Eingabe (höchstens 2048 px)', async () => {
    const out = await renderMap(base());
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(out[out.length - 2]).toBe(0xff);
    expect(out[out.length - 1]).toBe(0xd9);
    const img = await decode(out);
    expect(img.w).toBe(SIZE);
    expect(img.h).toBe(SIZE);
  });

  it('[AK Bild] nicht quadratisches Bild behält Breite und Höhe', async () => {
    const img = await decode(await renderMap(base({ jpg: solidJpeg(600, 400), width: 600, height: 400 })));
    expect(img.w).toBe(600);
    expect(img.h).toBe(400);
  });

  it('[AK Raster] ohne Team und Marker ist das Raster eingezeichnet (Bild unterscheidet sich vom Hintergrund)', async () => {
    const raw = await decode(jpg);
    const img = await decode(await renderMap(base()));
    expect(changed(raw, img, SIZE / 2, SIZE / 2, SIZE / 2 - 1)).toBeGreaterThan(300);
  });

  it('[AK Raster] Beschriftung steht oben links in der Zelle (Zelle D2: x 500..633, y 367..500)', async () => {
    const raw = await decode(jpg);
    const img = await decode(await renderMap(base()));
    // Innenbereich oben links der Zelle, abseits der dünnen Linien auf dem Rand
    expect(changed(raw, img, 517, 380, 13)).toBeGreaterThan(5);
    // Innenbereich unten rechts derselben Zelle bleibt leer
    expect(changed(raw, img, 600, 470, 12)).toBe(0);
  });

  it('[AK Team] online: gefüllter Punkt an der Position (Weltkoordinaten -> Bild, y gespiegelt)', async () => {
    const ref = await decode(await renderMap(base()));
    const img = await decode(await renderMap(base({ team: [member()] })));
    expect(px(250)).toBe(300);
    expect(py(750)).toBe(300);
    expect(changed(ref, img, 300, 300, 2)).toBeGreaterThan(10);
    // an der an der Horizontalen gespiegelten Stelle ändert sich nichts
    expect(changed(ref, img, 300, 700, 10)).toBe(0);
    // und nicht an der an der Vertikalen gespiegelten Stelle
    expect(changed(ref, img, 700, 300, 10)).toBe(0);
  });

  it('[AK Team] offline: hohler Punkt, Mitte bleibt Hintergrund, Ring ist sichtbar, anders als online', async () => {
    const ref = await decode(await renderMap(base()));
    const on = await decode(await renderMap(base({ team: [member({ online: true })] })));
    const off = await decode(await renderMap(base({ team: [member({ online: false })] })));
    expect(changed(ref, off, 300, 300, 20)).toBeGreaterThan(0);
    expect(changed(ref, off, 300, 300, 0)).toBe(0);
    expect(changed(ref, on, 300, 300, 0)).toBe(1);
  });

  it('[AK Team] tot: erkennbar anders als lebendig (Kreuz)', async () => {
    const alive = await decode(await renderMap(base({ team: [member({ alive: true })] })));
    const dead = await decode(await renderMap(base({ team: [member({ alive: false })] })));
    expect(changed(alive, dead, 300, 300, 20)).toBeGreaterThan(5);
  });

  it('[AK Team] der Name steht am Punkt: anderer Name ergibt anderes Bild, langer Name wirft nicht', async () => {
    const ref = await decode(await renderMap(base()));
    const a = await decode(await renderMap(base({ team: [member({ name: 'Alice' })] })));
    const b = await decode(await renderMap(base({ team: [member({ name: 'Zacharias' })] })));
    expect(changed(ref, a, 330, 300, 60)).toBeGreaterThan(20);
    expect(changed(a, b, 330, 300, 80)).toBeGreaterThan(10);
    const long = await renderMap(base({ team: [member({ name: 'x'.repeat(200) })] }));
    expect(long.length).toBeGreaterThan(1000);
  });

  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[AK Marker] %s: eigenes Symbol an der Position, nur dort',
    async (kind) => {
      const ref = await decode(await renderMap(base()));
      const img = await decode(await renderMap(base({ markers: [marker(kind)] })));
      expect(changed(ref, img, 300, 300, 40)).toBeGreaterThan(20);
      expect(changed(ref, img, 700, 700, 10)).toBe(0);
    },
  );

  it('[AK Marker] die vier Marker sehen verschieden aus (Symbol/Beschriftung)', async () => {
    const kinds = ['cargo', 'heli', 'chinook', 'crate'] as const;
    const imgs = await Promise.all(kinds.map(async (k) => decode(await renderMap(base({ markers: [marker(k)] })))));
    for (let i = 0; i < imgs.length; i++) {
      for (let j = i + 1; j < imgs.length; j++) {
        expect(changed(imgs[i]!, imgs[j]!, 300, 300, 50), `${kinds[i]} vs ${kinds[j]}`).toBeGreaterThan(5);
      }
    }
  });

  it('[AK Team+Marker] mehrere Einträge werden alle gezeichnet', async () => {
    const ref = await decode(await renderMap(base()));
    const img = await decode(
      await renderMap(
        base({ team: [member({ x: 250, y: 750 })], markers: [marker('cargo', 750, 250), marker('heli', 750, 750)] }),
      ),
    );
    expect(changed(ref, img, px(250), py(750), 10)).toBeGreaterThan(10);
    expect(changed(ref, img, px(750), py(250), 25)).toBeGreaterThan(10);
    expect(changed(ref, img, px(750), py(750), 25)).toBeGreaterThan(10);
  });

  it('[AK Größe] Rust+-Bild über 2048 px wird verkleinert (längste Seite höchstens 2048), Koordinaten gelten nach der Verkleinerung', async () => {
    const W = 3000;
    const H = 2000;
    const big = solidJpeg(W, H);
    const ref = await decode(await renderMap(base({ jpg: big, width: W, height: H, oceanMargin: 300 })));
    expect(Math.max(ref.w, ref.h)).toBeLessThanOrEqual(2048);
    expect(ref.w).toBeGreaterThan(2000);
    expect(ref.h / ref.w).toBeCloseTo(2 / 3, 2);
    const img = await decode(
      await renderMap(
        base({
          jpg: big,
          width: W,
          height: H,
          oceanMargin: 300,
          team: [{ name: 'Mitte', x: 500, y: 500, online: true, alive: true }],
        }),
      ),
    );
    expect(img.w).toBe(ref.w);
    const m = (300 * ref.w) / W;
    const cx = m + (500 * (ref.w - 2 * m)) / MAPSIZE;
    const cy = ref.h - (m + (500 * (ref.h - 2 * m)) / MAPSIZE);
    expect(changed(ref, img, cx, cy, 3)).toBeGreaterThan(10);
  });

  it('[AK Größe] Bild genau 2048 px wird nicht verkleinert', async () => {
    const img = await decode(await renderMap(base({ jpg: solidJpeg(2048, 2048), width: 2048, height: 2048 })));
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });
});
