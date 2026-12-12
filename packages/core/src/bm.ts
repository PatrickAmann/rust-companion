// Battlemetrics-Modul: Zuordnung des aktiven Servers, Online-Spieler, Tracker und Meldungen für getrackte Spieler.
import { asc, eq } from 'drizzle-orm';
import { parseBmPlayerRef, parseBmServerRef } from './battlemetrics/api.js';
import { BattlemetricsError, type Battlemetrics, type BmOnlinePlayer } from './battlemetrics/ports.js';
import type { Card, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { bmServers, bmTracked } from './db/schema.js';
import type { Log } from './log.js';
import { neutral } from './rustplus/ports.js';

const SEARCH_RETRY_MS = 10 * 60_000;
const UNAVAILABLE_BASE_MS = 60_000;
const UNAVAILABLE_MAX_MS = 15 * 60_000;
const STALE_MS = 5 * 60_000;
const RECENT_LOGIN_MS = 30 * 60_000;
const PLAYER_LINES = 40;
/** Grund ohne Zuordnung (`BmModule.listReason`) */
export const NO_MAPPING = 'kein Server zugeordnet';
const MAX_CARDS = 10;
const MATCHES_SHOWN = 5;
/** Reine Ziffern darunter sind Listennummern, darüber BM-Spieler-IDs */
const MAX_LIST_NUMBER = 100_000;
const DEFAULT_GROUP = 'Allgemein';
const NOT_CONFIGURED = 'Battlemetrics ist nicht eingerichtet';

type Row = typeof bmTracked.$inferSelect;
type Problem = 'UNAUTHORIZED' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'MAPPING_UNKNOWN';

/** So weit muss der Sitzungsbeginn nach vorn springen, damit es als neue Sitzung gilt */
const RELOG_MIN_MS = 60_000;

const PROBLEM_TEXT: Record<Problem, string> = {
  UNAUTHORIZED: 'Token abgelehnt',
  RATE_LIMITED: 'Limit erreicht',
  UNAVAILABLE: 'nicht erreichbar',
  MAPPING_UNKNOWN: 'zugeordneter Server unbekannt, neu setzen mit `!rust bm <id>`',
};

interface Snapshot {
  relayId: string;
  bmId: string;
  serverName: string;
  ip?: string;
  queryPort?: number;
  at: number;
  /** nach Sitzungsdauer absteigend (Nummern von `!rust players`) */
  players: (BmOnlinePlayer & { since: number; known: boolean })[];
}

/** Stand eines erfolgreichen Abrufs für `onSnapshot` (RCP-0041) */
export interface BmSnapshot {
  relayId: string;
  bmId: string;
  serverName: string;
  /** ms seit Epoche: Zeitpunkt des Abrufs */
  at: number;
  /** längste Sitzung zuerst (Reihenfolge der Listennummern); `known`: Sitzungsbeginn laut Battlemetrics */
  players: { id: string; name: string; since: number; known: boolean }[];
}

/** Getrackter Spieler im Stand für die API des Servers (RCP-0051) */
export interface BmTrackedMember {
  /** Battlemetrics-Spieler-ID */
  id: string;
  name: string;
  /** laut letztem Abruf des aktiven, zugeordneten Servers */
  online: boolean;
  /** online: Sitzungsbeginn (ms seit Epoche), sonst `null` */
  since: number | null;
  /** `since` stammt von Battlemetrics (sonst erste eigene Sichtung) */
  known: boolean;
  /** zuletzt online gesehen (ms seit Epoche), `null` = unbekannt */
  lastSeen: number | null;
}

/** Trackerliste in der Reihenfolge von `!rust tracked` samt Stand des letzten Abrufs (RCP-0051) */
export interface BmTrackedState {
  /** Zeitpunkt des letzten Abrufs des aktiven, zugeordneten Servers; `null` ohne */
  at: number | null;
  /** älter als 5 min */
  stale: boolean;
  /** Grund, wenn es keinen aktuellen Stand gibt (wie in `!rust tracked`); sonst `null` */
  reason: string | null;
  groups: { key: string; name: string; members: BmTrackedMember[] }[];
}

/** Ergebnis einer Änderung der Trackerliste ohne Chat (RCP-0051); `text` ist die Antwort des Kerns wie im Chat */
export interface BmTrackOutcome {
  code:
    | 'tracked'
    | 'already'
    | 'untracked'
    | 'regrouped'
    | 'not_found'
    | 'ambiguous'
    | 'no_server'
    | 'no_mapping'
    | 'no_data'
    | 'limited'
    | 'bm_error'
    | 'off';
  text: string;
  /** betroffener Spieler: BM-Spieler-ID, Name, Gruppe (bei `tracked`, `already`, `regrouped`, `untracked`) */
  player?: { id: string; name: string; group?: string };
}

export interface BmModule {
  /** Erledigt, sobald alle laufenden Abrufe fertig sind (für `App.stop`) */
  settled(): Promise<void>;
  /** Holt einmal die Daten (siehe `App.bmPoll`) */
  poll(): Promise<void>;
  /** Zeile für `!rust status` */
  statusLine(): string;
  /** Befehle: liefern den Antworttext. `args` ist der Text hinter dem Befehlswort. */
  bm(author: string, args: string): Promise<string>;
  players(): string;
  /** `players` als Karte; `undefined`, wo die Antwort ein Text ohne Liste ist */
  playersCard(): Card | undefined;
  /** Letzter Stand des aktiven, zugeordneten Servers ohne Anfrage; `undefined` ohne Modul, Zuordnung oder Abruf */
  onlineList():
    { serverName: string; at: number; players: { name: string; duration: string; groups: string[] }[] } | undefined;
  /** Grund, warum `onlineList` keine Daten hat */
  listReason(): string;
  track(args: string): Promise<string>;
  untrack(args: string): string;
  tracked(): string;
  /** `tracked` als Karten (eine je Gruppe); `undefined`, wo die Antwort ein Text ohne Liste ist */
  trackedCards(): Card[] | undefined;
  /** Gegner-Zeilen für Raid-Alarme (RCP-0009); liest nur den letzten Stand, fragt nichts ab */
  alarmLines(relayId: string, at: number, hhmm: (ms: number) => string): string[];
  /** IP und Query-Port aus dem letzten erfolgreichen Abruf; nur für den aktiven Server mit Zuordnung, ohne Anfrage */
  address(relayId: string): { ip: string; queryPort: number } | undefined;
  /** Zuordnung des aktiven Servers ohne Anfrage (RCP-0051) */
  mapping(): { bmId: string; name: string } | undefined;
  /** Trackerliste mit Stand, ohne Anfrage (RCP-0051) */
  trackedState(): BmTrackedState;
  /**
   * Wie `track`, aber ohne Chat-Syntax (RCP-0051): `ref` ist BM-Spieler-ID, Adresse …/players/<ID> oder Name; eine
   * reine Zahl ist immer eine BM-Spieler-ID (keine Listennummer). Leere Gruppe: „Allgemein“.
   */
  trackRef(ref: string, group: string): Promise<BmTrackOutcome>;
  /** Entfernt den Spieler aus allen Gruppen (RCP-0051) */
  untrackId(playerId: string): BmTrackOutcome;
  /** Setzt den Spieler in genau diese Gruppe (RCP-0051); leer: „Allgemein“ */
  regroup(playerId: string, group: string): BmTrackOutcome;
}

/** Teilt `<ref> [<rest>]`; `ref` darf in Anführungszeichen stehen (Namen mit Leerzeichen). */
function splitRef(args: string): { ref: string; rest: string } {
  const text = args.trim();
  const quoted = /^"([^"]*)"\s*(.*)$/s.exec(text);
  if (quoted) return { ref: quoted[1]!.trim(), rest: quoted[2]!.trim() };
  const [ref = '', ...rest] = text.split(/\s+/);
  return { ref, rest: rest.join(' ') };
}

/** Gruppenname ohne Anführungszeichen; `undefined`, wenn nach dem schließenden Anführungszeichen Text folgt */
function unquote(text: string): string | undefined {
  const t = text.trim();
  const quoted = /^"([^"]*)"\s*(.*)$/s.exec(t);
  if (!quoted) return t;
  return quoted[2] ? undefined : quoted[1]!.trim();
}

const TRACK_USAGE =
  'Aufruf: `!rust track <Name, Nummer oder BM-Spieler-ID> [<Gruppe>]` (Namen mit Leerzeichen in "…"; Zahlen unter 100000 sind Listennummern, kleinere BM-IDs nur per URL)';
const UNTRACK_USAGE =
  'Aufruf: `!rust untrack <Name, Nummer oder BM-Spieler-ID> [<Gruppe>]` oder `!rust untrack <Gruppe> alle` (Namen mit Leerzeichen in "…")';

/** Name unter `items`: erst gleich ohne Groß/Klein, sonst Teilstring */
function matchName<T>(items: T[], name: (t: T) => string, wanted: string): T[] {
  const w = wanted.toLowerCase();
  const exact = items.filter((i) => name(i).toLowerCase() === w);
  return exact.length > 0 ? exact : items.filter((i) => name(i).toLowerCase().includes(w));
}

export function createBm(opts: {
  db: Db;
  bm?: Battlemetrics;
  chat: ChatPort;
  active: () => { relayId: string; name: string } | undefined;
  isStaff: (fingerprint: string) => boolean;
  channelFor: () => number | undefined;
  formatDuration: (ms: number) => string;
  now: () => number;
  log: Log;
  /** Jeder erfolgreiche Abruf des aktiven Servers, vor den Meldungen (RCP-0041, Desktop-App); der Bot nutzt es nicht */
  onSnapshot?: (s: BmSnapshot) => void;
}): BmModule {
  const { db, bm, chat, active, isStaff, channelFor, formatDuration, now, log } = opts;

  const safe = (text: string, max = 64) => neutral(text, max);

  let snapshot: Snapshot | undefined;
  /** erste Sichtung von Spielern ohne bekannten Sitzungsbeginn */
  let firstSeen = new Map<string, number>();
  let problem: Problem | undefined;
  let pausedUntil = 0;
  let unavailableCount = 0;
  const lastSearch = new Map<string, number>();
  let queue: Promise<void> = Promise.resolve();

  const mappingOf = (relayId: string) => db.select().from(bmServers).where(eq(bmServers.relayId, relayId)).get();
  const trackedRows = () => {
    const rows = db.select().from(bmTracked).orderBy(asc(bmTracked.id)).all();
    const order: string[] = [];
    for (const r of rows) if (!order.includes(r.groupKey)) order.push(r.groupKey);
    return rows.sort((a, b) => order.indexOf(a.groupKey) - order.indexOf(b.groupKey) || a.id - b.id);
  };

  function setProblem(next: Problem | undefined, detail: string): void {
    if (next === problem) return;
    problem = next;
    log('bm', next ? `${PROBLEM_TEXT[next]}: ${detail}` : 'wieder erreichbar');
  }

  /** Setzt Zustand und Pause für einen API-Fehler und liefert den Zustand; andere Fehler wirft sie weiter */
  function fail(e: unknown): Problem {
    if (!(e instanceof BattlemetricsError)) throw e;
    const t = now();
    const detail = e.message;
    if (e.code === 'RATE_LIMITED') {
      pausedUntil = t + (e.retryAfterMs ?? UNAVAILABLE_BASE_MS);
      setProblem('RATE_LIMITED', detail);
      return 'RATE_LIMITED';
    }
    if (e.code === 'UNAUTHORIZED') {
      setProblem('UNAUTHORIZED', detail);
      return 'UNAUTHORIZED';
    }
    if (e.code === 'NOT_FOUND') {
      // Zuordnung zeigt auf einen unbekannten Server: feste Pause, kein Backoff
      pausedUntil = t + UNAVAILABLE_BASE_MS;
      setProblem('MAPPING_UNKNOWN', detail);
      return 'MAPPING_UNKNOWN';
    }
    pausedUntil = t + Math.min(UNAVAILABLE_BASE_MS * 2 ** unavailableCount, UNAVAILABLE_MAX_MS);
    unavailableCount += 1;
    setProblem('UNAVAILABLE', detail);
    return 'UNAVAILABLE';
  }

  /** Läuft gerade eine `Retry-After`-Pause? Dann ruft nichts bei Battlemetrics an. */
  const limited = () => problem === 'RATE_LIMITED' && now() < pausedUntil;
  const LIMITED_TEXT = `Battlemetrics: ${PROBLEM_TEXT.RATE_LIMITED}`;

  async function announce(text: string): Promise<void> {
    const channelId = channelFor();
    if (channelId === undefined) return log('bm', `${text} (kein Events-Kanal)`);
    await chat.send(channelId, text).catch((e: unknown) => log('bm', `Meldung fehlgeschlagen: ${String(e)}`));
  }

  /** Meldungen für getrackte Spieler aus dem Vergleich mit dem vorigen Abruf; `previous` fehlt beim ersten Abruf */
  function diff(next: Snapshot, previous: Snapshot | undefined): string[] {
    const rows = trackedRows();
    const groupsOf = (id: string) => rows.filter((r) => r.bmPlayerId === id);
    const label = (rs: Row[]) => [...new Set(rs.map((r) => r.groupName))].join(', ');
    const messages: string[] = [];
    const before = new Map(previous?.players.map((p) => [p.id, p]));
    const nowOnline = new Map(next.players.map((p) => [p.id, p]));
    db.transaction((tx) => {
      for (const p of next.players) {
        const rs = groupsOf(p.id);
        if (rs.length === 0) continue;
        const old = before.get(p.id);
        if (previous && !old) messages.push(`Login: ${p.name} (${label(rs)})`);
        // Aus- und Einloggen innerhalb eines Abruf-Intervalls: Battlemetrics beginnt eine neue Sitzung
        if (old?.known && p.known && p.since - old.since > RELOG_MIN_MS) {
          messages.push(`Logout: ${p.name} (${label(rs)}) nach ${formatDuration(p.since - old.since)}`);
          messages.push(`Login: ${p.name} (${label(rs)})`);
        }
        // Auch ohne Logout-Meldung (z. B. nach Neustart) bleibt „offline seit“ aktuell
        tx.update(bmTracked).set({ lastSeen: next.at }).where(eq(bmTracked.bmPlayerId, p.id)).run();
        const oldName = rs[0]!.name;
        if (oldName !== p.name) {
          messages.push(`Namenswechsel: ${oldName} → ${p.name} (${label(rs)})`);
          tx.update(bmTracked).set({ name: p.name }).where(eq(bmTracked.bmPlayerId, p.id)).run();
        }
      }
      for (const p of previous?.players ?? []) {
        if (nowOnline.has(p.id)) continue;
        const rs = groupsOf(p.id);
        if (rs.length === 0) continue;
        messages.push(`Logout: ${p.name} (${label(rs)}) nach ${formatDuration(next.at - p.since)}`);
        tx.update(bmTracked).set({ lastSeen: next.at }).where(eq(bmTracked.bmPlayerId, p.id)).run();
      }
    });
    return messages;
  }

  async function doPoll(): Promise<void> {
    const server = active();
    if (!bm || !server) return;
    const t = now();
    if (t < pausedUntil) return;
    try {
      let mapping = mappingOf(server.relayId);
      if (!mapping) {
        const searched = lastSearch.get(server.relayId);
        if (searched !== undefined && t - searched < SEARCH_RETRY_MS) return;
        // NOT_FOUND aus der Suche heißt „kein Treffer“, nicht „Zuordnung unbekannt“
        const found = await bm.searchServers(server.name).catch((e: unknown) => {
          if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND') return [];
          throw e;
        });
        lastSearch.set(server.relayId, now());
        const exact = found.filter((s) => s.name === server.name);
        if (exact.length !== 1) return setProblem(undefined, '');
        db.insert(bmServers)
          .values({ relayId: server.relayId, bmId: exact[0]!.id, name: safe(exact[0]!.name, 100) })
          .onConflictDoNothing()
          .run();
        log('bm', `Server ${server.name} zugeordnet: Battlemetrics ${exact[0]!.id}`);
        mapping = mappingOf(server.relayId);
        if (!mapping) return;
      }
      const result = await bm.server(mapping.bmId);
      const current = mappingOf(server.relayId);
      if (active()?.relayId !== server.relayId || current?.bmId !== mapping.bmId) return;
      setProblem(undefined, '');
      unavailableCount = 0;
      pausedUntil = 0;
      const at = now();
      const sameServer = snapshot?.relayId === server.relayId && snapshot.bmId === mapping.bmId;
      const previous = sameServer ? snapshot : undefined;
      if (!sameServer) firstSeen = new Map();
      const seen = new Map<string, number>();
      const players = result.players
        .map((p) => {
          const known = p.sessionStart !== null;
          const since = p.sessionStart ?? firstSeen.get(p.id) ?? at;
          if (!known) seen.set(p.id, since);
          return { ...p, name: safe(p.name), since, known };
        })
        .sort((a, b) => a.since - b.since);
      firstSeen = seen;
      const next: Snapshot = {
        relayId: server.relayId,
        bmId: mapping.bmId,
        serverName: safe(result.server.name, 100),
        ip: result.server.ip,
        queryPort: result.server.queryPort,
        at,
        players,
      };
      snapshot = next;
      opts.onSnapshot?.({
        relayId: next.relayId,
        bmId: next.bmId,
        serverName: next.serverName,
        at,
        players: players.map((p) => ({ id: p.id, name: p.name, since: p.since, known: p.known })),
      });
      for (const text of diff(next, previous)) await announce(text);
    } catch (e) {
      fail(e);
    }
  }

  const poll = () => {
    const run = queue.then(doPoll);
    queue = run.catch(() => {});
    return run;
  };

  /** Grund, warum es keine Daten gibt */
  function reason(): string {
    const server = active();
    if (problem) return PROBLEM_TEXT[problem];
    if (!server || !mappingOf(server.relayId)) return NO_MAPPING;
    return 'noch keine Daten';
  }

  /** Daten des aktiven Servers; `undefined` ohne Abruf oder bei anderer Zuordnung */
  function data(): Snapshot | undefined {
    const server = active();
    if (!server || !snapshot || snapshot.relayId !== server.relayId) return undefined;
    return mappingOf(server.relayId)?.bmId === snapshot.bmId ? snapshot : undefined;
  }

  const staleNote = (s: Snapshot) => (now() - s.at > STALE_MS ? [`Stand vor ${formatDuration(now() - s.at)}`] : []);
  const duration = (p: { since: number; known: boolean }) =>
    `${p.known ? '' : 'mind. '}${formatDuration(now() - p.since)}`;

  /** Zeilen für `players` und `playersCard`; `undefined` ohne Liste */
  function playerList(): { title: string; lines: string[]; more?: string; stale: string[] } | undefined {
    const s = data();
    if (!bm || !s) return undefined;
    const groups = new Map<string, string[]>();
    for (const r of trackedRows()) groups.set(r.bmPlayerId, [...(groups.get(r.bmPlayerId) ?? []), r.groupName]);
    const lines = s.players.slice(0, PLAYER_LINES).map((p, i) => {
      const g = groups.get(p.id);
      return `${i + 1}. ${p.name} – ${duration(p)}${g ? ` (getrackt: ${[...new Set(g)].join(', ')})` : ''}`;
    });
    const more = s.players.length > PLAYER_LINES ? `… ${s.players.length - PLAYER_LINES} weitere` : undefined;
    return {
      title: `Online (Battlemetrics): ${s.players.length} auf ${s.serverName}`,
      lines,
      more,
      stale: staleNote(s),
    };
  }

  /** Gruppen für `tracked` und `trackedCards` mit fortlaufender Nummerierung; `undefined` ohne Spieler */
  function trackedGroups(): { name: string; online: number; total: number; lines: string[] }[] | undefined {
    const rows = trackedRows();
    if (rows.length === 0) return undefined;
    const online = new Map(data()?.players.map((p) => [p.id, p]));
    let n = 0;
    return [...new Set(rows.map((r) => r.groupKey))].map((key) => {
      const members = rows.filter((r) => r.groupKey === key);
      const lines = members.map((r) => {
        n += 1;
        const p = online.get(r.bmPlayerId);
        if (p) return `${n}. ${p.name} – online seit ${duration(p)}`;
        if (r.lastSeen === null) return `${n}. ${r.name} – offline`;
        return `${n}. ${r.name} – offline seit ${formatDuration(now() - r.lastSeen)}`;
      });
      return {
        name: members[0]!.groupName,
        online: members.filter((r) => online.has(r.bmPlayerId)).length,
        total: members.length,
        lines,
      };
    });
  }

  /** Wählt genau eine Zeile aus Treffern oder liefert die Antwort für keinen/mehrere */
  function pickOne<T>(hits: T[], describe: (t: T) => string): { one: T } | { text: string } {
    if (hits.length === 1) return { one: hits[0]! };
    if (hits.length === 0) return { text: 'nicht gefunden' };
    return { text: `mehrdeutig: ${hits.slice(0, MATCHES_SHOWN).map(describe).join(', ')}` };
  }

  /** Gruppe wie bei `!rust track`: gekürzt, leer „Allgemein“, vorhandene Schreibweise gewinnt */
  function groupFor(group: string): { groupKey: string; groupName: string } {
    const wanted = safe(group || DEFAULT_GROUP, 32) || DEFAULT_GROUP;
    const groupKey = wanted.toLowerCase();
    const groupName = db.select().from(bmTracked).where(eq(bmTracked.groupKey, groupKey)).get()?.groupName ?? wanted;
    return { groupKey, groupName };
  }

  /** Regeln von `!rust track`; `numbersAreIds`: eine reine Zahl ist eine BM-Spieler-ID statt einer Listennummer */
  async function trackTarget(ref: string, group: string, numbersAreIds: boolean): Promise<BmTrackOutcome> {
    const server = active();
    if (!bm || !server) return { code: 'no_server', text: 'kein Server gekoppelt' };
    const s = data();
    const mapping = mappingOf(server.relayId);
    let target: { id: string; name: string; lastSeen: number | null };
    if (!numbersAreIds && /^\d+$/.test(ref) && Number(ref) < MAX_LIST_NUMBER) {
      const listed = s?.players[Number(ref) - 1];
      if (!listed) return { code: 'not_found', text: 'nicht gefunden' };
      target = { id: listed.id, name: listed.name, lastSeen: null };
    } else if (parseBmPlayerRef(ref)) {
      if (!mapping) return { code: 'no_mapping', text: 'kein Server zugeordnet' };
      if (limited()) return { code: 'limited', text: LIMITED_TEXT };
      try {
        const status = await bm.player(parseBmPlayerRef(ref)!, mapping.bmId);
        target = { id: status.id, name: safe(status.name), lastSeen: status.online ? null : status.lastSeen };
      } catch (e) {
        if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND')
          return { code: 'not_found', text: 'nicht gefunden' };
        const why = fail(e);
        return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${PROBLEM_TEXT[why]}` };
      }
    } else {
      if (!s) return { code: 'no_data', text: reason() };
      const hits = matchName(s.players, (p) => p.name, ref);
      const pick = pickOne(hits, (p) => `${s.players.indexOf(p) + 1}. ${p.name}`);
      if ('text' in pick) return { code: hits.length === 0 ? 'not_found' : 'ambiguous', text: pick.text };
      target = { id: pick.one.id, name: pick.one.name, lastSeen: null };
    }
    const { groupKey, groupName } = groupFor(group);
    const added = db
      .insert(bmTracked)
      .values({ bmPlayerId: target.id, groupKey, groupName, name: target.name, lastSeen: target.lastSeen })
      .onConflictDoNothing()
      .run();
    const player = { id: target.id, name: target.name, group: groupName };
    if (added.changes === 0) return { code: 'already', text: `schon getrackt: ${target.name} (${groupName})`, player };
    return { code: 'tracked', text: `getrackt: ${target.name} (Gruppe ${groupName})`, player };
  }

  return {
    poll,
    settled: () => queue,

    mapping() {
      const server = active();
      const m = server && mappingOf(server.relayId);
      return m ? { bmId: m.bmId, name: m.name } : undefined;
    },

    trackedState() {
      const s = data();
      const online = new Map(s?.players.map((p) => [p.id, p]));
      const rows = trackedRows();
      const groups = [...new Set(rows.map((r) => r.groupKey))].map((key) => {
        const members = rows.filter((r) => r.groupKey === key);
        return {
          key,
          name: members[0]!.groupName,
          members: members.map((r): BmTrackedMember => {
            const p = online.get(r.bmPlayerId);
            return {
              id: r.bmPlayerId,
              name: p?.name ?? r.name,
              online: p !== undefined,
              since: p ? p.since : null,
              known: p?.known ?? false,
              lastSeen: r.lastSeen,
            };
          }),
        };
      });
      return {
        at: s?.at ?? null,
        stale: s !== undefined && now() - s.at > STALE_MS,
        reason: !bm ? NOT_CONFIGURED : s ? (problem ? PROBLEM_TEXT[problem] : null) : reason(),
        groups,
      };
    },

    address(relayId) {
      const s = data();
      if (!s || s.relayId !== relayId || !s.ip || !s.queryPort) return undefined;
      return { ip: s.ip, queryPort: s.queryPort };
    },

    statusLine() {
      if (!bm) return 'Battlemetrics: nicht eingerichtet';
      const s = data();
      if (!s) return `Battlemetrics: ${reason()}`;
      if (problem) return `Battlemetrics: ${PROBLEM_TEXT[problem]} (letzter Stand vor ${formatDuration(now() - s.at)})`;
      return `Battlemetrics: ${s.serverName}, ${s.players.length} online, Stand vor ${formatDuration(now() - s.at)}`;
    },

    async bm(author, args) {
      if (!bm) return NOT_CONFIGURED;
      const server = active();
      if (!server) return 'kein Server gekoppelt';
      const text = args.trim();
      if (!text) {
        const mapping = mappingOf(server.relayId);
        return mapping
          ? `Battlemetrics: ${mapping.name} (ID ${mapping.bmId})`
          : 'Battlemetrics: keine Zuordnung. Setzen mit `!rust bm <BM-Server-ID oder URL>`';
      }
      if (!isStaff(author)) return 'Die Zuordnung setzen nur Admins und Moderatoren.';
      const id = parseBmServerRef(text);
      if (!id) return 'unbekannt: keine BM-Server-ID oder URL';
      if (limited()) return LIMITED_TEXT;
      let found;
      try {
        found = await bm.server(id);
      } catch (e) {
        if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND') return 'unbekannt: Server nicht gefunden';
        return `Battlemetrics: ${PROBLEM_TEXT[fail(e)]}`;
      }
      const name = safe(found.server.name, 100);
      db.insert(bmServers)
        .values({ relayId: server.relayId, bmId: id, name })
        .onConflictDoUpdate({ target: bmServers.relayId, set: { bmId: id, name } })
        .run();
      log('bm', `Server ${server.name} von Hand zugeordnet: Battlemetrics ${id}`);
      // Eine Limit-Pause gilt weiter (oben geprüft); andere Pausen enden mit der neuen Zuordnung
      if (!limited()) pausedUntil = 0;
      await poll();
      return `zugeordnet: ${name} (ID ${id})`;
    },

    players() {
      if (!bm) return NOT_CONFIGURED;
      const list = playerList();
      if (!list) return reason();
      return [list.title, ...list.lines, ...(list.more ? [list.more] : []), ...list.stale].join('\n');
    },

    onlineList() {
      const s = data();
      if (!bm || !s) return undefined;
      const groups = new Map<string, Set<string>>();
      for (const r of trackedRows()) groups.set(r.bmPlayerId, (groups.get(r.bmPlayerId) ?? new Set()).add(r.groupName));
      return {
        serverName: s.serverName,
        at: s.at,
        players: s.players.map((p) => ({ name: p.name, duration: duration(p), groups: [...(groups.get(p.id) ?? [])] })),
      };
    },

    listReason() {
      const server = active();
      return !server || !mappingOf(server.relayId) ? NO_MAPPING : reason();
    },

    playersCard() {
      const list = playerList();
      if (!list) return undefined;
      const footer = [...(list.more ? [list.more] : []), ...list.stale].join(' · ');
      return {
        title: list.title,
        ...(list.lines.length > 0 && { text: list.lines.join('\n') }),
        ...(footer && { footer }),
      };
    },

    async track(args) {
      if (!bm) return NOT_CONFIGURED;
      if (!active()) return 'kein Server gekoppelt';
      const { ref, rest } = splitRef(args);
      const group = unquote(rest);
      if (!ref || group === undefined) return TRACK_USAGE;
      return (await trackTarget(ref, group, false)).text;
    },

    async trackRef(ref, group) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      return trackTarget(ref, group, true);
    },

    untrackId(playerId) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      const removed = db
        .delete(bmTracked)
        .where(eq(bmTracked.bmPlayerId, playerId))
        .returning()
        .all()
        .sort((a, b) => a.id - b.id);
      if (removed.length === 0) return { code: 'not_found', text: 'nicht gefunden' };
      const name = removed[0]!.name;
      return { code: 'untracked', text: `nicht mehr getrackt: ${name}`, player: { id: playerId, name } };
    },

    regroup(playerId, group) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      const own = db
        .select()
        .from(bmTracked)
        .where(eq(bmTracked.bmPlayerId, playerId))
        .orderBy(asc(bmTracked.id))
        .all();
      if (own.length === 0) return { code: 'not_found', text: 'nicht gefunden' };
      const { groupKey, groupName } = groupFor(group);
      // die Zeile in der Zielgruppe (sonst die älteste) bleibt, damit die Reihenfolge möglichst erhalten bleibt
      const keep = own.find((r) => r.groupKey === groupKey) ?? own[0]!;
      db.transaction((tx) => {
        for (const r of own) if (r.id !== keep.id) tx.delete(bmTracked).where(eq(bmTracked.id, r.id)).run();
        tx.update(bmTracked).set({ groupKey, groupName }).where(eq(bmTracked.id, keep.id)).run();
      });
      return {
        code: 'regrouped',
        text: `Gruppe von ${keep.name}: ${groupName}`,
        player: { id: playerId, name: keep.name, group: groupName },
      };
    },

    untrack(args) {
      if (!bm) return NOT_CONFIGURED;
      const text = args.trim();
      const words = text.split(/\s+/);
      if (words.length >= 2 && words[words.length - 1]!.toLowerCase() === 'alle') {
        const name = unquote(words.slice(0, -1).join(' '));
        if (name === undefined) return UNTRACK_USAGE;
        const removed = db
          .delete(bmTracked)
          .where(eq(bmTracked.groupKey, safe(name, 32).toLowerCase()))
          .returning()
          .all();
        if (removed.length === 0) return 'nicht gefunden';
        return `Gruppe ${removed[0]!.groupName} entfernt (${removed.length} Spieler)`;
      }
      const { ref, rest } = splitRef(text);
      const group = unquote(rest);
      if (!ref || group === undefined) return UNTRACK_USAGE;
      const groupKey = safe(group, 32).toLowerCase();
      const rows = trackedRows();
      const number = /^\d+$/.test(ref) ? Number(ref) : 0;
      let hits: Row[];
      if (number >= 1 && number <= rows.length) hits = [rows[number - 1]!];
      else if (parseBmPlayerRef(ref)) hits = rows.filter((r) => r.bmPlayerId === parseBmPlayerRef(ref));
      else {
        const byName = matchName(rows, (r) => r.name, ref);
        const players = [...new Set(byName.map((r) => r.bmPlayerId))];
        if (players.length > 1) {
          return `mehrdeutig: ${players
            .slice(0, MATCHES_SHOWN)
            .map((id) => byName.find((r) => r.bmPlayerId === id)!.name)
            .join(', ')}`;
        }
        hits = byName;
      }
      const player = hits[0]?.bmPlayerId;
      const inScope = (r: Row) => r.bmPlayerId === player && (!groupKey || r.groupKey === groupKey);
      const scope = rows.filter(inScope);
      if (scope.length === 0) return 'nicht gefunden';
      for (const r of scope) db.delete(bmTracked).where(eq(bmTracked.id, r.id)).run();
      return `nicht mehr getrackt: ${scope[0]!.name}${groupKey ? ` (${scope[0]!.groupName})` : ''}`;
    },

    tracked() {
      if (!bm) return NOT_CONFIGURED;
      const groups = trackedGroups();
      if (!groups) return 'keine Spieler getrackt';
      const s = data();
      const out: string[] = s ? [] : [`Battlemetrics: ${reason()}`];
      for (const g of groups) out.push(`Tracker „${g.name}“: ${g.online} von ${g.total} online`, ...g.lines);
      return [...out, ...(s ? staleNote(s) : [])].join('\n');
    },

    trackedCards() {
      if (!bm) return undefined;
      const groups = trackedGroups();
      if (!groups) return undefined;
      const s = data();
      const notes = s ? staleNote(s) : [`Battlemetrics: ${reason()}`];
      const cards: Card[] = groups.slice(0, MAX_CARDS).map((g) => ({
        title: `Tracker „${g.name}“: ${g.online} von ${g.total} online`,
        text: g.lines.join('\n'),
        tone: g.online > 0 ? 'warning' : 'neutral',
      }));
      if (groups.length > MAX_CARDS) {
        cards[MAX_CARDS - 1] = { title: `… und ${groups.length - MAX_CARDS + 1} weitere Gruppen`, tone: 'neutral' };
      }
      if (notes.length > 0) cards[0]!.footer = notes.join(' · ');
      return cards;
    },

    alarmLines(relayId, at, hhmm) {
      if (!bm || active()?.relayId !== relayId || !mappingOf(relayId)) return [];
      const s = data();
      if (!s || now() - s.at > STALE_MS) return ['Battlemetrics: keine aktuellen Daten'];
      const rows = trackedRows();
      const online = new Map(s.players.map((p) => [p.id, p]));
      const parts: string[] = [];
      for (const key of [...new Set(rows.map((r) => r.groupKey))]) {
        const members = rows.filter((r) => r.groupKey === key);
        const here = members.flatMap((r) => online.get(r.bmPlayerId) ?? []).sort((a, b) => a.since - b.since);
        if (here.length === 0) continue;
        const names = here.map((p) => `${p.name} (${duration(p)})`).join(', ');
        parts.push(`${members[0]!.groupName} ${here.length} von ${members.length}: ${names}`);
      }
      const lines = [`Getrackte Gegner online: ${parts.length ? parts.join('; ') : 'keine'}`];
      const tracked = new Set(rows.map((r) => r.bmPlayerId));
      const recent = s.players
        .filter((p) => tracked.has(p.id) && p.known && p.since >= at - RECENT_LOGIN_MS && p.since <= at)
        .sort((a, b) => b.since - a.since);
      if (recent.length > 0) {
        lines.push(`Zuletzt eingeloggt: ${recent.map((p) => `${p.name} ${hhmm(p.since)}`).join(', ')}`);
      }
      return lines;
    },
  };
}
