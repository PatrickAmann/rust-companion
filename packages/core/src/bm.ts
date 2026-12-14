// Battlemetrics-Modul: Zuordnung des aktiven Servers, Online-Spieler, Tracker und Meldungen für getrackte Spieler.
//
// RCP-0053: Die Trackerliste ist eine Sicht auf `bm_tracked`: Einträge gehören einem Besitzer und gelten für einen
// Rust-Server (`BmScope`). Ohne `scope` sieht das Modul die Einträge ohne Besitzer und ohne Server (früher die lokale
// Liste der Desktop-App, bis RCP-0061; heute nur noch Tests). Der Companion-Server gibt mit `scope` die Sicht des Haupt-Accounts für Piscord vor und fragt mit
// `servers: 'all'` alle Battlemetrics-Server mit Einträgen ab (`tick`), die API arbeitet über `scoped(...)` in der
// Sicht eines Nutzers auf einem Rust-Server.
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { parseBmPlayerRef, parseBmServerRef } from './battlemetrics/api.js';
import { BattlemetricsError, type Battlemetrics, type BmOnlinePlayer, type BmServer } from './battlemetrics/ports.js';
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
/** Abstand der Abrufe je Battlemetrics-Server (RCP-0053, `tick` und `refresh`) */
export const BM_POLL_MS = 60_000;
/** höchstens so viele beobachtete Battlemetrics-Server (RCP-0053) */
export const BM_SERVERS_MAX = 30;
/** höchstens so viele Rust-Server mit eigenen Einträgen je Nutzer (Nacharbeit RCP-0053) */
export const BM_USER_SERVERS_MAX = 3;
/** höchstens so viele Einträge je Besitzer und Rust-Server (RCP-0053) */
export const BM_ENTRIES_MAX = 200;
/** höchstens so viele Kandidaten bei einer Namenssuche (RCP-0053) */
export const BM_CANDIDATES_MAX = 20;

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
/** Text für `MAPPING_UNKNOWN` am Companion-Server (RCP-0053: Piscord ändert nichts mehr) */
const REMAP_TEXT = 'zugeordneter Server unbekannt, neu zuordnen in der App';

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
  /**
   * Nur mit `servers: 'all'` (RCP-0053): BM-Spieler-IDs aller Einträge auf Rust-Servern, die diesem
   * Battlemetrics-Server zugeordnet sind (für den Verlauf). Fehlt es, gelten alle Einträge.
   */
  tracked?: string[];
}

/**
 * Sicht auf die Trackerliste (RCP-0053): Einträge eines Rust-Servers von bestimmten Besitzern. `LOCAL_SCOPE` (ohne
 * Besitzer, ohne Server) nutzte die Desktop-App bis RCP-0061.
 */
export interface BmScope {
  /** Rust-Server der Einträge (Relay-ID); leer: ohne Server */
  relayId: string;
  /** Besitzer der sichtbaren Einträge (`api_users.id`); 0: ohne Besitzer */
  owners: number[];
  /** Besitzer neuer Einträge (der Nutzer selbst) */
  owner: number;
  /** Herkunft neuer Einträge (`bm_tracked.origin`) */
  origin: string;
  /** gemeldeter Name des Rust-Servers: Suche nach dem Battlemetrics-Server beim ersten Tracken */
  serverName?: string;
  /** Name eines anderen Besitzers (Teammitglied); `undefined`: unbekannt */
  ownerName?: (ownerId: number) => string | undefined;
  /** Grenze für Einträge des Besitzers auf diesem Server; ohne: keine */
  max?: number;
  /**
   * Besitzer, deren Einträge der Nutzer ändern und entfernen darf (Nacharbeit RCP-0053: er selbst und Teammitglieder
   * mit frischer Beziehung, höchstens 24 h); ohne Angabe: alle sichtbaren. Andere bleiben unberührt (`skipped`).
   */
  writable?: number[];
  /** Grenze für Rust-Server mit eigenen Einträgen je Besitzer (Nacharbeit RCP-0053); ohne: keine */
  maxServers?: number;
}

/** Einträge ohne Besitzer und ohne Server (lokale Liste der Desktop-App bis RCP-0061) */
export const LOCAL_SCOPE: BmScope = { relayId: '', owners: [0], owner: 0, origin: 'local' };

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
  /** Besitzer der zusammengeführten Einträge, ältester zuerst (RCP-0053) */
  owners: number[];
  /** Herkunft des ältesten Eintrags (RCP-0053) */
  origin: string;
  /** frühester Zeitpunkt, seit dem einer der sichtbaren Einträge besteht (0 = schon immer; Nacharbeit RCP-0053) */
  trackedSince: number;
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

/** Kandidat einer Namenssuche (RCP-0053) */
export interface BmCandidate {
  id: string;
  name: string;
  /** auf dem zugeordneten Server online; `null`: unbekannt */
  online: boolean | null;
}

/** Ergebnis einer Änderung der Trackerliste ohne Chat (RCP-0051); `text` ist die Antwort des Kerns wie im Chat */
export interface BmTrackOutcome {
  code:
    | 'tracked'
    | 'already'
    | 'untracked'
    | 'regrouped'
    | 'renamed'
    | 'removed'
    | 'not_found'
    | 'ambiguous'
    | 'no_server'
    | 'no_mapping'
    | 'no_data'
    | 'limited'
    | 'bm_error'
    | 'too_many'
    | 'too_many_servers'
    | 'stale_team'
    | 'off';
  text: string;
  /** betroffener Spieler: BM-Spieler-ID, Name, Gruppe (bei `tracked`, `already`, `regrouped`, `untracked`) */
  player?: { id: string; name: string; group?: string };
  /** zur Auswahl (RCP-0053, `ambiguous` bei einem Namen) */
  candidates?: BmCandidate[];
  /** betroffene Gruppe (RCP-0053, `renamed`, `removed`) und Zahl der Spieler */
  group?: { key: string; name: string; players: number };
  /**
   * Nacharbeit RCP-0053: fremde Einträge, die unberührt blieben, weil die Beziehung zu ihrem Besitzer nicht frisch ist
   * (Zahl der Einträge und Namen der Besitzer)
   */
  skipped?: { entries: number; owners: string[] };
}

/** Online-Liste eines Rust-Servers (RCP-0053, API) */
export interface BmOnline {
  bmId: string;
  serverName: string;
  at: number;
  players: { id: string; name: string; since: number; known: boolean }[];
}

/** Trackerliste in der Sicht eines Nutzers auf einem Rust-Server (RCP-0053, API des Companion-Servers) */
export interface BmScoped {
  state(): BmTrackedState;
  /** `ref`: BM-Spieler-ID (eine reine Zahl ist immer eine ID), Adresse …/players/<ID> oder Name (mit Kandidaten) */
  track(ref: string, group: string): Promise<BmTrackOutcome>;
  untrack(playerId: string): BmTrackOutcome;
  regroup(playerId: string, group: string): BmTrackOutcome;
  renameGroup(key: string, name: string): BmTrackOutcome;
  removeGroup(key: string): BmTrackOutcome;
  /** Kandidaten zu einem Namen auf dem zugeordneten Server (online zuerst, dann die Suche bei Battlemetrics) */
  candidates(name: string): Promise<BmTrackOutcome>;
}

/** Zuordnung und Online-Liste je Rust-Server für alle Nutzer (RCP-0053) */
export interface BmServers {
  mapping(relayId: string): { bmId: string; name: string } | undefined;
  /** Ordnet zu, wenn genau ein Server diesen Namen trägt (wie die automatische Zuordnung) */
  autoMap(relayId: string, serverName: string | undefined): Promise<{ bmId: string; name: string } | undefined>;
  /** Server mit diesem Namen bei Battlemetrics */
  search(q: string): Promise<{ servers: BmServer[] } | { code: 'limited' | 'bm_error' | 'off'; text: string }>;
  /** Prüft die ID bei Battlemetrics und setzt die Zuordnung */
  setMapping(
    relayId: string,
    ref: string,
  ): Promise<
    | { code: 'mapped'; bmId: string; name: string }
    | { code: 'not_found' | 'limited' | 'bm_error' | 'off' | 'bad_request'; text: string }
  >;
  /** Letzter Abruf des zugeordneten Servers; holt einmal neu, wenn er älter als 1 min ist (höchstens 1 je Minute) */
  online(relayId: string): Promise<BmOnline | undefined>;
  /** Letzter Abruf des zugeordneten Servers ohne Anfrage */
  last(relayId: string): BmOnline | undefined;
  /**
   * Fragt den zugeordneten Server jetzt ab (Nacharbeit RCP-0053: Online-Liste für Nutzer ohne eigene Einträge dort, mit
   * eigener Grenze im Aufrufer); in einer Pause nichts
   */
  fetch(relayId: string): Promise<BmOnline | undefined>;
  /** Besitzer von Einträgen auf diesem Rust-Server (Nacharbeit RCP-0053, Sperre der Zuordnung) */
  owners(relayId: string): number[];
  /** Grund ohne Online-Liste */
  reason(relayId: string): string;
  /** beobachtete Battlemetrics-Server (IDs) */
  observed(): string[];
}

export interface BmModule {
  /** Erledigt, sobald alle laufenden Abrufe fertig sind (für `App.stop`) */
  settled(): Promise<void>;
  /** Holt einmal die Daten (siehe `App.bmPoll`) */
  poll(): Promise<void>;
  /**
   * RCP-0053 (`servers: 'all'`): fragt höchstens einen fälligen Battlemetrics-Server ab (der am längsten wartende,
   * Abstand je Server 1 min). Liefert, ob es der des aktiven Servers war.
   */
  tick(): Promise<boolean>;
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
  /** Trackerliste in einer anderen Sicht (RCP-0053) */
  scoped(scope: BmScope): BmScoped;
  /** Zuordnung und Online-Liste je Rust-Server (RCP-0053) */
  readonly servers: BmServers;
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

/** Eintrag der Sicht: gleiche Spieler einer Gruppe verschiedener Besitzer zusammengeführt (RCP-0053) */
type Entry = Row & { owners: number[]; rows: number[] };

/** Sicht für Lesen und Schreiben: Einträge (`scope`) und Rust-Server für Zuordnung und Abruf (`relayId`) */
interface View {
  scope: BmScope | undefined;
  relayId: string | undefined;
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
  /** Jeder erfolgreiche Abruf, vor den Meldungen (RCP-0041; der Bot schreibt damit den Verlauf, `bmhistory.ts`) */
  onSnapshot?: (s: BmSnapshot) => void;
  /**
   * Sicht für Piscord und die Methoden ohne `scoped` (RCP-0053): Companion-Server: Nutzer des Haupt-Accounts auf dem
   * aktiven Server, `undefined` ohne ihn (dann keine Einträge). Ohne Angabe `LOCAL_SCOPE`.
   */
  scope?: () => BmScope | undefined;
  /**
   * `active` (Standard): nur der aktive Server, `poll` fragt ihn ab. `all` (RCP-0053, Companion-Server): dazu alle
   * Battlemetrics-Server, denen Rust-Server mit Einträgen zugeordnet sind, über `tick`.
   */
  servers?: 'active' | 'all';
  /**
   * Nacharbeit RCP-0053 (`servers: 'all'`): hat dieser Besitzer gerade eine gültige Team-Meldung für den Rust-Server?
   * Nur dann zählen seine Einträge für die Beobachtung. Ohne Angabe: immer.
   */
  ownerValid?: (ownerId: number, relayId: string) => boolean;
}): BmModule {
  const { db, bm, chat, active, isStaff, channelFor, formatDuration, now, log } = opts;
  const multi = opts.servers === 'all';
  const problemText = (p: Problem) => (multi && p === 'MAPPING_UNKNOWN' ? REMAP_TEXT : PROBLEM_TEXT[p]);

  const safe = (text: string, max = 64) => neutral(text, max);

  /** Stand je Battlemetrics-Server; mit `servers: 'active'` höchstens einer (der des zuletzt abgefragten Servers) */
  const snaps = new Map<string, Snapshot>();
  /** erste Sichtung von Spielern ohne bekannten Sitzungsbeginn, je Battlemetrics-Server */
  const firstSeen = new Map<string, Map<string, number>>();
  let problem: Problem | undefined;
  let pausedUntil = 0;
  let unavailableCount = 0;
  const lastSearch = new Map<string, number>();
  /** letzter Abrufversuch je Battlemetrics-Server (RCP-0053) */
  const attempted = new Map<string, number>();
  /** Battlemetrics-Server, die `NOT_FOUND` meldeten, bis wann (RCP-0053, nur `servers: 'all'`) */
  const broken = new Map<string, number>();
  let queue: Promise<void> = Promise.resolve();

  const mappingOf = (relayId: string) => db.select().from(bmServers).where(eq(bmServers.relayId, relayId)).get();
  const mainScope = (): BmScope | undefined => (opts.scope ? opts.scope() : LOCAL_SCOPE);
  const mainView = (): View => ({ scope: mainScope(), relayId: active()?.relayId });

  /** Zeilen der Sicht, nach Gruppe (Reihenfolge des Anlegens) und Spieler zusammengeführt */
  function entries(scope: BmScope | undefined): Entry[] {
    if (!scope || scope.owners.length === 0) return [];
    const rows = db
      .select()
      .from(bmTracked)
      .where(and(eq(bmTracked.relayId, scope.relayId), inArray(bmTracked.ownerId, scope.owners)))
      .orderBy(asc(bmTracked.id))
      .all();
    const merged = new Map<string, Entry>();
    for (const r of rows) {
      const key = `${r.groupKey}\u0000${r.bmPlayerId}`;
      const seen = merged.get(key);
      if (!seen) {
        merged.set(key, { ...r, owners: [r.ownerId], rows: [r.id] });
        continue;
      }
      if (!seen.owners.includes(r.ownerId)) seen.owners.push(r.ownerId);
      seen.rows.push(r.id);
      if (r.lastSeen !== null && (seen.lastSeen === null || r.lastSeen > seen.lastSeen)) seen.lastSeen = r.lastSeen;
      seen.createdAt = Math.min(seen.createdAt, r.createdAt);
    }
    const list = [...merged.values()];
    const order: string[] = [];
    for (const r of list) if (!order.includes(r.groupKey)) order.push(r.groupKey);
    return list.sort((a, b) => order.indexOf(a.groupKey) - order.indexOf(b.groupKey) || a.id - b.id);
  }

  /**
   * Teilt Zeilen in solche, die die Sicht ändern darf, und fremde ohne frische Beziehung (Nacharbeit RCP-0053);
   * `skipped` nennt Zahl und Besitzer der unberührten
   */
  function splitWritable(
    scope: BmScope | undefined,
    ids: number[],
  ): { ids: number[]; skipped?: { entries: number; owners: string[] } } {
    if (!scope?.writable || ids.length === 0) return { ids };
    const rows = db.select().from(bmTracked).where(inArray(bmTracked.id, ids)).all();
    const ok = rows.filter((r) => scope.writable!.includes(r.ownerId)).map((r) => r.id);
    const rest = rows.filter((r) => !scope.writable!.includes(r.ownerId));
    if (rest.length === 0) return { ids: ok };
    const owners = [...new Set(rest.map((r) => scope.ownerName?.(r.ownerId) ?? 'Teammitglied'))];
    return { ids: ok, skipped: { entries: rest.length, owners } };
  }

  /** Antwort, wenn nur fremde Einträge ohne frische Beziehung betroffen wären */
  const staleTeam = (skipped: { entries: number; owners: string[] }): BmTrackOutcome => ({
    code: 'stale_team',
    text: `nicht geändert: gehört ${skipped.owners.join(', ')}; dessen App war seit über einem Tag nicht am Server`,
    skipped,
  });
  const skippedNote = (skipped?: { entries: number; owners: string[] }) =>
    skipped
      ? `; unberührt: ${skipped.entries} ${skipped.entries === 1 ? 'Eintrag gehört' : 'Einträge gehören'} ${skipped.owners.join(', ')}, dessen App war seit über einem Tag nicht am Server`
      : '';

  /** Kennzeichen für Einträge, die nur Teammitgliedern gehören (Piscord, RCP-0053); eigene ohne */
  function ownerMark(scope: BmScope | undefined, rs: Entry[]): string {
    if (!scope?.ownerName || rs.length === 0) return '';
    if (rs.some((r) => r.owners.includes(scope.owner))) return '';
    const names = [...new Set(rs.flatMap((r) => r.owners).map((o) => scope.ownerName!(o) ?? 'Teammitglied'))];
    return `von ${names.join(', ')}`;
  }

  function setProblem(next: Problem | undefined, detail: string): void {
    if (next === problem) return;
    problem = next;
    log('bm', next ? `${problemText(next)}: ${detail}` : 'wieder erreichbar');
  }

  /** Setzt Zustand und Pause für einen API-Fehler und liefert den Zustand; andere Fehler wirft sie weiter */
  function fail(e: unknown, bmId?: string): Problem {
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
      if (multi && bmId !== undefined) {
        // RCP-0053: ein unbekannter Server pausiert nur sich selbst, nicht die übrigen
        if (!broken.has(bmId)) log('bm', `${REMAP_TEXT}: Battlemetrics ${bmId}`);
        broken.set(bmId, t + UNAVAILABLE_BASE_MS);
        return 'MAPPING_UNKNOWN';
      }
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

  /** Rust-Server, deren Einträge der Abruf dieses Battlemetrics-Servers betrifft (nur `servers: 'all'`) */
  const relaysOf = (bmId: string) =>
    db
      .select({ relayId: bmServers.relayId })
      .from(bmServers)
      .where(eq(bmServers.bmId, bmId))
      .all()
      .map((r) => r.relayId);

  /** Zeilen, deren Name und „zuletzt gesehen“ ein Abruf dieses Battlemetrics-Servers fortschreibt */
  function affected(bmId: string): Row[] {
    if (!multi) return db.select().from(bmTracked).all();
    const relays = relaysOf(bmId);
    if (relays.length === 0) return [];
    return db.select().from(bmTracked).where(inArray(bmTracked.relayId, relays)).all();
  }
  const scopeOfRows = (bmId: string) => (multi ? and(inArray(bmTracked.relayId, relaysOf(bmId))) : sql`1 = 1`);

  /**
   * Meldungen für getrackte Spieler der Sicht aus dem Vergleich mit dem vorigen Abruf; `previous` fehlt beim ersten
   * Abruf. Name und „zuletzt gesehen“ schreibt sie für alle betroffenen Einträge fort (RCP-0053: auch die anderer
   * Teams, ohne Meldung).
   */
  function diff(next: Snapshot, previous: Snapshot | undefined, view: View | undefined): string[] {
    const shown = view ? entries(view.scope) : [];
    const all = affected(next.bmId);
    const tracked = new Set(all.map((r) => r.bmPlayerId));
    const groupsOf = (id: string) => shown.filter((r) => r.bmPlayerId === id);
    const label = (rs: Entry[]) => {
      const mark = ownerMark(view?.scope, rs);
      return [...new Set(rs.map((r) => r.groupName)), ...(mark ? [mark] : [])].join(', ');
    };
    const where = scopeOfRows(next.bmId);
    const messages: string[] = [];
    const before = new Map(previous?.players.map((p) => [p.id, p]));
    const nowOnline = new Map(next.players.map((p) => [p.id, p]));
    db.transaction((tx) => {
      for (const p of next.players) {
        if (!tracked.has(p.id)) continue;
        const rs = groupsOf(p.id);
        const old = before.get(p.id);
        if (rs.length > 0) {
          if (previous && !old) messages.push(`Login: ${p.name} (${label(rs)})`);
          // Aus- und Einloggen innerhalb eines Abruf-Intervalls: Battlemetrics beginnt eine neue Sitzung
          if (old?.known && p.known && p.since - old.since > RELOG_MIN_MS) {
            messages.push(`Logout: ${p.name} (${label(rs)}) nach ${formatDuration(p.since - old.since)}`);
            messages.push(`Login: ${p.name} (${label(rs)})`);
          }
        }
        // Auch ohne Logout-Meldung (z. B. nach Neustart) bleibt „offline seit“ aktuell
        tx.update(bmTracked)
          .set({ lastSeen: next.at })
          .where(and(eq(bmTracked.bmPlayerId, p.id), where))
          .run();
        const oldName = rs[0]?.name;
        if (oldName !== undefined && oldName !== p.name) {
          messages.push(`Namenswechsel: ${oldName} → ${p.name} (${label(rs)})`);
        }
        if (all.some((r) => r.bmPlayerId === p.id && r.name !== p.name)) {
          tx.update(bmTracked)
            .set({ name: p.name })
            .where(and(eq(bmTracked.bmPlayerId, p.id), where))
            .run();
        }
      }
      for (const p of previous?.players ?? []) {
        if (nowOnline.has(p.id) || !tracked.has(p.id)) continue;
        const rs = groupsOf(p.id);
        if (rs.length > 0) messages.push(`Logout: ${p.name} (${label(rs)}) nach ${formatDuration(next.at - p.since)}`);
        tx.update(bmTracked)
          .set({ lastSeen: next.at })
          .where(and(eq(bmTracked.bmPlayerId, p.id), where))
          .run();
      }
    });
    return messages;
  }

  /** Übernimmt einen erfolgreichen Abruf; `relayId`: Rust-Server, für den abgefragt wurde */
  async function ingest(
    relayId: string,
    bmId: string,
    result: Awaited<ReturnType<Battlemetrics['server']>>,
  ): Promise<void> {
    setProblem(undefined, '');
    unavailableCount = 0;
    pausedUntil = 0;
    broken.delete(bmId);
    const at = now();
    const old = snaps.get(bmId);
    const sameServer = old !== undefined && (multi || old.relayId === relayId);
    const previous = sameServer ? old : undefined;
    const known = sameServer ? (firstSeen.get(bmId) ?? new Map<string, number>()) : new Map<string, number>();
    const seen = new Map<string, number>();
    const players = result.players
      .map((p) => {
        const isKnown = p.sessionStart !== null;
        const since = p.sessionStart ?? known.get(p.id) ?? at;
        if (!isKnown) seen.set(p.id, since);
        return { ...p, name: safe(p.name), since, known: isKnown };
      })
      .sort((a, b) => a.since - b.since);
    if (!multi) {
      snaps.clear();
      firstSeen.clear();
    }
    firstSeen.set(bmId, seen);
    const next: Snapshot = {
      relayId,
      bmId,
      serverName: safe(result.server.name, 100),
      ip: result.server.ip,
      queryPort: result.server.queryPort,
      at,
      players,
    };
    snaps.set(bmId, next);
    opts.onSnapshot?.({
      relayId: next.relayId,
      bmId: next.bmId,
      serverName: next.serverName,
      at,
      players: players.map((p) => ({ id: p.id, name: p.name, since: p.since, known: p.known })),
      ...(multi && { tracked: [...new Set(affected(bmId).map((r) => r.bmPlayerId))] }),
    });
    // Meldungen nur für den aktiven Server (Kanal `events`), in dessen Sicht
    const server = active();
    const shown = server && mappingOf(server.relayId)?.bmId === bmId ? mainView() : undefined;
    for (const text of diff(next, previous, shown)) await announce(text);
  }

  /** Sucht für den Rust-Server einen Battlemetrics-Server gleichen Namens (höchstens alle 10 min) und ordnet zu */
  async function searchMapping(relayId: string, name: string): Promise<boolean> {
    if (!bm) return false;
    const searched = lastSearch.get(relayId);
    if (searched !== undefined && now() - searched < SEARCH_RETRY_MS) return false;
    // NOT_FOUND aus der Suche heißt „kein Treffer“, nicht „Zuordnung unbekannt“
    const found = await bm.searchServers(name).catch((e: unknown) => {
      if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND') return [];
      throw e;
    });
    lastSearch.set(relayId, now());
    const exact = found.filter((s) => s.name === name);
    if (exact.length !== 1) return false;
    db.insert(bmServers)
      .values({ relayId, bmId: exact[0]!.id, name: safe(exact[0]!.name, 100) })
      .onConflictDoNothing()
      .run();
    log('bm', `Server ${name} zugeordnet: Battlemetrics ${exact[0]!.id}`);
    return true;
  }

  async function doPoll(): Promise<void> {
    const server = active();
    if (!bm || !server) return;
    const t = now();
    if (t < pausedUntil) return;
    let bmId: string | undefined;
    try {
      let mapping = mappingOf(server.relayId);
      if (!mapping) {
        const searched = lastSearch.get(server.relayId);
        if (searched !== undefined && t - searched < SEARCH_RETRY_MS) return;
        if (!(await searchMapping(server.relayId, server.name))) return setProblem(undefined, '');
        mapping = mappingOf(server.relayId);
        if (!mapping) return;
      }
      bmId = mapping.bmId;
      attempted.set(bmId, t);
      const result = await bm.server(mapping.bmId);
      const current = mappingOf(server.relayId);
      if (active()?.relayId !== server.relayId || current?.bmId !== mapping.bmId) return;
      await ingest(server.relayId, mapping.bmId, result);
    } catch (e) {
      fail(e, bmId);
    }
  }

  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const poll = () => serialized(doPoll);

  /**
   * Beobachtete Battlemetrics-Server (RCP-0053): der des aktiven Servers, dann die der Rust-Server mit Einträgen in
   * der Reihenfolge ihres ältesten Eintrags; höchstens `BM_SERVERS_MAX`
   */
  function observed(): string[] {
    const relays: string[] = [];
    const server = active();
    if (server) relays.push(server.relayId);
    if (multi) {
      const rows = db
        .select({
          relayId: bmTracked.relayId,
          ownerId: bmTracked.ownerId,
          first: sql<number>`min(${bmTracked.id})`,
        })
        .from(bmTracked)
        .where(ne(bmTracked.relayId, ''))
        .groupBy(bmTracked.relayId, bmTracked.ownerId)
        .all()
        .sort((a, b) => a.first - b.first);
      // Nacharbeit RCP-0053: nur Rust-Server, zu denen ein Besitzer von Einträgen gerade eine gültige Meldung hat
      const valid = opts.ownerValid ?? (() => true);
      for (const r of rows) if (!relays.includes(r.relayId) && valid(r.ownerId, r.relayId)) relays.push(r.relayId);
    }
    const ids: string[] = [];
    for (const relayId of relays) {
      const m = mappingOf(relayId);
      if (m && !ids.includes(m.bmId)) ids.push(m.bmId);
    }
    return ids.slice(0, BM_SERVERS_MAX);
  }

  /** Rust-Server, für den ein Abruf dieses Battlemetrics-Servers gilt: der aktive, sonst der erste zugeordnete */
  function relayFor(bmId: string): string | undefined {
    const server = active();
    if (server && mappingOf(server.relayId)?.bmId === bmId) return server.relayId;
    return relaysOf(bmId)[0];
  }

  async function fetchServer(bmId: string): Promise<void> {
    if (!bm) return;
    attempted.set(bmId, now());
    try {
      const result = await bm.server(bmId);
      const relayId = relayFor(bmId);
      if (relayId === undefined) return;
      await ingest(relayId, bmId, result);
    } catch (e) {
      fail(e, bmId);
    }
  }

  async function doTick(): Promise<boolean> {
    if (!bm || !multi) return false;
    const t = now();
    if (t < pausedUntil) return false;
    const server = active();
    if (server && !mappingOf(server.relayId)) {
      try {
        await searchMapping(server.relayId, server.name);
      } catch (e) {
        fail(e);
        return false;
      }
    }
    const due = observed()
      .filter((id) => t - (attempted.get(id) ?? -Infinity) >= BM_POLL_MS && (broken.get(id) ?? 0) <= t)
      .sort((a, b) => (attempted.get(a) ?? -Infinity) - (attempted.get(b) ?? -Infinity));
    const next = due[0];
    if (next === undefined) return false;
    await fetchServer(next);
    const current = active();
    return current !== undefined && mappingOf(current.relayId)?.bmId === next;
  }

  /** Grund, warum es keine Daten gibt */
  function reason(relayId = active()?.relayId): string {
    if (problem) return problemText(problem);
    const mapping = relayId === undefined ? undefined : mappingOf(relayId);
    if (!mapping) return NO_MAPPING;
    if (multi && (broken.get(mapping.bmId) ?? 0) > now()) return REMAP_TEXT;
    return 'noch keine Daten';
  }

  /** Daten eines Rust-Servers (Standard: des aktiven); `undefined` ohne Abruf oder bei anderer Zuordnung */
  function data(relayId = active()?.relayId): Snapshot | undefined {
    if (relayId === undefined) return undefined;
    const mapping = mappingOf(relayId);
    if (!mapping) return undefined;
    const s = snaps.get(mapping.bmId);
    if (!s || (!multi && s.relayId !== relayId)) return undefined;
    return s;
  }

  const staleNote = (s: Snapshot) => (now() - s.at > STALE_MS ? [`Stand vor ${formatDuration(now() - s.at)}`] : []);
  const duration = (p: { since: number; known: boolean }) =>
    `${p.known ? '' : 'mind. '}${formatDuration(now() - p.since)}`;

  /** Gruppen und Kennzeichen je getracktem Spieler der Sicht */
  function groupsByPlayer(view: View): Map<string, string[]> {
    const shown = entries(view.scope);
    const out = new Map<string, string[]>();
    for (const id of new Set(shown.map((r) => r.bmPlayerId))) {
      const rs = shown.filter((r) => r.bmPlayerId === id);
      const mark = ownerMark(view.scope, rs);
      out.set(id, [...new Set(rs.map((r) => r.groupName)), ...(mark ? [mark] : [])]);
    }
    return out;
  }

  /** Zeilen für `players` und `playersCard`; `undefined` ohne Liste */
  function playerList(): { title: string; lines: string[]; more?: string; stale: string[] } | undefined {
    const s = data();
    if (!bm || !s) return undefined;
    const groups = groupsByPlayer(mainView());
    const lines = s.players.slice(0, PLAYER_LINES).map((p, i) => {
      const g = groups.get(p.id);
      return `${i + 1}. ${p.name} – ${duration(p)}${g ? ` (getrackt: ${g.join(', ')})` : ''}`;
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
    const view = mainView();
    const rows = entries(view.scope);
    if (rows.length === 0) return undefined;
    const online = new Map(data()?.players.map((p) => [p.id, p]));
    let n = 0;
    return [...new Set(rows.map((r) => r.groupKey))].map((key) => {
      const members = rows.filter((r) => r.groupKey === key);
      const lines = members.map((r) => {
        n += 1;
        const mark = ownerMark(view.scope, [r]);
        const suffix = mark ? ` (${mark})` : '';
        const p = online.get(r.bmPlayerId);
        if (p) return `${n}. ${p.name} – online seit ${duration(p)}${suffix}`;
        if (r.lastSeen === null) return `${n}. ${r.name} – offline${suffix}`;
        return `${n}. ${r.name} – offline seit ${formatDuration(now() - r.lastSeen)}${suffix}`;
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

  /** Gruppe wie bei `!rust track`: gekürzt, leer „Allgemein“, vorhandene Schreibweise der Sicht gewinnt */
  function groupFor(scope: BmScope, group: string): { groupKey: string; groupName: string } {
    const wanted = safe(group || DEFAULT_GROUP, 32) || DEFAULT_GROUP;
    const groupKey = wanted.toLowerCase();
    const groupName = entries(scope).find((r) => r.groupKey === groupKey)?.groupName ?? wanted;
    return { groupKey, groupName };
  }

  /** Einträge des Besitzers auf dem Rust-Server der Sicht */
  const ownCount = (scope: BmScope) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(bmTracked)
      .where(and(eq(bmTracked.ownerId, scope.owner), eq(bmTracked.relayId, scope.relayId)))
      .get()?.n ?? 0;

  /** Kandidaten zu einem Namen: Treffer der Online-Liste, sonst die Namenssuche bei Battlemetrics (RCP-0053) */
  async function findCandidates(s: Snapshot | undefined, bmId: string, name: string): Promise<BmTrackOutcome> {
    const hits = s ? matchName(s.players, (p) => p.name, name) : [];
    if (hits.length === 1) {
      return { code: 'tracked', text: '', candidates: [{ id: hits[0]!.id, name: hits[0]!.name, online: true }] };
    }
    if (hits.length > 1) {
      return {
        code: 'ambiguous',
        text: `mehrdeutig: ${hits.length} Spieler online`,
        candidates: hits.slice(0, BM_CANDIDATES_MAX).map((p) => ({ id: p.id, name: p.name, online: true })),
      };
    }
    if (!bm?.searchPlayers) return { code: 'not_found', text: 'nicht gefunden' };
    if (limited()) return { code: 'limited', text: LIMITED_TEXT };
    let found;
    try {
      found = await bm.searchPlayers(name, bmId);
    } catch (e) {
      if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND')
        return { code: 'not_found', text: 'nicht gefunden' };
      const why = fail(e);
      return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${problemText(why)}` };
    }
    const list = found
      .filter((p) => /^\d{1,12}$/.test(p.id))
      .slice(0, BM_CANDIDATES_MAX)
      .map((p) => ({ id: p.id, name: safe(p.name), online: p.online }));
    if (list.length === 0) return { code: 'not_found', text: 'nicht gefunden' };
    return { code: 'ambiguous', text: `${list.length} Kandidat(en) gefunden, bitte wählen`, candidates: list };
  }

  /**
   * Regeln von `!rust track`; `numbersAreIds`: eine reine Zahl ist eine BM-Spieler-ID statt einer Listennummer.
   * `api` (RCP-0053): Sicht eines Nutzers; ordnet bei Bedarf zu, holt die Online-Liste, liefert Kandidaten.
   */
  async function trackTarget(
    view: View,
    ref: string,
    group: string,
    numbersAreIds: boolean,
    api = false,
  ): Promise<BmTrackOutcome> {
    const scope = view.scope;
    const relayId = view.relayId;
    if (!bm || relayId === undefined || !scope) return { code: 'no_server', text: 'kein Server gekoppelt' };
    let mapping = mappingOf(relayId);
    if (api) {
      if (!mapping && scope.serverName) {
        try {
          await searchMapping(relayId, scope.serverName);
        } catch (e) {
          const why = fail(e);
          return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${problemText(why)}` };
        }
        mapping = mappingOf(relayId);
      }
      if (!mapping) {
        return { code: 'no_mapping', text: 'kein Battlemetrics-Server zugeordnet: in der App suchen und zuordnen' };
      }
      const watched = observed();
      if (!watched.includes(mapping.bmId) && watched.length >= BM_SERVERS_MAX) {
        return {
          code: 'too_many_servers',
          text: `Der Companion-Server beobachtet schon ${BM_SERVERS_MAX} Battlemetrics-Server, ein weiterer geht nicht`,
        };
      }
      if (scope.max !== undefined && ownCount(scope) >= scope.max) {
        return { code: 'too_many', text: `höchstens ${scope.max} Einträge je Nutzer und Rust-Server` };
      }
      if (scope.maxServers !== undefined) {
        const relays = db
          .selectDistinct({ relayId: bmTracked.relayId })
          .from(bmTracked)
          .where(eq(bmTracked.ownerId, scope.owner))
          .all()
          .map((r) => r.relayId);
        if (!relays.includes(scope.relayId) && relays.length >= scope.maxServers) {
          return {
            code: 'too_many_servers',
            text: `Du trackst schon auf ${scope.maxServers} Rust-Servern; entferne erst die Einträge eines anderen Servers`,
          };
        }
      }
      // schon sichtbar: ohne Anfrage bei Battlemetrics (Nacharbeit RCP-0053)
      const id = parseBmPlayerRef(ref);
      if (id) {
        const { groupKey, groupName } = groupFor(scope, group);
        const seen = entries(scope).find((r) => r.bmPlayerId === id && r.groupKey === groupKey);
        if (seen) {
          return {
            code: 'already',
            text: `schon getrackt: ${seen.name} (${groupName})`,
            player: { id, name: seen.name, group: groupName },
          };
        }
      }
    }
    let target: { id: string; name: string; lastSeen: number | null };
    if (!numbersAreIds && /^\d+$/.test(ref) && Number(ref) < MAX_LIST_NUMBER) {
      const listed = data(relayId)?.players[Number(ref) - 1];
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
        return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${problemText(why)}` };
      }
    } else if (api) {
      await refresh(relayId);
      const s = data(relayId);
      const found = await findCandidates(s, mapping!.bmId, ref);
      if (found.code !== 'tracked') return found;
      target = { id: found.candidates![0]!.id, name: found.candidates![0]!.name, lastSeen: null };
    } else {
      const s = data(relayId);
      if (!s) return { code: 'no_data', text: reason(relayId) };
      const hits = matchName(s.players, (p) => p.name, ref);
      const pick = pickOne(hits, (p) => `${s.players.indexOf(p) + 1}. ${p.name}`);
      if ('text' in pick) return { code: hits.length === 0 ? 'not_found' : 'ambiguous', text: pick.text };
      target = { id: pick.one.id, name: pick.one.name, lastSeen: null };
    }
    const { groupKey, groupName } = groupFor(scope, group);
    const player = { id: target.id, name: target.name, group: groupName };
    if (entries(scope).some((r) => r.bmPlayerId === target.id && r.groupKey === groupKey)) {
      return { code: 'already', text: `schon getrackt: ${target.name} (${groupName})`, player };
    }
    const added = db
      .insert(bmTracked)
      .values({
        bmPlayerId: target.id,
        groupKey,
        groupName,
        name: target.name,
        lastSeen: target.lastSeen,
        ownerId: scope.owner,
        relayId: scope.relayId,
        origin: scope.origin,
        createdAt: now(),
      })
      .onConflictDoNothing()
      .run();
    if (added.changes === 0) return { code: 'already', text: `schon getrackt: ${target.name} (${groupName})`, player };
    return { code: 'tracked', text: `getrackt: ${target.name} (Gruppe ${groupName})`, player };
  }

  /** Holt die Online-Liste des Rust-Servers, wenn der letzte Abruf älter als 1 min ist (RCP-0053) */
  async function refresh(relayId: string): Promise<void> {
    const mapping = mappingOf(relayId);
    if (!bm || !mapping) return;
    const t = now();
    if (t < pausedUntil || (broken.get(mapping.bmId) ?? 0) > t) return;
    const s = snaps.get(mapping.bmId);
    if (s && t - s.at < BM_POLL_MS) return;
    if (t - (attempted.get(mapping.bmId) ?? -Infinity) < BM_POLL_MS) return;
    await serialized(() => fetchServer(mapping.bmId));
  }

  function untrackRows(scope: BmScope | undefined, playerId: string): BmTrackOutcome {
    if (!bm) return { code: 'off', text: NOT_CONFIGURED };
    const all = entries(scope)
      .filter((r) => r.bmPlayerId === playerId)
      .flatMap((r) => r.rows);
    if (all.length === 0) return { code: 'not_found', text: 'nicht gefunden' };
    const { ids, skipped } = splitWritable(scope, all);
    if (ids.length === 0) return staleTeam(skipped!);
    const removed =
      ids.length === 0
        ? []
        : db
            .delete(bmTracked)
            .where(inArray(bmTracked.id, ids))
            .returning()
            .all()
            .sort((a, b) => a.id - b.id);
    if (removed.length === 0) return { code: 'not_found', text: 'nicht gefunden' };
    const name = removed[0]!.name;
    return {
      code: 'untracked',
      text: `nicht mehr getrackt: ${name}${skippedNote(skipped)}`,
      player: { id: playerId, name },
      ...(skipped && { skipped }),
    };
  }

  function regroupRows(scope: BmScope | undefined, playerId: string, group: string): BmTrackOutcome {
    if (!bm) return { code: 'off', text: NOT_CONFIGURED };
    const all = entries(scope)
      .filter((r) => r.bmPlayerId === playerId)
      .flatMap((r) => r.rows);
    if (all.length === 0 || !scope) return { code: 'not_found', text: 'nicht gefunden' };
    const split = splitWritable(scope, all);
    if (split.ids.length === 0) return staleTeam(split.skipped!);
    const skipped = split.skipped;
    const ids = new Set(split.ids);
    const own = db
      .select()
      .from(bmTracked)
      .where(eq(bmTracked.bmPlayerId, playerId))
      .orderBy(asc(bmTracked.id))
      .all()
      .filter((r) => ids.has(r.id));
    if (own.length === 0 || !scope) return { code: 'not_found', text: 'nicht gefunden' };
    const { groupKey, groupName } = groupFor(scope, group);
    // die Zeile in der Zielgruppe (sonst die älteste) bleibt, damit die Reihenfolge möglichst erhalten bleibt
    const keep = own.find((r) => r.groupKey === groupKey) ?? own[0]!;
    db.transaction((tx) => {
      for (const r of own) if (r.id !== keep.id) tx.delete(bmTracked).where(eq(bmTracked.id, r.id)).run();
      tx.update(bmTracked).set({ groupKey, groupName }).where(eq(bmTracked.id, keep.id)).run();
    });
    return {
      code: 'regrouped',
      text: `Gruppe von ${keep.name}: ${groupName}${skippedNote(skipped)}`,
      player: { id: playerId, name: keep.name, group: groupName },
      ...(skipped && { skipped }),
    };
  }

  function stateOf(view: View): BmTrackedState {
    const s = view.relayId === undefined ? undefined : data(view.relayId);
    const online = new Map(s?.players.map((p) => [p.id, p]));
    const rows = entries(view.scope);
    const since = new Map<string, number>();
    for (const r of rows) since.set(r.bmPlayerId, Math.min(since.get(r.bmPlayerId) ?? Infinity, r.createdAt));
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
            owners: r.owners,
            origin: r.origin,
            trackedSince: since.get(r.bmPlayerId)!,
          };
        }),
      };
    });
    return {
      at: s?.at ?? null,
      stale: s !== undefined && now() - s.at > STALE_MS,
      reason: !bm ? NOT_CONFIGURED : s ? (problem ? problemText(problem) : null) : reason(view.relayId),
      groups,
    };
  }

  function scoped(scope: BmScope): BmScoped {
    const view: View = { scope, relayId: scope.relayId };
    return {
      state: () => stateOf(view),
      track: (ref, group) =>
        bm ? trackTarget(view, ref, group, true, true) : Promise.resolve({ code: 'off', text: NOT_CONFIGURED }),
      untrack: (playerId) => untrackRows(scope, playerId),
      regroup: (playerId, group) => regroupRows(scope, playerId, group),
      renameGroup(key, name) {
        if (!bm) return { code: 'off', text: NOT_CONFIGURED };
        const rows = entries(scope).filter((r) => r.groupKey === key);
        if (rows.length === 0) return { code: 'not_found', text: 'Gruppe nicht gefunden' };
        const wanted = safe(name, 32);
        if (!wanted) return { code: 'not_found', text: 'Name fehlt' };
        const target = wanted.toLowerCase();
        const groupName = target === key ? wanted : groupFor(scope, wanted).groupName;
        const { ids, skipped } = splitWritable(
          scope,
          rows.flatMap((r) => r.rows),
        );
        if (ids.length === 0) return staleTeam(skipped!);
        db.transaction((tx) => {
          for (const r of tx.select().from(bmTracked).where(inArray(bmTracked.id, ids)).all()) {
            const clash = tx
              .select()
              .from(bmTracked)
              .where(
                and(
                  eq(bmTracked.ownerId, r.ownerId),
                  eq(bmTracked.relayId, r.relayId),
                  eq(bmTracked.bmPlayerId, r.bmPlayerId),
                  eq(bmTracked.groupKey, target),
                  ne(bmTracked.id, r.id),
                ),
              )
              .get();
            if (clash) tx.delete(bmTracked).where(eq(bmTracked.id, r.id)).run();
            else tx.update(bmTracked).set({ groupKey: target, groupName }).where(eq(bmTracked.id, r.id)).run();
          }
          // gleiche Schreibweise in der ganzen Zielgruppe der Sicht (soweit änderbar)
          const visible = splitWritable(
            scope,
            entries(scope)
              .filter((r) => r.groupKey === target)
              .flatMap((r) => r.rows),
          ).ids;
          if (visible.length > 0) tx.update(bmTracked).set({ groupName }).where(inArray(bmTracked.id, visible)).run();
        });
        const players = new Set(rows.map((r) => r.bmPlayerId)).size;
        return {
          code: 'renamed',
          text: `Gruppe ${rows[0]!.groupName} heißt jetzt ${groupName}${skippedNote(skipped)}`,
          group: { key: target, name: groupName, players },
          ...(skipped && { skipped }),
        };
      },
      removeGroup(key) {
        if (!bm) return { code: 'off', text: NOT_CONFIGURED };
        const rows = entries(scope).filter((r) => r.groupKey === key);
        if (rows.length === 0) return { code: 'not_found', text: 'Gruppe nicht gefunden' };
        const { ids, skipped } = splitWritable(
          scope,
          rows.flatMap((r) => r.rows),
        );
        if (ids.length === 0) return staleTeam(skipped!);
        const gone = db.delete(bmTracked).where(inArray(bmTracked.id, ids)).returning().all();
        const players = new Set(gone.map((r) => r.bmPlayerId)).size;
        return {
          code: 'removed',
          text: `Gruppe ${rows[0]!.groupName} entfernt (${players} Spieler)${skippedNote(skipped)}`,
          group: { key, name: rows[0]!.groupName, players },
          ...(skipped && { skipped }),
        };
      },
      async candidates(name) {
        if (!bm) return { code: 'off', text: NOT_CONFIGURED };
        const mapping = mappingOf(scope.relayId);
        if (!mapping) return { code: 'no_mapping', text: 'kein Battlemetrics-Server zugeordnet' };
        await refresh(scope.relayId);
        const found = await findCandidates(data(scope.relayId), mapping.bmId, name);
        // ein einziger Online-Treffer ist hier ebenfalls nur ein Kandidat
        return found.code === 'tracked' ? { ...found, code: 'ambiguous', text: '1 Kandidat gefunden' } : found;
      },
    };
  }

  const servers: BmServers = {
    mapping(relayId) {
      const m = mappingOf(relayId);
      return m ? { bmId: m.bmId, name: m.name } : undefined;
    },
    async autoMap(relayId, serverName) {
      if (!bm || !serverName) return servers.mapping(relayId);
      if (!mappingOf(relayId)) await searchMapping(relayId, serverName).catch((e: unknown) => void fail(e));
      return servers.mapping(relayId);
    },
    async search(q) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      if (limited()) return { code: 'limited', text: LIMITED_TEXT };
      try {
        const found = await bm.searchServers(q);
        return {
          servers: found
            .filter((s) => /^\d{1,12}$/.test(s.id))
            .slice(0, BM_CANDIDATES_MAX)
            .map((s) => ({ id: s.id, name: safe(s.name, 100), players: s.players, maxPlayers: s.maxPlayers })),
        };
      } catch (e) {
        if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND') return { servers: [] };
        const why = fail(e);
        return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${problemText(why)}` };
      }
    },
    async setMapping(relayId, ref) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      const id = parseBmServerRef(ref);
      if (!id) return { code: 'bad_request', text: 'keine BM-Server-ID oder Adresse' };
      if (limited()) return { code: 'limited', text: LIMITED_TEXT };
      let found;
      try {
        found = await bm.server(id);
      } catch (e) {
        if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND')
          return { code: 'not_found', text: 'Server nicht gefunden' };
        const why = fail(e);
        return { code: why === 'RATE_LIMITED' ? 'limited' : 'bm_error', text: `Battlemetrics: ${problemText(why)}` };
      }
      const name = safe(found.server.name, 100);
      db.insert(bmServers)
        .values({ relayId, bmId: id, name })
        .onConflictDoUpdate({ target: bmServers.relayId, set: { bmId: id, name } })
        .run();
      broken.delete(id);
      return { code: 'mapped', bmId: id, name };
    },
    async online(relayId) {
      await refresh(relayId);
      return servers.last(relayId);
    },
    last(relayId) {
      const s = data(relayId);
      if (!s) return undefined;
      return {
        bmId: s.bmId,
        serverName: s.serverName,
        at: s.at,
        players: s.players.map((p) => ({ id: p.id, name: p.name, since: p.since, known: p.known })),
      };
    },
    async fetch(relayId) {
      const mapping = mappingOf(relayId);
      if (!bm || !mapping) return undefined;
      const t = now();
      if (t < pausedUntil || (broken.get(mapping.bmId) ?? 0) > t) return undefined;
      await serialized(() => fetchServer(mapping.bmId));
      const s = snaps.get(mapping.bmId);
      return s && s.at >= t ? servers.last(relayId) : undefined;
    },
    owners: (relayId) =>
      db
        .selectDistinct({ ownerId: bmTracked.ownerId })
        .from(bmTracked)
        .where(eq(bmTracked.relayId, relayId))
        .all()
        .map((r) => r.ownerId),
    reason: (relayId) => (bm ? reason(relayId) : NOT_CONFIGURED),
    observed,
  };

  return {
    poll,
    tick: () => serialized(doTick),
    settled: () => queue,
    scoped,
    servers,

    mapping() {
      const server = active();
      const m = server && mappingOf(server.relayId);
      return m ? { bmId: m.bmId, name: m.name } : undefined;
    },

    trackedState: () => stateOf(mainView()),

    address(relayId) {
      const s = data();
      if (!s || s.relayId !== relayId || !s.ip || !s.queryPort) return undefined;
      return { ip: s.ip, queryPort: s.queryPort };
    },

    statusLine() {
      if (!bm) return 'Battlemetrics: nicht eingerichtet';
      const s = data();
      if (!s) return `Battlemetrics: ${reason()}`;
      if (problem) return `Battlemetrics: ${problemText(problem)} (letzter Stand vor ${formatDuration(now() - s.at)})`;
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
        return `Battlemetrics: ${problemText(fail(e))}`;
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
      const view = mainView();
      const groups = new Map<string, Set<string>>();
      for (const r of entries(view.scope)) {
        groups.set(r.bmPlayerId, (groups.get(r.bmPlayerId) ?? new Set()).add(r.groupName));
      }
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
      return (await trackTarget(mainView(), ref, group, false)).text;
    },

    async trackRef(ref, group) {
      if (!bm) return { code: 'off', text: NOT_CONFIGURED };
      return trackTarget(mainView(), ref, group, true);
    },

    untrackId: (playerId) => untrackRows(mainScope(), playerId),

    regroup: (playerId, group) => regroupRows(mainScope(), playerId, group),

    untrack(args) {
      if (!bm) return NOT_CONFIGURED;
      const scope = mainScope();
      const text = args.trim();
      const words = text.split(/\s+/);
      if (words.length >= 2 && words[words.length - 1]!.toLowerCase() === 'alle') {
        const name = unquote(words.slice(0, -1).join(' '));
        if (name === undefined) return UNTRACK_USAGE;
        const key = safe(name, 32).toLowerCase();
        const ids = entries(scope)
          .filter((r) => r.groupKey === key)
          .flatMap((r) => r.rows);
        const removed =
          ids.length === 0 ? [] : db.delete(bmTracked).where(inArray(bmTracked.id, ids)).returning().all();
        if (removed.length === 0) return 'nicht gefunden';
        return `Gruppe ${removed[0]!.groupName} entfernt (${removed.length} Spieler)`;
      }
      const { ref, rest } = splitRef(text);
      const group = unquote(rest);
      if (!ref || group === undefined) return UNTRACK_USAGE;
      const groupKey = safe(group, 32).toLowerCase();
      const rows = entries(scope);
      const number = /^\d+$/.test(ref) ? Number(ref) : 0;
      let hits: Entry[];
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
      const inScope = (r: Entry) => r.bmPlayerId === player && (!groupKey || r.groupKey === groupKey);
      const selected = rows.filter(inScope);
      if (selected.length === 0) return 'nicht gefunden';
      db.delete(bmTracked)
        .where(
          inArray(
            bmTracked.id,
            selected.flatMap((r) => r.rows),
          ),
        )
        .run();
      return `nicht mehr getrackt: ${selected[0]!.name}${groupKey ? ` (${selected[0]!.groupName})` : ''}`;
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
      const rows = entries(mainScope());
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
