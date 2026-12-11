// Ereignisprotokoll der App: dauerhaft in der Datenbank des Kerns (Tabelle `event_log`), je Server begrenzt.
import { and, desc, eq, gt, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { eventLog } from '@rust-companion/core/db/schema.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { EventKind } from '../shared/api.js';

/** Höchstzahl der Einträge je Server (ohne Alarme); ältere fallen weg */
export const KEEP = 2000;
/** Alarme zählen getrennt, damit eine Flut anderer Ereignisse die Raid-Zeitleiste nicht verdrängt */
export const KEEP_ALARMS = 500;
const TEXT_MAX = 200;

export interface JournalEntry {
  id: number;
  relayId: string;
  at: number;
  kind: EventKind;
  text: string;
  /** `type` ist die Unterart (z. B. `death`), der Rest hängt von der Art ab */
  data: Record<string, unknown>;
}

export interface Journal {
  add(e: { relayId: string; kind: EventKind; text: string; data: Record<string, unknown>; at?: number }): JournalEntry;
  /** Ändert Text und/oder Daten eines Eintrags (Daten werden ergänzt) */
  patch(id: number, change: { text?: string; data?: Record<string, unknown> }): JournalEntry | undefined;
  get(id: number): JournalEntry | undefined;
  /**
   * Neueste zuerst, nach Zeit (`at`), bei gleicher Zeit nach ID; `relayId` fehlt: alle Server.
   * `before`: ID des letzten schon gezeigten Eintrags, es folgen die in dieser Reihenfolge dahinter.
   */
  list(q: { relayId?: string; kinds?: EventKind[]; before?: number; limit: number }): {
    entries: JournalEntry[];
    more: boolean;
  };
  /** Zahl der Einträge dieser Art mit größerer ID */
  countAfter(kind: EventKind, id: number): number;
  /** Jüngster Eintrag dieser Art (alle Server) */
  latest(kind: EventKind): JournalEntry | undefined;
}

export function createJournal(opts: { db: Db; now: () => number; keep?: number; keepAlarms?: number }): Journal {
  const { db, now } = opts;
  const keep = opts.keep ?? KEEP;
  const keepAlarms = opts.keepAlarms ?? KEEP_ALARMS;
  const entry = (row: typeof eventLog.$inferSelect): JournalEntry => ({ ...row, kind: row.kind as EventKind });
  const get = (id: number) => {
    const row = db.select().from(eventLog).where(eq(eventLog.id, id)).get();
    return row && entry(row);
  };
  /**
   * Zähler und jüngster Eintrag je Art: die Oberfläche fragt sie alle 5 s (und bei jeder Meldung). Gemerkt, bis das
   * Protokoll sich ändert; alle Schreibzugriffe auf `event_log` laufen über dieses Objekt (RCP-0045).
   */
  const memo = new Map<string, unknown>();
  const cached = <T>(key: string, load: () => T): T => {
    if (!memo.has(key)) {
      if (memo.size >= 50) memo.clear();
      memo.set(key, load());
    }
    return memo.get(key) as T;
  };

  return {
    add(e) {
      memo.clear();
      const row = db
        .insert(eventLog)
        .values({
          relayId: e.relayId,
          at: e.at ?? now(),
          kind: e.kind,
          text: printable(e.text, TEXT_MAX),
          data: e.data,
        })
        .returning()
        .get();
      // Alarme und übrige Ereignisse getrennt: der Eintrag an der Stelle der Grenze (von neu nach alt)
      // und alles Ältere dieser Gruppe und dieses Servers fällt weg
      const group = and(
        eq(eventLog.relayId, e.relayId),
        e.kind === 'alarm' ? eq(eventLog.kind, 'alarm') : ne(eventLog.kind, 'alarm'),
      );
      const cut = db
        .select({ id: eventLog.id })
        .from(eventLog)
        .where(group)
        .orderBy(desc(eventLog.id))
        .limit(1)
        .offset(e.kind === 'alarm' ? keepAlarms : keep)
        .get();
      if (cut) {
        db.delete(eventLog)
          .where(and(group, lte(eventLog.id, cut.id)))
          .run();
      }
      return entry(row);
    },
    patch(id, change) {
      const old = get(id);
      if (!old) return undefined;
      memo.clear();
      db.update(eventLog)
        .set({
          text: change.text === undefined ? old.text : printable(change.text, TEXT_MAX),
          data: { ...old.data, ...change.data },
        })
        .where(eq(eventLog.id, id))
        .run();
      return get(id);
    },
    get,
    list(q) {
      // Blättern über (Zeit, ID); ist der Eintrag inzwischen gelöscht, bleibt die ID als Grenze
      const from = q.before === undefined ? undefined : get(q.before);
      const older =
        q.before === undefined
          ? undefined
          : from
            ? or(lt(eventLog.at, from.at), and(eq(eventLog.at, from.at), lt(eventLog.id, from.id)))
            : lt(eventLog.id, q.before);
      const rows = db
        .select()
        .from(eventLog)
        .where(
          and(
            q.relayId === undefined ? undefined : eq(eventLog.relayId, q.relayId),
            q.kinds && q.kinds.length > 0 ? inArray(eventLog.kind, q.kinds) : undefined,
            older,
          ),
        )
        .orderBy(desc(eventLog.at), desc(eventLog.id))
        .limit(q.limit + 1)
        .all();
      return { entries: rows.slice(0, q.limit).map(entry), more: rows.length > q.limit };
    },
    countAfter(kind, id) {
      return cached(
        `count:${kind}:${id}`,
        () =>
          db
            .select({ n: sql<number>`count(*)` })
            .from(eventLog)
            .where(and(eq(eventLog.kind, kind), gt(eventLog.id, id)))
            .get()?.n ?? 0,
      );
    },
    latest(kind) {
      const row = cached(`latest:${kind}`, () =>
        db.select().from(eventLog).where(eq(eventLog.kind, kind)).orderBy(desc(eventLog.id)).limit(1).get(),
      );
      // eine Kopie: der gemerkte Eintrag bleibt, wie er in der Datenbank steht
      return row && entry(structuredClone(row));
    },
  };
}
