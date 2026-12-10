#!/usr/bin/env node
// Erzeugt das App-Icon der Desktop-App (RCP-0039) aus `apps/desktop/build/icon.svg`:
// `icon.png` (512 px), `icon-256.png` (Fenster und Benachrichtigungen) und `icon.ico` (PNG-in-ICO, 16 bis 256 px).
// Aufruf im Wurzelordner: `node scripts/build-desktop-icon.mjs`. Nutzt `@napi-rs/canvas` des Bots nur zum Erzeugen;
// die App selbst bekommt keine neue Abhängigkeit. Die Ergebnisse sind eingecheckt.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dir = path.join(root, 'apps/desktop/build');
const { createCanvas, loadImage } = createRequire(path.join(root, 'apps/bot/package.json'))('@napi-rs/canvas');

/** Größen im ICO; Windows wählt je nach Ort (Taskleiste, Explorer, Alt-Tab) die passende */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** ICO-Datei aus fertigen PNG-Bildern (seit Windows Vista dürfen die Einträge PNG sein) */
export function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); // reserviert
  header.writeUInt16LE(1, 2); // Typ 1 = Icon
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at); // Breite; 0 steht für 256
    header.writeUInt8(size >= 256 ? 0 : size, at + 1); // Höhe
    header.writeUInt8(0, at + 2); // keine Palette
    header.writeUInt8(0, at + 3); // reserviert
    header.writeUInt16LE(1, at + 4); // Farbebenen
    header.writeUInt16LE(32, at + 6); // Bit je Pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

async function main() {
  const svg = await loadImage(readFileSync(path.join(dir, 'icon.svg')));
  const png = (size) => {
    const canvas = createCanvas(size, size);
    canvas.getContext('2d').drawImage(svg, 0, 0, size, size);
    return canvas.toBuffer('image/png');
  };
  writeFileSync(path.join(dir, 'icon.png'), png(512));
  writeFileSync(path.join(dir, 'icon-256.png'), png(256));
  writeFileSync(path.join(dir, 'icon.ico'), ico(ICO_SIZES.map((size) => ({ size, png: png(size) }))));
  process.stdout.write(`Icon geschrieben nach ${path.relative(root, dir)}: icon.png, icon-256.png, icon.ico\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
