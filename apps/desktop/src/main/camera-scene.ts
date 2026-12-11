// Gestellte Innenraum-Szene für das Probe-Relay und für Tests (RCP-0049): ein Raum aus Metall von innen gesehen, wie
// ihn eine Kamera im Kern einer Base zeigt. Nichts davon stammt von einem Server.
//
// Die Szene bildet nach, was die Aufzeichnungen aus RustPlusApi zeigen: Entfernung in Stufen von Reichweite / 1023
// (bei 250 m rund 0,24 m) und eine „Ausrichtung“, die je ebener Fläche gleich ist und null wird, wo die Fläche längs
// zur Blickrichtung liegt (Seitenwände, Decke, fast auch der Boden). Im Original-Bild sind genau diese Flächen
// schwarz.
import { packRay, SKY_RAY } from './camera-rays.js';

/** Reichweite der gestellten Kamera in Metern (`farPlane`) */
export const SCENE_FAR = 250;
/** Senkrechter Bildwinkel in Grad, wie ihn echte Kameras melden */
export const SCENE_FOV = 65;

const ROOM = { x0: -2.4, x1: 2.4, y0: 0, y1: 3, z1: 6 };
/** Türöffnung in der Rückwand */
const DOOR = { x0: 0.9, x1: 2, y1: 2.1 };
/** Kiste aus Holz */
const CRATE = { x0: -2.1, x1: -1.1, y0: 0, y1: 0.9, z0: 3.4, z1: 4.4 };
/** Kamera: oben in der Raummitte, leicht nach unten geneigt */
const EYE = { x: 0, y: 2.4, z: 0.2 };
const PITCH = 0.3;
const PLAYER = { radius: 0.32, height: 1.8, z: 3 };

const MATERIAL = { default: 0, terrain: 1, wood: 5, metal: 6, player: 7 } as const;

type Vec = readonly [number, number, number];
const FORWARD: Vec = [0, -Math.sin(PITCH), Math.cos(PITCH)];

interface Hit {
  t: number;
  normal: Vec;
  material: number;
}

/** Schnitt mit einer achsparallelen Ebene `Achse = value`; `inside` prüft den Treffpunkt */
function plane(
  origin: Vec,
  dir: Vec,
  axis: 0 | 1 | 2,
  value: number,
  material: number,
  inside: (p: Vec) => boolean,
  best: Hit | undefined,
): Hit | undefined {
  if (Math.abs(dir[axis]) < 1e-9) return best;
  const t = (value - origin[axis]) / dir[axis];
  if (t <= 1e-4 || (best && t >= best.t)) return best;
  const p: Vec = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
  if (!inside(p)) return best;
  const normal: [number, number, number] = [0, 0, 0];
  normal[axis] = dir[axis] > 0 ? -1 : 1;
  return { t, normal, material };
}

/** Schnitt mit einer Kugel */
function sphere(origin: Vec, dir: Vec, centre: Vec, radius: number, best: Hit | undefined): Hit | undefined {
  const ox = origin[0] - centre[0];
  const oy = origin[1] - centre[1];
  const oz = origin[2] - centre[2];
  const b = ox * dir[0] + oy * dir[1] + oz * dir[2];
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const root = b * b - c;
  if (root < 0) return best;
  const t = -b - Math.sqrt(root);
  if (t <= 1e-4 || (best && t >= best.t)) return best;
  return {
    t,
    normal: [(ox + dir[0] * t) / radius, (oy + dir[1] * t) / radius, (oz + dir[2] * t) / radius],
    material: MATERIAL.player,
  };
}

/** Schnitt mit dem Mantel eines stehenden Zylinders zwischen `y0` und `y1` */
function cylinder(
  origin: Vec,
  dir: Vec,
  cx: number,
  cz: number,
  radius: number,
  y0: number,
  y1: number,
  best: Hit | undefined,
): Hit | undefined {
  const ox = origin[0] - cx;
  const oz = origin[2] - cz;
  const a = dir[0] * dir[0] + dir[2] * dir[2];
  if (a < 1e-9) return best;
  const b = ox * dir[0] + oz * dir[2];
  const root = b * b - a * (ox * ox + oz * oz - radius * radius);
  if (root < 0) return best;
  const t = (-b - Math.sqrt(root)) / a;
  if (t <= 1e-4 || (best && t >= best.t)) return best;
  const y = origin[1] + dir[1] * t;
  if (y < y0 || y > y1) return best;
  return { t, normal: [(ox + dir[0] * t) / radius, 0, (oz + dir[2] * t) / radius], material: MATERIAL.player };
}

/** Wo der Probe-Spieler zur Zeit `t` (ms) steht: er geht vor der Rückwand hin und her */
export const scenePlayerX = (t: number): number => 0.2 + 0.9 * Math.sin(t / 1500);

/**
 * Strahl der Szene für den Bildpunkt (`x`, `y` von unten gezählt) eines Bildes `width` × `height` zur Zeit `t` (ms).
 * `player: false` lässt den Spieler weg.
 */
export function sceneRay(x: number, y: number, width: number, height: number, t: number, player = true): number {
  const span = 2 * Math.tan((Math.PI / 360) * SCENE_FOV);
  const sx = ((x + 0.5 - width / 2) / height) * span;
  const sy = ((y + 0.5 - height / 2) / height) * span;
  // Blickrichtung um die Querachse nach unten geneigt
  const cos = Math.cos(PITCH);
  const sin = Math.sin(PITCH);
  const raw: Vec = [sx, sy * cos - sin, sy * sin + cos];
  const length = Math.hypot(raw[0], raw[1], raw[2]);
  const dir: Vec = [raw[0] / length, raw[1] / length, raw[2] / length];
  const origin: Vec = [EYE.x, EYE.y, EYE.z];

  const inRoom = (p: Vec) => p[2] <= ROOM.z1 + 1e-6;
  const inX = (p: Vec) => p[0] >= ROOM.x0 - 1e-6 && p[0] <= ROOM.x1 + 1e-6;
  const inY = (p: Vec) => p[1] >= ROOM.y0 - 1e-6 && p[1] <= ROOM.y1 + 1e-6;
  let hit: Hit | undefined;
  // Boden (Bauteil), Decke und Wände (Metall)
  hit = plane(origin, dir, 1, ROOM.y0, MATERIAL.default, (p) => inRoom(p) && inX(p), hit);
  hit = plane(origin, dir, 1, ROOM.y1, MATERIAL.metal, (p) => inRoom(p) && inX(p), hit);
  hit = plane(origin, dir, 0, ROOM.x0, MATERIAL.metal, (p) => inRoom(p) && inY(p), hit);
  hit = plane(origin, dir, 0, ROOM.x1, MATERIAL.metal, (p) => inRoom(p) && inY(p), hit);
  // Rückwand mit Türöffnung
  hit = plane(
    origin,
    dir,
    2,
    ROOM.z1,
    MATERIAL.metal,
    (p) => inX(p) && inY(p) && !(p[0] > DOOR.x0 && p[0] < DOOR.x1 && p[1] < DOOR.y1),
    hit,
  );
  // Kiste: Oberseite und die beiden Seiten, die die Kamera sieht
  const onCrate = (a: 0 | 1 | 2, b: 0 | 1 | 2) => (p: Vec) => {
    const lo = [CRATE.x0, CRATE.y0, CRATE.z0];
    const hi = [CRATE.x1, CRATE.y1, CRATE.z1];
    return p[a] >= lo[a]! && p[a] <= hi[a]! && p[b] >= lo[b]! && p[b] <= hi[b]!;
  };
  hit = plane(origin, dir, 1, CRATE.y1, MATERIAL.wood, onCrate(0, 2), hit);
  hit = plane(origin, dir, 2, CRATE.z0, MATERIAL.wood, onCrate(0, 1), hit);
  hit = plane(origin, dir, 0, CRATE.x1, MATERIAL.wood, onCrate(1, 2), hit);
  // draußen vor der Tür: Gelände bis zum Horizont
  hit = plane(origin, dir, 1, -0.2, MATERIAL.terrain, (p) => p[2] > ROOM.z1, hit);
  if (player) {
    const px = scenePlayerX(t);
    const { radius, height: tall, z } = PLAYER;
    hit = cylinder(origin, dir, px, z, radius, radius, tall - radius, hit);
    hit = sphere(origin, dir, [px, tall - radius, z], radius, hit);
    hit = sphere(origin, dir, [px, radius, z], radius, hit);
  }
  if (!hit) return SKY_RAY;
  const steps = Math.round((hit.t / SCENE_FAR) * 1023);
  if (steps >= 1023) return SKY_RAY;
  const facing = -(hit.normal[0] * FORWARD[0] + hit.normal[1] * FORWARD[1] + hit.normal[2] * FORWARD[2]);
  return packRay(steps, Math.max(0, Math.min(63, Math.round(facing * 63))), hit.material);
}
