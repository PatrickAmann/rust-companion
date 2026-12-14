// Dauerhafte Einstellungen und kleine Merker der App in `rust_state` des Kerns (Schlüssel mit Präfix `desktop`).
import { eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import type { NotifySettings } from '../shared/api.js';

export const DEFAULT_SETTINGS: NotifySettings = {
  death: true,
  teamOnline: false,
  upkeep: true,
  timer: true,
  speech: false,
  silent: false,
  // an seit RCP-0056: der Bot antwortet nicht mehr, mehrere Apps im Team stimmen sich über die Wartezeit ab
  teamChat: true,
  tracker: true,
};

const SETTINGS_KEY = 'desktopSettings';
/**
 * Fassung des gespeicherten Eintrags (RCP-0056). Ab Fassung 2 stehen dort nur Schalter, die der Nutzer selbst
 * gesetzt hat; fehlt einer, gilt der Standard. Ältere Einträge enthalten alle Schalter (auch nie berührte, mit dem
 * damaligen Standard); dort ist `teamChat: false` nicht von „nie gesetzt“ zu unterscheiden und gilt als nie gesetzt.
 */
const SETTINGS_VERSION = 2;

export interface Store {
  /** JSON-Wert unter dem Schlüssel; `fallback` bei fehlendem oder unlesbarem Eintrag */
  read<T>(key: string, fallback: T): T;
  write(key: string, value: unknown): void;
}

export function createStore(db: Db): Store {
  return {
    read(key, fallback) {
      const raw = db.select().from(rustState).where(eq(rustState.key, key)).get()?.value;
      if (raw === undefined) return fallback;
      try {
        return JSON.parse(raw) as typeof fallback;
      } catch {
        return fallback;
      }
    },
    write(key, value) {
      const text = JSON.stringify(value);
      db.insert(rustState)
        .values({ key, value: text })
        .onConflictDoUpdate({ target: rustState.key, set: { value: text } })
        .run();
    },
  };
}

/**
 * Schaltet `secure_delete` für die Verbindung der App ein: SQLite überschreibt gelöschte und ersetzte Werte mit
 * Nullen, statt die Seiten nur freizugeben. Das gilt damit für alle Löschungen der App (Türcodes, Geräte-Token,
 * Kopplung, Protokoll, Statistik), nicht nur für einzelne Module. Der Hauptprozess ruft es einmal gleich nach dem
 * Öffnen der Datenbank; mehrfaches Setzen schadet nicht. Die Einstellung gilt je Verbindung: der Bot (eigener
 * Prozess, eigene Datenbank) ist nicht betroffen. `false`: nicht gesetzt (steht im Log, ohne Werte).
 */
export function secureDelete(db: Db, log: Log): boolean {
  try {
    db.$client.pragma('secure_delete = ON');
    return true;
  } catch (e) {
    log('app', `secure_delete nicht gesetzt (${e instanceof Error ? e.name : 'Fehler'})`);
    return false;
  }
}

/**
 * Leert das WAL (`wal_checkpoint(TRUNCATE)`): dort stünden sonst ältere Fassungen einer Seite mit einem ersetzten
 * oder gelöschten Geheimnis (Geräte-Token des Companion-Servers, Türcodes). Zusammen mit `secureDelete` bleibt kein Klartext
 * in der Datei.
 */
export function scrubWal(db: Db, log: Log, area: string): void {
  try {
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
  } catch (e) {
    log(area, `WAL nicht geleert: ${e instanceof Error ? e.name : 'Fehler'}`);
  }
}

export interface Settings {
  get(): NotifySettings;
  /** Übernimmt nur bekannte Schalter mit Wahrheitswert; liefert den neuen Stand */
  set(patch: unknown): NotifySettings;
}

export function createSettings(store: Store): Settings {
  const keys = Object.keys(DEFAULT_SETTINGS) as (keyof NotifySettings)[];
  const clean = (raw: unknown): Partial<NotifySettings> => {
    const out: Partial<NotifySettings> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k of keys) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  };
  /** Vom Nutzer gesetzte Schalter */
  const own = (): Partial<NotifySettings> => {
    const raw = store.read<unknown>(SETTINGS_KEY, {});
    const out = clean(raw);
    const version = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).v : undefined;
    if (version !== SETTINGS_VERSION && out.teamChat === false) delete out.teamChat;
    return out;
  };
  const get = (): NotifySettings => ({ ...DEFAULT_SETTINGS, ...own() });
  return {
    get,
    set(patch) {
      store.write(SETTINGS_KEY, { ...own(), ...clean(patch), v: SETTINGS_VERSION });
      return get();
    },
  };
}
