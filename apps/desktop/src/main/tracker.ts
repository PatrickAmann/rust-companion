// Spieler und Tracker der App (RCP-0041): das Battlemetrics-Modul des Kerns (`createBm`) ohne Chat, dazu Token,
// Gruppen und der Verlauf getrackter Spieler aus den eigenen Abrufen. Nur öffentliche Daten der offiziellen API mit
// dem Token des Nutzers; nichts davon wird mit Rust+-Daten (Positionen, Karte, Kameras) verknüpft.
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import { parseBmPlayerRef, parseBmServerRef } from '@rust-companion/core/battlemetrics/api.js';
import { BattlemetricsError, type Battlemetrics } from '@rust-companion/core/battlemetrics/ports.js';
import { createBm, NO_MAPPING, type BmModule, type BmSnapshot } from '@rust-companion/core/bm.js';
import { createBmHistory, GAP_MS, KEEP_DAYS, PLAUSIBLE_MS } from '@rust-companion/core/bmhistory.js';
import type { ChatPort } from '@rust-companion/core/chat.js';
import type { Db } from '@rust-companion/core/db/index.js';
import { bmObserved, bmServers, bmTracked, rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { neutral, printable } from '@rust-companion/core/rustplus/ports.js';
import type {
  ActionResult,
  BmSearchResult,
  TrackerAddResult,
  TrackerCandidate,
  TrackerGroup,
  TrackerHistory,
  TrackerState,
  TrackerWeek,
} from '../shared/api.js';
import { scrubWal, secureDelete, type Store } from './settings.js';
import type { SteamKeyLookup } from './steamkey.js';
import type { SteamNames } from './steamname.js';
import { BM_ID_RE, classifyInput, NAME_MAX, parseVanity, STEAM_ID_RE } from './trackerinput.js';

/** Takt des Abrufs wie im Bot (`server(id)` je Minute) */
export const POLL_MS = 60_000;
/** Nach einem Serverwechsel darf der nächste Abruf früher kommen, aber nicht öfter als so */
export const SWITCH_MIN_MS = 10_000;
/** Ab diesem Alter gilt der Stand als „Letzter Stand“ (wie im Kern) */
export const STALE_MS = 5 * 60_000;
// Aufzeichnung und Aufbewahrung des Verlaufs liegen seit RCP-0051 im Kern (`bmhistory.ts`), gemeinsam mit dem Bot
export { GAP_MS, KEEP_DAYS, PLAUSIBLE_MS };
/** Höchstzahl getrackter Spieler und Einträge (ein Spieler kann in mehreren Gruppen stehen) */
export const MAX_PLAYERS = 50;
export const MAX_ROWS = 100;
export const GROUP_MAX = 32;
export const HISTORY_WEEKS = 8;
/** Seite, auf der Battlemetrics die eigenen Tokens verwaltet; die App öffnet nur diese feste Adresse */
export const BM_TOKEN_URL = 'https://www.battlemetrics.com/developers';
const TOKEN_KEY = 'desktopBmToken';
/** Druckbare ASCII-Zeichen ohne Leerzeichen: so kann der Token nichts in die Kopfzeile der Anfrage schmuggeln */
const TOKEN_RE = /^[\x21-\x7e]{20,4000}$/;
/** Mindestabstand zwischen zwei gleichen Anfragen auf Nutzeraktion (Suche, Zuordnen, Tracken per ID) */
export const USER_MIN_MS = 2_000;
/** Vom Nutzer eingegebene SteamIDs getrackter Spieler (RCP-0046): `{ <BM-Spieler-ID>: <SteamID64> }` */
const STEAM_KEY = 'desktopTrackerSteamIds';
/** Höchstzahl der Kandidaten einer Suche und der Treffer eines Abgleichs, deren Namen die App nachfragt */
export const CANDIDATES_MAX = 20;
export const MATCH_MAX = 5;
/** So lange lässt sich aus der letzten Kandidatenliste tracken */
export const LOOKUP_KEEP_MS = 15 * 60_000;
/** Nach so vielen leeren Abgleichen in Folge (ohne je einen Treffer) gilt: mit diesem Token nicht möglich */
export const MATCH_EMPTY_MAX = 3;
const DEFAULT_GROUP = 'Allgemein';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIMITED = 'Battlemetrics: Limit erreicht. Bitte später erneut versuchen.';
const WAIT = 'Bitte einen Augenblick warten.';
const OFF = 'Kein Battlemetrics-Token hinterlegt.';
/** RCP-0051: mit Companion-Server braucht nur die Suche per SteamID den eigenen Token */
const REMOTE_NO_TOKEN =
  'Eine SteamID löst die App mit deinem eigenen Battlemetrics-Token auf (Einstellungen → Battlemetrics); die SteamID geht nie an den Companion-Server. Ohne Token gib den Namen im Spiel oder die Battlemetrics-ID ein: die prüft der Server.';

type Interval = { online: boolean; start: number; end: number };
/** Minuten, die die Ortszeit vor UTC liegt (MEZ: 60) */
export type Offset = (ms: number) => number;
const systemOffset: Offset = (ms) => -new Date(ms).getTimezoneOffset();

/** Montag 00:00 Ortszeit der Woche, in der `at` liegt (ms seit Epoche) */
export function weekStart(at: number, offset: Offset = systemOffset): number {
  const day = Math.floor((at + offset(at) * 60_000) / DAY);
  const monday = (day - ((day + 3) % 7)) * DAY;
  // der Abstand zu UTC am Montag kann ein anderer sein als jetzt (Sommerzeit)
  return monday - offset(monday - offset(at) * 60_000) * 60_000;
}

/**
 * Spielzeit je Woche und Raster Wochentag × Uhrzeit aus beobachteten Abschnitten, in Ortszeit. Ein Abschnitt wird
 * an jeder vollen Stunde der Ortszeit geteilt (Mitternacht, Wochengrenze, Zeitumstellung fallen auf volle Stunden).
 */
export function aggregate(
  rows: Interval[],
  now: number,
  offset: Offset = systemOffset,
  weeks = HISTORY_WEEKS,
): Pick<TrackerHistory, 'since' | 'observedMs' | 'onlineMs' | 'weeks' | 'online' | 'observed'> {
  const local = (ms: number) => ms + offset(ms) * 60_000;
  const today = Math.floor(local(now) / DAY);
  const firstDay = today - ((today + 3) % 7) - (weeks - 1) * 7;
  const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
  const list: TrackerWeek[] = Array.from({ length: weeks }, (_, i) => ({
    start: iso(firstDay + i * 7),
    onlineMs: 0,
    observedMs: 0,
  }));
  const grid = () => Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const online = grid();
  const observed = grid();
  let since: number | null = null;
  let observedMs = 0;
  let onlineMs = 0;
  // einen Tag vor dem Fenster beginnen: der Abstand zu UTC ist nie größer
  const from = (firstDay - 1) * DAY;
  for (const row of rows) {
    const end = Math.min(row.end, now);
    if (end <= row.start) continue;
    since = since === null ? row.start : Math.min(since, row.start);
    observedMs += end - row.start;
    if (row.online) onlineMs += end - row.start;
    let t = Math.max(row.start, from);
    while (t < end) {
      const l = local(t);
      const next = Math.min(end, t + HOUR - (((l % HOUR) + HOUR) % HOUR));
      const day = Math.floor(l / DAY);
      const week = Math.floor((day - firstDay) / 7);
      if (week >= 0 && week < weeks) {
        const weekday = (((day + 3) % 7) + 7) % 7;
        const hour = Math.floor((l - day * DAY) / HOUR);
        const span = next - t;
        list[week]!.observedMs += span;
        observed[weekday]![hour]! += span;
        if (row.online) {
          list[week]!.onlineMs += span;
          online[weekday]![hour]! += span;
        }
      }
      t = next;
    }
  }
  return { since, observedMs, onlineMs, weeks: list, online, observed };
}

const span = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 60)} h`;
};
const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export interface TrackerEvent {
  relayId: string;
  type: 'login' | 'logout' | 'rename';
  text: string;
}

/**
 * Companion-Server (RCP-0051): ist einer hinterlegt, gilt seine Trackerliste. Die App fragt Battlemetrics dann nicht
 * mehr im Takt; „Spieler hinzufügen“ schickt BM-ID und Namen an den Server und löst nur eine SteamID selbst auf (mit
 * dem eigenen Token), die nie die App verlässt: an den Server geht dann die BM-ID.
 */
export interface TrackerRemote {
  /** Ist ein Server hinterlegt? */
  on(): boolean;
  /** Battlemetrics-Server, den der Server seinem aktiven Server zugeordnet hat; `null`: keiner oder unbekannt */
  bmId(): string | null;
  /** Trackt am Server; `ref`: BM-Spieler-ID oder Name */
  track(ref: string, group: string): Promise<ActionResult>;
}

export interface DesktopTracker {
  state(): TrackerState;
  /** Ist ein Token hinterlegt (das Modul eingerichtet)? Ohne Anfrage und ohne den Stand zu bauen */
  hasToken(): boolean;
  /** Verlauf eines getrackten Spielers auf dem zugeordneten Battlemetrics-Server */
  history(playerId: string): TrackerHistory | null;
  /** Prüft den Token mit einer Anfrage und hinterlegt ihn; der Token steht nie in der Antwort */
  setToken(token: string): Promise<ActionResult>;
  removeToken(): ActionResult;
  /** Sucht Battlemetrics-Server nach Namen (eine Anfrage je Aufruf) */
  search(query: string): Promise<BmSearchResult>;
  /** Ordnet dem aktiven Server einen Battlemetrics-Server zu (ID oder Adresse von battlemetrics.com) */
  assign(ref: string): Promise<ActionResult>;
  /** Trackt einen Spieler (BM-ID oder Adresse) in einer Gruppe; leerer Name: „Allgemein“ */
  track(ref: string, group: string): Promise<ActionResult>;
  /**
   * „Spieler hinzufügen“ (RCP-0046): SteamID64, Steam-Profiladresse, BM-ID, BM-Adresse oder Name. Eindeutig (BM-ID,
   * genau ein Treffer des Abgleichs per SteamID): getrackt; sonst eine Kandidatenliste zum Auswählen.
   */
  add(input: string, group: string): Promise<TrackerAddResult>;
  /** Trackt einen Spieler aus der zuletzt gelieferten Kandidatenliste (BM-ID); die Angaben prüft Battlemetrics neu */
  pick(playerId: string, group: string): Promise<ActionResult>;
  /** Entfernt den Spieler aus einer Gruppe; `groupKey` `null`: aus allen */
  untrack(playerId: string, groupKey: string | null): ActionResult;
  removeGroup(groupKey: string): ActionResult;
  renameGroup(groupKey: string, name: string): ActionResult;
  /** Verschiebt den Spieler aus einer Gruppe in eine andere (legt sie bei Bedarf an) */
  move(playerId: string, groupKey: string, toGroup: string): ActionResult;
  /** Gegner-Zeilen für einen Raid-Alarm (wie im Bot); leer ohne Modul oder Zuordnung */
  alarmLines(relayId: string, at: number): string[];
  /** Fälliger Abruf (60 s; nach Serverwechsel früher); `force`: sofort (Probe-Modus) */
  tick(force?: boolean): Promise<void>;
  /** Trägt gestellte Abschnitte für einen getrackten Spieler ein (Probe-Modus) */
  feed(playerId: string, rows: Interval[]): boolean;
  stop(): void;
}

const STEAM_LIMITED =
  'Steam lässt gerade keine Abfrage des Profilnamens zu (zu viele Anfragen von diesem Anschluss). Gib stattdessen den Namen im Spiel ein; die SteamID ist dafür nicht nötig.';

/** Dasselbe, wenn die App einen eigenen Steam-API-Schlüssel kennt, aber keiner hinterlegt ist (RCP-0047) */
const STEAM_LIMITED_NO_KEY =
  'Steam lässt gerade keine Abfrage des Profilnamens zu (zu viele Anfragen von diesem Anschluss). Mit einem eigenen Steam-API-Schlüssel (Einstellungen → Steam) geht es trotzdem. Oder gib den Namen im Spiel ein; die SteamID ist dafür nicht nötig.';
const STEAM_KEY_REJECTED =
  'Steam lehnt den hinterlegten API-Schlüssel ab. Bitte den Schlüssel in den Einstellungen prüfen oder ersetzen; solange gib den Namen im Spiel ein.';
const STEAM_KEY_LIMITED =
  'Steam begrenzt gerade die Anfragen mit deinem API-Schlüssel (HTTP 429). Bitte später erneut versuchen oder den Namen im Spiel eingeben.';
const STEAM_DOWN =
  'Steam ist nicht erreichbar; der Profilname ließ sich nicht lesen. Später erneut versuchen oder nach dem Namen im Spiel suchen.';
const VANITY_NO_KEY =
  'Steam-Adressen mit eigenem Namen (…/id/<Name>) löst die App nur mit einem eigenen Steam-API-Schlüssel auf (Einstellungen → Steam). Ohne Schlüssel bitte die 17-stellige SteamID64 eingeben; sie steht in der Adresse …/profiles/<ID> und in den Steam-Kontodetails.';
const VANITY_BAD =
  'Das ist keine Steam-Adresse der Form …/id/<Name>: Der Name hat 2 bis 32 Zeichen aus Buchstaben, Ziffern, „_“ und „-“.';

export function createTracker(opts: {
  db: Db;
  store: Store;
  active: () => { relayId: string; name: string } | undefined;
  now: () => number;
  log: Log;
  /** Zugang zur API mit diesem Token; ohne Angabe gibt es das Modul nicht (Tests ohne Netz) */
  api?: (token: string) => Battlemetrics;
  /** Öffentlicher Steam-Profilname zu einer SteamID (Ausweichweg der Suche per SteamID); ohne Angabe gibt es ihn nicht */
  steam?: SteamNames;
  /**
   * Eigener Steam-API-Schlüssel des Nutzers (RCP-0047): ist einer hinterlegt, kommt der Profilname von der Steam Web
   * API (und nie von der Community-Seite), und Adressen …/id/<Name> lassen sich auflösen. Ohne Angabe: wie RCP-0046.
   */
  steamKey?: SteamKeyLookup;
  /** Companion-Server (RCP-0051); ohne Angabe oder ohne hinterlegten Server wie bisher */
  remote?: TrackerRemote;
  /** Login, Logout, Namenswechsel eines getrackten Spielers */
  onEvent: (e: TrackerEvent) => void;
  onChange: () => void;
  offset?: Offset;
}): DesktopTracker {
  const { db, store, active, now, log, onChange } = opts;
  /** Der Companion-Server, wenn einer hinterlegt ist (RCP-0051) */
  const remoteOn = (): TrackerRemote | undefined => (opts.remote?.on() ? opts.remote : undefined);
  const offset = opts.offset ?? systemOffset;
  let module: BmModule | undefined;
  let port: Battlemetrics | undefined;
  /** Letzter Abruf mit Spieler-IDs (der Kern gibt in `onlineList` nur Namen heraus) */
  let snapshot: BmSnapshot | undefined;
  let stopped = false;
  let busy = false;
  let lastPoll = -Infinity;
  let lastRelay: string | undefined;
  let lastSearch = -Infinity;
  /** Steam hat mit HTTP 429 geantwortet: bis dahin keine Anfrage nach einem Profilnamen */
  let steamPausedUntil = -Infinity;
  let lastAssign = -Infinity;
  let lastTrack = -Infinity;
  let lastLookup = -Infinity;
  let looking = false;
  /**
   * Abgleich per SteamID (`players/match`) mit dem hinterlegten Token: `no` nach einer Ablehnung oder nach
   * `MATCH_EMPTY_MAX` leeren Antworten ohne je einen Treffer; gilt bis zum Token-Wechsel oder Neustart.
   */
  let matchAccess: 'unknown' | 'yes' | 'no' = 'unknown';
  let emptyMatches = 0;
  /** Letzte Kandidatenliste: nur daraus lässt sich über `pick` tracken */
  let lookup: { ids: Set<string>; steamId: string | null; at: number; generation: number } | undefined;
  /** Pause nach „Limit erreicht“, gleich bei welcher Anfrage (Abruf, Suche, Token-Prüfung): solange fragt die App nichts */
  let pausedUntil = 0;
  /** Der letzte Abruf kam nach einer Lücke über `GAP_MS` (Ruhezustand, Ausfall): seine Meldungen entfallen */
  let muted = false;
  /** Zählt Änderungen an `bm_observed`; die Wochenwerte der Ansicht werden nur danach neu gerechnet */
  let version = 0;
  let weekCache: { key: string; lastLogin: Map<string, number>; weekMs: Map<string, number> } | undefined;
  /** Aufzeichnung, Aufbewahrung und glaubwürdige Zeit (Kern, RCP-0051) */
  const history = createBmHistory({ db, now });
  // gelöschte und überschriebene Werte (der Token) nullt SQLite (`secure_delete`): die App setzt es einmal beim
  // Öffnen der Datenbank (RCP-0045), hier noch einmal, falls das Modul allein läuft (Tests)
  secureDelete(db, log);
  /** Leert das WAL: dort stünden sonst ältere Fassungen der Seite mit dem Token */
  const scrub = () => scrubWal(db, log, 'bm');
  /** Zugang zur API, der sich bei jeder Anfrage (auch denen des Kerns) die Pause nach „Limit erreicht“ merkt */
  function guarded(inner: Battlemetrics): Battlemetrics {
    const watch =
      <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        try {
          return await call(...args);
        } catch (e) {
          if (e instanceof BattlemetricsError && e.code === 'RATE_LIMITED') {
            pausedUntil = Math.max(pausedUntil, now() + (e.retryAfterMs ?? POLL_MS));
          }
          throw e;
        }
      };
    const match = inner.matchSteamId?.bind(inner);
    const players = inner.searchPlayers?.bind(inner);
    return {
      searchServers: watch((name) => inner.searchServers(name)),
      server: watch((id) => inner.server(id)),
      player: watch((id, serverId) => inner.player(id, serverId)),
      ...(match ? { matchSteamId: watch(match) } : {}),
      ...(players ? { searchPlayers: watch(players) } : {}),
    };
  }

  const token = (): string => {
    const raw = store.read<unknown>(TOKEN_KEY, '');
    return typeof raw === 'string' && TOKEN_RE.test(raw) ? raw : '';
  };
  const mappingOf = (relayId: string) => db.select().from(bmServers).where(eq(bmServers.relayId, relayId)).get();
  const rows = () => db.select().from(bmTracked).orderBy(asc(bmTracked.id)).all();
  const cleanGroup = (raw: string): string | null => {
    const text = printable(raw, 200);
    return text.length > GROUP_MAX || text.includes('"') ? null : text;
  };
  /** Gruppenname, wie ihn der Kern ablegt */
  const groupName = (text: string) => neutral(text, GROUP_MAX) || DEFAULT_GROUP;

  /** Zählt die Module: ein Abruf, der noch läuft, während der Token ersetzt oder entfernt wird, bleibt ohne Wirkung */
  let generation = 0;

  /** Meldungen des Kerns (dort an den Kanal `events`) gehen ins Protokoll der App */
  const chatFor = (mine: number) =>
    ({
      send: async (_channel: number, text: string) => {
        const relayId = snapshot?.relayId;
        if (stopped || mine !== generation || muted || !relayId) return 0;
        const type = text.startsWith('Login:') ? 'login' : text.startsWith('Logout:') ? 'logout' : 'rename';
        opts.onEvent({ relayId, type, text });
        return 0;
      },
    }) as unknown as ChatPort;

  /** Schreibt den Stand der getrackten Spieler als Abschnitte fort */
  function record(s: BmSnapshot): void {
    history.record(s);
    version++;
  }

  function build(secret: string): void {
    const make = opts.api;
    if (!make) return;
    port = guarded(make(secret));
    snapshot = undefined;
    muted = false;
    // neuer Token: ob er per SteamID abgleichen darf, ist wieder offen; alte Kandidaten gelten nicht mehr
    matchAccess = 'unknown';
    emptyMatches = 0;
    lookup = undefined;
    const mine = ++generation;
    module = createBm({
      db,
      bm: port,
      chat: chatFor(mine),
      active,
      isStaff: () => true,
      channelFor: () => 1,
      formatDuration: span,
      now,
      log,
      onSnapshot(s) {
        if (stopped || mine !== generation) return;
        // der Kern vergleicht mit seinem alten Stand im Speicher: nach einer langen Lücke wäre das eine Flut
        const prev = snapshot;
        muted = prev !== undefined && prev.relayId === s.relayId && prev.bmId === s.bmId && s.at - prev.at > GAP_MS;
        snapshot = s;
        try {
          record(s);
        } catch (e) {
          log('bm', `Verlauf nicht geschrieben: ${e instanceof Error ? e.name : 'Fehler'}`);
        }
      },
    });
  }

  function prune(): void {
    if (history.prune()) version++;
  }

  /** Löscht den Verlauf von Spielern, die in keiner Gruppe mehr stehen */
  function dropOrphans(): void {
    history.dropOrphans();
    version++;
    const known = steamIds();
    const left = new Set(rows().map((r) => r.bmPlayerId));
    if ([...known.keys()].some((id) => !left.has(id))) {
      store.write(STEAM_KEY, Object.fromEntries([...known].filter(([id]) => left.has(id))));
    }
  }

  /** Gemerkte SteamIDs (eigene Angabe des Nutzers) je BM-Spieler-ID; Unlesbares fällt weg */
  function steamIds(): Map<string, string> {
    const raw = store.read<unknown>(STEAM_KEY, {});
    const out = new Map<string, string>();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, value] of Object.entries(raw)) {
      if (out.size >= MAX_PLAYERS) break;
      if (BM_ID_RE.test(id) && typeof value === 'string' && STEAM_ID_RE.test(value)) out.set(id, value);
    }
    return out;
  }

  /** Merkt die eingegebene SteamID an einem getrackten Spieler */
  function remember(playerId: string, steamId: string): void {
    if (!rows().some((r) => r.bmPlayerId === playerId)) return;
    const known = steamIds();
    known.delete(playerId);
    known.set(playerId, steamId);
    store.write(STEAM_KEY, Object.fromEntries([...known].slice(-MAX_PLAYERS)));
  }

  /** Stand des Kerns für den aktiven Server; `undefined` ohne Abruf oder nach geänderter Zuordnung */
  function current(): BmSnapshot | undefined {
    const list = module?.onlineList();
    return list && snapshot && snapshot.at === list.at && snapshot.relayId === active()?.relayId ? snapshot : undefined;
  }

  function reasonText(): string | null {
    if (!module) return null;
    const text = module.listReason();
    if (text === 'noch keine Daten') return current() ? null : 'noch keine Daten';
    if (text.startsWith('zugeordneter Server unbekannt')) return 'zugeordneter Server unbekannt, bitte neu zuordnen';
    return text;
  }

  /** Kam die letzte gleiche Anfrage vor weniger als `USER_MIN_MS`? (Eine zurückgestellte Uhr sperrt nicht.) */
  const tooSoon = (last: number) => now() >= last && now() - last < USER_MIN_MS;

  /** Läuft die Pause nach „Limit erreicht“? Gilt gleich für Abruf, Token-Prüfung und jede Nutzeraktion. */
  const limited = () => now() < pausedUntil;

  /** Text für einen Fehler der API (die Pause bei „Limit erreicht“ merkt sich `guarded`) */
  function failure(e: unknown): string {
    if (!(e instanceof BattlemetricsError)) return 'Die Anfrage an Battlemetrics ist fehlgeschlagen.';
    if (e.code === 'UNAUTHORIZED') return 'Battlemetrics lehnt den Token ab.';
    if (e.code === 'RATE_LIMITED') return LIMITED;
    if (e.code === 'NOT_FOUND') return 'Battlemetrics kennt das nicht.';
    return 'Battlemetrics ist nicht erreichbar. Bitte später erneut versuchen.';
  }

  function groupsOf(mapping: { bmId: string } | undefined, s: BmSnapshot | undefined): TrackerGroup[] {
    const all = rows();
    if (all.length === 0) return [];
    const t = now();
    const here = new Map(s?.players.map((p) => [p.id, p]));
    let lastLogin = new Map<string, number>();
    let weekMs = new Map<string, number>();
    const from = weekStart(t, offset);
    // die beiden Abfragen laufen nur nach einer Änderung am Verlauf (je Abruf einmal), nicht je Aufruf der Ansicht
    const key = mapping ? `${mapping.bmId}:${from}:${version}` : '';
    if (mapping && weekCache?.key === key) ({ lastLogin, weekMs } = weekCache);
    else if (mapping) {
      const logins = db
        .select({ id: bmObserved.bmPlayerId, at: sql<number>`max(${bmObserved.start})` })
        .from(bmObserved)
        .where(and(eq(bmObserved.bmId, mapping.bmId), eq(bmObserved.online, true), lte(bmObserved.start, t)))
        .groupBy(bmObserved.bmPlayerId)
        .all();
      for (const l of logins) lastLogin.set(l.id, l.at);
      const week = db
        .select()
        .from(bmObserved)
        .where(and(eq(bmObserved.bmId, mapping.bmId), eq(bmObserved.online, true), gt(bmObserved.end, from)))
        .all();
      for (const w of week) {
        const ms = Math.min(w.end, t) - Math.max(w.start, from);
        if (ms > 0) weekMs.set(w.bmPlayerId, (weekMs.get(w.bmPlayerId) ?? 0) + ms);
      }
      weekCache = { key, lastLogin, weekMs };
    }
    const steam = steamIds();
    const keys = [...new Set(all.map((r) => r.groupKey))];
    return keys.map((key) => {
      const members = all.filter((r) => r.groupKey === key);
      return {
        key,
        name: members[0]!.groupName,
        members: members.map((r) => {
          const p = here.get(r.bmPlayerId);
          return {
            id: r.bmPlayerId,
            name: p?.name ?? r.name,
            online: p !== undefined,
            since: p ? p.since : null,
            known: p?.known ?? false,
            lastSeen: r.lastSeen,
            lastLogin: lastLogin.get(r.bmPlayerId) ?? null,
            weekMs: weekMs.get(r.bmPlayerId) ?? 0,
            steamId: steam.get(r.bmPlayerId) ?? null,
          };
        }),
      };
    });
  }

  async function tick(force = false): Promise<void> {
    const server = active();
    // mit Companion-Server ruhen die eigenen Abrufe (RCP-0051); Liste und Verlauf der App bleiben unangetastet
    if (stopped || !module || !server || remoteOn()) return;
    const t = now();
    history.plausible(t);
    // Pause nach „Limit erreicht“, auch wenn eine Suche oder die Token-Prüfung sie ausgelöst hat
    if (t < pausedUntil) return;
    const wait = server.relayId !== lastRelay ? SWITCH_MIN_MS : POLL_MS;
    // `t < lastPoll`: die Uhr wurde zurückgestellt; dann nicht bis zur alten Zeit warten
    if (!force && t >= lastPoll && t - lastPoll < wait) return;
    lastPoll = t;
    lastRelay = server.relayId;
    try {
      await module.poll();
    } catch (e) {
      log('bm', `Abruf fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
    }
    if (stopped) return;
    prune();
    onChange();
  }

  const done = (text?: string): ActionResult => {
    onChange();
    return text === undefined ? { ok: true } : { ok: true, text };
  };
  const bad = (text: string): { ok: false; text: string } => ({ ok: false, text });

  const GROUP_TEXT = `Gruppenname: höchstens ${GROUP_MAX} Zeichen, ohne Anführungszeichen.`;
  const CHANGED = 'Der Token wurde inzwischen geändert. Bitte erneut suchen.';
  const NO_SEARCH =
    'Battlemetrics hat die Suche abgelehnt. Suche mit einem anderen Namen oder trage die Battlemetrics-ID ein.';

  /**
   * Trackt den Spieler mit dieser BM-ID (oder Adresse). Name und Stand kommen immer von Battlemetrics (Online-Liste
   * des letzten Abrufs oder eine Anfrage `player(id)`), nie aus der Oberfläche. `spaced`: Mindestabstand beachten.
   */
  async function trackRef(ref: string, rawGroup: string, spaced: boolean): Promise<ActionResult> {
    if (!module) return bad(OFF);
    const id = parseBmPlayerRef(ref);
    if (!id || id.length > 12) return bad('Das ist keine Battlemetrics-Spieler-ID und keine Adresse …/players/<ID>.');
    const group = cleanGroup(rawGroup);
    if (group === null) return bad(GROUP_TEXT);
    const all = rows();
    const players = new Set(all.map((r) => r.bmPlayerId));
    if (!players.has(id) && players.size >= MAX_PLAYERS) {
      return bad(`Höchstens ${MAX_PLAYERS} getrackte Spieler. Entferne zuerst einen.`);
    }
    if (all.length >= MAX_ROWS) return bad(`Höchstens ${MAX_ROWS} Einträge in allen Gruppen zusammen.`);
    // steht der Spieler in der Online-Liste, braucht es keine Anfrage: der Kern nimmt die Listennummer
    const index = current()?.players.findIndex((p) => p.id === id) ?? -1;
    let text: string;
    if (index >= 0) text = await module.track(`${index + 1} "${group}"`);
    else {
      if (limited()) return bad(LIMITED);
      if (spaced) {
        if (tooSoon(lastTrack)) return bad(WAIT);
        lastTrack = now();
      }
      text = await module.track(`https://www.battlemetrics.com/players/${id} "${group}"`);
    }
    if (text.startsWith('getrackt:')) return done(upper(text));
    onChange();
    if (text === 'nicht gefunden') return bad('Battlemetrics kennt diesen Spieler nicht.');
    if (text === NO_MAPPING) return bad('Dem aktiven Server ist kein Battlemetrics-Server zugeordnet.');
    return bad(upper(text));
  }

  const tracked = (r: ActionResult): TrackerAddResult =>
    r.ok ? { ok: true, tracked: true, text: r.text ?? 'Getrackt.' } : r;

  function candidate(p: {
    id: string;
    name: string;
    online: boolean | null;
    lastSeen: number | null;
  }): TrackerCandidate {
    const here = current()?.players.some((x) => x.id === p.id) ?? false;
    return {
      id: p.id,
      name: printable(p.name, NAME_MAX) || `Spieler ${p.id}`,
      online: here ? true : p.online,
      lastSeen: here ? null : p.lastSeen,
      groups: rows()
        .filter((r) => r.bmPlayerId === p.id)
        .map((r) => r.groupName),
    };
  }

  /** Namenssuche auf dem zugeordneten Server (eine Anfrage, auch Offline-Spieler) */
  async function findByName(api: Battlemetrics, name: string, bmId: string): Promise<TrackerCandidate[]> {
    if (!api.searchPlayers) return [];
    const found = await api.searchPlayers(name, bmId);
    const seen = new Set<string>();
    return found
      .filter((p) => BM_ID_RE.test(p.id) && !seen.has(p.id) && !!seen.add(p.id))
      .slice(0, CANDIDATES_MAX)
      .map(candidate);
  }

  /**
   * Direkter Abgleich der SteamID. Leere Liste: kein Treffer, oder mit diesem Token nicht möglich (dann merkt sich
   * die App das und fragt nicht erneut). Die SteamID steht in keinem Log.
   */
  async function matchSteam(
    api: Battlemetrics,
    steamId: string,
    bmId: string,
  ): Promise<{ one?: string; many: TrackerCandidate[] }> {
    const nothing = { many: [] };
    if (matchAccess === 'no' || !api.matchSteamId) return nothing;
    let ids: string[];
    try {
      ids = (await api.matchSteamId(steamId)).map((m) => m.id).filter((id) => BM_ID_RE.test(id));
    } catch (e) {
      if (!(e instanceof BattlemetricsError) || (e.code !== 'UNAUTHORIZED' && e.code !== 'NOT_FOUND')) throw e;
      matchAccess = 'no';
      log('bm', `Abgleich per SteamID mit diesem Token nicht möglich (${e.code}); weiter über den Steam-Namen`);
      return nothing;
    }
    ids = [...new Set(ids)].slice(0, MATCH_MAX);
    if (ids.length === 0) {
      if (matchAccess === 'unknown' && ++emptyMatches >= MATCH_EMPTY_MAX) {
        matchAccess = 'no';
        log('bm', 'Abgleich per SteamID liefert mit diesem Token nichts; weiter über den Steam-Namen');
      }
      return nothing;
    }
    matchAccess = 'yes';
    if (ids.length === 1) return { one: ids[0]!, many: [] };
    // mehrere Treffer: Namen und Stand je Spieler nachfragen, damit der Nutzer wählen kann
    const out: TrackerCandidate[] = [];
    for (const id of ids) {
      try {
        const status = await api.player(id, bmId);
        out.push(candidate({ id, name: status.name, online: status.online, lastSeen: status.lastSeen }));
      } catch (e) {
        if (!(e instanceof BattlemetricsError && e.code === 'NOT_FOUND')) throw e;
      }
    }
    return { many: out };
  }

  /** Legt die Kandidatenliste ab (nur daraus lässt sich über `pick` tracken) und baut die Antwort */
  function offer(
    steamId: string | null,
    via: 'steam' | 'steamName' | 'name',
    name: string,
    candidates: TrackerCandidate[],
  ): TrackerAddResult {
    lookup = { ids: new Set(candidates.map((c) => c.id)), steamId, at: now(), generation };
    let note: string;
    if (via === 'steam') note = 'Battlemetrics kennt zu dieser SteamID mehrere Spieler. Bitte den richtigen wählen.';
    else if (via === 'steamName') {
      note =
        candidates.length > 0
          ? `Battlemetrics verrät zu Spielern keine SteamID. Gefunden über den Steam-Namen „${name}“; bitte den richtigen Spieler wählen.`
          : `Battlemetrics verrät zu Spielern keine SteamID, und unter dem Steam-Namen „${name}“ ist auf diesem Server niemand zu finden. Vielleicht war der Spieler nie auf diesem Server, oder er heißt im Spiel anders als im Steam-Profil: dann suche nach dem Namen im Spiel.`;
    } else {
      note =
        candidates.length > 0
          ? `Spieler mit „${name}“ im Namen, die Battlemetrics auf diesem Server gesehen hat. Namen sind nicht eindeutig; bitte den richtigen wählen.`
          : `Kein Spieler mit „${name}“ im Namen auf diesem Server gefunden.`;
    }
    return { ok: true, tracked: false, lookup: { via, name, note, candidates, max: CANDIDATES_MAX } };
  }

  const secret = token();
  if (secret) build(secret);
  prune();

  return {
    hasToken: () => module !== undefined,
    state() {
      const server = active();
      const mapping = server && mappingOf(server.relayId);
      const s = current();
      const all = rows();
      const tracked = new Map<string, string[]>();
      for (const r of all) tracked.set(r.bmPlayerId, [...(tracked.get(r.bmPlayerId) ?? []), r.groupName]);
      return {
        available: opts.api !== undefined,
        token: module !== undefined,
        relayId: server?.relayId ?? null,
        server: server?.name ?? null,
        mapping: mapping ? { bmId: mapping.bmId, name: mapping.name } : null,
        at: s?.at ?? null,
        stale: s !== undefined && now() - s.at > STALE_MS,
        reason: reasonText(),
        online: (s?.players ?? []).map((p) => ({ ...p, groups: tracked.get(p.id) ?? [] })),
        groups: module ? groupsOf(mapping, s) : [],
        tracked: tracked.size,
        maxTracked: MAX_PLAYERS,
      };
    },

    history(playerId) {
      const row = rows().find((r) => r.bmPlayerId === playerId);
      const server = active();
      const mapping = server && mappingOf(server.relayId);
      if (!module || !row) return null;
      const list = mapping
        ? db
            .select()
            .from(bmObserved)
            .where(and(eq(bmObserved.bmPlayerId, playerId), eq(bmObserved.bmId, mapping.bmId)))
            .orderBy(asc(bmObserved.start))
            .all()
        : [];
      const name = current()?.players.find((p) => p.id === playerId)?.name ?? row.name;
      return { id: playerId, name, keepDays: KEEP_DAYS, ...aggregate(list, now(), offset) };
    },

    async setToken(raw) {
      const make = opts.api;
      if (!make) return bad('Battlemetrics steht in dieser App nicht zur Verfügung.');
      const next = raw.trim();
      if (!TOKEN_RE.test(next)) {
        return bad('Das ist kein Token: 20 bis 4000 Zeichen ohne Leerzeichen, so wie Battlemetrics ihn anzeigt.');
      }
      if (busy) return bad('Eine Prüfung läuft bereits.');
      if (limited()) return bad(LIMITED);
      busy = true;
      // entfernt oder ersetzt jemand den Token, während die Prüfung läuft, gilt ihr Ergebnis nicht mehr
      const before = generation;
      try {
        // eine Anfrage: lehnt Battlemetrics sie nicht ab, gilt der Token
        await guarded(make(next)).searchServers(active()?.name ?? 'Rust');
      } catch (e) {
        if (!(e instanceof BattlemetricsError && e.code === 'NOT_FOUND')) {
          const text = failure(e);
          log('bm', `Token nicht übernommen: ${e instanceof BattlemetricsError ? e.code : 'Fehler'}`);
          return bad(
            e instanceof BattlemetricsError && e.code === 'UNAUTHORIZED'
              ? `${text} Bitte den Token prüfen.`
              : `${text} Der Token wurde nicht gespeichert.`,
          );
        }
      } finally {
        busy = false;
      }
      if (stopped) return bad('Die App wird beendet.');
      if (generation !== before) return bad('Der Token wurde inzwischen entfernt und deshalb nicht gespeichert.');
      store.write(TOKEN_KEY, next);
      // ein ersetzter Token soll nicht im WAL stehen bleiben
      scrub();
      build(next);
      lastPoll = -Infinity;
      log('bm', 'Token hinterlegt');
      void tick(true);
      return done('Token geprüft und hinterlegt.');
    },

    removeToken() {
      // auch ohne hinterlegten Token: eine laufende Prüfung speichert danach nichts mehr
      generation++;
      if (!module && !token()) return bad(OFF);
      // die Zeile löschen (nicht nur leeren) und das WAL leeren, damit der Klartext nicht in der Datei bleibt
      db.delete(rustState).where(eq(rustState.key, TOKEN_KEY)).run();
      scrub();
      module = undefined;
      port = undefined;
      snapshot = undefined;
      lookup = undefined;
      log('bm', 'Token entfernt');
      return done('Token entfernt. Battlemetrics wird nicht mehr abgefragt.');
    },

    async search(raw) {
      if (!module || !port) return bad(OFF);
      const query = printable(raw, 100);
      if (query.length < 3) return bad('Bitte mindestens 3 Zeichen eingeben.');
      if (limited()) return bad(LIMITED);
      const t = now();
      if (tooSoon(lastSearch)) return bad(WAIT);
      lastSearch = t;
      try {
        const found = await port.searchServers(query);
        return {
          ok: true,
          servers: found
            .filter((s) => /^\d{1,12}$/.test(s.id))
            .slice(0, 10)
            .map((s) => ({ id: s.id, name: printable(s.name, 100), players: s.players, maxPlayers: s.maxPlayers })),
        };
      } catch (e) {
        if (e instanceof BattlemetricsError && e.code === 'NOT_FOUND') return { ok: true, servers: [] };
        return bad(failure(e));
      }
    },

    async assign(ref) {
      if (!module) return bad(OFF);
      if (!active()) return bad('Kein aktiver Server.');
      const id = parseBmServerRef(ref);
      if (!id || id.length > 12)
        return bad('Das ist keine Battlemetrics-Server-ID und keine Adresse …/servers/rust/<ID>.');
      if (limited()) return bad(LIMITED);
      if (tooSoon(lastAssign)) return bad(WAIT);
      lastAssign = now();
      const text = await module.bm('desktop', id);
      if (text.startsWith('zugeordnet:')) return done(upper(text));
      onChange();
      if (text.startsWith('unbekannt:')) return bad('Battlemetrics kennt diesen Server nicht.');
      return bad(upper(text));
    },

    track: (ref, rawGroup) => trackRef(ref, rawGroup, true),

    async add(raw, rawGroup) {
      const remote = remoteOn();
      if (!remote && (!module || !port)) return bad(OFF);
      const keys = opts.steamKey;
      // Adresse …/id/<Name> (RCP-0047): nur mit hinterlegtem Schlüssel, und nur ein Name erwarteter Form
      const vanity = keys ? parseVanity(raw) : null;
      if (vanity && !keys?.has()) return { ok: false, text: VANITY_NO_KEY, hint: 'steamKey' };
      if (vanity && vanity.name === null) return bad(VANITY_BAD);
      const input = vanity ? ({ kind: 'vanity', name: vanity.name! } as const) : classifyInput(raw);
      if (input.kind === 'bad') return bad(input.text);
      if (cleanGroup(rawGroup) === null) return bad(GROUP_TEXT);
      // Companion-Server (RCP-0051): BM-ID und Name prüft der Server; eine SteamID löst die App selbst auf
      if (remote && (input.kind === 'bm' || input.kind === 'name')) {
        return tracked(await remote.track(input.kind === 'bm' ? input.id : input.name, rawGroup));
      }
      if (remote && (!module || !port)) return bad(REMOTE_NO_TOKEN);
      if (!module || !port) return bad(OFF);
      if (input.kind === 'bm') return tracked(await trackRef(input.id, rawGroup, true));
      if (input.kind === 'name') {
        // Wie `!rust track <Name>` im Bot: wer gerade online ist und als Einziger genau so heißt (Groß-/Kleinschreibung
        // egal), wird ohne Umweg getrackt. Getrackt wird die Battlemetrics-ID, Namenswechsel folgen also von selbst.
        // Teiltreffer gehen in die Auswahl (dort stehen auch Offline-Spieler).
        const wanted = input.name.toLowerCase();
        const exact = (current()?.players ?? []).filter((p) => p.name.toLowerCase() === wanted);
        if (exact.length === 1) return tracked(await trackRef(exact[0]!.id, rawGroup, true));
      }
      const server = active();
      // mit Companion-Server gilt dessen Zuordnung: dort steht der Spieler, der getrackt werden soll
      const remoteBm = remote?.bmId();
      const mapping = remote ? (remoteBm ? { bmId: remoteBm } : undefined) : server && mappingOf(server.relayId);
      if (!mapping) {
        return bad(
          remote
            ? 'Der Companion-Server hat seinem aktiven Server keinen Battlemetrics-Server zugeordnet (dort mit !rust bm).'
            : 'Dem aktiven Server ist kein Battlemetrics-Server zugeordnet. Bitte zuerst zuordnen.',
        );
      }
      if (limited()) return bad(LIMITED);
      if (looking) return bad('Eine Suche läuft bereits.');
      if (tooSoon(lastLookup)) return bad(WAIT);
      lastLookup = now();
      looking = true;
      const mine = generation;
      const api = port;
      const gone = () => stopped || mine !== generation;
      try {
        if (input.kind === 'name') {
          const candidates = await findByName(api, input.name, mapping.bmId);
          if (gone()) return bad(CHANGED);
          return offer(null, 'name', input.name, candidates);
        }
        // mit hinterlegtem Schlüssel fragt die App nur die Steam Web API, nie die Community-Seite: auch nicht als
        // Rückfall bei einem Fehler (ein abgelehnter Schlüssel soll auffallen)
        const keyed = keys?.has() ?? false;
        /** Fehler der Steam Web API als Meldung; Pause, Ablehnung und Log merkt sich `steamkey.ts` */
        const keyFailure = (why: 'unknown' | 'rejected' | 'unavailable' | 'limited', unknown: string) =>
          why === 'rejected'
            ? ({ ok: false, text: STEAM_KEY_REJECTED, hint: 'steamKey' } as const)
            : bad(why === 'limited' ? STEAM_KEY_LIMITED : why === 'unknown' ? unknown : STEAM_DOWN);
        let steamId: string;
        if (input.kind === 'vanity') {
          if (!keys || !keyed) return { ok: false, text: VANITY_NO_KEY, hint: 'steamKey' };
          const resolved = await keys.vanity(input.name);
          if (gone()) return bad(CHANGED);
          if (!resolved.ok) {
            return keyFailure(
              resolved.why,
              'Steam kennt kein Profil mit dieser Adresse …/id/<Name>. Bitte die Schreibweise prüfen oder die SteamID64 eingeben.',
            );
          }
          if (!STEAM_ID_RE.test(resolved.steamId)) return bad(STEAM_DOWN);
          steamId = resolved.steamId;
        } else steamId = input.steamId;
        const direct = await matchSteam(api, steamId, mapping.bmId);
        if (gone()) return bad(CHANGED);
        if (direct.one !== undefined) {
          // an den Server geht nur die BM-ID, nie die SteamID; sie bleibt dann auch nicht als eigene Angabe stehen
          if (remote) return tracked(await remote.track(direct.one, rawGroup));
          const result = await trackRef(direct.one, rawGroup, false);
          if (result.ok || result.text.startsWith('Schon getrackt:')) remember(direct.one, steamId);
          return tracked(result);
        }
        // mehrere Treffer werden nie von selbst getrackt, auch wenn Battlemetrics nur zu einem den Namen nennt
        if (direct.many.length > 0) return offer(steamId, 'steam', '', direct.many);
        // Ausweichweg: öffentlicher Steam-Profilname, dann Namenssuche auf dem zugeordneten Server
        const NO_NAME =
          'Steam nennt zu dieser SteamID keinen Profilnamen (unbekannte ID oder kein öffentlicher Name). Suche stattdessen nach dem Namen im Spiel.';
        let profileName: string;
        if (keys && keyed) {
          const profile = await keys.name(steamId);
          if (gone()) return bad(CHANGED);
          if (!profile.ok) return keyFailure(profile.why, NO_NAME);
          profileName = profile.name;
        } else {
          if (!opts.steam) return bad('Zu dieser SteamID kennt Battlemetrics mit diesem Token keinen Spieler.');
          // ohne eigenen Schlüssel hilft bei einem Limit der Community-Seite der Schlüssel (wenn die App ihn kennt)
          const limitedResult = (): TrackerAddResult =>
            keys ? { ok: false, text: STEAM_LIMITED_NO_KEY, hint: 'steamKey' } : bad(STEAM_LIMITED);
          // Steam begrenzt Anfragen je Anschluss: in der Pause nicht erneut fragen (jede Anfrage verlängert sie)
          if (now() < steamPausedUntil) return limitedResult();
          const profile = await opts.steam.name(steamId);
          if (gone()) return bad(CHANGED);
          if (!profile.ok && profile.why === 'limited') {
            steamPausedUntil = now() + profile.retryMs;
            log('bm', `Steam begrenzt Anfragen (HTTP 429), Pause ${Math.round(profile.retryMs / 60_000)} min`);
            return limitedResult();
          }
          if (!profile.ok) {
            // nur die Art des Fehlers, nie die SteamID
            if (profile.why === 'unavailable')
              log('bm', `Steam-Profilname nicht lesbar (${profile.detail ?? 'unbekannt'})`);
            return bad(profile.why === 'unknown' ? NO_NAME : STEAM_DOWN);
          }
          profileName = profile.name;
        }
        const name = printable(profileName, NAME_MAX);
        if (name.length < 2) {
          return bad(`Der Steam-Name „${name}“ ist für eine Suche zu kurz. Suche stattdessen nach dem Namen im Spiel.`);
        }
        const candidates = await findByName(api, name, mapping.bmId);
        if (gone()) return bad(CHANGED);
        return offer(steamId, 'steamName', name, candidates);
      } catch (e) {
        if (!(e instanceof BattlemetricsError)) {
          log('bm', `Suche fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
        }
        return bad(e instanceof BattlemetricsError && e.code === 'NOT_FOUND' ? NO_SEARCH : failure(e));
      } finally {
        looking = false;
      }
    },

    async pick(playerId, rawGroup) {
      const remote = remoteOn();
      if (!module) return bad(remote ? REMOTE_NO_TOKEN : OFF);
      const t = now();
      const fresh = lookup && lookup.generation === generation && t >= lookup.at && t - lookup.at <= LOOKUP_KEEP_MS;
      if (!lookup || !fresh || !lookup.ids.has(playerId)) {
        return bad('Dieser Spieler stammt nicht aus der letzten Suche. Bitte erneut suchen.');
      }
      const steamId = lookup.steamId;
      if (remote) {
        if (cleanGroup(rawGroup) === null) return bad(GROUP_TEXT);
        return remote.track(playerId, rawGroup);
      }
      const result = await trackRef(playerId, rawGroup, false);
      if (steamId && (result.ok || result.text.startsWith('Schon getrackt:'))) {
        remember(playerId, steamId);
        onChange();
      }
      return result;
    },

    untrack(playerId, groupKey) {
      const removed = db
        .delete(bmTracked)
        .where(
          groupKey === null
            ? eq(bmTracked.bmPlayerId, playerId)
            : and(eq(bmTracked.bmPlayerId, playerId), eq(bmTracked.groupKey, groupKey)),
        )
        .returning()
        .all();
      if (removed.length === 0) return bad('Der Spieler ist nicht mehr getrackt.');
      dropOrphans();
      return done(`Nicht mehr getrackt: ${removed[0]!.name}`);
    },

    removeGroup(groupKey) {
      const removed = db.delete(bmTracked).where(eq(bmTracked.groupKey, groupKey)).returning().all();
      if (removed.length === 0) return bad('Die Gruppe gibt es nicht mehr.');
      dropOrphans();
      return done(`Gruppe ${removed[0]!.groupName} entfernt (${removed.length} Spieler).`);
    },

    renameGroup(groupKey, rawName) {
      const wanted = cleanGroup(rawName);
      if (!wanted) return bad(`Gruppenname: 1 bis ${GROUP_MAX} Zeichen, ohne Anführungszeichen.`);
      const name = groupName(wanted);
      const key = name.toLowerCase();
      const all = rows();
      const members = all.filter((r) => r.groupKey === groupKey);
      if (members.length === 0) return bad('Die Gruppe gibt es nicht mehr.');
      if (key === groupKey) {
        db.update(bmTracked).set({ groupName: name }).where(eq(bmTracked.groupKey, key)).run();
        return done();
      }
      // gibt es die Zielgruppe schon, gehen die Gruppen zusammen; wer in beiden stand, bleibt einmal
      const target = all.filter((r) => r.groupKey === key);
      const targetName = target[0]?.groupName ?? name;
      db.transaction((tx) => {
        for (const r of members) {
          if (target.some((x) => x.bmPlayerId === r.bmPlayerId))
            tx.delete(bmTracked).where(eq(bmTracked.id, r.id)).run();
          else tx.update(bmTracked).set({ groupKey: key, groupName: targetName }).where(eq(bmTracked.id, r.id)).run();
        }
      });
      return done(target.length > 0 ? `Mit Gruppe ${targetName} zusammengelegt.` : undefined);
    },

    move(playerId, groupKey, rawGroup) {
      const wanted = cleanGroup(rawGroup);
      if (wanted === null) return bad(`Gruppenname: höchstens ${GROUP_MAX} Zeichen, ohne Anführungszeichen.`);
      const name = groupName(wanted);
      const key = name.toLowerCase();
      const all = rows();
      const row = all.find((r) => r.bmPlayerId === playerId && r.groupKey === groupKey);
      if (!row) return bad('Der Spieler steht nicht mehr in dieser Gruppe.');
      if (key === groupKey) return done();
      const target = all.filter((r) => r.groupKey === key);
      if (target.some((r) => r.bmPlayerId === playerId)) db.delete(bmTracked).where(eq(bmTracked.id, row.id)).run();
      else {
        db.update(bmTracked)
          .set({ groupKey: key, groupName: target[0]?.groupName ?? name })
          .where(eq(bmTracked.id, row.id))
          .run();
      }
      return done();
    },

    alarmLines(relayId, at) {
      return module?.alarmLines(relayId, at, hhmm).map((line) => printable(line, 400)) ?? [];
    },

    tick,

    feed(playerId, list) {
      const server = active();
      const mapping = server && mappingOf(server.relayId);
      if (!mapping || !rows().some((r) => r.bmPlayerId === playerId)) return false;
      db.transaction((tx) => {
        for (const r of list) {
          if (r.end <= r.start) continue;
          tx.insert(bmObserved)
            .values({ bmId: mapping.bmId, bmPlayerId: playerId, ...r })
            .run();
        }
      });
      version++;
      onChange();
      return true;
    },

    stop() {
      stopped = true;
    },
  };
}
