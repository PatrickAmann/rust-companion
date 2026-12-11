// Zeilen des Client-Logs für die Ansicht „Kämpfe“ (RCP-0048): Zeitstempel, Todesmeldung, Kopf- und Datenzeilen des
// Kampf-Logs (`combatlog` in der Konsole des Spiels). Nur Zerlegen, ohne Dateizugriff und ohne Zustand. Alles hier
// läuft linear über die Zeile; was nicht genau passt, ergibt `undefined` und wird nirgends gespeichert.
import { printable } from '@rust-companion/core/rustplus/ports.js';

/** Länge des Namens aus der Todesmeldung, wie er gespeichert wird */
export const NAME_MAX = 64;
/** Länge des Textes einer Todesmeldung ohne erkannten Spieler */
export const CAUSE_MAX = 80;
/** Längste technische Bezeichnung (Waffe, Ziel, Zone …), die übernommen wird */
export const TOKEN_MAX = 48;

/**
 * Zerlegt `<ISO-Zeit>Z|0x<thread>|<Text>`. `undefined`: die Zeile trägt kein solches Präfix (Folgezeile einer
 * mehrzeiligen Ausgabe oder älteres Format).
 */
export function splitStamp(line: string): { at: number; text: string } | undefined {
  // 2026-12-11T12:49:11.969Z|0x1e24|…: feste Stellen prüfen, bevor irgendetwas gesucht wird
  if (line.length < 24 || line.charCodeAt(4) !== 45 || line.charCodeAt(10) !== 84) return undefined;
  const z = line.indexOf('Z|', 19);
  if (z < 0 || z > 30 || !line.startsWith('0x', z + 2)) return undefined;
  const bar = line.indexOf('|', z + 4);
  if (bar < 0 || bar - z > 20) return undefined;
  // der Thread-Teil ist `0x` und 1 bis 16 Hex-Ziffern, nichts sonst
  for (let i = z + 4; i < bar; i++) {
    const c = line.charCodeAt(i);
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70))) return undefined;
  }
  const at = Date.parse(line.slice(0, z + 1));
  if (!Number.isFinite(at)) return undefined;
  return { at, text: line.slice(bar + 1) };
}

export interface DeathLine {
  /** Name und SteamID64 des Spielers, der den Nutzer getötet hat */
  name?: string;
  steamId?: string;
  /** Text der Meldung, wenn kein Spieler erkannt wurde (andere Todesart oder unbekannte Form) */
  cause?: string;
}

const DIED = 'You died: ';
/** Name eines Spielers, dessen Name im Log leer oder unsichtbar ist */
export const NO_NAME = 'Unbekannt';
/** Jede Ziffernfolge, die eine SteamID64 sein kann (auch in längeren Ziffernfolgen) */
const STEAM_ID_ANY = /7656119\d{10}/g;
const KILLED_BY = 'killed by ';

/**
 * Todesmeldung `You died: killed by <Name> (<SteamID64>)`. Der Name darf Leerzeichen, Klammern und beliebige Zeichen
 * enthalten; die SteamID steht am Ende in Klammern. Jede andere Fassung (`You died: <Text>`) bleibt als Text stehen.
 */
export function parseDeath(text: string): DeathLine | undefined {
  if (!text.startsWith(DIED)) return undefined;
  const rest = text.slice(DIED.length).trim();
  if (!rest) return undefined;
  if (rest.startsWith(KILLED_BY) && rest.endsWith(')')) {
    const open = rest.lastIndexOf(' (');
    const id = open < 0 ? '' : rest.slice(open + 2, -1);
    if (open > KILLED_BY.length - 1 && /^7656119\d{10}$/.test(id)) {
      // ein leerer oder unsichtbarer Name ändert nichts daran, dass es ein Spieler war
      return { name: printable(rest.slice(KILLED_BY.length, open), NAME_MAX) || NO_NAME, steamId: id };
    }
  }
  // eine SteamID64 in einer unbekannten Fassung bleibt nie im Text stehen: `cause` geht an die Oberfläche
  const cause = printable(rest.replace(STEAM_ID_ANY, ' '), CAUSE_MAX);
  return cause ? { cause } : undefined;
}

export interface CombatColumns {
  names: string[];
  /** Stelle, an der jede Spalte in der Kopfzeile beginnt */
  starts: number[];
}

/** Ohne diese Spalten ist es nicht das Kampf-Log, das die App kennt */
const REQUIRED = ['time', 'attacker', 'target', 'weapon', 'area', 'old_hp', 'new_hp'];
const COLUMNS_MAX = 32;

/** Sieht der Text wie die Kopfzeile des Kampf-Logs aus (beginnt mit `time`, dann `attacker`)? */
export function looksLikeCombatHeader(text: string): boolean {
  return text.startsWith('time') && /^time\s+attacker\s/.test(text);
}

/**
 * Spalten aus der Kopfzeile: Namen und ihre Stellen. Die Breiten wechseln je Aufruf, deshalb gelten immer die der
 * eigenen Kopfzeile. `undefined`: Pflichtspalten fehlen oder doppelte Namen (unbekanntes Format).
 */
export function parseCombatHeader(text: string): CombatColumns | undefined {
  const names: string[] = [];
  const starts: number[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    if (names.length >= COLUMNS_MAX || m[0].length > TOKEN_MAX) return undefined;
    names.push(m[0]);
    starts.push(m.index);
  }
  if (new Set(names).size !== names.length) return undefined;
  return REQUIRED.every((r) => names.includes(r)) ? { names, starts } : undefined;
}

export interface CombatRow {
  /** Sekunden vor dem Zeitstempel der Kopfzeile */
  ago: number;
  attacker: string;
  target: string;
  weapon: string;
  ammo: string;
  area: string;
  /** Meter; `null`, wenn nicht lesbar */
  distance: number | null;
  oldHp: number;
  newHp: number;
  info: string;
}

/** Beginnt die Zeile wie eine Datenzeile (`<Sekunden>s `)? */
export function looksLikeCombatRow(line: string): boolean {
  const c = line.charCodeAt(0);
  return c >= 48 && c <= 57 && /^\d{1,7}(?:\.\d{1,3})?s\s/.test(line);
}

/** Felder nach den Stellen der Kopfzeile; `undefined`, wenn die Zeile nicht in dieses Raster passt */
function byPosition(cols: CombatColumns, line: string): string[] | undefined {
  const out: string[] = [];
  for (let i = 0; i < cols.starts.length; i++) {
    const from = cols.starts[i]!;
    // vor jeder Spalte steht ein Leerzeichen (oder die Zeile ist schon zu Ende)
    if (i > 0 && from <= line.length && line.charCodeAt(from - 1) !== 32) return undefined;
    const field = line.slice(from, cols.starts[i + 1] ?? line.length).trim();
    // nur `info` darf Leerzeichen tragen (am echten Log gesehen: `you died first ()`, `you died first (killed)`)
    if (cols.names[i] !== 'info' && /\s/.test(field)) return undefined;
    out.push(field);
  }
  return out;
}

/** Felder nach Leerraum getrennt; fehlt genau eines, ist es die leere Spalte `info` */
function byTokens(cols: CombatColumns, line: string): string[] | undefined {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length === cols.names.length) return tokens;
  const info = cols.names.indexOf('info');
  if (info < 0 || tokens.length !== cols.names.length - 1) return undefined;
  return [...tokens.slice(0, info), '', ...tokens.slice(info)];
}

const TOKEN = /^[A-Za-z0-9_.\-/]+$/;
/** Technische Bezeichnung aus dem Log: nur Buchstaben, Ziffern und `_ . - /`, begrenzt lang; sonst `undefined` */
function token(raw: string | undefined, allowEmpty = false): string | undefined {
  if (raw === undefined || raw === '') return allowEmpty ? '' : undefined;
  return raw.length <= TOKEN_MAX && TOKEN.test(raw) ? raw : undefined;
}

const INFO = /^[A-Za-z0-9_.\-/ ()]*$/;
/** Spalte `info`: meist ein Wort (`killed`), am echten Log auch mehrere mit Klammern; sonst `undefined` */
function infoText(raw: string): string | undefined {
  const text = raw.replace(/\s+/g, ' ').trim();
  return text.length <= TOKEN_MAX && INFO.test(text) ? text : undefined;
}

function number(raw: string | undefined, unit: string): number | undefined {
  if (raw === undefined || !raw.endsWith(unit)) return undefined;
  const digits = raw.slice(0, raw.length - unit.length);
  if (!/^\d{1,7}(?:\.\d{1,3})?$/.test(digits)) return undefined;
  return Number(digits);
}

/**
 * Eine Datenzeile des Kampf-Logs zu den Spalten ihrer Kopfzeile. Erst nach den Stellen der Kopfzeile (so bleibt eine
 * leere Spalte leer), ersatzweise nach Leerraum getrennt. `undefined`: nicht lesbar (abgeschnitten, anderes Format).
 */
export function parseCombatRow(cols: CombatColumns, raw: string): CombatRow | undefined {
  const line = raw.replace(/\s+$/, '');
  if (line.length > 1024) return undefined;
  for (const fields of [byPosition(cols, line), byTokens(cols, line)]) {
    if (!fields) continue;
    const get = (name: string): string | undefined => {
      const i = cols.names.indexOf(name);
      return i < 0 ? undefined : fields[i];
    };
    const ago = number(get('time'), 's');
    const attacker = token(get('attacker'));
    const target = token(get('target'));
    const weapon = token(get('weapon'));
    const area = token(get('area'));
    const oldHp = number(get('old_hp'), '');
    const newHp = number(get('new_hp'), '');
    const ammo = token(get('ammo') ?? '', true);
    const info = infoText(get('info') ?? '');
    if (
      ago === undefined ||
      attacker === undefined ||
      target === undefined ||
      weapon === undefined ||
      area === undefined ||
      oldHp === undefined ||
      newHp === undefined ||
      ammo === undefined ||
      info === undefined
    ) {
      continue;
    }
    return {
      ago,
      attacker,
      target,
      weapon,
      ammo,
      area,
      distance: number(get('distance'), 'm') ?? null,
      oldHp,
      newHp,
      info,
    };
  }
  return undefined;
}
