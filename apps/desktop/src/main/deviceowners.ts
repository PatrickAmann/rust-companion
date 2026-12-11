// Welcher Steam-Account ein Gerät gekoppelt hat (RCP-0045). Die Tabelle `devices` des Kerns kennt keinen Besitzer:
// Nach dem Koppeln eines anderen Accounts fragte die App sonst die Geräte des vorigen mit dem Spieler-Token des
// neuen ab. Der Vermerk steht in `rust_state` (kein Geheimnis: SteamID und Entity-ID).
import type { Db } from '@rust-companion/core/db/index.js';
import { devices } from '@rust-companion/core/db/schema.js';
import type { Store } from './settings.js';

const OWNERS_KEY = 'desktopDeviceOwners';

export interface DeviceOwners {
  /** Diese Geräte hat der Account gekoppelt (Pairing-Push oder Verlauf) */
  set(steamId: string, list: { relayId: string; entityId: string }[]): void;
  /** Der Account geht (entfernt oder ersetzt): Geräte ohne Vermerk gelten ab jetzt als seine */
  stamp(steamId: string): void;
  /** Hat ein anderer Account als `current` das Gerät gekoppelt? Ohne Vermerk und ohne Account: nein */
  foreign(relayId: string, entityId: string, current: string | undefined): boolean;
}

export function createDeviceOwners(opts: { db: Db; store: Store }): DeviceOwners {
  const { db, store } = opts;
  const keyOf = (relayId: string, entityId: string) => `${relayId}:${entityId}`;
  let cache: Record<string, string> | undefined;

  function read(): Record<string, string> {
    if (cache) return cache;
    const raw = store.read<unknown>(OWNERS_KEY, {});
    const out: Record<string, string> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && /^\d{1,20}$/.test(v)) out[k] = v;
    }
    return (cache = out);
  }
  /** Schreibt nur Vermerke zu Geräten, die es noch gibt */
  function write(next: Record<string, string>): void {
    const rows = db.select({ relayId: devices.relayId, entityId: devices.entityId }).from(devices).all();
    const known = new Set(rows.map((r) => keyOf(r.relayId, r.entityId)));
    const kept = Object.fromEntries(Object.entries(next).filter(([k]) => known.has(k)));
    cache = undefined;
    store.write(OWNERS_KEY, kept);
    return void (cache = kept);
  }

  return {
    set(steamId, list) {
      if (list.length === 0) return;
      const next = { ...read() };
      for (const d of list) next[keyOf(d.relayId, d.entityId)] = steamId;
      write(next);
    },
    stamp(steamId) {
      const next = { ...read() };
      let dirty = false;
      for (const r of db.select({ relayId: devices.relayId, entityId: devices.entityId }).from(devices).all()) {
        const key = keyOf(r.relayId, r.entityId);
        if (next[key] !== undefined) continue;
        next[key] = steamId;
        dirty = true;
      }
      if (dirty) write(next);
    },
    foreign(relayId, entityId, current) {
      const owner = read()[keyOf(relayId, entityId)];
      return owner !== undefined && current !== undefined && owner !== current;
    },
  };
}
