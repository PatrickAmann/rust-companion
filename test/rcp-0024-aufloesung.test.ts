// RCP-0024-aufloesung: Kartenbild immer 2048 px (Ausschnitt nach RCP-0021 wird hoch- oder heruntergerechnet),
// Zeichnung in Zielauflösung, Dateigröße <= 2 000 000 Byte. Geprüft durch Dekodieren des Ergebnisses.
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
/** Verrauschtes Quellbild (pseudozufällig, deterministisch) */
function noisyJpeg(w: number, h: number): Uint8Array {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(w, h);
  let s = 12345;
  for (let i = 0; i < w * h * 4; i += 4) {
    for (let k = 0; k < 3; k++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      id.data[i + k] = (s >> 16) & 255;
    }
    id.data[i + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return new Uint8Array(c.toBuffer('image/jpeg', 95));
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
/** Geometrie nach Spec: Ausschnitt (Raster plus 0,8 Zellen Rand) wird auf genau 2048 px Kantenlänge skaliert */
function geom(W: number, m: number, mapSize: number) {
  const n = Math.floor(mapSize / CELL_METERS);
  const grid = W - 2 * m;
  const cell = grid / n;
  const edge = 0.8 * cell;
  const crop = grid + 2 * edge;
  const out = 2048;
  const s = out / crop;
  return {
    n,
    s,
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

const PROD = { jpg: solidJpeg(2048, 2048), width: 2048, height: 2048, oceanMargin: 394, mapSize: 3750 };

describe('RCP-0024-aufloesung Ausgabegröße', () => {
  it('[AK 2048 px] kleiner Ausschnitt (1000 px, Rand 100, ~1013 px) wird auf 2048 hochskaliert', async () => {
    const out = await renderMap(base());
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    const img = await decode(out);
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[AK 2048 px] sehr kleines Quellbild (400 px) ergibt ebenfalls 2048', async () => {
    const img = await decode(
      await renderMap(base({ jpg: solidJpeg(400, 400), width: 400, height: 400, oceanMargin: 40 })),
    );
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[Schnittstelle] größerer Ausschnitt wird auf 2048 verkleinert (3000 px, Rand 300)', async () => {
    const W = 3000;
    const o = { jpg: solidJpeg(W, W), width: W, height: W, oceanMargin: 300 };
    const img = await decode(await renderMap(base(o)));
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[Schnittstelle] Seitenverhältnis bleibt 1:1 (quadratisches Quellbild, verschiedene Ränder)', async () => {
    for (const m of [0, 100, 300]) {
      const img = await decode(await renderMap(base({ oceanMargin: m })));
      expect(img.w, `Rand ${m}`).toBe(2048);
      expect(img.h, `Rand ${m}`).toBe(2048);
    }
  });

  it('[Test Prod-Geometrie] 2048 / 394 / 3750 ergibt 2048 x 2048', async () => {
    const img = await decode(await renderMap(base(PROD)));
    expect(img.w).toBe(2048);
    expect(img.h).toBe(2048);
  });

  it('[AK Dateigröße] verrauschtes Prod-Quellbild: Datei höchstens 2 000 000 Byte, weiterhin gültiges JPEG 2048', async () => {
    const out = await renderMap(base({ ...PROD, jpg: noisyJpeg(2048, 2048) }));
    expect(out.length).toBeLessThanOrEqual(2_000_000);
    const img = await decode(out);
    expect(img.w).toBe(2048);
  });

  it('[AK Dateigröße] verrauschtes kleines Quellbild (hochskaliert): höchstens 2 000 000 Byte', async () => {
    const out = await renderMap(base({ jpg: noisyJpeg(SIZE, SIZE) }));
    expect(out.length).toBeLessThanOrEqual(2_000_000);
  });

  it('[AK Dateigröße] Prod-Bild mit Team und Markern bleibt klein (< 2 000 000 Byte)', async () => {
    const out = await renderMap(
      base({ ...PROD, team: [member({ x: 1500, y: 2250 })], markers: [marker('cargo', 500, 500)] }),
    );
    expect(out.length).toBeLessThanOrEqual(2_000_000);
  });
});

describe('RCP-0024-aufloesung Raster in Zielauflösung', () => {
  it('[AK Raster scharf] Mitte jeder Zelle bleibt wie die Vorlage (keine Beschriftung in den Zellen)', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let i = 0; i < G.n; i++) {
      for (let j = 0; j < G.n; j++) {
        const cx = G.edge + (i + 0.5) * G.cell;
        const cy = G.edge + (j + 0.5) * G.cell;
        expect(changed(ref, img, cx, cy, Math.floor(G.cell / 2) - 10), `Zelle ${i},${j}`).toBe(0);
      }
    }
  });

  it('[AK Raster scharf] Linien dünn und halbtransparent (kein volles Weiß, schmal im Verhältnis zur Zelle)', async () => {
    const img = await decode(await renderMap(base()));
    const y = G.edge + 2.5 * G.cell;
    const lx = G.edge + G.cell;
    let max = 0;
    let bright = 0;
    for (let x = Math.round(lx) - 10; x <= Math.round(lx) + 10; x++) {
      const v = lum(img, x, y);
      max = Math.max(max, v);
      if (v > 140) bright++;
    }
    expect(max).toBeGreaterThan(140);
    expect(max).toBeLessThan(215);
    expect(bright).toBeLessThanOrEqual(6);
  });

  it('[AK Raster scharf] Buchstaben über jeder Spalte im oberen Rand', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let i = 0; i < G.n; i++) {
      const cx = G.edge + (i + 0.5) * G.cell;
      expect(changedRect(ref, img, cx - 40, 2, cx + 40, G.edge - 4), `Spalte ${i}`).toBeGreaterThan(100);
    }
  });

  it('[AK Raster scharf] Zahlen links neben jeder Zeile im linken Rand', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    for (let j = 0; j < G.n; j++) {
      const cy = G.edge + (j + 0.5) * G.cell;
      expect(changedRect(ref, img, 2, cy - 40, G.edge - 4, cy + 40), `Zeile ${j}`).toBeGreaterThan(100);
    }
  });

  it('[AK Raster scharf] Randschrift skaliert mit: Schrifthöhe im oberen Rand der Prod-Geometrie mindestens 24 px (unskaliert ~20 px, skaliert ~30 px)', async () => {
    const g = geom(2048, 394, 3750);
    const img = await decode(await renderMap(base(PROD)));
    const ref = flat(img.w, img.h);
    const cx = g.edge + 0.5 * g.cell;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let y = 0; y < g.edge; y++) {
      if (changedRect(ref, img, cx - g.cell / 2 + 4, y, cx + g.cell / 2 - 4, y) > 0) {
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    expect(y1 - y0 + 1).toBeGreaterThanOrEqual(24);
  });

  it('[AK Raster scharf] keine Randbeschriftung unten und rechts', async () => {
    const img = await decode(await renderMap(base()));
    const ref = flat(img.w, img.h);
    expect(changedRect(ref, img, G.edge + G.cell, img.h - G.edge + 6, img.w - G.edge - G.cell, img.h - 2)).toBe(0);
    expect(changedRect(ref, img, img.w - G.edge + 6, G.edge + G.cell, img.w - 2, img.h - G.edge - G.cell)).toBe(0);
  });
});

describe('RCP-0024-aufloesung Planquadrate und Lage', () => {
  it('[AK Planquadrate] Weltkoordinate -> Pixel stimmt mit gridLabel überein (2048-px-Ausgabe)', async () => {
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
      expect(changed(ref, img, cx, cy, 4), `Punkt ${x},${y}`).toBeGreaterThan(20);
      const col = Math.floor((cx - G.edge) / G.cell);
      const row = Math.floor((cy - G.edge) / G.cell);
      expect(`${String.fromCharCode(65 + col)}${row}`).toBe(gridLabel(x, y, MAPSIZE));
    }
  });

  it('[AK Planquadrate] Prod-Geometrie: Punkt liegt an der erwarteten Stelle', async () => {
    const g = geom(2048, 394, 3750);
    const ref = await decode(await renderMap(base(PROD)));
    const img = await decode(await renderMap(base({ ...PROD, team: [member({ x: 1875, y: 1875, name: '' })] })));
    expect(changed(ref, img, g.px(1875), g.py(1875), 5)).toBeGreaterThan(30);
  });
});

describe('RCP-0024-aufloesung Team', () => {
  it('[AK Größen skalieren] Team-Punkt ist mindestens so groß wie in RCP-0021 (Radius >= 6 px)', async () => {
    const ref = await decode(await renderMap(base()));
    const img = await decode(await renderMap(base({ team: [member({ name: '' })] })));
    expect(changed(ref, img, G.px(250), G.py(750), 5)).toBeGreaterThanOrEqual(60);
  });

  it('[AK Größen skalieren] Punkt in Prod-Geometrie skaliert mit (Durchmesser >= 12 * 2048/1341)', async () => {
    const g = geom(2048, 394, 3750);
    const ref = await decode(await renderMap(base(PROD)));
    const img = await decode(await renderMap(base({ ...PROD, team: [member({ x: 1500, y: 2250, name: '' })] })));
    const cx = Math.round(g.px(1500));
    const cy = Math.round(g.py(2250));
    let x0 = Infinity;
    let x1 = -Infinity;
    for (let y = cy - 4; y <= cy + 4; y++) {
      for (let x = cx - 30; x <= cx + 30; x++) {
        if (changedRect(ref, img, x, y, x, y) > 0) {
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
        }
      }
    }
    expect(x1 - x0 + 1).toBeGreaterThanOrEqual(12 * (2048 / 1341));
  });

  it('[AK Größen skalieren] online/offline/tot bleiben unterscheidbar (RCP-0021)', async () => {
    const on = await decode(await renderMap(base({ team: [member({ online: true })] })));
    const off = await decode(await renderMap(base({ team: [member({ online: false })] })));
    const dead = await decode(await renderMap(base({ team: [member({ alive: false })] })));
    expect(changed(on, off, G.px(250), G.py(750), 14)).toBeGreaterThan(5);
    expect(changed(on, dead, G.px(250), G.py(750), 14)).toBeGreaterThan(5);
  });

  it.each([
    ['hell', 235],
    ['dunkel', 20],
  ])('[AK Namen scharf] Name auf %s lesbar (Kontur)', async (_n, v) => {
    const bg = solidJpeg(SIZE, SIZE, v);
    const ref = await decode(await renderMap(base({ jpg: bg })));
    const img = await decode(await renderMap(base({ jpg: bg, team: [member({ name: 'Alice' })] })));
    const cx = G.px(250);
    const cy = G.py(750);
    expect(changedRect(ref, img, cx + 14, cy - 40, cx + 300, cy + 40)).toBeGreaterThan(150);
    let min = 255;
    let max = 0;
    for (let y = cy - 40; y <= cy + 40; y++) {
      for (let x = cx + 14; x <= cx + 300; x++) {
        if (changedRect(ref, img, x, y, x, y) === 0) continue;
        min = Math.min(min, lum(img, x, y));
        max = Math.max(max, lum(img, x, y));
      }
    }
    if (v > 128) expect(min).toBeLessThan(100);
    else expect(max - v).toBeGreaterThan(80);
  });

  it('[AK Namen scharf] Name in Prod-Geometrie mindestens 60 px breit (unskaliert ~50 px, skaliert ~80 px)', async () => {
    const g = geom(2048, 394, 3750);
    const ref = await decode(await renderMap(base(PROD)));
    const img = await decode(await renderMap(base({ ...PROD, team: [member({ name: 'Alice', x: 1500, y: 2250 })] })));
    const cx = g.px(1500);
    const cy = g.py(2250);
    let x1 = -Infinity;
    for (let x = cx + 14; x <= cx + 400; x++) {
      if (changedRect(ref, img, x, cy - 40, x, cy + 40) > 0) x1 = Math.max(x1, x);
    }
    expect(x1 - (cx + 14)).toBeGreaterThanOrEqual(60);
  });

  it('[AK Lage] zwei Mitglieder am selben Ort: Namen überlappen nicht', async () => {
    const mk = (name: string): Member => member({ name, x: 500, y: 500 });
    const ref = await decode(await renderMap(base()));
    const a = await decode(await renderMap(base({ team: [mk('Mmmmmmmm')] })));
    const b = await decode(await renderMap(base({ team: [mk('Wwwwwwww')] })));
    const both = await decode(await renderMap(base({ team: [mk('Mmmmmmmm'), mk('Wwwwwwww')] })));
    const cx = G.px(500);
    const cy = G.py(500);
    const region = [cx + 14, cy - 120, cx + 500, cy + 200] as const;
    const nA = changedRect(ref, a, ...region);
    const nB = changedRect(ref, b, ...region);
    const nBoth = changedRect(ref, both, ...region);
    expect(nA).toBeGreaterThan(100);
    expect(nBoth).toBeGreaterThanOrEqual(0.9 * (nA + nB));
  });

  it('[AK Lage] weit entfernte Mitglieder werden nicht versetzt', async () => {
    const one = await decode(await renderMap(base({ team: [member({ x: 250, y: 750 })] })));
    const two = await decode(
      await renderMap(base({ team: [member({ x: 250, y: 750 }), member({ name: 'Bob', x: 750, y: 250 })] })),
    );
    expect(changed(one, two, G.px(250), G.py(750), 200)).toBe(0);
  });

  it('[AK Größen skalieren] langer Name wirft nicht und Datei bleibt klein', async () => {
    const out = await renderMap(base({ team: [member({ name: 'x'.repeat(200) })] }));
    expect(out.length).toBeGreaterThan(1000);
    expect(out.length).toBeLessThanOrEqual(2_000_000);
  });
});

describe('RCP-0024-aufloesung Marker', () => {
  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[AK Symbole scharf] %s: Symbol an der Position, nur dort',
    async (kind) => {
      const ref = await decode(await renderMap(base()));
      const img = await decode(await renderMap(base({ markers: [marker(kind)] })));
      expect(changed(ref, img, G.px(250), G.py(750), 14)).toBeGreaterThan(200);
      expect(changed(ref, img, G.px(750), G.py(250), 20)).toBe(0);
    },
  );

  it.each(['cargo', 'heli', 'chinook', 'crate'] as const)(
    '[Test Symbole skalieren] %s: Symbol in Prod-Geometrie mindestens 18 * 2048/1341 px ausgedehnt',
    async (kind) => {
      const g = geom(2048, 394, 3750);
      const ref = await decode(await renderMap(base(PROD)));
      const img = await decode(await renderMap(base({ ...PROD, markers: [marker(kind, 1500, 2250)] })));
      const cx = Math.round(g.px(1500));
      const cy = Math.round(g.py(2250));
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (let y = cy - 40; y <= cy + 40; y++) {
        for (let x = cx - 40; x <= cx + 40; x++) {
          if (changedRect(ref, img, x, y, x, y) > 0) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
        }
      }
      const min = 18 * (2048 / 1341);
      expect(x1 - x0 + 1, 'Breite').toBeGreaterThanOrEqual(min);
      expect(y1 - y0 + 1, 'Höhe').toBeGreaterThanOrEqual(min);
    },
  );

  it('[AK Symbole scharf] die vier Marker sehen verschieden aus', async () => {
    const kinds = ['cargo', 'heli', 'chinook', 'crate'] as const;
    const imgs = await Promise.all(kinds.map(async (k) => decode(await renderMap(base({ markers: [marker(k)] })))));
    for (let i = 0; i < imgs.length; i++) {
      for (let j = i + 1; j < imgs.length; j++) {
        expect(changed(imgs[i]!, imgs[j]!, G.px(250), G.py(750), 80), `${kinds[i]} vs ${kinds[j]}`).toBeGreaterThan(5);
      }
    }
  });

  it('[AK Symbole scharf] Symbol auf hellem wie dunklem Untergrund sichtbar (Kontur)', async () => {
    for (const v of [235, 20]) {
      const bg = solidJpeg(SIZE, SIZE, v);
      const ref = await decode(await renderMap(base({ jpg: bg })));
      const img = await decode(await renderMap(base({ jpg: bg, markers: [marker('heli')] })));
      expect(changed(ref, img, G.px(250), G.py(750), 14), `Grund ${v}`).toBeGreaterThan(200);
    }
  });
});
