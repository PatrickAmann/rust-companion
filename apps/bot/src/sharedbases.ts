// Im Team geteilte Basen und Türcodes (RCP-0055, Companion-Server). Je Basis ein Besitzer (Nutzer), ein Rust-Server
// (Relay-ID) und eine Wipe-Kennung wie bei den geteilten Karteneinträgen (RCP-0054, `mapitems.ts`).
//
// Sicht: Basen (Name, Notiz, Bezeichnungen der Codes) sieht, wer mit dem Besitzer in Team-Beziehung steht (30 Tage, Veto
// durch Dritte; `SharedMap.access`). Ändern und Löschen fremder Basen und Codes und **jeder Abruf eines Codes im
// Klartext** nur mit frischer Beziehung zum Besitzer (beide Meldungen höchstens 24 h alt); der Besitzer selbst braucht
// nur seine eigene gültige Meldung (das prüft die API). Fremde und unbekannte IDs antworten gleich.
//
// Türcodes sind Geheimnisse:
// - In der Datenbank steht nur der Geheimtext (`codekey.ts`); den Klartext erzeugt allein `reveal` (Abruf genau eines
//   Codes), verschlüsselt wird in `writeCode`. Listen tragen nur Bezeichnungen.
// - Dieses Modul loggt nichts; die API loggt nur Nummern.
// - Gelöschte und überschriebene Werte nullt SQLite (`secure_delete`, für die Verbindung des Dienstes gesetzt), danach
//   wird das WAL geleert (`scrub`).
// - Codes früherer Wipes löscht `reported` erst, wenn der Besitzer dieselbe neue, vollständige Kennung mit größerer
//   Wipe-Zeit zweimal über die Basen gemeldet hat, mindestens 60 s auseinander (Nacharbeit RCP-0055; je Besitzer,
//   Dritte lösen nichts aus, die Karte auch nicht); Basen früherer Wipes (Name, Notiz) nach 30 Tagen.
// - Passt der Schlüssel nicht zu den gespeicherten Codes (Probe beim Start), sind Codes weder lesbar noch anlegbar.
import { and, asc, desc, eq, inArray, lte, ne, notInArray, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { apiBaseCodes, apiBaseCodeViews, apiBases, apiMapWipes } from '@rust-companion/core/db/schema.js';
import { openCode, sealCode } from './codekey.js';
import { clean, wipeParts, type MapAccess, type SharedMap } from './mapitems.js';

const DAY = 24 * 3_600_000;

/** Grenzen wie in der App (`apps/desktop/src/shared/bases.ts`; ein Test hält beide gleich) */
export const BASE_LIMITS = {
  name: 40,
  note: 2000,
  label: 40,
  codeMin: 4,
  codeMax: 8,
  /** geteilte Basen je Nutzer, Rust-Server und Wipe */
  perWipe: 20,
  codesPerBase: 12,
  /** geteilte Basen je Nutzer insgesamt (über alle Server und Wipes; Schutz vor erfundenen Relay-IDs) */
  perUser: 60,
  /** Rust-Server mit eigenen geteilten Basen je Nutzer */
  servers: 3,
  /** gemerkte Abrufe je Code */
  viewsPerCode: 20,
};
/** Basen früherer Wipes (je Besitzer) werden so lange nach dessen Wechsel gelöscht; ihre Codes nach Bestätigung */
export const BASE_OLD_WIPE_MS = 30 * DAY;
/** Zwei Meldungen derselben neuen Kennung über die Basen müssen so weit auseinander liegen (wie `WIPE_CONFIRM_MS` der App) */
export const WIPE_CONFIRM_MS = 60_000;

export type BaseRow = typeof apiBases.$inferSelect;
/** Ein Code ohne seinen Geheimtext */
export interface CodeInfo {
  id: number;
  baseId: number;
  label: string;
  createdAt: number;
  updatedAt: number;
  updatedBy: number;
}
export interface BaseFields {
  name: string;
  note: string;
  /** Geteilter Karteneintrag (`api_map_items.id`); `undefined`: unverändert (nur beim Ändern) */
  markerId?: number | null;
}

/** Eine Basis aus der Sicht eines Nutzers, mit den Bezeichnungen ihrer Codes und dem letzten sichtbaren Abruf je Code */
export interface ListedBase {
  row: BaseRow;
  writable: boolean;
  /** Marker, nur wenn der Abfragende ihn sieht */
  markerId: number | null;
  codes: (CodeInfo & { lastViewed: { userId: number; at: number } | null })[];
}

export type BaseChange =
  | { code: 'ok'; base: BaseRow }
  | { code: 'not_found' }
  | { code: 'bad_request'; text: string }
  | { code: 'changed'; base: BaseRow }
  | { code: 'stale_team'; owner: string }
  | { code: 'too_many'; text: string }
  | { code: 'name_taken' }
  | { code: 'too_many_servers' };
export type CodeChange =
  | { code: 'ok'; info: CodeInfo }
  | { code: 'not_found' }
  | { code: 'stale_team'; owner: string }
  | { code: 'too_many'; text: string }
  | { code: 'codes_unavailable' };
export type CodeReveal =
  | { code: 'ok'; value: string }
  | { code: 'not_found' }
  | { code: 'stale_team'; owner: string }
  /** `missing`: kein Schlüssel; `unreadable`: der Geheimtext passt nicht zum Schlüssel */
  | { code: 'codes_unavailable'; why: 'missing' | 'unreadable' };

const length = (text: string) => [...text].length;

/** Prüft Name, Notiz und Marker einer Basis; `markerOptional`: beim Ändern darf der Marker fehlen (bleibt) */
export function parseBaseFields(
  raw: Record<string, unknown>,
  markerOptional: boolean,
): { ok: true; fields: BaseFields } | { ok: false; text: string } {
  const bad = (text: string) => ({ ok: false as const, text });
  if (typeof raw.name !== 'string' || raw.name.length > 10 * BASE_LIMITS.name) return bad('„name“ muss Text sein');
  const name = clean(raw.name, false);
  if (!name) return bad('„name“ fehlt');
  if (length(name) > BASE_LIMITS.name) return bad(`„name“: höchstens ${BASE_LIMITS.name} Zeichen`);
  const rawNote = raw.note ?? '';
  if (typeof rawNote !== 'string' || rawNote.length > 10 * BASE_LIMITS.note) return bad('„note“ muss Text sein');
  const note = clean(rawNote, true);
  if (length(note) > BASE_LIMITS.note) return bad(`„note“: höchstens ${BASE_LIMITS.note} Zeichen`);
  const m = raw.markerId;
  if (m === undefined && markerOptional) return { ok: true, fields: { name, note } };
  if (m === undefined || m === null) return { ok: true, fields: { name, note, markerId: null } };
  if (typeof m !== 'string' || !/^[1-9]\d{0,11}$/.test(m))
    return bad('„markerId“: ID eines geteilten Markers oder null');
  return { ok: true, fields: { name, note, markerId: Number(m) } };
}

/** Prüft Bezeichnung und Code; `code` `null` (nur beim Ändern erlaubt): der Wert bleibt */
export function parseCodeFields(
  raw: Record<string, unknown>,
  requireCode: boolean,
): { ok: true; label: string; code: string | null } | { ok: false; text: string } {
  const bad = (text: string) => ({ ok: false as const, text });
  if (typeof raw.label !== 'string' || raw.label.length > 10 * BASE_LIMITS.label) return bad('„label“ muss Text sein');
  const label = clean(raw.label, false);
  if (!label) return bad('„label“ fehlt');
  if (length(label) > BASE_LIMITS.label) return bad(`„label“: höchstens ${BASE_LIMITS.label} Zeichen`);
  const code = raw.code ?? null;
  if (code === null) {
    return requireCode
      ? bad(`„code“: ${BASE_LIMITS.codeMin} bis ${BASE_LIMITS.codeMax} Ziffern`)
      : { ok: true, label, code };
  }
  // der Wert steht nie in einer Antwort, auch nicht im Grund der Ablehnung
  if (typeof code !== 'string' || !new RegExp(`^\\d{${BASE_LIMITS.codeMin},${BASE_LIMITS.codeMax}}$`).test(code)) {
    return bad(`„code“: ${BASE_LIMITS.codeMin} bis ${BASE_LIMITS.codeMax} Ziffern`);
  }
  return { ok: true, label, code };
}

export interface SharedBases {
  /** Lassen sich Codes lesen und anlegen (Schlüssel geladen und passend)? */
  codesReadable(): boolean;
  /** `none`: kein Schlüssel; `mismatch`: der Schlüssel öffnet die gespeicherten Codes nicht */
  keyState(): 'ok' | 'none' | 'mismatch';
  /**
   * Meldung einer Kennung über die Basen (nach `SharedMap.seen`): zählt für die Bestätigung des Wipes und löscht, wenn
   * bestätigt, die Codes der Basen dieses Besitzers mit kleinerer Wipe-Zeit. Liefert die Zahl gelöschter Codes.
   */
  reported(userId: number, relayId: string, wipe: string): number;
  /** Basen früherer Wipes (je Besitzer, nach 30 Tagen) und Basen lange nicht gesehener Nutzer; höchstens stündlich */
  cleanup(force?: boolean): number;
  /** Alle sichtbaren Basen auf diesem Server und Wipe, älteste zuerst */
  list(a: MapAccess, wipe: string): ListedBase[];
  ownCount(userId: number, relayId: string, wipe: string): number;
  /** Basis `id`, wenn sie für die Sicht sichtbar ist (sonst `undefined`, gleich für fremde und unbekannte) */
  visibleBase(a: MapAccess, wipe: string, id: number): ListedBase | undefined;
  create(a: MapAccess, wipe: string, fields: BaseFields): BaseChange;
  update(a: MapAccess, wipe: string, id: number, fields: BaseFields, expected: number): BaseChange;
  remove(a: MapAccess, wipe: string, id: number, expected: number | undefined): BaseChange;
  createCode(a: MapAccess, wipe: string, baseId: number, label: string, code: string): CodeChange;
  updateCode(
    a: MapAccess,
    wipe: string,
    baseId: number,
    codeId: number,
    label: string,
    code: string | null,
  ): CodeChange;
  removeCode(a: MapAccess, wipe: string, baseId: number, codeId: number): CodeChange;
  /**
   * Klartext genau eines Codes; vermerkt den Abruf (ohne Wert). `granted` wird erst nach allen Prüfungen gerufen und
   * kann den Abruf noch verweigern (Grenze je Code); dann `undefined`.
   */
  reveal(a: MapAccess, wipe: string, baseId: number, codeId: number, granted?: () => boolean): CodeReveal | undefined;
  /** Löscht alle geteilten Basen und Codes des Nutzers auf allen Servern */
  removeAllOf(userId: number): { bases: number; codes: number };
}

export function createSharedBases(opts: {
  db: Db;
  map: SharedMap;
  /** Schlüssel der Codes; ohne: Codes weder lesbar noch anlegbar (Basen gehen weiter) */
  key: Buffer | undefined;
  now?: () => number;
}): SharedBases {
  const { db, map } = opts;
  const now = opts.now ?? Date.now;
  let cleaned = -Infinity;
  let scrubPending = false;
  // gelöschte und überschriebene Seiten nullt SQLite: gilt für die ganze Verbindung des Dienstes (kleine Kosten beim
  // Schreiben), damit auch Löschungen über Fremdschlüssel (Basis samt Codes) und `user block` erfasst sind
  db.$client.pragma('secure_delete = ON');
  // ein ersetzter Schlüssel: einen gespeicherten Code probeweise öffnen; scheitert das, gilt kein Schlüssel (kein
  // Gemisch aus alten, unlesbaren und neuen Codes)
  const sample = opts.key
    ? db
        .select({ id: apiBaseCodes.id, baseId: apiBaseCodes.baseId, secret: apiBaseCodes.secret })
        .from(apiBaseCodes)
        .limit(1)
        .get()
    : undefined;
  const mismatch = !!opts.key && !!sample && !probeKey(opts.key, sample);
  const key = mismatch ? undefined : opts.key;

  /** Leert das WAL ohne zu warten; hält eine andere Verbindung es fest, versucht es der nächste Aufruf wieder */
  function scrub(): void {
    const client = db.$client;
    let wait: unknown;
    try {
      wait = client.pragma('busy_timeout', { simple: true });
      client.pragma('busy_timeout = 0');
      const rows = client.pragma('wal_checkpoint(TRUNCATE)') as { busy?: number }[];
      scrubPending = rows[0]?.busy === 1;
    } catch {
      scrubPending = true;
    } finally {
      client.pragma(`busy_timeout = ${typeof wait === 'number' && wait >= 0 ? Math.floor(wait) : 5000}`);
    }
  }

  /** Zuletzt gemeldete Wipe-Kennung je Besitzer (`api_map_wipes`, gemeinsam mit RCP-0054) */
  const latest = (relayId: string, owners: number[]): Map<number, string> => {
    if (owners.length === 0) return new Map();
    const rows = db
      .select({ userId: apiMapWipes.userId, wipe: apiMapWipes.wipe })
      .from(apiMapWipes)
      .where(and(eq(apiMapWipes.relayId, relayId), inArray(apiMapWipes.userId, owners)))
      .all();
    return new Map(rows.map((r) => [r.userId, r.wipe]));
  };
  const current = (row: BaseRow, wipes: Map<number, string>) => {
    const w = wipes.get(row.ownerId);
    return w === undefined || w === row.wipe;
  };
  const codeInfo = {
    id: apiBaseCodes.id,
    baseId: apiBaseCodes.baseId,
    label: apiBaseCodes.label,
    createdAt: apiBaseCodes.createdAt,
    updatedAt: apiBaseCodes.updatedAt,
    updatedBy: apiBaseCodes.updatedBy,
  };
  const codesOf = (baseIds: number[]): CodeInfo[] =>
    baseIds.length === 0
      ? []
      : db
          .select(codeInfo)
          .from(apiBaseCodes)
          .where(inArray(apiBaseCodes.baseId, baseIds))
          .orderBy(asc(apiBaseCodes.id))
          .all();
  /**
   * Letzter Abruf je Code: für Codes eigener Basen jeder Abruf (auch von Nutzern, die der Besitzer nicht mehr sieht),
   * sonst nur durch jemanden aus der eigenen Sicht (kein Orakel). `own`: IDs der Codes an eigenen Basen.
   */
  function lastViews(a: MapAccess, codeIds: number[], own: Set<number>): Map<number, { userId: number; at: number }> {
    const out = new Map<number, { userId: number; at: number }>();
    if (codeIds.length === 0) return out;
    const rows = db
      .select()
      .from(apiBaseCodeViews)
      .where(inArray(apiBaseCodeViews.codeId, codeIds))
      .orderBy(desc(apiBaseCodeViews.at), desc(apiBaseCodeViews.id))
      .all();
    for (const r of rows) {
      if (out.has(r.codeId) || (!own.has(r.codeId) && !a.visible.has(r.userId))) continue;
      out.set(r.codeId, { userId: r.userId, at: r.at });
    }
    return out;
  }
  const markerOf = (a: MapAccess, wipe: string, id: number | null): number | null => {
    if (id === null) return null;
    const found = map.visibleItem(a, wipe, id);
    return found && found.row.kind === 'marker' ? id : null;
  };
  function listed(a: MapAccess, wipe: string, rows: BaseRow[]): ListedBase[] {
    const codes = codesOf(rows.map((r) => r.id));
    const mine = new Set(rows.filter((r) => r.ownerId === a.userId).map((r) => r.id));
    const views = lastViews(
      a,
      codes.map((c) => c.id),
      new Set(codes.filter((c) => mine.has(c.baseId)).map((c) => c.id)),
    );
    return rows.map((row) => ({
      row,
      writable: a.writable.has(row.ownerId),
      markerId: markerOf(a, wipe, row.markerId),
      codes: codes.filter((c) => c.baseId === row.id).map((c) => ({ ...c, lastViewed: views.get(c.id) ?? null })),
    }));
  }
  const count = (where: ReturnType<typeof and>) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(apiBases)
      .where(where)
      .get()?.n ?? 0;

  function visibleBase(a: MapAccess, wipe: string, id: number): ListedBase | undefined {
    const row = db.select().from(apiBases).where(eq(apiBases.id, id)).get();
    if (!row || row.relayId !== a.relayId || row.wipe !== wipe || !a.visible.has(row.ownerId)) return undefined;
    if (!current(row, latest(a.relayId, [row.ownerId]))) return undefined;
    return listed(a, wipe, [row])[0];
  }
  const ownerName = (a: MapAccess, row: BaseRow) => a.names.get(row.ownerId) ?? 'Teammitglied';
  /** Sichtbar und änderbar (frische Beziehung oder eigene) */
  function guard(
    a: MapAccess,
    wipe: string,
    id: number,
  ): ListedBase | { code: 'not_found' } | { code: 'stale_team'; owner: string } {
    const found = visibleBase(a, wipe, id);
    if (!found) return { code: 'not_found' };
    if (!found.writable) return { code: 'stale_team', owner: ownerName(a, found.row) };
    return found;
  }
  /** Prüft den Marker: ein sichtbarer geteilter Marker dieses Servers und Wipes */
  const markerOk = (a: MapAccess, wipe: string, id: number | null | undefined) =>
    id === undefined || id === null || markerOf(a, wipe, id) !== null;
  const nameTaken = (ownerId: number, relayId: string, wipe: string, name: string, except: number | null) =>
    db
      .select({ id: apiBases.id, name: apiBases.name })
      .from(apiBases)
      .where(and(eq(apiBases.ownerId, ownerId), eq(apiBases.relayId, relayId), eq(apiBases.wipe, wipe)))
      .all()
      .some((b) => b.id !== except && b.name.toLowerCase() === name.toLowerCase());
  const codeRow = (baseId: number, codeId: number) =>
    db
      .select(codeInfo)
      .from(apiBaseCodes)
      .where(and(eq(apiBaseCodes.id, codeId), eq(apiBaseCodes.baseId, baseId)))
      .get();
  /**
   * Codes der Basen dieses Besitzers mit kleinerer Wipe-Zeit als seine gemerkte Kennung, wenn diese bestätigt ist:
   * vollständig, zweimal über die Basen gemeldet, mindestens `WIPE_CONFIRM_MS` auseinander
   */
  function purgeConfirmed(w: typeof apiMapWipes.$inferSelect): number {
    const next = wipeParts(w.wipe);
    if (!next?.complete || w.basesFirst === null || now() - w.basesFirst < WIPE_CONFIRM_MS) return 0;
    const old = db
      .select({ id: apiBases.id, wipe: apiBases.wipe })
      .from(apiBases)
      .where(and(eq(apiBases.ownerId, w.userId), eq(apiBases.relayId, w.relayId), ne(apiBases.wipe, w.wipe)))
      .all()
      .filter((b) => (wipeParts(b.wipe)?.wipeAt ?? 0) < next.wipeAt)
      .map((b) => b.id);
    if (old.length === 0) return 0;
    return db.delete(apiBaseCodes).where(inArray(apiBaseCodes.baseId, old)).run().changes;
  }
  /** Schreibt den Geheimtext eines Codes (einzige Stelle, die verschlüsselt) */
  function writeCode(codeId: number, baseId: number, code: string): void {
    db.update(apiBaseCodes)
      .set({ secret: sealCode(key!, codeId, baseId, code) })
      .where(eq(apiBaseCodes.id, codeId))
      .run();
  }

  return {
    codesReadable: () => key !== undefined,
    keyState: () => (mismatch ? 'mismatch' : key ? 'ok' : 'none'),

    reported(userId, relayId, wipe) {
      const row = db
        .select()
        .from(apiMapWipes)
        .where(and(eq(apiMapWipes.userId, userId), eq(apiMapWipes.relayId, relayId)))
        .get();
      if (!row || row.wipe !== wipe) return 0;
      if (row.basesFirst === null) {
        db.update(apiMapWipes).set({ basesFirst: now() }).where(eq(apiMapWipes.id, row.id)).run();
        if (scrubPending) scrub();
        return 0;
      }
      const n = purgeConfirmed(row);
      if (n > 0 || scrubPending) scrub();
      return n;
    },

    cleanup(force = false) {
      const t = now();
      if (!force && t - cleaned < 3_600_000 && t >= cleaned) return 0;
      cleaned = t;
      let removed = 0;
      // je Besitzer: Basen anderer Wipes, wenn seine aktuelle Kennung seit 30 Tagen gilt (Codes sind da längst weg)
      for (const w of db
        .select()
        .from(apiMapWipes)
        .where(lte(apiMapWipes.since, t - BASE_OLD_WIPE_MS))
        .all()) {
        removed += db
          .delete(apiBases)
          .where(and(eq(apiBases.ownerId, w.userId), eq(apiBases.relayId, w.relayId), ne(apiBases.wipe, w.wipe)))
          .run().changes;
      }
      // Basen ohne Wipe-Merker ihres Besitzers: er hat diesen Server 90 Tage nicht abgerufen (RCP-0054 räumt den
      // Merker dann ab); jede Anfrage an Basen legt ihn an, also gibt es ihn für jeden aktiven Besitzer
      const pairs = db.selectDistinct({ ownerId: apiBases.ownerId, relayId: apiBases.relayId }).from(apiBases).all();
      for (const p of pairs) {
        if (latest(p.relayId, [p.ownerId]).size > 0) continue;
        removed += db
          .delete(apiBases)
          .where(and(eq(apiBases.ownerId, p.ownerId), eq(apiBases.relayId, p.relayId)))
          .run().changes;
      }
      // Codes früherer Wipes (bestätigt), falls ein Löschen nach der Meldung ausfiel
      for (const w of db.select().from(apiMapWipes).all()) purgeConfirmed(w);
      scrub();
      return removed;
    },

    list(a, wipe) {
      const owners = [...a.visible];
      const rows = db
        .select()
        .from(apiBases)
        .where(and(eq(apiBases.relayId, a.relayId), eq(apiBases.wipe, wipe), inArray(apiBases.ownerId, owners)))
        .orderBy(asc(apiBases.id))
        .all();
      const wipes = latest(a.relayId, owners);
      return listed(
        a,
        wipe,
        rows.filter((r) => current(r, wipes)),
      );
    },

    ownCount: (userId, relayId, wipe) =>
      count(and(eq(apiBases.ownerId, userId), eq(apiBases.relayId, relayId), eq(apiBases.wipe, wipe))),

    visibleBase,

    create(a, wipe, fields) {
      // Nacharbeit RCP-0055: nur im zuletzt gemeldeten Wipe (eine ältere Kennung legt nichts Unsichtbares an)
      const w = latest(a.relayId, [a.userId]).get(a.userId);
      if (w !== undefined && w !== wipe) {
        return { code: 'bad_request', text: 'Basen lassen sich nur im zuletzt gemeldeten Wipe anlegen' };
      }
      if (!markerOk(a, wipe, fields.markerId)) return { code: 'bad_request', text: 'Den Marker gibt es nicht (mehr)' };
      if (
        count(and(eq(apiBases.ownerId, a.userId), eq(apiBases.relayId, a.relayId), eq(apiBases.wipe, wipe))) >=
        BASE_LIMITS.perWipe
      ) {
        return { code: 'too_many', text: `Mehr als ${BASE_LIMITS.perWipe} geteilte Basen je Wipe gehen nicht` };
      }
      if (count(eq(apiBases.ownerId, a.userId)) >= BASE_LIMITS.perUser) {
        return { code: 'too_many', text: `Mehr als ${BASE_LIMITS.perUser} geteilte Basen insgesamt gehen nicht` };
      }
      const relays = db
        .selectDistinct({ relayId: apiBases.relayId })
        .from(apiBases)
        .where(eq(apiBases.ownerId, a.userId))
        .all()
        .map((r) => r.relayId);
      if (!relays.includes(a.relayId) && relays.length >= BASE_LIMITS.servers) return { code: 'too_many_servers' };
      if (nameTaken(a.userId, a.relayId, wipe, fields.name, null)) return { code: 'name_taken' };
      const t = now();
      const base = db
        .insert(apiBases)
        .values({
          ownerId: a.userId,
          relayId: a.relayId,
          wipe,
          name: fields.name,
          note: fields.note,
          markerId: fields.markerId ?? null,
          createdAt: t,
          updatedAt: t,
          updatedBy: a.userId,
        })
        .returning()
        .get();
      return { code: 'ok', base };
    },

    update(a, wipe, id, fields, expected) {
      const found = guard(a, wipe, id);
      if ('code' in found) return found;
      const old = found.row;
      if (expected !== old.updatedAt) return { code: 'changed', base: old };
      if (fields.markerId !== undefined && fields.markerId !== old.markerId && !markerOk(a, wipe, fields.markerId)) {
        return { code: 'bad_request', text: 'Den Marker gibt es nicht (mehr)' };
      }
      if (nameTaken(old.ownerId, old.relayId, old.wipe, fields.name, old.id)) return { code: 'name_taken' };
      const base = db
        .update(apiBases)
        .set({
          name: fields.name,
          note: fields.note,
          ...(fields.markerId !== undefined && { markerId: fields.markerId }),
          // jede Änderung bekommt einen neuen Stand, auch zwei in derselben Millisekunde
          updatedAt: Math.max(now(), old.updatedAt + 1),
          updatedBy: a.userId,
        })
        .where(and(eq(apiBases.id, id), eq(apiBases.updatedAt, old.updatedAt)))
        .returning()
        .get();
      // eine gekürzte Notiz soll nicht im WAL stehen bleiben
      if (base && old.note !== base.note) scrub();
      return base ? { code: 'ok', base } : { code: 'not_found' };
    },

    remove(a, wipe, id, expected) {
      const found = guard(a, wipe, id);
      if ('code' in found) return found;
      if (expected !== undefined && expected !== found.row.updatedAt) return { code: 'changed', base: found.row };
      // Codes und ihre Abrufe gehen über die Fremdschlüssel mit
      db.delete(apiBases).where(eq(apiBases.id, id)).run();
      scrub();
      return { code: 'ok', base: found.row };
    },

    createCode(a, wipe, baseId, label, code) {
      const found = guard(a, wipe, baseId);
      if ('code' in found) return found;
      if (!key) return { code: 'codes_unavailable' };
      if (found.codes.length >= BASE_LIMITS.codesPerBase) {
        return { code: 'too_many', text: `Mehr als ${BASE_LIMITS.codesPerBase} Codes je Basis gehen nicht` };
      }
      const t = now();
      const info = db.transaction(() => {
        // erst die Zeile (für die ID, an die der Geheimtext gebunden ist), dann der Geheimtext; nie ein Klartext
        const made = db
          .insert(apiBaseCodes)
          .values({ baseId, label, secret: Buffer.alloc(0), createdAt: t, updatedAt: t, updatedBy: a.userId })
          .returning(codeInfo)
          .get();
        writeCode(made.id, baseId, code);
        return made;
      });
      return { code: 'ok', info };
    },

    updateCode(a, wipe, baseId, codeId, label, code) {
      const found = guard(a, wipe, baseId);
      if ('code' in found) return found;
      if (!found.codes.some((c) => c.id === codeId)) return { code: 'not_found' };
      if (code !== null && !key) return { code: 'codes_unavailable' };
      const old = codeRow(baseId, codeId)!;
      const t = Math.max(now(), old.updatedAt + 1);
      db.transaction(() => {
        db.update(apiBaseCodes)
          .set({ label, updatedAt: t, updatedBy: a.userId })
          .where(eq(apiBaseCodes.id, codeId))
          .run();
        if (code !== null) writeCode(codeId, baseId, code);
      });
      // der ersetzte Geheimtext soll nicht im WAL stehen bleiben
      if (code !== null) scrub();
      return { code: 'ok', info: codeRow(baseId, codeId)! };
    },

    removeCode(a, wipe, baseId, codeId) {
      const found = guard(a, wipe, baseId);
      if ('code' in found) return found;
      const info = found.codes.find((c) => c.id === codeId);
      if (!info) return { code: 'not_found' };
      db.delete(apiBaseCodes).where(eq(apiBaseCodes.id, codeId)).run();
      scrub();
      return { code: 'ok', info };
    },

    reveal(a, wipe, baseId, codeId, granted) {
      const found = guard(a, wipe, baseId);
      if ('code' in found) return found;
      if (!found.codes.some((c) => c.id === codeId)) return { code: 'not_found' };
      if (!key) return { code: 'codes_unavailable', why: mismatch ? 'unreadable' : 'missing' };
      if (granted && !granted()) return undefined;
      const row = db
        .select({ secret: apiBaseCodes.secret })
        .from(apiBaseCodes)
        .where(and(eq(apiBaseCodes.id, codeId), eq(apiBaseCodes.baseId, baseId)))
        .get();
      const value = row ? openCode(key, codeId, baseId, row.secret) : undefined;
      if (value === undefined) return { code: 'codes_unavailable', why: 'unreadable' };
      db.transaction(() => {
        db.insert(apiBaseCodeViews).values({ codeId, userId: a.userId, at: now() }).run();
        const keep = db
          .select({ id: apiBaseCodeViews.id })
          .from(apiBaseCodeViews)
          .where(eq(apiBaseCodeViews.codeId, codeId))
          .orderBy(desc(apiBaseCodeViews.id))
          .limit(BASE_LIMITS.viewsPerCode)
          .all()
          .map((v) => v.id);
        db.delete(apiBaseCodeViews)
          .where(and(eq(apiBaseCodeViews.codeId, codeId), notInArray(apiBaseCodeViews.id, keep)))
          .run();
      });
      return { code: 'ok', value };
    },

    removeAllOf(userId) {
      const ids = db
        .select({ id: apiBases.id })
        .from(apiBases)
        .where(eq(apiBases.ownerId, userId))
        .all()
        .map((b) => b.id);
      if (ids.length === 0) return { bases: 0, codes: 0 };
      const codes = db.delete(apiBaseCodes).where(inArray(apiBaseCodes.baseId, ids)).run().changes;
      const bases = db.delete(apiBases).where(inArray(apiBases.id, ids)).run().changes;
      scrub();
      return { bases, codes };
    },
  };
}

/**
 * Löscht die geteilten Codes eines Nutzers (`user block`, eigene Verbindung der Kommandozeile): mit `secure_delete`
 * und danach leerem WAL. Basen (Name, Notiz) bleiben, sind für andere aber unsichtbar (gesperrte Nutzer sind keine
 * Teammitglieder). Liefert die Zahl der gelöschten Codes.
 */
export function dropCodesOf(db: Db, userId: number): number {
  db.$client.pragma('secure_delete = ON');
  const ids = db
    .select({ id: apiBases.id })
    .from(apiBases)
    .where(eq(apiBases.ownerId, userId))
    .all()
    .map((b) => b.id);
  if (ids.length === 0) return 0;
  return db.delete(apiBaseCodes).where(inArray(apiBaseCodes.baseId, ids)).run().changes;
}

/** WAL leeren, ohne zu warten (Kommandozeile); `false`, wenn der Dienst es gerade festhält */
export function checkpointNow(db: Db): boolean {
  const client = db.$client;
  try {
    client.pragma('busy_timeout = 0');
    const rows = client.pragma('wal_checkpoint(TRUNCATE)') as { busy?: number }[];
    return rows[0]?.busy !== 1;
  } catch {
    return false;
  }
}

/** Öffnet einen gespeicherten Code probeweise (Wert wird sofort verworfen) */
function probeKey(key: Buffer, row: { id: number; baseId: number; secret: Buffer }): boolean {
  return openCode(key, row.id, row.baseId, row.secret) !== undefined;
}
