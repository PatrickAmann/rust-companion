// Session-Statistik: schreibt aus jedem Team-Stand der Übersicht (keine eigene Abfrage) je Teammitglied und Wipe
// Online-Zeit, Strecke, Zeit ohne Bewegung, Tode, Überlebenszeiten, Wegpunkte und Todesorte fort (RCP-0035).
// Die App erfasst nur, solange sie läuft und verbunden ist: Lücken zählen nicht, die Abdeckung wird mitgeführt.
import { and, asc, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { statsBuckets, statsDeaths, statsMembers, statsTrack, statsWipes } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import {
  MEMBER_COLORS,
  PATH_HOURS,
  STATS_RANGES,
  type ActionResult,
  type MapContext,
  type MapDeath,
  type MapPathOptions,
  type MapTrack,
  type MapTrackMember,
  type MapTracks,
  type StatsDeath,
  type StatsMember,
  type StatsRange,
  type StatsState,
  type StatsWipe,
  type TeamMemberSummary,
} from '../shared/api.js';
import { gridLabel, insideMap } from '../shared/mapgeo.js';
import { plainLink, type LinkState } from './link.js';
import type { Store } from './settings.js';

const HOUR_MS = 3_600_000;
/** Zwei Team-Stände gelten als zusammenhängend, wenn sie höchstens so weit auseinanderliegen (Takt 15 s) */
export const GAP_MS = 45_000;
/** Ohne Bewegung ab dieser Dauer … */
export const AFK_AFTER_MS = 180_000;
/** … innerhalb dieses Umkreises (Meter) */
export const AFK_RADIUS_M = 3;
/** Kleinere Bewegungen zwischen zwei Ständen zählen nicht als Strecke (Zittern der Position) */
export const MOVE_MIN_M = 0.5;
/** Schneller geht es im Spiel nicht: mehr Abstand in einem Schritt ist ein Sprung und keine Strecke */
export const JUMP_MPS = 45;
export const JUMP_MIN_M = 100;
/** Ein neuer Wegpunkt erst ab dieser Entfernung vom letzten */
export const TRACK_STEP_M = 15;
/** Höchstzahl der Wegpunkte je Mitglied und Wipe; darüber werden die ältesten ausgedünnt */
export const TRACK_MAX = 20_000;
/** Höchstzahl der Tode je Wipe */
export const DEATHS_MAX = 10_000;
/** So viele Wipes je Server bleiben gespeichert */
export const WIPES_KEEP = 6;
/** Schreiben in die Datenbank höchstens so oft (Tode sofort) */
export const FLUSH_MS = 60_000;
/**
 * Meldet der Server `deathTime` erst nach `isAlive` (oder umgekehrt), ist es derselbe Tod: so weit dürfen
 * Beobachtung und `deathTime` auseinanderliegen (Takt plus abweichende Uhren von Server und Rechner)
 */
export const DEATH_SKEW_MS = 120_000;
/** Ist der Tote schon respawnt, gilt die letzte bekannte Position als Ort des Todes, wenn sie höchstens so alt ist */
export const DEATH_PLACE_MS = 300_000;
/** Höchstzahl der Punkte je Mitglied, die an die Karte gehen (harte Grenze) */
export const SHOW_POINTS_MAX = 1500;
/** Kantenlänge einer Zelle der Todes-Heatmap in Metern */
export const HEAT_CELL_M = 40;
const HEAT_MAX = 1500;
const MAP_DEATHS_MAX = 100;
const CHART_DAYS_MAX = 62;
const PATHS_KEY = 'desktopMapPaths';
const HIDDEN_MAX = 64;
/** Steht für die App selbst: ihre Stunden-Einträge sind die Abdeckung */
const APP = '';

export interface WipeInfo {
  /** Kennung des Wipes (wie `wipeKey` der Karte) */
  key: string;
  /** ms seit Epoche; 0, wenn unbekannt */
  wipeAt: number;
  mapSize: number;
}

/** Was die Statistik zu einem Mitglied zwischen zwei Ständen im Speicher hält */
interface Live {
  id: number;
  /** Zeitpunkt des letzten Stands mit diesem Mitglied; `undefined`: in dieser Sitzung noch keiner */
  at: number | undefined;
  /** Der Eintrag ist mit diesem Stand entstanden: frühere Tode sind unbekannt */
  fresh: boolean;
  name: string;
  online: boolean;
  alive: boolean;
  x: number | null;
  y: number | null;
  deathAt: number;
  spawnAt: number;
  /** Seit wann und wo das Mitglied steht; `counted`: die Zeit zählt schon als AFK */
  still?: { x: number; y: number; since: number; counted: boolean };
  /** Letzter gespeicherter Wegpunkt */
  point?: { x: number; y: number };
  points: number;
  /** Der nächste Wegpunkt beginnt einen neuen Linienzug */
  brk: boolean;
  /** Zuletzt über `deathTime` gezählter Tod: `serverAt` ist dessen `deathTime`, `at` der Zeitpunkt der Beobachtung */
  counted?: { serverAt: number; at: number };
}

interface Scope {
  wipeId: number;
  relayId: string;
  key: string;
  mapSize: number;
  appId: number;
  /** Frühester Stand dieses Wipes */
  firstAt: number;
  /** Zeitpunkt des letzten Stands */
  at: number | undefined;
  members: Map<string, Live>;
}

interface Bucket {
  memberId: number;
  hour: number;
  seen: number;
  online: number;
  afk: number;
  meters: number;
}

export interface DesktopStats {
  /** Neuer Team-Stand des Servers (aus der Übersicht) */
  team(relayId: string, team: TeamMemberSummary[]): void;
  /** Wie `team`, mit Wipe und Zeitpunkt von außen (Tests, Probe-Modus) */
  sample(relayId: string, wipe: WipeInfo, team: TeamMemberSummary[], at: number): void;
  read(query?: unknown): StatsState;
  reset(wipeId: number): ActionResult;
  /** Wege und Heatmap zur Karte */
  tracks(ctx: MapContext, want: { paths: boolean; heat: boolean }): MapTracks;
  /** Jüngste Tode mit Ort für die Karte */
  mapDeaths(relayId: string, wipe: string, mapSize: number): MapDeath[];
  pathOptions(): MapPathOptions;
  setPathOptions(patch: unknown): MapPathOptions;
  /** Schreibt Ausstehendes in die Datenbank */
  flush(): void;
  stop(): void;
}

export function cleanPathOptions(raw: unknown): Partial<MapPathOptions> {
  const out: Partial<MapPathOptions> = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if ((PATH_HOURS as readonly unknown[]).includes(r.hours)) out.hours = r.hours as MapPathOptions['hours'];
  if (Array.isArray(r.hidden)) {
    out.hidden = [...new Set(r.hidden.filter((v): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v)))].slice(
      0,
      HIDDEN_MAX,
    );
  }
  return out;
}

const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);
const validId = (id: string) => /^\d{1,20}$/.test(id) && id !== '0';
/** Beginn des Tages (Ortszeit), in dem `t` liegt */
const dayStart = (t: number) => new Date(t).setHours(0, 0, 0, 0);

export function createStats(opts: {
  db: Db;
  servers: ServerLink;
  now: () => number;
  log: Log;
  /** Wipe des Servers laut Serverinfo der bestehenden Verbindung; `undefined`: noch unbekannt (dann wird nichts erfasst) */
  wipe: (relayId: string) => WipeInfo | undefined;
  /** SteamID des gekoppelten Accounts */
  self: () => string | undefined;
  store: Store;
  link?: LinkState;
  onChange?: () => void;
}): DesktopStats {
  const { db, servers, now, log, store } = opts;
  const link = opts.link ?? plainLink(servers);
  let stopped = false;
  let scope: Scope | undefined;
  let buckets = new Map<string, Bucket>();
  let points: (typeof statsTrack.$inferInsert)[] = [];
  let deaths: (typeof statsDeaths.$inferInsert)[] = [];
  /** Mitglieder, deren Zeile sich geändert hat */
  let touched = new Set<Live>();
  let flushedAt = now();

  const pathOptions = (): MapPathOptions => ({
    hours: 0,
    hidden: [],
    ...cleanPathOptions(store.read<unknown>(PATHS_KEY, {})),
  });

  function removeWipes(ids: number[]): void {
    if (ids.length === 0) return;
    db.transaction((tx) => {
      const members = tx
        .select({ id: statsMembers.id })
        .from(statsMembers)
        .where(inArray(statsMembers.wipeId, ids))
        .all()
        .map((m) => m.id);
      // in Stücken: SQLite begrenzt die Zahl der Platzhalter
      for (let i = 0; i < members.length; i += 500) {
        const part = members.slice(i, i + 500);
        tx.delete(statsBuckets).where(inArray(statsBuckets.memberId, part)).run();
        tx.delete(statsTrack).where(inArray(statsTrack.memberId, part)).run();
        tx.delete(statsDeaths).where(inArray(statsDeaths.memberId, part)).run();
      }
      tx.delete(statsMembers).where(inArray(statsMembers.wipeId, ids)).run();
      tx.delete(statsWipes).where(inArray(statsWipes.id, ids)).run();
    });
  }

  function member(wipeId: number, steamId: string, name: string, at: number, m?: TeamMemberSummary) {
    const where = and(eq(statsMembers.wipeId, wipeId), eq(statsMembers.steamId, steamId));
    const row = db.select().from(statsMembers).where(where).get();
    if (row) return { row, fresh: false };
    const made = db
      .insert(statsMembers)
      // mit dem Stand, in dem das Mitglied zuerst erscheint: Tode davor zählen nicht
      .values({
        wipeId,
        steamId,
        name,
        firstAt: at,
        lastAt: at,
        lastDeathAt: m?.deathAt ?? 0,
        lastSpawnAt: m?.spawnAt ?? 0,
        alive: m?.alive ?? false,
        online: m?.online ?? false,
      })
      .returning()
      .get();
    return { row: made, fresh: true };
  }

  function open(relayId: string, wipe: WipeInfo, at: number): Scope {
    const where = and(eq(statsWipes.relayId, relayId), eq(statsWipes.wipe, wipe.key));
    let row = db.select().from(statsWipes).where(where).get();
    if (!row) {
      row = db
        .insert(statsWipes)
        .values({
          relayId,
          wipe: wipe.key,
          wipeAt: Math.round(wipe.wipeAt),
          mapSize: Math.round(wipe.mapSize),
          firstAt: at,
          lastAt: at,
        })
        .returning()
        .get();
      log('app', 'Statistik: neuer Wipe, Zählung beginnt');
      // ältere Wipes dieses Servers über der Grenze fallen weg
      // (der neue zählt mit, wird aber nie selbst gelöscht, auch wenn die Uhr zurückgestellt wurde)
      const old = db
        .select({ id: statsWipes.id })
        .from(statsWipes)
        .where(and(eq(statsWipes.relayId, relayId), ne(statsWipes.id, row.id)))
        .orderBy(desc(statsWipes.lastAt), desc(statsWipes.id))
        .limit(1000)
        .offset(WIPES_KEEP - 1)
        .all();
      removeWipes(old.map((w) => w.id));
    }
    return {
      wipeId: row.id,
      relayId,
      key: wipe.key,
      mapSize: wipe.mapSize,
      appId: member(row.id, APP, '', at).row.id,
      firstAt: row.firstAt,
      at: undefined,
      members: new Map(),
    };
  }

  function load(s: Scope, m: TeamMemberSummary, at: number): Live {
    const { row, fresh } = member(s.wipeId, m.steamId, m.name, at, m);
    const last = db
      .select()
      .from(statsTrack)
      .where(eq(statsTrack.memberId, row.id))
      .orderBy(desc(statsTrack.at), desc(statsTrack.id))
      .limit(1)
      .get();
    const count = countPoints(row.id);
    return {
      id: row.id,
      at: undefined,
      fresh,
      name: row.name,
      online: row.online,
      alive: row.alive,
      x: null,
      y: null,
      deathAt: row.lastDeathAt,
      spawnAt: row.lastSpawnAt,
      point: last && { x: last.x, y: last.y },
      points: count,
      // nach einem Neustart beginnt ein neuer Linienzug, außer das Mitglied steht noch am letzten Punkt
      brk: true,
    };
  }

  function add(memberId: number, hour: number, part: Partial<Omit<Bucket, 'memberId' | 'hour'>>): void {
    const key = `${memberId}:${hour}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { memberId, hour, seen: 0, online: 0, afk: 0, meters: 0 }));
    b.seen += part.seen ?? 0;
    b.online += part.online ?? 0;
    b.afk += part.afk ?? 0;
    b.meters += part.meters ?? 0;
  }

  const countPoints = (id: number) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(statsTrack)
      .where(eq(statsTrack.memberId, id))
      .get()?.n ?? 0;

  /**
   * Dünnt die ältere Hälfte der Wegpunkte eines Mitglieds aus: jeder zweite fällt weg, Anfang und Ende jedes
   * Linienzugs bleiben (alte Wege werden gröber, nicht kürzer). Reicht das nicht (lauter kurze Linienzüge),
   * fallen die ältesten Punkte ganz weg, bis ein Zehntel unter der Grenze frei ist.
   */
  function thin(live: Live): void {
    db.run(sql`
      delete from stats_track where id in (
        select id from (
          select id, brk, row_number() over w as rn, lead(brk) over w as nb
          from stats_track where member_id = ${live.id} window w as (order by at, id)
        ) where rn <= ${Math.floor(live.points / 2)} and rn % 2 = 0 and brk = 0 and nb = 0
      )`);
    live.points = countPoints(live.id);
    if (live.points <= TRACK_MAX) return;
    db.run(sql`
      delete from stats_track where id in (
        select id from stats_track where member_id = ${live.id} order by at, id
        limit ${live.points - Math.floor(TRACK_MAX * 0.9)}
      )`);
    // der älteste verbliebene Punkt beginnt einen Linienzug
    db.run(sql`
      update stats_track set brk = 1 where id = (
        select id from stats_track where member_id = ${live.id} order by at, id limit 1
      )`);
    live.points = countPoints(live.id);
  }

  function flush(): void {
    flushedAt = now();
    const s = scope;
    if (!s || (buckets.size === 0 && points.length === 0 && deaths.length === 0 && touched.size === 0)) return;
    const hadDeaths = deaths.length > 0;
    try {
      db.transaction((tx) => {
        for (const b of buckets.values()) {
          tx.insert(statsBuckets)
            .values({
              memberId: b.memberId,
              hour: b.hour,
              seenMs: Math.min(HOUR_MS, b.seen),
              onlineMs: Math.min(HOUR_MS, b.online),
              afkMs: Math.min(HOUR_MS, b.afk),
              meters: b.meters,
            })
            .onConflictDoUpdate({
              target: [statsBuckets.memberId, statsBuckets.hour],
              set: {
                // eine Stunde trägt nie mehr als eine Stunde (zurückgestellte Uhr: dieselbe Stunde läuft zweimal)
                seenMs: sql`min(${HOUR_MS}, ${statsBuckets.seenMs} + ${b.seen})`,
                onlineMs: sql`min(${HOUR_MS}, ${statsBuckets.onlineMs} + ${b.online})`,
                afkMs: sql`min(${HOUR_MS}, ${statsBuckets.afkMs} + ${b.afk})`,
                meters: sql`${statsBuckets.meters} + ${b.meters}`,
              },
            })
            .run();
        }
        for (let i = 0; i < points.length; i += 100)
          tx.insert(statsTrack)
            .values(points.slice(i, i + 100))
            .run();
        // derselbe Tod (gleiches Mitglied, gleicher Zeitpunkt) steht nur einmal
        for (const d of deaths) tx.insert(statsDeaths).values(d).onConflictDoNothing().run();
        for (const l of touched) {
          if (l.at === undefined) continue;
          tx.update(statsMembers)
            .set({
              name: l.name,
              lastAt: l.at,
              lastDeathAt: l.deathAt,
              lastSpawnAt: l.spawnAt,
              alive: l.alive,
              online: l.online,
            })
            .where(eq(statsMembers.id, l.id))
            .run();
        }
        if (s.at !== undefined) {
          tx.update(statsWipes)
            .set({ lastAt: sql`max(${statsWipes.lastAt}, ${s.at})`, firstAt: s.firstAt })
            .where(eq(statsWipes.id, s.wipeId))
            .run();
        }
      });
    } catch (e) {
      // die Summen dieses Abschnitts gehen verloren; die Erfassung läuft weiter
      log('app', `Statistik nicht gespeichert: ${e instanceof Error ? e.message : String(e)}`);
    }
    buckets = new Map();
    points = [];
    deaths = [];
    touched = new Set();
    try {
      for (const l of s.members.values()) if (l.points > TRACK_MAX) thin(l);
      if (hadDeaths) {
        db.run(sql`
          delete from stats_deaths where id in (
            select d.id from stats_deaths d join stats_members m on m.id = d.member_id
            where m.wipe_id = ${s.wipeId} order by d.at desc, d.id desc limit -1 offset ${DEATHS_MAX}
          )`);
      }
    } catch (e) {
      log('app', `Statistik nicht aufgeräumt: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const dropPending = () => {
    buckets = new Map();
    points = [];
    deaths = [];
    touched = new Set();
  };

  function sample(relayId: string, wipe: WipeInfo, team: TeamMemberSummary[], at: number): void {
    if (stopped || !wipe.key || !Number.isFinite(at)) return;
    try {
      take(relayId, wipe, team, at);
    } catch (e) {
      // kein halber Stand: das noch nicht Geschriebene verwerfen, der nächste Stand beginnt wie nach einer Lücke
      log('app', `Statistik: Team-Stand nicht erfasst: ${e instanceof Error ? e.message : String(e)}`);
      scope = undefined;
      dropPending();
    }
  }

  function take(relayId: string, wipe: WipeInfo, team: TeamMemberSummary[], at: number): void {
    if (!scope || scope.relayId !== relayId || scope.key !== wipe.key) {
      // Wechsel von Server oder Wipe: das Bisherige sichern, neue Zählung
      flush();
      scope = open(relayId, wipe, at);
    }
    const s = scope;
    // gestellte Stände (Probe-Modus) können vor dem ersten erfassten liegen
    s.firstAt = Math.min(s.firstAt, at);
    const dt = s.at === undefined ? 0 : at - s.at;
    // Lücke (App aus, Verbindung weg, Ruhezustand, verstellte Uhr): die Zeit dazwischen zählt nicht
    const joined = s.at !== undefined && dt >= 0 && dt <= GAP_MS;
    const hour = Math.floor(at / HOUR_MS);
    if (joined) add(s.appId, hour, { seen: dt });
    let died = false;
    for (const m of team) {
      if (!validId(m.steamId)) continue;
      let live = s.members.get(m.steamId);
      if (!live) s.members.set(m.steamId, (live = load(s, m, at)));
      const placed = m.x !== null && m.y !== null;
      const x = m.x ?? 0;
      const y = m.y ?? 0;
      /** das Mitglied stand im vorigen, zusammenhängenden Stand */
      const cont = joined && live.at === s.at;
      const hadPos = live.x !== null && live.y !== null;

      // Tod: `deathTime` des Servers ist gestiegen (auch über eine Lücke hinweg) oder lebendig → tot im Anschluss
      const byTime = !live.fresh && m.deathAt > live.deathAt;
      // `isAlive` kippt erst nach `deathTime`: der eben über die Zeit gezählte Tod, kein zweiter
      const same =
        !!live.counted && m.deathAt === live.counted.serverAt && Math.abs(at - live.counted.at) <= DEATH_SKEW_MS;
      const dead = byTime || (cont && live.alive && !m.alive && !same);
      if (dead) {
        const when = byTime ? m.deathAt : at;
        // noch tot: die Position ist der Ort des Todes; schon respawnt: die letzte bekannte Position davor,
        // wenn sie jung genug ist (auch über eine kurze Lücke hinweg)
        const recent = live.at !== undefined && at - live.at >= 0 && at - live.at <= DEATH_PLACE_MS;
        const where = !m.alive && placed ? { x, y } : recent && hadPos ? { x: live.x!, y: live.y! } : null;
        // Beginn des beendeten Lebens: der Spawn aus dem vorigen Stand, wenn das Mitglied dort lebte (verlässlich,
        // auch wenn der Server beim Toten 0 oder schon den neuen Spawn meldet); sonst der des noch Toten
        const before = cont && live.alive && live.spawnAt > 0 ? live.spawnAt : !m.alive ? m.spawnAt : 0;
        const spawn = before > 0 && before < when ? before : !m.alive && m.spawnAt < when ? m.spawnAt : 0;
        if (byTime) live.counted = { serverAt: m.deathAt, at };
        // über die Flagge gezählt: ein später gemeldetes `deathTime` bis hierher ist derselbe Tod
        else live.deathAt = Math.max(live.deathAt, at + DEATH_SKEW_MS);
        deaths.push({
          memberId: live.id,
          at: when,
          x: where?.x ?? null,
          y: where?.y ?? null,
          lifeMs: spawn > 0 && when > spawn ? when - spawn : null,
        });
        died = true;
      }
      const respawned = live.at !== undefined && (m.spawnAt !== live.spawnAt || m.alive !== live.alive);
      let jumped = false;
      if (cont) {
        add(live.id, hour, { seen: dt, online: live.online ? dt : 0 });
        if (live.online && m.online && live.alive && m.alive && !dead && !respawned && placed && hadPos) {
          const d = dist(live.x!, live.y!, x, y);
          if (d > Math.max(JUMP_MIN_M, (JUMP_MPS * dt) / 1000)) jumped = true;
          else if (d >= MOVE_MIN_M) add(live.id, hour, { meters: d });
        }
      }
      // ohne Bewegung: online, am Leben, Position bekannt und seit dem vorigen Stand durchgehend erfasst
      const canStill = m.online && m.alive && placed;
      if (cont && canStill && live.online && live.alive && !dead && !respawned && !jumped && live.still) {
        const st = live.still;
        if (dist(st.x, st.y, x, y) <= AFK_RADIUS_M) {
          if (at - st.since >= AFK_AFTER_MS) {
            // ab der Schwelle zählt die ganze Standzeit, danach jeder weitere Abschnitt
            add(live.id, hour, { afk: st.counted ? dt : at - st.since });
            st.counted = true;
          }
        } else live.still = { x, y, since: at, counted: false };
      } else live.still = canStill ? { x, y, since: at, counted: false } : undefined;

      // Wegpunkte: nach Lücke, Tod, Respawn oder Sprung beginnt ein neuer Linienzug
      if (dead || respawned || jumped) live.brk = true;
      else if (!cont && live.at !== undefined) live.brk = true;
      if (canStill) {
        const far = !live.point || dist(live.point.x, live.point.y, x, y) >= TRACK_STEP_M;
        // nach einer bloßen Lücke am selben Ort geht der Linienzug weiter
        if (live.brk && !far && !dead && !respawned && !jumped) live.brk = false;
        if (far || live.brk) {
          const px = Math.round(x);
          const py = Math.round(y);
          points.push({ memberId: live.id, at, x: px, y: py, brk: live.brk || !live.point });
          live.point = { x: px, y: py };
          live.points++;
          live.brk = false;
        }
      }
      live.at = at;
      live.fresh = false;
      live.name = m.name;
      live.online = m.online;
      live.alive = m.alive;
      live.x = m.x;
      live.y = m.y;
      live.deathAt = Math.max(live.deathAt, m.deathAt);
      live.spawnAt = m.spawnAt;
      touched.add(live);
    }
    s.at = at;
    if (died) {
      flush();
      opts.onChange?.();
    } else if (Math.abs(now() - flushedAt) >= FLUSH_MS) flush();
  }

  const wipeOut = (row: typeof statsWipes.$inferSelect, latest: boolean): StatsWipe => ({
    id: row.id,
    wipeAt: row.wipeAt,
    firstAt: row.firstAt,
    lastAt: row.lastAt,
    latest,
  });

  /** Mitglieder eines Wipes (ohne den Eintrag der App) mit ihrer Farbe: Reihenfolge des ersten Erscheinens */
  function membersOf(wipeId: number) {
    return db
      .select()
      .from(statsMembers)
      .where(eq(statsMembers.wipeId, wipeId))
      .orderBy(asc(statsMembers.id))
      .all()
      .filter((m) => m.steamId !== APP)
      .map((m, i) => ({ ...m, name: printable(m.name, 60) || m.steamId, color: i % MEMBER_COLORS.length }));
  }

  function read(query?: unknown): StatsState {
    flush();
    const q = query && typeof query === 'object' ? (query as Record<string, unknown>) : {};
    const active = servers.active();
    const t = now();
    const empty: StatsState = {
      server: active?.name ?? null,
      relayId: active?.relayId ?? null,
      connection: { connected: link.connected(), text: link.text() },
      recording: false,
      confirmed: false,
      wipes: [],
      wipe: null,
      range: 'wipe',
      from: null,
      coverage: { observedMs: 0, spanMs: null },
      members: [],
      deaths: [],
      chart: { unit: 'day', starts: [], observed: [], series: [] },
    };
    if (!active) return empty;
    const rows = db
      .select()
      .from(statsWipes)
      .where(eq(statsWipes.relayId, active.relayId))
      .orderBy(desc(statsWipes.lastAt), desc(statsWipes.id))
      .all();
    const live = scope && scope.relayId === active.relayId ? scope : undefined;
    // der laufende Wipe steht vorn, auch wenn seine letzte Zeit noch nicht geschrieben ist
    rows.sort((a, b) => Number(b.id === live?.wipeId) - Number(a.id === live?.wipeId));
    const wipes = rows.map((r, i) => wipeOut(r, i === 0));
    const recording = !!live && live.at !== undefined && t - live.at <= GAP_MS && link.connected();
    const row = rows.find((r) => r.id === q.wipeId) ?? rows[0];
    if (!row) return { ...empty, wipes };
    const wipe = wipes.find((w) => w.id === row.id)!;
    // „heute“ und „letzte 24 h“ gibt es nur für den jüngsten Wipe
    const range: StatsRange =
      wipe.latest && (STATS_RANGES as readonly unknown[]).includes(q.range) ? (q.range as StatsRange) : 'wipe';
    const fromRaw = range === 'today' ? dayStart(t) : range === 'day' ? t - 24 * HOUR_MS : null;
    const fromHour = fromRaw === null ? 0 : Math.ceil(fromRaw / HOUR_MS);
    const from = fromRaw === null ? null : fromHour * HOUR_MS;

    const members = membersOf(row.id);
    const app = db
      .select({ id: statsMembers.id })
      .from(statsMembers)
      .where(and(eq(statsMembers.wipeId, row.id), eq(statsMembers.steamId, APP)))
      .get();
    const bucketRows = (
      db.$client
        .prepare(
          `select member_id, hour, seen_ms, online_ms, afk_ms, meters from stats_buckets
           where member_id in (select id from stats_members where wipe_id = ?) and hour >= ?`,
        )
        .raw()
        .all(row.id, fromHour) as [number, number, number, number, number, number][]
    ).map(([memberId, hour, seenMs, onlineMs, afkMs, meters]) => ({ memberId, hour, seenMs, onlineMs, afkMs, meters }));
    // Tode je Mitglied in der Datenbank zusammengezählt (bis zu 10 000 Zeilen), dazu die jüngsten acht
    const byMember = new Map(
      (
        db.$client
          .prepare(
            `select d.member_id, count(*), max(case when d.life_ms > 0 then d.life_ms end),
               avg(case when d.life_ms > 0 then d.life_ms end)
             from stats_deaths d join stats_members m on m.id = d.member_id
             where m.wipe_id = ? and d.at >= ? group by d.member_id`,
          )
          .raw()
          .all(row.id, from ?? 0) as [number, number, number | null, number | null][]
      ).map(([memberId, n, longest, avg]) => [memberId, { n, longest, avg }]),
    );
    const deathRows =
      members.length === 0
        ? []
        : db
            .select()
            .from(statsDeaths)
            .where(
              and(
                inArray(
                  statsDeaths.memberId,
                  members.map((m) => m.id),
                ),
                gte(statsDeaths.at, from ?? 0),
              ),
            )
            .orderBy(desc(statsDeaths.at), desc(statsDeaths.id))
            .limit(8)
            .all();

    // Abschnitte der Grafik: Tage (Ortszeit) für den ganzen Wipe, sonst Stunden
    const unit = range === 'wipe' ? 'day' : 'hour';
    const end = wipe.latest ? t : row.lastAt;
    const starts: number[] = [];
    if (unit === 'hour') {
      for (let h = fromHour; h * HOUR_MS <= end; h++) starts.push(h * HOUR_MS);
    } else {
      const firstHour = bucketRows.reduce((min, b) => Math.min(min, b.hour), Math.floor(row.firstAt / HOUR_MS));
      const day = new Date(dayStart(end));
      const first = dayStart(firstHour * HOUR_MS);
      while (day.getTime() >= first && starts.length < CHART_DAYS_MAX) {
        starts.unshift(day.getTime());
        day.setDate(day.getDate() - 1);
      }
    }
    const slotOf = new Map<number, number>();
    const slot = (hour: number): number => {
      let i = slotOf.get(hour);
      if (i === undefined) {
        const start = unit === 'hour' ? hour * HOUR_MS : dayStart(hour * HOUR_MS);
        i = starts.indexOf(start);
        slotOf.set(hour, i);
      }
      return i;
    };
    const zeros = () => starts.map(() => 0);
    const observed = zeros();
    const online = new Map(members.map((m) => [m.id, zeros()]));
    const sums = new Map(members.map((m) => [m.id, { seen: 0, online: 0, afk: 0, meters: 0 }]));
    let observedMs = 0;
    for (const b of bucketRows) {
      const i = slot(b.hour);
      if (b.memberId === app?.id) {
        observedMs += b.seenMs;
        if (i >= 0) observed[i]! += b.seenMs;
        continue;
      }
      const sum = sums.get(b.memberId);
      if (!sum) continue;
      sum.seen += b.seenMs;
      sum.online += b.onlineMs;
      sum.afk += b.afkMs;
      sum.meters += b.meters;
      if (i >= 0) online.get(b.memberId)![i]! += b.onlineMs;
    }
    const self = opts.self();
    const out: StatsMember[] = [];
    for (const m of members) {
      const sum = sums.get(m.id)!;
      const d = byMember.get(m.id);
      const l = live?.wipeId === row.id ? live.members.get(m.steamId) : undefined;
      const current = recording && !!l && l.at === live?.at;
      const lifeNow = current && l.alive && l.spawnAt > 0 && t > l.spawnAt ? t - l.spawnAt : null;
      // in einem Teilzeitraum nur, wer darin vorkommt
      if (range !== 'wipe' && sum.seen === 0 && !d && !current) continue;
      const longest = Math.max(lifeNow ?? 0, d?.longest ?? 0);
      out.push({
        steamId: m.steamId,
        name: current ? printable(l.name, 60) || m.steamId : m.name,
        color: m.color,
        self: m.steamId === self,
        online: current ? l.online : null,
        seenMs: sum.seen,
        onlineMs: sum.online,
        afkMs: Math.min(sum.afk, sum.online),
        meters: Math.round(sum.meters),
        deaths: d?.n ?? 0,
        lifeNow,
        lifeLongest: longest > 0 ? longest : null,
        lifeAvg: d?.avg != null ? Math.round(d.avg) : null,
      });
    }
    out.sort((a, b) => b.onlineMs - a.onlineMs || a.name.localeCompare(b.name));

    const names = new Map(members.map((m) => [m.id, m.name]));
    const lastDeaths: StatsDeath[] = deathRows.map((d) => ({
      id: d.id,
      at: d.at,
      name: names.get(d.memberId) ?? '',
      grid: d.x !== null && d.y !== null ? (gridLabel(d.x, d.y, row.mapSize) ?? null) : null,
      lifeMs: d.lifeMs,
    }));
    // Länge des Zeitraums: beim jüngsten Wipe bis jetzt; frühere Wipes haben kein bekanntes Ende
    const begin = Math.max(from ?? 0, row.wipeAt > 0 && row.wipeAt <= row.firstAt ? row.wipeAt : row.firstAt);
    return {
      ...empty,
      recording,
      confirmed: !!live && live.wipeId === rows[0]?.id,
      wipes,
      wipe,
      range,
      from,
      coverage: { observedMs, spanMs: wipe.latest && t > begin ? t - begin : null },
      members: out,
      deaths: lastDeaths,
      chart: {
        unit,
        starts,
        observed,
        series: out.map((m) => ({
          steamId: m.steamId,
          online: online.get(members.find((r) => r.steamId === m.steamId)!.id)!,
        })),
      },
    };
  }

  const wipeRow = (relayId: string, key: string) =>
    db
      .select()
      .from(statsWipes)
      .where(and(eq(statsWipes.relayId, relayId), eq(statsWipes.wipe, key)))
      .get();

  /** Beginn des Zeitraums der Ebenen „Wege“ und „Todesorte“; 0: ganzer Wipe */
  const since = (o: MapPathOptions) => (o.hours === 0 ? 0 : now() - o.hours * HOUR_MS);

  /** Gerechnete Wege je Mitglied und Zeitraum; neu gerechnet wird nur, wenn sich die Punkte im Zeitraum ändern */
  const shapes = new Map<string, { sig: string; segments: number[][] }>();

  /**
   * Weg eines Mitglieds für die Anzeige: ausgedünnt (jeder k-te Punkt, Anfang und Ende jedes Linienzugs
   * bleiben), höchstens `SHOW_POINTS_MAX` Punkte; reicht das bei sehr vielen kurzen Linienzügen
   * nicht, fallen die ältesten Linienzüge weg.
   */
  function shape(memberId: number, hours: number, from: number): number[][] {
    // Kennzeichen des Stands aus dem Index allein (Zahl, jüngster und ältester Punkt im Zeitraum)
    const [n, last, first] = db.$client
      .prepare('select count(*), max(at), min(at) from stats_track where member_id = ? and at >= ?')
      .raw()
      .get(memberId, from) as [number, number | null, number | null];
    if (n < 2) return [];
    const key = `${memberId}:${hours}`;
    const sig = `${n}:${last}:${first}`;
    const known = shapes.get(key);
    if (known?.sig === sig) return known.segments;
    // roh gelesen (ohne Objekte je Zeile) und hier ausgedünnt: schneller als Fensterfunktionen in der Datenbank
    const rows = db.$client
      .prepare('select x, y, brk from stats_track where member_id = ? and at >= ? order by at, id')
      .raw()
      .all(memberId, from) as [number, number, number][];
    // jeder Linienzug behält zwei Punkte; der Rest des Kontingents verteilt sich auf alle Punkte
    const breaks = rows.reduce((sum, r) => sum + r[2], 0);
    const budget = SHOW_POINTS_MAX - 2 * (breaks + 1);
    const k = budget >= 2 ? Math.max(1, Math.ceil(rows.length / budget)) : rows.length + 1;
    let segments: number[][] = [];
    let seg: number[] | undefined;
    for (let i = 0; i < rows.length; i++) {
      const [x, y, brk] = rows[i]!;
      const next = rows[i + 1];
      if (!seg || brk) segments.push((seg = []));
      if (seg.length === 0 || !next || next[2] || i % k === 0) seg.push(x, y);
    }
    segments = segments.filter((s) => s.length >= 4);
    let total = segments.reduce((sum, s) => sum + s.length / 2, 0);
    while (total > SHOW_POINTS_MAX && segments.length > 1) total -= segments.shift()!.length / 2;
    if (total > SHOW_POINTS_MAX) segments = [segments[0]!.slice(-2 * SHOW_POINTS_MAX)];
    if (shapes.size > 200) shapes.clear();
    shapes.set(key, { sig, segments });
    return segments;
  }

  return {
    team(relayId, team) {
      if (stopped) return;
      const wipe = opts.wipe(relayId);
      if (wipe) sample(relayId, wipe, team, now());
    },
    sample,
    read,
    flush,
    pathOptions,
    setPathOptions(patch) {
      const next = { ...pathOptions(), ...cleanPathOptions(patch) };
      store.write(PATHS_KEY, next);
      opts.onChange?.();
      return next;
    },
    reset(wipeId) {
      const active = servers.active();
      const row = db.select().from(statsWipes).where(eq(statsWipes.id, wipeId)).get();
      if (!active || !row || row.relayId !== active.relayId)
        return { ok: false, text: 'Diese Statistik gibt es nicht mehr.' };
      // Ausstehendes des laufenden Wipes sichern; gilt das Zurücksetzen ihm, beginnt der nächste Stand neu
      flush();
      if (scope?.wipeId === wipeId) scope = undefined;
      removeWipes([wipeId]);
      shapes.clear();
      log('app', 'Statistik eines Wipes zurückgesetzt');
      opts.onChange?.();
      return { ok: true };
    },
    tracks(ctx, want) {
      flush();
      const none: MapTracks = { members: [], tracks: [], heat: [] };
      const row = wipeRow(ctx.relayId, ctx.wipe);
      if (!row) return none;
      const all = membersOf(row.id);
      if (all.length === 0) return none;
      const out: MapTracks = { ...none };
      const o = pathOptions();
      const from = since(o);
      if (want.paths) {
        const has = db.$client.prepare('select 1 from stats_track where member_id = ? limit 1');
        const shown = all.filter((m) => has.get(m.id) !== undefined);
        out.members = shown.map((m): MapTrackMember => ({ steamId: m.steamId, name: m.name, color: m.color }));
        out.tracks = shown
          .filter((m) => !o.hidden.includes(m.steamId))
          .map((m): MapTrack => ({
            steamId: m.steamId,
            name: m.name,
            color: m.color,
            segments: shape(m.id, o.hours, from),
          }))
          .filter((tr) => tr.segments.length > 0);
      }
      if (want.heat) {
        // in der Datenbank gerastert: Mittel der Orte und Zahl der Tode je Zelle, die vollsten zuerst
        const cells = db.$client
          .prepare(
            `select round(avg(d.x)), round(avg(d.y)), count(*) as n
             from stats_deaths d join stats_members m on m.id = d.member_id
             where m.wipe_id = ? and d.at >= ? and d.x between 0 and ? and d.y between 0 and ?
             group by cast(d.x / ${HEAT_CELL_M} as integer), cast(d.y / ${HEAT_CELL_M} as integer)
             order by n desc, min(d.id) limit ${HEAT_MAX}`,
          )
          .raw()
          .all(row.id, from, row.mapSize, row.mapSize) as [number, number, number][];
        out.heat = cells.map(([x, y, n]) => ({ x, y, n }));
      }
      return out;
    },
    mapDeaths(relayId, wipe, mapSize) {
      const row = wipeRow(relayId, wipe);
      if (!row) return [];
      const rows = db
        .select({ id: statsDeaths.id, at: statsDeaths.at, x: statsDeaths.x, y: statsDeaths.y, name: statsMembers.name })
        .from(statsDeaths)
        .innerJoin(statsMembers, eq(statsMembers.id, statsDeaths.memberId))
        .where(
          and(
            eq(statsMembers.wipeId, row.id),
            gte(statsDeaths.at, since(pathOptions())),
            isNotNull(statsDeaths.x),
            isNotNull(statsDeaths.y),
          ),
        )
        .orderBy(desc(statsDeaths.at), desc(statsDeaths.id))
        .limit(MAP_DEATHS_MAX)
        .all();
      const out: MapDeath[] = [];
      for (const r of rows) {
        if (r.x === null || r.y === null || !insideMap(r.x, r.y, mapSize)) continue;
        out.push({
          id: r.id,
          name: printable(r.name, 60),
          at: r.at,
          x: r.x,
          y: r.y,
          grid: gridLabel(r.x, r.y, mapSize) ?? null,
        });
      }
      return out;
    },
    stop() {
      flush();
      stopped = true;
    },
  };
}
