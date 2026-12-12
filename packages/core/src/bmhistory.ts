// Verlauf getrackter Spieler (RCP-0041, in den Kern gezogen mit RCP-0051): aus jedem erfolgreichen
// Battlemetrics-Abruf je getracktem Spieler aneinander anschließende Abschnitte „online“ oder „offline“ in
// `bm_observed`. Nutzen Desktop-App (solange sie läuft) und Bot (rund um die Uhr) in derselben Fassung.
import { and, desc, eq, gt, lt, lte, sql } from 'drizzle-orm';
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

export interface BmHistory {
  /** Schreibt den Stand aller getrackten Spieler aus einem erfolgreichen Abruf als Abschnitte fort */
  record(s: BmSnapshot): void;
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
   * Rücksprung jenseits der bekannten Zeit weitergelaufen sind. Ohne Angabe (Desktop-App, die oft neu startet und
   * dabei die Zeit aus `bm_observed` übernimmt) nie: dort schützt der Lauf vor jeder vorgestellten Uhr.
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
      const ids = [
        ...new Set(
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
