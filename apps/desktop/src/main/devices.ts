// Geräte des aktiven Servers: Zustand über `getEntityInfo` und Broadcast `entityChanged`, Schalten, Umbenennen, Entfernen.
// Eigene Fassung ohne Chat; Regeln wie `packages/core/src/devices.ts` (Takt, „nicht erreichbar“, Frist beim Schalten).
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { devices as deviceTable } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import { plainLink, type LinkState } from './link.js';
import { createStore } from './settings.js';
import { isThrottled, type ThrottledLink } from './throttle.js';
import type { DeviceKind, DeviceResult, DevicesState, DeviceSummary, StorageSummary } from '../shared/api.js';

/** Höchstens eine Abfrage je Gerät in dieser Zeit (wie der Geräte-Takt des Bots) */
export const DEVICE_MS = 60_000;
/**
 * Frist beim Schalten und beim Nachlesen danach (wie im Bot). Sie zählt ab dem Auftrag, also samt der Wartezeit in
 * der Drossel (`throttle.ts`, Klasse 1: höchstens 3 s): der Nutzer wartet nie länger als diese Frist auf eine Antwort.
 */
export const SWITCH_WAIT_MS = 8_000;
/** Abstand zwischen zwei Abfragen der Geräterunde: kein Block, und andere Anfragen kommen dazwischen */
export const DEVICE_GAP_MS = 400;
export const ALIAS_MAX = 50;
/** Höchstzahl verschiedener Gegenstände je Storage Monitor in der Antwort */
const ITEM_LIMIT = 100;
const POLL_MS = 100;
/** Upkeep unter diesem Wert wird einmal je Unterschreitung gemeldet */
export const UPKEEP_WARN_MS = 24 * 3_600_000;
/** Erst ab diesem Wert gilt die Unterschreitung als beendet (sonst warnt ein Pendeln um 24 h immer wieder) */
export const UPKEEP_CLEAR_MS = 25 * 3_600_000;
/** So lange nach dem Schalten in der App gilt ein gemeldeter Wechsel als „über die App“ */
const INTENT_MS = 20_000;
/** Geräte mit gemeldeter Upkeep-Warnung (`<relayId>:<entityId>`), damit ein Neustart sie nicht wiederholt */
const UPKEEP_KEY = 'desktopUpkeepLow';

/** Was das Ereignisprotokoll von den Geräten erfährt; `name` ist der angezeigte Name */
export type DeviceSignal = { relayId: string; entityId: string; name: string } & (
  | { type: 'switch'; on: boolean; byApp: boolean }
  | { type: 'unreachable' }
  | { type: 'reachable' }
  /** `left`: verbleibender Upkeep in ms, 0 = verfällt */
  | { type: 'upkeep'; left: number }
  /** Smart Alarm ausgelöst (Broadcast) */
  | { type: 'alarm' }
);

type Row = typeof deviceTable.$inferSelect;
type SignalBody = DeviceSignal extends infer S
  ? S extends unknown
    ? Omit<S, 'relayId' | 'entityId' | 'name'>
    : never
  : never;

interface Stand {
  value: boolean;
  storage: StorageSummary;
}

interface Entry {
  stand?: Stand;
  /** Zeitpunkt des Stands (Antwort oder Broadcast) */
  at?: number;
  /** Zeitpunkt der letzten Abfrage; ohne Wert ist die nächste sofort fällig */
  askedAt?: number;
  /** Mindestens eine Abfrage ist beantwortet oder gescheitert */
  tried: boolean;
  unreachable: boolean;
  /** „nicht erreichbar“ wurde gemeldet (nur nach einem bekannten Stand) */
  lost?: boolean;
}

const KINDS: Record<string, DeviceKind> = {
  'Smart Switch': 'switch',
  'Smart Alarm': 'alarm',
  'Storage Monitor': 'storage',
};

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Liest `AppEntityPayload`; gleiche Gegenstände sind zusammengezählt, größte Menge zuerst */
export function parseEntity(payload: unknown): Stand {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const raw = Array.isArray(p.items) ? (p.items as unknown[]) : [];
  const sums = new Map<string, { itemId: number; quantity: number; blueprint: boolean }>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const i = entry as Record<string, unknown>;
    const itemId = Math.trunc(num(i.itemId));
    const blueprint = i.itemIsBlueprint === true;
    const key = `${itemId}:${blueprint}`;
    const sum = sums.get(key) ?? { itemId, quantity: 0, blueprint };
    sum.quantity += Math.max(0, Math.trunc(num(i.quantity)));
    sums.set(key, sum);
  }
  const expiry = num(p.protectionExpiry);
  return {
    value: p.value === true,
    storage: {
      items: [...sums.values()].sort((a, b) => b.quantity - a.quantity || a.itemId - b.itemId).slice(0, ITEM_LIMIT),
      slots: raw.length,
      capacity: Math.max(0, Math.trunc(num(p.capacity))),
      cupboard: p.hasProtection === true || expiry > 0,
      protectionExpiry: expiry > 0 ? expiry * 1000 : 0,
    },
  };
}

/**
 * Rust+ kennt das Gerät nicht mehr: `AppError` `not_found` (siehe `rustplus/relay.ts`: `Relay-Fehler: {"error":"…"}`).
 * Andere Fehler des Servers (z. B. ein Raten-Limit) sagen nichts über das Gerät.
 */
const isGone = (e: unknown) => /Relay-Fehler: .*"not_found"/.test(String(e instanceof Error ? e.message : e));
const isRelayError = (e: unknown) => String(e instanceof Error ? e.message : e).includes('Relay-Fehler');

export interface DesktopDevices {
  /** Geräte des aktiven Servers mit letztem Stand; stößt fällige Abfragen an, ohne auf sie zu warten */
  read(): DevicesState;
  /** Nach jeder neuen Verbindung: alle Geräte sind sofort fällig */
  connected(): void;
  /** Ein Gerät wurde gekoppelt */
  paired(): void;
  /** Broadcast der Verbindung zum aktiven Server (nur `entityChanged`) */
  broadcast(b: Record<string, unknown>): void;
  /** Alarm-Push: Smart Alarm mit diesem Kopplungsnamen wurde ausgelöst */
  alarmed(relayId: string, name: string, at: number): void;
  setSwitch(relayId: string, entityId: string, on: boolean): Promise<DeviceResult>;
  rename(relayId: string, entityId: string, alias: string): DeviceResult;
  remove(relayId: string, entityId: string): DeviceResult;
}

export function createDevices(opts: {
  db: Db;
  servers: ThrottledLink;
  now: () => number;
  log: Log;
  /** Ein Stand hat sich geändert (Oberfläche neu laden) */
  onChange: () => void;
  /**
   * Hat ein anderer Steam-Account als der gekoppelte das Gerät gekoppelt (`deviceowners.ts`)? Solche Geräte fragt
   * und schaltet die App nicht: Rust+ kennt sie für diesen Spieler nicht. Ohne Angabe: keines.
   */
  foreign?: (relayId: string, entityId: string) => boolean;
  /** Wartet zwischen zwei Abfragen der Geräterunde (Tests ersetzen es) */
  sleep?: (ms: number) => Promise<void>;
  /** Meldungen für das Ereignisprotokoll (RCP-0032) */
  onSignal?: (s: DeviceSignal) => void;
  /** Bestätigte Verbindung (siehe `link.ts`); ohne Angabe der Stand des Kerns */
  link?: LinkState;
}): DesktopDevices {
  const { db, servers, now, log, onChange } = opts;
  const link = opts.link ?? plainLink(servers);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref()));
  const store = createStore(db);
  const foreign = (relayId: string, entityId: string) => opts.foreign?.(relayId, entityId) === true;
  /** In der App gewünschter Zustand je Gerät, kurz nach dem Schalten */
  const intents = new Map<string, { on: boolean; at: number }>();
  const entries = new Map<string, Entry>();
  /** Geräte, die gerade geschaltet werden */
  const busy = new Set<string>();
  let relay: string | undefined;
  let connection: number | undefined;
  /** Laufende Abfragerunde; gehört zu genau einer Verbindung */
  let running: { relayId: string; connectionId: number } | undefined;
  let again = false;
  /** Zeitpunkt der letzten Abfrage aus einer Runde (Abstand zwischen zwei Abfragen) */
  let roundAskedAt: number | undefined;

  const keyOf = (relayId: string, entityId: string) => `${relayId}:${entityId}`;
  const where = (relayId: string, entityId: string) =>
    and(eq(deviceTable.relayId, relayId), eq(deviceTable.entityId, entityId));
  const rowsOf = (relayId: string): Row[] =>
    db
      .select()
      .from(deviceTable)
      .where(eq(deviceTable.relayId, relayId))
      .orderBy(asc(sql`rowid`))
      .all();
  const rowOf = (relayId: string, entityId: string) =>
    db.select().from(deviceTable).where(where(relayId, entityId)).get();
  const entryOf = (key: string): Entry => {
    let e = entries.get(key);
    if (!e) entries.set(key, (e = { tried: false, unreachable: false }));
    return e;
  };

  const label = (row: Row) => printable(row.alias ?? row.name, 60) || row.type;
  const signal = (row: Row, s: SignalBody) => {
    try {
      opts.onSignal?.({ relayId: row.relayId, entityId: row.entityId, name: label(row), ...s } as DeviceSignal);
    } catch (e) {
      log('devices', `Ereignis fehlgeschlagen: ${String(e)}`);
    }
  };

  /** Einmal je Unterschreitung: gemerkt in `rust_state`, zurückgesetzt, sobald der Upkeep wieder reicht */
  function checkUpkeep(row: Row, storage: StorageSummary): void {
    if (!storage.cupboard) return;
    const key = keyOf(row.relayId, row.entityId);
    const left = storage.protectionExpiry === 0 ? 0 : Math.max(0, storage.protectionExpiry - now());
    const warned = store.read<string[]>(UPKEEP_KEY, []);
    const was = warned.includes(key);
    if (!was && left < UPKEEP_WARN_MS) {
      store.write(UPKEEP_KEY, [...warned, key]);
      signal(row, { type: 'upkeep', left });
    } else if (was && left >= UPKEEP_CLEAR_MS) {
      store.write(
        UPKEEP_KEY,
        warned.filter((k) => k !== key),
      );
    }
  }

  /** Übernimmt einen neuen Stand und meldet, was sich gegenüber dem vorigen geändert hat */
  function accept(row: Row, entry: Entry, stand: Stand): void {
    const before = entry.stand;
    const wasLost = entry.lost === true;
    Object.assign(entry, { stand, at: now(), unreachable: false, tried: true, lost: false });
    if (wasLost) signal(row, { type: 'reachable' });
    if (row.type === 'Smart Switch' && before && before.value !== stand.value) {
      const key = keyOf(row.relayId, row.entityId);
      const intent = intents.get(key);
      const byApp = intent !== undefined && intent.on === stand.value && now() - intent.at <= INTENT_MS;
      if (byApp) intents.delete(key);
      signal(row, { type: 'switch', on: stand.value, byApp });
    }
    if (row.type === 'Storage Monitor') checkUpkeep(row, stand.storage);
  }

  function markUnreachable(row: Row, entry: Entry): void {
    entry.tried = true;
    if (entry.stand && !entry.unreachable && !entry.lost) {
      entry.lost = true;
      signal(row, { type: 'unreachable' });
    }
    entry.unreachable = true;
  }

  /** Wechsel des Servers verwirft jeden Stand; eine neue Verbindung macht alle Geräte fällig */
  function sync(): { relayId: string; name: string; connectionId: number | undefined } | undefined {
    const active = servers.active();
    if (active?.relayId !== relay) {
      relay = active?.relayId;
      connection = undefined;
      entries.clear();
    }
    const id = link.connected() ? servers.connectionId() : undefined;
    if (id !== undefined && id !== connection) {
      connection = id;
      for (const e of entries.values()) e.askedAt = undefined;
    }
    return active && { ...active, connectionId: id };
  }

  /** Gilt die Antwort noch (gleicher Server, gleiche Verbindung)? */
  const same = (relayId: string, connectionId: number) =>
    servers.active()?.relayId === relayId && link.connected() && servers.connectionId() === connectionId;

  /** Antwort oder Fehler; nach 8 s (Uhr der App) `Error` */
  function withDeadline<T>(promise: Promise<T>): Promise<T> {
    const started = now();
    let poll: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      poll = setInterval(() => {
        if (now() - started >= SWITCH_WAIT_MS) reject(new Error('Zeitüberschreitung'));
      }, POLL_MS);
      poll.unref();
    });
    return Promise.race([promise, deadline]).finally(() => clearInterval(poll));
  }

  /** Was die Oberfläche von einem Gerät sieht, ohne den Zeitpunkt: nur eine Änderung daran wird gemeldet */
  const shownOf = (e: Entry | undefined) =>
    JSON.stringify([e?.stand ?? null, e?.unreachable ?? false, e?.tried ?? false]);

  /**
   * Fragt ein Gerät ab und liefert den neuen Stand. `Relay-Fehler` macht es „nicht erreichbar“,
   * andere Fehler lassen den Stand stehen. `user`: Nachlesen nach dem Schalten (mit Frist und Vorrang).
   * Verwirft die Drossel die Anfrage, liefert es `'deferred'`: das Gerät bleibt fällig.
   */
  async function fetchOne(
    relayId: string,
    connectionId: number,
    entityId: string,
    user = false,
  ): Promise<Stand | 'deferred' | undefined> {
    const key = keyOf(relayId, entityId);
    entryOf(key).askedAt = now();
    let stand: Stand | undefined;
    let gone = false;
    let deferred = false;
    try {
      const request = servers.request({ entityId: Number(entityId), getEntityInfo: {} }, user ? 1 : 3);
      const res = await (user ? withDeadline(request) : request);
      stand = parseEntity((res.entityInfo as { payload?: unknown } | undefined)?.payload);
    } catch (e) {
      if (isGone(e)) gone = true;
      // die Drossel meldet Verworfenes selbst (gesammelt)
      else if (isThrottled(e)) deferred = true;
      else log('devices', `getEntityInfo für ${entityId} fehlgeschlagen: ${String(e)}`);
    }
    // inzwischen anderer Server, neue Verbindung oder Gerät entfernt: Antwort verwerfen
    const row = rowOf(relayId, entityId);
    if (relay !== relayId || !same(relayId, connectionId) || !row) return undefined;
    const entry = entryOf(key);
    if (deferred) {
      // nicht gefragt: beim nächsten Lesen wieder fällig
      if (!user) entry.askedAt = undefined;
      return 'deferred';
    }
    const before = shownOf(entry);
    entry.tried = true;
    if (stand) accept(row, entry, stand);
    else if (gone) markUnreachable(row, entry);
    // nur ein geänderter Stand lädt die Oberfläche neu (nicht jede Abfrage, RCP-0045)
    if (shownOf(entry) !== before) onChange();
    return stand;
  }

  /**
   * Fragt fällige Geräte nacheinander und mit Abstand ab (kein Block); läuft für diese Verbindung schon eine Runde,
   * folgt danach eine weitere. Eine Runde der vorigen Verbindung (wartet noch auf eine Antwort) hält die neue nicht
   * auf. Verwirft die Drossel eine Abfrage, endet die Runde; die übrigen Geräte bleiben fällig.
   */
  function refresh(): void {
    const active = sync();
    if (!active || active.connectionId === undefined) return;
    const { relayId, connectionId } = active;
    if (running?.relayId === relayId && running.connectionId === connectionId) {
      again = true;
      return;
    }
    const t = now();
    const due = rowsOf(relayId).filter((r) => {
      if (foreign(relayId, r.entityId)) return false;
      const asked = entries.get(keyOf(relayId, r.entityId))?.askedAt;
      return asked === undefined || t - asked >= DEVICE_MS;
    });
    if (due.length === 0) return;
    const round = { relayId, connectionId };
    running = round;
    again = false;
    let deferred = false;
    void (async () => {
      for (const row of due) {
        if (!same(relayId, connectionId)) return;
        if (busy.has(keyOf(relayId, row.entityId))) continue;
        // Abstand zur vorigen Abfrage einer Runde, auch über das Ende einer Runde hinweg
        const since = roundAskedAt === undefined ? Infinity : now() - roundAskedAt;
        if (since >= 0 && since < DEVICE_GAP_MS) {
          await sleep(DEVICE_GAP_MS - since);
          if (!same(relayId, connectionId)) return;
        }
        roundAskedAt = now();
        if ((await fetchOne(relayId, connectionId, row.entityId)) === 'deferred') {
          deferred = true;
          return;
        }
      }
    })()
      .catch((e: unknown) => log('devices', `Abfrage fehlgeschlagen: ${String(e)}`))
      .finally(() => {
        if (running !== round) return;
        running = undefined;
        // nach einer verworfenen Abfrage nicht sofort wieder: der nächste Takt (5 s) versucht es
        if (again && !deferred) {
          again = false;
          refresh();
        }
      });
  }

  function summary(row: Row, connected: boolean, connecting: boolean): DeviceSummary {
    const key = keyOf(row.relayId, row.entityId);
    const entry = entries.get(key);
    const kind = KINDS[row.type] ?? 'other';
    const stand = entry?.stand;
    if (foreign(row.relayId, row.entityId)) {
      return {
        entityId: row.entityId,
        name: printable(row.alias ?? row.name, 60) || row.type,
        pairedName: printable(row.name, 60),
        type: printable(row.type, 40),
        kind,
        state: 'unknown',
        on: null,
        at: null,
        lastTriggered: kind === 'alarm' ? row.lastTriggered : null,
        storage: null,
        busy: false,
        foreign: true,
      };
    }
    return {
      entityId: row.entityId,
      name: printable(row.alias ?? row.name, 60) || row.type,
      pairedName: printable(row.name, 60),
      type: printable(row.type, 40),
      kind,
      state: entry?.unreachable
        ? 'unreachable'
        : stand
          ? 'ok'
          : (connected && !entry?.tried) || connecting
            ? 'pending'
            : 'unknown',
      on: stand && kind !== 'storage' ? stand.value : null,
      at: entry?.at ?? null,
      lastTriggered: kind === 'alarm' ? row.lastTriggered : null,
      storage: stand && kind === 'storage' ? stand.storage : null,
      busy: busy.has(key),
    };
  }

  /** Prüft, dass das Gerät zum aktiven Server gehört */
  function target(relayId: string, entityId: string): Row | undefined {
    const active = sync();
    return active?.relayId === relayId ? rowOf(relayId, entityId) : undefined;
  }

  const unknown: DeviceResult = { ok: false, text: 'Gerät unbekannt (anderer Server oder entfernt).' };

  return {
    read() {
      const active = sync();
      const connected = link.connected();
      const reason = link.text();
      const base = { connection: { connected, text: reason } };
      if (!active) return { ...base, server: null, relayId: null, devices: [] };
      refresh();
      const connecting = !connected && /verbindet$/.test(reason);
      return {
        ...base,
        server: active.name,
        relayId: active.relayId,
        devices: rowsOf(active.relayId).map((r) => summary(r, connected, connecting)),
      };
    },
    connected() {
      refresh();
    },
    paired() {
      refresh();
      onChange();
    },
    broadcast(b) {
      const changed = b.entityChanged as { entityId?: unknown; payload?: unknown } | undefined;
      const active = sync();
      if (!changed || !active || changed.entityId === undefined) return;
      const row = rowOf(active.relayId, String(changed.entityId));
      if (!row) return;
      const entry = entryOf(keyOf(row.relayId, row.entityId));
      const stand = parseEntity(changed.payload);
      // Storage Monitor: nur ein vollständiger Inhalt ersetzt den Stand (sonst bliebe ein leerer Behälter stehen)
      if (row.type === 'Storage Monitor' && stand.storage.capacity === 0) return;
      if (row.type === 'Smart Alarm' && stand.value && entry.stand?.value !== true) {
        db.update(deviceTable).set({ lastTriggered: now() }).where(where(row.relayId, row.entityId)).run();
        signal(row, { type: 'alarm' });
      }
      accept(row, entry, stand);
      onChange();
    },
    alarmed(relayId, name, at) {
      const hits = rowsOf(relayId).filter((r) => r.type === 'Smart Alarm' && r.name === name);
      for (const r of hits) {
        db.update(deviceTable).set({ lastTriggered: at }).where(where(relayId, r.entityId)).run();
      }
      if (hits.length > 0) onChange();
    },
    async setSwitch(relayId, entityId, on) {
      const row = target(relayId, entityId);
      if (!row) return unknown;
      if (row.type !== 'Smart Switch') return { ok: false, text: 'Nur Smart Switches lassen sich schalten.' };
      if (foreign(relayId, entityId)) {
        return {
          ok: false,
          text: 'Nicht geschaltet: Das Gerät hat ein anderer Account gekoppelt (im Spiel neu koppeln).',
        };
      }
      const connectionId = link.connected() ? servers.connectionId() : undefined;
      if (connectionId === undefined) return { ok: false, text: `Nicht geschaltet: ${link.text()}` };
      const key = keyOf(relayId, entityId);
      if (busy.has(key)) return { ok: false, text: 'Das Gerät wird gerade geschaltet.' };
      busy.add(key);
      intents.set(key, { on, at: now() });
      onChange();
      try {
        try {
          await withDeadline(servers.request({ entityId: Number(entityId), setEntityValue: { value: on } }, 1));
        } catch (e) {
          const gone = isGone(e);
          if (isThrottled(e)) {
            intents.delete(key);
            return {
              ok: false,
              text:
                e.reason === 'busy'
                  ? 'Nicht geschaltet: zu viele Anfragen an Rust+, bitte kurz warten.'
                  : `Nicht geschaltet: ${e.reason === 'changed' ? 'die Verbindung wurde neu aufgebaut' : 'die App wird beendet'}.`,
            };
          }
          intents.delete(key);
          const current = rowOf(relayId, entityId);
          if (gone && relay === relayId && same(relayId, connectionId) && current) {
            markUnreachable(current, entryOf(key));
          }
          if (!gone) log('devices', `setEntityValue für ${entityId} fehlgeschlagen: ${String(e)}`);
          return {
            ok: false,
            text: gone
              ? 'Nicht geschaltet: Gerät nicht erreichbar (zerstört oder im Spiel entkoppelt?).'
              : isRelayError(e)
                ? 'Nicht geschaltet: Der Server hat die Anfrage abgelehnt.'
                : 'Nicht geschaltet: Der Server antwortet nicht.',
          };
        }
        // den tatsächlichen Zustand nachlesen, nicht den erhofften anzeigen
        const read = await fetchOne(relayId, connectionId, entityId, true);
        const actual = read === 'deferred' ? undefined : read?.value;
        if (actual === undefined) return { ok: true, text: 'Geschaltet; der neue Zustand ist noch nicht bestätigt.' };
        if (actual !== on) {
          return { ok: false, text: `Geschaltet, aber das Gerät meldet weiter „${actual ? 'an' : 'aus'}“.` };
        }
        return { ok: true };
      } finally {
        busy.delete(key);
        onChange();
      }
    },
    rename(relayId, entityId, raw) {
      const row = target(relayId, entityId);
      if (!row) return unknown;
      const alias = printable(raw, ALIAS_MAX + 1);
      if (!alias) return { ok: false, text: 'Name fehlt.' };
      if (alias.length > ALIAS_MAX) return { ok: false, text: `Name zu lang (höchstens ${ALIAS_MAX} Zeichen).` };
      db.update(deviceTable).set({ alias }).where(where(relayId, entityId)).run();
      onChange();
      return { ok: true };
    },
    remove(relayId, entityId) {
      const row = target(relayId, entityId);
      if (!row) return unknown;
      db.delete(deviceTable).where(where(relayId, entityId)).run();
      entries.delete(keyOf(relayId, entityId));
      intents.delete(keyOf(relayId, entityId));
      const warned = store.read<string[]>(UPKEEP_KEY, []);
      if (warned.includes(keyOf(relayId, entityId))) {
        store.write(
          UPKEEP_KEY,
          warned.filter((k) => k !== keyOf(relayId, entityId)),
        );
      }
      log('devices', `Gerät ${entityId} entfernt`);
      onChange();
      return { ok: true };
    },
  };
}
