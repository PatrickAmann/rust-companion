// Kartenbild: Rust+-Karte mit Raster, Team und Markern (@napi-rs/canvas).
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { printable } from './rustplus/ports.js';
import { gridLabel } from './team.js';

const MAX_SIDE = 2048;
const MAX_BYTES = 2_000_000;
const JPEG_QUALITIES = [80, 70, 60];
const CELL_METERS = 146.3;
const FONT = 'DejaVu Sans Bold';

export interface MapMarker {
  kind: 'cargo' | 'heli' | 'chinook' | 'crate';
  x: number;
  y: number;
}

export interface MapTeamMember {
  name: string;
  x: number;
  y: number;
  online: boolean;
  alive: boolean;
}

export interface MapInput {
  jpg: Uint8Array;
  width: number;
  height: number;
  oceanMargin: number;
  mapSize: number;
  team: MapTeamMember[];
  markers: MapMarker[];
}

const MARKER_STYLE: Record<MapMarker['kind'], { label: string; color: string }> = {
  cargo: { label: 'Cargo', color: '#ff9800' },
  heli: { label: 'Heli', color: '#e53935' },
  chinook: { label: 'Chinook', color: '#ab47bc' },
  crate: { label: 'Kiste', color: '#ffeb3b' },
};

let fontRegistered = false;
function registerFont(): void {
  if (fontRegistered) return;
  const path = fileURLToPath(new URL('../assets/fonts/DejaVuSans-Bold.ttf', import.meta.url));
  if (!GlobalFonts.registerFromPath(path, FONT)) throw new Error(`Schrift nicht ladbar: ${path}`);
  fontRegistered = true;
}

function label(ctx: SKRSContext2D, s: string, x: number, y: number, size: number, color: string): void {
  ctx.font = `${size}px "${FONT}"`;
  ctx.lineWidth = size / 4;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.strokeText(s, x, y);
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

export async function renderMap(input: MapInput): Promise<Uint8Array> {
  registerFont();
  const n = Math.max(1, Math.floor(input.mapSize / CELL_METERS));
  const cell = input.mapSize / n;
  // Quellpixel je Meter; Zuschnitt = Raster plus Rand von 0,8 Zellen
  const sx = (input.width - 2 * input.oceanMargin) / input.mapSize;
  const sy = (input.height - 2 * input.oceanMargin) / input.mapSize;
  const padM = 0.8 * cell;
  const cropX = input.oceanMargin - padM * sx;
  const cropY = input.oceanMargin - padM * sy;
  const cropW = (input.mapSize + 2 * padM) * sx;
  const cropH = (input.mapSize + 2 * padM) * sy;
  const scale = MAX_SIDE / Math.max(cropW, cropH);
  // Größenfaktor gegenüber RCP-0021 (dort 1 bei unskaliertem Ausschnitt)
  const u = Math.max(1, scale);
  const W = Math.max(1, Math.round(cropW * scale));
  const H = Math.max(1, Math.round(cropH * scale));
  const kx = W / (input.mapSize + 2 * padM);
  const ky = H / (input.mapSize + 2 * padM);
  const toX = (x: number) => (padM + x) * kx;
  const toY = (y: number) => H - (padM + y) * ky;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const src = await loadImage(Buffer.from(input.jpg));
  // Bereiche außerhalb des Quellbilds: Meeresfarbe aus der Ecke des Quellbilds
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, 1, 1, 0, 0, W, H);
  ctx.drawImage(src, cropX, cropY, cropW, cropH, 0, 0, W, H);

  const cellPx = cell * kx;
  const gridSize = Math.max(12 * u, 0.4 * cellPx);

  // Raster: dünne Linien, Beschriftung nur im Rand
  ctx.lineWidth = u;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  for (let k = 0; k <= n; k++) {
    const lx = Math.round(toX(k * cell)) + 0.5;
    const ly = Math.round(toY(k * cell)) + 0.5;
    ctx.moveTo(lx, toY(0));
    ctx.lineTo(lx, toY(input.mapSize));
    ctx.moveTo(toX(0), ly);
    ctx.lineTo(toX(input.mapSize), ly);
  }
  ctx.stroke();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (let i = 0; i < n; i++) {
    const name = gridLabel((i + 0.5) * cell, input.mapSize - 0.5 * cell, input.mapSize);
    if (name)
      label(
        ctx,
        name.replace(/\d+$/, ''),
        toX((i + 0.5) * cell),
        toY(input.mapSize) - 0.4 * cellPx,
        gridSize,
        '#ffffff',
      );
    label(ctx, String(i), toX(0) - 0.4 * cellPx, toY(input.mapSize - (i + 0.5) * cell), gridSize, '#ffffff');
  }

  // Marker
  const r = Math.max(9 * u, 0.12 * cellPx);
  const nameSize = Math.max(14 * u, 0.3 * cellPx);
  ctx.textAlign = 'left';
  for (const m of input.markers) {
    const { label: name, color } = MARKER_STYLE[m.kind];
    const px = toX(m.x);
    const py = toY(m.y);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    if (m.kind === 'cargo') ctx.rect(px - r, py - r, 2 * r, 2 * r);
    else if (m.kind === 'heli') {
      ctx.moveTo(px, py - r * 1.2);
      ctx.lineTo(px + r * 1.2, py + r);
      ctx.lineTo(px - r * 1.2, py + r);
      ctx.closePath();
    } else if (m.kind === 'chinook') {
      ctx.moveTo(px, py - r * 1.3);
      ctx.lineTo(px + r * 1.3, py);
      ctx.lineTo(px, py + r * 1.3);
      ctx.lineTo(px - r * 1.3, py);
      ctx.closePath();
    } else ctx.rect(px - r * 1.2, py - r, 2.4 * r, 2 * r);
    ctx.fill();
    ctx.stroke();
    label(ctx, name, px + r * 1.6, py, nameSize, color);
  }

  const used: { x: number; y: number; w: number; h: number }[] = [];
  // Team: online gefüllt, offline hohl, tot mit Kreuz
  for (const t of input.team) {
    const px = toX(t.x);
    const py = toY(t.y);
    const color = t.online ? '#4caf50' : '#bdbdbd';
    ctx.lineWidth = 3 * u;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, Math.max(6 * u, r * 0.8), 0, 2 * Math.PI);
    if (t.online) {
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.stroke();
    if (!t.alive) {
      ctx.strokeStyle = '#e53935';
      ctx.beginPath();
      ctx.moveTo(px - r * 1.5, py - r * 1.5);
      ctx.lineTo(px + r * 1.5, py + r * 1.5);
      ctx.moveTo(px + r * 1.5, py - r * 1.5);
      ctx.lineTo(px - r * 1.5, py + r * 1.5);
      ctx.stroke();
    }
    const text = printable(t.name, 32);
    ctx.font = `${nameSize}px "${FONT}"`;
    const box = { x: px + r * 1.6, y: py - r * 1.6, w: ctx.measureText(text).width, h: nameSize * 1.3 };
    while (used.some((u) => box.x < u.x + u.w && u.x < box.x + box.w && box.y < u.y + u.h && u.y < box.y + box.h))
      box.y += box.h;
    used.push(box);
    ctx.textBaseline = 'top';
    label(ctx, text, box.x, box.y, nameSize, color);
  }

  let out = await canvas.encode('jpeg', JPEG_QUALITIES[0]);
  for (const q of JPEG_QUALITIES.slice(1)) {
    if (out.length <= MAX_BYTES) break;
    out = await canvas.encode('jpeg', q);
  }
  return out;
}
