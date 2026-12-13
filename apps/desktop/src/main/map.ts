// Karte des aktiven Servers: Kartenbild aus `getMap` (je Server und Wipe einmal geladen, im Datenordner gemerkt),
// Monumente, Team aus der Übersicht, Todesorte aus der Session-Statistik, Marker aus `getMapMarkers`, eigene Einträge.
// RCP-0054: dazu die Team-Einträge vom Companion-Server (`sharedmap.ts`, negative IDs) und der Wechsel der
// Sichtbarkeit in beide Richtungen: erst am Ziel anlegen, dann an der Quelle löschen; scheitert das Löschen, wird die
// neue Kopie zurückgenommen und die Quelle bleibt.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '@rust-companion/core/db/index.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import {
  MAP_LAYERS,
  type ActionResult,
  type MapContext,
  type MapDeath,
  type MapImage,
  type MapItemResult,
  type MapLayers,
  type MapPathOptions,
  type MapRustMarker,
  type MapState,
  type Overview,
} from '../shared/api.js';
import { gridLabel, validGeo, type MapGeo } from '../shared/mapgeo.js';
import { isTeamId, type MapItem } from '../shared/mapitems.js';
import { monumentName } from '../shared/monuments.js';
import { plainLink, type LinkState } from './link.js';
import { createMapItems, type ItemScope } from './mapitems.js';
import type { SharedMap } from './sharedmap.js';
import type { Store } from './settings.js';

/** `getMapMarkers` höchstens so oft (wie der Bot) und nur, solange eine Karte offen ist */
export const MARKERS_MS = 15_000;
/** Ein gescheitertes `getMap` wird frühestens nach dieser Zeit wiederholt */
export const MAP_RETRY_MS = 60_000;
/** Mindestabstand für „Neu laden“ von Hand */
export const MAP_RELOAD_MS = 30_000;
const IMAGE_MAX_BYTES = 30_000_000;
const META_MAX_BYTES = 1_000_000;
const SIDE_MAX = 20_000;
const MONUMENTS_MAX = 500;
const MARKERS_MAX = 300;
const LAYERS_KEY = 'desktopMapLayers';

export const DEFAULT_LAYERS: MapLayers = {
  grid: true,
  monuments: true,
  team: true,
  // aus: die Wege werden nur geladen, wenn die Ebene an ist
  paths: false,
  deaths: true,
  markers: true,
  own: true,
  shared: true,
};

/** Arten aus `getMapMarkers`, die die App zeigt; alles andere (auch neue, unbekannte Arten) bleibt weg */
const MARKER_LABELS: Record<string, string> = {
  Explosion: 'Explosion',
  VendingMachine: 'Automat',
  CH47: 'Chinook',
  CargoShip: 'Cargo Ship',
  Crate: 'Kiste',
  GenericRadius: 'Zone',
  PatrolHelicopter: 'Patrol Helicopter',
};

export interface MapMeta {
  relayId: string;
  wipe: string;
  width: number;
  height: number;
  oceanMargin: number;
  mapSize: number;
  /** ms seit Epoche */
  loadedAt: number;
  /** `image/jpeg` oder `image/png` */
  type: string;
  monuments: { token: string; x: number; y: number }[];
  /** Länge und SHA-256 des Bilds: so fällt ein Paar aus neuem Bild und alten Angaben auf */
  bytes: number;
  sha256: string;
}

export interface StoredMap {
  meta: MapMeta;
  bytes: Uint8Array;
}

/** Zwischenspeicher der Kartenbilder: ein Bild je Server */
export interface MapCache {
  load(relayId: string): StoredMap | undefined;
  save(map: StoredMap): void;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object') : [];
const fileKey = (relayId: string) => createHash('sha256').update(relayId).digest('hex').slice(0, 24);

/** Format am Inhalt erkennen: Rust+ liefert JPEG, die Probe-Daten PNG; `undefined`: kein Bild */
export function imageType(bytes: Uint8Array): string | undefined {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  return undefined;
}

/** Kennung des Wipes: neue Karte bei anderem Seed, anderer Größe oder anderem Wipe-Zeitpunkt */
export function wipeKey(info: { seed: number; mapSize: number; wipeAt: number }): string {
  return `${info.seed}:${info.mapSize}:${Math.round(info.wipeAt / 1000)}`;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Monumente aus `getMap` bzw. aus dem Zwischenspeicher: nur brauchbare Einträge, Token druckbar und gekürzt */
function cleanMonuments(raw: unknown): MapMeta['monuments'] {
  return list(raw)
    .slice(0, MONUMENTS_MAX)
    .map((o) => ({ token: printable(String(o.token ?? ''), 60), x: num(o.x), y: num(o.y) }));
}

/** Maße, wie sie die Karte braucht: Zahlen, Bild nicht größer als `SIDE_MAX` */
function cleanGeo(m: Record<string, unknown>, mapSize: number): MapGeo | undefined {
  const geo = { width: num(m.width), height: num(m.height), oceanMargin: num(m.oceanMargin), mapSize };
  return validGeo(geo) && geo.width <= SIDE_MAX && geo.height <= SIDE_MAX ? geo : undefined;
}

/**
 * Liest gemerkte Angaben zu einem Bild und bringt sie in Form (wie `parseMap` die Antwort des Servers);
 * `undefined`, wenn sie nicht zu Server und Bild passen oder unbrauchbar sind.
 */
export function cleanMeta(raw: unknown, relayId: string, bytes: Uint8Array): MapMeta | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const geo = typeof v.mapSize === 'number' ? cleanGeo(v, v.mapSize) : undefined;
  const type = imageType(bytes);
  if (v.relayId !== relayId || !geo || !type || v.type !== type) return undefined;
  if (typeof v.wipe !== 'string' || v.wipe.length === 0 || v.wipe.length > 100) return undefined;
  if (typeof v.loadedAt !== 'number' || !Number.isFinite(v.loadedAt)) return undefined;
  if (v.bytes !== bytes.length || v.sha256 !== sha256(bytes)) return undefined;
  return {
    relayId,
    wipe: v.wipe,
    ...geo,
    loadedAt: v.loadedAt,
    type,
    monuments: cleanMonuments(v.monuments),
    bytes: bytes.length,
    sha256: v.sha256,
  };
}

/** Bild und Angaben als zwei Dateien im Ordner `dir` (Name aus dem Hash der Relay-ID) */
export function fileMapCache(dir: string, log: Log): MapCache {
  return {
    load(relayId) {
      const base = path.join(dir, fileKey(relayId));
      // alles Unlesbare oder Unpassende gilt als „nichts gemerkt“: die Karte wird dann neu geladen
      try {
        if (statSync(`${base}.img`).size > IMAGE_MAX_BYTES || statSync(`${base}.json`).size > META_MAX_BYTES) {
          return undefined;
        }
        const bytes = new Uint8Array(readFileSync(`${base}.img`));
        const meta = cleanMeta(JSON.parse(readFileSync(`${base}.json`, 'utf8')), relayId, bytes);
        return meta && { meta, bytes };
      } catch {
        return undefined;
      }
    },
    save(map) {
      const base = path.join(dir, fileKey(map.meta.relayId));
      try {
        mkdirSync(dir, { recursive: true });
        // erst das Bild, dann die Angaben; jeweils über eine Zwischendatei, damit nie ein halbes Bild gilt
        writeFileSync(`${base}.img.tmp`, map.bytes);
        renameSync(`${base}.img.tmp`, `${base}.img`);
        writeFileSync(`${base}.json.tmp`, JSON.stringify(map.meta));
        renameSync(`${base}.json.tmp`, `${base}.json`);
      } catch (e) {
        log('app', `Kartenbild nicht gespeichert: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}

/** Liest die Antwort auf `getMap`; `undefined` bei unbrauchbaren Daten */
export function parseMap(
  raw: unknown,
  relayId: string,
  wipe: string,
  mapSize: number,
  loadedAt: number,
): StoredMap | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  const bytes = m.jpgImage;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) return undefined;
  const type = imageType(bytes);
  const geo = cleanGeo(m, mapSize);
  if (!type || !geo) return undefined;
  const copy = new Uint8Array(bytes);
  return {
    meta: {
      relayId,
      wipe,
      ...geo,
      loadedAt,
      type,
      monuments: cleanMonuments(m.monuments),
      bytes: copy.length,
      sha256: sha256(copy),
    },
    bytes: copy,
  };
}

export function parseMarkers(raw: unknown): MapRustMarker[] {
  const out: MapRustMarker[] = [];
  for (const m of list((raw as { markers?: unknown } | undefined)?.markers)) {
    const type = String(m.type ?? '');
    const label = Object.hasOwn(MARKER_LABELS, type) ? MARKER_LABELS[type] : undefined;
    // Player-Marker sind das Team (kommt aus `getTeamInfo`); unbekannte Arten zeigt die App nicht
    if (!label) continue;
    const name = printable(String(m.name ?? ''), 60);
    const radius = num(m.radius);
    out.push({
      id: num(m.id),
      type,
      label,
      name: name || null,
      x: num(m.x),
      y: num(m.y),
      radius: type === 'GenericRadius' && radius > 0 ? radius : null,
    });
    if (out.length >= MARKERS_MAX) break;
  }
  return out;
}

export interface DesktopMap {
  /** Stand für die Oberfläche; stößt bei Bedarf `getMap` an (danach `onChange`) und fragt fällige Marker ab */
  read(): Promise<MapState>;
  /** Bytes des Bilds mit dieser Kennung (`MapInfo.id`) */
  image(id: string): MapImage | null;
  /** Holt das Bild des aktiven Servers neu */
  reload(): Promise<ActionResult>;
  /**
   * Eigene Einträge (positive `id`) lokal; Team-Einträge (negative `id`) und der Wechsel der Sichtbarkeit
   * (`input.visibility`) über den Companion-Server (RCP-0054)
   */
  saveItem(ctx: MapContext, id: number | null, input: unknown, expected?: number | null): Promise<MapItemResult>;
  deleteItem(ctx: MapContext, id: number, expected?: number | null): Promise<ActionResult>;
  layers(): MapLayers;
  setLayers(patch: unknown): MapLayers;
}

/** Übernimmt nur bekannte Ebenen mit Wahrheitswert */
export function cleanLayers(raw: unknown): Partial<MapLayers> {
  const out: Partial<MapLayers> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of MAP_LAYERS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

export function createMap(opts: {
  db: Db;
  servers: ServerLink;
  now: () => number;
  log: Log;
  /** Stand der Übersicht (Serverinfo, Team): die einzige Quelle für `getInfo` und `getTeamInfo` */
  overview: () => Promise<Overview>;
  /** Stammt die Serverinfo der Übersicht aus der bestehenden Verbindung? Ohne Angabe: ja */
  infoCurrent?: () => boolean;
  /** SteamID des gekoppelten Accounts */
  self: () => string | undefined;
  store: Store;
  /** Ohne Angabe bleibt das Bild nur im Speicher (Tests) */
  cache?: MapCache;
  onChange: () => void;
  link?: LinkState;
  /**
   * Todesorte und Einstellungen der Wege aus der Session-Statistik (RCP-0035). Ohne Angabe (Tests einzelner
   * Module) zeigt die Karte keine Todesorte.
   */
  stats?: {
    mapDeaths(relayId: string, wipe: string, mapSize: number): MapDeath[];
    pathOptions(): MapPathOptions;
  };
  /** Namen der Basen je verknüpftem Marker (RCP-0043): die Karte zeigt dort ein Kennzeichen. Nie Türcodes. */
  bases?: (relayId: string, wipe: string) => Map<number, string>;
  /** Team-Einträge am Companion-Server (RCP-0054); ohne Angabe gibt es nur eigene Einträge */
  shared?: SharedMap;
  /** Verknüpfung einer Basis von Marker `from` auf `to` umhängen (Wechsel der Sichtbarkeit, RCP-0054) */
  relinkBase?: (relayId: string, wipe: string, from: number, to: number) => void;
}): DesktopMap {
  const { db, servers, now, log, store, cache, onChange } = opts;
  const link = opts.link ?? plainLink(servers);
  const items = createMapItems({ db, now });
  /** Bild des aktiven Servers; Bilder anderer Server bleiben nur auf der Platte */
  let current: StoredMap | undefined;
  /** Server, für den der Zwischenspeicher schon gefragt wurde */
  let cacheAsked: string | undefined;
  /** Wipe des aktiven Servers laut letzter Serverinfo */
  let known: { relayId: string; wipe: string; mapSize: number; connectionId: number } | undefined;
  let loading: { relayId: string; wipe: string; done: Promise<string | undefined> } | undefined;
  /** Letzter Versuch von `getMap` */
  let tried: { relayId: string; wipe: string; at: number; error?: string } | undefined;
  let markers: { relayId: string; list: MapRustMarker[] } | undefined;
  /** Letzte Abfrage der Marker je Server (nicht je Verbindung: ein Neuverbinden fragt nicht öfter) */
  let markersAsked: { relayId: string; at: number } | undefined;
  let markersRunning = false;

  const idOf = (m: MapMeta) => `${fileKey(m.relayId)}.${m.loadedAt}`;
  const layers = (): MapLayers => ({ ...DEFAULT_LAYERS, ...cleanLayers(store.read<unknown>(LAYERS_KEY, {})) });

  /** Holt das Bild; liefert `undefined` bei Erfolg, sonst den Grund */
  function load(relayId: string, wipe: string, mapSize: number): Promise<string | undefined> {
    if (loading?.relayId === relayId && loading.wipe === wipe) return loading.done;
    const entry: NonNullable<typeof tried> = { relayId, wipe, at: now() };
    tried = entry;
    const done = servers
      .request({ getMap: {} })
      .then((res): string | undefined => {
        if (servers.active()?.relayId !== relayId) return 'Server gewechselt';
        const parsed = parseMap(res.map, relayId, wipe, mapSize, now());
        if (!parsed) return 'Kartendaten unvollständig';
        current = parsed;
        cache?.save(parsed);
        log('app', `Kartenbild geladen (${parsed.meta.width} × ${parsed.meta.height}, ${parsed.bytes.length} Byte)`);
        return undefined;
      })
      .catch((e: unknown) => printable(e instanceof Error ? e.message : String(e), 120) || 'Fehler')
      .then((error) => {
        if (error) {
          entry.error = error;
          log('app', `Kartenbild nicht geladen: ${error}`);
        }
        if (loading?.done === done) loading = undefined;
        onChange();
        return error;
      });
    loading = { relayId, wipe, done };
    return done;
  }

  /** Fragt fällige Marker ab, ohne dass jemand darauf wartet; ein neuer Stand meldet sich über `onChange` */
  function refreshMarkers(relayId: string): void {
    if (markersRunning) return;
    if (markersAsked?.relayId === relayId && now() - markersAsked.at < MARKERS_MS) return;
    markersAsked = { relayId, at: now() };
    markersRunning = true;
    servers
      .request({ getMapMarkers: {} })
      .then(
        (res) => {
          if (servers.active()?.relayId !== relayId) return;
          const list = parseMarkers(res.mapMarkers);
          const same = markers?.relayId === relayId && JSON.stringify(markers.list) === JSON.stringify(list);
          markers = { relayId, list };
          if (!same) onChange();
        },
        (e: unknown) => log('app', `Karte: ${String(e)}`),
      )
      .finally(() => (markersRunning = false));
  }

  const scopeOf = (m: MapMeta): ItemScope => ({ relayId: m.relayId, wipe: m.wipe, mapSize: m.mapSize });
  /** Die Karte, die gerade gilt: Bild des aktiven Servers, das zum bekannten Wipe passt */
  function shown(): StoredMap | undefined {
    const relayId = servers.active()?.relayId;
    if (!current || current.meta.relayId !== relayId) return undefined;
    if (known?.relayId === relayId && known.wipe !== current.meta.wipe) return undefined;
    return current;
  }
  function scopeFor(ctx: MapContext): ItemScope | undefined {
    const map = shown();
    return map && map.meta.relayId === ctx.relayId && map.meta.wipe === ctx.wipe ? scopeOf(map.meta) : undefined;
  }
  const CHANGED = { ok: false as const, text: 'Die Karte hat gewechselt. Bitte noch einmal versuchen.' };
  const NO_TEAM = { ok: false as const, text: 'Team-Einträge gibt es nur per Steam am Companion-Server angemeldet.' };
  const visibilityOf = (input: unknown) =>
    input && typeof input === 'object' && (input as { visibility?: unknown }).visibility === 'team' ? 'team' : 'own';

  /** „nur ich“ → „Team“: am Server anlegen, dann lokal löschen (scheitert das Anlegen, bleibt alles lokal) */
  async function toTeam(
    scope: ItemScope,
    id: number,
    input: unknown,
    expected?: number | null,
  ): Promise<MapItemResult> {
    const shared = opts.shared!;
    const old = items.list(scope).find((i) => i.id === id);
    if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
    if (expected !== undefined && expected !== null && expected !== old.updatedAt) {
      return {
        ok: false,
        stale: true,
        text: 'Der Eintrag wurde inzwischen geändert. Das Formular zeigt den neuen Stand.',
      };
    }
    const check = items.check(scope, id, input);
    if (!check.ok) return check;
    const made = await shared.create(scope.relayId, scope.wipe, scope.mapSize, check.item);
    if (!made.ok) return made;
    const gone = items.remove(scope, id);
    if (!gone.ok) {
      // lokal inzwischen gelöscht: am Server bleibt der neue Eintrag (er ist jetzt der einzige)
      log('app', 'Karte: lokaler Eintrag beim Wechsel ins Team schon gelöscht');
    }
    opts.relinkBase?.(scope.relayId, scope.wipe, id, made.item.id);
    onChange();
    return made;
  }

  /** „Team“ → „nur ich“ (nur eigene): lokal anlegen, dann am Server löschen; scheitert das, lokal zurücknehmen */
  async function toOwn(scope: ItemScope, id: number, input: unknown, expected?: number | null): Promise<MapItemResult> {
    const shared = opts.shared!;
    const old = shared.item(scope.relayId, scope.wipe, scope.mapSize, -id);
    if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
    if (old.team?.owner !== null) {
      return { ok: false, text: 'Nur eigene Team-Einträge lassen sich auf „nur ich“ stellen.' };
    }
    if (old.team.readOnly) return { ok: false, text: old.team.readOnly };
    const kind = input && typeof input === 'object' ? (input as { kind?: unknown }).kind : undefined;
    if (kind !== old.kind) return { ok: false, text: 'Ungültige Eingabe.' };
    const made = items.save(scope, null, { ...(input as object), visibility: 'own' });
    if (!made.ok) return made;
    const gone = await shared.remove(scope.relayId, scope.wipe, -id, expected ?? old.updatedAt);
    if (!gone.ok) {
      // Nacharbeit RCP-0055: nach einem Netzfehler ist offen, ob der Server gelöscht hat. Erst nachsehen: noch da →
      // lokale Kopie zurücknehmen; weg → sie bleibt; nicht feststellbar → sie bleibt auch (doppelt ist besser als weg)
      const there = gone.ambiguous ? await shared.check(scope.relayId, scope.wipe, -id) : 'present';
      if (there === 'absent') {
        opts.relinkBase?.(scope.relayId, scope.wipe, id, made.item.id);
        onChange();
        return made;
      }
      if (there === 'unknown') {
        onChange();
        return {
          ok: false,
          text: 'Der Companion-Server war nicht erreichbar. Die lokale Kopie bleibt; ob der Team-Eintrag noch besteht, zeigt der nächste Abruf (dann ggf. einen der beiden löschen).',
        };
      }
      items.remove(scope, made.item.id);
      onChange();
      return { ...gone, ...(gone.text.includes('inzwischen geändert') ? { stale: true as const } : {}) };
    }
    opts.relinkBase?.(scope.relayId, scope.wipe, id, made.item.id);
    onChange();
    return made;
  }

  return {
    layers,
    setLayers(patch) {
      const next = { ...layers(), ...cleanLayers(patch) };
      store.write(LAYERS_KEY, next);
      onChange();
      return next;
    },
    image(id) {
      const map = shown();
      return map && idOf(map.meta) === id ? { bytes: map.bytes, type: map.meta.type } : null;
    },
    async saveItem(ctx, id, input, expected) {
      const scope = scopeFor(ctx);
      if (!scope) return CHANGED;
      const team = visibilityOf(input) === 'team';
      const shared = opts.shared;
      if (id !== null && isTeamId(id)) {
        if (!shared?.available()) return NO_TEAM;
        if (!team) return toOwn(scope, id, input, expected);
        return shared.update(scope.relayId, scope.wipe, scope.mapSize, -id, input as never, expected ?? null);
      }
      if (team) {
        if (!shared?.available()) return NO_TEAM;
        if (id === null) return shared.create(scope.relayId, scope.wipe, scope.mapSize, input as never);
        return toTeam(scope, id, input, expected);
      }
      const res = items.save(scope, id, input, expected);
      if (res.ok) onChange();
      return res;
    },
    async deleteItem(ctx, id, expected) {
      const scope = scopeFor(ctx);
      if (!scope) return CHANGED;
      if (isTeamId(id)) {
        if (!opts.shared?.available()) return NO_TEAM;
        return opts.shared.remove(scope.relayId, scope.wipe, -id, expected ?? null);
      }
      const res = items.remove(scope, id);
      if (res.ok) onChange();
      return res;
    },
    async reload() {
      const active = servers.active();
      if (!active) return { ok: false, text: 'Kein aktiver Server.' };
      if (!link.connected()) return { ok: false, text: `Keine Verbindung: ${link.text()}` };
      // nur mit der Serverinfo dieser Verbindung: sonst läge ein neues Bild unter der Kennung des alten Wipes
      if (known?.relayId !== active.relayId || known.connectionId !== servers.connectionId()) {
        return { ok: false, text: 'Die Serverinfo fehlt noch.' };
      }
      if (loading) return { ok: false, text: 'Die Karte wird gerade geladen.' };
      if (tried?.relayId === active.relayId && now() - tried.at < MAP_RELOAD_MS) {
        return { ok: false, text: 'Die Karte wurde gerade erst geladen.' };
      }
      const error = await load(known.relayId, known.wipe, known.mapSize);
      return error ? { ok: false, text: `Karte nicht geladen: ${error}` } : { ok: true };
    },
    async read() {
      const before = servers.active()?.relayId;
      const ov = await opts.overview();
      const active = servers.active();
      const connection = ov.connection;
      const base = {
        server: active?.name ?? null,
        relayId: active?.relayId ?? null,
        connection,
        self: opts.self() ?? null,
        layers: layers(),
        paths: opts.stats?.pathOptions() ?? { hours: 0, hidden: [] },
        team: [],
        deaths: [],
        markers: [],
        items: [],
        shared: null,
        map: null,
      } satisfies Partial<MapState>;
      if (!active) {
        current = known = markers = cacheAsked = undefined;
        return { ...base, status: 'none', text: 'Kein aktiver Server.' };
      }
      const relayId = active.relayId;
      if (current && current.meta.relayId !== relayId) current = undefined;
      const connectionId = servers.connectionId();
      // die Wipe-Kennung gilt nur mit der Serverinfo der bestehenden Verbindung (nach einem Wipe verbindet der Server neu)
      if (known && (known.relayId !== relayId || (connection.connected && known.connectionId !== connectionId))) {
        known = undefined;
      }
      if (markers && markers.relayId !== relayId) markers = undefined;
      // Serverwechsel während des Lesens: die Serverinfo gehört womöglich noch zum alten Server
      if (before !== relayId) return { ...base, status: 'loading', text: 'Karte wird geladen …' };
      if (
        connection.connected &&
        connectionId !== undefined &&
        ov.info &&
        ov.info.mapSize > 0 &&
        (opts.infoCurrent?.() ?? true)
      ) {
        known = { relayId, wipe: wipeKey(ov.info), mapSize: ov.info.mapSize, connectionId };
      }
      if (!current && cacheAsked !== relayId) {
        cacheAsked = relayId;
        // ein unlesbarer Zwischenspeicher gilt als leer (die Karte wird dann neu geladen)
        try {
          current = cache?.load(relayId);
        } catch (e) {
          log('app', `Zwischenspeicher der Karte nicht lesbar: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // neuer Wipe: Bild und Einträge des alten gelten nicht mehr
      if (current && known && current.meta.wipe !== known.wipe) current = undefined;
      if (!current) {
        if (!connection.connected) {
          return { ...base, status: 'none', text: `Keine Karte: ${connection.text}` };
        }
        if (!known) return { ...base, status: 'loading', text: 'Karte wird geladen …' };
        const failed = tried?.relayId === relayId && tried.wipe === known.wipe ? tried : undefined;
        if (!loading && (!failed || now() - failed.at >= MAP_RETRY_MS)) void load(relayId, known.wipe, known.mapSize);
        if (!loading && failed?.error) {
          return { ...base, status: 'error', text: `Karte nicht geladen: ${failed.error}` };
        }
        return { ...base, status: 'loading', text: 'Karte wird geladen …' };
      }
      const meta = current.meta;
      const live = connection.connected && connectionId !== undefined;
      if (live) refreshMarkers(relayId);
      const baseNames = opts.bases?.(relayId, meta.wipe);
      // Team-Einträge (RCP-0054): der Abruf läuft nur, solange eine Oberfläche die Karte liest (wie die Marker)
      const team = opts.shared?.read(relayId, meta.wipe, meta.mapSize);
      const withBase = (i: MapItem): MapItem => {
        const name = i.kind === 'marker' ? baseNames?.get(i.id) : undefined;
        return name === undefined ? i : { ...i, base: name };
      };
      return {
        ...base,
        status: 'ok',
        text: '',
        map: {
          id: idOf(meta),
          wipe: meta.wipe,
          width: meta.width,
          height: meta.height,
          oceanMargin: meta.oceanMargin,
          mapSize: meta.mapSize,
          loadedAt: meta.loadedAt,
          current: known?.relayId === relayId,
          monuments: meta.monuments.map((m) => ({ ...monumentName(m.token), x: m.x, y: m.y })),
        },
        team: live
          ? (ov.team ?? []).flatMap((m) =>
              m.x === null || m.y === null
                ? []
                : [
                    {
                      steamId: m.steamId,
                      name: m.name,
                      online: m.online,
                      alive: m.alive,
                      leader: m.leader,
                      x: m.x,
                      y: m.y,
                      grid: gridLabel(m.x, m.y, meta.mapSize) ?? null,
                    },
                  ],
            )
          : [],
        markers: live && markers?.relayId === relayId ? markers.list : [],
        deaths: opts.stats?.mapDeaths(relayId, meta.wipe, meta.mapSize) ?? [],
        items: [...items.list(scopeOf(meta)), ...(team?.items ?? [])].map(withBase),
        shared: team?.state ?? null,
      };
    },
  };
}
