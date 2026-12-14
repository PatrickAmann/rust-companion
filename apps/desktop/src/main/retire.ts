// RCP-0061: Die App läuft nur noch mit Companion-Server. Beim Start räumt sie einmal auf, was es seitdem in ihr nicht
// mehr gibt: den eigenen Battlemetrics-Token (RCP-0041), den eigenen Steam-Web-API-Schlüssel (RCP-0047), die beim
// Tracken eingegebenen SteamIDs (RCP-0046), ein Geräte-Token von Hand (RCP-0051) samt letztem Stand des Servers und
// die lokale Trackerliste mit Verlauf und Zuordnung (`bm_tracked`, `bm_observed`, `bm_servers`; in der App gibt es nur
// die lokale Sicht). Gelöscht wird mit `secure_delete` und geleertem WAL wie bisher beim Entfernen. Ins Log geht nur
// ein fester Text, nie ein Wert. Läuft bei jedem Start; ist nichts mehr da, tut es nichts.
import { eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { bmObserved, bmServers, bmTracked, rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { scrubWal, secureDelete } from './settings.js';

/** Schlüssel in `rust_state`, die es seit RCP-0061 nicht mehr gibt (Geheimnisse und Angaben über Dritte) */
export const RETIRED_KEYS = ['desktopBmToken', 'desktopSteamKey', 'desktopTrackerSteamIds'] as const;
const SERVER_TOKEN = 'desktopServerToken';
const SERVER_CACHE = 'desktopServerCache';
const STEAM_ID_RE = /^7656\d{13}$/;

/** Was beim Aufräumen weg ist (nur Anzahlen und Arten, für Log und Tests) */
export interface Retired {
  keys: number;
  handToken: boolean;
  tracked: number;
  observed: number;
  mappings: number;
}

/** Ist der gespeicherte Zugang zum Companion-Server ein Geräte-Token von Hand (nicht per Steam angemeldet)? */
function handToken(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    return !(v && v.via === 'steam' && typeof v.steamId === 'string' && STEAM_ID_RE.test(v.steamId));
  } catch {
    // unlesbar: gilt nicht als Anmeldung per Steam und geht ebenfalls
    return true;
  }
}

export function retireLocalTracker(db: Db, log: Log): Retired {
  // die App setzt es beim Öffnen der Datenbank schon; hier noch einmal, falls das Modul allein läuft (Tests)
  secureDelete(db, log);
  const count = (table: typeof bmTracked | typeof bmObserved | typeof bmServers) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(table)
      .get()?.n ?? 0;
  const out: Retired = {
    keys: db
      .select({ key: rustState.key })
      .from(rustState)
      .where(inArray(rustState.key, [...RETIRED_KEYS]))
      .all().length,
    handToken: handToken(db.select().from(rustState).where(eq(rustState.key, SERVER_TOKEN)).get()?.value),
    tracked: count(bmTracked),
    observed: count(bmObserved),
    mappings: count(bmServers),
  };
  if (out.keys === 0 && !out.handToken && out.tracked === 0 && out.observed === 0 && out.mappings === 0) return out;
  db.transaction((tx) => {
    tx.delete(rustState)
      .where(inArray(rustState.key, [...RETIRED_KEYS]))
      .run();
    if (out.handToken) {
      tx.delete(rustState)
        .where(inArray(rustState.key, [SERVER_TOKEN, SERVER_CACHE]))
        .run();
    }
    tx.delete(bmObserved).run();
    tx.delete(bmTracked).run();
    tx.delete(bmServers).run();
  });
  // ältere Fassungen der Seiten mit Token und Schlüssel stünden sonst noch im WAL
  scrubWal(db, log, 'app');
  log(
    'app',
    'Aufgeräumt (RCP-0061): eigener Battlemetrics-Token, Steam-Schlüssel, Geräte-Token von Hand und lokale Trackerliste entfernt, soweit vorhanden',
  );
  return out;
}
