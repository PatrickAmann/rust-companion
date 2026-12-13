// Im Team geteilte Marker und Zonen der Karte (RCP-0054, Companion-Server). Je Eintrag ein Besitzer (Nutzer), ein
// Rust-Server (Relay-ID) und eine Wipe-Kennung (`Seed:Größe:Wipe-Zeit`, von der App aus der Serverinfo ihrer
// Rust+-Verbindung gemeldet, vom Server nicht prüfbar: sie trennt nur Datensätze).
//
// Sichtbar sind für einen Nutzer auf einem Rust-Server und Wipe: seine Einträge und die seiner aktuellen
// Teammitglieder (`teams.teammates`, 30 Tage, mit Veto durch Dritte). Ändern und Löschen: eigene immer, fremde nur
// mit „frischer“ Beziehung zum Besitzer (beide Meldungen höchstens 24 h alt). Fremde und unbekannte Einträge
// antworten gleich. „Früherer Wipe“ heißt je Besitzer: die Wipe-Kennung des Eintrags ist nicht die, die sein Besitzer
// zuletzt für diesen Rust-Server gemeldet hat. So blendet eine falsche Kennung nur die eigenen Einträge aus, nie die
// anderer. Notizen sind Freitext des Teams: nie im Log (dieses Modul loggt nichts).
//
// Grenzen und Prüfungen wie in der App (`apps/desktop/src/shared/mapitems.ts`; ein Test hält beide gleich), nur dass
// zu lange Texte und Werte außerhalb der Grenzen abgelehnt statt gekürzt werden.
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { apiMapItems, apiMapWipes } from '@rust-companion/core/db/schema.js';
import type { Teams } from './teams.js';

const DAY = 24 * 3_600_000;

export const MAP_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'white'] as const;
export const MAP_ICONS = ['pin', 'home', 'flag', 'star', 'skull', 'box', 'eye', 'swords', 'target', 'pick'] as const;
export const MAP_KINDS = ['marker', 'circle', 'rect'] as const;
export type MapKind = (typeof MAP_KINDS)[number];

export const MAP_LIMITS = {
  name: 40,
  note: 300,
  radiusMin: 10,
  radiusMax: 2000,
  sideMin: 10,
  /** geteilte Einträge je Nutzer, Rust-Server und Wipe (wie lokal in der App) */
  perWipe: 200,
  /** geteilte Einträge je Nutzer insgesamt (über alle Server und Wipes; Schutz vor erfundenen Relay-IDs) */
  perUser: 600,
  /** Rust-Server mit eigenen geteilten Einträgen je Nutzer */
  servers: 3,
};
/** Einträge früherer Wipes (je Besitzer) werden so lange nach dessen Wechsel gelöscht */
export const MAP_OLD_WIPE_MS = 30 * DAY;
/** Einträge eines Nutzers, der die Karte dieses Rust-Servers so lange nicht abgerufen hat, werden gelöscht */
export const MAP_IDLE_MS = 90 * DAY;
/** Kennung `Seed:Größe:Wipe-Zeit` wie `wipeKey` der App; die Größe begrenzt die Koordinaten */
export const WIPE_RE = /^-?\d{1,20}:(\d{1,6}):-?\d{1,13}$/;

export type MapFields = {
  kind: MapKind;
  name: string;
  note: string;
  color: (typeof MAP_COLORS)[number];
  icon: (typeof MAP_ICONS)[number];
  x: number;
  y: number;
  x2: number | null;
  y2: number | null;
  radius: number | null;
};

export type MapRow = typeof apiMapItems.$inferSelect;

/**
 * Teile der Wipe-Kennung (Nacharbeit RCP-0055); `complete`: Seed, Größe und Wipe-Zeit ungleich 0 (die Größe größer 0,
 * die Wipe-Zeit größer 0). `undefined` bei unbrauchbarer Kennung.
 */
export function wipeParts(wipe: string): { seed: string; size: number; wipeAt: number; complete: boolean } | undefined {
  const m = /^(-?\d{1,20}):(\d{1,6}):(-?\d{1,13})$/.exec(wipe);
  if (!m) return undefined;
  const seed = m[1]!;
  const size = Number(m[2]);
  const wipeAt = Number(m[3]);
  return { seed, size, wipeAt, complete: !/^-?0+$/.test(seed) && size > 0 && wipeAt > 0 };
}

/** Kartengröße aus der Wipe-Kennung; `undefined` bei unbrauchbarer Kennung */
export function wipeSize(wipe: string): number | undefined {
  const m = WIPE_RE.exec(wipe);
  const size = m ? Number(m[1]) : NaN;
  return size >= 1 && size <= 100_000 ? size : undefined;
}

/** Steuerzeichen raus, Leerraum zusammengefasst (wie `cleanText` der App), ohne zu kürzen; RCP-0055 nutzt es mit */
export function clean(value: string, multiline: boolean): string {
  const text = multiline
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
    : value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ');
  return text.trim();
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round = (v: number) => Math.round(v * 10) / 10;
const inside = (x: number, y: number, size: number) => x >= 0 && x <= size && y >= 0 && y <= size;
const length = (text: string) => [...text].length;

/** Prüft die Felder eines Eintrags gegen die Kartengröße; liefert die bereinigten Felder oder den Grund */
export function parseMapFields(
  raw: Record<string, unknown>,
  size: number,
): { ok: true; fields: MapFields } | { ok: false; text: string } {
  const bad = (text: string) => ({ ok: false as const, text });
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(MAP_KINDS as readonly string[]).includes(kind)) {
    return bad('„kind“: marker, circle oder rect');
  }
  if (typeof raw.name !== 'string' || raw.name.length > 10 * MAP_LIMITS.name) return bad('„name“ muss Text sein');
  const name = clean(raw.name, false);
  if (!name) return bad('„name“ fehlt');
  if (length(name) > MAP_LIMITS.name) return bad(`„name“: höchstens ${MAP_LIMITS.name} Zeichen`);
  const rawNote = raw.note ?? '';
  if (typeof rawNote !== 'string' || rawNote.length > 10 * MAP_LIMITS.note) return bad('„note“ muss Text sein');
  const note = clean(rawNote, true);
  if (length(note) > MAP_LIMITS.note) return bad(`„note“: höchstens ${MAP_LIMITS.note} Zeichen`);
  const color = raw.color;
  if (typeof color !== 'string' || !(MAP_COLORS as readonly string[]).includes(color)) {
    return bad('„color“: unbekannte Farbe');
  }
  const icon = raw.icon ?? 'pin';
  if (typeof icon !== 'string' || !(MAP_ICONS as readonly string[]).includes(icon)) {
    return bad('„icon“: unbekanntes Symbol');
  }
  if (!finite(raw.x) || !finite(raw.y) || !inside(raw.x, raw.y, size)) return bad('Position außerhalb der Karte');
  const base = {
    kind: kind as MapKind,
    name,
    note,
    color: color as MapFields['color'],
    icon: icon as MapFields['icon'],
  };
  const none = (v: unknown) => v === undefined || v === null;
  if (kind === 'marker') {
    if (!none(raw.x2) || !none(raw.y2) || !none(raw.radius)) return bad('Ein Marker hat weder Ecke noch Radius');
    return { ok: true, fields: { ...base, x: round(raw.x), y: round(raw.y), x2: null, y2: null, radius: null } };
  }
  if (kind === 'circle') {
    if (!none(raw.x2) || !none(raw.y2)) return bad('Ein Kreis hat keine zweite Ecke');
    if (!finite(raw.radius) || raw.radius < MAP_LIMITS.radiusMin || raw.radius > MAP_LIMITS.radiusMax) {
      return bad(`„radius“: ${MAP_LIMITS.radiusMin} bis ${MAP_LIMITS.radiusMax} m`);
    }
    return {
      ok: true,
      fields: { ...base, x: round(raw.x), y: round(raw.y), x2: null, y2: null, radius: round(raw.radius) },
    };
  }
  if (!none(raw.radius)) return bad('Ein Rechteck hat keinen Radius');
  if (!finite(raw.x2) || !finite(raw.y2) || !inside(raw.x2, raw.y2, size)) return bad('Zone außerhalb der Karte');
  const [x, x2] = (raw.x <= raw.x2 ? [raw.x, raw.x2] : [raw.x2, raw.x]).map(round) as [number, number];
  const [y, y2] = (raw.y <= raw.y2 ? [raw.y, raw.y2] : [raw.y2, raw.y]).map(round) as [number, number];
  if (x2 - x < MAP_LIMITS.sideMin || y2 - y < MAP_LIMITS.sideMin) {
    return bad(`Die Zone muss mindestens ${MAP_LIMITS.sideMin} m breit und hoch sein`);
  }
  return { ok: true, fields: { ...base, x, y, x2, y2, radius: null } };
}

/** Sicht eines Nutzers auf einen Rust-Server: sichtbare und änderbare Besitzer samt Namen (RCP-0055 nutzt sie mit) */
export interface MapAccess {
  userId: number;
  relayId: string;
  visible: Set<number>;
  writable: Set<number>;
  /** Name im Spiel je sichtbarem Teammitglied (aus dessen eigener Meldung) */
  names: Map<number, string>;
}

export type MapChange =
  | { code: 'ok'; row: MapRow }
  | { code: 'not_found' }
  | { code: 'bad_request'; text: string }
  | { code: 'changed'; row: MapRow }
  | { code: 'stale_team'; owner: string }
  | { code: 'too_many'; text: string }
  | { code: 'too_many_servers' };

export interface SharedMap {
  /** Sicht des Nutzers auf den Rust-Server (ohne Prüfung der eigenen Meldung; das tut die API) */
  access(userId: number, relayId: string): MapAccess;
  /**
   * Eintrag `id`, wenn er für die Sicht auf diesem Server und Wipe sichtbar ist (sonst `undefined`, gleich für fremde
   * und unbekannte), samt „änderbar“. Schnittstelle für RCP-0055 (Basen verknüpfen einen geteilten Marker).
   */
  visibleItem(a: MapAccess, wipe: string, id: number): { row: MapRow; writable: boolean } | undefined;
  /** Alle sichtbaren Einträge auf diesem Server und Wipe, älteste zuerst */
  list(a: MapAccess, wipe: string): MapRow[];
  /** Zahl der eigenen Einträge auf diesem Server und Wipe */
  ownCount(userId: number, relayId: string, wipe: string): number;
  create(a: MapAccess, wipe: string, fields: MapFields): MapChange;
  update(a: MapAccess, wipe: string, id: number, fields: MapFields, expected: number): MapChange;
  remove(a: MapAccess, wipe: string, id: number, expected: number | undefined): MapChange;
  /**
   * Merkt die gemeldete Wipe-Kennung des Nutzers für diesen Server; nur eine vollständige mit größerer Wipe-Zeit ersetzt
   * die gemerkte (Nacharbeit RCP-0055)
   */
  seen(userId: number, relayId: string, wipe: string): void;
  /** Löscht Einträge früherer Wipes (je Besitzer, nach 30 Tagen) und lange nicht abgerufene; höchstens stündlich */
  cleanup(force?: boolean): number;
}

export function createSharedMap(opts: { db: Db; teams: Teams; now?: () => number }): SharedMap {
  const { db, teams } = opts;
  const now = opts.now ?? Date.now;
  let cleaned = -Infinity;

  /** Zuletzt gemeldete Wipe-Kennung je Besitzer auf diesem Server */
  const latest = (relayId: string, owners: number[]): Map<number, string> => {
    if (owners.length === 0) return new Map();
    const rows = db
      .select({ userId: apiMapWipes.userId, wipe: apiMapWipes.wipe })
      .from(apiMapWipes)
      .where(and(eq(apiMapWipes.relayId, relayId), inArray(apiMapWipes.userId, owners)))
      .all();
    return new Map(rows.map((r) => [r.userId, r.wipe]));
  };
  /** Gilt der Eintrag für seinen Besitzer noch (kein früherer Wipe)? Ohne gemeldete Kennung: ja */
  const current = (row: MapRow, wipes: Map<number, string>) => {
    const w = wipes.get(row.ownerId);
    return w === undefined || w === row.wipe;
  };
  const rowsOf = (a: MapAccess, wipe: string): MapRow[] => {
    const owners = [...a.visible];
    const rows = db
      .select()
      .from(apiMapItems)
      .where(and(eq(apiMapItems.relayId, a.relayId), eq(apiMapItems.wipe, wipe), inArray(apiMapItems.ownerId, owners)))
      .orderBy(asc(apiMapItems.id))
      .all();
    const wipes = latest(a.relayId, owners);
    return rows.filter((r) => current(r, wipes));
  };
  const count = (where: ReturnType<typeof and>) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(apiMapItems)
      .where(where)
      .get()?.n ?? 0;

  function visibleItem(a: MapAccess, wipe: string, id: number) {
    const row = db.select().from(apiMapItems).where(eq(apiMapItems.id, id)).get();
    if (!row || row.relayId !== a.relayId || row.wipe !== wipe || !a.visible.has(row.ownerId)) return undefined;
    if (!current(row, latest(a.relayId, [row.ownerId]))) return undefined;
    return { row, writable: a.writable.has(row.ownerId) };
  }

  /** Gemeinsame Prüfung von Ändern und Löschen: sichtbar, änderbar, Stand */
  function guard(a: MapAccess, wipe: string, id: number, expected: number | undefined): MapChange | MapRow {
    const found = visibleItem(a, wipe, id);
    if (!found) return { code: 'not_found' };
    if (!found.writable) return { code: 'stale_team', owner: a.names.get(found.row.ownerId) ?? 'Teammitglied' };
    if (expected !== undefined && expected !== found.row.updatedAt) return { code: 'changed', row: found.row };
    return found.row;
  }

  return {
    access(userId, relayId) {
      const mates = teams.teammates(userId, relayId).filter((m) => m.userId !== null);
      const fresh = new Set(
        teams.teammates(userId, relayId, { fresh: true }).flatMap((m) => (m.userId === null ? [] : [m.userId])),
      );
      return {
        userId,
        relayId,
        visible: new Set([userId, ...mates.map((m) => m.userId!)]),
        writable: new Set([userId, ...mates.map((m) => m.userId!).filter((id) => fresh.has(id))]),
        names: new Map(mates.map((m) => [m.userId!, m.name || 'Teammitglied'])),
      };
    },
    visibleItem,
    list: rowsOf,
    ownCount: (userId, relayId, wipe) =>
      count(and(eq(apiMapItems.ownerId, userId), eq(apiMapItems.relayId, relayId), eq(apiMapItems.wipe, wipe))),
    create(a, wipe, fields) {
      if (
        count(and(eq(apiMapItems.ownerId, a.userId), eq(apiMapItems.relayId, a.relayId), eq(apiMapItems.wipe, wipe))) >=
        MAP_LIMITS.perWipe
      ) {
        return {
          code: 'too_many',
          text: `Mehr als ${MAP_LIMITS.perWipe} geteilte Marker und Zonen je Karte gehen nicht`,
        };
      }
      if (count(eq(apiMapItems.ownerId, a.userId)) >= MAP_LIMITS.perUser) {
        return {
          code: 'too_many',
          text: `Mehr als ${MAP_LIMITS.perUser} geteilte Marker und Zonen insgesamt gehen nicht`,
        };
      }
      const relays = db
        .selectDistinct({ relayId: apiMapItems.relayId })
        .from(apiMapItems)
        .where(eq(apiMapItems.ownerId, a.userId))
        .all()
        .map((r) => r.relayId);
      if (!relays.includes(a.relayId) && relays.length >= MAP_LIMITS.servers) return { code: 'too_many_servers' };
      const t = now();
      const row = db
        .insert(apiMapItems)
        .values({
          ownerId: a.userId,
          relayId: a.relayId,
          wipe,
          ...fields,
          createdAt: t,
          updatedAt: t,
          updatedBy: a.userId,
        })
        .returning()
        .get();
      return { code: 'ok', row };
    },
    update(a, wipe, id, fields, expected) {
      const old = guard(a, wipe, id, expected);
      if ('code' in old) return old;
      // die Art eines Eintrags bleibt, wie sie ist (wie in der App)
      if (old.kind !== fields.kind)
        return { code: 'bad_request', text: 'Die Art eines Eintrags lässt sich nicht ändern' };
      const row = db
        .update(apiMapItems)
        // jede Änderung bekommt einen neuen Stand, auch zwei in derselben Millisekunde
        .set({ ...fields, updatedAt: Math.max(now(), old.updatedAt + 1), updatedBy: a.userId })
        .where(and(eq(apiMapItems.id, id), eq(apiMapItems.updatedAt, old.updatedAt)))
        .returning()
        .get();
      return row ? { code: 'ok', row } : { code: 'not_found' };
    },
    remove(a, wipe, id, expected) {
      const old = guard(a, wipe, id, expected);
      if ('code' in old) return old;
      db.delete(apiMapItems).where(eq(apiMapItems.id, id)).run();
      return { code: 'ok', row: old };
    },
    seen(userId, relayId, wipe) {
      const t = now();
      const row = db
        .select()
        .from(apiMapWipes)
        .where(and(eq(apiMapWipes.userId, userId), eq(apiMapWipes.relayId, relayId)))
        .get();
      // Nacharbeit RCP-0055: eine unvollständige Kennung (Seed, Größe oder Wipe-Zeit 0) ändert nichts, eine ältere
      // (Wipe-Zeit nicht größer als die gemerkte) auch nicht: die gemerkte Kennung geht nie zurück
      const next = wipeParts(wipe);
      if (!row) {
        if (next?.complete) {
          db.insert(apiMapWipes).values({ userId, relayId, wipe, since: t, seenAt: t }).onConflictDoNothing().run();
        }
        return;
      }
      const old = wipeParts(row.wipe);
      const newer = next?.complete === true && (!old?.complete || next.wipeAt > old.wipeAt);
      if (row.wipe !== wipe && newer) {
        db.update(apiMapWipes)
          .set({ wipe, since: t, seenAt: t, basesFirst: null })
          .where(eq(apiMapWipes.id, row.id))
          .run();
      } else if (t - row.seenAt >= 10 * 60_000 || t < row.seenAt) {
        db.update(apiMapWipes).set({ seenAt: t }).where(eq(apiMapWipes.id, row.id)).run();
      }
    },
    cleanup(force = false) {
      const t = now();
      if (!force && t - cleaned < 3_600_000 && t >= cleaned) return 0;
      cleaned = t;
      let removed = 0;
      // je Besitzer: Einträge anderer Wipes, wenn seine aktuelle Kennung seit 30 Tagen gilt
      for (const w of db
        .select()
        .from(apiMapWipes)
        .where(lte(apiMapWipes.since, t - MAP_OLD_WIPE_MS))
        .all()) {
        removed += db
          .delete(apiMapItems)
          .where(
            and(eq(apiMapItems.ownerId, w.userId), eq(apiMapItems.relayId, w.relayId), ne(apiMapItems.wipe, w.wipe)),
          )
          .run().changes;
      }
      // lange nicht abgerufen: alle Einträge dieses Besitzers auf diesem Server samt Merker
      for (const w of db
        .select()
        .from(apiMapWipes)
        .where(lte(apiMapWipes.seenAt, t - MAP_IDLE_MS))
        .all()) {
        removed += db
          .delete(apiMapItems)
          .where(and(eq(apiMapItems.ownerId, w.userId), eq(apiMapItems.relayId, w.relayId)))
          .run().changes;
        db.delete(apiMapWipes).where(eq(apiMapWipes.id, w.id)).run();
      }
      return removed;
    },
  };
}

/** Marke „nichts geändert“: Hash über die Antwort, wie der Nutzer sie sieht (verrät nichts Unsichtbares) */
export function mapRev(items: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(items)).digest('base64url').slice(0, 22);
}
