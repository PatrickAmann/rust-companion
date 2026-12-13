// Eigene Marker und Zonen der Karte: dauerhaft in der Tabelle `map_items` des Kerns, je Server und Wipe.
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { mapItems } from '@rust-companion/core/db/schema.js';
import type { ActionResult, MapItemResult } from '../shared/api.js';
import { gridLabel } from '../shared/mapgeo.js';
import {
  ITEM_COLORS,
  ITEM_ICONS,
  ITEM_KINDS,
  ITEMS_MAX,
  itemCenter,
  parseItemInput,
  type ItemColor,
  type ItemIcon,
  type ItemKind,
  type MapItem,
  type MapItemInput,
} from '../shared/mapitems.js';

type Row = typeof mapItems.$inferSelect;

/** Karte, zu der die Einträge gehören */
export interface ItemScope {
  relayId: string;
  wipe: string;
  mapSize: number;
}

export interface MapItems {
  list(scope: ItemScope): MapItem[];
  /**
   * Legt an (`id` = `null`) oder ändert; `input` kommt ungeprüft von der Oberfläche. `expected` ist der Stand
   * (`updatedAt`), den die Oberfläche bearbeitet hat: weicht er ab, wurde der Eintrag inzwischen geändert.
   */
  save(scope: ItemScope, id: number | null, input: unknown, expected?: number | null): MapItemResult;
  remove(scope: ItemScope, id: number): ActionResult;
  /** Prüft eine Änderung an Eintrag `id` ohne zu speichern (Wechsel ins Team, RCP-0054) */
  check(scope: ItemScope, id: number, input: unknown): { ok: true; item: MapItemInput } | { ok: false; text: string };
}

export function createMapItems(opts: { db: Db; now: () => number }): MapItems {
  const { db, now } = opts;
  const within = (s: ItemScope) => and(eq(mapItems.relayId, s.relayId), eq(mapItems.wipe, s.wipe));

  /** Zeilen mit unbekannter Art, Farbe oder unbekanntem Symbol (fremde Hand an der Datenbank) fallen weg bzw. zurück */
  function toItem(row: Row, mapSize: number): MapItem | undefined {
    if (!(ITEM_KINDS as readonly string[]).includes(row.kind)) return undefined;
    const kind = row.kind as ItemKind;
    if (kind === 'rect' && (row.x2 === null || row.y2 === null)) return undefined;
    if (kind === 'circle' && row.radius === null) return undefined;
    const base = {
      x: row.x,
      y: row.y,
      x2: kind === 'rect' ? row.x2 : null,
      y2: kind === 'rect' ? row.y2 : null,
    };
    const c = itemCenter(base);
    return {
      id: row.id,
      kind,
      name: row.name,
      note: row.note,
      color: Object.hasOwn(ITEM_COLORS, row.color) ? (row.color as ItemColor) : 'red',
      icon: (ITEM_ICONS as readonly string[]).includes(row.icon) ? (row.icon as ItemIcon) : 'pin',
      ...base,
      radius: kind === 'circle' ? row.radius : null,
      // lokal liegt nur „nur ich“; Team-Einträge liegen am Companion-Server (RCP-0054)
      visibility: 'own',
      grid: gridLabel(c.x, c.y, mapSize) ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  return {
    list(scope) {
      return db
        .select()
        .from(mapItems)
        .where(within(scope))
        .orderBy(asc(mapItems.id))
        .all()
        .map((r) => toItem(r, scope.mapSize))
        .filter((i): i is MapItem => i !== undefined);
    },
    save(scope, id, input, expected) {
      const parsed = parseItemInput(input, scope.mapSize);
      if (!parsed.ok) return parsed;
      const t = now();
      if (id === null) {
        const count =
          db
            .select({ n: sql<number>`count(*)` })
            .from(mapItems)
            .where(within(scope))
            .get()?.n ?? 0;
        if (count >= ITEMS_MAX) {
          return { ok: false, text: `Mehr als ${ITEMS_MAX} Marker und Zonen je Karte gehen nicht.` };
        }
        const row = db
          .insert(mapItems)
          .values({ relayId: scope.relayId, wipe: scope.wipe, ...parsed.item, createdAt: t, updatedAt: t })
          .returning()
          .get();
        return { ok: true, item: toItem(row, scope.mapSize)! };
      }
      const old = db
        .select()
        .from(mapItems)
        .where(and(within(scope), eq(mapItems.id, id)))
        .get();
      if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
      // die Art eines Eintrags bleibt, wie sie ist
      if (old.kind !== parsed.item.kind) return { ok: false, text: 'Ungültige Eingabe.' };
      if (expected !== undefined && expected !== null && expected !== old.updatedAt) {
        return {
          ok: false,
          stale: true,
          text: 'Der Eintrag wurde inzwischen geändert. Das Formular zeigt den neuen Stand.',
        };
      }
      const row = db
        .update(mapItems)
        // jede Änderung bekommt einen neuen Stand, auch zwei in derselben Millisekunde
        .set({ ...parsed.item, updatedAt: Math.max(t, old.updatedAt + 1) })
        .where(eq(mapItems.id, id))
        .returning()
        .get();
      return { ok: true, item: toItem(row, scope.mapSize)! };
    },
    check(scope, id, input) {
      const parsed = parseItemInput(input, scope.mapSize);
      if (!parsed.ok) return parsed;
      const old = db
        .select()
        .from(mapItems)
        .where(and(within(scope), eq(mapItems.id, id)))
        .get();
      if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
      if (old.kind !== parsed.item.kind) return { ok: false, text: 'Ungültige Eingabe.' };
      return parsed;
    },
    remove(scope, id) {
      const done = db
        .delete(mapItems)
        .where(and(within(scope), eq(mapItems.id, id)))
        .returning({ id: mapItems.id })
        .all();
      return done.length > 0 ? { ok: true } : { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
    },
  };
}
