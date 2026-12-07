import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { renderMap } from '../src/mapimage.js';

async function background(size: number): Promise<Uint8Array> {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#204060';
  ctx.fillRect(0, 0, size, size);
  return canvas.encode('jpeg', 90);
}

describe('RCP-0019 renderMap (Implementierung)', () => {
  it('liefert ein JPEG, zeichnet das Team an die Weltposition und verkleinert über 2048 px', async () => {
    const jpg = await background(3000);
    const out = await renderMap({
      jpg,
      width: 3000,
      height: 3000,
      oceanMargin: 500,
      mapSize: 3000,
      team: [{ name: 'Alice', x: 1500, y: 1500, online: true, alive: true }],
      markers: [{ kind: 'cargo', x: 500, y: 2500 }],
    });
    expect([out[0], out[1]]).toEqual([0xff, 0xd8]);
    const img = await loadImage(Buffer.from(out));
    expect(img.width).toBe(2048);
    expect(img.height).toBe(2048);
    const canvas = createCanvas(2048, 2048);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // Mitte: Weltposition (1500, 1500) liegt bei der halben Bildgröße
    const [r, g, b] = ctx.getImageData(1024, 1024, 1, 1).data;
    expect(g!).toBeGreaterThan(r! + 40);
    expect(g!).toBeGreaterThan(b! + 40);
    // Cargo bei (500, 2500): Rand 500 * 2048/3000, Kartenbreite 2048 - 2 * Rand
    const margin = (500 * 2048) / 3000;
    const span = 2048 - 2 * margin;
    const [cr, , cb] = ctx.getImageData(
      Math.round(margin + (500 * span) / 3000),
      Math.round(2048 - margin - (2500 * span) / 3000),
      1,
      1,
    ).data;
    expect(cr!).toBeGreaterThan(cb! + 80);
  });
});
