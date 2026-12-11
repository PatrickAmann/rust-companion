// Basen mit Notizen und Türcodes (RCP-0043): dauerhaft in den Tabellen `bases` und `base_codes` des Kerns,
// je Server und Wipe.
//
// Türcodes sind Geheimnisse. Darum gilt in dieser Datei:
// - Den Wert eines Codes liest allein `secretOf`; es wird nur von `reveal` (ein Code an die Oberfläche, auf
//   ausdrückliche Anforderung) und `copy` (Zwischenablage, über den Hauptprozess) aufgerufen.
// - Das Modul kennt weder Benachrichtigungen noch das Protokoll der Ereignisse, und seine Log-Zeilen und
//   Meldungen enthalten nie Werte aus der Datenbank oder aus Eingaben (nur feste Texte und die Art eines Fehlers).
// - Gelöschte und ersetzte Werte nullt SQLite (`secure_delete`), danach wird das WAL geleert.
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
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
import type { Store } from './settings.js';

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
  /** Namen der Basen je verknüpftem Marker (Kennzeichen auf der Karte) */
  markerNames(relayId: string, wipe: string): Map<number, string>;
  /** Leert die Zwischenablage, wenn die Frist um ist; der Hauptprozess ruft es alle paar Sekunden */
  tick(): Promise<void>;
  /** Beim Beenden: ein noch nicht geleerter Code verschwindet sofort aus der Zwischenablage */
  stop(): Promise<void>;
}

const WIPE_KEY = 'desktopBasesWipe';
const BAD = { ok: false as const, text: 'Ungültige Eingabe.' };
const CHANGED = { ok: false as const, text: 'Server oder Wipe haben gewechselt. Bitte noch einmal versuchen.' };
const GONE = { ok: false as const, text: 'Die Basis gibt es nicht mehr.' };
const CODE_GONE = { ok: false as const, text: 'Den Code gibt es nicht mehr.' };
const isEntityId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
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
  wipe: (relayId: string) => { key: string; mapSize: number } | undefined;
  /** Eingetragene Kameras des Servers (nur Kennung und Name) */
  cameras?: (relayId: string) => { id: string; name: string }[];
  /** Ohne Angabe lässt sich nichts kopieren */
  clipboard?: ClipboardPort;
  onChange: () => void;
}): DesktopBases {
  const { db, store, now, log, onChange } = opts;
  const mapItems = createMapItems({ db, now });
  /** Kopierter Code: nur sein Hash, um die Zwischenablage später damit zu vergleichen */
  let copied: { hash: string; until: number } | undefined;

  try {
    // gelöschte und überschriebene Werte nullt SQLite auf dieser Verbindung, statt sie nur freizugeben
    db.$client.pragma('secure_delete = ON');
  } catch (e) {
    log('app', `Basen: secure_delete nicht gesetzt (${kind(e)})`);
  }
  /** Leert das WAL: dort stünden sonst ältere Fassungen der Seiten mit gelöschten Codes */
  function scrub(): void {
    try {
      db.$client.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {
      log('app', `Basen: WAL nicht geleert (${kind(e)})`);
    }
  }

  /** Wipe des Servers: aus der Verbindung, sonst der zuletzt gemerkte */
  function wipeOf(relayId: string): { key: string; mapSize: number } | undefined {
    const known = store.read<Record<string, { key?: unknown; mapSize?: unknown }>>(WIPE_KEY, {});
    const live = opts.wipe(relayId);
    const old = known && typeof known === 'object' ? known[relayId] : undefined;
    if (live) {
      if (old?.key !== live.key || old.mapSize !== live.mapSize) {
        store.write(WIPE_KEY, { ...known, [relayId]: { key: live.key, mapSize: live.mapSize } });
      }
      return live;
    }
    return old && typeof old.key === 'string' && typeof old.mapSize === 'number'
      ? { key: old.key, mapSize: old.mapSize }
      : undefined;
  }
  function current(): (Scope & { name: string }) | undefined {
    const active = opts.active();
    const wipe = active && wipeOf(active.relayId);
    return active && wipe
      ? { relayId: active.relayId, name: active.name, wipe: wipe.key, mapSize: wipe.mapSize }
      : undefined;
  }
  /** Die Anfrage gilt nur, solange Server und Wipe dieselben sind wie beim Lesen */
  function scopeFor(ctx: BaseContext): Scope | undefined {
    const scope = current();
    return scope && scope.relayId === ctx.relayId && scope.wipe === ctx.wipe ? scope : undefined;
  }
  const within = (s: Scope) => and(eq(bases.relayId, s.relayId), eq(bases.wipe, s.wipe));
  const rowsOf = (s: Scope): BaseRow[] => db.select().from(bases).where(within(s)).orderBy(asc(bases.id)).all();
  const rowOf = (s: Scope, id: number): BaseRow | undefined =>
    db
      .select()
      .from(bases)
      .where(and(within(s), eq(bases.id, id)))
      .get();

  function markersOf(s: Scope): BaseMarkerRef[] {
    return mapItems
      .list(s)
      .filter((i) => i.kind === 'marker')
      .map((i) => ({ id: i.id, name: i.name, grid: i.grid, x: i.x, y: i.y }));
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

  /** Der letzte frühere Wipe dieses Servers, zu dem es Basen gibt */
  function previousWipe(s: Scope): string | undefined {
    return db
      .select({ wipe: bases.wipe })
      .from(bases)
      .where(and(eq(bases.relayId, s.relayId), ne(bases.wipe, s.wipe)))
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
    const name = cleanText(r.name, BASE_NAME_MAX);
    if (!name) return { ok: false, text: 'Bitte einen Namen angeben.' };
    const markerId = r.markerId ?? null;
    if (markerId !== null && !isId(markerId)) return BAD;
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
    return { ok: true, input: { name, note: cleanText(note, BASE_NOTE_MAX, true), markerId, devices, cameras } };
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
  /** Leert die Zwischenablage, wenn sie noch den kopierten Code enthält */
  async function clearCopied(): Promise<void> {
    const entry = copied;
    copied = undefined;
    const clip = opts.clipboard;
    if (!entry || !clip) return;
    try {
      if (digest(await clip.read()) === entry.hash) await clip.clear();
    } catch (e) {
      log('app', `Basen: Zwischenablage nicht geleert (${kind(e)})`);
    }
  }

  return {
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
          choices: empty,
        };
      }
      const rows = rowsOf(s);
      const markers = markersOf(s);
      const devices = devicesOf(s.relayId);
      const cameras = camerasOf(s.relayId);
      const labels = labelsOf(rows.map((r) => r.id));
      const list: BaseSummary[] = rows.map((r) => ({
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
      return {
        server: s.name,
        relayId: s.relayId,
        wipe: s.wipe,
        bases: list,
        previous: Math.min(adoptable(s, rows).length, Math.max(0, BASES_MAX - rows.length)),
        choices: { markers, devices, cameras },
      };
    },
    save(ctx, id, input) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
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
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
      if (!rowOf(s, id)) return GONE;
      db.transaction((tx) => {
        tx.delete(baseCodes).where(eq(baseCodes.baseId, id)).run();
        tx.delete(bases).where(eq(bases.id, id)).run();
      });
      scrub();
      onChange();
      return { ok: true };
    },
    saveCode(ctx, baseId, codeId, input) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
      const base = rowOf(s, baseId);
      if (!base) return GONE;
      if (!input || typeof input !== 'object' || Array.isArray(input)) return BAD;
      const r = input as Record<string, unknown>;
      if (typeof r.label !== 'string' || r.label.length > 10 * CODE_LABEL_MAX) return BAD;
      const raw = r.code ?? null;
      if (raw !== null && (typeof raw !== 'string' || raw.length > 4 * CODE_MAX)) return BAD;
      const label = cleanText(r.label, CODE_LABEL_MAX);
      if (!label) return { ok: false, text: 'Bitte eine Bezeichnung angeben, z. B. „Haupttor“.' };
      const code = raw === null ? null : raw.trim();
      if (code !== null && !new RegExp(`^\\d{${CODE_MIN},${CODE_MAX}}$`).test(code)) {
        return { ok: false, text: `Ein Code besteht aus ${CODE_MIN} bis ${CODE_MAX} Ziffern.` };
      }
      const labels = labelsOf([baseId]).get(baseId) ?? [];
      if (codeId === null) {
        if (code === null) return { ok: false, text: `Ein Code besteht aus ${CODE_MIN} bis ${CODE_MAX} Ziffern.` };
        if (labels.length >= CODES_MAX) return { ok: false, text: `Mehr als ${CODES_MAX} Codes je Basis gehen nicht.` };
        db.insert(baseCodes).values({ baseId, label, code, createdAt: now() }).run();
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
      return { ok: true };
    },
    removeCode(ctx, baseId, codeId) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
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
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
      const code = secretOf(s, baseId, codeId);
      return code === undefined ? CODE_GONE : { ok: true, code };
    },
    async copy(ctx, baseId, codeId) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
      const clip = opts.clipboard;
      if (!clip) return { ok: false, text: 'Die Zwischenablage ist nicht verfügbar.' };
      const code = secretOf(s, baseId, codeId);
      if (code === undefined) return CODE_GONE;
      try {
        await clip.write(code);
      } catch (e) {
        log('app', `Basen: Kopieren fehlgeschlagen (${kind(e)})`);
        return { ok: false, text: 'Kopieren fehlgeschlagen.' };
      }
      copied = { hash: digest(code), until: now() + CLIPBOARD_MS };
      return {
        ok: true,
        text: `Code kopiert. Die Zwischenablage wird in ${CLIPBOARD_MS / 1000} Sekunden geleert.`,
      };
    },
    adopt(ctx) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
      const rows = rowsOf(s);
      const take = adoptable(s, rows).slice(0, Math.max(0, BASES_MAX - rows.length));
      if (take.length === 0) return { ok: false, text: 'Aus dem letzten Wipe gibt es nichts zu übernehmen.' };
      const t = now();
      db.transaction((tx) => {
        for (const b of take) {
          // nur Name und Notiz: Marker, Geräte und Kameras gehören zur alten Karte, Codes sind nach dem Wipe wertlos
          tx.insert(bases)
            .values({ relayId: s.relayId, wipe: s.wipe, name: b.name, note: b.note, createdAt: t, updatedAt: t })
            .run();
        }
        // die alten Codes gelten nicht mehr und sind nur noch ein Risiko
        const old = tx
          .select({ id: bases.id })
          .from(bases)
          .where(and(eq(bases.relayId, s.relayId), ne(bases.wipe, s.wipe)))
          .all()
          .map((b) => b.id);
        if (old.length > 0) tx.delete(baseCodes).where(inArray(baseCodes.baseId, old)).run();
      });
      scrub();
      onChange();
      return {
        ok: true,
        text: `${take.length === 1 ? '1 Basis' : `${take.length} Basen`} übernommen (Name und Notiz, ohne Codes).`,
      };
    },
    dropPrevious(ctx) {
      const s = scopeFor(ctx);
      if (!s) return CHANGED;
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
    async tick() {
      if (copied && now() >= copied.until) await clearCopied();
    },
    stop: clearCopied,
  };
}
