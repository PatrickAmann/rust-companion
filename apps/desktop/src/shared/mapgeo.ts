// Koordinaten der Karte: Spielkoordinaten (Meter, Ursprung unten links, Kantenlänge `mapSize`) und Bildpixel des
// Rust+-Kartenbilds (Ursprung oben links, ringsum `oceanMargin` Pixel Meer). Reine Funktionen für Hauptprozess
// und Oberfläche; das Raster muss `gridLabel` des Kerns (`packages/core/src/team.ts`) genau entsprechen (Tests).

/** Kantenlänge eines Planquadrats im Spiel (Richtwert; die Karte teilt `mapSize` in ganze Zellen) */
export const CELL_METERS = 146.3;

export interface MapGeo {
  /** Bildgröße in Pixeln */
  width: number;
  height: number;
  /** Rand aus Meer um die Spielwelt, in Bildpixeln */
  oceanMargin: number;
  /** Kantenlänge der Spielwelt in Metern */
  mapSize: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Anzahl der Planquadrate je Kante; 0 bei unbrauchbarer Kartengröße */
export function gridCount(mapSize: number): number {
  if (!Number.isFinite(mapSize) || mapSize <= 0) return 0;
  return Math.max(0, Math.floor(mapSize / CELL_METERS));
}

/** Kantenlänge eines Planquadrats dieser Karte in Metern; 0 ohne Raster */
export function gridCell(mapSize: number): number {
  const n = gridCount(mapSize);
  return n < 1 ? 0 : mapSize / n;
}

/** Spaltenname wie im Spiel: 0 → `A`, 25 → `Z`, 26 → `AA` */
export function columnName(index: number): string {
  let letters = '';
  for (let k = Math.floor(index) + 1; k > 0; k = Math.floor(k / 26)) {
    k -= 1;
    letters = String.fromCharCode(65 + (k % 26)) + letters;
  }
  return letters;
}

/** Planquadrat wie auf der Karte im Spiel („K14“); `undefined` außerhalb der Karte. Gleich `gridLabel` des Kerns. */
export function gridLabel(x: number, y: number, mapSize: number): string | undefined {
  const n = gridCount(mapSize);
  if (n < 1 || !(x >= 0 && x < mapSize) || !(y >= 0 && y < mapSize)) return undefined;
  const cell = mapSize / n;
  return `${columnName(Math.floor(x / cell))}${Math.floor((mapSize - y) / cell)}`;
}

/** Pixel je Meter in x- und y-Richtung */
export function pixelsPerMeter(geo: MapGeo): Point {
  return {
    x: (geo.width - 2 * geo.oceanMargin) / geo.mapSize,
    y: (geo.height - 2 * geo.oceanMargin) / geo.mapSize,
  };
}

/** Spielkoordinaten → Bildpixel (y im Bild nach unten) */
export function worldToPixel(geo: MapGeo, x: number, y: number): Point {
  const k = pixelsPerMeter(geo);
  return { x: geo.oceanMargin + x * k.x, y: geo.height - geo.oceanMargin - y * k.y };
}

/** Bildpixel → Spielkoordinaten */
export function pixelToWorld(geo: MapGeo, px: number, py: number): Point {
  const k = pixelsPerMeter(geo);
  return { x: (px - geo.oceanMargin) / k.x, y: (geo.height - geo.oceanMargin - py) / k.y };
}

/** Liegt der Punkt in der Spielwelt (Ränder eingeschlossen)? */
export function insideMap(x: number, y: number, mapSize: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= mapSize && y >= 0 && y <= mapSize;
}

export function clampToMap(p: Point, mapSize: number): Point {
  return { x: Math.min(mapSize, Math.max(0, p.x)), y: Math.min(mapSize, Math.max(0, p.y)) };
}

/** Entfernung in Metern */
export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Taugen die Maße für die Umrechnung? */
export function validGeo(geo: MapGeo): boolean {
  const ints = [geo.width, geo.height, geo.oceanMargin].every((v) => Number.isFinite(v) && v >= 0);
  return (
    ints &&
    geo.width > 2 * geo.oceanMargin &&
    geo.height > 2 * geo.oceanMargin &&
    Number.isFinite(geo.mapSize) &&
    geo.mapSize > 0
  );
}
