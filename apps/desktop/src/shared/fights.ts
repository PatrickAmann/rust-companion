// Lesbare Namen für das Kampf-Log (RCP-0048), ohne Importe (Oberfläche und Hauptprozess).
//
// Das Kampf-Log nennt Waffen mit dem Namen ihres Prefabs (`mp5.entity`), nicht mit dem Kurznamen des Gegenstands
// (`smg.mp5`, siehe `items.ts`): die Tabelle aus RCP-0044 passt deshalb nicht. Hier stehen nur Bezeichnungen, die im
// geprüften Log vom 2026-12-11 vorkamen, mit eigenem Namen; alles andere bleibt der bereinigte technische Name.
import type { FightZoneId } from './api.js';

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
