// Kartenbild: Rust+-Karte mit Raster, Team und Markern (@napi-rs/canvas).
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { printable } from './rustplus/ports.js';
import { gridLabel } from './team.js';

const MAX_SIDE = 2048;
const JPEG_QUALITY = 80;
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
  const scale = Math.min(1, MAX_SIDE / Math.max(input.width, input.height));
  const W = Math.max(1, Math.round(input.width * scale));
  const H = Math.max(1, Math.round(input.height * scale));
  const margin = input.oceanMargin * scale;
  const toX = (x: number) => margin + (x * (W - 2 * margin)) / input.mapSize;
  const toY = (y: number) => H - (margin + (y * (H - 2 * margin)) / input.mapSize);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(await loadImage(Buffer.from(input.jpg)), 0, 0, W, H);

  const unit = Math.max(W, H) / 1000;
  const fontSize = Math.max(8, 14 * unit);

  // Raster
  const n = Math.floor(input.mapSize / CELL_METERS);
  if (n >= 1) {
    const cell = input.mapSize / n;
    ctx.lineWidth = Math.max(1, unit);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    for (let k = 0; k <= n; k++) {
      ctx.moveTo(toX(k * cell), toY(0));
      ctx.lineTo(toX(k * cell), toY(input.mapSize));
      ctx.moveTo(toX(0), toY(k * cell));
      ctx.lineTo(toX(input.mapSize), toY(k * cell));
    }
    ctx.stroke();
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const name = gridLabel((i + 0.5) * cell, input.mapSize - (j + 0.5) * cell, input.mapSize);
        if (name)
          label(ctx, name, toX(i * cell) + 2 * unit, toY(input.mapSize - j * cell) + 2 * unit, fontSize, '#ffffff');
      }
    }
  }

  // Marker
  const r = 7 * unit;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (const m of input.markers) {
    const { label: name, color } = MARKER_STYLE[m.kind];
    const px = toX(m.x);
    const py = toY(m.y);
    ctx.fillStyle = color;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(1, 2 * unit);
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
    } else ctx.rect(px - r * 0.7, py - r * 0.7, r * 1.4, r * 1.4);
    ctx.fill();
    ctx.stroke();
    label(ctx, name, px + r * 1.6, py, fontSize, color);
  }

  // Team: online gefüllt, offline hohl, tot mit Kreuz
  for (const t of input.team) {
    const px = toX(t.x);
    const py = toY(t.y);
    const color = t.online ? '#4caf50' : '#bdbdbd';
    ctx.lineWidth = Math.max(2, 3 * unit);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, 2 * Math.PI);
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
    label(ctx, printable(t.name, 32), px + r * 1.6, py - r * 1.6, fontSize, color);
  }

  return canvas.encode('jpeg', JPEG_QUALITY);
}
