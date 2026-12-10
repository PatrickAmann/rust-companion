// Probe-Kartenbild für den Probe-Modus: ein zur Laufzeit gerechnetes PNG (Insel mit ein paar Flächen), kein
// Kartenmaterial aus dem Spiel. PNG statt JPEG, weil Node kein JPEG schreiben kann; die App erkennt das Format am Inhalt.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, tail]);
}

/** PNG (RGB, 8 Bit) aus einer Farbfunktion je Pixel */
export function encodePng(width: number, height: number, color: (x: number, y: number) => readonly number[]): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // Filter: keiner
    for (let x = 0; x < width; x++) {
      const c = color(x, y);
      raw[o++] = c[0]!;
      raw[o++] = c[1]!;
      raw[o++] = c[2]!;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit je Kanal
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    // große Bilder schnell statt klein packen
    chunk('IDAT', deflateSync(raw, { level: raw.length > 4_000_000 ? 1 : 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SEA = [38, 74, 104] as const;
const SHALLOW = [52, 98, 128] as const;
const SAND = [196, 180, 138] as const;
const GRASS = [104, 132, 78] as const;
const FOREST = [70, 102, 62] as const;
const SNOW = [214, 220, 224] as const;
const DESERT = [182, 150, 104] as const;
const ROCK = [122, 118, 110] as const;

/** Probe-Insel: `size` × `size` Pixel mit `margin` Pixeln Meer ringsum */
export function probeMapImage(size: number, margin: number): Buffer {
  const half = size / 2;
  const land = half - margin;
  return encodePng(size, size, (px, py) => {
    const dx = (px - half) / land;
    const dy = (py - half) / land;
    const angle = Math.atan2(dy, dx);
    const r = Math.hypot(dx, dy);
    // gewellte Küste
    const coast =
      0.82 + 0.07 * Math.sin(3 * angle + 0.6) + 0.05 * Math.sin(7 * angle) + 0.03 * Math.sin(13 * angle + 2);
    if (r > coast + 0.06) return SEA;
    if (r > coast) return SHALLOW;
    if (r > coast - 0.035) return SAND;
    const wave = Math.sin(dx * 9 + 1) * Math.cos(dy * 7 - 0.5);
    if (dy < -0.38 + 0.08 * Math.sin(dx * 6)) return wave > 0.55 ? ROCK : SNOW;
    if (dy > 0.42 + 0.07 * Math.sin(dx * 5 + 1)) return wave > 0.6 ? ROCK : DESERT;
    if (wave > 0.35) return FOREST;
    return wave < -0.75 ? ROCK : GRASS;
  });
}
