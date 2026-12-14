// Ansicht „Kämpfe“ (RCP-0048): wertet Todesmeldungen und Kampf-Logs aus dem Log des Rust-Clients aus. Das Modul
// liest selbst keine Datei: der eine Leser (`rustclient.ts`, `autoserver.ts`) reicht ihm über `feed`, was er bei
// eingeschalteter Auswertung aus neuen Zeilen gehoben hat. Gespeichert werden Treffer zwischen dem Nutzer und anderen
// Spielern und die eigenen Tode; Kämpfe, Gegnerliste und Kennzahlen rechnet `read` daraus. Seit RCP-0050 auch Treffer
// zwischen dem Nutzer und Fallen, Geschützen und NPCs (Gegner `e:<Bezeichnung>`), dazu Zuweisungen von Hand
// (`fight_assignments`) und die Belege Kennung ↔ SteamID, die die Todesmeldungen selbst sind.
//
// Namen und SteamIDs aus der Todesmeldung sind Angaben über Dritte: sie stehen nur in der Datenbank. Das Modul loggt
// nur feste Texte, kennt weder Benachrichtigungen noch Protokoll, und die SteamID verlässt es allein über
// `trackInput` (Klick des Nutzers auf „Tracken“). Adressen von Servern hält es nur im Speicher.
import { and, desc, eq, gte, isNotNull, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import {
  fightAssignments,
  fightDeaths,
  fightHits,
  fightOpponents,
  statsDeaths,
  statsMembers,
  statsWipes,
} from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import {
  FIGHTS_PERIODS,
  FIGHTS_SCOPES,
  type ActionResult,
  type FightAssignInfo,
  type FightAssignmentMark,
  type FightIdsInfo,
  type FightsScope,
  type FightSource,
  type FightSourceRow,
  type FightHit,
  type FightHits,
  type FightOpponent,
  type FightsPeriod,
  type FightsState,
  type FightSummary,
  type FightTrackResult,
  type FightZoneId,
} from '../shared/api.js';
import { causeSource, ENTITY_SOURCE, envSource, ZONE_ORDER, zoneOf } from '../shared/fights.js';
import { NAME_MAX, type CombatRow } from './combatlog.js';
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
/** Präfix des Gegners für Umweltquellen in `fight_hits.opponent` (RCP-0050) */
export const ENV = 'e:';
/**
 * Stabile Kennung (RCP-0050): so viele Belege mit derselben SteamID, aus so vielen verschiedenen Verbindungen des
 * Clients, mindestens so weit auseinander, und kein Widerspruch. Erst dann gilt ein Name im ganzen Wipe.
 */
export const STABLE_MIN_PAIRINGS = 2;
export const STABLE_MIN_CONNECTIONS = 2;
export const STABLE_MIN_SPAN_MS = 30 * 60_000;
/** Länge eines frei eingegebenen Namens (Steam erlaubt 32 Zeichen) */
export const ASSIGN_NAME_MAX = 32;
/** Höchstzahl der Zuweisungen je Server */
export const ASSIGNMENTS_MAX = 500;
const isPlayerId = (o: string) => o !== '' && !o.startsWith(ENV);
const isEnvId = (o: string) => o.startsWith(ENV);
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
  /** Löscht alle gespeicherten Treffer und Tode samt Zuweisungen */
  clear(): ActionResult;
  /** „Zuweisen …“ (RCP-0050): Auswahl und Auskunft zu einem Kampf oder einer Zeile der Gegnerliste */
  assignInfo(key: unknown, period: unknown): FightAssignInfo | null;
  assign(key: unknown, period: unknown, choice: unknown): ActionResult;
  unassign(key: unknown, period: unknown): ActionResult;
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
  named: FightSummary['named'];
  cover: number;
  /** Gegenseite und Umweltquelle (RCP-0050) */
  kind: FightSummary['kind'];
  source: FightSource | null;
  /** Zuweisung von Hand, die für diesen Kampf gilt */
  assigned?: AssignRow;
  mark?: FightAssignmentMark;
  /** Zeitpunkt des (letzten) tödlichen Treffers auf mich in diesem Kampf */
  fatalAt?: number;
  /** Der Tod dieses Kampfes steht schon als eigene Todesmeldung in der Liste und zählt dort */
  paired?: boolean;
}

type ScopeState = Pick<FightsState, 'totals' | 'fights' | 'fightCount' | 'opponents' | 'weapons' | 'zones' | 'sources'>;

/** Kennung eines Spielers mit dem Zeitpunkt des Kampfes, an dem der Nutzer zuweist */
interface Target {
  opponent: string;
  anchor: number;
}

/** Belege einer Kennung im laufenden Wipe: Todesmeldungen, die das Kampf-Log ihr eindeutig zuordnet (RCP-0050) */
interface Evidence {
  list: { at: number; steamId: string; name: string; epoch: number }[];
  epochs: Set<number>;
  /**
   * Grenzen der Abschnitte: je Widerspruch (ein Beleg nennt eine andere SteamID als der vorige) der Zeitpunkt direkt
   * nach dem vorigen Beleg. Was danach geschah, kann schon dem neuen Spieler gehören.
   */
  changes: number[];
  stable: boolean;
}

type AssignRow = typeof fightAssignments.$inferSelect;

interface Model {
  base: Pick<FightsState, 'server' | 'relayId' | 'period' | 'from' | 'ids' | 'scopeCounts'>;
  scopes: Record<FightsScope, ScopeState>;
  fights: Map<string, Fight>;
  /** Schlüssel der Gegnerliste → SteamID (nur für `trackInput`) */
  steamIds: Map<string, string>;
  labels: Map<string, string>;
  /** Kampf → Zeitpunkt seiner Todesmeldung (für den Todesort) */
  deathAt: Map<string, number>;
  /** Kampf-ID oder Schlüssel der Gegnerliste → Kennungen, die „Zuweisen …“ dort betrifft */
  targets: Map<string, Target[]>;
  evidence: Map<string, Evidence>;
}

/** Abschnitt einer Kennung, in dem `at` liegt: Zahl der Widersprüche bis dahin */
const segmentOf = (ev: Evidence | undefined, at: number) => (ev ? ev.changes.filter((c) => c <= at).length : 0);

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
  /** Ist die App am Companion-Server angemeldet („Tracken“ nur dann, RCP-0061)? */
  trackable: () => boolean;
  /**
   * Getrackte Spieler aus „Spieler & Tracker“ (RCP-0050): nur BM-Spieler-ID und Name aus der Liste des
   * Companion-Servers; `undefined`: nicht angemeldet
   */
  tracked?: () => { id: string; name: string }[] | undefined;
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
  /** Jüngstes Kampf-Log oder jüngste Todesmeldung, die keinem Server zuzuordnen war und deshalb verworfen wurde */
  let droppedAt: number | null = null;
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

  /** Nur so junge verworfene Zeilen meldet die Ansicht */
  const DROPPED_FRESH_MS = 15 * 60_000;

  type NewHit = Omit<HitRow, 'id'>;

  /**
   * Zeile des Kampf-Logs → Treffer; `undefined`: zählt nicht (Bauteil, Objekt, Tier, fremde Zeile) */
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
    // eigene Schüsse nach dem eigenen Tod (am echten Log `you died first ()`, `you died first (killed)`)
    if (row.info.startsWith('you died first')) return undefined;
    /** Umweltquelle (RCP-0050): nur NPCs, Fallen und Geschütze (Tabelle und Muster in `shared/fights.ts`) */
    const env = (token: string) => {
      const src = envSource(token);
      return !src || src.id === ENTITY_SOURCE ? '' : ENV + token;
    };
    if (row.attacker === 'you') {
      const opponent = player(row.target) || env(row.target);
      if (opponent) return { ...base, opponent, out: true };
      // ein Schuss, der an Deckung endete: kein Ziel, zählt nur als Vermerk am Kampf
      if (row.target === 'N/A' && row.info === 'projectile_los_detailed') return { ...base, opponent: '', out: true };
      return undefined;
    }
    if (row.target === 'you') {
      const opponent = player(row.attacker) || env(row.attacker);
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
            // nur Spieler nennen sich in der Todesmeldung mit SteamID (RCP-0050: keine Umweltquellen)
            sql`${fightHits.opponent} not like 'e:%'`,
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
      // Zuweisungen (RCP-0050): älter als die Aufbewahrung oder aus einem früheren Wipe
      removed += tx.delete(fightAssignments).where(lt(fightAssignments.at, old)).run().changes;
      for (const [relayId, wipe] of Object.entries(memo.wipes)) {
        removed += tx
          .delete(fightAssignments)
          .where(
            and(
              eq(fightAssignments.relayId, relayId),
              sql`((${fightAssignments.wipeAt} is not null and ${fightAssignments.wipeAt} <> ${wipe}) or (${fightAssignments.wipeAt} is null and ${fightAssignments.at} < ${wipe}))`,
            ),
          )
          .run().changes;
      }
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
    const droppedBefore = droppedAt;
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
      if (!relayId) {
        // sichtbar machen statt still verwerfen: die Ansicht sagt, dass dieses Log nicht gezählt wurde
        // nur Frisches: beim Start liest die App auch alte Zeilen einer früheren Verbindung
        if (e.at > t - DROPPED_FRESH_MS && e.at < t + 120_000) droppedAt = Math.max(droppedAt ?? 0, e.at);
        continue;
      }
      if (e.kind === 'hits') lastLogAt = Math.max(lastLogAt ?? 0, e.at);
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
    if (deaths.length === 0 && tables.length === 0) return lastLogAt !== logBefore || droppedAt !== droppedBefore;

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
          if (isPlayerId(hit.opponent)) ensureOpponent(tx, hit.relayId, hit.epoch, hit.opponent);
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
    return added > 0 || lastLogAt !== logBefore || droppedAt !== droppedBefore;
  }

  /** Beginn des Zeitraums; `null`: unbekannt */
  function periodStart(relayId: string, period: FightsPeriod): number | null {
    if (period === 'today') return dayStart(now());
    if (period === 'session') return session ?? null;
    return memo.wipes[relayId] ?? null;
  }

  /** Gilt die Zuweisung im laufenden Wipe? Ohne bekannte Wipe-Zeit jede */
  const inWipe = (a: AssignRow, wipe: number | undefined) =>
    wipe === undefined || a.wipeAt === wipe || (a.wipeAt === null && a.at >= wipe);

  /**
   * Belege je Kennung im laufenden Wipe (ohne bekannte Wipe-Zeit: alles Gespeicherte): Todesmeldungen, die das
   * Kampf-Log eindeutig einer Kennung zugeordnet hat (`fight_deaths.opponent`, RCP-0048). Eigene Tabelle gibt es nicht.
   */
  function evidenceOf(relayId: string): Map<string, Evidence> {
    const rows = db
      .select({
        at: fightDeaths.at,
        epoch: fightDeaths.epoch,
        opponent: fightDeaths.opponent,
        steamId: fightDeaths.steamId,
        name: fightDeaths.name,
      })
      .from(fightDeaths)
      .where(
        and(
          eq(fightDeaths.relayId, relayId),
          gte(fightDeaths.at, memo.wipes[relayId] ?? 0),
          isNotNull(fightDeaths.opponent),
          isNotNull(fightDeaths.steamId),
        ),
      )
      .orderBy(fightDeaths.at)
      .all();
    const out = new Map<string, Evidence>();
    for (const r of rows) {
      if (!r.opponent || !r.steamId || !isPlayerId(r.opponent)) continue;
      let ev = out.get(r.opponent);
      if (!ev) out.set(r.opponent, (ev = { list: [], epochs: new Set(), changes: [], stable: false }));
      const prev = ev.list.at(-1);
      if (prev && prev.steamId !== r.steamId) ev.changes.push(prev.at + 1);
      ev.list.push({ at: r.at, steamId: r.steamId, name: r.name ?? '', epoch: r.epoch });
      ev.epochs.add(r.epoch);
    }
    for (const ev of out.values()) {
      ev.stable =
        ev.changes.length === 0 &&
        ev.list.length >= STABLE_MIN_PAIRINGS &&
        ev.epochs.size >= STABLE_MIN_CONNECTIONS &&
        ev.list.at(-1)!.at - ev.list[0]!.at >= STABLE_MIN_SPAN_MS;
    }
    return out;
  }

  /** Zuweisungen von Hand des laufenden Wipes je Kennung, neueste zuerst */
  function assignmentsOf(relayId: string): Map<string, AssignRow[]> {
    const wipe = memo.wipes[relayId];
    const out = new Map<string, AssignRow[]>();
    const rows = db
      .select()
      .from(fightAssignments)
      .where(eq(fightAssignments.relayId, relayId))
      .orderBy(desc(fightAssignments.at), desc(fightAssignments.id))
      .all();
    for (const a of rows) {
      if (!inWipe(a, wipe)) continue;
      const list = out.get(a.opponent);
      if (list) list.push(a);
      else out.set(a.opponent, [a]);
    }
    return out;
  }

  function idsInfo(evidence: Map<string, Evidence>, assigns: Map<string, AssignRow[]>): FightIdsInfo {
    const all = [...evidence.values()];
    return {
      pairings: all.reduce((n, ev) => n + ev.list.length, 0),
      repeated: all.filter((ev) => ev.list.length >= 2).length,
      stable: all.filter((ev) => ev.stable).length,
      contradictions: all.filter((ev) => ev.changes.length > 0).length,
      assignments: [...assigns.values()].reduce((n, l) => n + l.length, 0),
    };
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
    /** Person zu einer SteamID; liegt ihr Tod vor dem gelesenen Zeitraum (stabile Kennung, Zuweisung), ein Nachschlag */
    const personOf = (steamId: string): { steamId: string; name: string; deathId: number } | undefined => {
      let p = latestName.get(steamId);
      if (!p) {
        const r = db
          .select({ id: fightDeaths.id, name: fightDeaths.name, at: fightDeaths.at })
          .from(fightDeaths)
          .where(and(eq(fightDeaths.relayId, relayId), eq(fightDeaths.steamId, steamId)))
          .orderBy(desc(fightDeaths.at))
          .limit(1)
          .get();
        if (!r?.name) return undefined;
        p = { name: r.name, deathId: r.id, at: r.at };
        latestName.set(steamId, p);
      }
      return { steamId, name: p.name, deathId: p.deathId };
    };

    // Kämpfe: Treffer je Kennung bzw. Umweltquelle, getrennt bei mehr als 30 s Pause
    const fights: Fight[] = [];
    const byKey = new Map<string, Fight[]>();
    const cover: HitRow[] = [];
    for (const h of hits) {
      if (!h.opponent) {
        cover.push(h);
        continue;
      }
      // früher gespeicherte Quellen, die nicht mehr zählen (Tiere, Feuer, Unbekanntes)
      if (isEnvId(h.opponent) && !envSource(h.opponent.slice(ENV.length))) continue;
      const key = `${h.epoch}:${h.opponent}`;
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      let f = list.at(-1);
      if (!f || h.at - f.end > FIGHT_GAP_MS) {
        const env = isEnvId(h.opponent);
        f = {
          id: '',
          epoch: h.epoch,
          opponent: h.opponent,
          hits: [],
          start: h.at,
          end: h.at,
          named: null,
          cover: 0,
          kind: env ? 'env' : 'player',
          source: env ? (envSource(h.opponent.slice(ENV.length)) ?? null) : null,
        };
        list.push(f);
        fights.push(f);
      }
      f.hits.push(h);
      f.end = h.at;
      if (!h.out && h.info === 'killed') f.fatalAt = h.at;
    }
    // Tode: zum Kampf der zugeordneten Kennung, sonst zunächst lose
    let loose: DeathRow[] = [];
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
    // Tode ohne Spieler und Umwelt-Kämpfe mit tödlichem Treffer auf mich, höchstens 5 s auseinander (RCP-0050): ein
    // eindeutiges Paar wird ein Kampf. `killed by GunTrap` nur mit der Selbstschussanlage, `killed by entity` mit
    // jeder Quelle; unbekannte Todesarten nie.
    const envFatals = fights
      .filter((f) => f.kind === 'env' && f.fatalAt !== undefined)
      .sort((x, y) => x.fatalAt! - y.fatalAt!);
    if (envFatals.length > 0 && loose.length > 0) {
      const merged = new Set<DeathRow>();
      for (const d of loose) {
        if (d.steamId || !d.cause) continue;
        const cs = causeSource(d.cause);
        if (!cs) continue;
        const near: Fight[] = [];
        for (
          let i = lower(envFatals, d.at - DEATH_MATCH_MS, (f) => f.fatalAt!);
          i < envFatals.length && envFatals[i]!.fatalAt! <= d.at + DEATH_MATCH_MS;
          i++
        ) {
          const f = envFatals[i]!;
          if (!f.death && (cs.id === ENTITY_SOURCE || f.opponent === ENV + cs.id)) near.push(f);
        }
        if (near.length === 1 && deathsNear(near[0]!.fatalAt!) === 1) {
          near[0]!.death = d;
          merged.add(d);
        }
      }
      if (merged.size > 0) loose = loose.filter((d) => !merged.has(d));
    }
    // Lose Tode und Kämpfe mit tödlichem Treffer auf mich ohne Todesmeldung, höchstens 5 s auseinander, sind derselbe
    // Tod (das Kampf-Log ließ sich der Meldung nicht eindeutig zuordnen, oder die Verbindung wurde verschieden
    // erkannt): eindeutige Paare werden ein Kampf mit Namen; bei mehreren Möglichkeiten zählt der Tod nur einmal,
    // der Kampf bleibt ohne Namen neben der Meldung stehen.
    const fatals = fights
      .filter((f) => f.kind === 'player' && !f.death && f.fatalAt !== undefined)
      .sort((x, y) => x.fatalAt! - y.fatalAt!);
    if (fatals.length > 0 && loose.length > 0) {
      const merged = new Set<DeathRow>();
      for (const d of loose) {
        const start = lower(fatals, d.at - DEATH_MATCH_MS, (f) => f.fatalAt!);
        const near: Fight[] = [];
        for (let i = start; i < fatals.length && fatals[i]!.fatalAt! <= d.at + DEATH_MATCH_MS; i++) {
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
      if (merged.size > 0) loose = loose.filter((d) => !merged.has(d));
    }
    // Ein Umwelt-Kampf mit tödlichem Treffer ohne eigene Todesmeldung, neben dem eine andere steht: der Tod zählt dort
    if (envFatals.length > 0) {
      const times = deathRows.filter((d) => d.at >= since).map((d) => d.at);
      for (const f of envFatals) {
        if (f.death) continue;
        const i = lower(times, f.fatalAt! - DEATH_MATCH_MS, (t) => t);
        if (i < times.length && times[i]! <= f.fatalAt! + DEATH_MATCH_MS) f.paired = true;
      }
    }
    for (const d of loose) {
      const cs = !d.steamId && d.cause ? causeSource(d.cause) : undefined;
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
        kind: d.steamId ? 'player' : cs ? 'env' : 'none',
        source: cs ?? null,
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
    // Namen: der eigene Tod des Kampfes, sonst der zeitlich nächste Tod derselben Kennung in derselben Verbindung,
    // sonst eine stabile Kennung im Wipe (RCP-0050), sonst eine Zuweisung von Hand (RCP-0050)
    const evidence = evidenceOf(relayId);
    const assigns = assignmentsOf(relayId);
    const wipeFrom = memo.wipes[relayId];
    for (const f of fights) {
      if (f.death?.steamId && f.death.name) {
        f.person = personOf(f.death.steamId);
        if (f.person) f.named = 'death';
      } else if (isPlayerId(f.opponent)) {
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
          if (f.person) f.named = 'earlier';
        }
        const ev = evidence.get(f.opponent);
        if (!f.person && ev?.stable && (wipeFrom === undefined || f.start >= wipeFrom)) {
          f.person = personOf(ev.list.at(-1)!.steamId);
          if (f.person) f.named = 'stable';
        }
      }
      if (!isPlayerId(f.opponent) || f.hits.length === 0) continue;
      const list = assigns.get(f.opponent);
      if (!list || (wipeFrom !== undefined && f.end < wipeFrom)) continue;
      const ev = evidence.get(f.opponent);
      const seg = segmentOf(ev, f.start);
      const a = list.find((x) => segmentOf(ev, x.anchorAt) === seg);
      if (!a) f.mark = { name: list[0]!.name, state: 'suspended' };
      else if (f.person) {
        // ein Beleg aus einer Todesmeldung geht vor; die Ansicht zeigt das
        f.mark = {
          name: a.name,
          state: a.refKind === 'opponent' && a.refId === f.person.steamId ? 'confirmed' : 'overridden',
        };
      } else {
        f.assigned = a;
        f.named = 'assigned';
        f.mark = { name: a.name, state: ev && ev.changes.length > 0 ? 'uncertain' : 'active' };
      }
    }
    // Schüsse „durch Deckung“: zum zeitlich nächsten Kampf mit Treffern, wenn er höchstens 30 s entfernt ist.
    // Kämpfe stehen dafür je Verbindung in Abschnitten von 30 s; nachgesehen wird im eigenen und in den Nachbarn.
    if (cover.length > 0) {
      const slots = new Map<string, Fight[]>();
      for (const f of fights) {
        if (f.hits.length === 0 || f.kind !== 'player') continue;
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

    // Zeilen für frei eingegebene Namen: gleicher Name (Groß-/Kleinschreibung egal), eine Zeile
    const freeKey = new Map<string, number>();
    for (const list of assigns.values()) {
      for (const a of list) {
        if (a.refKind) continue;
        const k = a.name.toLocaleLowerCase('de-DE');
        freeKey.set(k, Math.min(freeKey.get(k) ?? Infinity, a.id));
      }
    }

    const trackable = opts.trackable();
    const steamIds = new Map<string, string>();
    const labels = new Map<string, string>();
    const targets = new Map<string, Target[]>();
    const addTarget = (key: string, t: Target) => {
      const list = targets.get(key) ?? [];
      const same = list.find((x) => x.opponent === t.opponent);
      if (same) same.anchor = Math.max(same.anchor, t.anchor);
      else list.push(t);
      targets.set(key, list);
    };

    interface Calc {
      f: Fight;
      summary: FightSummary;
      out: HitRow[];
      inn: HitRow[];
      counted: boolean;
      dealt: number;
      taken: number;
    }
    const calcs: Calc[] = [];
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
      let canTrack = false;
      if (f.person) {
        key = `n${f.person.deathId}`;
        label = f.person.name;
        steamIds.set(key, f.person.steamId);
        canTrack = trackable;
      } else if (f.assigned) {
        const a = f.assigned;
        const p = a.refKind === 'opponent' && a.refId ? personOf(a.refId) : undefined;
        if (p) {
          // derselbe Spieler wie ein bekannter Gegner: dieselbe Zeile, „Tracken“ wie dort
          key = `n${p.deathId}`;
          label = p.name;
          steamIds.set(key, p.steamId);
          canTrack = trackable;
        } else if (a.refKind === 'tracked' && a.refId) {
          key = `t${a.refId}`;
          label = a.name;
        } else {
          key = `a${freeKey.get(a.name.toLocaleLowerCase('de-DE')) ?? a.id}`;
          label = a.name;
          canTrack = trackable;
        }
      } else if (f.kind === 'player' && f.opponent) {
        key = `u${number?.id ?? `${f.epoch}.${f.opponent}`}`;
        label = number ? `Unbekannt #${number.nr}` : 'Unbekannt';
      } else if (f.source) {
        label = f.source.label;
      }
      labels.set(f.id, label);
      // auch an einem Kampf, dessen Name aus einer Todesmeldung kommt, wenn dort eine Zuweisung steht (ändern, aufheben)
      const canAssign = f.kind === 'player' && isPlayerId(f.opponent) && f.hits.length > 0 && (!f.person || !!f.mark);
      if (canAssign) {
        addTarget(f.id, { opponent: f.opponent, anchor: f.start });
        if (key) addTarget(key, { opponent: f.opponent, anchor: f.start });
      }
      const summary: FightSummary = {
        id: f.id,
        start: f.start,
        durationMs: f.end - f.start,
        opponent: label,
        opponentKey: f.kind === 'player' ? key : null,
        named: f.named,
        kind: f.kind,
        source: f.source,
        assignment: f.mark ?? null,
        canAssign,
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
        canTrack: canTrack && f.kind === 'player',
        place: null,
      };
      if (f.death) deathAt.set(f.id, f.death.at);
      // der Tod zählt einmal: steht die Todesmeldung daneben für sich, dann dort
      calcs.push({ f, summary, out, inn, counted: death && !f.paired, dealt, taken });
    }

    const inScope = (c: Calc, scope: FightsScope) =>
      scope === 'all' || (scope === 'env' ? c.f.kind === 'env' : c.f.kind !== 'env');
    const aggregate = (scope: FightsScope): ScopeState => {
      interface Agg extends FightOpponent {
        theirs: string[];
      }
      const opponents = new Map<string, Agg>();
      const sources = new Map<string, FightSourceRow>();
      const totals: FightsState['totals'] = { ...EMPTY_TOTALS };
      const weapons = new Map<string, { hits: number; damage: number; head: number; dist: number; distN: number }>();
      const zones = new Map<FightZoneId, { out: number; in: number }>(ZONE_ORDER.map((z) => [z, { out: 0, in: 0 }]));
      const list: FightSummary[] = [];
      for (const c of calcs) {
        if (!inScope(c, scope)) continue;
        const { f, summary, out, inn, counted, dealt, taken } = c;
        list.push(summary);
        const named = f.named !== null;
        totals.kills += summary.kills;
        if (named) totals.killsNamed += summary.kills;
        if (counted) {
          totals.deaths++;
          if (named) totals.deathsNamed++;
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
        const key = summary.opponentKey;
        if (f.kind === 'player' && key) {
          const o =
            opponents.get(key) ??
            ({
              key,
              name: summary.opponent,
              anon: f.named === null,
              kills: 0,
              deaths: 0,
              dealt: 0,
              taken: 0,
              weapons: [],
              lastAt: 0,
              canTrack: summary.canTrack,
              assigned: false,
              uncertain: false,
              canAssign: false,
              stable: false,
              theirs: [],
            } satisfies Agg);
          o.kills += summary.kills;
          if (counted) o.deaths++;
          o.dealt += dealt;
          o.taken += taken;
          o.lastAt = Math.max(o.lastAt, f.end);
          o.theirs.push(...inn.map((h) => h.weapon).filter((w) => w && w !== 'N/A'));
          if (f.named === 'assigned') o.assigned = true;
          if (f.named === 'stable') o.stable = true;
          if (f.mark && (f.mark.state === 'uncertain' || f.mark.state === 'suspended')) o.uncertain = true;
          if (summary.canAssign) o.canAssign = true;
          // eine Zeile mit Namen bleibt mit Namen, auch wenn ein Kampf darin von Hand benannt ist
          if (f.named !== null) o.anon = false;
          opponents.set(key, o);
        }
        if (f.kind === 'env' && f.source) {
          const r =
            sources.get(f.source.id) ??
            ({
              ...f.source,
              taken: 0,
              dealt: 0,
              deaths: 0,
              kills: 0,
              hitsIn: 0,
              hitsOut: 0,
              lastAt: 0,
            } satisfies FightSourceRow);
          r.taken += taken;
          r.dealt += dealt;
          if (counted) r.deaths++;
          r.kills += summary.kills;
          r.hitsIn += inn.length;
          r.hitsOut += out.length;
          r.lastAt = Math.max(r.lastAt, f.end);
          sources.set(f.source.id, r);
        }
      }
      totals.dealt = round1(totals.dealt);
      totals.taken = round1(totals.taken);
      return {
        totals,
        fights: list,
        fightCount: list.length,
        opponents: [...opponents.values()]
          .map(({ theirs, ...o }) => ({
            ...o,
            dealt: round1(o.dealt),
            taken: round1(o.taken),
            weapons: ranked(theirs).slice(0, 3),
          }))
          .sort((a, b) => b.lastAt - a.lastAt)
          .slice(0, 50),
        weapons: [...weapons.entries()]
          .map(([weapon, w]) => ({
            weapon,
            hits: w.hits,
            damage: round1(w.damage),
            headHits: w.head,
            avgDistance: w.distN > 0 ? round1(w.dist / w.distN) : null,
          }))
          .sort((a, b) => b.damage - a.damage || b.hits - a.hits)
          .slice(0, 12),
        zones: ZONE_ORDER.map((zone) => ({ zone, ...zones.get(zone)! })),
        sources: [...sources.values()]
          .map((r) => ({ ...r, taken: round1(r.taken), dealt: round1(r.dealt) }))
          .sort((a, b) => b.lastAt - a.lastAt)
          .slice(0, 50),
      };
    };
    const scopes = {
      players: aggregate('players'),
      env: aggregate('env'),
      all: aggregate('all'),
    } satisfies Record<FightsScope, ScopeState>;

    return {
      base: {
        server: name,
        relayId,
        period,
        from,
        ids: idsInfo(evidence, assigns),
        scopeCounts: { players: scopes.players.fightCount, env: scopes.env.fightCount, all: scopes.all.fightCount },
      },
      scopes,
      fights: new Map(fights.map((f) => [f.id, f])),
      steamIds,
      labels,
      deathAt,
      targets,
      evidence,
    };
  }

  /** Gerechneter Stand je Zeitraum: gilt, bis sich die Daten (`version`) oder der Zeitraum ändern */
  function model(relayId: string, name: string, period: FightsPeriod): Model {
    // Belege und Zuweisungen hängen an der Wipe-Zeit, auch für „Heute“ und „Diese Sitzung“
    const key = `${relayId}|${periodStart(relayId, period)}|${memo.wipes[relayId]}|${version}|${opts.trackable()}`;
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
  const scopeOf = (raw: unknown): FightsScope =>
    FIGHTS_SCOPES.includes(raw as FightsScope) ? (raw as FightsScope) : 'players';
  const EMPTY_IDS: FightIdsInfo = { pairings: 0, repeated: 0, stable: 0, contradictions: 0, assignments: 0 };

  /** Ziele hinter einem Schlüssel der Ansicht (Kampf-ID oder Zeile der Gegnerliste), nur auf dem aktiven Server */
  function targetsOf(
    key: unknown,
    period: unknown,
  ): { relayId: string; m: Model; key: string; targets: Target[] } | undefined {
    const active = opts.active();
    if (!active || typeof key !== 'string' || !/^[dhunat][0-9.]{1,40}$/.test(key)) return undefined;
    const m = model(active.relayId, active.name, periodOf(period));
    const targets = m.targets.get(key);
    return targets && targets.length > 0 ? { relayId: active.relayId, m, key, targets } : undefined;
  }

  /** Bekannte Gegner dieses Servers: Namen aus Todesmeldungen, jüngster Name je SteamID, ohne SteamID nach außen */
  function knownOpponents(relayId: string): { key: string; name: string }[] {
    const rows = db
      .select({ id: fightDeaths.id, steamId: fightDeaths.steamId, name: fightDeaths.name })
      .from(fightDeaths)
      .where(and(eq(fightDeaths.relayId, relayId), isNotNull(fightDeaths.steamId), isNotNull(fightDeaths.name)))
      .orderBy(desc(fightDeaths.at))
      .limit(DEATHS_MAX)
      .all();
    const seen = new Set<string>();
    const out: { key: string; name: string }[] = [];
    for (const r of rows) {
      if (!r.steamId || !r.name || seen.has(r.steamId)) continue;
      seen.add(r.steamId);
      out.push({ key: `n${r.id}`, name: r.name });
      if (out.length >= 50) break;
    }
    return out;
  }

  /** Getrackte Spieler: BM-Spieler-ID und Name, sonst nichts; `null` ohne Modul */
  function trackedList(): { id: string; name: string }[] | null {
    const list = opts.tracked?.();
    if (!list) return null;
    const seen = new Set<string>();
    const out: { id: string; name: string }[] = [];
    for (const t of list) {
      const name = printable(t.name, NAME_MAX);
      if (!/^[0-9A-Za-z]{1,24}$/.test(t.id) || !name || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push({ id: t.id, name });
      if (out.length >= 100) break;
    }
    return out;
  }

  /** Auswahl beim Zuweisen → Name und Verweis; `string`: Fehlertext */
  function choiceOf(
    relayId: string,
    raw: unknown,
  ): { name: string; refKind: string | null; refId: string | null } | string {
    const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (c.kind === 'opponent') {
      if (typeof c.key !== 'string' || !/^n\d{1,12}$/.test(c.key)) return 'Diesen Gegner gibt es nicht mehr.';
      const row = db
        .select({ steamId: fightDeaths.steamId, name: fightDeaths.name })
        .from(fightDeaths)
        .where(and(eq(fightDeaths.id, Number(c.key.slice(1))), eq(fightDeaths.relayId, relayId)))
        .get();
      if (!row?.steamId || !row.name) return 'Diesen Gegner gibt es nicht mehr.';
      return { name: row.name, refKind: 'opponent', refId: row.steamId };
    }
    if (c.kind === 'tracked') {
      const list = trackedList();
      if (!list) return 'Nicht am Companion-Server angemeldet.';
      const t = typeof c.id === 'string' ? list.find((x) => x.id === c.id) : undefined;
      if (!t) return 'Diesen Spieler trackt die App nicht (mehr).';
      return { name: printable(t.name, ASSIGN_NAME_MAX), refKind: 'tracked', refId: t.id };
    }
    if (c.kind === 'name') {
      const name = typeof c.name === 'string' && c.name.length <= 200 ? printable(c.name, ASSIGN_NAME_MAX) : '';
      if (!name) return `Bitte einen Namen eingeben (höchstens ${ASSIGN_NAME_MAX} Zeichen).`;
      return { name, refKind: null, refId: null };
    }
    return 'Unbekannte Auswahl.';
  }

  /** Zuweisungen einer Kennung, die im Abschnitt von `anchor` gelten (bzw. aus einem früheren Wipe stammen) */
  function sameSegment(
    relayId: string,
    m: Model,
    t: Target,
  ): { stale: AssignRow[]; same: AssignRow[]; all: AssignRow[] } {
    const wipe = memo.wipes[relayId];
    const ev = m.evidence.get(t.opponent);
    const seg = segmentOf(ev, t.anchor);
    const rows = db
      .select()
      .from(fightAssignments)
      .where(and(eq(fightAssignments.relayId, relayId), eq(fightAssignments.opponent, t.opponent)))
      .orderBy(desc(fightAssignments.at), desc(fightAssignments.id))
      .all();
    const all = rows.filter((a) => inWipe(a, wipe));
    return {
      stale: rows.filter((a) => !inWipe(a, wipe)),
      same: all.filter((a) => segmentOf(ev, a.anchorAt) === seg),
      all,
    };
  }

  const changed = () => {
    version++;
    cache.clear();
    notify();
  };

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
      const scope = scopeOf(q.scope);
      const limit =
        typeof q.limit === 'number' && Number.isInteger(q.limit)
          ? Math.max(1, Math.min(FIGHTS_LIMIT_MAX, q.limit))
          : FIGHTS_LIMIT;
      const active = opts.active();
      const rest = { source: sourceOf(), lastLogAt, droppedAt, stored: counts() };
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
          scope,
          sources: [],
          scopeCounts: { players: 0, env: 0, all: 0 },
          ids: EMPTY_IDS,
          ...rest,
        };
      }
      learnWipe();
      const m = model(active.relayId, active.name, period);
      const state = m.scopes[scope];
      const wipeFrom = memo.wipes[active.relayId];
      const where = places(active.relayId);
      const fights = state.fights.slice(0, limit).map((f) => {
        const at = m.deathAt.get(f.id);
        // nur Tode des laufenden Wipes: der Ort gehört zur Karte dieses Wipes
        return at !== undefined && wipeFrom !== undefined && at >= wipeFrom ? { ...f, place: placeOf(where, at) } : f;
      });
      return { ...m.base, ...state, fights, scope, ...rest };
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
      if (!active || typeof key !== 'string' || !/^[na]\d{1,12}$/.test(key)) {
        return { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
      }
      if (!opts.trackable()) return { ok: false, text: 'Nicht am Companion-Server angemeldet.' };
      if (key.startsWith('a')) {
        // von Hand benannt (RCP-0050): nur der Name, eine SteamID gibt es dazu nicht
        const a = db
          .select({ name: fightAssignments.name, refKind: fightAssignments.refKind })
          .from(fightAssignments)
          .where(and(eq(fightAssignments.id, Number(key.slice(1))), eq(fightAssignments.relayId, active.relayId)))
          .get();
        return a && !a.refKind ? { ok: true, input: a.name } : { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
      }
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
          tx.delete(fightAssignments).run();
        });
        // Namen und SteamIDs sollen auch nicht im WAL stehen bleiben
        scrubWal(db, log, 'app');
        // was im Log des Clients noch steht, liest die App nicht wieder ein
        memo = { ...memo, clearedAt: now() };
        saveMemo();
        version++;
        cache.clear();
        lastLogAt = null;
        droppedAt = null;
        notify();
        return { ok: true, text: 'Kampf-Daten gelöscht.' };
      } catch (e) {
        log('app', `Kämpfe: Löschen fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        return { ok: false, text: 'Die Kampf-Daten ließen sich nicht löschen.' };
      }
    },
    assignInfo(key, period) {
      const t = targetsOf(key, period);
      if (!t) return null;
      const { m, targets, relayId } = t;
      const evs = targets.map((x) => m.evidence.get(x.opponent)).filter((e): e is Evidence => !!e);
      const list = evs.flatMap((e) => e.list).sort((a, b) => a.at - b.at);
      const first = targets[0]!;
      const seg = sameSegment(relayId, m, first);
      const cur = seg.same[0];
      const ev = m.evidence.get(first.opponent);
      const label =
        m.labels.get(t.key) ??
        FIGHTS_SCOPES.flatMap((sc) => m.scopes[sc].opponents).find((o) => o.key === t.key)?.name ??
        '';
      return {
        label,
        kennungen: targets.length,
        current: cur
          ? {
              name: cur.name,
              via: cur.refKind === 'opponent' ? 'opponent' : cur.refKind === 'tracked' ? 'tracked' : 'name',
              state: ev && ev.changes.length > 0 ? 'uncertain' : 'active',
            }
          : null,
        evidence: {
          pairings: list.length,
          connections: new Set(list.map((x) => x.epoch)).size,
          spanMs: list.length > 0 ? list.at(-1)!.at - list[0]!.at : 0,
          contradiction: evs.some((e) => e.changes.length > 0),
          stable: evs.some((e) => e.stable),
          name: list.at(-1)?.name || null,
        },
        server: m.base.ids,
        opponents: knownOpponents(relayId),
        tracked: trackedList(),
      };
    },
    assign(key, period, rawChoice) {
      try {
        const t = targetsOf(key, period);
        if (!t) return { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
        const choice = choiceOf(t.relayId, rawChoice);
        if (typeof choice === 'string') return { ok: false, text: choice };
        const count =
          db
            .select({ n: sql<number>`count(*)` })
            .from(fightAssignments)
            .where(eq(fightAssignments.relayId, t.relayId))
            .get()?.n ?? 0;
        if (count + t.targets.length > ASSIGNMENTS_MAX) {
          return { ok: false, text: `Höchstens ${ASSIGNMENTS_MAX} Zuweisungen je Server.` };
        }
        const wipe = memo.wipes[t.relayId];
        const at = now();
        db.transaction((tx) => {
          for (const target of t.targets) {
            const { stale, same } = sameSegment(t.relayId, t.m, target);
            for (const a of [...stale, ...same]) tx.delete(fightAssignments).where(eq(fightAssignments.id, a.id)).run();
            tx.insert(fightAssignments)
              .values({
                relayId: t.relayId,
                opponent: target.opponent,
                name: choice.name,
                refKind: choice.refKind,
                refId: choice.refId,
                anchorAt: target.anchor,
                wipeAt: wipe ?? null,
                at,
              })
              .run();
          }
        });
        changed();
        return { ok: true, text: `Zugewiesen: ${choice.name}` };
      } catch (e) {
        log('app', `Kämpfe: Zuweisen fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        return { ok: false, text: 'Die Zuweisung ließ sich nicht speichern.' };
      }
    },
    unassign(key, period) {
      try {
        const t = targetsOf(key, period);
        if (!t) return { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
        let removed = 0;
        db.transaction((tx) => {
          for (const target of t.targets) {
            const { stale, same, all } = sameSegment(t.relayId, t.m, target);
            // eine ausgesetzte Zuweisung (anderer Abschnitt) hebt „Aufheben“ ebenso auf
            for (const a of [...stale, ...(same.length > 0 ? same : all)]) {
              removed += tx.delete(fightAssignments).where(eq(fightAssignments.id, a.id)).run().changes;
            }
          }
        });
        if (removed === 0) return { ok: false, text: 'Hier gibt es keine Zuweisung.' };
        changed();
        return { ok: true, text: 'Zuweisung aufgehoben.' };
      } catch (e) {
        log('app', `Kämpfe: Aufheben fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        return { ok: false, text: 'Die Zuweisung ließ sich nicht aufheben.' };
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
