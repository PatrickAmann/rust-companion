// Lesbare Namen für das Kampf-Log (RCP-0048), ohne Importe (Oberfläche und Hauptprozess).
//
// Das Kampf-Log nennt Waffen mit dem Namen ihres Prefabs (`mp5.entity`), nicht mit dem Kurznamen des Gegenstands
// (`smg.mp5`, siehe `items.ts`): die Tabelle aus RCP-0044 passt deshalb nicht. Hier stehen nur Bezeichnungen, die im
// geprüften Log vom 2026-12-11 vorkamen, mit eigenem Namen; alles andere bleibt der bereinigte technische Name.
import type { FightEnvCategory, FightSource, FightZoneId } from './api.js';

const WEAPONS: Record<string, string> = {
  'mp5.entity': 'MP5',
  'm4_shotgun.entity': 'M4 Shotgun',
  'sks.entity': 'SKS',
  'm16a2.entity': 'M16',
  'thompson.entity': 'Thompson',
  'jackhammer.entity': 'Presslufthammer',
};

const AMMO: Record<string, string> = {
  pistolbullet: 'Pistolenkugel',
  riflebullet: 'Gewehrkugel',
};

const AREAS: Record<string, string> = {
  head: 'Kopf',
  arm: 'Arm',
  hand: 'Hand',
  stomach: 'Bauch',
  leg: 'Bein',
  generic: 'Körper',
};

/**
 * Todesmeldungen ohne Spieler (`You died: <Text>`), soweit am echten Log belegt (2026-12-11: genau diese eine).
 * Alles andere bleibt der Text des Spiels.
 */
const CAUSES: Record<string, string> = {
  'killed by GunTrap': 'Selbstschussanlage (Shotgun Trap)',
  // RCP-0050: genau so am echten Log gesehen; das Spiel sagt nicht, was es war
  'killed by entity': 'Objekt/Tier/NPC (nicht näher benannt)',
};

/** Lesbare Todesart; unbekannte Texte unverändert */
export function causeLabel(raw: string): string {
  return CAUSES[raw] ?? raw;
}

const NONE = 'N/A';

/** Technischer Name ohne `.entity`, mit Leerzeichen statt `_` und `.` */
function tidy(raw: string): string {
  return raw
    .replace(/\.entity$/, '')
    .replace(/[_.]+/g, ' ')
    .trim();
}

/** Name der Waffe; leer, wenn das Log keine nennt */
export function weaponLabel(raw: string): string {
  if (!raw || raw === NONE) return '';
  return WEAPONS[raw] ?? tidy(raw);
}

export function ammoLabel(raw: string): string {
  if (!raw || raw === NONE) return '';
  return AMMO[raw] ?? tidy(raw);
}

export function areaLabel(raw: string): string {
  if (!raw || raw === NONE) return '';
  return AREAS[raw] ?? tidy(raw);
}

/** Zone der Auswertung „Wo du triffst und getroffen wirst“ */
export function zoneOf(area: string): FightZoneId {
  if (area === 'head') return 'head';
  if (area === 'chest') return 'chest';
  if (area === 'arm' || area === 'hand') return 'arm';
  if (area === 'stomach') return 'stomach';
  if (area === 'leg' || area === 'foot') return 'leg';
  return 'other';
}

export const ZONE_ORDER: readonly FightZoneId[] = ['head', 'chest', 'arm', 'stomach', 'leg', 'other'];

export const ZONE_LABELS: Record<FightZoneId, string> = {
  head: 'Kopf',
  chest: 'Brust',
  arm: 'Arm / Hand',
  stomach: 'Bauch',
  leg: 'Bein',
  other: 'Sonstige',
};

// Umweltquellen (RCP-0050): Gegenseiten im Kampf-Log, die kein Spieler sind. Eigene Namen und feste Kategorien haben
// nur die Bezeichner, die am echten Log vom 2026-12-11 vorkamen; für anderes gelten zwei belegbare Muster, sonst
// „Sonstiges“ mit dem bereinigten Rohnamen. Keine Liste aus dem Gedächtnis.

export const ENV_SOURCES: Record<string, { label: string; category: FightEnvCategory }> = {
  autoturret_deployed: { label: 'Geschützturm', category: 'trap' },
  industrial_autoturret_deployed: { label: 'Industrie-Geschützturm', category: 'trap' },
  'guntrap.deployed': { label: 'Selbstschussanlage', category: 'trap' },
  wolf2: { label: 'Wolf', category: 'animal' },
  bradleyapc: { label: 'Bradley', category: 'npc' },
  scientistnpc_bradley: { label: 'Wissenschaftler (Bradley)', category: 'npc' },
  oilfireballsmall: { label: 'Feuer (Öl)', category: 'fire' },
  fireball_small_shotgun: { label: 'Feuer (Brandschrot)', category: 'fire' },
};

export const ENV_CATEGORY_LABELS: Record<FightEnvCategory, string> = {
  trap: 'Falle',
  animal: 'Tier',
  npc: 'NPC',
  fire: 'Feuer',
  other: 'Sonstiges',
};

/** Quelle für `killed by entity`: das Spiel nennt nichts Näheres */
export const ENTITY_SOURCE = 'entity';

/** Bauteile: so beginnen die Bezeichner (am Log gesehen `wall…`, `roof…`; dazu die übrigen Bauteile des Spiels) */
const BUILDING = /^(?:wall|roof|floor|foundation|door|stairs|ramp|window)(?:$|[._-])/;

/** Bezeichner eines Spielers im Kampf-Log */
export const isPlayerToken = (token: string): boolean => /^player_\d{1,12}$/.test(token);

/** Sieht der Bezeichner wie ein Bauteil aus? Bauteile zählen nie als Gegner. */
export function isBuildingPart(token: string): boolean {
  return BUILDING.test(token);
}

/**
 * Quelle zu einem Bezeichner, der weder `you` noch ein Spieler noch `N/A` ist: die belegte Tabelle, dann die Muster
 * (Präfix `scientistnpc` → NPC, Wortteil `fire` → Feuer), sonst „Sonstiges“. `undefined`: kein Gegner (leer, `N/A`,
 * `you`, Spieler, Bauteil).
 */
export function envSource(token: string): FightSource | undefined {
  if (!token || token === NONE || token === 'you' || isPlayerToken(token) || isBuildingPart(token)) return undefined;
  if (token === ENTITY_SOURCE) return { id: token, label: CAUSES['killed by entity']!, category: 'other' };
  const known = ENV_SOURCES[token];
  if (known) return { id: token, ...known };
  if (token.startsWith('scientistnpc')) return { id: token, label: 'Wissenschaftler', category: 'npc' };
  if (token.includes('fire')) return { id: token, label: 'Feuer', category: 'fire' };
  return { id: token, label: tidy(token) || token, category: 'other' };
}

/** Am Log belegte Todesmeldungen ohne Spieler → Quelle (`undefined`: unbekannte Todesart) */
const CAUSE_SOURCES: Record<string, string> = {
  'killed by GunTrap': 'guntrap.deployed',
  'killed by entity': ENTITY_SOURCE,
};

export function causeSource(cause: string): FightSource | undefined {
  const id = CAUSE_SOURCES[cause];
  return id ? envSource(id) : undefined;
}
