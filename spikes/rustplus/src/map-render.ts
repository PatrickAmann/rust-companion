// Draw grid, monuments and team positions over data/map.jpg → data/map-preview.jpg
//   pnpm map-render
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { dataDir } from './store.js';

const meta = JSON.parse(readFileSync(join(dataDir, 'map.json'), 'utf8'));
const team = JSON.parse(process.env.TEAM ?? '[]') as { name: string; x: number; y: number; dead?: boolean }[];
const worldSize = Number(process.env.WORLD_SIZE ?? 3750);
const { width, oceanMargin: margin } = meta;
const scale = (width - 2 * margin) / worldSize;
const px = (x: number) => margin + x * scale;
const py = (y: number) => margin + (worldSize - y) * scale;

// Rust's grid: cells of ~146.3 m, columns A, B, … from the left, rows 0, 1, … from the top
const cells = Math.floor(worldSize / 146.3);
const cell = worldSize / cells;
const col = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26));
export const gridOf = (x: number, y: number) => `${col(Math.floor(x / cell))}${Math.floor((worldSize - y) / cell)}`;

const esc = (s: string) => s.replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[c]!);
const label = (t: string) => t.replace(/_display_name|_monument_name|_monument/g, '').replace(/_/g, ' ');
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" font-family="DejaVu Sans">`;
for (let i = 0; i <= cells; i++) {
  const p = margin + i * cell * scale;
  svg += `<line x1="${p}" y1="${margin}" x2="${p}" y2="${width - margin}" stroke="#000" stroke-opacity=".25"/>`;
  svg += `<line x1="${margin}" y1="${p}" x2="${width - margin}" y2="${p}" stroke="#000" stroke-opacity=".25"/>`;
}
for (let c = 0; c < cells; c++)
  for (let r = 0; r < cells; r++)
    svg += `<text x="${margin + c * cell * scale + 4}" y="${margin + r * cell * scale + 16}" font-size="14" fill="#000" fill-opacity=".45">${col(c)}${r}</text>`;
for (const m of meta.monuments ?? []) {
  if (/train_tunnel/.test(m.token)) continue;
  svg += `<text x="${px(m.x)}" y="${py(m.y)}" font-size="22" text-anchor="middle" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke">${esc(label(m.token))}</text>`;
}
for (const t of team) {
  const color = t.dead ? '#e24b4a' : '#1d9e75';
  svg += `<circle cx="${px(t.x)}" cy="${py(t.y)}" r="16" fill="${color}" stroke="#fff" stroke-width="4"/>`;
  svg += `<text x="${px(t.x) + 24}" y="${py(t.y) + 8}" font-size="28" font-weight="bold" fill="#fff" stroke="#000" stroke-width="5" paint-order="stroke">${esc(t.name)} · ${gridOf(t.x, t.y)}</text>`;
}
svg += '</svg>';
const drawn = await sharp(join(dataDir, 'map.jpg')).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
await sharp(drawn)
  .extract({ left: margin - 40, top: margin - 40, width: width - 2 * margin + 80, height: width - 2 * margin + 80 })
  .resize(1400)
  .jpeg({ quality: 82 })
  .toFile(join(dataDir, 'map-preview.jpg'));
console.log(`map-preview.jpg geschrieben (${cells}×${cells} Raster)`);
for (const t of team) console.log(`${t.name}: ${gridOf(t.x, t.y)}`);
