// Eigener Steam-Web-API-Schlüssel des Nutzers (RCP-0047): hinterlegen, prüfen, ersetzen, entfernen, und damit für den
// Tracker den Profilnamen zu einer SteamID lesen oder eine Adresse …/id/<Name> auflösen. Der Schlüssel ist ein
// Geheimnis wie der Battlemetrics-Token: nur in der Datenbank (`rust_state` `desktopSteamKey`), nie im Log, nie in
// einem Fehlertext, nie in einer Antwort an die Oberfläche. Für nichts anderes verwendet (keine Freundeslisten,
// Spielzeiten, Sperren).
import { eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import type { ActionResult, SteamKeyState } from '../shared/api.js';
import { scrubWal, secureDelete, type Store } from './settings.js';
import {
  STEAM_KEY_RE,
  type SteamWebApi,
  type SteamWebFailure,
  type SteamWebId,
  type SteamWebName,
} from './steamweb.js';

const KEY = 'desktopSteamKey';
/**
 * SteamID64 für die Prüfung beim Speichern: der Sockel der Zählung (Kontonummer 0), kein Konto einer Person. Steam
 * antwortet darauf mit einer leeren Liste, wenn der Schlüssel gilt.
 */
export const CHECK_STEAM_ID = '76561197960265728';
const OFF = 'Kein Steam-API-Schlüssel hinterlegt.';
const LIMITED = 'Steam begrenzt gerade die Anfragen (HTTP 429). Bitte später erneut versuchen.';

/** Was der Tracker vom Schlüssel braucht: nie den Schlüssel selbst */
export interface SteamKeyLookup {
  /** Ist ein Schlüssel hinterlegt? Dann fragt der Tracker nur noch die Web API, nie die Community-Seite. */
  has(): boolean;
  name(steamId: string): Promise<SteamWebName>;
  vanity(name: string): Promise<SteamWebId>;
}

export interface DesktopSteamKey {
  state(): SteamKeyState;
  /** Prüft den Schlüssel mit einer Anfrage und hinterlegt ihn; der Schlüssel steht nie in der Antwort */
  set(key: string): Promise<ActionResult>;
  remove(): ActionResult;
  lookup: SteamKeyLookup;
  stop(): void;
}

export function createSteamKey(opts: {
  db: Db;
  store: Store;
  now: () => number;
  log: Log;
  /** Zugang zur Steam Web API; ohne Angabe gibt es den Schlüssel nicht (Tests ohne Netz) */
  api?: SteamWebApi;
  onChange: () => void;
}): DesktopSteamKey {
  const { db, store, now, log, api, onChange } = opts;
  let stopped = false;
  let busy = false;
  /** Zählt Ersetzen und Entfernen: eine Prüfung, die währenddessen läuft, speichert nichts mehr */
  let generation = 0;
  /** Steam hat den hinterlegten Schlüssel abgelehnt (401/403); er bleibt gespeichert, bis der Nutzer ihn ersetzt */
  let rejected = false;
  /** Pause nach HTTP 429: bis dahin keine Anfrage mit einem Schlüssel */
  let pausedUntil = -Infinity;
  secureDelete(db, log);
  const scrub = () => scrubWal(db, log, 'steam');
  const bad = (text: string): ActionResult => ({ ok: false, text });

  const secret = (): string => {
    const raw = store.read<unknown>(KEY, '');
    return typeof raw === 'string' && STEAM_KEY_RE.test(raw) ? raw : '';
  };
  const has = () => api !== undefined && secret() !== '';

  /** Art des Fehlers fürs Log: nur kurze, harmlose Texte des Ports (Statuscode, Fehlercode), nie mit dem Schlüssel */
  const kindOf = (detail: string | undefined, key: string): string =>
    detail && /^[A-Za-zÄÖÜäöüß0-9_ ]{1,60}$/.test(detail) && !detail.includes(key) ? detail : 'unbekannt';

  /** Merkt Pause und Ablehnung; ins Log nur Statuscode oder Art des Fehlers */
  function noted<T extends { ok: true } | SteamWebFailure>(r: T, mine: number, key: string): T {
    if (r.ok) {
      if (mine === generation && rejected) {
        rejected = false;
        onChange();
      }
      return r;
    }
    if (r.why === 'limited') {
      pausedUntil = Math.max(pausedUntil, now() + r.retryMs);
      log('steam', `Web API: Limit erreicht (HTTP 429), Pause ${Math.round(r.retryMs / 60_000)} min`);
    } else if (r.why === 'rejected') {
      log('steam', `Web API: Schlüssel abgelehnt (${kindOf(r.detail, key)})`);
      if (mine === generation && !rejected) {
        rejected = true;
        onChange();
      }
    } else if (r.why === 'unavailable') log('steam', `Web API nicht erreichbar (${kindOf(r.detail, key)})`);
    return r;
  }

  /** Eine Anfrage mit dem hinterlegten Schlüssel */
  async function ask<T extends { ok: true } | SteamWebFailure>(
    run: (api: SteamWebApi, key: string) => Promise<T>,
  ): Promise<T | SteamWebFailure> {
    const key = secret();
    if (!api || !key || stopped) return { ok: false, why: 'unavailable', detail: 'kein Schlüssel' };
    const wait = pausedUntil - now();
    if (wait > 0) return { ok: false, why: 'limited', retryMs: wait };
    const mine = generation;
    return noted(await run(api, key), mine, key);
  }

  return {
    state: () => {
      const key = has();
      return { available: api !== undefined, key, rejected: key && rejected };
    },

    async set(raw) {
      if (!api) return bad('Die Steam Web API steht in dieser App nicht zur Verfügung.');
      const next = raw.trim();
      if (!STEAM_KEY_RE.test(next)) {
        return bad('Das ist kein Schlüssel: 20 bis 64 Buchstaben und Ziffern, so wie Steam ihn anzeigt.');
      }
      if (busy) return bad('Eine Prüfung läuft bereits.');
      if (now() < pausedUntil) return bad(LIMITED);
      busy = true;
      // entfernt oder ersetzt jemand den Schlüssel, während die Prüfung läuft, gilt ihr Ergebnis nicht mehr
      const before = generation;
      let check: SteamWebName;
      try {
        // eine Anfrage: lehnt Steam sie nicht ab, gilt der Schlüssel (die Antwort ist eine leere Liste)
        check = await api.summary(next, CHECK_STEAM_ID);
      } catch (e) {
        // der Port wirft nicht; falls doch, nur die Art des Fehlers
        check = { ok: false, why: 'unavailable', detail: e instanceof Error ? e.name : 'Fehler' };
      } finally {
        busy = false;
      }
      if (!check.ok && check.why !== 'unknown') {
        if (check.why === 'limited') pausedUntil = Math.max(pausedUntil, now() + check.retryMs);
        log(
          'steam',
          `Schlüssel nicht übernommen: ${check.why === 'limited' ? 'HTTP 429' : kindOf(check.detail, next)}`,
        );
        if (check.why === 'rejected') return bad('Steam lehnt den Schlüssel ab. Bitte den Schlüssel prüfen.');
        if (check.why === 'limited') return bad(`${LIMITED} Der Schlüssel wurde nicht gespeichert.`);
        return bad('Steam ist nicht erreichbar. Der Schlüssel wurde nicht gespeichert.');
      }
      if (stopped) return bad('Die App wird beendet.');
      if (generation !== before) return bad('Der Schlüssel wurde inzwischen entfernt und deshalb nicht gespeichert.');
      generation++;
      store.write(KEY, next);
      // ein ersetzter Schlüssel soll nicht im WAL stehen bleiben
      scrub();
      rejected = false;
      log('steam', 'Schlüssel hinterlegt');
      onChange();
      return { ok: true, text: 'Schlüssel geprüft und hinterlegt.' };
    },

    remove() {
      // auch ohne hinterlegten Schlüssel: eine laufende Prüfung speichert danach nichts mehr
      generation++;
      const row = db.select().from(rustState).where(eq(rustState.key, KEY)).get();
      if (!row) return bad(OFF);
      // die Zeile löschen (nicht nur leeren) und das WAL leeren, damit der Klartext nicht in der Datei bleibt
      db.delete(rustState).where(eq(rustState.key, KEY)).run();
      scrub();
      rejected = false;
      log('steam', 'Schlüssel entfernt');
      onChange();
      return { ok: true, text: 'Schlüssel entfernt. Die Steam Web API wird nicht mehr abgefragt.' };
    },

    lookup: {
      has,
      name: (steamId) => ask((a, key) => a.summary(key, steamId)),
      vanity: (name) => ask((a, key) => a.vanity(key, name)),
    },

    stop() {
      stopped = true;
    },
  };
}
