// Ansicht „Kämpfe“ (RCP-0048): wertet Todesmeldungen und Kampf-Logs aus dem Log des Rust-Clients aus. Das Modul
// liest selbst keine Datei: der eine Leser (`rustclient.ts`, `autoserver.ts`) reicht ihm über `feed`, was er bei
// eingeschalteter Auswertung aus neuen Zeilen gehoben hat. Gespeichert werden Treffer zwischen dem Nutzer und anderen
// Spielern und die eigenen Tode; Kämpfe, Gegnerliste und Kennzahlen rechnet `read` daraus.
//
// Namen und SteamIDs aus der Todesmeldung sind Angaben über Dritte: sie stehen nur in der Datenbank. Das Modul loggt
// nur feste Texte, kennt weder Benachrichtigungen noch Protokoll, und die SteamID verlässt es allein über
// `trackInput` (Klick des Nutzers auf „Tracken“). Adressen von Servern hält es nur im Speicher.
import { and, eq, gte, isNotNull, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import {
  fightDeaths,
  fightHits,
  fightOpponents,
  statsDeaths,
  statsMembers,
  statsWipes,
} from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import {
  FIGHTS_PERIODS,
  type ActionResult,
  type FightHit,
  type FightHits,
  type FightOpponent,
  type FightsPeriod,
  type FightsState,
  type FightSummary,
  type FightTrackResult,
  type FightWeapon,
  type FightZoneId,
} from '../shared/api.js';
import { ZONE_ORDER, zoneOf } from '../shared/fights.js';
import type { CombatRow } from './combatlog.js';
import type { RelayOf } from './autoserver.js';
import { addressKey, type Address, type LogRead } from './rustclient.js';
import { scrubWal, type Store } from './settings.js';

/** Treffer mit demselben Gegner, die höchstens so weit auseinanderliegen, sind ein Kampf */
export const FIGHT_GAP_MS = 30_000;
/**
 * Derselbe Treffer aus zwei Aufrufen von `combatlog`: so weit dürfen die errechneten Zeitpunkte auseinanderliegen
 * (die Angabe „Sekunden her“ hat 0,01 s Auflösung, der Zeitstempel der Kopfzeile schwankt mit der Laufzeit der Antwort)
 */
export const DEDUPE_MS = 2_000;
/**
 * Enge Toleranz für gleiche Zeilen: Alle Zeilen eines Kampf-Logs sind gegenüber einem früheren Log um denselben
 * Betrag verschoben. Kennt die App diesen Versatz aus eindeutigen Zeilen, müssen gleiche Zeilen so genau passen.
 */
export const DEDUPE_TIGHT_MS = 150;
/** Todesmeldung und tödlicher Treffer im Kampf-Log gehören zusammen, wenn sie höchstens so weit auseinanderliegen */
export const DEATH_MATCH_MS = 5_000;
/** Ein Name aus einer Todesmeldung gilt für dieselbe Kennung höchstens so lange davor und danach */
export const NAME_MAX_MS = 6 * 3_600_000;
/** Aufbewahrung: Treffer und Tode, die älter sind, löscht die App */
export const KEEP_MS = 90 * 86_400_000;
/** Höchstzahl gespeicherter Treffer bzw. Tode je Server; darüber fallen die ältesten weg */
export const HITS_MAX = 50_000;
export const DEATHS_MAX = 5_000;
/** Der Todesort der Session-Statistik gehört zu einem Tod aus dem Log, wenn die Zeiten höchstens so weit abweichen */
export const PLACE_SKEW_MS = 120_000;
/** So viele Treffer eines Kampfes gehen höchstens an die Oberfläche */
export const HITS_SHOWN_MAX = 60;
export const FIGHTS_LIMIT = 20;
export const FIGHTS_LIMIT_MAX = 500;
/** Aufräumen höchstens so oft */
const PRUNE_MS = 3_600_000;
/** Ein gerechneter Stand gilt höchstens so lange (Todesorte der Statistik kommen ohne Meldung dazu) */
const CACHE_MS = 15_000;
const KEY = 'desktopFights';
const PLAYER = 'player_';
/** Todesmeldung, die die eigene SteamID nennt */
export const SELF_CAUSE = 'Selbsttötung';

interface Memo {
  /** Zuletzt bekannte Wipe-Zeit je Server (Relay-ID → ms seit Epoche) */
  wipes: Record<string, number>;
  /** „Kampf-Daten löschen“: ältere Einträge des Logs nimmt die App nicht wieder auf */
  clearedAt: number;
  /**
   * Verbindungen des Clients im laufenden Log (Datei erkannt am Zeitstempel ihrer ersten Zeile): Beginn und der
   * Server, dem die App sie zugeordnet hat (`null`: keinem). Ohne Adresse. So bleibt die Verbindung einer Zeile
   * dieselbe, auch wenn die `Connecting:`-Zeile nach einem Neustart der App nicht mehr im gelesenen Ausschnitt liegt.
   */
  log?: { startedAt: number; connects: { at: number; relay: string | null }[] };
}

const CONNECTS_MAX = 100;

function cleanMemo(raw: unknown): Memo {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const wipes: Record<string, number> = {};
  if (o.wipes && typeof o.wipes === 'object') {
    for (const [k, v] of Object.entries(o.wipes as Record<string, unknown>).slice(0, 200)) {
      if (k.length <= 64 && typeof v === 'number' && Number.isFinite(v) && v > 0) wipes[k] = v;
    }
  }
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  let logMemo: Memo['log'];
  const l = o.log && typeof o.log === 'object' ? (o.log as Record<string, unknown>) : undefined;
  if (l && num(l.startedAt) && Array.isArray(l.connects)) {
    const connects: { at: number; relay: string | null }[] = [];
    for (const c of l.connects.slice(-CONNECTS_MAX) as unknown[]) {
      const r = c && typeof c === 'object' ? (c as Record<string, unknown>) : {};
      if (!num(r.at)) continue;
      connects.push({ at: r.at, relay: typeof r.relay === 'string' && r.relay.length <= 64 ? r.relay : null });
    }
    logMemo = { startedAt: l.startedAt, connects };
  }
  return { wipes, clearedAt: num(o.clearedAt) ? o.clearedAt : 0, ...(logMemo ? { log: logMemo } : {}) };
}

/** Quelle der Auswertung, wie die Einstellung und der Leser sie melden */
export interface FightsSource {
  enabled: boolean;
  fights: boolean;
  status: 'off' | 'ok' | 'no-folder' | 'no-log' | 'no-menu';
}

export interface DesktopFights {
  /**
   * Nimmt einen Durchgang des Lesers entgegen. `relayOf` ordnet die Adresse einer Verbindung des Clients einem
   * gekoppelten Server zu (siehe `RelayOf`: Relay-ID, `null` = verwerfen, `undefined` = Erkennung aus). Wirft nie.
   */
  feed(read: LogRead, relayOf: RelayOf): void;
  read(query?: unknown): FightsState;
  hits(id: unknown, period: unknown): FightHits | null;
  /** Eingabe für „Spieler hinzufügen“ zu einem Gegner mit bekanntem Namen (die SteamID aus der Todesmeldung) */
  trackInput(key: unknown): FightTrackResult;
  /** Löscht alle gespeicherten Treffer und Tode */
  clear(): ActionResult;
  /** Merkt die Wipe-Zeit des aktiven Servers und räumt auf; läuft im Takt von `watch()` */
  tick(): void;
}

interface Epoch {
  at: number;
  address?: Address;
  /** Aus `memo.log`: der damals zugeordnete Server (`null`: keiner) */
  relay?: string | null;
}

type HitRow = typeof fightHits.$inferSelect;
type DeathRow = typeof fightDeaths.$inferSelect;

/** Ein Kampf im Speicher, mit seinen Treffern */
interface Fight {
  id: string;
  epoch: number;
  opponent: string;
  hits: HitRow[];
  start: number;
  end: number;
  death?: DeathRow;
  /** Person hinter der Kennung, wenn ein Tod sie nennt */
  person?: { steamId: string; name: string; deathId: number };
  named: 'death' | 'earlier' | null;
  cover: number;
  /** Zeitpunkt des (letzten) tödlichen Treffers auf mich in diesem Kampf */
  fatalAt?: number;
  /** Der Tod dieses Kampfes steht schon als eigene Todesmeldung in der Liste und zählt dort */
  paired?: boolean;
}

interface Model {
  state: Omit<FightsState, 'source' | 'lastLogAt' | 'stored'>;
  fights: Map<string, Fight>;
  /** Schlüssel der Gegnerliste → SteamID (nur für `trackInput`) */
  steamIds: Map<string, string>;
  labels: Map<string, string>;
  /** Kampf → Zeitpunkt seiner Todesmeldung (für den Todesort) */
  deathAt: Map<string, number>;
}

const damage = (h: { oldHp: number; newHp: number }) => Math.max(0, h.oldHp - h.newHp);
const round1 = (n: number) => Math.round(n * 10) / 10;
/** Beginn des Tages (Ortszeit), in dem `t` liegt */
const dayStart = (t: number) => new Date(t).setHours(0, 0, 0, 0);

/** Häufigster Wert zuerst */
function ranked(values: string[]): string[] {
  const n = new Map<string, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map((e) => e[0]);
}

export function createFights(opts: {
  db: Db;
  store: Store;
  now: () => number;
  log: Log;
  active: () => { relayId: string; name: string } | undefined;
  /** Wipe-Zeit des Servers aus der bestehenden Verbindung (ms seit Epoche); `undefined`: gerade unbekannt */
  wipeAt: (relayId: string) => number | undefined;
  /** SteamID des gekoppelten Accounts (für den Todesort aus der Session-Statistik) */
  self: () => string | undefined;
  source: () => FightsSource;
  /** Ist das Battlemetrics-Modul eingerichtet („Tracken“ nur dann)? */
  trackable: () => boolean;
  onChange: () => void;
}): DesktopFights {
  const { db, store, now, log } = opts;
  let memo = cleanMemo(store.read<unknown>(KEY, {}));
  /**
   * Laufende Verbindung des Clients, sobald dieser Leser eine `Connecting:`-Zeile gesehen hat: ihr Beginn und, nur im
   * Speicher, ihre Adresse. Davor gilt, was `memo.log` zum Zeitpunkt der Zeile sagt (siehe `epochOf`).
   */
  let epoch: Epoch | undefined;
  /** Zeitstempel der ersten Zeile des laufenden Logs (Kennung der Datei) */
  let fileStart: number | undefined;
  /** Je Kopfzeile eines Kampf-Logs die Treffer, die frühere Teile desselben Logs schon belegt haben (nur im Speicher) */
  const parts = new Map<number, Set<number>>();
  /** Start des Rust-Clients (Zeitstempel der ersten Zeile des Logs) */
  let session: number | undefined;
  let lastLogAt: number | null = null;
  /** „Format nicht erkannt“ steht höchstens einmal je Lauf im Log */
  let warned = false;
  let failing = false;
  let version = 0;
  let prunedAt = 0;
  const cache = new Map<FightsPeriod, { key: string; model: Model }>();
  let placeCache: { key: string; at: number; rows: { at: number; x: number; y: number }[] } | undefined;
  let stored: { version: number; hits: number; deaths: number } | undefined;

  const notify = () => {
    try {
      opts.onChange();
    } catch {
      // die Oberfläche erfährt es beim nächsten Abruf
    }
  };
  const saveMemo = () => store.write(KEY, memo);

  /** Nummer für „Unbekannt #n“: je Server fortlaufend, je Kennung und Verbindung einmal vergeben */
  function ensureOpponent(tx: Pick<Db, 'select' | 'insert'>, relayId: string, at: number, opponent: string): void {
    const where = and(
      eq(fightOpponents.relayId, relayId),
      eq(fightOpponents.epoch, at),
      eq(fightOpponents.opponent, opponent),
    );
    if (tx.select({ id: fightOpponents.id }).from(fightOpponents).where(where).get()) return;
    const max =
      tx
        .select({ n: sql<number>`coalesce(max(${fightOpponents.nr}), 0)` })
        .from(fightOpponents)
        .where(eq(fightOpponents.relayId, relayId))
        .get()?.n ?? 0;
    tx.insert(fightOpponents)
      .values({ relayId, epoch: at, opponent, nr: max + 1 })
      .run();
  }

  type NewHit = Omit<HitRow, 'id'>;

  /** Zeile des Kampf-Logs → Treffer; `undefined`: zählt nicht (Bauteil, Objekt, fremde Zeile) */
  function toHit(row: CombatRow, headerAt: number, relayId: string, epochAt: number): NewHit | undefined {
    const at = Math.round(headerAt - row.ago * 1000);
    const base = {
      relayId,
      at,
      epoch: epochAt,
      weapon: row.weapon,
      ammo: row.ammo,
      area: row.area,
      distance: row.distance,
      oldHp: row.oldHp,
      newHp: row.newHp,
      info: row.info,
    };
    const player = (v: string) => (v.startsWith(PLAYER) && /^\d{1,12}$/.test(v.slice(PLAYER.length)) ? v.slice(7) : '');
    if (row.attacker === 'you') {
      const opponent = player(row.target);
      if (opponent) return { ...base, opponent, out: true };
      // ein Schuss, der an Deckung endete: kein Ziel, zählt nur als Vermerk am Kampf
      if (row.target === 'N/A' && row.info === 'projectile_los_detailed') return { ...base, opponent: '', out: true };
      return undefined;
    }
    if (row.target === 'you') {
      const opponent = player(row.attacker);
      if (opponent) return { ...base, opponent, out: false };
    }
    return undefined;
  }

  const same = (a: NewHit, b: NewHit) =>
    a.out === b.out &&
    a.opponent === b.opponent &&
    a.weapon === b.weapon &&
    a.area === b.area &&
    a.oldHp === b.oldHp &&
    a.newHp === b.newHp &&
    a.info === b.info;

  /** Ordnet Todesmeldungen ohne Kennung dem Gegner zu, dessen tödlicher Treffer zur selben Zeit im Kampf-Log steht */
  function resolveDeaths(tx: Pick<Db, 'select' | 'selectDistinct' | 'update'>, from: number, to: number): void {
    const open = tx
      .select()
      .from(fightDeaths)
      .where(
        and(
          gte(fightDeaths.at, from - DEATH_MATCH_MS),
          lte(fightDeaths.at, to + DEATH_MATCH_MS),
          isNotNull(fightDeaths.steamId),
          sql`${fightDeaths.opponent} is null`,
        ),
      )
      .all();
    for (const d of open) {
      const lo = d.at - DEATH_MATCH_MS;
      const hi = d.at + DEATH_MATCH_MS;
      // eindeutig: kein zweiter Tod im selben Fenster …
      const near =
        tx
          .select({ n: sql<number>`count(*)` })
          .from(fightDeaths)
          .where(and(gte(fightDeaths.at, lo), lte(fightDeaths.at, hi)))
          .get()?.n ?? 0;
      if (near !== 1) continue;
      // … und genau eine Kennung mit einem tödlichen Treffer auf mich
      const killers = tx
        .selectDistinct({ opponent: fightHits.opponent })
        .from(fightHits)
        .where(
          and(
            gte(fightHits.at, lo),
            lte(fightHits.at, hi),
            eq(fightHits.epoch, d.epoch),
            eq(fightHits.out, false),
            eq(fightHits.info, 'killed'),
          ),
        )
        .all();
      if (killers.length !== 1 || !killers[0]!.opponent) continue;
      tx.update(fightDeaths).set({ opponent: killers[0]!.opponent }).where(eq(fightDeaths.id, d.id)).run();
    }
  }

  function prune(force = false): void {
    const t = now();
    if (!force && t - prunedAt < PRUNE_MS) return;
    prunedAt = t;
    const old = t - KEEP_MS;
    let removed = 0;
    // die Zählungen laufen über dieselbe Verbindung und damit in derselben Transaktion
    db.transaction((tx) => {
      removed += tx.delete(fightHits).where(lt(fightHits.at, old)).run().changes;
      removed += tx.delete(fightDeaths).where(lt(fightDeaths.at, old)).run().changes;
      for (const [table, max] of [
        ['fight_hits', HITS_MAX],
        ['fight_deaths', DEATHS_MAX],
      ] as const) {
        const over = db.$client
          .prepare(`select relay_id as relayId, count(*) as n from ${table} group by relay_id having n > ?`)
          .all(max) as { relayId: string; n: number }[];
        for (const o of over) {
          removed += db.$client
            .prepare(
              `delete from ${table} where relay_id = ? and id in (select id from ${table} where relay_id = ? order by at asc, id asc limit ?)`,
            )
            .run(o.relayId, o.relayId, o.n - max).changes;
        }
      }
      // Nummern von Kennungen, deren Verbindung länger zurückliegt als alles Aufbewahrte
      tx.delete(fightOpponents)
        .where(lt(fightOpponents.epoch, old - NAME_MAX_MS))
        .run();
    });
    if (removed > 0) version++;
  }

  function ingest(read: LogRead, relayOf: RelayOf): boolean {
    let memoDirty = false;
    // neu angelegtes Log: die Sitzung beginnt neu, auch wenn der Start des Clients noch nicht lesbar ist
    if (read.recreated) session = undefined;
    if (read.first || read.recreated) {
      epoch = undefined;
      fileStart = undefined;
      parts.clear();
    }
    if (read.startedAt !== undefined) {
      session = read.startedAt;
      fileStart = read.startedAt;
      if (memo.log && memo.log.startedAt !== fileStart) {
        const { log: _old, ...rest } = memo;
        memo = rest;
        memoDirty = true;
      }
    }
    const entries = read.entries ?? [];
    if (entries.length === 0) {
      if (memoDirty) saveMemo();
      return false;
    }
    const t = now();
    const logBefore = lastLogAt;
    // Adresse der jüngsten Verbindung in diesem Durchgang: nur was auf demselben Server geschah, gehört zum aktiven
    let latest = epoch?.address;
    for (const e of entries) if (e.kind === 'connect') latest = e.address;
    const latestKey = latest ? addressKey(latest) : undefined;
    const activeRelay = opts.active()?.relayId;
    const self = opts.self();
    /** Verbindung, zu der eine Zeile mit diesem Zeitpunkt gehört */
    const epochOf = (at: number): Epoch => {
      if (epoch) return epoch;
      // die `Connecting:`-Zeile liegt vor dem gelesenen Ausschnitt: gemerkte Verbindungen dieses Logs
      let hit: { at: number; relay: string | null } | undefined;
      if (memo.log && memo.log.startedAt === fileStart) {
        for (const c of memo.log.connects) if (c.at <= at && (!hit || c.at > hit.at)) hit = c;
      }
      return hit ? { at: hit.at, relay: hit.relay } : { at: fileStart ?? 0 };
    };
    const relayFor = (e: Epoch): string | undefined => {
      if (e.address) {
        // mit der Erkennung (RCP-0037) genau: der gekoppelte Server zur Adresse, oder keiner (dann verworfen)
        const mapped = relayOf(e.address);
        if (mapped !== undefined) return mapped ?? undefined;
        // ohne Erkennung: der aktive Server, sofern die Zeile aus einer Verbindung auf die Adresse der jüngsten stammt
        return addressKey(e.address) === latestKey ? activeRelay : undefined;
      }
      if (e.relay !== undefined) return e.relay ?? undefined;
      // Adresse unbekannt (Anfang eines sehr langen Logs nicht gelesen): mit Erkennung verwerfen statt raten
      if (relayOf(undefined) === null) return undefined;
      return latestKey === undefined ? activeRelay : undefined;
    };
    const usable = (at: number) => at > memo.clearedAt && at > t - KEEP_MS && at < t + 86_400_000;

    const deaths: Omit<DeathRow, 'id' | 'opponent'>[] = [];
    const tables: { at: number; hits: NewHit[] }[] = [];
    let unknown = false;
    for (const e of entries) {
      if (e.kind === 'connect') {
        epoch = { at: e.at ?? epoch?.at ?? fileStart ?? 0, address: e.address };
        if (e.at !== undefined && fileStart !== undefined) {
          const connects = (memo.log?.startedAt === fileStart ? memo.log.connects : []).filter((c) => c.at !== e.at);
          connects.push({ at: e.at, relay: relayFor(epoch) ?? null });
          memo = { ...memo, log: { startedAt: fileStart, connects: connects.slice(-CONNECTS_MAX) } };
          memoDirty = true;
        }
        continue;
      }
      if (e.kind === 'unknown') {
        unknown = true;
        continue;
      }
      const ep = epochOf(e.at);
      const relayId = relayFor(ep);
      if (e.kind === 'hits') lastLogAt = Math.max(lastLogAt ?? 0, e.at);
      if (!relayId) continue;
      if (e.kind === 'death') {
        if (!usable(e.at)) continue;
        // die eigene SteamID in der Todesmeldung: kein Gegner, und nichts davon wird gespeichert
        const own = self !== undefined && e.death.steamId === self;
        deaths.push({
          relayId,
          at: e.at,
          epoch: ep.at,
          name: own ? null : (e.death.name ?? null),
          steamId: own ? null : (e.death.steamId ?? null),
          cause: own ? SELF_CAUSE : (e.death.cause ?? null),
        });
        continue;
      }
      const hits: NewHit[] = [];
      for (const row of e.rows) {
        const hit = toHit(row, e.at, relayId, ep.at);
        if (hit && usable(hit.at)) hits.push(hit);
      }
      if (hits.length > 0) tables.push({ at: e.at, hits });
    }
    if (memoDirty) saveMemo();
    if (unknown && !warned) {
      warned = true;
      // ohne Inhalt: nur dass es geschah
      log('app', 'Kämpfe: Format des Kampf-Logs nicht erkannt');
    }
    if (deaths.length === 0 && tables.length === 0) return lastLogAt !== logBefore;

    let added = 0;
    // gebündelt: ein Durchgang des Lesers, eine Transaktion
    db.transaction((tx) => {
      let from = Infinity;
      let to = -Infinity;
      for (const d of deaths) {
        added += tx.insert(fightDeaths).values(d).onConflictDoNothing().run().changes;
        from = Math.min(from, d.at);
        to = Math.max(to, d.at);
      }
      for (const table of tables) {
        const lo = Math.min(...table.hits.map((h) => h.at));
        const hi = Math.max(...table.hits.map((h) => h.at));
        // Treffer, die ein früherer Teil desselben Kampf-Logs (gleiche Kopfzeile, über zwei Durchgänge des Lesers
        // geteilt) schon belegt hat: Zeilen eines Logs entdoppeln sich nie gegeneinander
        const taken = parts.get(table.at) ?? new Set<number>();
        // schon gespeicherte Treffer im selben Zeitraum, gleich für welchen Server: jeder deckt höchstens eine neue Zeile
        const known: (HitRow & { used?: boolean })[] = tx
          .select()
          .from(fightHits)
          .where(and(gte(fightHits.at, lo - DEDUPE_MS), lte(fightHits.at, hi + DEDUPE_MS)))
          .all();
        for (const k of known) if (taken.has(k.id)) k.used = true;
        // Versatz gegenüber früheren Logs: Alle Zeilen eines Logs sind gegenüber einem früheren um denselben Betrag
        // verschoben. Geschätzt aus Zeilen, die in diesem Log einmal vorkommen und im Bestand genau einen Kandidaten
        // haben; es gilt, worin mindestens zwei solche Zeilen übereinstimmen (je früherem Log ein eigener Versatz).
        const sig = (h: NewHit) => `${h.out}|${h.opponent}|${h.weapon}|${h.area}|${h.oldHp}|${h.newHp}|${h.info}`;
        const inTable = new Map<string, number>();
        for (const h of table.hits) inTable.set(sig(h), (inTable.get(sig(h)) ?? 0) + 1);
        const deltas: number[] = [];
        for (const h of table.hits) {
          if (inTable.get(sig(h)) !== 1) continue;
          const candidates = known.filter((k) => !k.used && Math.abs(k.at - h.at) <= DEDUPE_MS && same(k, h));
          if (candidates.length === 1) deltas.push(candidates[0]!.at - h.at);
        }
        deltas.sort((x, y) => x - y);
        const groups: number[][] = [];
        for (const d of deltas) {
          const g = groups.at(-1);
          if (g && d - g[0]! <= DEDUPE_TIGHT_MS) g.push(d);
          else groups.push([d]);
        }
        // ein einzelner Beleg gilt nur, wenn es keinen besseren gibt oder wenn er „kein Versatz“ sagt (dasselbe Log
        // noch einmal gelesen); sonst könnte ein früherer gleicher Treffer einen späteren decken
        const strong = groups.some((g) => g.length >= 2);
        const offsets = groups
          .filter((g) => g.length >= 2 || !strong || Math.abs(g[0]!) <= DEDUPE_TIGHT_MS)
          .map((g) => g[Math.floor(g.length / 2)]!);
        /** Abstand zum nächsten bekannten Versatz; ohne bekannten Versatz der bloße Abstand mit weiter Toleranz */
        const miss = (delta: number): number | undefined => {
          if (offsets.length === 0) return Math.abs(delta) <= DEDUPE_MS ? Math.abs(delta) : undefined;
          const near = Math.min(...offsets.map((o) => Math.abs(delta - o)));
          return near <= DEDUPE_TIGHT_MS ? near : undefined;
        };
        for (const hit of table.hits) {
          let best: (HitRow & { used?: boolean }) | undefined;
          let bestMiss = Infinity;
          for (const k of known) {
            if (k.used || Math.abs(k.at - hit.at) > DEDUPE_MS || !same(k, hit)) continue;
            const m = miss(k.at - hit.at);
            if (m !== undefined && m < bestMiss) {
              best = k;
              bestMiss = m;
            }
          }
          if (best) {
            best.used = true;
            taken.add(best.id);
            continue;
          }
          const id = Number(tx.insert(fightHits).values(hit).run().lastInsertRowid);
          taken.add(id);
          if (hit.opponent) ensureOpponent(tx, hit.relayId, hit.epoch, hit.opponent);
          added++;
        }
        parts.delete(table.at);
        parts.set(table.at, taken);
        if (parts.size > 8) parts.delete(parts.keys().next().value as number);
        from = Math.min(from, lo);
        to = Math.max(to, hi);
      }
      resolveDeaths(tx, from, to);
    });
    if (added > 0) version++;
    return added > 0 || lastLogAt !== logBefore;
  }

  /** Beginn des Zeitraums; `null`: unbekannt */
  function periodStart(relayId: string, period: FightsPeriod): number | null {
    if (period === 'today') return dayStart(now());
    if (period === 'session') return session ?? null;
    return memo.wipes[relayId] ?? null;
  }

  function build(relayId: string, name: string, period: FightsPeriod): Model {
    const from = periodStart(relayId, period);
    // ohne bekannten Start des Clients ist „diese Sitzung“ leer; ohne bekannte Wipe-Zeit zählt alles Aufbewahrte
    const since = from ?? (period === 'session' ? Infinity : 0);
    const hits =
      since === Infinity
        ? []
        : db
            .select()
            .from(fightHits)
            .where(and(eq(fightHits.relayId, relayId), gte(fightHits.at, since)))
            .orderBy(fightHits.at, fightHits.id)
            .all();
    // Tode auch aus der Zeit davor: sie können einer Kennung den Namen geben
    const deathRows =
      since === Infinity
        ? []
        : db
            .select()
            .from(fightDeaths)
            .where(and(eq(fightDeaths.relayId, relayId), gte(fightDeaths.at, since - NAME_MAX_MS)))
            .orderBy(fightDeaths.at)
            .all();
    const numbers = new Map<string, { id: number; nr: number }>();
    for (const o of db.select().from(fightOpponents).where(eq(fightOpponents.relayId, relayId)).all()) {
      numbers.set(`${o.epoch}:${o.opponent}`, { id: o.id, nr: o.nr });
    }

    // Namen je Kennung: Tode, die das Kampf-Log einer Kennung zugeordnet hat
    const namings = new Map<string, DeathRow[]>();
    for (const d of deathRows) {
      if (!d.opponent || !d.steamId || !d.name) continue;
      const key = `${d.epoch}:${d.opponent}`;
      const list = namings.get(key);
      if (list) list.push(d);
      else namings.set(key, [d]);
    }
    /** Jüngster Name je SteamID */
    const latestName = new Map<string, { name: string; deathId: number; at: number }>();
    for (const d of deathRows) {
      if (!d.steamId || !d.name) continue;
      const cur = latestName.get(d.steamId);
      if (!cur || d.at >= cur.at) latestName.set(d.steamId, { name: d.name, deathId: d.id, at: d.at });
    }
    const personOf = (steamId: string) => {
      const p = latestName.get(steamId)!;
      return { steamId, name: p.name, deathId: p.deathId };
    };

    // Kämpfe: Treffer je Kennung, getrennt bei mehr als 30 s Pause
    const fights: Fight[] = [];
    const byKey = new Map<string, Fight[]>();
    const cover: HitRow[] = [];
    for (const h of hits) {
      if (!h.opponent) {
        cover.push(h);
        continue;
      }
      const key = `${h.epoch}:${h.opponent}`;
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      let f = list.at(-1);
      if (!f || h.at - f.end > FIGHT_GAP_MS) {
        f = { id: '', epoch: h.epoch, opponent: h.opponent, hits: [], start: h.at, end: h.at, named: null, cover: 0 };
        list.push(f);
        fights.push(f);
      }
      f.hits.push(h);
      f.end = h.at;
      if (!h.out && h.info === 'killed') f.fatalAt = h.at;
    }
    // Tode: zum Kampf der zugeordneten Kennung, sonst zunächst lose
    const loose: DeathRow[] = [];
    for (const d of deathRows) {
      if (d.at < since) continue;
      const f = d.opponent
        ? byKey
            .get(`${d.epoch}:${d.opponent}`)
            ?.find((x) => !x.death && d.at >= x.start - DEATH_MATCH_MS && d.at <= x.end + DEATH_MATCH_MS)
        : undefined;
      if (f) f.death = d;
      else loose.push(d);
    }
    // Lose Tode und Kämpfe mit tödlichem Treffer auf mich ohne Todesmeldung, höchstens 5 s auseinander, sind derselbe
    // Tod (das Kampf-Log ließ sich der Meldung nicht eindeutig zuordnen, oder die Verbindung wurde verschieden
    // erkannt): eindeutige Paare werden ein Kampf mit Namen; bei mehreren Möglichkeiten zählt der Tod nur einmal,
    // der Kampf bleibt ohne Namen neben der Meldung stehen.
    const fatals = fights.filter((f) => !f.death && f.fatalAt !== undefined).sort((x, y) => x.fatalAt! - y.fatalAt!);
    if (fatals.length > 0 && loose.length > 0) {
      /** Erster Index mit Zeit ≥ `at` */
      const lower = <T>(list: T[], at: number, time: (v: T) => number): number => {
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (time(list[mid]!) < at) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      const deathsNear = (at: number) =>
        lower(loose, at + DEATH_MATCH_MS + 1, (d) => d.at) - lower(loose, at - DEATH_MATCH_MS, (d) => d.at);
      const merged = new Set<DeathRow>();
      for (const d of loose) {
        const from = lower(fatals, d.at - DEATH_MATCH_MS, (f) => f.fatalAt!);
        const near: Fight[] = [];
        for (let i = from; i < fatals.length && fatals[i]!.fatalAt! <= d.at + DEATH_MATCH_MS; i++) {
          if (!fatals[i]!.death && !fatals[i]!.paired) near.push(fatals[i]!);
        }
        if (near.length === 0) continue;
        if (near.length === 1 && d.steamId && deathsNear(near[0]!.fatalAt!) === 1) {
          near[0]!.death = d;
          merged.add(d);
          continue;
        }
        let best = near[0]!;
        for (const f of near) if (Math.abs(f.fatalAt! - d.at) < Math.abs(best.fatalAt! - d.at)) best = f;
        best.paired = true;
      }
      if (merged.size > 0) loose.splice(0, loose.length, ...loose.filter((d) => !merged.has(d)));
    }
    for (const d of loose) {
      fights.push({
        id: '',
        epoch: d.epoch,
        opponent: d.opponent ?? '',
        hits: [],
        start: d.at,
        end: d.at,
        death: d,
        named: null,
        cover: 0,
      });
    }
    // Kennung des Kampfes: die Todesmeldung, sonst der zuerst gespeicherte Treffer. Beides ändert sich nicht, wenn
    // ein weiteres Kampf-Log frühere oder spätere Treffer nachliefert (ein aufgeklappter Kampf bleibt offen).
    for (const f of fights) {
      if (f.death) f.id = `d${f.death.id}`;
      else {
        let min = Infinity;
        for (const h of f.hits) if (h.id < min) min = h.id;
        f.id = `h${min}`;
      }
    }
    // Namen: der eigene Tod des Kampfes, sonst der zeitlich nächste Tod derselben Kennung in derselben Verbindung
    for (const f of fights) {
      if (f.death?.steamId && f.death.name) {
        f.person = personOf(f.death.steamId);
        f.named = 'death';
        continue;
      }
      if (!f.opponent) continue;
      let best: DeathRow | undefined;
      let gap = Infinity;
      for (const d of namings.get(`${f.epoch}:${f.opponent}`) ?? []) {
        const g = d.at < f.start ? f.start - d.at : d.at > f.end ? d.at - f.end : 0;
        if (g <= NAME_MAX_MS && g < gap) {
          best = d;
          gap = g;
        }
      }
      if (best?.steamId) {
        f.person = personOf(best.steamId);
        f.named = 'earlier';
      }
    }
    // Schüsse „durch Deckung“: zum zeitlich nächsten Kampf mit Treffern, wenn er höchstens 30 s entfernt ist.
    // Kämpfe stehen dafür je Verbindung in Abschnitten von 30 s; nachgesehen wird im eigenen und in den Nachbarn.
    if (cover.length > 0) {
      const slots = new Map<string, Fight[]>();
      for (const f of fights) {
        if (f.hits.length === 0) continue;
        for (let b = Math.floor(f.start / FIGHT_GAP_MS); b <= Math.floor(f.end / FIGHT_GAP_MS); b++) {
          const key = `${f.epoch}:${b}`;
          const list = slots.get(key);
          if (list) list.push(f);
          else slots.set(key, [f]);
        }
      }
      for (const c of cover) {
        const slot = Math.floor(c.at / FIGHT_GAP_MS);
        let best: Fight | undefined;
        let gap = Infinity;
        for (let b = slot - 1; b <= slot + 1; b++) {
          for (const f of slots.get(`${c.epoch}:${b}`) ?? []) {
            const g = c.at < f.start ? f.start - c.at : c.at > f.end ? c.at - f.end : 0;
            if (g <= FIGHT_GAP_MS && g < gap) {
              best = f;
              gap = g;
            }
          }
        }
        if (best) best.cover++;
      }
    }
    fights.sort((a, b) => b.end - a.end || b.start - a.start);

    const trackable = opts.trackable();
    const steamIds = new Map<string, string>();
    const labels = new Map<string, string>();
    interface Agg extends FightOpponent {
      theirs: string[];
    }
    const opponents = new Map<string, Agg>();
    const totals: FightsState['totals'] = {
      kills: 0,
      killsNamed: 0,
      deaths: 0,
      deathsNamed: 0,
      dealt: 0,
      taken: 0,
      hitsOut: 0,
      hitsIn: 0,
      headOut: 0,
      woundedOut: 0,
      woundedIn: 0,
    };
    const weapons = new Map<string, { hits: number; damage: number; head: number; dist: number; distN: number }>();
    const zones = new Map<FightZoneId, { out: number; in: number }>(ZONE_ORDER.map((z) => [z, { out: 0, in: 0 }]));

    const summaries: FightSummary[] = [];
    const deathAt = new Map<string, number>();
    for (const f of fights) {
      const out = f.hits.filter((h) => h.out);
      const inn = f.hits.filter((h) => !h.out);
      // mehrere Kugeln desselben Schusses können `killed` tragen: Treffer binnen 2 s sind ein Kill
      let kills = 0;
      let lastKill = -Infinity;
      for (const h of out) {
        if (h.info !== 'killed') continue;
        if (h.at - lastKill > DEDUPE_MS) kills++;
        lastKill = h.at;
      }
      const fatal = [...inn].reverse().find((h) => h.info === 'killed');
      const death = !!f.death || !!fatal;
      const dealt = out.reduce((n, h) => n + damage(h), 0);
      const taken = inn.reduce((n, h) => n + damage(h), 0);
      const killing = [...out].reverse().find((h) => h.info === 'killed');
      const decisive = death ? (fatal ?? inn.at(-1)) : (killing ?? undefined);
      const byDamage = (list: HitRow[]) => {
        const sum = new Map<string, number>();
        for (const h of list) sum.set(h.weapon, (sum.get(h.weapon) ?? 0) + damage(h) + 0.001);
        return [...sum.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      };
      const dists = f.hits.map((h) => h.distance).filter((d): d is number => d !== null);
      const number = numbers.get(`${f.epoch}:${f.opponent}`);
      let key: string | null = null;
      let label = '';
      if (f.person) {
        key = `n${f.person.deathId}`;
        label = f.person.name;
        steamIds.set(key, f.person.steamId);
      } else if (f.opponent) {
        key = `u${number?.id ?? `${f.epoch}.${f.opponent}`}`;
        label = number ? `Unbekannt #${number.nr}` : 'Unbekannt';
      }
      labels.set(f.id, label);
      const canTrack = trackable && !!f.person;
      summaries.push({
        id: f.id,
        start: f.start,
        durationMs: f.end - f.start,
        opponent: label,
        opponentKey: key,
        named: f.person ? f.named : null,
        kills,
        death,
        cause: f.death && !f.death.steamId ? (f.death.cause ?? null) : null,
        hasHits: f.hits.length > 0,
        dealt: round1(dealt),
        taken: round1(taken),
        hitsOut: out.length,
        hitsIn: inn.length,
        weapon: (death ? (decisive?.weapon ?? byDamage(inn)) : byDamage(out)) ?? byDamage(f.hits) ?? null,
        distance:
          decisive?.distance ?? (dists.length > 0 ? round1(dists.reduce((a, b) => a + b, 0) / dists.length) : null),
        maxDistance: dists.length > 0 ? Math.max(...dists) : null,
        area: decisive?.area ?? null,
        cover: f.cover,
        woundedOut: out.filter((h) => h.info === 'wounded').length,
        woundedIn: inn.filter((h) => h.info === 'wounded').length,
        canTrack,
        place: null,
      });
      if (f.death) deathAt.set(f.id, f.death.at);
      // der Tod zählt einmal: steht die Todesmeldung daneben für sich, dann dort
      const counted = death && !f.paired;

      totals.kills += kills;
      if (f.person) totals.killsNamed += kills;
      if (counted) {
        totals.deaths++;
        if (f.person) totals.deathsNamed++;
      }
      totals.dealt += dealt;
      totals.taken += taken;
      totals.hitsOut += out.length;
      totals.hitsIn += inn.length;
      for (const h of f.hits) {
        const z = zones.get(zoneOf(h.area))!;
        if (h.out) z.out++;
        else z.in++;
        if (h.info === 'wounded') {
          if (h.out) totals.woundedOut++;
          else totals.woundedIn++;
        }
      }
      for (const h of out) {
        if (h.area === 'head') totals.headOut++;
        const w = weapons.get(h.weapon) ?? { hits: 0, damage: 0, head: 0, dist: 0, distN: 0 };
        w.hits++;
        w.damage += damage(h);
        if (h.area === 'head') w.head++;
        if (h.distance !== null) {
          w.dist += h.distance;
          w.distN++;
        }
        weapons.set(h.weapon, w);
      }
      if (key) {
        const o =
          opponents.get(key) ??
          ({
            key,
            name: label,
            anon: !f.person,
            kills: 0,
            deaths: 0,
            dealt: 0,
            taken: 0,
            weapons: [],
            lastAt: 0,
            canTrack,
            theirs: [],
          } satisfies Agg);
        o.kills += kills;
        if (counted) o.deaths++;
        o.dealt += dealt;
        o.taken += taken;
        o.lastAt = Math.max(o.lastAt, f.end);
        o.theirs.push(...inn.map((h) => h.weapon).filter((w) => w && w !== 'N/A'));
        opponents.set(key, o);
      }
    }

    const weaponList: FightWeapon[] = [...weapons.entries()]
      .map(([weapon, w]) => ({
        weapon,
        hits: w.hits,
        damage: round1(w.damage),
        headHits: w.head,
        avgDistance: w.distN > 0 ? round1(w.dist / w.distN) : null,
      }))
      .sort((a, b) => b.damage - a.damage || b.hits - a.hits)
      .slice(0, 12);
    const opponentList: FightOpponent[] = [...opponents.values()]
      .map(({ theirs, ...o }) => ({
        ...o,
        dealt: round1(o.dealt),
        taken: round1(o.taken),
        weapons: ranked(theirs).slice(0, 3),
      }))
      .sort((a, b) => b.lastAt - a.lastAt)
      .slice(0, 50);
    totals.dealt = round1(totals.dealt);
    totals.taken = round1(totals.taken);

    return {
      state: {
        server: name,
        relayId,
        period,
        from,
        totals,
        fights: summaries,
        fightCount: summaries.length,
        opponents: opponentList,
        weapons: weaponList,
        zones: ZONE_ORDER.map((zone) => ({ zone, ...zones.get(zone)! })),
      },
      fights: new Map(fights.map((f) => [f.id, f])),
      steamIds,
      labels,
      deathAt,
    };
  }

  /** Gerechneter Stand je Zeitraum: gilt, bis sich die Daten (`version`) oder der Zeitraum ändern */
  function model(relayId: string, name: string, period: FightsPeriod): Model {
    const key = `${relayId}|${periodStart(relayId, period)}|${version}|${opts.trackable()}`;
    const hit = cache.get(period);
    if (hit && hit.key === key) return hit.model;
    const built = build(relayId, name, period);
    cache.set(period, { key, model: built });
    return built;
  }

  /**
   * Todesorte der Session-Statistik (eigene Tode, dieser Server, laufender Wipe), nach Zeit geordnet. Sie kommen ohne
   * Meldung dazu und werden deshalb getrennt vom Stand höchstens alle 15 s neu gelesen.
   */
  function places(relayId: string): { at: number; x: number; y: number }[] {
    const self = opts.self();
    const wipeFrom = memo.wipes[relayId];
    const t = now();
    const key = `${relayId}|${wipeFrom}|${self ?? ''}`;
    if (placeCache && placeCache.key === key && t - placeCache.at < CACHE_MS && t >= placeCache.at) {
      return placeCache.rows;
    }
    const rows: { at: number; x: number; y: number }[] = [];
    if (self && wipeFrom !== undefined) {
      const found = db
        .select({ at: statsDeaths.at, x: statsDeaths.x, y: statsDeaths.y })
        .from(statsDeaths)
        .innerJoin(statsMembers, eq(statsMembers.id, statsDeaths.memberId))
        .innerJoin(statsWipes, eq(statsWipes.id, statsMembers.wipeId))
        .where(
          and(
            eq(statsWipes.relayId, relayId),
            eq(statsWipes.wipeAt, wipeFrom),
            eq(statsMembers.steamId, self),
            isNotNull(statsDeaths.x),
            isNotNull(statsDeaths.y),
          ),
        )
        .orderBy(statsDeaths.at)
        .all();
      for (const r of found) if (r.x !== null && r.y !== null) rows.push({ at: r.at, x: r.x, y: r.y });
    }
    placeCache = { key, at: t, rows };
    return rows;
  }

  /** Der Todesort, der zeitlich am nächsten an `at` liegt (höchstens 120 s entfernt) */
  function placeOf(rows: { at: number; x: number; y: number }[], at: number): { x: number; y: number } | null {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid]!.at < at) lo = mid + 1;
      else hi = mid;
    }
    let best: { at: number; x: number; y: number } | undefined;
    for (const r of [rows[lo - 1], rows[lo]]) {
      if (r && Math.abs(r.at - at) <= PLACE_SKEW_MS && (!best || Math.abs(r.at - at) < Math.abs(best.at - at)))
        best = r;
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  /** Merkt die Wipe-Zeit des aktiven Servers, sobald die Verbindung sie nennt; `true`: sie ist neu */
  function learnWipe(): boolean {
    const active = opts.active();
    const wipeAt = active ? opts.wipeAt(active.relayId) : undefined;
    if (!active || wipeAt === undefined || !(wipeAt > 0) || memo.wipes[active.relayId] === wipeAt) return false;
    memo = { ...memo, wipes: { ...memo.wipes, [active.relayId]: wipeAt } };
    saveMemo();
    return true;
  }

  function counts(): { hits: number; deaths: number } {
    if (stored?.version !== version) {
      const n = (table: string) => (db.$client.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
      stored = { version, hits: n('fight_hits'), deaths: n('fight_deaths') };
    }
    return { hits: stored.hits, deaths: stored.deaths };
  }

  const sourceOf = (): FightsState['source'] => {
    const s = opts.source();
    if (!s.enabled || !s.fights || s.status === 'off') return 'off';
    if (s.status === 'no-folder' || s.status === 'no-log' || s.status === 'no-menu') return s.status;
    return 'reading';
  };
  const periodOf = (raw: unknown): FightsPeriod =>
    FIGHTS_PERIODS.includes(raw as FightsPeriod) ? (raw as FightsPeriod) : 'wipe';

  const EMPTY_TOTALS: FightsState['totals'] = {
    kills: 0,
    killsNamed: 0,
    deaths: 0,
    deathsNamed: 0,
    dealt: 0,
    taken: 0,
    hitsOut: 0,
    hitsIn: 0,
    headOut: 0,
    woundedOut: 0,
    woundedIn: 0,
  };

  return {
    feed(read, relayOf) {
      try {
        if (ingest(read, relayOf)) notify();
        failing = false;
      } catch (e) {
        if (!failing) log('app', `Kämpfe: Auswertung fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        failing = true;
      }
    },
    read(query) {
      const q = query && typeof query === 'object' ? (query as Record<string, unknown>) : {};
      const period = periodOf(q.period);
      const limit =
        typeof q.limit === 'number' && Number.isInteger(q.limit)
          ? Math.max(1, Math.min(FIGHTS_LIMIT_MAX, q.limit))
          : FIGHTS_LIMIT;
      const active = opts.active();
      const rest = { source: sourceOf(), lastLogAt, stored: counts() };
      if (!active) {
        return {
          server: null,
          relayId: null,
          period,
          from: null,
          totals: EMPTY_TOTALS,
          fights: [],
          fightCount: 0,
          opponents: [],
          weapons: [],
          zones: ZONE_ORDER.map((zone) => ({ zone, out: 0, in: 0 })),
          ...rest,
        };
      }
      learnWipe();
      const m = model(active.relayId, active.name, period);
      const wipeFrom = memo.wipes[active.relayId];
      const where = places(active.relayId);
      const fights = m.state.fights.slice(0, limit).map((f) => {
        const at = m.deathAt.get(f.id);
        // nur Tode des laufenden Wipes: der Ort gehört zur Karte dieses Wipes
        return at !== undefined && wipeFrom !== undefined && at >= wipeFrom ? { ...f, place: placeOf(where, at) } : f;
      });
      return { ...m.state, fights, ...rest };
    },
    hits(id, rawPeriod) {
      const active = opts.active();
      if (!active || typeof id !== 'string' || id.length > 64) return null;
      const m = model(active.relayId, active.name, periodOf(rawPeriod));
      const f = m.fights.get(id);
      if (!f) return null;
      const hits: FightHit[] = f.hits.slice(-HITS_SHOWN_MAX).map((h) => ({
        at: h.at,
        out: h.out,
        weapon: h.weapon,
        ammo: h.ammo,
        area: h.area,
        distance: h.distance,
        oldHp: h.oldHp,
        newHp: h.newHp,
        info: h.info,
      }));
      return { hits, total: f.hits.length, end: f.end, opponent: m.labels.get(id) ?? '' };
    },
    trackInput(key) {
      const active = opts.active();
      if (!active || typeof key !== 'string' || !/^n\d{1,12}$/.test(key)) {
        return { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
      }
      if (!opts.trackable()) return { ok: false, text: 'Das Battlemetrics-Modul ist nicht eingerichtet.' };
      // nur ein Tod dieses Servers mit SteamID: die Oberfläche kann nichts anderes erfragen
      const row = db
        .select({ steamId: fightDeaths.steamId })
        .from(fightDeaths)
        .where(and(eq(fightDeaths.id, Number(key.slice(1))), eq(fightDeaths.relayId, active.relayId)))
        .get();
      return row?.steamId ? { ok: true, input: row.steamId } : { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
    },
    clear() {
      try {
        db.transaction((tx) => {
          tx.delete(fightHits).run();
          tx.delete(fightDeaths).run();
          tx.delete(fightOpponents).run();
        });
        // Namen und SteamIDs sollen auch nicht im WAL stehen bleiben
        scrubWal(db, log, 'app');
        // was im Log des Clients noch steht, liest die App nicht wieder ein
        memo = { ...memo, clearedAt: now() };
        saveMemo();
        version++;
        cache.clear();
        lastLogAt = null;
        notify();
        return { ok: true, text: 'Kampf-Daten gelöscht.' };
      } catch (e) {
        log('app', `Kämpfe: Löschen fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        return { ok: false, text: 'Die Kampf-Daten ließen sich nicht löschen.' };
      }
    },
    tick() {
      if (learnWipe()) notify();
      try {
        prune();
      } catch (e) {
        log('app', `Kämpfe: Aufräumen fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
      }
    },
  };
}
