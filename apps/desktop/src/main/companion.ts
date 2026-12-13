// Companion-Server in der App (RCP-0051, Abschnitt D): Adresse und Geräte-Token hinterlegen, prüfen, ersetzen,
// entfernen; mit hinterlegtem Server gilt in „Spieler & Tracker“ die Liste des Servers (Abruf alle 60 s, beim Öffnen
// der Ansicht und nach jeder eigenen Änderung), der Verlauf kommt vom Server, und Tracken, Entfernen und Gruppe ändern
// gehen an den Server. Die lokale Liste und der eigene Verlauf der App bleiben gespeichert und unangetastet.
//
// Das Geräte-Token ist ein Geheimnis wie der Battlemetrics-Token: nur in der Datenbank (`rust_state`
// `desktopServerToken`, zusammen mit der Adresse), nie im Log, nie in einer Antwort an die Oberfläche; Löschen mit
// `secure_delete` und geleertem WAL. Ins Log gehen nur feste Texte mit Art und Statuscode, keine Adresse, keine Namen.
//
// RCP-0052: Anmeldung per Steam (Anmelde-Fenster, Beitrittscode, Token einlösen), Abmelden, eigene Geräte und die
// Team-Meldung. Prüfwert (`verifier`) und Beitrittscode bleiben im Speicher des Hauptprozesses und gehen nur an den
// Server; die angemeldete SteamID steht mit dem Token in `desktopServerToken`. An den Server gehen nur Relay-ID und
// Name des aktiven Rust-Servers und SteamIDs und Namen der Mitglieder des eigenen Teams aus Rust+ (`teamReport`);
// nie Rust+-Token, Spieler-Token, Positionen oder SteamIDs außerhalb des eigenen Teams. SteamIDs nie ins Log.
//
// RCP-0053: Per Steam angemeldet gilt die Liste des aktiven Rust-Servers der App (`relay` in jedem Tracker-Aufruf):
// eigene Einträge und die der Teammitglieder, je Eintrag Besitzer und Herkunft. Dazu Gruppen umbenennen und entfernen,
// volle Online-Liste, Zuordnung des Battlemetrics-Servers, Kandidaten bei Namen, Auflösen von SteamIDs am Server (die
// eingegebene SteamID geht dafür an den Server) und „Lokale Liste übernehmen“. Mit Token von Hand bleibt es bei der
// Sicht ohne `relay` (Haupt-Account am Server).
import { createHash, randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type {
  ActionResult,
  BmSearchResult,
  CompanionAccountState,
  CompanionLoginResult,
  CompanionState,
  CompanionTeamState,
  TeamMemberSummary,
  TrackerAddResult,
  TrackerCandidate,
  TrackerHistory,
  TrackerMember,
  TrackerOnline,
  TrackerState,
} from '../shared/api.js';
import {
  COMPANION_TOKEN_RE,
  CompanionError,
  MAX_ENTRIES,
  parseCompanionAddress,
  infoToWire,
  parseInfo,
  parseList,
  STEAM_ID_RE,
  steamStartUrl,
  TEAM_MEMBERS_MAX,
  type CompanionAccountApi,
  type CompanionApi,
  type CompanionCandidate,
  type CompanionInfo,
  type CompanionList,
  type CompanionMe,
  type CompanionPlayers,
  type CompanionPublicApi,
  type CompanionSetupApi,
  type CompanionTeam,
  type CompanionTeamReport,
} from './companion-api.js';
import { scrubWal, secureDelete, type Store } from './settings.js';
import {
  aggregate,
  KEEP_DAYS,
  type DesktopTracker,
  type Offset,
  type TrackerEvent,
  type TrackerRemote,
} from './tracker.js';
import { classifyInput, parseVanity } from './trackerinput.js';

/** Adresse und Geräte-Token (Geheimnis) */
const SECRET_KEY = 'desktopServerToken';
/** Letzte Antworten des Servers (Info, Trackerliste), damit nach einem Neustart der letzte Stand bleibt; kein Geheimnis */
const CACHE_KEY = 'desktopServerCache';
/**
 * Einstellungen der Ansicht mit Companion-Server (RCP-0053): „Einträge von Teammitgliedern zeigen“ und „Lokale Liste
 * übernehmen nicht mehr anbieten“; bleiben beim Abmelden (kein Geheimnis, keine Angabe über den Server)
 */
const VIEW_KEY = 'desktopTrackerRemote';
/** Online-Liste vom Server: höchstens so oft, solange die Ansicht offen ist (RCP-0053) */
export const PLAYERS_MS = 60_000;
/** So lange gilt die Ansicht nach ihrem letzten Abruf als offen */
export const VIEWING_MS = 30_000;
/** Kandidaten einer Suche gelten so lange für „Tracken“ (wie RCP-0046) */
export const LOOKUP_KEEP_MS = 15 * 60_000;
/** Höchstzahl der Kandidaten, die der Server schickt */
export const CANDIDATES_MAX = 20;
/** „Lokale Liste übernehmen“: längste Wartezeit nach einer Grenze des Servers, bevor die Übernahme abbricht */
export const ADOPT_WAIT_MAX_MS = 2 * 60_000;
/** Takt der Trackerliste wie die eigenen Abrufe (RCP-0041) */
export const POLL_MS = 60_000;
/** Beim Öffnen der Ansicht fragt die App den Server, wenn der letzte Abruf so lange her ist */
export const OPEN_MIN_MS = 10_000;
/** Die Angaben über den Server (`/info`) fragt die App seltener */
export const INFO_MS = 10 * 60_000;
/** Ab diesem Alter ist der Stand „Letzter Stand“; Login/Logout meldet die App nur zwischen Abrufen mit kürzerem Abstand */
export const STALE_MS = 5 * 60_000;
const RECENT_LOGIN_MS = 30 * 60_000;
/** Team-Meldung ohne Änderung höchstens so oft (RCP-0052) */
export const REPORT_MS = 15 * 60_000;
/** Erster Wiederholversuch nach einer gescheiterten Meldung; verdoppelt sich bis `REPORT_MS` */
export const REPORT_RETRY_MS = 60_000;
/** Stand „Dein Team am Companion-Server“ und eigene Geräte: so oft fragt die App nach */
export const TEAM_VIEW_MS = 60_000;
/** Eine Anmeldung mit offener Nachfrage nach dem Beitrittscode gilt am Server 10 min ab Start */
export const PENDING_MS = 10 * 60_000;
/** Name des Geräts am Server, wenn der Nutzer keinen einträgt (der Rechnername geht nicht hinaus) */
export const DEFAULT_DEVICE = 'Desktop-App';
/** Relay-ID, wie der Server sie annimmt */
const RELAY_RE = /^[\x21-\x7e]{1,128}$/;

const OFF = 'Kein Companion-Server hinterlegt.';
const NO_STEAM =
  'Dieser Companion-Server bietet keine Anmeldung per Steam an (der Betreiber hat sie nicht eingeschaltet). Ein Geräte-Token von Hand geht unter „Erweitert“.';
const WRONG_ACCOUNT =
  'Am Companion-Server ist ein anderer Steam-Account angemeldet als der Rust+-Account, den du in der App gekoppelt hast. Die App meldet deshalb kein Team. Melde dich ab und mit dem Steam-Account an, der in der App gekoppelt ist (oder koppele in der App den passenden Rust+-Account).';
const WRONG_ACCOUNT_SHORT =
  'Keine Team-Meldung: am Companion-Server ist ein anderer Steam-Account angemeldet als der in der App gekoppelte.';
/** Warum es keine Liste gibt (403 `no_report`, RCP-0053) */
export const NO_REPORT_TEXT =
  'Der Companion-Server kennt für diesen Rust-Server keine gültige Team-Meldung von dir; ohne sie gibt er keine Liste heraus.';
const NO_SERVER_TEXT =
  'In der App ist kein Rust-Server aktiv. Die Liste am Companion-Server gilt je Rust-Server: wähle einen Server aus.';
const CHANGED = 'Der Companion-Server wurde inzwischen geändert. Bitte erneut versuchen.';
/** Zuordnung des Battlemetrics-Servers mit Token von Hand: die Pfade `/servers/<relay>/…` brauchen die Relay-ID */
const NO_MAPPING_TOKEN =
  'Mit einem Geräte-Token von Hand ordnet die App den Battlemetrics-Server nicht zu. Melde dich per Steam an, dann geht es hier für den aktiven Rust-Server.';
const NOT_HERE = 'Dieser Companion-Server kann Gruppen nicht umbenennen oder entfernen (nur Gruppe je Spieler ändern).';
const NO_STEAM_KEY =
  'Am Companion-Server ist kein Steam-Web-API-Schlüssel hinterlegt: SteamIDs und Steam-Adressen löst er deshalb nicht auf. Der Betreiber kann ihn mit RC_STEAM_KEY setzen. Bis dahin: nach dem Namen im Spiel suchen.';

/** `via`: Token von Hand (RCP-0051) oder per Steam angemeldet (RCP-0052, dann mit `steamId`) */
type Config = { address: string; token: string; via: 'token' | 'steam'; steamId: string | null };
/** Anmeldung mit offener Nachfrage nach dem Beitrittscode; `verifier` ist ein Geheimnis (nur im Speicher) */
type Pending = {
  address: string;
  state: string;
  verifier: string;
  device: string;
  at: number;
  attemptsLeft: number;
  text: string;
  generation: number;
};

/**
 * Zugang für die Anmeldung per Steam (RCP-0052); ohne Angabe gibt es sie nicht. `window` öffnet das Anmelde-Fenster
 * mit `startUrl` und liefert `state`, sobald es `<adresse>/auth/done` erreicht; `null`: geschlossen.
 */
export interface CompanionLoginPorts {
  public(address: string): CompanionPublicApi;
  account(address: string, token: string): CompanionAccountApi;
  window(address: string, startUrl: string): Promise<string | null>;
}

/** SteamID gekürzt für die Anzeige: „7656…0001“ */
export const shortSteamId = (id: string): string => `${id.slice(0, 4)}…${id.slice(-4)}`;
type Cache = {
  address: string;
  info: CompanionInfo | null;
  infoAt: number | null;
  list: CompanionList | null;
  listAt: number | null;
  /** Relay-ID, für die die Liste gilt (RCP-0053); `null`: Sicht ohne `relay` (Token von Hand) */
  relay: string | null;
};

/** Wartezeit in Worten: „in weniger als einer Minute“, „in rund 5 min“, „in rund 23 h“ */
export function waitText(ms: number): string {
  if (ms < 60_000) return 'in weniger als einer Minute';
  if (ms < 90 * 60_000) return `in rund ${Math.ceil(ms / 60_000)} min`;
  return `in rund ${Math.round(ms / 3_600_000)} h`;
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const span = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 60)} h`;
};
const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Text für einen Fehler beim Abruf; nie Adresse oder Token */
export function problemText(e: unknown): string {
  if (!(e instanceof CompanionError)) return 'Die Anfrage an den Companion-Server ist fehlgeschlagen.';
  switch (e.kind) {
    case 'unauthorized':
      return 'Der Companion-Server lehnt das Geräte-Token ab (falsch oder widerrufen).';
    case 'limited':
      return e.detail.retryMs
        ? `Der Companion-Server begrenzt gerade die Anfragen dieses Geräts (nächster Versuch ${waitText(e.detail.retryMs)}).`
        : 'Der Companion-Server begrenzt gerade die Anfragen dieses Geräts.';
    case 'unreachable':
      return 'Der Companion-Server ist nicht erreichbar.';
    case 'timeout':
      return 'Der Companion-Server antwortet nicht rechtzeitig.';
    case 'incompatible':
      return `Der Companion-Server spricht eine andere Version der API (${e.detail.code ?? '?'}). Bitte App oder Server aktualisieren.`;
    case 'refused':
      return e.detail.text ? `Companion-Server: ${upper(e.detail.text)}` : 'Der Companion-Server lehnt die Anfrage ab.';
    default:
      return 'Die Antwort des Companion-Servers ist unlesbar (kein Companion-Server unter dieser Adresse?).';
  }
}

/** Art des Fehlers fürs Log: feste Texte und Statuscode */
const kindOf = (e: unknown): string =>
  e instanceof CompanionError
    ? `${e.kind}${e.detail.status ? ` (HTTP ${e.detail.status})` : ''}${e.kind === 'refused' && e.detail.code ? ` ${e.detail.code}` : ''}`
    : 'Fehler';
const refusedAs = (e: unknown, code: string): boolean =>
  e instanceof CompanionError && e.kind === 'refused' && e.detail.code === code;

/**
 * Rumpf der Team-Meldung aus dem Team-Stand von Rust+ (RCP-0052): nur SteamID und Name je Mitglied, der Leader und
 * Relay-ID und Name des Servers. Ein Spieler ohne Team meldet nur sich selbst. Eine nicht leere Liste ohne die eigene
 * SteamID gehört zu einem anderen Account (Wechsel der Kopplung): dann `undefined`, nie die eigene ID davorsetzen.
 */
export function teamReport(
  server: { relayId: string; name: string },
  self: { steamId: string; steamName: string },
  team: TeamMemberSummary[],
): { body: CompanionTeamReport; signature: string } | undefined {
  if (!RELAY_RE.test(server.relayId) || !STEAM_ID_RE.test(self.steamId)) return undefined;
  const members: { steamId: string; name: string }[] = [];
  const seen = new Set<string>();
  const add = (steamId: string, name: string) => {
    if (seen.has(steamId) || !STEAM_ID_RE.test(steamId)) return;
    seen.add(steamId);
    // `parseTeam` setzt die SteamID als Namen ein, wenn Rust+ keinen liefert: dann leer
    members.push({ steamId, name: name === steamId ? '' : printable(name, 64) });
  };
  const own = team.find((m) => m.steamId === self.steamId);
  if (team.length > 0 && !own) return undefined;
  add(self.steamId, own?.name ?? self.steamName);
  for (const m of team) add(m.steamId, m.name);
  members.splice(TEAM_MEMBERS_MAX);
  const leaderId = team.find((m) => m.leader)?.steamId;
  const leader = leaderId && members.some((m) => m.steamId === leaderId) ? leaderId : null;
  const signature = `${server.relayId}|${[...members.map((m) => m.steamId)].sort().join(',')}|${leader ?? ''}`;
  return {
    body: { server: { relay: server.relayId, name: printable(server.name, 200) }, members, leader },
    signature,
  };
}

export interface DesktopCompanion {
  /** Ist ein Server hinterlegt? Ohne Anfrage */
  configured(): boolean;
  state(): CompanionState;
  /** Prüft Adresse und Token mit einer Anfrage (`/api/v1/info`) und hinterlegt sie; das Token steht nie in der Antwort */
  set(address: string, token: string): Promise<ActionResult>;
  remove(): ActionResult;
  /** Fragt Info und Trackerliste sofort */
  check(): Promise<ActionResult>;
  /** Fälliger Abruf der Trackerliste (60 s); `force`: sofort */
  tick(force?: boolean): Promise<void>;
  /** Für `tracker.ts`: Server hinterlegt?, seine BM-Zuordnung, Tracken am Server */
  remote: TrackerRemote;
  /** `steam`: per Steam angemeldet (Liste je Rust-Server, RCP-0053); `token`: Token von Hand; `off`: kein Server */
  mode(): 'off' | 'token' | 'steam';
  /**
   * Stand für „Spieler & Tracker“ aus der Liste des Servers; `open`: Ansicht gerade geöffnet; `viewing`: Abruf aus
   * der offenen Ansicht (nur dann holt die App die Online-Liste vom Server)
   */
  trackerState(local: TrackerState, open: boolean, viewing?: boolean): TrackerState;
  history(playerId: string): Promise<TrackerHistory | null>;
  track(ref: string, group: string): Promise<ActionResult>;
  /**
   * „Spieler hinzufügen“ am Server (RCP-0053): Name, BM-ID oder -Adresse als `ref` (mehrdeutig: Kandidaten); per Steam
   * angemeldet auch SteamID64 und Steam-Adressen über `POST /tracker/resolve` (die Eingabe geht an den Server)
   */
  add(input: string, group: string): Promise<TrackerAddResult>;
  /** Trackt einen Kandidaten der letzten Antwort von `add` */
  pick(playerId: string, group: string): Promise<ActionResult>;
  /** Hat `add` gerade Kandidaten mit dieser ID geliefert? (sonst gehört `pick` dem Tracker der App) */
  offered(playerId: string): boolean;
  renameGroup(groupKey: string, name: string): Promise<ActionResult>;
  removeGroup(groupKey: string): Promise<ActionResult>;
  /** Battlemetrics-Server suchen und zuordnen, für den aktiven Rust-Server (nur per Steam angemeldet) */
  searchBm(query: string): Promise<BmSearchResult>;
  assignBm(ref: string): Promise<ActionResult>;
  /** „Einträge von Teammitgliedern zeigen“ */
  setShowTeam(on: boolean): ActionResult;
  /** „Lokale Liste übernehmen“: startet die Übernahme im Hintergrund */
  adopt(): Promise<ActionResult>;
  dismissAdopt(): ActionResult;
  /** Entfernt den Spieler am Server aus allen Gruppen */
  untrack(playerId: string): Promise<ActionResult>;
  /** Setzt den Spieler am Server in genau diese Gruppe */
  regroup(playerId: string, group: string): Promise<ActionResult>;
  /** Gegner-Zeilen für einen Raid-Alarm aus der Liste des Servers (wie im Bot) */
  alarmLines(relayId: string, at: number): string[];
  /** Getrackte Spieler des Servers (nur BM-ID und Name), für „Zuweisen …“ in den Kämpfen */
  trackedPlayers(): { id: string; name: string }[];
  /** Anmeldung per Steam (RCP-0052): Fenster, danach Token einlösen; bei `join_code` Nachfrage */
  login(address: string, device: string, joinCode: string): Promise<CompanionLoginResult>;
  /** Beitrittscode zur offenen Anmeldung nachreichen */
  joinCode(code: string): Promise<CompanionLoginResult>;
  cancelLogin(): ActionResult;
  /** Widerruft dieses Gerät am Server und löscht das Token in der App */
  logout(): Promise<ActionResult>;
  /** Widerruft ein anderes eigenes Gerät am Server */
  revokeDevice(id: number): Promise<ActionResult>;
  /** Neuer Team-Stand aus Rust+ (`overview.onTeam`) samt Verbindung: Grundlage der Team-Meldung */
  team(relayId: string, connectionId: number, members: TeamMemberSummary[]): void;
  /**
   * RCP-0054: Zugang für die geteilten Karteneinträge, nur per Steam angemeldet (sonst `undefined`). `key` wechselt mit
   * Adresse, Token und Anmeldung: ein Stand unter einem anderen Schlüssel gehört nicht mehr dazu.
   */
  /** `owner`: Zugang ohne Token (Adresse und angemeldete SteamID), für die Anker geteilter Basen (Nacharbeit RCP-0055) */
  mapAccess(): { api: CompanionAccountApi; key: string; owner: string } | undefined;
  /**
   * RCP-0057: Zugang für die Einrichtung des Servers (`companion-setup.ts`), mit Token von Hand und per Steam; ohne
   * hinterlegten Server oder ohne die Wege `undefined`. `key` wechselt mit Adresse und Token.
   */
  setupAccess(): { api: CompanionSetupApi; key: string } | undefined;
  /** RCP-0054: Der Server kennt keine gültige Team-Meldung für `relay`: einmal je Relay-ID neu melden */
  mapNoReport(relay: string): void;
  /** Warum die App gerade kein Team meldet (ohne Anfrage); `undefined`: sie darf melden */
  reportBlocker(): string | undefined;
  stop(): void;
}

export function createCompanion(opts: {
  db: Db;
  store: Store;
  now: () => number;
  log: Log;
  /** Zugang zum Server; ohne Angabe gibt es den Companion-Server nicht (Tests ohne Netz) */
  api?: (address: string, token: string) => CompanionApi;
  active: () => { relayId: string; name: string } | undefined;
  /** Login, Logout, Namenswechsel aus dem Vergleich zweier Listen des Servers */
  onEvent: (e: TrackerEvent) => void;
  onChange: () => void;
  /** Adresse und Token sind gelöscht (Abmelden, Entfernen): lokale Kopien des Servers sofort verwerfen (Nacharbeit RCP-0055) */
  onForget?: () => void;
  offset?: Offset;
  /** Anmeldung per Steam (RCP-0052); ohne Angabe gibt es sie nicht */
  login?: CompanionLoginPorts;
  /** Der in der App gekoppelte Rust+-Account (Vergleich mit der angemeldeten SteamID) */
  self?: () => { steamId: string; steamName: string } | undefined;
  /** Bestätigte Verbindung zu Rust+ (`link.ts`): nur dann meldet die App ihr Team */
  connected?: () => boolean;
  /** Kennung der bestätigten Verbindung (`onConnected`); `undefined` ohne bestätigte Verbindung */
  connection?: () => number | undefined;
  /** Eigene Trackerliste der App (RCP-0053, „Lokale Liste übernehmen“): nur BM-Spieler-ID und Gruppenname */
  local?: () => { id: string; group: string }[];
  /** Warten (Tests: eigene Uhr) */
  sleep?: (ms: number) => Promise<void>;
}): DesktopCompanion {
  const { db, store, now, log, onChange } = opts;
  let stopped = false;
  let busy = false;
  let again = false;
  let checking = false;
  /** Zählt Hinterlegen und Entfernen: Antworten eines früheren Servers bleiben ohne Wirkung */
  let generation = 0;
  let lastFetch = -Infinity;
  let pausedUntil = -Infinity;
  let problem: string | null = null;
  let problemKind: string | null = null;
  let rejected = false;
  /** Vorige Liste dieses Laufs (für Login/Logout); nach einem Neustart erst ab dem zweiten Abruf */
  let previous: { list: CompanionList; at: number; relay: string | null } | undefined;
  /** Relay-ID, für die der Server zuletzt 403 `no_report` antwortete (RCP-0053); gilt bis zu einem erfolgreichen Abruf */
  let noReport: string | undefined;
  /** Für diese Relay-ID hat die App nach `no_report` schon eine neue Team-Meldung angestoßen (einmal, sonst Schleife) */
  let forcedReport: string | undefined;
  /** Dasselbe für die geteilten Karteneinträge (RCP-0054) */
  let forcedMapReport: string | undefined;
  /** Relay-ID des letzten Abrufs der Liste; ein Wechsel des aktiven Servers holt die Liste sofort (`false`: noch keiner) */
  let listTried: string | null | undefined | false = false;
  // --- RCP-0053: Online-Liste, Zuordnung, Kandidaten, Übernahme ---
  let players: { relay: string; value: CompanionPlayers; at: number } | undefined;
  let playersAt = -Infinity;
  let playersBusy = false;
  let playersProblem: string | null = null;
  let observed: { relay: string; value: boolean } | undefined;
  let viewedAt = -Infinity;
  /** Letzte Kandidatenliste von `add`: nur daraus trackt `pick` */
  let lookup: { ids: Set<string>; at: number; generation: number } | undefined;
  let adopting: { done: number; total: number } | undefined;
  let adoptResult: string | null = null;
  // --- Anmeldung per Steam und Team-Meldung (RCP-0052) ---
  let loginBusy: 'window' | 'redeem' | null = null;
  let pending: Pending | undefined;
  let me: { value: CompanionMe; at: number } | undefined;
  let teamView: { relayId: string; value: CompanionTeam; at: number } | undefined;
  /**
   * Letzter Team-Stand aus Rust+: Server, Verbindung, über die er kam, und der damals gekoppelte Account. Er gilt nur
   * für genau diese drei; sonst wird er verworfen (Wechsel von Account, Server oder Verbindung).
   */
  let lastTeam:
    | { relayId: string; connectionId: number | undefined; owner: string | undefined; members: TeamMemberSummary[] }
    | undefined;
  /** Nach 401 bei Meldung, `/me` oder `/team`: so lange nichts davon (bis neues Token, Nutzeraktion oder Ablauf) */
  let authPause = { until: -Infinity, fails: 0 };
  let reported: { signature: string; at: number } | undefined;
  let reportPause = { until: -Infinity, fails: 0 };
  let reportProblem: string | null = null;
  /** Der Server hat die Meldung abgelehnt, weil die eigene SteamID fehlt (422 `wrong_account`) */
  let serverWrong = false;
  let accountBusy = false;
  let lastMe = -Infinity;
  let lastView = -Infinity;
  secureDelete(db, log);
  const scrub = () => scrubWal(db, log, 'companion');
  const bad = (text: string): { ok: false; text: string } => ({ ok: false, text });

  function config(): Config | undefined {
    if (!opts.api) return undefined;
    const raw = store.read<unknown>(SECRET_KEY, null);
    if (!raw || typeof raw !== 'object') return undefined;
    const { address, token, via, steamId } = raw as Record<string, unknown>;
    if (typeof address !== 'string' || typeof token !== 'string') return undefined;
    const parsed = parseCompanionAddress(address);
    if (!parsed.ok || parsed.address !== address || !COMPANION_TOKEN_RE.test(token)) return undefined;
    // per Steam nur mit gültiger SteamID; eine Zeile ohne gültige SteamID gilt wie ein Token von Hand (ohne Team-Meldung)
    if (via === 'steam' && typeof steamId === 'string' && STEAM_ID_RE.test(steamId)) {
      return { address, token, via: 'steam', steamId };
    }
    return { address, token, via: 'token', steamId: null };
  }

  /** Letzte Antworten; was nicht (mehr) zur Adresse passt oder unlesbar ist, gilt als nicht vorhanden */
  function readCache(address: string): Cache {
    const empty: Cache = { address, info: null, infoAt: null, list: null, listAt: null, relay: null };
    const raw = store.read<unknown>(CACHE_KEY, null) as Partial<Cache> | null;
    if (!raw || typeof raw !== 'object' || raw.address !== address) return empty;
    const out = { ...empty, relay: typeof raw.relay === 'string' && RELAY_RE.test(raw.relay) ? raw.relay : null };
    try {
      if (raw.info && typeof raw.infoAt === 'number') {
        // gespeichert in der Form der API (`infoToWire`): dieselbe Prüfung wie für eine Antwort des Servers
        out.info = parseInfo(raw.info);
        out.infoAt = raw.infoAt;
      }
    } catch {
      // unlesbar: ohne
    }
    try {
      if (raw.list && typeof raw.listAt === 'number') {
        out.list = parseList(raw.list);
        out.listAt = raw.listAt;
      }
    } catch {
      // unlesbar: ohne
    }
    return out;
  }
  let cache: Cache | undefined;
  const current = (): Cache | undefined => {
    const c = config();
    if (!c) return undefined;
    if (!cache || cache.address !== c.address) cache = readCache(c.address);
    return cache;
  };
  /**
   * Für welchen Rust-Server die Liste gilt (RCP-0053): per Steam der aktive Server der App (`undefined`: keiner), mit
   * Token von Hand `null` (Sicht ohne `relay`)
   */
  const relayOf = (c: Config): string | null | undefined => {
    if (c.via !== 'steam') return null;
    const id = opts.active()?.relayId;
    return id !== undefined && RELAY_RE.test(id) ? id : undefined;
  };
  /** Warum es keine Liste gibt, obwohl der Server erreichbar ist (RCP-0053) */
  const waitingOf = (c: Config): 'no_report' | 'no_server' | null => {
    const relay = relayOf(c);
    if (relay === undefined) return 'no_server';
    return relay !== null && noReport === relay ? 'no_report' : null;
  };
  const saveCache = () => {
    if (!cache) return;
    // gespeichert in der Form der API: dieselbe Prüfung wie für eine Antwort des Servers (`server` als `{ name }`)
    const list = cache.list && {
      ...cache.list,
      server: cache.list.server === null ? null : { name: cache.list.server },
    };
    store.write(CACHE_KEY, { ...cache, info: cache.info ? infoToWire(cache.info) : null, list });
  };

  /** Merkt einen gescheiterten Abruf; ins Log nur, wenn sich die Art ändert */
  /** 403 `no_report` für `relay` (RCP-0053): letzter Stand verworfen, Team-Meldung einmal neu angestoßen */
  function missingReport(relay: string): void {
    noReport = relay;
    previous = undefined;
    // der letzte Stand der Liste gilt nicht mehr: verwerfen (auch gespeichert), nicht nur verbergen
    if (cache && cache.relay === relay) {
      cache.list = null;
      cache.listAt = null;
      saveCache();
    }
    if (forcedReport !== relay) {
      forcedReport = relay;
      // die nächste Meldung geht auch ohne Änderung hinaus (abgelaufen oder am Server verloren)
      reported = undefined;
      void accountTick();
    }
  }

  function failed(e: unknown, list = true): void {
    // keine gültige Team-Meldung (RCP-0053): der Server ist erreichbar, gibt die Liste dieses Servers aber nicht heraus
    if (list && refusedAs(e, 'no_report') && typeof listTried === 'string') missingReport(listTried);
    problem = refusedAs(e, 'no_report') ? null : problemText(e);
    rejected = e instanceof CompanionError && e.kind === 'unauthorized';
    if (e instanceof CompanionError && e.kind === 'limited') {
      pausedUntil = Math.max(pausedUntil, now() + (e.detail.retryMs ?? POLL_MS));
    }
    const kind = kindOf(e);
    if (kind !== problemKind) {
      log(
        'companion',
        refusedAs(e, 'no_report')
          ? 'Trackerliste: keine gültige Team-Meldung für diesen Rust-Server'
          : `Abruf fehlgeschlagen: ${kind}`,
      );
    }
    problemKind = kind;
  }

  function recovered(): void {
    if (problemKind !== null) log('companion', 'Server wieder erreichbar');
    problem = null;
    problemKind = null;
    rejected = false;
  }

  /** Offene Nachfrage nach dem Beitrittscode, solange der Vorgang am Server gilt */
  const pendingNow = (): boolean => pending !== undefined && now() - pending.at < PENDING_MS && now() >= pending.at;

  /** Vergisst alles über die Anmeldung und das Team des bisherigen Servers (neuer Server, entfernt, abgemeldet) */
  function resetAccount(): void {
    me = undefined;
    teamView = undefined;
    reported = undefined;
    reportPause = { until: -Infinity, fails: 0 };
    reportProblem = null;
    serverWrong = false;
    lastMe = -Infinity;
    lastView = -Infinity;
    noReport = undefined;
    forcedReport = undefined;
    forcedMapReport = undefined;
    listTried = false;
    players = undefined;
    playersAt = -Infinity;
    playersProblem = null;
    observed = undefined;
    lookup = undefined;
    adoptResult = null;
    authPause = { until: -Infinity, fails: 0 };
  }

  /**
   * Team-Stand, der gemeldet werden darf: vom aktiven Server, über die bestätigte Verbindung, unter dem gekoppelten
   * Account und mit dessen SteamID darin (eine fremde Liste ohne sie gilt nie). Passt er nicht, wird er verworfen.
   */
  function ownTeam(): TeamMemberSummary[] | undefined {
    const t = lastTeam;
    if (!t) return undefined;
    const self = opts.self?.();
    const active = opts.active();
    const conn = opts.connection?.();
    const fits =
      self !== undefined &&
      active !== undefined &&
      t.relayId === active.relayId &&
      t.owner === self.steamId &&
      conn !== undefined &&
      t.connectionId === conn &&
      (t.members.length === 0 || t.members.some((m) => m.steamId === self.steamId));
    if (!fits) {
      // ein Stand einer früheren Verbindung bleibt, bis die neue bestätigt ist (dann passt er nicht mehr)
      if (!(conn === undefined && self?.steamId === t.owner && active?.relayId === t.relayId)) lastTeam = undefined;
      return undefined;
    }
    return t.members;
  }

  /** Darf die App für diesen Account melden und am Server nach dem Team fragen? (ohne Anfrage) */
  const mayReport = (c: Config): boolean => {
    const self = opts.self?.();
    return c.via === 'steam' && self !== undefined && self.steamId === c.steamId && (opts.connected?.() ?? false);
  };

  /** Warum die App gerade kein Team meldet (ohne Anfrage); `undefined`: sie darf melden */
  function planProblem(c: Config): string | undefined {
    if (c.via !== 'steam') return 'Mit einem Token von Hand meldet die App kein Team.';
    const self = opts.self?.();
    if (!self) return 'In der App ist kein Rust+-Account gekoppelt; ohne ihn meldet die App kein Team.';
    if (self.steamId !== c.steamId) return WRONG_ACCOUNT_SHORT;
    const active = opts.active();
    if (!active) return 'In der App ist kein Rust-Server aktiv.';
    if (!(opts.connected?.() ?? false)) {
      return 'Keine Verbindung zu Rust+: die App meldet ihr Team, sobald sie verbunden ist.';
    }
    if (!ownTeam()) return 'Warte auf den ersten Team-Stand aus Rust+ über die bestehende Verbindung.';
    return undefined;
  }

  /** Meldet das Team, wenn es sich geändert hat oder die letzte Meldung 15 min her ist (nur per Steam angemeldet) */
  async function report(c: Config, api: CompanionAccountApi, gone: () => boolean): Promise<boolean> {
    if (planProblem(c) !== undefined || !c.steamId) return false;
    const active = opts.active()!;
    const self = opts.self!()!;
    const plan = teamReport(active, self, ownTeam()!);
    if (!plan) {
      reportProblem = 'Der Team-Stand passt nicht zu diesem Server oder Account; die App meldet kein Team.';
      return false;
    }
    const t = now();
    if (reported && reported.signature === plan.signature && t >= reported.at && t - reported.at < REPORT_MS) {
      return false;
    }
    if (t < reportPause.until) return false;
    try {
      const view = await api.reportTeam(plan.body);
      if (gone()) return false;
      const at = now();
      if (reported?.signature !== plan.signature) {
        log(
          'companion',
          `Team gemeldet (${plan.body.members.length} Mitglied${plan.body.members.length === 1 ? '' : 'er'})`,
        );
      }
      reported = { signature: plan.signature, at };
      teamView = { relayId: active.relayId, value: view, at };
      lastView = at;
      reportPause = { until: -Infinity, fails: 0 };
      reportProblem = null;
      serverWrong = false;
      return true;
    } catch (e) {
      if (gone()) return false;
      if (e instanceof CompanionError && e.kind === 'unauthorized') throw e;
      if (refusedAs(e, 'wrong_account')) {
        if (!serverWrong) log('companion', 'Team-Meldung abgelehnt: anderer Account');
        serverWrong = true;
        reportPause = { until: now() + REPORT_MS, fails: reportPause.fails };
        reportProblem = WRONG_ACCOUNT_SHORT;
        return true;
      }
      if (e instanceof CompanionError && e.kind === 'limited') {
        reportPause = { until: now() + (e.detail.retryMs ?? REPORT_RETRY_MS), fails: reportPause.fails };
        reportProblem = `Der Companion-Server nimmt gerade keine Team-Meldung an; nächster Versuch ${waitText(e.detail.retryMs ?? REPORT_RETRY_MS)}.`;
        return true;
      } else {
        const fails = reportPause.fails + 1;
        reportPause = { until: now() + Math.min(REPORT_RETRY_MS * 2 ** (fails - 1), REPORT_MS), fails };
        if (fails === 1) log('companion', `Team-Meldung fehlgeschlagen: ${kindOf(e)}`);
      }
      reportProblem = `Team-Meldung fehlgeschlagen: ${problemText(e)} Die App versucht es später erneut.`;
      return true;
    }
  }

  /** Eigene Geräte, Team-Meldung und Stand des Teams am Server (nur per Steam angemeldet) */
  async function accountTick(): Promise<void> {
    const c = config();
    const ports = opts.login;
    if (stopped || !c || c.via !== 'steam' || !ports || accountBusy) return;
    if (now() < pausedUntil || now() < authPause.until) return;
    accountBusy = true;
    const mine = generation;
    const gone = () => mine !== generation || stopped;
    const api = ports.account(c.address, c.token);
    let touched = false;
    try {
      // erst melden: `me` sagt danach schon, ob die Trackerliste freigegeben ist
      const before = reported;
      if (await report(c, api, gone)) {
        touched = true;
        lastMe = -Infinity;
        // eine neue Meldung gibt die Liste dieses Servers frei (nach `no_report`): gleich neu abrufen
        if (noReport !== undefined && reported !== before) void tick(true);
      }
      if (gone()) return;
      const t = now();
      if (t - lastMe >= TEAM_VIEW_MS || t < lastMe) {
        lastMe = t;
        const value = await api.me();
        if (gone()) return;
        me = { value, at: now() };
        touched = true;
      }
      // die Relay-ID geht nur hinaus, wenn die App für diesen Account auch melden dürfte
      const active = mayReport(c) ? opts.active() : undefined;
      const v = now();
      if (active && (teamView?.relayId !== active.relayId || v - lastView >= TEAM_VIEW_MS || v < lastView)) {
        lastView = v;
        const value = await api.team(active.relayId);
        if (gone()) return;
        teamView = { relayId: active.relayId, value, at: now() };
        touched = true;
      }
      authPause = { until: -Infinity, fails: 0 };
    } catch (e) {
      if (!gone()) {
        failed(e, false);
        // Token abgelehnt: nicht alle 5 s erneut (Pause 1, 2, 4 … bis 15 min; neues Token und „Jetzt abfragen“ heben sie auf)
        if (e instanceof CompanionError && e.kind === 'unauthorized') {
          const fails = authPause.fails + 1;
          authPause = { until: now() + Math.min(REPORT_RETRY_MS * 2 ** (fails - 1), REPORT_MS), fails };
        }
        touched = true;
      }
    } finally {
      accountBusy = false;
      if (touched && !stopped) onChange();
    }
  }

  /** „Dein Team am Companion-Server“ aus der eigenen Rust+-Teamliste und den Teilnehmern laut Server */
  function teamState(c: Config): CompanionTeamState {
    const active = opts.active();
    const view = active && teamView?.relayId === active.relayId ? teamView : undefined;
    const mates = view?.value.teammates ?? [];
    const self = opts.self?.();
    // angezeigt wird die Teamliste des gekoppelten Accounts für den aktiven Server (auch kurz ohne Verbindung)
    const own =
      active && lastTeam?.relayId === active.relayId && self && lastTeam.owner === self.steamId ? lastTeam.members : [];
    const wrong = serverWrong || (self !== undefined && self.steamId !== c.steamId);
    const report = view?.value.report ?? null;
    return {
      server: active?.name ?? null,
      reportedAt: report && view ? Math.max(0, view.at - report.ageMs) : null,
      valid: report?.valid ?? false,
      problem: planProblem(c) ?? reportProblem,
      members: own.map((m) => {
        const mate = mates.find((t) => t.steamId === m.steamId);
        const isSelf = m.steamId === self?.steamId;
        return {
          name: m.name,
          self: isSelf,
          leader: m.leader,
          online: m.online,
          uses: isSelf ? !wrong && report !== null : mate !== undefined,
          bot: mate?.bot ?? false,
          lastSeen: mate?.lastSeen ?? null,
        };
      }),
      others: mates
        .filter((t) => !own.some((m) => m.steamId === t.steamId))
        .map((t) => ({ name: t.name, bot: t.bot, lastSeen: t.lastSeen })),
      fetchedAt: view?.at ?? null,
    };
  }

  function accountState(c: Config): CompanionAccountState {
    const self = opts.self?.();
    if (c.via !== 'steam' || !c.steamId) {
      return {
        via: 'token',
        steamId: null,
        name: null,
        linked: self !== undefined,
        wrongAccount: false,
        devices: null,
        trackerAllowed: null,
        team: null,
      };
    }
    return {
      via: 'steam',
      steamId: shortSteamId(c.steamId),
      name: self?.steamId === c.steamId ? printable(self.steamName, 64) || null : null,
      linked: self !== undefined,
      wrongAccount: serverWrong || (self !== undefined && self.steamId !== c.steamId),
      devices: me ? me.value.devices.map((d) => ({ ...d })) : null,
      // RCP-0053: die Liste gilt für den aktiven Rust-Server, sobald der Server die Team-Meldung kennt
      trackerAllowed: waitingOf(c) === 'no_report' ? false : listState() ? true : null,
      team: teamState(c),
    };
  }

  /** Löscht Adresse, Token und letzten Stand in der App; `false`, wenn nichts hinterlegt war */
  function forget(): boolean {
    // auch ohne hinterlegten Server: eine laufende Prüfung speichert danach nichts mehr
    generation++;
    pending = undefined;
    const rows = db
      .select()
      .from(rustState)
      .where(inArray(rustState.key, [SECRET_KEY, CACHE_KEY]))
      .all();
    if (rows.length === 0) return false;
    opts.onForget?.();
    // die Zeilen löschen (nicht nur leeren) und das WAL leeren, damit der Klartext nicht in der Datei bleibt
    db.delete(rustState).where(eq(rustState.key, SECRET_KEY)).run();
    db.delete(rustState).where(eq(rustState.key, CACHE_KEY)).run();
    scrub();
    cache = undefined;
    previous = undefined;
    problem = null;
    problemKind = null;
    rejected = false;
    pausedUntil = -Infinity;
    resetAccount();
    return true;
  }

  function removeAll(): ActionResult {
    if (!forget()) return bad(OFF);
    log('companion', 'Server entfernt');
    onChange();
    return {
      ok: true,
      text: 'Companion-Server entfernt. Die App zeigt wieder ihre eigene Trackerliste und fragt Battlemetrics selbst (mit eigenem Token).',
    };
  }

  /** Löst das Token mit der Antwort des Anmelde-Fensters ein; bei `join_code` bleibt der Vorgang offen */
  async function redeem(flow: Omit<Pending, 'attemptsLeft' | 'text'>, joinCode: string): Promise<CompanionLoginResult> {
    const ports = opts.login!;
    let issued;
    try {
      issued = await ports.public(flow.address).exchange({
        state: flow.state,
        verifier: flow.verifier,
        device: flow.device,
        ...(joinCode ? { joinCode } : {}),
      });
    } catch (e) {
      if (stopped) return bad('Die App wird beendet.');
      if (flow.generation !== generation) return bad(CHANGED);
      if (refusedAs(e, 'join_code') && e instanceof CompanionError) {
        const left = e.detail.attemptsLeft ?? 0;
        log('companion', joinCode ? 'Anmeldung: Beitrittscode abgelehnt' : 'Anmeldung: Beitrittscode verlangt');
        if (left <= 0) {
          pending = undefined;
          return bad('Beitrittscode falsch. Dieser Anmeldevorgang ist verbraucht; bitte erneut mit Steam anmelden.');
        }
        const text = joinCode
          ? `Beitrittscode falsch. Noch ${left} Versuch${left === 1 ? '' : 'e'}.`
          : 'Dieser Companion-Server verlangt bei der ersten Anmeldung einen Beitrittscode. Du bekommst ihn von dem, der den Server betreibt.';
        pending = { ...flow, attemptsLeft: left, text };
        return { ok: false, text, joinCode: { attemptsLeft: left } };
      }
      log('companion', `Anmeldung fehlgeschlagen: ${kindOf(e)}`);
      // Netz und Grenze: ein offener Vorgang bleibt für einen neuen Versuch mit dem Code
      if (e instanceof CompanionError && (e.kind === 'unreachable' || e.kind === 'timeout' || e.kind === 'limited')) {
        if (pending) pending = { ...pending, text: problemText(e) };
        return bad(
          e.kind === 'limited'
            ? `Der Companion-Server nimmt gerade keine weiteren Versuche an. Bitte ${e.detail.retryMs ? waitText(e.detail.retryMs) : 'später'} erneut versuchen.`
            : `${problemText(e)} Nicht angemeldet.`,
        );
      }
      pending = undefined;
      if (refusedAs(e, 'login_failed')) {
        return bad('Die Anmeldung ist ungültig oder abgelaufen. Bitte noch einmal mit Steam anmelden.');
      }
      if (refusedAs(e, 'blocked')) return bad('Dieser Steam-Account ist am Companion-Server gesperrt.');
      if (refusedAs(e, 'too_many_devices')) {
        return bad(
          'Für diesen Steam-Account sind am Companion-Server schon zu viele Geräte angemeldet. Widerrufe eines (von einem anderen Gerät aus) und melde dich dann erneut an.',
        );
      }
      return bad(`${problemText(e)} Nicht angemeldet.`);
    }
    pending = undefined;
    if (stopped) return bad('Die App wird beendet.');
    if (flow.generation !== generation) return bad(CHANGED);
    generation++;
    store.write(SECRET_KEY, { address: flow.address, token: issued.token, via: 'steam', steamId: issued.steamId });
    // ein ersetztes Token soll nicht im WAL stehen bleiben
    scrub();
    cache = { address: flow.address, info: null, infoAt: null, list: null, listAt: null, relay: null };
    saveCache();
    previous = undefined;
    problem = null;
    problemKind = null;
    rejected = false;
    pausedUntil = -Infinity;
    lastFetch = -Infinity;
    resetAccount();
    log('companion', 'Per Steam angemeldet');
    // Team-Meldung, Geräte und danach die Trackerliste gleich, nicht erst im nächsten Takt
    void accountTick().then(() => tick(true));
    onChange();
    const self = opts.self?.();
    const who =
      self?.steamId === issued.steamId
        ? `${printable(self.steamName, 64)} (${shortSteamId(issued.steamId)})`
        : shortSteamId(issued.steamId);
    const hint = !self
      ? ' In der App ist kein Rust+-Account gekoppelt: ohne ihn meldet die App kein Team.'
      : self.steamId !== issued.steamId
        ? ` ${WRONG_ACCOUNT}`
        : '';
    return { ok: true, text: `Angemeldet als ${who}, Gerät „${issued.device}“.${hint}` };
  }

  /**
   * Der aktive Server der App, wenn der Companion-Server denselben Rust-Server beobachtet (gleicher Name); sonst
   * gehören seine Spieler nicht zum Server der App (Alarm-Zeilen, Login/Logout).
   */
  function sameServer(): { relayId: string; name: string } | undefined {
    const server = opts.active();
    const c = config();
    if (!server || !c) return undefined;
    // per Steam (RCP-0053) gehört die Liste über `relay` zum aktiven Server; kein Namensvergleich
    if (c.via === 'steam') return cache?.relay === server.relayId ? server : undefined;
    const info = cache?.info;
    return info?.server && info.server === server.name ? server : undefined;
  }

  /**
   * Login, Logout, Namenswechsel zwischen zwei aufeinanderfolgenden Listen desselben Battlemetrics-Servers; nur, wenn
   * der Companion-Server denselben Rust-Server beobachtet wie die App (sonst nur `previous` fortschreiben).
   */
  function announce(next: CompanionList, at: number, relay: string | null): void {
    const prev = previous;
    previous = { list: next, at, relay };
    const server = sameServer();
    if (!prev || !server || prev.relay !== relay || next.stale || prev.list.stale || at - prev.at > STALE_MS) return;
    const bm = next.battlemetrics.server?.id;
    if (!bm || bm !== prev.list.battlemetrics.server?.id) return;
    if (next.at === null || prev.list.at === null || next.at <= prev.list.at) return;
    const before = new Map(prev.list.groups.flatMap((g) => g.members.map((m) => [m.id, m] as const)));
    const label = (id: string) =>
      next.groups
        .filter((g) => g.members.some((m) => m.id === id))
        .map((g) => g.name)
        .join(', ');
    const seen = new Set<string>();
    for (const m of next.groups.flatMap((g) => g.members)) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const old = before.get(m.id);
      if (!old) continue;
      const send = (type: TrackerEvent['type'], text: string) => opts.onEvent({ relayId: server.relayId, type, text });
      if (old.name !== m.name) send('rename', `Namenswechsel: ${old.name} → ${m.name} (${label(m.id)})`);
      if (!old.online && m.online) send('login', `Login: ${m.name} (${label(m.id)})`);
      if (old.online && !m.online) {
        const length = old.since !== null && m.lastSeen !== null ? ` nach ${span(m.lastSeen - old.since)}` : '';
        send('logout', `Logout: ${m.name} (${label(m.id)})${length}`);
      }
    }
  }

  async function tick(force = false): Promise<void> {
    const c = config();
    const make = opts.api;
    if (stopped || !c || !make) return;
    if (c.via === 'steam') void accountTick();
    void playersTick();
    if (busy) {
      if (force) again = true;
      return;
    }
    const t = now();
    if (t < pausedUntil) return;
    const relay = relayOf(c);
    // ein anderer aktiver Rust-Server (RCP-0053): dessen Liste gleich holen
    if (!force && relay === listTried && t >= lastFetch && t - lastFetch < POLL_MS) return;
    busy = true;
    lastFetch = t;
    listTried = relay;
    const mine = generation;
    const api = make(c.address, c.token);
    try {
      const cached = current()!;
      if (cached.infoAt === null || t - cached.infoAt >= INFO_MS || t < cached.infoAt) {
        const info = await api.info();
        if (mine !== generation || stopped) return;
        cached.info = info;
        cached.infoAt = now();
      }
      // per Steam ohne aktiven Rust-Server gibt es keine Liste (sie gilt je Rust-Server)
      if (relay === undefined) {
        saveCache();
        recovered();
        return;
      }
      const list = relay === null ? await api.tracker() : await api.tracker(relay);
      if (mine !== generation || stopped) return;
      const at = now();
      cached.list = list;
      cached.listAt = at;
      cached.relay = relay;
      saveCache();
      recovered();
      if (relay !== null && noReport === relay) {
        noReport = undefined;
        forcedReport = undefined;
      }
      announce(list, at, relay);
    } catch (e) {
      if (mine === generation && !stopped) failed(e);
    } finally {
      busy = false;
      if (!stopped) onChange();
      if (again) {
        again = false;
        void tick(true);
      }
    }
  }

  /**
   * Eine Änderung am Server für den Rust-Server der Liste (`relay`, RCP-0053; `null` bei Token von Hand); danach gleich
   * die Liste neu.
   */
  async function change<R extends { result: string; text: string }>(
    run: (api: CompanionApi, relay: string | null) => Promise<R>,
    notFound: string,
  ): Promise<ActionResult> {
    const c = config();
    const make = opts.api;
    if (!c || !make) return bad(OFF);
    const relay = relayOf(c);
    if (relay === undefined) return bad(NO_SERVER_TEXT);
    if (now() < pausedUntil) return bad(problemText(new CompanionError('limited')));
    const mine = generation;
    try {
      const r = await run(make(c.address, c.token), relay);
      if (mine !== generation || stopped) return bad(CHANGED);
      log('companion', `Änderung am Server: ${r.result}`);
      void tick(true);
      return { ok: true, text: upper(r.text) };
    } catch (e) {
      if (mine !== generation || stopped) return bad(CHANGED);
      if (refusedAs(e, 'no_report') && relay !== null) {
        missingReport(relay);
        onChange();
        return bad(`${NO_REPORT_TEXT} Die App meldet dein Team, sobald sie mit Rust+ verbunden ist.`);
      }
      if (refusedAs(e, 'no_steam_key')) return bad(NO_STEAM_KEY);
      // Nacharbeit RCP-0053: fremde Einträge ohne frische Team-Beziehung bleiben unberührt; der Text nennt den Besitzer
      if (refusedAs(e, 'stale_team') && e instanceof CompanionError && e.detail.text) {
        return bad(`${upper(e.detail.text)}.`);
      }
      if (e instanceof CompanionError && e.kind === 'refused') {
        void tick(true);
        return bad(e.detail.code === 'not_found' && notFound ? notFound : problemText(e));
      }
      // Grenze für Änderungen (eigener Eimer am Server): der Abruf der Liste ist davon nicht betroffen
      if (e instanceof CompanionError && e.kind === 'limited') {
        return bad('Der Companion-Server nimmt gerade keine weiteren Änderungen an. Bitte kurz warten.');
      }
      // Tracken per Name oder ID fragt am Server Battlemetrics und kann länger dauern als die Frist der App
      if (e instanceof CompanionError && e.kind === 'timeout') {
        void tick(true);
        return bad(
          'Der Companion-Server hat nicht rechtzeitig geantwortet. Ob die Änderung angekommen ist, zeigt die Liste nach dem nächsten Abruf.',
        );
      }
      failed(e);
      onChange();
      return bad(problemText(e));
    }
  }

  const trackOn = (ref: string, group: string) =>
    change((api, relay) => (relay === null ? api.track(ref, group) : api.track(ref, group, relay)), '');

  const remote: TrackerRemote = {
    on: () => config() !== undefined,
    bmId: () =>
      listState()?.list.battlemetrics.server?.id ??
      (config()?.via === 'steam' ? null : (current()?.info?.battlemetrics.server?.id ?? null)),
    track: trackOn,
  };

  /**
   * Liste des Servers mit Zeiten in der eigenen Uhr (der Stand des Servers zählt ab unserer Antwort); nur, wenn sie
   * zum Rust-Server der Sicht gehört (RCP-0053) und der Server sie gerade nicht verweigert
   */
  function listState(): { list: CompanionList; at: number | null; fetchedAt: number } | undefined {
    const cfg = config();
    const c = current();
    if (!cfg || !c?.list || c.listAt === null) return undefined;
    if (waitingOf(cfg) !== null || c.relay !== relayOf(cfg)) return undefined;
    const at = c.list.at === null ? null : c.listAt - (c.list.ageMs ?? 0);
    return { list: c.list, at, fetchedAt: c.listAt };
  }

  /** Online-Liste und Zuordnung vom Server (RCP-0053): nur per Steam, nur solange die Ansicht offen ist, 60 s */
  async function playersTick(force = false): Promise<void> {
    const c = config();
    const make = opts.api;
    if (stopped || !c || !make || playersBusy || c.via !== 'steam') return;
    const relay = relayOf(c);
    const t = now();
    if (!relay || waitingOf(c) !== null || t < pausedUntil) return;
    if (t - viewedAt > VIEWING_MS || t < viewedAt) return;
    const api = make(c.address, c.token);
    if (!api.players) return;
    const fresh = players?.relay === relay && t >= playersAt && t - playersAt < (force ? OPEN_MIN_MS : PLAYERS_MS);
    if (fresh) return;
    playersBusy = true;
    playersAt = t;
    const mine = generation;
    try {
      const value = await api.players(relay);
      if (mine !== generation || stopped) return;
      players = { relay, value, at: now() };
      playersProblem = null;
      if (api.bm) {
        const bm = await api.bm(relay);
        if (mine !== generation || stopped) return;
        observed = { relay, value: bm.observed };
      }
    } catch (e) {
      if (mine !== generation || stopped) return;
      if (refusedAs(e, 'no_report')) missingReport(relay);
      playersProblem = refusedAs(e, 'no_report') ? null : `Online-Liste nicht geladen: ${problemText(e)}`;
      if (e instanceof CompanionError && e.kind === 'limited') {
        pausedUntil = Math.max(pausedUntil, now() + (e.detail.retryMs ?? POLL_MS));
      }
    } finally {
      playersBusy = false;
      if (!stopped) onChange();
    }
  }

  /** Gruppen, in denen ein Spieler in der laufenden Liste steht */
  const groupsOf = (id: string): string[] =>
    (listState()?.list.groups ?? []).filter((g) => g.members.some((m) => m.id === id)).map((g) => g.name);

  /** Legt die Kandidaten ab (nur daraus trackt `pick`) und baut die Antwort */
  function offer(via: 'steamName' | 'name', name: string, found: CompanionCandidate[], text: string): TrackerAddResult {
    lookup = { ids: new Set(found.map((x) => x.id)), at: now(), generation };
    const candidates: TrackerCandidate[] = found.slice(0, CANDIDATES_MAX).map((x) => ({
      id: x.id,
      name: x.name,
      online: x.online,
      lastSeen: null,
      groups: groupsOf(x.id),
    }));
    let note: string;
    if (via === 'steamName') {
      note =
        candidates.length > 0
          ? `Der Companion-Server hat zum Steam-Namen „${name}“ diese Spieler auf dem Battlemetrics-Server gefunden. Bitte den richtigen wählen.`
          : `Unter dem Steam-Namen „${name}“ hat der Companion-Server auf dem Battlemetrics-Server niemanden gefunden. Vielleicht heißt der Spieler im Spiel anders: dann nach dem Namen im Spiel suchen.`;
    } else {
      note =
        candidates.length > 0
          ? `Companion-Server: ${upper(text)}. Namen sind nicht eindeutig; bitte den richtigen wählen.`
          : `Kein Spieler mit „${name}“ im Namen gefunden.`;
    }
    return { ok: true, tracked: false, lookup: { via, name, note, candidates, max: CANDIDATES_MAX } };
  }

  type ViewSettings = { showTeam: boolean; adoptDismissed: boolean };
  const viewSettings = (): ViewSettings => {
    const raw = store.read<unknown>(VIEW_KEY, null) as Partial<ViewSettings> | null;
    return {
      showTeam: !(raw && typeof raw === 'object' && raw.showTeam === false),
      adoptDismissed: !!raw && typeof raw === 'object' && raw.adoptDismissed === true,
    };
  };
  const saveView = (patch: Partial<ViewSettings>) => store.write(VIEW_KEY, { ...viewSettings(), ...patch });
  const localEntries = () => opts.local?.() ?? [];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** Spieler der eigenen Liste nacheinander am Server anlegen; wartet bei Grenzen des Servers (`Retry-After`) */
  async function runAdopt(c: Config, relay: string, entries: { id: string; group: string }[]): Promise<void> {
    const api = opts.api!(c.address, c.token);
    const mine = generation;
    let added = 0;
    let already = 0;
    let failedCount = 0;
    let aborted = false;
    adopting = { done: 0, total: entries.length };
    onChange();
    try {
      for (const e of entries) {
        if (mine !== generation || stopped) {
          aborted = true;
          break;
        }
        let waited = 0;
        for (;;) {
          try {
            const r = await api.track(e.id, e.group, relay);
            if (r.result === 'already') already++;
            else added++;
            break;
          } catch (err) {
            if (err instanceof CompanionError && err.kind === 'limited' && waited < ADOPT_WAIT_MAX_MS) {
              const wait = Math.min(err.detail.retryMs ?? 6_000, ADOPT_WAIT_MAX_MS);
              waited += wait;
              await sleep(wait);
              if (mine !== generation || stopped) break;
              continue;
            }
            if (err instanceof CompanionError && (err.kind === 'unauthorized' || refusedAs(err, 'no_report'))) {
              aborted = true;
            }
            failedCount++;
            break;
          }
        }
        if (aborted) break;
        adopting = { done: adopting!.done + 1, total: entries.length };
        onChange();
      }
    } finally {
      adopting = undefined;
    }
    if (mine !== generation || stopped) return;
    const rest = entries.length - added - already - failedCount;
    adoptResult = `${added} übernommen, ${already} schon vorhanden, ${failedCount + rest} fehlgeschlagen.${aborted ? ' Abgebrochen; „Übernehmen“ versucht die übrigen erneut.' : ''}`;
    log(
      'companion',
      `Lokale Liste übernommen: ${added} neu, ${already} vorhanden, ${failedCount + rest} fehlgeschlagen`,
    );
    // einmaliges Angebot: nach einer vollständigen Übernahme nicht mehr fragen
    if (!aborted) saveView({ adoptDismissed: true });
    void tick(true);
    onChange();
  }

  return {
    configured: () => config() !== undefined,
    mode: () => config()?.via ?? 'off',

    state(): CompanionState {
      const c = config();
      const cached = current();
      const info = cached?.info ?? null;
      return {
        available: opts.api !== undefined,
        configured: c !== undefined,
        address: c?.address ?? null,
        device: info?.device ?? null,
        version: info?.version ?? null,
        piscord: info?.piscord ?? null,
        server: info?.server ?? null,
        bm: info ? info.battlemetrics : null,
        missing: info?.missing ?? [],
        checkedAt:
          cached && (cached.infoAt !== null || cached.listAt !== null)
            ? Math.max(cached.infoAt ?? 0, cached.listAt ?? 0)
            : null,
        problem: c ? problem : null,
        rejected: c !== undefined && rejected,
        login: {
          busy: loginBusy,
          joinCode: pendingNow() ? { attemptsLeft: pending!.attemptsLeft, text: pending!.text } : null,
          address: pendingNow() ? pending!.address : null,
        },
        account: c ? accountState(c) : null,
      };
    },

    async set(rawAddress, rawToken) {
      const make = opts.api;
      if (!make) return bad('Der Companion-Server steht in dieser App nicht zur Verfügung.');
      const parsed = parseCompanionAddress(rawAddress);
      if (!parsed.ok) return bad(parsed.text);
      const token = rawToken.trim();
      if (!COMPANION_TOKEN_RE.test(token)) {
        return bad('Das ist kein Geräte-Token: 16 bis 400 Zeichen ohne Leerzeichen, so wie „token add“ es ausgibt.');
      }
      if (checking) return bad('Eine Prüfung läuft bereits.');
      checking = true;
      const before = generation;
      let info: CompanionInfo;
      try {
        info = await make(parsed.address, token).info();
      } catch (e) {
        log('companion', `Server nicht übernommen: ${kindOf(e)}`);
        if (e instanceof CompanionError && e.kind === 'unauthorized') {
          return bad('Der Companion-Server lehnt das Geräte-Token ab. Bitte das Token prüfen; nichts gespeichert.');
        }
        if (e instanceof CompanionError && e.kind === 'refused') {
          return bad('Unter dieser Adresse antwortet kein passender Companion-Server. Nichts gespeichert.');
        }
        return bad(`${problemText(e)} Nichts gespeichert.`);
      } finally {
        checking = false;
      }
      // Nacharbeit RCP-0053: ein Token einer Steam-Anmeldung braucht `relay` und die Team-Meldung der Anmeldung per
      // Steam; von Hand eingetragen ginge beides nicht. Statt es halb zu unterstützen: klar ablehnen.
      const account = make(parsed.address, token) as CompanionApi & Partial<CompanionAccountApi>;
      if (account.me) {
        const me = await account.me().catch(() => undefined);
        if (me?.steamId) {
          return bad(
            'Dieses Token gehört zu einer Anmeldung per Steam. Bitte „Mit Steam anmelden“ nutzen; von Hand eingetragen gehen nur Token der Kommandozeile („token add“). Nichts gespeichert.',
          );
        }
      }
      if (stopped) return bad('Die App wird beendet.');
      if (generation !== before) return bad('Der Server wurde inzwischen geändert und deshalb nicht gespeichert.');
      generation++;
      store.write(SECRET_KEY, { address: parsed.address, token, via: 'token' });
      // ein ersetztes Token soll nicht im WAL stehen bleiben
      scrub();
      cache = {
        address: parsed.address,
        info,
        infoAt: now(),
        list: null,
        listAt: null,
        relay: null,
      };
      saveCache();
      previous = undefined;
      problem = null;
      problemKind = null;
      rejected = false;
      pausedUntil = -Infinity;
      lastFetch = -Infinity;
      pending = undefined;
      resetAccount();
      log('companion', 'Server hinterlegt');
      void tick(true);
      onChange();
      return {
        ok: true,
        text: `Companion-Server geprüft und hinterlegt (Gerät „${info.device}“, Version ${info.version}).`,
      };
    },

    remove: removeAll,

    async check() {
      const c = current();
      if (!c) return bad(OFF);
      c.infoAt = null;
      lastMe = -Infinity;
      lastView = -Infinity;
      // „Jetzt abfragen“ ist eine Nutzeraktion: ein abgelehntes Token wird erneut versucht; die Pause der Team-Meldung
      // (Grenze des Servers, Fehler) bleibt
      authPause = { until: -Infinity, fails: authPause.fails };
      pausedUntil = Math.min(pausedUntil, now());
      await tick(true);
      return problem ? bad(problem) : { ok: true, text: 'Companion-Server erreichbar.' };
    },

    tick,
    remote,

    trackerState(local, open, viewing = false) {
      const c = config();
      if (!c) return local;
      const t = now();
      if (open || viewing) viewedAt = t;
      if (open && (t < lastFetch || t - lastFetch >= OPEN_MIN_MS)) void tick(true);
      else if (open) void playersTick(true);
      const relay = relayOf(c);
      const waitingCode = waitingOf(c);
      const s = listState();
      const info = current()?.info ?? null;
      const list = s?.list;
      const view = viewSettings();
      const steam = c.via === 'steam';
      let hidden = 0;
      const groups = (list?.groups ?? [])
        .map((g) => ({
          key: g.key,
          name: g.name,
          members: g.members
            .filter((m) => {
              // „Einträge von Teammitgliedern zeigen“ aus: nur Spieler, die (auch) ein eigener Eintrag sind
              const keep = view.showTeam || m.owner === null || m.owner === 'self';
              if (!keep) hidden++;
              return keep;
            })
            .map((m): TrackerMember => ({
              id: m.id,
              name: m.name,
              online: m.online,
              since: m.online ? m.since : null,
              known: m.sinceKnown,
              lastSeen: m.lastSeen,
              lastLogin: m.lastLogin ?? (m.online ? m.since : null),
              weekMs: m.weekMs,
              steamId: null,
              owner: m.owner,
              owners: m.owners,
              origin: m.origin,
            })),
        }))
        .filter((g) => g.members.length > 0);
      const online = new Map<string, TrackerOnline>();
      for (const g of groups) {
        for (const m of g.members) {
          if (!m.online || m.since === null) continue;
          const known = online.get(m.id);
          if (known) known.groups.push(g.name);
          else online.set(m.id, { id: m.id, name: m.name, since: m.since, known: m.known, groups: [g.name] });
        }
      }
      const at = s?.at ?? null;
      const bm = list?.battlemetrics.server ?? (steam ? null : (info?.battlemetrics.server ?? null));
      // fehlt dem Server etwas für diese Liste? Per Steam aus der Liste selbst (der Stand `/info` gilt dem Bot)
      const missing = steam
        ? list
          ? !list.battlemetrics.enabled
            ? (['battlemetrics'] as const)
            : !list.battlemetrics.server
              ? (['bmServer'] as const)
              : []
          : []
        : (info?.missing ?? []);
      const p = steam && relay && players?.relay === relay && waitingCode === null ? players : undefined;
      const pAt = p === undefined || p.value.at === null ? null : p.at - (p.value.ageMs ?? 0);
      const api = opts.api?.(c.address, c.token);
      const entries = localEntries().length;
      return {
        ...local,
        mapping: bm ? { bmId: bm.id, name: bm.name } : null,
        at,
        stale: (list?.stale ?? false) || (at !== null && t - at > STALE_MS),
        reason: list ? list.reason : null,
        online: [...online.values()].sort((a, b) => a.since - b.since),
        groups,
        tracked: new Set(groups.flatMap((g) => g.members.map((m) => m.id))).size,
        maxTracked: MAX_ENTRIES,
        remote: {
          address: c.address,
          fetchedAt: s?.fetchedAt ?? null,
          serverAt: list?.at ?? null,
          problem,
          rejected,
          server: steam ? (list?.server ?? opts.active()?.name ?? null) : (info?.server ?? null),
          missing: [...missing],
          truncated: list?.truncated ?? false,
          via: c.via,
          waiting:
            waitingCode === 'no_server'
              ? NO_SERVER_TEXT
              : waitingCode === 'no_report'
                ? `${NO_REPORT_TEXT} ${planProblem(c) ?? reportProblem ?? 'Die App meldet dein Team gerade; die Liste erscheint danach von selbst.'}`
                : null,
          waitingCode,
          showTeam: view.showTeam,
          hidden,
          groupEdit: typeof api?.renameGroup === 'function' && typeof api.removeGroup === 'function',
          players:
            steam && typeof api?.players === 'function'
              ? {
                  at: pAt,
                  stale: (p?.value.stale ?? false) || (pAt !== null && t - pAt > STALE_MS),
                  reason: p ? p.value.reason : null,
                  online: (p?.value.players ?? []).map((x) => ({
                    id: x.id,
                    name: x.name,
                    since: x.since ?? pAt ?? t,
                    known: x.since !== null && x.sinceKnown,
                    groups: x.groups,
                  })),
                  total: p?.value.total ?? 0,
                  truncated: p?.value.truncated ?? false,
                  fetchedAt: p?.at ?? null,
                  problem: playersProblem,
                }
              : null,
          observed: steam && relay && observed?.relay === relay ? observed.value : null,
          adopt:
            steam && (adopting || adoptResult || (entries > 0 && !view.adoptDismissed))
              ? {
                  entries,
                  running: adopting !== undefined,
                  done: adopting?.done ?? 0,
                  result: adoptResult,
                  // Nacharbeit RCP-0053: Zielserver der Übernahme (aktiver Rust-Server der App)
                  target: opts.active()?.name ?? null,
                }
              : null,
        },
      };
    },

    async history(playerId) {
      const c = config();
      const make = opts.api;
      if (!c || !make) return null;
      const relay = relayOf(c);
      if (relay === undefined) return null;
      const t = now();
      const known = listState()
        ?.list.groups.flatMap((g) => g.members)
        .find((m) => m.id === playerId);
      // Antwort eines inzwischen ersetzten oder entfernten Servers: zeigt nichts davon und berührt den neuen nicht
      const mine = generation;
      const gone = () => mine !== generation || stopped;
      const unavailable = (text: string): TrackerHistory => ({
        id: playerId,
        name: known?.name ?? `Spieler ${playerId}`,
        keepDays: KEEP_DAYS,
        source: 'server',
        problem: text,
        ...aggregate([], t, opts.offset),
      });
      try {
        const api = make(c.address, c.token);
        const h = relay === null ? await api.history(playerId) : await api.history(playerId, undefined, relay);
        if (gone()) return unavailable(CHANGED);
        const reason = h.sections.length === 0 && h.reason ? { problem: `Companion-Server: ${upper(h.reason)}` } : {};
        return {
          id: playerId,
          name: h.name,
          keepDays: h.keepDays,
          source: 'server',
          ...reason,
          ...aggregate(h.sections, now(), opts.offset),
        };
      } catch (e) {
        if (gone()) return unavailable(CHANGED);
        if (e instanceof CompanionError && e.kind === 'refused' && e.detail.code === 'not_found') return null;
        if (e instanceof CompanionError && e.kind === 'unauthorized') {
          failed(e);
          onChange();
        }
        return unavailable(`Verlauf nicht geladen: ${problemText(e)}`);
      }
    },

    track: trackOn,
    untrack: (playerId) =>
      change(
        (api, relay) => (relay === null ? api.untrack(playerId) : api.untrack(playerId, relay)),
        'Der Spieler ist am Companion-Server nicht (mehr) getrackt.',
      ),
    regroup: (playerId, group) =>
      change(
        (api, relay) => (relay === null ? api.regroup(playerId, group) : api.regroup(playerId, group, relay)),
        'Der Spieler ist am Companion-Server nicht (mehr) getrackt.',
      ),

    async add(raw, group) {
      const c = config();
      const make = opts.api;
      if (!c || !make) return bad(OFF);
      if (printable(group, 200).length > 32 || group.includes('"')) {
        return bad('Gruppenname: höchstens 32 Zeichen, ohne Anführungszeichen.');
      }
      const vanity = parseVanity(raw);
      const input = vanity ? null : classifyInput(raw);
      if (input?.kind === 'bad') return bad(input.text);
      const relay = relayOf(c);
      if (relay === undefined) return bad(NO_SERVER_TEXT);
      const api = make(c.address, c.token);
      const mine = generation;
      // SteamID64 und Steam-Adressen (RCP-0053): nur per Steam angemeldet, über den Schlüssel des Servers
      if (vanity || input?.kind === 'steam') {
        if (relay === null || !api.resolve) {
          return bad('Mit einem Token von Hand löst der Companion-Server keine SteamIDs auf.');
        }
        if (vanity && vanity.name === null) {
          return bad(
            'Das ist keine Steam-Adresse der Form …/id/<Name>: Der Name hat 2 bis 32 Zeichen aus Buchstaben, Ziffern, „_“ und „-“.',
          );
        }
        const steamInput = vanity ? `steamcommunity.com/id/${vanity.name}` : (input as { steamId: string }).steamId;
        try {
          const r = await api.resolve(steamInput, relay);
          if (mine !== generation || stopped) return bad(CHANGED);
          return offer('steamName', r.name, r.candidates, r.text);
        } catch (e) {
          if (mine !== generation || stopped) return bad(CHANGED);
          if (refusedAs(e, 'no_steam_key')) return bad(NO_STEAM_KEY);
          if (refusedAs(e, 'not_found')) {
            return bad('Steam kennt dieses Profil nicht (oder es hat keinen Namen). Bitte die Eingabe prüfen.');
          }
          if (refusedAs(e, 'no_report')) {
            missingReport(relay);
            onChange();
            return bad(`${NO_REPORT_TEXT} Die App meldet dein Team, sobald sie mit Rust+ verbunden ist.`);
          }
          if (refusedAs(e, 'rate_limited')) return bad('Zu viele Suchen in kurzer Zeit. Bitte eine Minute warten.');
          if (refusedAs(e, 'limited') || (e instanceof CompanionError && e.kind === 'limited')) {
            return bad('Steam oder der Companion-Server begrenzt gerade die Anfragen. Bitte später erneut versuchen.');
          }
          return bad(problemText(e));
        }
      }
      const ref = input!.kind === 'bm' ? input!.id : (input as { name: string }).name;
      try {
        const r = relay === null ? await api.track(ref, group) : await api.track(ref, group, relay);
        if (mine !== generation || stopped) return bad(CHANGED);
        log('companion', `Änderung am Server: ${r.result}`);
        void tick(true);
        return { ok: true, tracked: true, text: upper(r.text) };
      } catch (e) {
        if (mine !== generation || stopped) return bad(CHANGED);
        // mehrdeutiger Name (RCP-0053): Kandidaten zur Auswahl, getrackt wird erst die gewählte BM-ID
        if (refusedAs(e, 'ambiguous') && e instanceof CompanionError && e.detail.candidates) {
          return offer('name', ref, e.detail.candidates, e.detail.text ?? '');
        }
        if (refusedAs(e, 'no_report') && relay !== null) {
          missingReport(relay);
          onChange();
          return bad(`${NO_REPORT_TEXT} Die App meldet dein Team, sobald sie mit Rust+ verbunden ist.`);
        }
        if (refusedAs(e, 'rate_limited')) return bad('Zu viele Suchen in kurzer Zeit. Bitte eine Minute warten.');
        if (e instanceof CompanionError && e.kind === 'limited') {
          return bad('Der Companion-Server nimmt gerade keine weiteren Änderungen an. Bitte kurz warten.');
        }
        if (e instanceof CompanionError && e.kind === 'timeout') {
          void tick(true);
          return bad(
            'Der Companion-Server hat nicht rechtzeitig geantwortet. Ob die Änderung angekommen ist, zeigt die Liste nach dem nächsten Abruf.',
          );
        }
        if (e instanceof CompanionError && e.kind === 'refused') return bad(problemText(e));
        failed(e);
        onChange();
        return bad(problemText(e));
      }
    },

    offered(playerId) {
      const t = now();
      return (
        lookup !== undefined &&
        lookup.generation === generation &&
        t >= lookup.at &&
        t - lookup.at <= LOOKUP_KEEP_MS &&
        lookup.ids.has(playerId)
      );
    },

    async pick(playerId, group) {
      const t = now();
      const fresh = lookup && lookup.generation === generation && t >= lookup.at && t - lookup.at <= LOOKUP_KEEP_MS;
      if (!lookup || !fresh || !lookup.ids.has(playerId)) {
        return bad('Dieser Spieler stammt nicht aus der letzten Suche. Bitte erneut suchen.');
      }
      return trackOn(playerId, group);
    },

    renameGroup(key, name) {
      const c = config();
      if (c && !opts.api?.(c.address, c.token).renameGroup) return Promise.resolve(bad(NOT_HERE));
      return change(
        (api, relay) => (relay === null ? api.renameGroup!(key, name) : api.renameGroup!(key, name, relay)),
        'Diese Gruppe gibt es am Companion-Server nicht (mehr).',
      );
    },
    removeGroup(key) {
      const c = config();
      if (c && !opts.api?.(c.address, c.token).removeGroup) return Promise.resolve(bad(NOT_HERE));
      return change(
        (api, relay) => (relay === null ? api.removeGroup!(key) : api.removeGroup!(key, relay)),
        'Diese Gruppe gibt es am Companion-Server nicht (mehr).',
      );
    },

    async searchBm(query) {
      const c = config();
      const make = opts.api;
      if (!c || !make || c.via !== 'steam') return bad(NO_MAPPING_TOKEN);
      const relay = relayOf(c);
      if (!relay) return bad(NO_SERVER_TEXT);
      const api = make(c.address, c.token);
      if (!api.bmSearch) return bad(NO_MAPPING_TOKEN);
      const q = printable(query, 100);
      if (q.length < 3) return bad('Bitte mindestens 3 Zeichen des Servernamens eingeben.');
      try {
        const hits = await api.bmSearch(relay, q);
        return { ok: true, servers: hits.slice(0, 20) };
      } catch (e) {
        if (refusedAs(e, 'no_report')) missingReport(relay);
        if (refusedAs(e, 'rate_limited')) return bad('Zu viele Suchen in kurzer Zeit. Bitte eine Minute warten.');
        return bad(problemText(e));
      }
    },

    async assignBm(ref) {
      const c = config();
      const make = opts.api;
      if (!c || !make || c.via !== 'steam') return bad(NO_MAPPING_TOKEN);
      const relay = relayOf(c);
      if (!relay) return bad(NO_SERVER_TEXT);
      const api = make(c.address, c.token);
      if (!api.setBm) return bad(NO_MAPPING_TOKEN);
      const text = printable(ref, 200);
      if (!/^\d{1,12}$/.test(text) && !/battlemetrics\.com\/servers\/rust\/\d{1,12}/i.test(text)) {
        return bad('Das ist keine Battlemetrics-Server-ID und keine Adresse …/servers/rust/<ID>.');
      }
      const mine = generation;
      try {
        const server = await api.setBm(relay, text);
        if (mine !== generation || stopped) return bad(CHANGED);
        log('companion', 'Battlemetrics-Zuordnung am Server geändert');
        playersAt = -Infinity;
        void tick(true);
        return {
          ok: true,
          text: `Zugeordnet: ${server.name} (ID ${server.id}). Gilt für alle auf diesem Rust-Server.`,
        };
      } catch (e) {
        if (mine !== generation || stopped) return bad(CHANGED);
        if (refusedAs(e, 'not_found')) return bad('Battlemetrics kennt diesen Server nicht.');
        if (refusedAs(e, 'no_report')) missingReport(relay);
        if (e instanceof CompanionError && e.kind === 'limited') {
          return bad('Der Companion-Server nimmt gerade keine weiteren Änderungen an. Bitte kurz warten.');
        }
        return bad(problemText(e));
      }
    },

    setShowTeam(on) {
      saveView({ showTeam: on });
      onChange();
      return {
        ok: true,
        text: on ? 'Einträge von Teammitgliedern werden gezeigt.' : 'Nur noch eigene Einträge werden gezeigt.',
      };
    },

    async adopt() {
      const c = config();
      if (!c || c.via !== 'steam' || !opts.api) return bad('Nur per Steam angemeldet möglich.');
      const relay = relayOf(c);
      if (!relay) return bad(NO_SERVER_TEXT);
      if (waitingOf(c) === 'no_report') return bad(`${NO_REPORT_TEXT} Erst danach lässt sich die Liste übernehmen.`);
      if (adopting) return bad('Die Übernahme läuft bereits.');
      // nur BM-Spieler-ID und Gruppenname, je Spieler und Gruppe einmal; der Verlauf bleibt lokal
      const seen = new Set<string>();
      const entries = localEntries().filter((e) => {
        const key = `${e.id}|${e.group.toLowerCase()}`;
        if (!/^\d{1,12}$/.test(e.id) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (entries.length === 0) return bad('Die eigene Liste der App ist leer.');
      adoptResult = null;
      void runAdopt(c, relay, entries);
      return {
        ok: true,
        text: `Übernahme gestartet: ${entries.length} ${entries.length === 1 ? 'Eintrag' : 'Einträge'}, nacheinander (der Server begrenzt Änderungen, das kann einige Minuten dauern).`,
      };
    },

    dismissAdopt() {
      saveView({ adoptDismissed: true });
      adoptResult = null;
      onChange();
      return { ok: true, text: 'Das Angebot erscheint nicht mehr. Die eigene Liste der App bleibt gespeichert.' };
    },

    alarmLines(relayId, at) {
      current();
      const server = sameServer();
      const s = listState();
      // nur, wenn die Liste zu diesem Rust-Server gehört (per Steam über `relay`, sonst gleicher Name)
      if (!server || server.relayId !== relayId || !s) return [];
      if (!s.list.battlemetrics.server) return [];
      if (s.at === null || s.list.stale || now() - s.at > STALE_MS) return ['Battlemetrics: keine aktuellen Daten'];
      const parts: string[] = [];
      for (const g of s.list.groups) {
        const here = g.members.filter((m) => m.online && m.since !== null).sort((a, b) => a.since! - b.since!);
        if (here.length === 0) continue;
        const names = here.map((m) => `${m.name} (${m.sinceKnown ? '' : 'mind. '}${span(at - m.since!)})`).join(', ');
        parts.push(`${g.name} ${here.length} von ${g.total}: ${names}`);
      }
      const lines = [`Getrackte Gegner online: ${parts.length ? parts.join('; ') : 'keine'}`];
      const recent = new Map<string, { name: string; since: number }>();
      for (const m of s.list.groups.flatMap((g) => g.members)) {
        if (m.online && m.sinceKnown && m.since !== null && m.since >= at - RECENT_LOGIN_MS && m.since <= at) {
          recent.set(m.id, { name: m.name, since: m.since });
        }
      }
      const sorted = [...recent.values()].sort((a, b) => b.since - a.since);
      if (sorted.length > 0)
        lines.push(`Zuletzt eingeloggt: ${sorted.map((p) => `${p.name} ${hhmm(p.since)}`).join(', ')}`);
      return lines;
    },

    trackedPlayers() {
      const seen = new Map<string, string>();
      for (const m of listState()?.list.groups.flatMap((g) => g.members) ?? [])
        if (!seen.has(m.id)) seen.set(m.id, m.name);
      return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    },

    async login(rawAddress, rawDevice, rawJoinCode) {
      const ports = opts.login;
      if (!ports || !opts.api) return bad('Die Anmeldung per Steam steht in dieser App nicht zur Verfügung.');
      if (loginBusy) return bad('Eine Anmeldung läuft bereits.');
      const parsed = parseCompanionAddress(rawAddress);
      if (!parsed.ok) return bad(parsed.text);
      if (config()?.via === 'steam') return bad('Du bist bereits per Steam angemeldet. Bitte zuerst abmelden.');
      const device = printable(rawDevice, 32) || DEFAULT_DEVICE;
      const joinCode = rawJoinCode.trim();
      if (joinCode.length > 128) return bad('Der Beitrittscode ist zu lang.');
      pending = undefined;
      loginBusy = 'window';
      onChange();
      const before = generation;
      try {
        let offered: { steam: boolean };
        try {
          offered = await ports.public(parsed.address).auth();
        } catch (e) {
          log('companion', `Anmeldung nicht möglich: ${kindOf(e)}`);
          return bad(`${problemText(e)} Nicht angemeldet.`);
        }
        if (stopped) return bad('Die App wird beendet.');
        if (!offered.steam) return bad(NO_STEAM);
        // Prüfwert: 32 Zufallsbytes, nur im Speicher; an den Server geht erst sein Hash, beim Einlösen er selbst
        const verifier = randomBytes(32).toString('base64url');
        const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
        log('companion', 'Anmeldung per Steam gestartet');
        // der Vorgang am Server gilt 10 min ab dem Start im Fenster, nicht ab dem Einlösen
        const started = now();
        const state = await ports.window(parsed.address, steamStartUrl(parsed.address, challenge));
        if (stopped) return bad('Die App wird beendet.');
        if (state === null) return bad('Anmeldung abgebrochen (Fenster geschlossen).');
        if (generation !== before) return bad(CHANGED);
        loginBusy = 'redeem';
        onChange();
        return await redeem({ address: parsed.address, state, verifier, device, at: started, generation }, joinCode);
      } finally {
        loginBusy = null;
        onChange();
      }
    },

    async joinCode(raw) {
      if (!pendingNow()) {
        pending = undefined;
        return bad('Keine Anmeldung offen (oder abgelaufen). Bitte erneut mit Steam anmelden.');
      }
      if (loginBusy) return bad('Eine Anmeldung läuft bereits.');
      const code = raw.trim();
      if (!code)
        return {
          ok: false,
          text: 'Bitte den Beitrittscode eingeben.',
          joinCode: { attemptsLeft: pending!.attemptsLeft },
        };
      if (code.length > 128) return bad('Der Beitrittscode ist zu lang.');
      loginBusy = 'redeem';
      onChange();
      try {
        return await redeem(pending!, code);
      } finally {
        loginBusy = null;
        onChange();
      }
    },

    cancelLogin() {
      const had = pending !== undefined;
      pending = undefined;
      onChange();
      return had ? { ok: true, text: 'Anmeldung verworfen.' } : bad('Keine Anmeldung offen.');
    },

    async logout() {
      const c = config();
      if (!c) return bad(OFF);
      if (c.via !== 'steam') return removeAll();
      const ports = opts.login;
      if (!ports) return bad('Die Anmeldung per Steam steht in dieser App nicht zur Verfügung.');
      const api = ports.account(c.address, c.token);
      const mine = generation;
      let text = 'Abgemeldet: dieses Gerät ist am Companion-Server widerrufen und das Token in der App gelöscht.';
      try {
        const id = me?.value.device.id ?? (await api.me()).device.id;
        if (mine !== generation) return bad(CHANGED);
        await api.revokeDevice(id);
      } catch (e) {
        if (mine !== generation || stopped) return bad(CHANGED);
        if ((e instanceof CompanionError && e.kind === 'unauthorized') || refusedAs(e, 'not_found')) {
          text = 'Abgemeldet. Das Gerät war am Companion-Server schon ungültig; das Token in der App ist gelöscht.';
        } else {
          log('companion', `Abmelden fehlgeschlagen: ${kindOf(e)}`);
          return bad(
            `${problemText(e)} Nicht abgemeldet: das Token bleibt in der App. Ist der Server dauerhaft weg, entferne ihn unter „Erweitert“ nur in der App (das Gerät bleibt dann am Server gültig, bis du es von einem anderen Gerät aus widerrufst).`,
          );
        }
      }
      if (mine !== generation) return bad(CHANGED);
      forget();
      log('companion', 'Abgemeldet');
      onChange();
      return { ok: true, text };
    },

    async revokeDevice(id) {
      const c = config();
      const ports = opts.login;
      if (!c || c.via !== 'steam' || !ports) return bad('Nicht per Steam angemeldet.');
      const device = me?.value.devices.find((d) => d.id === id);
      if (!device) return bad('Dieses Gerät steht nicht (mehr) in der Liste.');
      if (device.current) return bad('Das ist dieses Gerät: dafür „Abmelden“.');
      const mine = generation;
      try {
        await ports.account(c.address, c.token).revokeDevice(id);
        if (mine !== generation) return bad(CHANGED);
        log('companion', 'Anderes Gerät widerrufen');
        return { ok: true, text: `Gerät „${device.name}“ am Companion-Server widerrufen.` };
      } catch (e) {
        if (mine !== generation) return bad(CHANGED);
        if (refusedAs(e, 'not_found')) return bad('Das Gerät ist am Companion-Server nicht (mehr) aktiv.');
        if (e instanceof CompanionError && e.kind === 'limited') {
          return bad('Der Companion-Server nimmt gerade keine weiteren Änderungen an. Bitte kurz warten.');
        }
        return bad(problemText(e));
      } finally {
        if (mine === generation) {
          lastMe = -Infinity;
          void accountTick();
        }
      }
    },

    team(relayId, connectionId, members) {
      lastTeam = { relayId, connectionId, owner: opts.self?.()?.steamId, members };
      if (config()?.via === 'steam') void accountTick();
    },

    mapAccess() {
      const c = config();
      if (!c || c.via !== 'steam' || !opts.login) return undefined;
      const key = createHash('sha256').update(`${c.address}\u0000${c.token}\u0000${c.steamId}`).digest('hex');
      const owner = createHash('sha256').update(`${c.address}\u0000${c.steamId}`).digest('hex');
      return { api: opts.login.account(c.address, c.token), key: key.slice(0, 32), owner: owner.slice(0, 32) };
    },

    setupAccess() {
      const c = config();
      if (!c || !opts.api) return undefined;
      const api = opts.api(c.address, c.token);
      const { setup, setupLink, setupUnlink, setupMain, setupServer } = api;
      if (!setup || !setupLink || !setupUnlink || !setupMain || !setupServer) return undefined;
      const key = createHash('sha256').update(`${c.address}\u0000${c.token}`).digest('hex');
      return { api: api as CompanionSetupApi, key: key.slice(0, 32) };
    },

    mapNoReport(relay) {
      if (forcedMapReport === relay) return;
      forcedMapReport = relay;
      // die nächste Meldung geht auch ohne Änderung hinaus (abgelaufen oder am Server verloren)
      reported = undefined;
      void accountTick();
    },

    reportBlocker() {
      const c = config();
      return c ? planProblem(c) : OFF;
    },

    stop() {
      stopped = true;
      pending = undefined;
    },
  };
}

/** Was die Brücke vom Tracker braucht; mit Companion-Server gehen die Aufrufe an den Server (RCP-0051) */
export interface TrackerBridge {
  /** `open`: Ansicht gerade geöffnet; `viewing`: Abruf aus der offenen Ansicht (RCP-0053) */
  state(open?: boolean, viewing?: boolean): TrackerState;
  history(playerId: string): TrackerHistory | null | Promise<TrackerHistory | null>;
  setToken(token: string): Promise<ActionResult>;
  removeToken(): ActionResult;
  search(query: string): Promise<BmSearchResult>;
  assign(ref: string): Promise<ActionResult>;
  track(ref: string, group: string): Promise<ActionResult>;
  add?(input: string, group: string): Promise<TrackerAddResult>;
  pick?(playerId: string, group: string): Promise<ActionResult>;
  untrack(playerId: string, groupKey: string | null): ActionResult | Promise<ActionResult>;
  removeGroup(groupKey: string): ActionResult | Promise<ActionResult>;
  renameGroup(groupKey: string, name: string): ActionResult | Promise<ActionResult>;
  move(playerId: string, groupKey: string, toGroup: string): ActionResult | Promise<ActionResult>;
  /** RCP-0053, nur mit Companion-Server */
  setShowTeam?(on: boolean): ActionResult;
  adopt?(): Promise<ActionResult>;
  dismissAdopt?(): ActionResult;
}

/**
 * Verteilt die Aufrufe der Ansicht: ohne Companion-Server an den Tracker der App (unverändert), mit Server an den
 * Server. Der Battlemetrics-Token der App bleibt in beiden Fällen bedienbar; mit Token von Hand löst er weiter
 * SteamIDs auf (RCP-0051), per Steam angemeldet löst der Server sie auf (RCP-0053).
 */
export function trackerBridge(local: DesktopTracker, companion: DesktopCompanion): TrackerBridge {
  const on = () => companion.configured();
  const steam = () => companion.mode() === 'steam';
  const OFF_TEXT = 'Kein Companion-Server hinterlegt.';
  return {
    state: (open, viewing) =>
      on() ? companion.trackerState(local.state(), open === true, viewing === true) : local.state(),
    history: (playerId) => (on() ? companion.history(playerId) : local.history(playerId)),
    setToken: (token) => local.setToken(token),
    removeToken: () => local.removeToken(),
    search: async (query) => (on() ? companion.searchBm(query) : local.search(query)),
    assign: async (ref) => (on() ? companion.assignBm(ref) : local.assign(ref)),
    // mit Server nimmt dieser Kanal nur eine BM-Spieler-ID (Tracken aus einer Liste); Namen und SteamIDs gehen nur
    // über „Spieler hinzufügen“ (`add`)
    track: async (ref, group) =>
      on()
        ? /^\d{1,12}$/.test(ref)
          ? companion.track(ref, group)
          : { ok: false, text: 'Mit Companion-Server nimmt dieser Weg nur eine Battlemetrics-Spieler-ID.' }
        : local.track(ref, group),
    async add(input, group) {
      if (!on()) return local.add(input, group);
      // mit Token von Hand löst die App eine SteamID wie bisher mit dem eigenen Battlemetrics-Token (RCP-0051)
      const kind = classifyInput(input).kind;
      if (!steam() && (kind === 'steam' || parseVanity(input))) return local.add(input, group);
      return companion.add(input, group);
    },
    pick: (playerId, group) =>
      on() && companion.offered(playerId) ? companion.pick(playerId, group) : local.pick(playerId, group),
    untrack: (playerId, groupKey) => (on() ? companion.untrack(playerId) : local.untrack(playerId, groupKey)),
    removeGroup: (groupKey) => (on() ? companion.removeGroup(groupKey) : local.removeGroup(groupKey)),
    renameGroup: (groupKey, name) => (on() ? companion.renameGroup(groupKey, name) : local.renameGroup(groupKey, name)),
    move: (playerId, groupKey, toGroup) =>
      on() ? companion.regroup(playerId, toGroup) : local.move(playerId, groupKey, toGroup),
    setShowTeam: (value) => (on() ? companion.setShowTeam(value) : { ok: false, text: OFF_TEXT }),
    adopt: async () => (on() ? companion.adopt() : { ok: false, text: OFF_TEXT }),
    dismissAdopt: () => (on() ? companion.dismissAdopt() : { ok: false, text: OFF_TEXT }),
  };
}
