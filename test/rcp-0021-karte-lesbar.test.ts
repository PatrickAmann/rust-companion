// RCP-0021-karte: Kartenbild lesbar (Zuschnitt auf Raster plus Rand, dünnes Raster, Beschriftung nur im Rand,
// überlappungsfreie Team-Namen, größere Symbole). Eingabe ist ein einfarbiges synthetisches JPEG; geprüft wird
// durch Dekodieren des Ergebnisses.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderMap } from '../apps/bot/src/mapimage.js';
import { gridLabel } from '../packages/core/src/team.js';

type Input = Parameters<typeof renderMap>[0];
type Member = Input['team'][number];
type Marker = Input['markers'][number];

function solidJpeg(w: number, h: number, v = 128): Uint8Array {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = `rgb(${v},${v},${v})`;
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
const flat = (w: number, h: number, v = 128): Pixels => ({ w, h, data: new Uint8ClampedArray(w * h * 4).fill(v) });

/** Anzahl der Pixel in einem Rechteck, die sich von der Referenz deutlich unterscheiden */
function changedRect(ref: Pixels, img: Pixels, x0: number, y0: number, x1: number, y1: number): number {
  let n = 0;
  for (let y = Math.max(0, Math.round(y0)); y <= Math.min(img.h - 1, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x <= Math.min(img.w - 1, Math.round(x1)); x++) {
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
const changed = (ref: Pixels, img: Pixels, cx: number, cy: number, r: number) =>
  changedRect(ref, img, cx - r, cy - r, cx + r, cy + r);
const lum = (img: Pixels, x: number, y: number) => {
  const i = (Math.round(y) * img.w + Math.round(x)) * 4;
  return (img.data[i]! + img.data[i + 1]! + img.data[i + 2]!) / 3;
};

const CELL_METERS = 146.3;
/** Geometrie nach Spec: Raster (W-2m) px, n Zellen, Rand 0,8 Zelle, Skalierung auf genau 2048 (RCP-0024) */
function geom(W: number, m: number, mapSize: number) {
  const n = Math.floor(mapSize / CELL_METERS);
  const grid = W - 2 * m;
  const cell = grid / n;
  const edge = 0.8 * cell;
  const crop = grid + 2 * edge;
  const out = Math.round(crop * (2048 / crop));
  const s = out / crop;
  return {
    n,
    cell: cell * s,
    edge: edge * s,
    out,
    px: (x: number) => (edge + (x * grid) / mapSize) * s,
    py: (y: number) => out - (edge + (y * grid) / mapSize) * s,
  };
}

const SIZE = 1000;
const MARGIN = 100;
const MAPSIZE = 1000;
const G = geom(SIZE, MARGIN, MAPSIZE);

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

describe('RCP-0021-karte Reproduktion (prod: mapSize 3750, 2048 px, Raster 335..1595)', () => {
  const W = 2048;
  const M = 394; // Raster 1260 px breit
  const MS = 3750;
  const g = geom(W, M, MS);
  const o = () => ({ jpg: solidJpeg(W, W), width: W, height: W, oceanMargin: M, mapSize: MS });

  it('[Repro] kein Meer außerhalb: Ausgabe ist Raster plus schmaler Rand, auf 2048 px skaliert', async () => {
    const img = await decode(await renderMap(base(o())));
    expect(g.n).toBe(25);
    expect(Math.abs(img.w - g.out)).toBeLessThanOrEqual(2);
    expect(Math.abs(img.h - g.out)).toBeLessThanOrEqual(2);
    expect(img.w).toBe(2048);
  });

  it('[Repro] keine Beschriftung in den 625 Zellen: Zellmitten bleiben wie die Vorlage', async () => {
    const img = await decode(await renderMap(base(o())));
    const ref = flat(img.w, img.h);
    const r = Math.floor(g.cell / 2) - 6;
    let bad = 0;
    for (let i = 0; i < g.n; i++) {
      for (let j = 0; j < g.n; j++) {
        const cx = g.edge + (i + 0.5) * g.cell;
        const cy = g.edge + (j + 0.5) * g.cell;
        if (changed(ref, img, cx, cy, r) > 3) bad++;
      }
    }
    expect(bad).toBe(0);
  });

  it('[Repro] zwei Mitglieder am selben Ort: Namen überlappen nicht', async () => {
    const mk = (name: string): Member => member({ name, x: 1875, y: 1875 });
    const ref = await decode(await renderMap(base(o())));
    const a = await decode(await renderMap(base({ ...o(), team: [mk('Mmmmmmmm')] })));
    const b = await decode(await renderMap(base({ ...o(), team: [mk('Wwwwwwww')] })));
    const both = await decode(await renderMap(base({ ...o(), team: [mk('Mmmmmmmm'), mk('Wwwwwwww')] })));
    const cx = g.px(1875);
    const cy = g.py(1875);
    const region = [cx + 12, cy - 80, cx + 260, cy + 120] as const;
    const nA = changedRect(ref, a, ...region);
    const nB = changedRect(ref, b, ...region);
    const nBoth = changedRect(ref, both, ...region);
    expect(nA).toBeGreaterThan(50);
    expect(nBoth).toBeGreaterThanOrEqual(0.9 * (nA + nB));
  });
});

describe('RCP-0021-karte Zuschnitt', () => {
  it('[AK Zuschnitt] Ausgabegröße = Raster plus 0,8 Zelle Rand je Seite (1000 px, Rand 100, mapSize 1000, skaliert auf 2048 px)', async () => {
    const out = await renderMap(base());
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    const img = await decode(out);
    expect(Math.abs(img.w - G.out)).toBeLessThanOrEqual(2);
    expect(Math.abs(img.h - G.out)).toBeLessThanOrEqual(2);
  });

  it('[AK Zuschnitt] Meer außerhalb von Raster und Rand wird abgeschnitten (Ozeanrand 300)', async () => {
    const img = await decode(await renderMap(base({ oceanMargin: 300 })));
    const g = geom(SIZE, 300, MAPSIZE);
    expect(Math.abs(img.w - g.out)).toBeLessThanOrEqual(2);
    expect(img.w).toBe(2048);
    // Zuschnitt stimmt: Teampunkt außerhalb der Mitte liegt nach Raster plus Rand (~377 px), nicht wie ohne Zuschnitt (~696 px)
    const ref = await decode(await renderMap(base({ oceanMargin: 300 })));
    const m = await decode(await renderMap(base({ oceanMargin: 300, team: [member({ x: 100, y: 900 })] })));
    expect(changed(ref, m, g.px(100), g.py(900), 4)).toBeGreaterThan(10);
    const noCrop = (2048 * (300 + 0.4 * 100)) / 1000;
    expect(changed(ref, m, noCrop, noCrop, 12)).toBe(0);
  });

  it('[AK Zuschnitt] längste Seite genau 2048 px, Koordinaten gelten nach der Verkleinerung', async () => {
    const W = 3000;
    const g = geom(W, 300, MAPSIZE);
    expect(g.out).toBe(2048);
    const o = { jpg: solidJpeg(W, W), width: W, height: W, oceanMargin: 300 };
    const ref = await decode(await renderMap(base(o)));
    expect(Math.max(ref.w, ref.h)).toBeLessThanOrEqual(2048);
    expect(Math.abs(ref.w - 2048)).toBeLessThanOrEqual(1);
    const img = await decode(await renderMap(base({ ...o, team: [member({ x: 500, y: 500 })] })));
    expect(changed(ref, img, g.px(500), g.py(500), 4)).toBeGreaterThan(10);
  });

  it('[AK Zuschnitt] kleinere Bilder werden auf 2048 px hochskaliert (Ozeanrand 0)', async () => {
    const img = await decode(await renderMap(base({ oceanMargin: 0 })));
    const g = geom(SIZE, 0, MAPSIZE);
    expect(Math.abs(img.w - g.out)).toBeLessThanOrEqual(2);
    expect(img.w).toBe(2048);
    // Teampunkt außerhalb der Mitte liegt an der hochskalierten Position
    const m = await decode(await renderMap(base({ oceanMargin: 0, team: [member({ x: 100, y: 900 })] })));
    expect(changed(img, m, g.px(100), g.py(900), 4)).toBeGreaterThan(10);
    // Randstreifen außerhalb des Quellbilds hat Meeresfarbe (Quellfarbe), nicht leer
    expect(changed(flat(img.w, img.h), img, 3, 3, 2)).toBe(0);
  });
});

describe('RCP-0021-karte Raster', () => {
  it('[AK Raster] Mitte jeder Zelle ohne Team/Marker bleibt wie die Vorlage (keine Beschriftung in den Zellen)', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let i = 0; i < G.n; i++) {
      for (let j = 0; j < G.n; j++) {
        const cx = G.edge + (i + 0.5) * G.cell;
        const cy = G.edge + (j + 0.5) * G.cell;
        expect(changed(ref, img, cx, cy, Math.floor(G.cell / 2) - 8), `Zelle ${i},${j}`).toBe(0);
      }
    }
  });

  it('[AK Raster] Linien sind dünn und halbtransparent (kein volles Weiß, höchstens ~3 px je 1000 px Ausgabe)', async () => {
    const img = await decode(await renderMap(base()));
    const y = G.edge + 2.5 * G.cell;
    const lx = G.edge + G.cell;
    let max = 0;
    let bright = 0;
    for (let x = Math.round(lx) - 6; x <= Math.round(lx) + 6; x++) {
      const v = lum(img, x, y);
      max = Math.max(max, v);
      if (v > 140) bright++;
    }
    expect(max).toBeGreaterThan(140);
    expect(max).toBeLessThan(215);
    expect(bright).toBeLessThanOrEqual(6); // 3 px bei Ausgabegröße ~1000, hier ~2048 px
  });

  it('[AK Raster] Buchstaben über jeder Spalte im oberen Rand', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let i = 0; i < G.n; i++) {
      const cx = G.edge + (i + 0.5) * G.cell;
      expect(changedRect(ref, img, cx - 20, 2, cx + 20, G.edge - 4), `Spalte ${i}`).toBeGreaterThan(40);
    }
  });

  it('[AK Raster] Zahlen links neben jeder Zeile im linken Rand', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let j = 0; j < G.n; j++) {
      const cy = G.edge + (j + 0.5) * G.cell;
      expect(changedRect(ref, img, 2, cy - 20, G.edge - 4, cy + 20), `Zeile ${j}`).toBeGreaterThan(40);
    }
  });

  it('[AK Raster] keine Randbeschriftung unten und rechts', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    expect(changedRect(ref, img, G.edge + G.cell, img.h - G.edge + 4, img.w - G.edge - G.cell, img.h - 2)).toBe(0);
    expect(changedRect(ref, img, img.w - G.edge + 4, G.edge + G.cell, img.w - 2, img.h - G.edge - G.cell)).toBe(0);
  });

  it('[AK Planquadrate] Weltkoordinate -> Pixel stimmt mit gridLabel überein', async () => {
    const ref = await decode(await renderMap(base()));
    const pts: [number, number][] = [
      [30, 970],
      [250, 750],
      [520, 480],
      [830, 100],
      [990, 10],
    ];
    for (const [x, y] of pts) {
      const img = await decode(await renderMap(base({ team: [member({ x, y, name: '' })] })));
      const cx = G.px(x);
      const cy = G.py(y);
      expect(changed(ref, img, cx, cy, 3), `Punkt ${x},${y}`).toBeGreaterThan(10);
      const col = Math.floor((cx - G.edge) / G.cell);
      const row = Math.floor((cy - G.edge) / G.cell);
      expect(`${String.fromCharCode(65 + col)}${row}`).toBe(gridLabel(x, y, MAPSIZE));
    }
  });
});

describe('RCP-0021-karte Team', () => {
  it('[AK Team] Punkt hat Radius mindestens 6 px', async () => {
    const ref = await decode(await renderMap(base()));
    const img = await decode(await renderMap(base({ team: [member({ name: '' })] })));
    expect(changed(ref, img, G.px(250), G.py(750), 5)).toBeGreaterThanOrEqual(60);
  });

  it('[AK Team] online/offline/tot bleiben unterscheidbar (bestehendes Verhalten RCP-0019)', async () => {
    const on = await decode(await renderMap(base({ team: [member({ online: true })] })));
    const off = await decode(await renderMap(base({ team: [member({ online: false })] })));
    const dead = await decode(await renderMap(base({ team: [member({ alive: false })] })));
    expect(changed(on, off, G.px(250), G.py(750), 12)).toBeGreaterThan(5);
    expect(changed(on, dead, G.px(250), G.py(750), 12)).toBeGreaterThan(5);
  });

  it.each([
    ['hell', 235],
    ['dunkel', 20],
  ])('[AK Team] Name auf %s lesbar (hebt sich vom Untergrund ab, Kontur)', async (_n, v) => {
    const bg = solidJpeg(SIZE, SIZE, v);
    const ref = await decode(await renderMap(base({ jpg: bg })));
    const img = await decode(await renderMap(base({ jpg: bg, team: [member({ name: 'Alice' })] })));
    const cx = G.px(250);
    const cy = G.py(750);
    expect(changedRect(ref, img, cx + 12, cy - 20, cx + 150, cy + 20)).toBeGreaterThan(80);
    let min = 255;
    let max = 0;
    for (let y = cy - 20; y <= cy + 20; y++) {
      for (let x = cx + 12; x <= cx + 150; x++) {
        if (changedRect(ref, img, x, y, x, y) === 0) continue; // nur Pixel, die der Name verändert (nicht Rasterlinien)
        min = Math.min(min, lum(img, x, y));
        max = Math.max(max, lum(img, x, y));
      }
    }
    if (v > 128) expect(min).toBeLessThan(100);
    else expect(max - v).toBeGreaterThan(80);
  });

  it('[AK Team] zwei Mitglieder am selben Ort: Namen untereinander, kein Überlappen', async () => {
    const mk = (name: string): Member => member({ name, x: 500, y: 500 });
    const ref = await decode(await renderMap(base()));
    const a = await decode(await renderMap(base({ team: [mk('Mmmmmmmm')] })));
    const b = await decode(await renderMap(base({ team: [mk('Wwwwwwww')] })));
    const both = await decode(await renderMap(base({ team: [mk('Mmmmmmmm'), mk('Wwwwwwww')] })));
    const cx = G.px(500);
    const cy = G.py(500);
    const region = [cx + 24, cy - 120, cx + 500, cy + 200] as const;
    const nA = changedRect(ref, a, ...region);
    const nB = changedRect(ref, b, ...region);
    const nBoth = changedRect(ref, both, ...region);
    expect(nA).toBeGreaterThan(50);
    expect(nBoth).toBeGreaterThanOrEqual(0.9 * (nA + nB));
    const span = (img: Pixels) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let y = Math.round(region[1]); y <= region[3]; y++) {
        if (changedRect(ref, img, region[0], y, region[2], y) > 0) {
          lo = Math.min(lo, y);
          hi = Math.max(hi, y);
        }
      }
      return hi - lo;
    };
    expect(span(both)).toBeGreaterThanOrEqual(span(a) + 16);
  });

  it('[AK Team] weit entfernte Mitglieder werden nicht versetzt', async () => {
    const ref = await decode(await renderMap(base()));
    const one = await decode(await renderMap(base({ team: [member({ x: 250, y: 750 })] })));
    const two = await decode(
      await renderMap(base({ team: [member({ x: 250, y: 750 }), member({ name: 'Bob', x: 750, y: 250 })] })),
    );
    expect(changed(one, two, G.px(250), G.py(750), 100)).toBe(0);
    expect(changed(ref, two, G.px(750), G.py(250), 12)).toBeGreaterThan(10);
  });

  it('[AK Team] langer Name wirft nicht', async () => {
    const out = await renderMap(base({ team: [member({ name: 'x'.repeat(200) })] }));
    expect(out.length).toBeGreaterThan(1000);
  });
});

describe('RCP-0021-karte Marker', () => {
  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[AK Marker] %s: Symbol mindestens 18 px, an der Position, nur dort',
    async (kind) => {
      const ref = await decode(await renderMap(base()));
      const img = await decode(await renderMap(base({ markers: [marker(kind)] })));
      expect(changed(ref, img, G.px(250), G.py(750), 9)).toBeGreaterThan(80);
      expect(changed(ref, img, G.px(750), G.py(250), 12)).toBe(0);
    },
  );

  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[AK Marker] %s: Symbol in Prod-Geometrie mindestens 18 * 2048/1341 px ausgedehnt',
    async (kind) => {
      const W = 2048;
      const g = geom(W, 394, 3750);
      const o = { jpg: solidJpeg(W, W), width: W, height: W, oceanMargin: 394, mapSize: 3750 };
      const ref = await decode(await renderMap(base(o)));
      const img = await decode(await renderMap(base({ ...o, markers: [marker(kind, 1500, 2250)] })));
      const cx = Math.round(g.px(1500));
      const cy = Math.round(g.py(2250));
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (let y = cy - 24; y <= cy + 24; y++) {
        for (let x = cx - 24; x <= cx + 24; x++) {
          if (changedRect(ref, img, x, y, x, y) > 0) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
        }
      }
      expect(x1 - x0 + 1, 'Breite').toBeGreaterThanOrEqual(18 * (2048 / 1341));
      expect(y1 - y0 + 1, 'Höhe').toBeGreaterThanOrEqual(18 * (2048 / 1341));
    },
  );

  it('[AK Marker] die vier Marker sehen verschieden aus', async () => {
    const kinds = ['cargo', 'heli', 'chinook', 'crate'] as const;
    const imgs = await Promise.all(kinds.map(async (k) => decode(await renderMap(base({ markers: [marker(k)] })))));
    for (let i = 0; i < imgs.length; i++) {
      for (let j = i + 1; j < imgs.length; j++) {
        expect(changed(imgs[i]!, imgs[j]!, G.px(250), G.py(750), 50), `${kinds[i]} vs ${kinds[j]}`).toBeGreaterThan(5);
      }
    }
  });

  it('[AK Marker] Symbol auf hellem wie dunklem Untergrund sichtbar (Kontur)', async () => {
    for (const v of [235, 20]) {
      const bg = solidJpeg(SIZE, SIZE, v);
      const ref = await decode(await renderMap(base({ jpg: bg })));
      const img = await decode(await renderMap(base({ jpg: bg, markers: [marker('heli')] })));
      expect(changed(ref, img, G.px(250), G.py(750), 9), `Grund ${v}`).toBeGreaterThan(80);
    }
  });
});
