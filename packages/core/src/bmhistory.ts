// Verlauf getrackter Spieler (RCP-0041, in den Kern gezogen mit RCP-0051): aus jedem erfolgreichen
// Battlemetrics-Abruf je getracktem Spieler aneinander anschließende Abschnitte „online“ oder „offline“ in
// `bm_observed`. Nutzt der Bot (rund um die Uhr); die Desktop-App hat seit RCP-0061 keinen eigenen Verlauf mehr.
import { and, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm';
import type { BmSnapshot } from './bm.js';
import type { Db } from './db/index.js';
import { bmObserved, bmTracked } from './db/schema.js';

/** Liegen zwei Abrufe höchstens so weit auseinander, schließt die Beobachtung lückenlos an */
export const GAP_MS = 5 * 60_000;
/** Aufbewahrung des Verlaufs */
export const KEEP_DAYS = 90;
/**
 * So weit darf die Uhr seit der letzten bekannten Zeit (letzte Beobachtung, letzter Takt) vorgerückt sein, damit die
 * Aufbewahrung löscht. Springt sie weiter (verstellte Uhr, sehr langer Ruhezustand), löscht dieser Lauf nichts.
 */
export const PLAUSIBLE_MS = 7 * 24 * 3_600_000;
const DAY = 24 * 3_600_000;
/**
 * Standard des Bots für `confirmMs`: so lange müssen erfolgreiche Abrufe jenseits der glaubwürdigen Zeit ohne
 * Rücksprung weiterlaufen, bis sie gilt (RCP-0051, Nacharbeit)
 */
export const CONFIRM_MS = 24 * 3_600_000;

export interface BmSection {
  online: boolean;
  /** ms seit Epoche */
  start: number;
  end: number;
}

/** Letzter Login und Online-Zeit eines Spielers aus dem Verlauf (RCP-0053) */
export interface BmSummary {
  /** Beginn des jüngsten Abschnitts „online“ (ms seit Epoche); `null`: nie online gesehen */
  lastLogin: number | null;
  /** Online-Zeit ab `from` (ms) */
  onlineMs: number;
}

/**
 * Beginn der Woche von `t` (Montag 0 Uhr) in der Zeitzone (RCP-0053, Spalte „Diese Woche“). Über eine
 * Zeitumstellung am Montag um Mitternacht hinweg genau genug (die Umstellung liegt in Europa sonntags).
 */
export function weekStart(t: number, timeZone: string): number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  });
  const parts = (ms: number) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, x.value]));
    return {
      y: Number(p.year),
      m: Number(p.month),
      d: Number(p.day),
      local: Date.UTC(
        Number(p.year),
        Number(p.month) - 1,
        Number(p.day),
        Number(p.hour),
        Number(p.minute),
        Number(p.second),
      ),
      weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday ?? ''),
    };
  };
  const offset = (ms: number) => parts(ms).local - (ms - (((ms % 1000) + 1000) % 1000));
  const p = parts(t);
  const midnight = Date.UTC(p.y, p.m - 1, p.d - Math.max(0, p.weekday));
  return midnight - offset(midnight - offset(t));
}

export interface BmHistory {
  /** Schreibt den Stand aller getrackten Spieler aus einem erfolgreichen Abruf als Abschnitte fort */
  record(s: BmSnapshot): void;
  /** Letzter Login und Online-Zeit ab `from` je Spieler auf einem Battlemetrics-Server (RCP-0053) */
  summary(ids: string[], bmId: string, from: number, floors?: Map<string, number>): Map<string, BmSummary>;
  /** Ist `t` eine glaubwürdige Zeit? Rückt die bekannte Zeit dann vor. */
  plausible(t: number): boolean;
  /** Löscht Abschnitte älter als `KEEP_DAYS`, höchstens einmal am Tag und nur bei glaubwürdiger Zeit; `true`, wenn gelaufen */
  prune(): boolean;
  /** Löscht den Verlauf von Spielern, die in keiner Gruppe mehr stehen */
  dropOrphans(): void;
  /**
   * Abschnitte eines Spielers auf einem Battlemetrics-Server, die nach `from` enden, nach Beginn geordnet; bei mehr als
   * `max` die jüngsten `max` (`truncated`)
   */
  sections(playerId: string, bmId: string, from: number, max: number): { sections: BmSection[]; truncated: boolean };
}

export function createBmHistory(opts: {
  db: Db;
  now: () => number;
  /**
   * Läuft der Prozess dauerhaft (Bot), bliebe `plausible` nach einer Pause über `PLAUSIBLE_MS` bis zum Neustart falsch
   * und die Aufbewahrung liefe nie. Mit `confirmMs` gilt eine neue Zeit, sobald erfolgreiche Abrufe so lange ohne
   * Rücksprung jenseits der bekannten Zeit weitergelaufen sind. Ohne Angabe (so nutzte es die Desktop-App bis RCP-0061,
   * die oft neu startete und dabei die Zeit aus `bm_observed` übernahm) nie: dann schützt der Lauf vor jeder
   * vorgestellten Uhr.
   */
  confirmMs?: number;
}): BmHistory {
  const { db, now, confirmMs } = opts;
  let lastPrune = -Infinity;
  /** Letzte Zeit, der das Modul traut: größtes Ende einer Beobachtung, danach in Schritten bis `PLAUSIBLE_MS` */
  let trusted: number | null =
    db
      .select({ end: sql<number | null>`max(${bmObserved.end})` })
      .from(bmObserved)
      .get()?.end ?? null;

  /** Erster erfolgreicher Abruf jenseits von `trusted + PLAUSIBLE_MS` (Kandidat für eine neue bekannte Zeit) */
  let candidate: number | undefined;
  /**
   * Bestätigt eine neue Zeit nach erfolgreichen Abrufen (nur mit `confirmMs`). Ein Sprung der Uhr, der vor Ablauf
   * berichtigt wird, löscht so nichts; ein Neustart übernähme die neue Zeit ohnehin sofort (größtes Ende in
   * `bm_observed`).
   */
  function confirm(at: number): void {
    if (confirmMs === undefined) return;
    if (trusted === null || at <= trusted + PLAUSIBLE_MS) {
      candidate = undefined;
      return;
    }
    if (candidate === undefined || at < candidate) candidate = at;
    else if (at - candidate >= confirmMs) {
      trusted = at;
      candidate = undefined;
    }
  }

  function plausible(t: number): boolean {
    if (trusted !== null && t > trusted + PLAUSIBLE_MS) return false;
    trusted = Math.max(trusted ?? t, t);
    return true;
  }

  return {
    plausible,

    record(s) {
      // RCP-0053: mit `tracked` nur die Spieler, die auf diesem Battlemetrics-Server getrackt sind
      const ids = [
        ...new Set(
          s.tracked ??
            db
              .select({ id: bmTracked.bmPlayerId })
              .from(bmTracked)
              .all()
              .map((r) => r.id),
        ),
      ];
      const here = new Map(s.players.map((p) => [p.id, p]));
      db.transaction((tx) => {
        for (const id of ids) {
          const p = here.get(id);
          const online = p !== undefined;
          const last = tx
            .select()
            .from(bmObserved)
            // Abschnitte, die erst nach jetzt beginnen (die Uhr stand einmal vor), bleiben außen vor
            .where(and(eq(bmObserved.bmPlayerId, id), eq(bmObserved.bmId, s.bmId), lte(bmObserved.start, s.at)))
            .orderBy(sql`${bmObserved.end} desc, ${bmObserved.id} desc`)
            .limit(1)
            .get();
          // zurückgestellte Uhr: den Abschnitt bei jetzt kappen und von hier weiterschreiben
          if (last && last.end > s.at) {
            tx.update(bmObserved).set({ end: s.at }).where(eq(bmObserved.id, last.id)).run();
            last.end = s.at;
          }
          const joined = last !== undefined && s.at - last.end <= GAP_MS;
          if (joined && last.online === online) {
            tx.update(bmObserved).set({ end: s.at }).where(eq(bmObserved.id, last.id)).run();
            continue;
          }
          let start = s.at;
          if (joined) {
            // Wechsel zwischen zwei Abrufen: den Sitzungsbeginn von Battlemetrics nur, wenn er in diese Lücke fällt
            if (p?.known && p.since > last.end && p.since <= s.at) start = p.since;
            tx.update(bmObserved).set({ end: start }).where(eq(bmObserved.id, last.id)).run();
          }
          tx.insert(bmObserved).values({ bmId: s.bmId, bmPlayerId: id, online, start, end: s.at }).run();
        }
      });
      confirm(s.at);
    },

    summary(ids, bmId, from, floors) {
      const out = new Map<string, BmSummary>();
      if (ids.length === 0) return out;
      const t = now();
      const floor = (id: string) => floors?.get(id) ?? 0;
      for (const id of ids) out.set(id, { lastLogin: null, onlineMs: 0 });
      const lowest = Math.min(...ids.map(floor));
      // Nacharbeit RCP-0053: nur Abschnitte ab dem frühesten sichtbaren Eintrag je Spieler, Beginn dorthin gekappt
      const rows = db
        .select({ id: bmObserved.bmPlayerId, start: bmObserved.start, end: bmObserved.end })
        .from(bmObserved)
        .where(
          and(
            eq(bmObserved.bmId, bmId),
            eq(bmObserved.online, true),
            gt(bmObserved.end, lowest),
            inArray(bmObserved.bmPlayerId, ids),
          ),
        )
        .all();
      for (const r of rows) {
        const f = floor(r.id);
        if (r.end <= f) continue;
        const o = out.get(r.id)!;
        const start = Math.max(r.start, f);
        if (o.lastLogin === null || start > o.lastLogin) o.lastLogin = start;
        const ms = Math.min(r.end, t) - Math.max(start, from);
        if (ms > 0) o.onlineMs += ms;
      }
      return out;
    },

    prune() {
      const t = now();
      // nur bei glaubwürdiger Zeit: eine vorgestellte Uhr würde sonst den ganzen Verlauf löschen
      if (t - lastPrune < DAY || !plausible(t)) return false;
      lastPrune = t;
      db.delete(bmObserved)
        .where(lt(bmObserved.end, t - KEEP_DAYS * DAY))
        .run();
      return true;
    },

    dropOrphans() {
      db.run(sql`delete from bm_observed where bm_player_id not in (select bm_player_id from bm_tracked)`);
    },

    sections(playerId, bmId, from, max) {
      const where = and(eq(bmObserved.bmPlayerId, playerId), eq(bmObserved.bmId, bmId), gt(bmObserved.end, from));
      const rows = db
        .select({ online: bmObserved.online, start: bmObserved.start, end: bmObserved.end })
        .from(bmObserved)
        .where(where)
        .orderBy(desc(bmObserved.start), desc(bmObserved.id))
        .limit(max + 1)
        .all();
      const truncated = rows.length > max;
      return { sections: rows.slice(0, max).reverse(), truncated };
    },
  };
}
