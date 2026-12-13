// Eigene Marker und Zonen der Karte: feste Auswahl an Farben und Symbolen, Grenzen und die Prüfung der Eingaben.
// Der Hauptprozess prüft damit, was die Oberfläche schickt; die Oberfläche zeigt dieselbe Auswahl.
import { insideMap } from './mapgeo.js';

/** Feste Palette: Schlüssel in der Datenbank, Farbwert für die Karte (auf hellem und dunklem Kartenbild lesbar) */
export const ITEM_COLORS = {
  red: '#e5484d',
  orange: '#f08c2e',
  yellow: '#e9c52f',
  green: '#3fb36a',
  cyan: '#2bb5c9',
  blue: '#4c7df0',
  violet: '#9b6bf2',
  white: '#f2f2f2',
} as const;
export type ItemColor = keyof typeof ITEM_COLORS;
export const COLOR_NAMES: Record<ItemColor, string> = {
  red: 'Rot',
  orange: 'Orange',
  yellow: 'Gelb',
  green: 'Grün',
  cyan: 'Türkis',
  blue: 'Blau',
  violet: 'Violett',
  white: 'Weiß',
};

/** Symbole eines Markers (Zuordnung zu den Tabler-Icons in der Oberfläche) */
export const ITEM_ICONS = ['pin', 'home', 'flag', 'star', 'skull', 'box', 'eye', 'swords', 'target', 'pick'] as const;
export type ItemIcon = (typeof ITEM_ICONS)[number];
export const ICON_NAMES: Record<ItemIcon, string> = {
  pin: 'Nadel',
  home: 'Basis',
  flag: 'Flagge',
  star: 'Stern',
  skull: 'Gefahr',
  box: 'Loot',
  eye: 'Beobachten',
  swords: 'Kampf',
  target: 'Ziel',
  pick: 'Abbau',
};

export const ITEM_KINDS = ['marker', 'circle', 'rect'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const KIND_NAMES: Record<ItemKind, string> = {
  marker: 'Marker',
  circle: 'Zone (Kreis)',
  rect: 'Zone (Rechteck)',
};

/**
 * `own`: nur lokal in der App; `team`: am Companion-Server, sichtbar fürs Team (RCP-0054, nur per Steam angemeldet).
 * In der App tragen Team-Einträge die negative Server-ID als `id` (lokale IDs sind positiv): so bleiben beide Arten in
 * Oberfläche, Brücke und Basen-Verknüpfung unterscheidbar, ohne zweites Feld.
 */
export const ITEM_VISIBILITY = ['own', 'team'] as const;
export type ItemVisibility = (typeof ITEM_VISIBILITY)[number];

export const NAME_MAX = 40;
export const NOTE_MAX = 300;
/** Radius eines Kreises und Kantenlänge eines Rechtecks in Metern */
export const RADIUS_MIN = 10;
export const RADIUS_MAX = 2000;
export const SIDE_MIN = 10;
/** Höchstzahl eigener Marker und Zonen je Server und Wipe */
export const ITEMS_MAX = 200;

/** Was die Oberfläche zum Anlegen oder Ändern schickt */
export interface MapItemInput {
  kind: ItemKind;
  name: string;
  note: string;
  color: ItemColor;
  icon: ItemIcon;
  /** Marker: Position; Kreis: Mittelpunkt; Rechteck: eine Ecke (Meter) */
  x: number;
  y: number;
  /** Rechteck: gegenüberliegende Ecke; sonst `null` */
  x2: number | null;
  y2: number | null;
  /** Kreis: Radius in Metern; sonst `null` */
  radius: number | null;
  visibility: ItemVisibility;
}

export interface MapItem extends MapItemInput {
  id: number;
  /** Planquadrat der Position bzw. des Mittelpunkts; `null` außerhalb des Rasters */
  grid: string | null;
  /** ms seit Epoche */
  createdAt: number;
  updatedAt: number;
  /** Name der Basis, die mit diesem Marker verknüpft ist (RCP-0043); fehlt ohne Verknüpfung */
  base?: string;
  /** Nur Team-Einträge (RCP-0054) */
  team?: MapItemTeam;
}

/** Angaben zu einem Team-Eintrag am Companion-Server (RCP-0054) */
export interface MapItemTeam {
  /** Name des Teammitglieds, dem der Eintrag gehört; `null`: eigener Eintrag */
  owner: string | null;
  /** Warum der Eintrag gerade nur gelesen werden kann (ohne Verbindung, keine frische Team-Beziehung); `null`: änderbar */
  readOnly: string | null;
  /** Wer zuletzt geändert hat: `null` ich bzw. unbekannt, sonst Name */
  updatedBy: string | null;
}

/** Team-Eintrag? (negative ID, siehe `ITEM_VISIBILITY`) */
export const isTeamId = (id: number): boolean => id < 0;

/** Steuerzeichen raus, Leerraum zusammengefasst, gekürzt (wie `printable` des Kerns, hier ohne dessen Abhängigkeiten) */
export function cleanText(value: string, max: number, multiline = false): string {
  const text = multiline
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
    : value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ');
  return [...text.trim()].slice(0, max).join('').trim();
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Prüft eine Eingabe gegen die Karte (`mapSize`): Typen, feste Auswahl, Längen, Koordinaten in der Spielwelt,
 * Größen in den Grenzen. Liefert die bereinigte Eingabe oder den Grund der Ablehnung.
 */
export function parseItemInput(
  raw: unknown,
  mapSize: number,
): { ok: true; item: MapItemInput } | { ok: false; text: string } {
  const bad = (text: string) => ({ ok: false as const, text });
  if (!raw || typeof raw !== 'object') return bad('Ungültige Eingabe.');
  const r = raw as Record<string, unknown>;
  const kind = r.kind;
  if (typeof kind !== 'string' || !(ITEM_KINDS as readonly string[]).includes(kind)) return bad('Ungültige Eingabe.');
  if (typeof r.name !== 'string' || r.name.length > 10 * NAME_MAX) return bad('Ungültige Eingabe.');
  const note = r.note ?? '';
  if (typeof note !== 'string' || note.length > 10 * NOTE_MAX) return bad('Ungültige Eingabe.');
  const name = cleanText(r.name, NAME_MAX);
  if (!name) return bad('Bitte einen Namen angeben.');
  if (typeof r.color !== 'string' || !Object.hasOwn(ITEM_COLORS, r.color)) return bad('Unbekannte Farbe.');
  const icon = r.icon ?? 'pin';
  if (typeof icon !== 'string' || !(ITEM_ICONS as readonly string[]).includes(icon)) return bad('Unbekanntes Symbol.');
  const visibility = r.visibility ?? 'own';
  if (typeof visibility !== 'string' || !(ITEM_VISIBILITY as readonly string[]).includes(visibility)) {
    return bad('Ungültige Eingabe.');
  }
  if (!finite(r.x) || !finite(r.y) || !insideMap(r.x, r.y, mapSize))
    return bad('Die Position liegt außerhalb der Karte.');
  const base = {
    kind: kind as ItemKind,
    name,
    note: cleanText(note, NOTE_MAX, true),
    color: r.color as ItemColor,
    icon: icon as ItemIcon,
    visibility: visibility as ItemVisibility,
  };
  if (kind === 'marker')
    return { ok: true, item: { ...base, x: round(r.x), y: round(r.y), x2: null, y2: null, radius: null } };
  if (kind === 'circle') {
    if (!finite(r.radius) || r.radius < RADIUS_MIN || r.radius > RADIUS_MAX) {
      return bad(`Der Radius muss zwischen ${RADIUS_MIN} und ${RADIUS_MAX} m liegen.`);
    }
    return { ok: true, item: { ...base, x: round(r.x), y: round(r.y), x2: null, y2: null, radius: round(r.radius) } };
  }
  if (!finite(r.x2) || !finite(r.y2) || !insideMap(r.x2, r.y2, mapSize)) {
    return bad('Die Zone liegt außerhalb der Karte.');
  }
  // erst runden, dann messen: die gespeicherte Zone ist nie kleiner als das Mindestmaß
  const [x, x2] = (r.x <= r.x2 ? [r.x, r.x2] : [r.x2, r.x]).map(round) as [number, number];
  const [y, y2] = (r.y <= r.y2 ? [r.y, r.y2] : [r.y2, r.y]).map(round) as [number, number];
  if (Math.abs(r.x - r.x2) < SIDE_MIN || Math.abs(r.y - r.y2) < SIDE_MIN || x2 - x < SIDE_MIN || y2 - y < SIDE_MIN) {
    return bad(`Die Zone muss mindestens ${SIDE_MIN} m breit und hoch sein.`);
  }
  return { ok: true, item: { ...base, x, y, x2, y2, radius: null } };
}

/** Bezugspunkt eines Eintrags (Marker: Position, Kreis: Mittelpunkt, Rechteck: Mitte) */
export function itemCenter(i: Pick<MapItemInput, 'x' | 'y' | 'x2' | 'y2'>): { x: number; y: number } {
  return i.x2 === null || i.y2 === null ? { x: i.x, y: i.y } : { x: (i.x + i.x2) / 2, y: (i.y + i.y2) / 2 };
}
