// Basen mit Notizen und Türcodes (RCP-0043): dauerhaft in den Tabellen `bases` und `base_codes` des Kerns,
// je Server und Wipe.
//
// Türcodes sind Geheimnisse. Darum gilt in dieser Datei:
// - Den Wert eines Codes liest allein `secretOf`; es wird nur von `reveal` (ein Code an die Oberfläche, auf
//   ausdrückliche Anforderung) und `copy` (Zwischenablage, über den Hauptprozess) aufgerufen.
// - Das Modul kennt weder Benachrichtigungen noch das Protokoll der Ereignisse, und seine Log-Zeilen und
//   Meldungen enthalten nie Werte aus der Datenbank oder aus Eingaben (nur feste Texte und die Art eines Fehlers).
// - Gelöschte und ersetzte Werte nullt SQLite (`secure_delete`), danach wird das WAL geleert.
// RCP-0055: Eine eigene geteilte Basis behält hier eine Zeile als Anker (`remote_id`): Name, Geräte, Kameras und ihre
// privaten Codes; Notiz und Marker stehen dann am Companion-Server. Anker zählen nicht zu den lokalen Basen. Geteilte
// Codes kennt dieses Modul nicht: `handOver` gibt einen privaten Code einmal an eine Funktion weiter, die ihn am Server
// anlegt, und löscht ihn danach hier; `copyFrom` kopiert einen Code, den der Server eben geliefert hat.
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { baseCodes, bases, devices as deviceTable } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ActionResult } from '../shared/api.js';
import {
  BASE_CAMERAS_MAX,
  BASE_DEVICES_MAX,
  BASE_NAME_MAX,
  BASE_NOTE_MAX,
  BASES_MAX,
  CLIPBOARD_MS,
  CODE_LABEL_MAX,
  CODE_MAX,
  CODE_MIN,
  CODES_MAX,
  type BaseCameraRef,
  type BaseCodeLabel,
  type BaseCodeSecret,
  type BaseContext,
  type BaseDeviceRef,
  type BaseInput,
  type BaseMarkerRef,
  type BaseResult,
  type BasesState,
  type BaseSummary,
} from '../shared/bases.js';
import { cleanText } from '../shared/mapitems.js';
import { isCameraId } from './cameras.js';
import { createMapItems } from './mapitems.js';
import { secureDelete, type Store } from './settings.js';

type BaseRow = typeof bases.$inferSelect;

/** Zwischenablage des Systems, soweit das Modul sie braucht */
export interface ClipboardPort {
  read(): Promise<string>;
  write(text: string): Promise<void>;
  clear(): void | Promise<void>;
}

export interface DesktopBases {
  /** Stand der Ansicht: Basen des aktiven Servers und des laufenden Wipes, ohne Werte von Türcodes */
  state(): BasesState;
  /** Legt an (`id` = `null`) oder ändert; `input` kommt ungeprüft von der Oberfläche */
  save(ctx: BaseContext, id: number | null, input: unknown): BaseResult;
  /** Löscht die Basis samt ihrer Türcodes */
  remove(ctx: BaseContext, id: number): ActionResult;
  /** Legt einen Türcode an (`codeId` = `null`) oder ändert ihn; der Wert geht nur hinein */
  saveCode(ctx: BaseContext, baseId: number, codeId: number | null, input: unknown): ActionResult;
  removeCode(ctx: BaseContext, baseId: number, codeId: number): ActionResult;
  /** „Code zeigen“: der Wert genau eines Türcodes */
  reveal(ctx: BaseContext, baseId: number, codeId: number): BaseCodeSecret;
  /** Kopiert den Code in die Zwischenablage; `tick()` leert sie später, wenn sie ihn dann noch enthält */
  copy(ctx: BaseContext, baseId: number, codeId: number): Promise<ActionResult>;
  /** Übernimmt Name und Notiz der Basen des letzten Wipes; deren Türcodes werden gelöscht, nicht übernommen */
  adopt(ctx: BaseContext): ActionResult;
  /** Löscht die Basen früherer Wipes dieses Servers samt Türcodes */
  dropPrevious(ctx: BaseContext): ActionResult;
  // --- RCP-0055: Anker eigener geteilter Basen ---
  /** Anker dieses Servers und Wipes, mit Geräten, Kameras und den Bezeichnungen ihrer privaten Codes */
  anchors(relayId: string, wipe: string): (BaseSummary & { remoteId: number; remoteKey: string | null })[];
  /**
   * Macht die lokale Basis `id` zum Anker der geteilten Basis `remoteId`: Notiz und Marker werden hier gelöscht, Name,
   * Geräte, Kameras und Codes bleiben. Liefert, was vorher war (für die Rücknahme mit `unanchor`).
   */
  anchor(
    ctx: BaseContext,
    id: number,
    remoteId: number,
    remoteKey: string,
  ): { ok: true; before: { name: string; note: string; markerId: number | null } } | { ok: false; text: string };
  /** Legt einen Anker ohne lokale Basis an (eigene geteilte Basis von einem anderen Gerät) */
  newAnchor(ctx: BaseContext, remoteId: number, name: string, remoteKey: string): BaseResult;
  /** Ordnet einen Anker ohne Zugang (Altzeile) diesem Zugang zu (Nacharbeit RCP-0055) */
  claimAnchor(ctx: BaseContext, id: number, remoteKey: string): ActionResult;
  /**
   * Wipe des aktiven Servers, wenn er aus der bestehenden Verbindung bestätigt ist (`known` `live`); nur so eine
   * Kennung darf als Meldung an den Companion-Server gehen (Nacharbeit RCP-0055)
   */
  liveWipe(relayId: string): string | undefined;
  /** Macht einen Anker wieder zur privaten Basis mit diesen Feldern */
  unanchor(ctx: BaseContext, id: number, fields: { name: string; note: string; markerId: number | null }): ActionResult;
  /** Name, Geräte und Kameras eines Ankers (die Eingabe kommt ungeprüft) */
  saveAnchor(ctx: BaseContext, id: number, input: unknown): ActionResult;
  /** Löscht einen Anker samt seinen privaten Codes */
  dropAnchor(ctx: BaseContext, id: number): ActionResult;
  /**
   * Macht alle Anker (aller Server) dieses Zugangs und ohne Zugang wieder zu privaten Basen ohne Notiz; liefert ihre
   * Zahl
   */
  unanchorAll(remoteKey: string): number;
  /** Legt einen privaten Code an und liefert seine ID (Wechsel „geteilt“ → „privat“) */
  insertCode(ctx: BaseContext, baseId: number, input: unknown): BaseResult;
  /**
   * Gibt den Wert eines privaten Codes genau einmal an `send` (legt ihn am Companion-Server an) und löscht ihn hier
   * erst, wenn `send` gelungen ist
   */
  handOver(
    ctx: BaseContext,
    baseId: number,
    codeId: number,
    send: (label: string, code: string) => Promise<ActionResult>,
  ): Promise<ActionResult>;
  /** Kopiert einen Code, den `load` liefert (geteilter Code vom Companion-Server); Frist und Leeren wie `copy` */
  copyFrom(load: () => Promise<BaseCodeSecret>): Promise<ActionResult>;
  /** Namen der Basen je verknüpftem Marker (Kennzeichen auf der Karte) */
  markerNames(relayId: string, wipe: string): Map<number, string>;
  /**
   * Hängt die Verknüpfung von Marker `from` auf `to` um (Wechsel der Sichtbarkeit, RCP-0054: lokale IDs positiv,
   * Team-Einträge negativ). Die Basis selbst bleibt lokal; was geteilte Basen sind, regelt RCP-0055.
   */
  relinkMarker(relayId: string, wipe: string, from: number, to: number): void;
  /**
   * Löscht alle Türcodes aller Server (Kopplung entfernt oder ein anderer Account gekoppelt); Basen mit Name und
   * Notiz bleiben
   */
  forgetCodes(): void;
  /** Leert die Zwischenablage, wenn die Frist um ist; der Hauptprozess ruft es alle paar Sekunden */
  tick(): Promise<void>;
  /** Beim Beenden: ein noch nicht geleerter Code verschwindet sofort aus der Zwischenablage */
  stop(): Promise<void>;
}

const WIPE_KEY = 'desktopBasesWipe';
/**
 * Ein anderer Wipe als der gemerkte gilt erst (und erst dann verfallen Türcodes), wenn zwei aufeinanderfolgende
 * Serverinfos, deren Anfragen mindestens so weit auseinanderliegen, dieselbe neue Kennung melden (RCP-0045).
 */
export const WIPE_CONFIRM_MS = 60_000;

/** Wipe aus einer Serverinfo, wie ihn der Verfall der Türcodes braucht */
export interface LiveWipe {
  key: string;
  mapSize: number;
  /** Die Serverinfo nennt Seed, Wipe-Zeitpunkt und Kartengröße (alle größer 0); sonst taugt sie nicht für den Verfall */
  complete: boolean;
  /** Zeitpunkt der Anfrage, auf die diese Serverinfo die Antwort ist */
  askedAt: number;
}
const BAD = { ok: false as const, text: 'Ungültige Eingabe.' };
const CHANGED = { ok: false as const, text: 'Server oder Wipe haben gewechselt. Bitte noch einmal versuchen.' };
const GONE = { ok: false as const, text: 'Die Basis gibt es nicht mehr.' };
const CODE_GONE = { ok: false as const, text: 'Den Code gibt es nicht mehr.' };
const PENDING = { ok: false as const, text: 'Die Serverinfo fehlt noch. Bitte gleich noch einmal versuchen.' };
const FAILED = { ok: false as const, text: 'Das hat nicht geklappt (Datenbankfehler).' };
/** So lange nach dem Kopieren wird die Zwischenablage auch ungeprüft geleert, wenn sie sich nicht lesen lässt */
export const CLIPBOARD_BLIND_MS = 60_000;
const isEntityId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);
/** Nur die Art eines Fehlers fürs Log: nie eine Meldung, die Werte enthalten könnte */
const kind = (e: unknown): string => (e instanceof Error ? e.name : 'Fehler');
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

interface Scope {
  relayId: string;
  wipe: string;
  mapSize: number;
}

export function createBases(opts: {
  db: Db;
  store: Store;
  now: () => number;
  log: Log;
  active: () => { relayId: string; name: string } | undefined;
  /** Wipe des Servers aus der bestehenden Verbindung; ohne Verbindung `undefined` (dann gilt der zuletzt bekannte) */
  wipe: (relayId: string) => LiveWipe | undefined;
  /** Steht die bestätigte Verbindung zum aktiven Server? Ohne Angabe: nein (der gemerkte Wipe gilt dann als letzter Stand) */
  connected?: () => boolean;
  /** Eingetragene Kameras des Servers (nur Kennung und Name) */
  cameras?: (relayId: string) => { id: string; name: string }[];
  /** Ohne Angabe lässt sich nichts kopieren */
  clipboard?: ClipboardPort;
  /** Team-Marker der Karte (RCP-0054, negative IDs) aus der lokalen Kopie; ohne Angabe nur eigene */
  sharedMarkers?: (relayId: string, wipe: string, mapSize: number) => BaseMarkerRef[];
  onChange: () => void;
}): DesktopBases {
  const { db, store, now, log, onChange } = opts;
  const mapItems = createMapItems({ db, now });
  /** Kopierter Code: nur sein Hash, um die Zwischenablage später damit zu vergleichen */
  let copied: { hash: string; at: number; until: number } | undefined;
  let stopped = false;
  /** Das WAL ließ sich nicht leeren (eine andere Verbindung liest gerade): `tick()` versucht es wieder */
  let scrubPending = false;
  /** Vom Server gemeldeter anderer Wipe, der noch auf seine zweite Meldung wartet */
  let candidate: { relayId: string; key: string; askedAt: number } | undefined;
  /** Die unvollständige Serverinfo steht schon im Log */
  let incompleteLogged = false;

  // gelöschte und überschriebene Werte nullt SQLite (`secure_delete`): `secureDelete` setzt es für die ganze App
  // einmal beim Öffnen der Datenbank (RCP-0045) und hier noch einmal, falls das Modul allein läuft (Tests)
  secureDelete(db, log);
  /**
   * Leert das WAL: dort stünden sonst ältere Fassungen der Seiten mit gelöschten Codes. Ohne Wartezeit: Hält eine
   * andere Verbindung das WAL fest, stünde der Hauptprozess sonst bis zum `busy_timeout` der Verbindung (5 s).
   * Dann bleibt es bei einem Vermerk, und `tick()` versucht es wieder.
   */
  function scrub(): void {
    const client = db.$client;
    let wait: unknown;
    let busy = false;
    try {
      wait = client.pragma('busy_timeout', { simple: true });
      client.pragma('busy_timeout = 0');
      const rows = client.pragma('wal_checkpoint(TRUNCATE)') as { busy?: number }[];
      busy = rows[0]?.busy === 1;
    } catch (e) {
      busy = true;
      if (!scrubPending) log('app', `Basen: WAL nicht geleert (${kind(e)})`);
    } finally {
      try {
        client.pragma(`busy_timeout = ${typeof wait === 'number' && wait >= 0 ? Math.floor(wait) : 5000}`);
      } catch (e) {
        log('app', `Basen: busy_timeout nicht zurückgesetzt (${kind(e)})`);
      }
    }
    if (busy && !scrubPending) log('app', 'Basen: WAL belegt, das Leeren wird wiederholt');
    scrubPending = busy;
  }

  type Known = Record<string, { key: string; mapSize: number }>;
  let knownCache: Known | undefined;
  /** Zuletzt bestätigter Wipe je Server (`rust_state`) */
  function known(): Known {
    if (knownCache) return knownCache;
    const raw = store.read<unknown>(WIPE_KEY, {});
    const out: Known = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [relayId, v] of Object.entries(raw as Record<string, { key?: unknown; mapSize?: unknown }>)) {
        if (v && typeof v.key === 'string' && typeof v.mapSize === 'number') {
          out[relayId] = { key: v.key, mapSize: v.mapSize };
        }
      }
    }
    return (knownCache = out);
  }
  /** Löscht die Türcodes aller Wipes dieses Servers außer `keep`; liefert, ob es welche gab */
  function purgeOlder(relayId: string, keep: string): boolean {
    const done = db.transaction((tx) => {
      const old = tx
        .select({ id: bases.id })
        .from(bases)
        .where(and(eq(bases.relayId, relayId), ne(bases.wipe, keep)))
        .all()
        .map((b) => b.id);
      if (old.length === 0) return 0;
      return tx.delete(baseCodes).where(inArray(baseCodes.baseId, old)).returning({ id: baseCodes.id }).all().length;
    });
    if (done > 0) scrub();
    return done > 0;
  }
  /**
   * Gibt es Türcodes dieses Servers in einem anderen Wipe als `keep`? Nur dann kann ein Wechsel etwas kosten. Dazu
   * zählen Anker eigener geteilter Basen (Nacharbeit RCP-0055): ihre geteilten Codes löscht der Companion-Server nach
   * einem bestätigten Wipe.
   */
  function hasOlderCodes(relayId: string, keep: string): boolean {
    const anchored = db
      .select({ id: bases.id })
      .from(bases)
      .where(and(eq(bases.relayId, relayId), ne(bases.wipe, keep), isNotNull(bases.remoteId)))
      .limit(1)
      .get();
    if (anchored) return true;
    return (
      db
        .select({ id: baseCodes.id })
        .from(baseCodes)
        .innerJoin(bases, eq(bases.id, baseCodes.baseId))
        .where(and(eq(bases.relayId, relayId), ne(bases.wipe, keep)))
        .limit(1)
        .get() !== undefined
    );
  }
  type Synced = {
    relayId: string;
    name: string;
    live: { key: string; mapSize: number } | undefined;
    /** Die Serverinfo ist da, taugt aber (noch) nicht: unvollständig oder ein noch nicht bestätigter anderer Wipe */
    unsure: boolean;
  };
  /**
   * Schreibt den Wipe fort, den die bestehende Verbindung meldet (nur dann liefert `opts.wipe` etwas; nie auf
   * Verdacht). Ist es ein anderer als der gemerkte, verfallen die Türcodes aller anderen Wipes dieses Servers:
   * Sie sind nach dem Wipe wertlos und nur noch ein Risiko. Weil das Löschen endgültig ist, genügt dafür keine
   * einzelne Serverinfo: Sie muss vollständig sein, und erst die zweite Meldung derselben neuen Kennung (Anfragen
   * mindestens `WIPE_CONFIRM_MS` auseinander) gilt. Bis dahin bleibt der gemerkte Wipe samt Codes stehen, und es
   * wird nichts geschrieben (`pending`). Gemerkt wird erst nach dem Löschen; scheitert es, versucht es der nächste
   * Aufruf wieder.
   */
  function sync(): Synced | undefined {
    const active = opts.active();
    if (!active) return undefined;
    const found = opts.wipe(active.relayId);
    if (!found) return { ...active, live: undefined, unsure: false };
    if (!found.complete) {
      // eine unvollständige Antwort unterbricht die Folge: die Bestätigung beginnt von vorn
      if (candidate?.relayId === active.relayId) candidate = undefined;
      if (!incompleteLogged) log('app', 'Basen: Serverinfo unvollständig, Wipe nicht übernommen');
      incompleteLogged = true;
      return { ...active, live: undefined, unsure: true };
    }
    incompleteLogged = false;
    const live = { key: found.key, mapSize: found.mapSize };
    const old = known()[active.relayId];
    if (old?.key === live.key && old.mapSize === live.mapSize) {
      // der gemerkte Wipe ist wieder da: ein Ausreißer dazwischen zählt nicht
      if (candidate?.relayId === active.relayId) candidate = undefined;
      return { ...active, live, unsure: false };
    }
    try {
      // nur wenn Codes auf dem Spiel stehen, muss sich der Wechsel bestätigen
      if (old?.key !== live.key && hasOlderCodes(active.relayId, live.key)) {
        if (candidate?.relayId !== active.relayId || candidate.key !== live.key) {
          candidate = { relayId: active.relayId, key: live.key, askedAt: found.askedAt };
          log('app', 'Basen: Server meldet einen anderen Wipe, Türcodes bleiben bis zur Bestätigung');
          return { ...active, live: undefined, unsure: true };
        }
        if (found.askedAt - candidate.askedAt < WIPE_CONFIRM_MS) return { ...active, live: undefined, unsure: true };
      }
      candidate = undefined;
      const purged = old?.key !== live.key && purgeOlder(active.relayId, live.key);
      knownCache = { ...known(), [active.relayId]: live };
      store.write(WIPE_KEY, knownCache);
      if (purged) {
        log('app', 'Basen: neuer Wipe bestätigt, Türcodes früherer Wipes gelöscht');
        onChange();
      }
    } catch (e) {
      knownCache = undefined;
      log('app', `Basen: Wipe nicht fortgeschrieben (${kind(e)})`);
    }
    return { ...active, live, unsure: false };
  }
  /**
   * Server und Wipe, die gerade gelten. `live`: aus der bestehenden Verbindung. `last`: ohne Verbindung der zuletzt
   * bestätigte. `pending`: verbunden, aber die Serverinfo dieser Verbindung fehlt noch, ist unvollständig oder meldet
   * einen noch nicht bestätigten anderen Wipe; dann wird nichts geschrieben und kein Code herausgegeben, denn der
   * gemerkte Wipe könnte überholt sein.
   */
  function current(): (Scope & { name: string; known: 'live' | 'last' | 'pending' }) | undefined {
    const at = sync();
    if (!at) return undefined;
    const wipe = at.live ?? known()[at.relayId];
    if (!wipe) return undefined;
    const mode = at.live ? 'live' : at.unsure || opts.connected?.() ? 'pending' : 'last';
    return { relayId: at.relayId, name: at.name, wipe: wipe.key, mapSize: wipe.mapSize, known: mode };
  }
  /** Die Anfrage gilt nur, solange Server und Wipe dieselben sind wie beim Lesen, und nicht vor der Serverinfo */
  function scoped(ctx: BaseContext): { s: Scope } | { no: { ok: false; text: string } } {
    const scope = current();
    if (!scope || scope.relayId !== ctx.relayId || scope.wipe !== ctx.wipe) return { no: CHANGED };
    return scope.known === 'pending' ? { no: PENDING } : { s: scope };
  }
  const within = (s: Scope) => and(eq(bases.relayId, s.relayId), eq(bases.wipe, s.wipe));
  /** Lokale (private) Basen; Anker eigener geteilter Basen (RCP-0055) zählen nicht dazu */
  const rowsOf = (s: Scope): BaseRow[] =>
    db
      .select()
      .from(bases)
      .where(and(within(s), isNull(bases.remoteId)))
      .orderBy(asc(bases.id))
      .all();
  const rowOf = (s: Scope, id: number): BaseRow | undefined =>
    db
      .select()
      .from(bases)
      .where(and(within(s), eq(bases.id, id)))
      .get();

  function markersOf(s: Scope): BaseMarkerRef[] {
    const own = mapItems
      .list(s)
      .filter((i) => i.kind === 'marker')
      .map((i) => ({ id: i.id, name: i.name, grid: i.grid, x: i.x, y: i.y }));
    return [...own, ...(opts.sharedMarkers?.(s.relayId, s.wipe, s.mapSize) ?? [])];
  }
  function devicesOf(relayId: string): BaseDeviceRef[] {
    return db
      .select({
        entityId: deviceTable.entityId,
        name: deviceTable.name,
        alias: deviceTable.alias,
        type: deviceTable.type,
      })
      .from(deviceTable)
      .where(eq(deviceTable.relayId, relayId))
      .orderBy(sql`rowid`)
      .all()
      .map((d) => ({
        entityId: d.entityId,
        name: printable(d.alias ?? d.name, 60) || printable(d.type, 40),
        type: printable(d.type, 40),
      }));
  }
  function camerasOf(relayId: string): BaseCameraRef[] {
    return (opts.cameras?.(relayId) ?? []).map((c) => ({ id: c.id, name: printable(c.name, 60) || c.id }));
  }
  /** Bezeichnungen der Türcodes je Basis; die Spalte mit dem Wert wird hier nicht gelesen */
  function labelsOf(ids: number[]): Map<number, BaseCodeLabel[]> {
    const out = new Map<number, BaseCodeLabel[]>();
    if (ids.length === 0) return out;
    const rows = db
      .select({ id: baseCodes.id, baseId: baseCodes.baseId, label: baseCodes.label })
      .from(baseCodes)
      .where(inArray(baseCodes.baseId, ids))
      .orderBy(asc(baseCodes.id))
      .all();
    for (const r of rows) out.set(r.baseId, [...(out.get(r.baseId) ?? []), { id: r.id, label: r.label }]);
    return out;
  }
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  /** Zeilen in der Form der Ansicht, ohne Werte von Türcodes */
  function summarize(
    rows: BaseRow[],
    markers: BaseMarkerRef[],
    devices: BaseDeviceRef[],
    cameras: BaseCameraRef[],
  ): BaseSummary[] {
    const labels = labelsOf(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      note: r.note,
      marker: markers.find((m) => m.id === r.markerId) ?? null,
      codes: labels.get(r.id) ?? [],
      devices: strings(r.devices)
        .filter(isEntityId)
        .map((id) => devices.find((d) => d.entityId === id) ?? { entityId: id, name: id, type: null }),
      cameras: strings(r.cameras)
        .filter(isCameraId)
        .map((id) => cameras.find((c) => c.id === id) ?? { id, name: null }),
      visibility: r.visibility === 'team' ? 'team' : 'own',
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }
  /** Anker dieses Servers und Wipes (RCP-0055) */
  const anchorRows = (s: { relayId: string; wipe: string }): BaseRow[] =>
    db
      .select()
      .from(bases)
      .where(and(eq(bases.relayId, s.relayId), eq(bases.wipe, s.wipe), isNotNull(bases.remoteId)))
      .orderBy(asc(bases.id))
      .all();
  const anchorOf = (s: Scope, id: number): BaseRow | undefined => {
    const row = rowOf(s, id);
    return row && row.remoteId !== null ? row : undefined;
  };

  /** Der letzte frühere Wipe dieses Servers, zu dem es Basen gibt */
  function previousWipe(s: Scope): string | undefined {
    return db
      .select({ wipe: bases.wipe })
      .from(bases)
      .where(and(eq(bases.relayId, s.relayId), ne(bases.wipe, s.wipe), isNull(bases.remoteId)))
      .orderBy(desc(bases.updatedAt), desc(bases.id))
      .limit(1)
      .get()?.wipe;
  }
  /** Basen des letzten Wipes, deren Name im laufenden noch nicht vergeben ist */
  function adoptable(s: Scope, have: BaseRow[]): BaseRow[] {
    const prev = previousWipe(s);
    if (prev === undefined) return [];
    const names = new Set(have.map((b) => b.name.toLowerCase()));
    return rowsOf({ ...s, wipe: prev }).filter((b) => !names.has(b.name.toLowerCase()));
  }

  /** Prüft die Eingabe einer Basis: Typen, Längen, Anzahl; Marker, Geräte und Kameras gehören zu Server und Wipe */
  function parse(
    raw: unknown,
    s: Scope,
    old: BaseRow | undefined,
  ): { ok: true; input: BaseInput } | { ok: false; text: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return BAD;
    const r = raw as Record<string, unknown>;
    if (typeof r.name !== 'string' || r.name.length > 10 * BASE_NAME_MAX) return BAD;
    const note = r.note ?? '';
    if (typeof note !== 'string' || note.length > 10 * BASE_NOTE_MAX) return BAD;
    // zu lange Texte werden abgelehnt, nicht still gekürzt
    const name = cleanText(r.name, 10 * BASE_NAME_MAX);
    if (!name) return { ok: false, text: 'Bitte einen Namen angeben.' };
    if ([...name].length > BASE_NAME_MAX) {
      return { ok: false, text: `Der Name ist zu lang (höchstens ${BASE_NAME_MAX} Zeichen).` };
    }
    const cleanNote = cleanText(note, 10 * BASE_NOTE_MAX, true);
    if ([...cleanNote].length > BASE_NOTE_MAX) {
      return { ok: false, text: `Die Notiz ist zu lang (höchstens ${BASE_NOTE_MAX} Zeichen).` };
    }
    const markerId = r.markerId ?? null;
    // negativ: Team-Marker am Companion-Server (RCP-0054)
    if (markerId !== null && !(typeof markerId === 'number' && Number.isInteger(markerId) && markerId !== 0)) {
      return BAD;
    }
    if (markerId !== null && markerId !== old?.markerId && !markersOf(s).some((m) => m.id === markerId)) {
      return { ok: false, text: 'Den Marker gibt es auf dieser Karte nicht (mehr).' };
    }
    const devs = r.devices ?? [];
    const cams = r.cameras ?? [];
    if (!Array.isArray(devs) || devs.length > BASE_DEVICES_MAX || !devs.every(isEntityId)) return BAD;
    if (!Array.isArray(cams) || cams.length > BASE_CAMERAS_MAX || !cams.every(isCameraId)) return BAD;
    const devices = [...new Set(devs)];
    const cameras = [...new Set(cams)];
    // neue Verweise müssen auf etwas zeigen, das es auf diesem Server gibt; schon gespeicherte dürfen bleiben
    const knownDevices = new Set([...devicesOf(s.relayId).map((d) => d.entityId), ...strings(old?.devices)]);
    const knownCameras = new Set([...camerasOf(s.relayId).map((c) => c.id), ...strings(old?.cameras)]);
    if (!devices.every((d) => knownDevices.has(d)))
      return { ok: false, text: 'Ein gewähltes Gerät ist nicht gekoppelt.' };
    if (!cameras.every((c) => knownCameras.has(c)))
      return { ok: false, text: 'Eine gewählte Kamera ist nicht eingetragen.' };
    return { ok: true, input: { name, note: cleanNote, markerId, devices, cameras } };
  }

  /**
   * Der Wert eines Türcodes. Einzige Stelle, die ihn liest; nur `reveal` und `copy` rufen sie auf.
   * `undefined`: Die Basis gehört nicht zu Server und Wipe oder der Code nicht zur Basis.
   */
  function secretOf(s: Scope, baseId: number, codeId: number): string | undefined {
    if (!rowOf(s, baseId)) return undefined;
    return db
      .select({ code: baseCodes.code })
      .from(baseCodes)
      .where(and(eq(baseCodes.baseId, baseId), eq(baseCodes.id, codeId)))
      .get()?.code;
  }
  const touch = (baseId: number, old: BaseRow) =>
    db
      .update(bases)
      .set({ updatedAt: Math.max(now(), old.updatedAt + 1) })
      .where(eq(bases.id, baseId))
      .run();
  /**
   * Leert die Zwischenablage, wenn sie noch den kopierten Code enthält. Vergessen wird der Eintrag erst nach Erfolg;
   * scheitert das Lesen oder Leeren, versucht es der nächste Takt wieder, bis `CLIPBOARD_BLIND_MS` nach dem Kopieren.
   * Lässt sich die Zwischenablage nicht lesen, wird sie in dieser Zeit ungeprüft geleert: lieber einmal einen fremden
   * Inhalt leeren, den der Nutzer in der letzten Minute kopiert hat, als einen Türcode stehen lassen.
   */
  let clearing = false;
  async function clearCopied(): Promise<void> {
    const entry = copied;
    const clip = opts.clipboard;
    if (!entry || !clip || clearing) return;
    clearing = true;
    const blind = now() - entry.at < CLIPBOARD_BLIND_MS;
    try {
      let same: boolean | undefined;
      try {
        same = digest(await clip.read()) === entry.hash;
      } catch {
        same = undefined;
      }
      if (same === true || (same === undefined && blind)) await clip.clear();
      if (same === undefined && !blind) log('app', 'Basen: Zwischenablage nicht lesbar, Leeren aufgegeben');
      // ein neuerer Kopiervorgang während des Wartens behält seinen eigenen Eintrag
      if (copied === entry) copied = undefined;
    } catch (e) {
      if (blind) log('app', `Basen: Zwischenablage nicht geleert, neuer Versuch folgt (${kind(e)})`);
      else {
        log('app', `Basen: Zwischenablage nicht geleert, aufgegeben (${kind(e)})`);
        if (copied === entry) copied = undefined;
      }
    } finally {
      clearing = false;
    }
  }
  /** Schreibt einen Code in die Zwischenablage; `tick()` leert sie nach `CLIPBOARD_MS`, wenn sie ihn dann noch enthält */
  async function putClipboard(clip: ClipboardPort, code: string): Promise<ActionResult> {
    // schon vor dem Schreiben vermerkt: scheitert es halb, wird trotzdem geleert
    const entry = { hash: digest(code), at: now(), until: now() + CLIPBOARD_MS };
    copied = entry;
    try {
      await clip.write(code);
    } catch (e) {
      log('app', `Basen: Kopieren fehlgeschlagen (${kind(e)})`);
      return { ok: false, text: 'Kopieren fehlgeschlagen.' };
    }
    if (stopped) void clearCopied();
    return {
      ok: true,
      text: `Code kopiert. Die Zwischenablage wird in ${CLIPBOARD_MS / 1000} Sekunden geleert.`,
    };
  }
  /** Fängt Fehler der Datenbank ab: Die Antwort ist ein fester Text, das Log nennt nur die Art des Fehlers */
  const safe =
    <A extends unknown[], R>(fn: (...args: A) => R, failed: R) =>
    (...args: A): R => {
      try {
        return fn(...args);
      } catch (e) {
        log('app', `Basen: Datenbankfehler (${kind(e)})`);
        return failed;
      }
    };

  function writeCode(ctx: BaseContext, baseId: number, codeId: number | null, input: unknown): BaseResult {
    const at = scoped(ctx);
    if ('no' in at) return at.no;
    const s = at.s;
    const base = rowOf(s, baseId);
    if (!base) return GONE;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return BAD;
    const r = input as Record<string, unknown>;
    if (typeof r.label !== 'string' || r.label.length > 10 * CODE_LABEL_MAX) return BAD;
    const raw = r.code ?? null;
    if (raw !== null && (typeof raw !== 'string' || raw.length > 4 * CODE_MAX)) return BAD;
    const label = cleanText(r.label, 10 * CODE_LABEL_MAX);
    if (!label) return { ok: false, text: 'Bitte eine Bezeichnung angeben, z. B. „Haupttor“.' };
    if ([...label].length > CODE_LABEL_MAX) {
      return { ok: false, text: `Die Bezeichnung ist zu lang (höchstens ${CODE_LABEL_MAX} Zeichen).` };
    }
    const code = raw === null ? null : raw.trim();
    if (code !== null && !new RegExp(`^\\d{${CODE_MIN},${CODE_MAX}}$`).test(code)) {
      return { ok: false, text: `Ein Code besteht aus ${CODE_MIN} bis ${CODE_MAX} Ziffern.` };
    }
    const labels = labelsOf([baseId]).get(baseId) ?? [];
    let saved = codeId ?? 0;
    if (codeId === null) {
      if (code === null) return { ok: false, text: `Ein Code besteht aus ${CODE_MIN} bis ${CODE_MAX} Ziffern.` };
      if (labels.length >= CODES_MAX) return { ok: false, text: `Mehr als ${CODES_MAX} Codes je Basis gehen nicht.` };
      saved = db
        .insert(baseCodes)
        .values({ baseId, label, code, createdAt: now() })
        .returning({ id: baseCodes.id })
        .get().id;
    } else {
      if (!labels.some((l) => l.id === codeId)) return CODE_GONE;
      const where = and(eq(baseCodes.baseId, baseId), eq(baseCodes.id, codeId));
      if (code === null) db.update(baseCodes).set({ label }).where(where).run();
      else db.update(baseCodes).set({ label, code }).where(where).run();
      // der ersetzte Wert soll nicht im WAL stehen bleiben
      scrub();
    }
    touch(baseId, base);
    onChange();
    return { ok: true, id: saved };
  }

  const api: DesktopBases = {
    state() {
      const active = opts.active();
      const s = current();
      const empty = { markers: [], devices: [], cameras: [] };
      if (!active || !s) {
        return {
          server: active?.name ?? null,
          relayId: active?.relayId ?? null,
          wipe: null,
          bases: [],
          previous: 0,
          older: 0,
          known: 'live',
          choices: empty,
        };
      }
      const rows = rowsOf(s);
      const markers = markersOf(s);
      const devices = devicesOf(s.relayId);
      const cameras = camerasOf(s.relayId);
      const list = summarize(rows, markers, devices, cameras);
      return {
        server: s.name,
        relayId: s.relayId,
        wipe: s.wipe,
        bases: list,
        previous: Math.min(adoptable(s, rows).length, Math.max(0, BASES_MAX - rows.length)),
        older:
          db
            .select({ n: sql<number>`count(*)` })
            .from(bases)
            .where(and(eq(bases.relayId, s.relayId), ne(bases.wipe, s.wipe), isNull(bases.remoteId)))
            .get()?.n ?? 0,
        known: s.known,
        choices: { markers, devices, cameras },
      };
    },
    save(ctx, id, input) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const rows = rowsOf(s);
      const old = id === null ? undefined : rows.find((r) => r.id === id);
      if (id !== null && !old) return GONE;
      const parsed = parse(input, s, old);
      if (!parsed.ok) return parsed;
      const v = parsed.input;
      if (rows.some((r) => r.id !== id && r.name.toLowerCase() === v.name.toLowerCase())) {
        return { ok: false, text: 'Eine Basis mit diesem Namen gibt es schon.' };
      }
      if (v.markerId !== null && rows.some((r) => r.id !== id && r.markerId === v.markerId)) {
        return { ok: false, text: 'Der Marker gehört schon zu einer anderen Basis.' };
      }
      const t = now();
      let saved: number;
      if (!old) {
        if (rows.length >= BASES_MAX) return { ok: false, text: `Mehr als ${BASES_MAX} Basen je Wipe gehen nicht.` };
        saved = db
          .insert(bases)
          .values({ relayId: s.relayId, wipe: s.wipe, ...v, createdAt: t, updatedAt: t })
          .returning({ id: bases.id })
          .get().id;
      } else {
        db.update(bases)
          .set({ ...v, updatedAt: Math.max(t, old.updatedAt + 1) })
          .where(eq(bases.id, old.id))
          .run();
        saved = old.id;
        // eine gekürzte Notiz soll nicht im WAL stehen bleiben
        if (old.note !== v.note) scrub();
      }
      onChange();
      return { ok: true, id: saved };
    },
    remove(ctx, id) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const row = rowOf(s, id);
      if (!row || row.remoteId !== null) return GONE;
      db.transaction((tx) => {
        tx.delete(baseCodes).where(eq(baseCodes.baseId, id)).run();
        tx.delete(bases).where(eq(bases.id, id)).run();
      });
      scrub();
      onChange();
      return { ok: true };
    },
    saveCode(ctx, baseId, codeId, input) {
      const r = writeCode(ctx, baseId, codeId, input);
      return r.ok ? { ok: true } : r;
    },
    insertCode(ctx, baseId, input) {
      return writeCode(ctx, baseId, null, input);
    },
    removeCode(ctx, baseId, codeId) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const base = rowOf(s, baseId);
      if (!base) return GONE;
      const done = db
        .delete(baseCodes)
        .where(and(eq(baseCodes.baseId, baseId), eq(baseCodes.id, codeId)))
        .returning({ id: baseCodes.id })
        .all();
      if (done.length === 0) return CODE_GONE;
      scrub();
      touch(baseId, base);
      onChange();
      return { ok: true };
    },
    reveal(ctx, baseId, codeId) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const code = secretOf(s, baseId, codeId);
      return code === undefined ? CODE_GONE : { ok: true, code };
    },
    async copy(ctx, baseId, codeId) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const clip = opts.clipboard;
      if (!clip) return { ok: false, text: 'Die Zwischenablage ist nicht verfügbar.' };
      // beim Beenden wird nichts mehr kopiert: niemand würde die Zwischenablage danach leeren
      if (stopped) return { ok: false, text: 'Die App wird beendet.' };
      let code: string | undefined;
      try {
        code = secretOf(s, baseId, codeId);
      } catch (e) {
        log('app', `Basen: Datenbankfehler (${kind(e)})`);
        return FAILED;
      }
      if (code === undefined) return CODE_GONE;
      return putClipboard(clip, code);
    },
    async copyFrom(load) {
      const clip = opts.clipboard;
      if (!clip) return { ok: false, text: 'Die Zwischenablage ist nicht verfügbar.' };
      if (stopped) return { ok: false, text: 'Die App wird beendet.' };
      let got: BaseCodeSecret;
      try {
        got = await load();
      } catch (e) {
        log('app', `Basen: Code nicht geladen (${kind(e)})`);
        return { ok: false, text: 'Der Code ließ sich nicht laden.' };
      }
      if (!got.ok) return got;
      if (stopped) return { ok: false, text: 'Die App wird beendet.' };
      return putClipboard(clip, got.code);
    },
    adopt(ctx) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const rows = rowsOf(s);
      const take = adoptable(s, rows).slice(0, Math.max(0, BASES_MAX - rows.length));
      // die alten Codes gelten nicht mehr und sind nur noch ein Risiko: auch dann weg, wenn nichts zu übernehmen ist
      const purged = purgeOlder(s.relayId, s.wipe);
      if (take.length === 0) {
        if (purged) onChange();
        return { ok: false, text: 'Aus dem letzten Wipe gibt es nichts zu übernehmen.' };
      }
      const t = now();
      db.transaction((tx) => {
        for (const b of take) {
          // nur Name und Notiz: Marker, Geräte und Kameras gehören zur alten Karte, Codes sind nach dem Wipe wertlos
          tx.insert(bases)
            .values({ relayId: s.relayId, wipe: s.wipe, name: b.name, note: b.note, createdAt: t, updatedAt: t })
            .run();
        }
      });
      onChange();
      return {
        ok: true,
        text: `${take.length === 1 ? '1 Basis' : `${take.length} Basen`} übernommen (Name und Notiz, ohne Codes).`,
      };
    },
    dropPrevious(ctx) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const older = and(eq(bases.relayId, s.relayId), ne(bases.wipe, s.wipe));
      db.transaction((tx) => {
        const old = tx
          .select({ id: bases.id })
          .from(bases)
          .where(older)
          .all()
          .map((b) => b.id);
        if (old.length > 0) tx.delete(baseCodes).where(inArray(baseCodes.baseId, old)).run();
        tx.delete(bases).where(older).run();
      });
      scrub();
      onChange();
      return { ok: true, text: 'Die Basen früherer Wipes sind gelöscht.' };
    },
    anchors(relayId, wipe) {
      const s = { relayId, wipe, mapSize: 0 };
      const rows = anchorRows(s);
      if (rows.length === 0) return [];
      const list = summarize(rows, [], devicesOf(relayId), camerasOf(relayId));
      return list.map((b, i) => ({
        ...b,
        remoteId: rows[i]!.remoteId!,
        remoteKey: rows[i]!.remoteKey,
        visibility: 'team' as const,
      }));
    },
    anchor(ctx, id, remoteId, remoteKey) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const row = rowOf(at.s, id);
      if (!row || row.remoteId !== null) return GONE;
      const before = { name: row.name, note: row.note, markerId: row.markerId };
      db.update(bases)
        .set({
          note: '',
          markerId: null,
          remoteId,
          remoteKey,
          visibility: 'team',
          updatedAt: Math.max(now(), row.updatedAt + 1),
        })
        .where(eq(bases.id, id))
        .run();
      // die Notiz steht jetzt am Companion-Server; hier soll sie auch im WAL nicht bleiben
      if (row.note) scrub();
      onChange();
      return { ok: true, before };
    },
    newAnchor(ctx, remoteId, name, remoteKey) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const have = anchorRows(s).find((r) => r.remoteId === remoteId && r.remoteKey === remoteKey);
      if (have) return { ok: true, id: have.id };
      const t = now();
      const id = db
        .insert(bases)
        .values({
          relayId: s.relayId,
          wipe: s.wipe,
          name: cleanText(name, BASE_NAME_MAX) || '?',
          remoteId,
          remoteKey,
          visibility: 'team',
          createdAt: t,
          updatedAt: t,
        })
        .returning({ id: bases.id })
        .get().id;
      onChange();
      return { ok: true, id };
    },
    claimAnchor(ctx, id, remoteKey) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const row = anchorOf(at.s, id);
      if (!row || row.remoteKey !== null) return GONE;
      db.update(bases).set({ remoteKey }).where(eq(bases.id, id)).run();
      return { ok: true };
    },
    liveWipe(relayId) {
      const s = current();
      return s && s.relayId === relayId && s.known === 'live' ? s.wipe : undefined;
    },
    unanchor(ctx, id, fields) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const row = anchorOf(s, id);
      if (!row) return GONE;
      const parsed = parse(
        { name: fields.name, note: fields.note, markerId: fields.markerId, devices: row.devices, cameras: row.cameras },
        s,
        row,
      );
      if (!parsed.ok) return parsed;
      const rows = rowsOf(s);
      if (rows.some((r) => r.name.toLowerCase() === parsed.input.name.toLowerCase())) {
        return { ok: false, text: 'Eine private Basis mit diesem Namen gibt es schon.' };
      }
      if (rows.length >= BASES_MAX) return { ok: false, text: `Mehr als ${BASES_MAX} Basen je Wipe gehen nicht.` };
      const markerId =
        parsed.input.markerId !== null && rows.some((r) => r.markerId === parsed.input.markerId)
          ? null
          : parsed.input.markerId;
      db.update(bases)
        .set({
          name: parsed.input.name,
          note: parsed.input.note,
          markerId,
          remoteId: null,
          remoteKey: null,
          visibility: 'own',
          updatedAt: Math.max(now(), row.updatedAt + 1),
        })
        .where(eq(bases.id, id))
        .run();
      onChange();
      return { ok: true };
    },
    saveAnchor(ctx, id, input) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const row = anchorOf(s, id);
      if (!row) return GONE;
      if (!input || typeof input !== 'object' || Array.isArray(input)) return BAD;
      const parsed = parse({ ...(input as object), note: '', markerId: null }, s, { ...row, markerId: null });
      if (!parsed.ok) return parsed;
      db.update(bases)
        .set({
          name: parsed.input.name,
          devices: parsed.input.devices,
          cameras: parsed.input.cameras,
          updatedAt: Math.max(now(), row.updatedAt + 1),
        })
        .where(eq(bases.id, id))
        .run();
      onChange();
      return { ok: true };
    },
    dropAnchor(ctx, id) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      if (!anchorOf(at.s, id)) return GONE;
      db.transaction((tx) => {
        tx.delete(baseCodes).where(eq(baseCodes.baseId, id)).run();
        tx.delete(bases).where(eq(bases.id, id)).run();
      });
      scrub();
      onChange();
      return { ok: true };
    },
    unanchorAll(remoteKey) {
      const done = db
        .update(bases)
        .set({ remoteId: null, remoteKey: null, visibility: 'own', updatedAt: now() })
        .where(and(isNotNull(bases.remoteId), or(isNull(bases.remoteKey), eq(bases.remoteKey, remoteKey))))
        .returning({ id: bases.id })
        .all().length;
      if (done > 0) onChange();
      return done;
    },
    async handOver(ctx, baseId, codeId, send) {
      const at = scoped(ctx);
      if ('no' in at) return at.no;
      const s = at.s;
      const base = rowOf(s, baseId);
      if (!base) return GONE;
      const label = (labelsOf([baseId]).get(baseId) ?? []).find((l) => l.id === codeId)?.label;
      const code = label === undefined ? undefined : secretOf(s, baseId, codeId);
      if (label === undefined || code === undefined) return CODE_GONE;
      const sent = await send(label, code);
      if (!sent.ok) return sent;
      // erst nach dem Anlegen am Server: lokal sicher löschen
      db.delete(baseCodes)
        .where(and(eq(baseCodes.baseId, baseId), eq(baseCodes.id, codeId)))
        .run();
      scrub();
      const now2 = rowOf(s, baseId);
      if (now2) touch(baseId, now2);
      onChange();
      return sent;
    },
    markerNames(relayId, wipe) {
      const out = new Map<number, string>();
      const rows = db
        .select({ markerId: bases.markerId, name: bases.name })
        .from(bases)
        .where(and(eq(bases.relayId, relayId), eq(bases.wipe, wipe)))
        .all();
      for (const r of rows) if (r.markerId !== null) out.set(r.markerId, r.name);
      return out;
    },
    relinkMarker(relayId, wipe, from, to) {
      const done = db
        .update(bases)
        .set({ markerId: to })
        .where(and(eq(bases.relayId, relayId), eq(bases.wipe, wipe), eq(bases.markerId, from)))
        .run().changes;
      if (done > 0) onChange();
    },
    forgetCodes() {
      const done = db.delete(baseCodes).returning({ id: baseCodes.id }).all().length;
      if (done > 0) scrub();
      // ein eben kopierter Code soll auch nicht in der Zwischenablage bleiben
      if (copied) copied.until = now();
      void clearCopied();
      onChange();
    },
    async tick() {
      // auch ohne offene Ansicht: Wipe fortschreiben, alte Codes verfallen lassen
      safe(sync, undefined)();
      if (scrubPending) scrub();
      if (copied && now() >= copied.until) await clearCopied();
    },
    async stop() {
      stopped = true;
      if (scrubPending) scrub();
      await clearCopied();
    },
  };
  return {
    ...api,
    save: safe(api.save, FAILED),
    remove: safe(api.remove, FAILED),
    saveCode: safe(api.saveCode, FAILED),
    insertCode: safe(api.insertCode, FAILED),
    anchor: safe(api.anchor, FAILED),
    newAnchor: safe(api.newAnchor, FAILED),
    claimAnchor: safe(api.claimAnchor, FAILED),
    liveWipe: safe(api.liveWipe, undefined),
    unanchor: safe(api.unanchor, FAILED),
    saveAnchor: safe(api.saveAnchor, FAILED),
    dropAnchor: safe(api.dropAnchor, FAILED),
    removeCode: safe(api.removeCode, FAILED),
    reveal: safe(api.reveal, FAILED),
    adopt: safe(api.adopt, FAILED),
    dropPrevious: safe(api.dropPrevious, FAILED),
    forgetCodes: safe(api.forgetCodes, undefined),
  };
}
