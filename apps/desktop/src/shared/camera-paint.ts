// Kamerabild aus den Strahlen einer Rust+-Kamera zeichnen (RCP-0049). Ohne Importe: läuft in der Oberfläche (dort
// entsteht das Bild der Live-Ansicht), im Hauptprozess (Vorschaubilder) und in Tests.
//
// Je Bildpunkt liefert Rust+ drei Werte (`camera-rays.ts` dekodiert sie): Entfernung in 1023 Stufen der Reichweite
// der Kamera (`AppCameraInfo.farPlane`), „Ausrichtung“ 0 bis 63 und Material 0 bis 7. Die Ausrichtung ist nach den
// Aufzeichnungen aus RustPlusApi je ebener Fläche fast gleich und null für Flächen, die längs zur Blickrichtung
// liegen (Boden vor einer waagrechten Kamera, Seitenwände, Decke): das Original-Bild (Farbe mal Ausrichtung) zeigt
// sie schwarz. „Klar“ nimmt deshalb die Entfernung als Hauptträger: Farbe je Material, mit der Entfernung blasser,
// Ausrichtung nur als leichte Schattierung, dazu Konturen an Tiefensprüngen, Materialgrenzen und Knicken.
//
// `paintOriginal` rechnet dasselbe Bild wie `applyRays` in `camera-rays.ts` (Farbtabelle aus `camera.js` von
// rustplus.js, Copyright (c) Liam Cottle, MIT; Lizenztext `main/camera-rays.LICENSE`); ein Test hält beide gleich.

export type CameraViewMode = 'klar' | 'original';
export const CAMERA_VIEW_MODES: readonly CameraViewMode[] = ['klar', 'original'];

/**
 * Strahlen eines ganzen Bildes, 3 Bytes je Bildpunkt (Zeile 0 oben): `Entfernung >> 2`,
 * `(Entfernung & 3) << 6 | Ausrichtung`, Material. So verschickt sie auch der Server in der Form „stored“.
 */
export interface RayField {
  width: number;
  height: number;
  data: Uint8Array;
}

export const RAY_BYTES = 3;
/** Entfernung eines Strahls, der nichts trifft (mit Ausrichtung 0 und Material 0: Himmel) */
export const RAY_MAX_DISTANCE = 1023;
/** Material „player“ */
export const MATERIAL_PLAYER = 7;

/** Schreibt einen gepackten Strahl (`Entfernung << 16 | Ausrichtung << 8 | Material`) an die Stelle `pixel` */
export function putRay(data: Uint8Array, pixel: number, ray: number): void {
  const at = pixel * RAY_BYTES;
  const distance = ray >> 16;
  data[at] = distance >> 2;
  data[at + 1] = ((distance & 3) << 6) | ((ray >> 8) & 63);
  data[at + 2] = ray & 0xff;
}

export const rayDistance = (data: Uint8Array, pixel: number): number =>
  (data[pixel * RAY_BYTES]! << 2) | (data[pixel * RAY_BYTES + 1]! >> 6);
export const rayAlignment = (data: Uint8Array, pixel: number): number => data[pixel * RAY_BYTES + 1]! & 63;
export const rayMaterial = (data: Uint8Array, pixel: number): number => data[pixel * RAY_BYTES + 2]!;
export const rayIsSky = (data: Uint8Array, pixel: number): boolean =>
  data[pixel * RAY_BYTES] === 0xff && data[pixel * RAY_BYTES + 1] === 0xc0 && data[pixel * RAY_BYTES + 2] === 0;

/** Passt `data` zu den Maßen? (Die Oberfläche prüft, was über die Brücke kommt.) */
export const validField = (f: RayField): boolean =>
  Number.isInteger(f.width) &&
  Number.isInteger(f.height) &&
  f.width >= 1 &&
  f.height >= 1 &&
  f.width <= RAY_MAX_DISTANCE + 1 &&
  f.height <= RAY_MAX_DISTANCE + 1 &&
  f.data.length === f.width * f.height * RAY_BYTES;

/**
 * Entfernung in Metern: die Stufen sind gleichmäßig über die Reichweite verteilt. An den Aufzeichnungen der Quelle
 * mit einem Spieler in bekannter Lage (6,0 m, Stufen 23 bis 25) passt das zu 250 m Reichweite; eine Stufe ist dann
 * rund 0,24 m. `null` ohne brauchbare Reichweite.
 */
export function metresOf(steps: number, farPlane: number): number | null {
  if (!Number.isFinite(farPlane) || farPlane <= 0 || farPlane > 100_000) return null;
  return (steps / RAY_MAX_DISTANCE) * farPlane;
}

/** Entfernung als Text: unter 10 m auf halbe Meter, darüber auf ganze */
export function metresText(metres: number): string {
  if (metres < 0.5) return 'unter 0,5 m';
  if (metres < 10) return `${(Math.round(metres * 2) / 2).toLocaleString('de-DE')} m`;
  return `${Math.round(metres)} m`;
}

// ---- Materialien und Farben ----

export interface CameraMaterial {
  /** Name für die Legende */
  label: string;
  /** Farbe in „Klar“ */
  klar: readonly [number, number, number];
  /** Farbe im Original bei voller Ausrichtung */
  original: readonly [number, number, number];
}

/** Farbanteile je Material wie im Original (rustplus.js) */
const ORIGINAL: readonly (readonly [number, number, number])[] = [
  [0.5, 0.5, 0.5],
  [0.8, 0.7, 0.7],
  [0.3, 0.7, 1],
  [0.6, 0.6, 0.6],
  [0.7, 0.7, 0.7],
  [0.8, 0.6, 0.4],
  [1, 0.4, 0.4],
  [1, 0.1, 0.1],
];
const ORIGINAL_SKY = [208, 230, 252] as const;
const full = (m: number) => ORIGINAL[m]!.map((c) => Math.round(c * 255)) as unknown as [number, number, number];

/**
 * Materialien 0 bis 7 (Reihenfolge von Rust+: default, terrain, water, rock, stones, wood, metal, player). Die Farben
 * in „Klar“ sind ruhig und liegen in der Helligkeit nah beieinander, damit die Tiefe lesbar bleibt; der Spieler hat
 * als einziger eine Signalfarbe (Magenta), die keinem anderen Material ähnelt.
 */
export const CAMERA_MATERIALS: readonly CameraMaterial[] = [
  { label: 'Bauteil, sonstiges', klar: [176, 172, 184], original: full(0) },
  { label: 'Gelände', klar: [138, 156, 104], original: full(1) },
  { label: 'Wasser', klar: [48, 142, 206], original: full(2) },
  { label: 'Fels', klar: [126, 112, 112], original: full(3) },
  { label: 'Steine', klar: [214, 200, 158], original: full(4) },
  { label: 'Holz', klar: [196, 142, 82], original: full(5) },
  { label: 'Metall', klar: [118, 146, 176], original: full(6) },
  { label: 'Spieler', klar: [255, 40, 170], original: full(7) },
];

/** Himmel in „Klar“: Verlauf von oben nach unten, bei Tag und bei Nacht */
const SKY_DAY = { top: [116, 168, 226], bottom: [206, 226, 246] } as const;
const SKY_NIGHT = { top: [12, 18, 38], bottom: [44, 56, 86] } as const;
/** Dunst, in den ferne Flächen übergehen (bei Tag und Nacht gleich: die Strahlen messen Geometrie, kein Licht) */
const HAZE = [214, 220, 226] as const;

/** Farbe des Himmels in der Mitte des Bildes (für die Legende) */
export function skyColour(mode: CameraViewMode, day: number): [number, number, number] {
  if (mode === 'original') return [...ORIGINAL_SKY];
  const d = clamp01(day);
  return [0, 1, 2].map((c) =>
    Math.round(mix((SKY_NIGHT.top[c]! + SKY_NIGHT.bottom[c]!) / 2, (SKY_DAY.top[c]! + SKY_DAY.bottom[c]!) / 2, d)),
  ) as [number, number, number];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ---- Original ----

const ORIGINAL_SHADES = (() => {
  const table = new Uint8Array(64 * 8 * 3);
  for (let a = 0; a < 64; a++) {
    const alignment = Math.fround(a / Math.fround(63));
    for (let m = 0; m < 8; m++) {
      for (let c = 0; c < 3; c++) {
        const part = Math.fround(alignment * Math.fround(ORIGINAL[m]![c]!));
        table[(a * 8 + m) * 3 + c] = Math.trunc(Math.fround(part * Math.fround(255)));
      }
    }
  }
  return table;
})();

export interface Painted {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** Das bisherige Bild (Farbe des Materials mal Ausrichtung, fester Himmel), Bildpunkt für Bildpunkt */
export function paintOriginal(field: RayField): Painted {
  const { width, height, data } = field;
  const count = width * height;
  const rgba = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    const at = i * 4;
    if (rayIsSky(data, i)) {
      rgba[at] = ORIGINAL_SKY[0];
      rgba[at + 1] = ORIGINAL_SKY[1];
      rgba[at + 2] = ORIGINAL_SKY[2];
    } else {
      const shade = (rayAlignment(data, i) * 8 + (rayMaterial(data, i) % 8)) * 3;
      rgba[at] = ORIGINAL_SHADES[shade]!;
      rgba[at + 1] = ORIGINAL_SHADES[shade + 1]!;
      rgba[at + 2] = ORIGINAL_SHADES[shade + 2]!;
    }
    rgba[at + 3] = 255;
  }
  return { width, height, rgba };
}

// ---- Klar ----

/** Größter Vergrößerungsfaktor und größte Ausgabe (Bildpunkte) von `paintClear` */
export const CLEAR_SCALE_MAX = 4;
export const CLEAR_OUTPUT_MAX = 1_400_000;

/** Vergrößerung, mit der ein Bild dieser Breite gezeichnet wird: Ziel rund 960 Bildpunkte Breite */
export function clearScale(width: number, height: number): number {
  let scale = Math.max(1, Math.min(CLEAR_SCALE_MAX, Math.round(960 / width)));
  while (scale > 1 && width * height * scale * scale > CLEAR_OUTPUT_MAX) scale--;
  return scale;
}

/** Anteil der Bildpunkte, die bei der Spanne der Tiefe außen vor bleiben (je Ende) */
const RANGE_CUT = 0.02;
/** Die Spanne ist mindestens dieser Faktor (nah zu fern), damit eine einzelne flache Wand nicht aufgebläht wird */
const RANGE_MIN_RATIO = 4;
/** Anteil, um den die Spanne je Bild der neuen folgt (gegen Pumpen) */
const RANGE_FOLLOW = 0.25;
/** Ferne Flächen gehen höchstens so weit in den Dunst über */
const HAZE_MAX = 0.62;
/** Helligkeit einer Fläche mit Ausrichtung 0 (volle Ausrichtung: 1) */
const ALIGN_FLOOR = 0.78;
/** Knick: Ausrichtung zweier Nachbarn gleichen Materials weicht um mindestens so viel ab (nur Bauteile, Holz, Metall) */
const CREASE_STEP = 7;
/** Helligkeit einer Kontur an Tiefensprung bzw. an Materialgrenze oder Knick */
const EDGE_STRONG = 0.2;
const EDGE_SOFT = 0.58;
/** Umriss dünner Strukturen: blass und außen, damit sie ihre Farbe behalten und nicht zu schwarzen Punkten werden */
const EDGE_THIN = 0.8;

/** Gemerkte Spanne der Tiefe (in `ln(1 + Stufen)`), über die Bilder einer Ansicht geglättet */
export interface ClearState {
  near: number;
  far: number;
}

export interface ClearOptions {
  /** Vergrößerung (1 bis 4); ohne Angabe `clearScale` */
  scale?: number;
  /** Tageszeit laut Server (`timeOfDay`: 0 Nacht, 1 Tag); ohne Angabe Tag. Wirkt nur auf den Himmel. */
  day?: number | null;
  /** Spanne des vorigen Bildes derselben Ansicht; wird fortgeschrieben */
  state?: ClearState;
}

export interface ClearPainted extends Painted {
  scale: number;
  /** Spanne der Tiefe, auf die das Bild abgestimmt ist (Stufen) */
  nearSteps: number;
  farSteps: number;
}

/** Spanne der Tiefe eines Bildes aus den Perzentilen der getroffenen Bildpunkte (ohne Himmel) */
export function depthRange(field: RayField): ClearState | undefined {
  const { data } = field;
  const count = field.width * field.height;
  const histogram = new Uint32Array(RAY_MAX_DISTANCE + 1);
  let hits = 0;
  for (let i = 0; i < count; i++) {
    if (rayIsSky(data, i)) continue;
    histogram[rayDistance(data, i)]!++;
    hits++;
  }
  if (hits === 0) return undefined;
  const at = (share: number): number => {
    let left = share * (hits - 1);
    for (let d = 0; d <= RAY_MAX_DISTANCE; d++) {
      left -= histogram[d]!;
      if (left < 0) return d;
    }
    return RAY_MAX_DISTANCE;
  };
  let near = Math.log(1 + at(RANGE_CUT));
  let far = Math.log(1 + at(1 - RANGE_CUT));
  const lack = Math.log(RANGE_MIN_RATIO) - (far - near);
  if (lack > 0) {
    // zu schmal: nach hinten weiten, nach vorn nur, was dort Platz hat
    const front = Math.min(near, lack / 4);
    near -= front;
    far += lack - front;
  }
  return { near, far };
}

/** Kennzeichen einer Kante zwischen einem Bildpunkt und seinem rechten bzw. unteren Nachbarn */
const NONE = 0;
const SOFT = 1;
const STRONG = 2;
/** Kante an einer Struktur, die nur einen Bildpunkt breit ist (Pfahl, ferner Stamm) */
const THIN = 3;

const isBuilt = (material: number) => material === 0 || material === 5 || material === 6;
const isNatural = (material: number) => material === 1 || material === 3 || material === 4;

/**
 * Kante zwischen zwei Nachbarn `a` und `b` einer Zeile oder Spalte; `before` liegt vor `a`, `after` hinter `b`
 * (-1: Rand). Ein Tiefensprung gilt nur, wenn er deutlich größer ist als das Gefälle auf beiden Seiten: eine schräg
 * gesehene Ebene (Boden zum Horizont hin) hat große Schritte, aber keine Kante.
 */
function edgeBetween(
  distance: Uint16Array,
  alignment: Uint8Array,
  material: Uint8Array,
  before: number,
  a: number,
  b: number,
  after: number,
): number {
  const ma = material[a]!;
  const mb = material[b]!;
  if (ma === SKY_MATERIAL || mb === SKY_MATERIAL) return ma === mb ? NONE : STRONG;
  const da = distance[a]!;
  const db = distance[b]!;
  const jump = Math.abs(da - db);
  if (jump >= 2) {
    const slopeA = before >= 0 && material[before] === ma ? Math.abs(da - distance[before]!) : 0;
    const slopeB = after >= 0 && material[after] === mb ? Math.abs(distance[after]! - db) : 0;
    const tolerance = Math.max(1.5, 0.08 * Math.min(da, db));
    if (jump > tolerance + 2.5 * Math.max(slopeA, slopeB)) return STRONG;
  }
  // Gelände, Fels und Steine gehen ineinander über: dort trennt die Farbe genug
  if (ma !== mb) return isNatural(ma) && isNatural(mb) ? NONE : SOFT;
  if (isBuilt(ma) && Math.abs(alignment[a]! - alignment[b]!) >= CREASE_STEP) return SOFT;
  return NONE;
}

/** Material-Kennung für Himmel in den Feldern von `paintClear` */
const SKY_MATERIAL = 255;

/**
 * Zeichnet das Bild „Klar“, um `scale` vergrößert: Farben werden zwischen Nachbarn derselben Fläche weich
 * übergeblendet, über Kanten hinweg nie; die Konturen entstehen erst in der Zielauflösung (eine Zeile breit).
 */
export function paintClear(field: RayField, options: ClearOptions = {}): ClearPainted {
  const { width, height, data } = field;
  const count = width * height;
  const scale = Math.max(1, Math.min(CLEAR_SCALE_MAX, Math.trunc(options.scale ?? clearScale(width, height)) || 1));
  const day = clamp01(options.day ?? 1);

  // Kanäle auspacken
  const distance = new Uint16Array(count);
  const alignment = new Uint8Array(count);
  const material = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (rayIsSky(data, i)) {
      distance[i] = RAY_MAX_DISTANCE;
      material[i] = SKY_MATERIAL;
      continue;
    }
    distance[i] = rayDistance(data, i);
    alignment[i] = rayAlignment(data, i);
    // unbekannte Materialien (ab 8) wie „sonstiges“
    const m = rayMaterial(data, i);
    material[i] = m < 8 ? m : 0;
  }

  // Spanne der Tiefe, geglättet über die Bilder
  const fresh = depthRange(field) ?? { near: 0, far: Math.log(RANGE_MIN_RATIO) };
  const state = options.state;
  let range = fresh;
  if (state && Number.isFinite(state.near) && Number.isFinite(state.far) && state.far > state.near) {
    range = {
      near: mix(state.near, fresh.near, RANGE_FOLLOW),
      far: mix(state.far, fresh.far, RANGE_FOLLOW),
    };
  }
  if (state) {
    state.near = range.near;
    state.far = range.far;
  }
  const span = Math.max(1e-6, range.far - range.near);

  // Farbe je Stufe der Entfernung vorbereiten: Anteil Dunst und Helligkeit
  const hazeOf = new Float32Array(RAY_MAX_DISTANCE + 1);
  const lightOf = new Float32Array(RAY_MAX_DISTANCE + 1);
  for (let d = 0; d <= RAY_MAX_DISTANCE; d++) {
    const t = clamp01((Math.log(1 + d) - range.near) / span);
    hazeOf[d] = HAZE_MAX * t * t * (3 - 2 * t);
    lightOf[d] = 1.06 - 0.14 * t;
  }

  // Farbe je Bildpunkt in der Auflösung der Kamera (Himmel folgt je Ausgabezeile)
  const red = new Uint8Array(count);
  const green = new Uint8Array(count);
  const blue = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const m = material[i]!;
    if (m === SKY_MATERIAL) continue;
    const colour = CAMERA_MATERIALS[m]!.klar;
    const facing = alignment[i]! / 63;
    if (m === MATERIAL_PLAYER) {
      // Signalfarbe: unabhängig von der Entfernung, nur leicht schattiert (die Form bleibt erkennbar)
      const light = 0.82 + 0.18 * facing;
      red[i] = colour[0] * light;
      green[i] = colour[1] * light;
      blue[i] = colour[2] * light;
      continue;
    }
    const d = distance[i]!;
    const light = (ALIGN_FLOOR + (1 - ALIGN_FLOOR) * facing) * lightOf[d]!;
    const haze = hazeOf[d]!;
    red[i] = Math.min(255, mix(colour[0] * light, HAZE[0], haze));
    green[i] = Math.min(255, mix(colour[1] * light, HAZE[1], haze));
    blue[i] = Math.min(255, mix(colour[2] * light, HAZE[2], haze));
  }

  // Kanten zum rechten (`right`) und zum unteren (`below`) Nachbarn
  const right = new Uint8Array(count);
  const below = new Uint8Array(count);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x + 1 < width) {
        right[i] = edgeBetween(distance, alignment, material, x > 0 ? i - 1 : -1, i, i + 1, x + 2 < width ? i + 2 : -1);
      }
      if (y + 1 < height) {
        below[i] = edgeBetween(
          distance,
          alignment,
          material,
          y > 0 ? i - width : -1,
          i,
          i + width,
          y + 2 < height ? i + 2 * width : -1,
        );
      }
    }
  }

  // Dünne Strukturen: ein Bildpunkt mit Kanten auf beiden Seiten bekommt statt zweier dunkler Linien einen blassen Umriss
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (material[i] === SKY_MATERIAL) continue;
      if (x > 0 && x + 1 < width && right[i - 1] !== NONE && right[i] !== NONE) {
        right[i - 1] = THIN;
        right[i] = THIN;
      }
      if (y > 0 && y + 1 < height && below[i - width] !== NONE && below[i] !== NONE) {
        below[i - width] = THIN;
        below[i] = THIN;
      }
    }
  }

  const outWidth = width * scale;
  const outHeight = height * scale;
  const rgba = new Uint8ClampedArray(outWidth * outHeight * 4);

  // Himmel je Ausgabezeile
  const skyRows = new Uint8Array(outHeight * 3);
  for (let y = 0; y < outHeight; y++) {
    const t = outHeight > 1 ? y / (outHeight - 1) : 0;
    for (let c = 0; c < 3; c++) {
      skyRows[y * 3 + c] = mix(
        mix(SKY_NIGHT.top[c]!, SKY_NIGHT.bottom[c]!, t),
        mix(SKY_DAY.top[c]!, SKY_DAY.bottom[c]!, t),
        day,
      );
    }
  }

  // Gewichte der Überblendung je Stelle im vergrößerten Bildpunkt: Anteil des Nachbarn (links/oben oder rechts/unten)
  const weight = new Float32Array(scale);
  const toward = new Int8Array(scale);
  for (let s = 0; s < scale; s++) {
    const f = (s + 0.5) / scale - 0.5;
    weight[s] = Math.abs(f);
    toward[s] = f < 0 ? -1 : 1;
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const outAt = (y * scale * outWidth + x * scale) * 4;
      if (material[i] === SKY_MATERIAL) {
        for (let sy = 0; sy < scale; sy++) {
          const row = (y * scale + sy) * 3;
          let at = outAt + sy * outWidth * 4;
          for (let sx = 0; sx < scale; sx++, at += 4) {
            rgba[at] = skyRows[row]!;
            rgba[at + 1] = skyRows[row + 1]!;
            rgba[at + 2] = skyRows[row + 2]!;
            rgba[at + 3] = 255;
          }
        }
        continue;
      }
      const r = red[i]!;
      const g = green[i]!;
      const b = blue[i]!;
      // Nachbarn, in die überblendet werden darf (-1: Kante oder Rand)
      const left = x > 0 && right[i - 1] === NONE ? i - 1 : -1;
      const east = x + 1 < width && right[i] === NONE ? i + 1 : -1;
      const up = y > 0 && below[i - width] === NONE ? i - width : -1;
      const down = y + 1 < height && below[i] === NONE ? i + width : -1;
      for (let sy = 0; sy < scale; sy++) {
        const vertical = scale === 1 ? -1 : toward[sy]! < 0 ? up : down;
        const wy = vertical < 0 ? 0 : weight[sy]!;
        let at = outAt + sy * outWidth * 4;
        for (let sx = 0; sx < scale; sx++, at += 4) {
          const horizontal = scale === 1 ? -1 : toward[sx]! < 0 ? left : east;
          const wx = horizontal < 0 ? 0 : weight[sx]!;
          let pr = r;
          let pg = g;
          let pb = b;
          if (wx > 0 || wy > 0) {
            // Ecke nur, wenn sie von beiden Seiten ohne Kante erreichbar ist
            let corner = -1;
            if (horizontal >= 0 && vertical >= 0) {
              const c = vertical + (horizontal - i);
              const viaVertical = horizontal > i ? right[vertical] === NONE : right[c] === NONE;
              const viaHorizontal = vertical > i ? below[horizontal] === NONE : below[c] === NONE;
              if (viaVertical && viaHorizontal) corner = c;
            }
            const wc = corner < 0 ? 0 : wx * wy;
            const wh = wx - wc;
            const wv = wy - wc;
            const ws = 1 - wh - wv - wc;
            pr = r * ws;
            pg = g * ws;
            pb = b * ws;
            if (wh > 0) {
              pr += red[horizontal]! * wh;
              pg += green[horizontal]! * wh;
              pb += blue[horizontal]! * wh;
            }
            if (wv > 0) {
              pr += red[vertical]! * wv;
              pg += green[vertical]! * wv;
              pb += blue[vertical]! * wv;
            }
            if (wc > 0) {
              pr += red[corner]! * wc;
              pg += green[corner]! * wc;
              pb += blue[corner]! * wc;
            }
          }
          rgba[at] = pr;
          rgba[at + 1] = pg;
          rgba[at + 2] = pb;
          rgba[at + 3] = 255;
        }
      }
    }
  }

  // Konturen: eine Zeile bzw. Spalte in der Zielauflösung, auf der Seite der näheren Fläche (ihr gehört der Umriss)
  const darken = (at: number, by: number) => {
    rgba[at] = rgba[at]! * by;
    rgba[at + 1] = rgba[at + 1]! * by;
    rgba[at + 2] = rgba[at + 2]! * by;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const e = right[i]!;
      if (e !== NONE) {
        // dünne Strukturen: Umriss außen (auf der ferneren Seite)
        const first = distance[i]! <= distance[i + 1]! !== (e === THIN);
        const column = first ? x * scale + scale - 1 : (x + 1) * scale;
        const by = e === STRONG ? EDGE_STRONG : e === THIN ? EDGE_THIN : EDGE_SOFT;
        for (let sy = 0; sy < scale; sy++) darken(((y * scale + sy) * outWidth + column) * 4, by);
      }
      const f = below[i]!;
      if (f !== NONE) {
        const first = distance[i]! <= distance[i + width]! !== (f === THIN);
        const row = first ? y * scale + scale - 1 : (y + 1) * scale;
        const by = f === STRONG ? EDGE_STRONG : f === THIN ? EDGE_THIN : EDGE_SOFT;
        for (let sx = 0; sx < scale; sx++) darken((row * outWidth + x * scale + sx) * 4, by);
      }
    }
  }

  return {
    width: outWidth,
    height: outHeight,
    rgba,
    scale,
    nearSteps: Math.max(0, Math.round(Math.exp(range.near) - 1)),
    farSteps: Math.min(RAY_MAX_DISTANCE, Math.round(Math.exp(range.far) - 1)),
  };
}

// ---- Spieler ----

/** Höchstens so viele Flecken werden gemeldet (die größten) */
export const PLAYER_BLOBS_MAX = 8;
/** Kleinere Flecken zählen nicht (ein einzelner Bildpunkt ist meist der Rest eines Spielers, der weitergegangen ist) */
export const PLAYER_BLOB_MIN = 2;

/** Zusammenhängender Fleck aus Bildpunkten mit Material „player“ */
export interface PlayerBlob {
  /** Umriss in Bildpunkten der Kamera (links, oben, Breite, Höhe) */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Zahl der Bildpunkte */
  pixels: number;
  /** Mittlere Entfernung (Median der Stufen) */
  steps: number;
}

/** Höchstens so viele Flecken werden vor dem Zusammenfassen betrachtet (die größten) */
const PLAYER_PARTS_MAX = 64;
/** Flecken gelten nur als ein Spieler, wenn ihre Entfernungen so nah beieinander liegen (Stufen bzw. Anteil) */
const PLAYER_DEPTH_STEPS = 12;
const PLAYER_DEPTH_SHARE = 0.2;

/** Unterer Median; sortiert die Liste an Ort und Stelle */
function median(steps: number[]): number {
  steps.sort((a, b) => a - b);
  return steps[(steps.length - 1) >> 1]!;
}

/**
 * Sucht die Spieler im Bild: Bildpunkte mit Material „player“, die sich berühren (auch über Eck), als ein Fleck.
 * Flecken, die dicht beieinander liegen, gelten als einer: das Bild baut sich in 20 Durchgängen auf, ein Spieler
 * in Bewegung franst deshalb aus und zieht einzelne Bildpunkte nach. Wer es ist, tragen die Strahlen nicht; die App
 * liest dazu auch nichts anderes aus.
 */
export function findPlayers(field: RayField): PlayerBlob[] {
  const { width, height, data } = field;
  const count = width * height;
  const seen = new Uint8Array(count);
  const stack: number[] = [];
  const parts: { x0: number; x1: number; y0: number; y1: number; steps: number[] }[] = [];
  const isPlayer = (i: number) => data[i * RAY_BYTES + 2] === MATERIAL_PLAYER && !rayIsSky(data, i);
  for (let start = 0; start < count; start++) {
    if (seen[start] || !isPlayer(start)) continue;
    let x0 = width;
    let x1 = -1;
    let y0 = height;
    let y1 = -1;
    const steps: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      steps.push(rayDistance(data, i));
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const n = ny * width + nx;
          if (seen[n] || !isPlayer(n)) continue;
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    parts.push({ x0, x1, y0, y1, steps });
  }
  parts.sort((a, b) => b.steps.length - a.steps.length);
  parts.length = Math.min(parts.length, PLAYER_PARTS_MAX);
  // zusammenfassen, was höchstens `gap` Bildpunkte auseinander liegt (Umrisse), bis sich nichts mehr ändert
  const gap = Math.max(2, Math.round(width / 40));
  for (let merged = true; merged;) {
    merged = false;
    for (let a = 0; a < parts.length && !merged; a++) {
      for (let b = a + 1; b < parts.length; b++) {
        const p = parts[a]!;
        const q = parts[b]!;
        if (q.x0 - p.x1 > gap + 1 || p.x0 - q.x1 > gap + 1 || q.y0 - p.y1 > gap + 1 || p.y0 - q.y1 > gap + 1) continue;
        // nur bei ähnlicher Entfernung: zwei Spieler hintereinander sind zwei Marken, kein ausgefranster einzelner
        const mp = median(p.steps);
        const mq = median(q.steps);
        if (Math.abs(mp - mq) > Math.max(PLAYER_DEPTH_STEPS, Math.max(mp, mq) * PLAYER_DEPTH_SHARE)) continue;
        p.x0 = Math.min(p.x0, q.x0);
        p.x1 = Math.max(p.x1, q.x1);
        p.y0 = Math.min(p.y0, q.y0);
        p.y1 = Math.max(p.y1, q.y1);
        p.steps.push(...q.steps);
        parts.splice(b, 1);
        merged = true;
        break;
      }
    }
  }
  const blobs: PlayerBlob[] = [];
  for (const p of parts) {
    if (p.steps.length < PLAYER_BLOB_MIN) continue;
    blobs.push({
      x: p.x0,
      y: p.y0,
      width: p.x1 - p.x0 + 1,
      height: p.y1 - p.y0 + 1,
      pixels: p.steps.length,
      steps: median(p.steps),
    });
  }
  blobs.sort((a, b) => b.pixels - a.pixels || a.y - b.y || a.x - b.x);
  return blobs.slice(0, PLAYER_BLOBS_MAX);
}

/** Was unter einem Bildpunkt liegt (für die Anzeige unter dem Mauszeiger); `undefined` außerhalb des Bildes */
export function probeAt(
  field: RayField,
  x: number,
  y: number,
): { sky: true } | { sky: false; steps: number; material: number } | undefined {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= field.width || y >= field.height) {
    return undefined;
  }
  const i = y * field.width + x;
  if (rayIsSky(field.data, i)) return { sky: true };
  const m = rayMaterial(field.data, i);
  return { sky: false, steps: rayDistance(field.data, i), material: m < 8 ? m : 0 };
}
