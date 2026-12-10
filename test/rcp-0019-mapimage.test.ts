// RCP-0019-karte: Verhaltenstests für renderMap (Raster, Team, Marker, Größe, Verkleinerung).
// Eingabe ist ein kleines synthetisches JPEG, das im Test mit @napi-rs/canvas erzeugt wird; geprüft wird durch
// Dekodieren des Ergebnisses und Vergleich mit einer Referenz-Darstellung ohne Team und Marker.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderMap } from '../apps/bot/src/mapimage.js';
import { gridLabel } from '../packages/core/src/team.js';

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
const MARGIN = 150;
const MAPSIZE = 1000;
// Zuschnitt (RCP-0021): Raster plus Rand von 0,8 Zellen (Zelle = mapSize / floor(mapSize / 146,3)) auf jeder Seite.
const CELL = MAPSIZE / Math.floor(MAPSIZE / 146.3);
const PAD = 0.8 * CELL;
const OUT = 2048; // RCP-0024: längste Seite immer 2048 px
// Weltkoordinate -> Bild: px = (pad + x) * W / (mapSize + 2 pad), py gespiegelt
const px = (x: number) => ((PAD + x) * OUT) / (MAPSIZE + 2 * PAD);
const py = (y: number) => OUT - ((PAD + y) * OUT) / (MAPSIZE + 2 * PAD);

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
  it('[RCP-0024] Prod-Geometrie (2048/394/3750) ergibt 2048 x 2048', async () => {
    const o = { jpg: solidJpeg(2048, 2048), width: 2048, height: 2048, oceanMargin: 394, mapSize: 3750 };
    const img = await decode(await renderMap(base(o)));
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[RCP-0024] Datei höchstens 2 000 000 Byte auch bei verrauschtem Quellbild', async () => {
    const c = createCanvas(2048, 2048);
    const x = c.getContext('2d');
    const d = x.createImageData(2048, 2048);
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256);
    x.putImageData(d, 0, 0);
    const noisy = await c.encode('jpeg', 95);
    const out = await renderMap(base({ jpg: noisy, width: 2048, height: 2048, oceanMargin: 394, mapSize: 3750 }));
    expect(out.length).toBeLessThanOrEqual(2_000_000);
  });

  it('[RCP-0024] kleiner Ausschnitt wird auf 2048 px hochskaliert', async () => {
    const img = await decode(
      await renderMap(base({ jpg: solidJpeg(300, 300), width: 300, height: 300, oceanMargin: 0 })),
    );
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[AK Bild] Ergebnis ist ein gültiges JPEG in der Größe von Raster plus Rand (2048 px)', async () => {
    const out = await renderMap(base());
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(out[out.length - 2]).toBe(0xff);
    expect(out[out.length - 1]).toBe(0xd9);
    const img = await decode(out);
    expect(img.w).toBe(OUT);
    expect(img.h).toBe(OUT);
  });

  it('[AK Bild] nicht quadratisches Bild: Breite und Höhe sind Raster plus Rand', async () => {
    const img = await decode(await renderMap(base({ jpg: solidJpeg(600, 400), width: 600, height: 400 })));
    const cw = (MAPSIZE + 2 * PAD) * ((600 - 2 * MARGIN) / MAPSIZE);
    const ch = (MAPSIZE + 2 * PAD) * ((400 - 2 * MARGIN) / MAPSIZE);
    expect(img.w).toBe(2048);
    expect(img.h).toBe(Math.round((ch * 2048) / cw));
  });

  it('[AK Raster] ohne Team und Marker ist das Raster eingezeichnet (Bild unterscheidet sich vom Hintergrund)', async () => {
    const raw = await decode(solidJpeg(OUT, OUT));
    const img = await decode(await renderMap(base()));
    expect(changed(raw, img, SIZE / 2, SIZE / 2, SIZE / 2 - 1)).toBeGreaterThan(300);
  });

  it('[AK Raster] keine Beschriftung in den Zellen: Mitte jeder Zelle bleibt wie die Vorlage', async () => {
    const img = await decode(await renderMap(base()));
    const raw = await decode(solidJpeg(OUT, OUT));
    const n = Math.floor(MAPSIZE / 146.3);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const cx = px((i + 0.5) * CELL);
        const cy = py((j + 0.5) * CELL);
        // Vorlage liegt im Bild um den Rand versetzt, ist aber einfarbig
        expect(changed(raw, img, cx, cy, 10), `Zelle ${i},${j}`).toBe(0);
      }
    }
  });

  it('[AK Raster] Beschriftung steht im Rand: oben Buchstaben, links Zahlen (Pixel weichen vom Meer ab)', async () => {
    const raw = await decode(solidJpeg(OUT, OUT));
    const img = await decode(await renderMap(base()));
    const r = Math.round(0.2 * CELL * (OUT / (MAPSIZE + 2 * PAD)));
    // über Spalte D (Index 3) und links neben Zeile 2
    expect(changed(raw, img, px(3.5 * CELL), py(MAPSIZE) - 2 * r, r)).toBeGreaterThan(5);
    expect(changed(raw, img, px(0) - 2 * r, py(MAPSIZE - 2.5 * CELL), r)).toBeGreaterThan(5);
    // äußerste Ecke des Rands bleibt leer
    expect(changed(raw, img, 3, 3, 2)).toBe(0);
  });

  it('[AK Team] zwei Mitglieder am selben Ort: Namen überlappen nicht (zwei Zeilen untereinander)', async () => {
    const ref = await decode(await renderMap(base()));
    const one = await decode(await renderMap(base({ team: [member({ name: 'Alice' })] })));
    const two = await decode(await renderMap(base({ team: [member({ name: 'Alice' }), member({ name: 'Alice' })] })));
    // Der zweite Name liegt unterhalb des ersten (Zeilenhöhe 1,3 * Schrift; Fenster für Ausgabegröße 2048 px)
    let below = 0;
    for (let y = Math.round(py(750)) + 24; y < Math.round(py(750)) + 80; y++) {
      for (let x = Math.round(px(250)) + 20; x < Math.round(px(250)) + 140; x++) {
        const i = (y * two.w + x) * 4;
        if (Math.abs(two.data[i]! - one.data[i]!) + Math.abs(two.data[i + 1]! - one.data[i + 1]!) > 60) below++;
      }
    }
    expect(below).toBeGreaterThan(20);
    expect(changed(ref, two, px(250), py(750), 60)).toBeGreaterThan(changed(ref, one, px(250), py(750), 60));
  });

  it('[AK Raster] Zuordnung Weltkoordinate -> Pixel stimmt mit gridLabel überein (Punkt in Zelle C3)', async () => {
    const ref = await decode(await renderMap(base()));
    const x = 2.5 * CELL;
    const y = MAPSIZE - 3.5 * CELL;
    expect(gridLabel(x, y, MAPSIZE)).toBe('C3');
    const img = await decode(await renderMap(base({ team: [member({ x, y })] })));
    expect(changed(ref, img, px(x), py(y), 2)).toBeGreaterThan(10);
    // Zellgrenzen im Bild liegen im Abstand einer Zelle
    expect(px(3 * CELL) - px(2 * CELL)).toBeCloseTo((CELL * OUT) / (MAPSIZE + 2 * PAD), 5);
  });

  it('[AK Team] online: gefüllter Punkt an der Position (Weltkoordinaten -> Bild, y gespiegelt)', async () => {
    const ref = await decode(await renderMap(base()));
    const img = await decode(await renderMap(base({ team: [member()] })));
    expect(changed(ref, img, px(250), py(750), 2)).toBeGreaterThan(10);
    // an der an der Horizontalen gespiegelten Stelle ändert sich nichts
    expect(changed(ref, img, px(250), py(250), 10)).toBe(0);
    // und nicht an der an der Vertikalen gespiegelten Stelle
    expect(changed(ref, img, px(750), py(750), 10)).toBe(0);
  });

  it('[AK Team] offline: hohler Punkt, Mitte bleibt Hintergrund, Ring ist sichtbar, anders als online', async () => {
    const ref = await decode(await renderMap(base()));
    const on = await decode(await renderMap(base({ team: [member({ online: true })] })));
    const off = await decode(await renderMap(base({ team: [member({ online: false })] })));
    expect(changed(ref, off, px(250), py(750), 60)).toBeGreaterThan(0);
    expect(changed(ref, off, px(250), py(750), 0)).toBe(0);
    expect(changed(ref, on, px(250), py(750), 0)).toBe(1);
  });

  it('[AK Team] tot: erkennbar anders als lebendig (Kreuz)', async () => {
    const alive = await decode(await renderMap(base({ team: [member({ alive: true })] })));
    const dead = await decode(await renderMap(base({ team: [member({ alive: false })] })));
    expect(changed(alive, dead, px(250), py(750), 20)).toBeGreaterThan(5);
  });

  it('[AK Team] der Name steht am Punkt: anderer Name ergibt anderes Bild, langer Name wirft nicht', async () => {
    const ref = await decode(await renderMap(base()));
    const a = await decode(await renderMap(base({ team: [member({ name: 'Alice' })] })));
    const b = await decode(await renderMap(base({ team: [member({ name: 'Zacharias' })] })));
    expect(changed(ref, a, px(250) + 30, py(750), 60)).toBeGreaterThan(20);
    expect(changed(a, b, px(250) + 30, py(750), 80)).toBeGreaterThan(10);
    const long = await renderMap(base({ team: [member({ name: 'x'.repeat(200) })] }));
    expect(long.length).toBeGreaterThan(1000);
  });

  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[AK Marker] %s: eigenes Symbol an der Position, nur dort',
    async (kind) => {
      const ref = await decode(await renderMap(base()));
      const img = await decode(await renderMap(base({ markers: [marker(kind)] })));
      expect(changed(ref, img, px(250), py(750), 40)).toBeGreaterThan(20);
      expect(changed(ref, img, px(750), py(250), 10)).toBe(0);
    },
  );

  it('[AK Marker] die vier Marker sehen verschieden aus (Symbol/Beschriftung)', async () => {
    const kinds = ['cargo', 'heli', 'chinook', 'crate'] as const;
    const imgs = await Promise.all(kinds.map(async (k) => decode(await renderMap(base({ markers: [marker(k)] })))));
    for (let i = 0; i < imgs.length; i++) {
      for (let j = i + 1; j < imgs.length; j++) {
        expect(changed(imgs[i]!, imgs[j]!, px(250), py(750), 50), `${kinds[i]} vs ${kinds[j]}`).toBeGreaterThan(5);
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
    expect(ref.h / ref.w).toBeCloseTo((2000 - 600) / (3000 - 600), 2);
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
    const cx = ((PAD + 500) * ref.w) / (MAPSIZE + 2 * PAD);
    const cy = ref.h - ((PAD + 500) * ref.h) / (MAPSIZE + 2 * PAD);
    expect(changed(ref, img, cx, cy, 3)).toBeGreaterThan(10);
  });

  it('[AK Größe] Bild genau 2048 px bleibt 2048 px', async () => {
    // cropW = (3600 + 2 * 0,8 * 3600 / 24) * 2000-2*40 / 3600 = 2048 px
    const img = await decode(
      await renderMap(base({ jpg: solidJpeg(2000, 2000), width: 2000, height: 2000, oceanMargin: 40, mapSize: 3600 })),
    );
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });
});
