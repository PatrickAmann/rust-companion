// Zugang zur API des Companion-Servers (RCP-0051, Abschnitt D): die Endpunkte des Trackers mit dem Geräte-Token des
// Nutzers; seit RCP-0052 dazu die Anmeldung per Steam (ohne Token), eigene Geräte und die Team-Meldung. Der Server ist aus Sicht der App fremd: jede Antwort wird streng geprüft (Typen, Längen, Anzahl), Texte
// gehen durch `printable`. Das Token steht nur in der Kopfzeile `Authorization`; dieses Modul kennt kein Log und gibt
// von Fehlern nur Art, Statuscode und die Fehlerkennung des Servers weiter, nie Adresse, Token oder Meldungen von
// `fetch`. Keine Weiterleitungen (das Token ginge sonst an einen anderen Host), 10 s Frist, Antwort höchstens 1 MiB.
import { printable } from '@rust-companion/core/rustplus/ports.js';
import {
  cleanText,
  ITEM_COLORS,
  ITEM_ICONS,
  ITEM_KINDS,
  NAME_MAX as ITEM_NAME_MAX,
  NOTE_MAX,
  type ItemColor,
  type ItemIcon,
  type ItemKind,
} from '../shared/mapitems.js';
import { BASE_NAME_MAX, BASE_NOTE_MAX, CODE_LABEL_MAX, CODES_MAX } from '../shared/bases.js';

/** Version der API, die die App spricht (`api` in `/api/v1/info`) */
export const COMPANION_API = 1;
export const TIMEOUT_MS = 10_000;
/** Änderungen fragen am Server Battlemetrics (dort bis 15 s): länger warten, damit die Antwort ankommt */
export const WRITE_TIMEOUT_MS = 20_000;
/** Größte Antwort, die gelesen wird (der Server schickt höchstens 1 MiB) */
export const MAX_BYTES = 1024 * 1024 + 1024;
/** Form des Geräte-Tokens, wie die App es annimmt (der Server stellt `rc_` plus 43 Zeichen aus) */
export const COMPANION_TOKEN_RE = /^[\x21-\x7e]{16,400}$/;
/** Höchstzahlen, die eine Antwort einhalten muss (der Server hält 500 Einträge und 5000 Abschnitte ein) */
export const MAX_ENTRIES = 500;
export const MAX_GROUPS = 200;
export const MAX_SECTIONS = 5000;
const BM_ID_RE = /^\d{1,12}$/;
const NAME_MAX = 100;
const TEXT_MAX = 300;
/** Zeitpunkte: ms seit Epoche, nicht negativ, vor dem Jahr 5000 */
const TIME_MAX = 95_617_584_000_000;
const MISSING = ['rustServer', 'battlemetrics', 'bmServer'] as const;
export type CompanionMissing = (typeof MISSING)[number];

export type CompanionErrorKind =
  /** 401: Geräte-Token fehlt, falsch oder widerrufen */
  | 'unauthorized'
  /** 429: zu viele Anfragen; `retryMs` aus `Retry-After` */
  | 'limited'
  /** Netzfehler, Verbindung abgelehnt, Name unbekannt */
  | 'unreachable'
  | 'timeout'
  /** Antwort unlesbar, zu groß, falscher Typ, Weiterleitung, Inhalt passt nicht zur API */
  | 'invalid'
  /** Server spricht eine andere Version der API */
  | 'incompatible'
  /** Der Server hat die Anfrage beantwortet, aber abgelehnt (z. B. `not_found`, `ambiguous`); `code`, `text` */
  | 'refused';

export class CompanionError extends Error {
  constructor(
    readonly kind: CompanionErrorKind,
    /**
     * `attemptsLeft`: Restversuche für den Beitrittscode (RCP-0052, nur bei `join_code`); `candidates`: Auswahl bei
     * `ambiguous` (RCP-0053)
     */
    readonly detail: {
      status?: number;
      code?: string;
      text?: string;
      retryMs?: number;
      attemptsLeft?: number;
      candidates?: CompanionCandidate[];
      /** aktueller Stand bei 409 `changed` (RCP-0054) */
      item?: CompanionMapItem;
      /** aktueller Stand einer Basis bei 409 `changed` (RCP-0055) */
      base?: CompanionBase;
    } = {},
  ) {
    super(kind);
    this.name = 'CompanionError';
  }
}

export interface CompanionBmServer {
  id: string;
  name: string;
}

export interface CompanionInfo {
  version: string;
  api: number;
  /** Name des Geräte-Tokens am Server */
  device: string;
  piscord: boolean;
  /** Name des aktiven Rust-Servers am Server; `null`: keiner */
  server: string | null;
  battlemetrics: { enabled: boolean; server: CompanionBmServer | null };
  missing: CompanionMissing[];
}

export interface CompanionMember {
  id: string;
  name: string;
  online: boolean;
  since: number | null;
  sinceKnown: boolean;
  lastSeen: number | null;
  changedAt: number | null;
  /** RCP-0053: `self` oder Name des Teammitglieds; `null`: Server vor RCP-0053 */
  owner: string | null;
  /** Alle Besitzer, `self` zuerst */
  owners: string[];
  /** Herkunft des ältesten Eintrags: App, Kommandozeile, Liste des Bots (Piscord, vor RCP-0053) */
  origin: CompanionOrigin | null;
  /** Beginn der letzten Sitzung laut Verlauf des Servers; `null`: unbekannt */
  lastLogin: number | null;
  /** Online-Zeit seit `weekStart` der Liste */
  weekMs: number;
}

export type CompanionOrigin = 'app' | 'cli' | 'bot';
const ORIGINS = ['app', 'cli', 'bot'] as const;

export interface CompanionGroup {
  key: string;
  name: string;
  online: number;
  total: number;
  members: CompanionMember[];
}

export interface CompanionList {
  at: number | null;
  ageMs: number | null;
  stale: boolean;
  reason: string | null;
  battlemetrics: { enabled: boolean; server: CompanionBmServer | null };
  /** RCP-0053: gemeldeter Name des Rust-Servers der Liste; `null`: keiner oder Server vor RCP-0053 */
  server: string | null;
  groups: CompanionGroup[];
  entries: number;
  truncated: boolean;
}

/** Kandidat bei einem mehrdeutigen Namen oder einer Auflösung per Steam (RCP-0053) */
export interface CompanionCandidate {
  id: string;
  name: string;
  /** `null`: unbekannt (Treffer der Suche bei Battlemetrics) */
  online: boolean | null;
}

/** Antwort auf `POST /api/v1/tracker/resolve` (RCP-0053) */
export interface CompanionResolved {
  /** Steam-Profilname */
  name: string;
  candidates: CompanionCandidate[];
  text: string;
}

/** Antwort auf das Umbenennen oder Entfernen einer Gruppe (RCP-0053) */
export interface CompanionGroupChange {
  result: 'renamed' | 'removed';
  text: string;
  group: { key: string; name: string; players: number } | null;
}

/** Online-Liste des Battlemetrics-Servers eines Rust-Servers (`GET /api/v1/servers/<relay>/players`, RCP-0053) */
export interface CompanionPlayers {
  server: CompanionBmServer | null;
  at: number | null;
  ageMs: number | null;
  stale: boolean;
  reason: string | null;
  players: { id: string; name: string; since: number | null; sinceKnown: boolean; groups: string[] }[];
  total: number;
  truncated: boolean;
}

/** Treffer der Serversuche (`GET /api/v1/servers/<relay>/bm/search`) */
export interface CompanionBmHit {
  id: string;
  name: string;
  players: number;
  maxPlayers: number;
}

export interface CompanionSection {
  online: boolean;
  start: number;
  end: number;
}

export interface CompanionHistory {
  id: string;
  name: string;
  from: number;
  keepDays: number;
  gapMs: number;
  battlemetrics: CompanionBmServer | null;
  reason: string | null;
  sections: CompanionSection[];
  truncated: boolean;
}

export interface CompanionChange {
  result: 'tracked' | 'already' | 'untracked' | 'regrouped';
  text: string;
  player: { id: string; name: string; group: string | null } | null;
}

/** SteamID64, wie der Server sie annimmt und liefert (RCP-0052) */
export const STEAM_ID_RE = /^7656\d{13}$/;
/** Höchstzahl der Mitglieder einer Team-Meldung (wie der Server) */
export const TEAM_MEMBERS_MAX = 64;

/** Eigenes Gerät am Server (`GET /api/v1/me`, RCP-0052) */
export interface CompanionDevice {
  id: number;
  name: string;
  createdAt: number;
  lastUsed: number | null;
  /** Das Gerät, mit dem die App fragt */
  current: boolean;
}

export interface CompanionMe {
  /** `null`: Token von der Kommandozeile (kein Steam-Account) */
  steamId: string | null;
  device: { id: number; name: string };
  devices: CompanionDevice[];
  teams: { server: string; reportedAt: number; ageMs: number; valid: boolean; members: number; teammates: number }[];
  tracker: { allowed: boolean };
  /** RCP-0057: darf den Server einrichten (fehlt das Feld bei älteren Servern: nein) */
  operator: boolean;
}

export interface CompanionTeammate {
  steamId: string;
  name: string;
  lastSeen: number | null;
  /** Der Rust+-Account des Servers selbst (Bot) */
  bot: boolean;
  leader: boolean;
}

/** Stand der eigenen Team-Meldung und die Teilnehmer mit Team-Beziehung (`GET`/`PUT /api/v1/team`) */
export interface CompanionTeam {
  server: string | null;
  report: { at: number; ageMs: number; valid: boolean; members: number } | null;
  validDays: number;
  teammates: CompanionTeammate[];
}

/** Rumpf von `PUT /api/v1/team`: genau das und nichts sonst geht an den Server */
export interface CompanionTeamReport {
  server: { relay: string; name: string };
  members: { steamId: string; name: string }[];
  /** `null`: kein Leader (wird als `"0"` gesendet) */
  leader: string | null;
}

/** Antwort auf `POST /api/v1/auth/token`; `token` ist ein Geheimnis */
export interface CompanionIssued {
  token: string;
  steamId: string;
  device: string;
}

/** Ein geteilter Karteneintrag (RCP-0054, `GET /api/v1/map/items`); Lage und Maße prüft die App gegen die Karte */
export interface CompanionMapItem {
  id: number;
  kind: ItemKind;
  name: string;
  note: string;
  color: ItemColor;
  icon: ItemIcon;
  x: number;
  y: number;
  x2: number | null;
  y2: number | null;
  radius: number | null;
  /** `self` oder Name des Teammitglieds */
  owner: string;
  /** darf geändert werden (eigener Eintrag oder frische Team-Beziehung zum Besitzer) */
  writable: boolean;
  createdAt: number;
  updatedAt: number;
  /** `self`, Name eines Teammitglieds oder `null` (nicht in der eigenen Sicht) */
  updatedBy: string | null;
}

/** Antwort auf `GET /api/v1/map/items`; `unchanged`: dieselbe `rev` wie angefragt, ohne Einträge */
export type CompanionMapList =
  | { rev: string; unchanged: true }
  | { rev: string; unchanged: false; items: CompanionMapItem[]; own: { count: number; max: number } };

/** Was die App von einem Eintrag an den Server schickt: genau diese Felder */
export interface CompanionMapFields {
  kind: ItemKind;
  name: string;
  note: string;
  color: ItemColor;
  icon: ItemIcon;
  x: number;
  y: number;
  x2: number | null;
  y2: number | null;
  radius: number | null;
}

/** Höchstzahl geteilter Einträge in einer Antwort (je sichtbarem Nutzer 200) */
export const MAP_ITEMS_MAX = 2000;

/** Ein geteilter Türcode ohne Wert (RCP-0055) */
export interface CompanionBaseCode {
  id: number;
  label: string;
  createdAt: number;
  updatedAt: number;
  /** `self`, Name eines Teammitglieds oder `null` */
  updatedBy: string | null;
  /** letzter Abruf im Klartext durch dich (`self`) oder ein sichtbares Teammitglied */
  lastViewed: { by: string; at: number } | null;
}
/** Eine geteilte Basis (RCP-0055, `GET /api/v1/bases`); Codes nur mit Bezeichnung */
export interface CompanionBase {
  id: number;
  name: string;
  note: string;
  /** geteilter Karteneintrag (Server-ID), nur wenn er für dich sichtbar ist */
  markerId: number | null;
  /** `self` oder Name des Teammitglieds */
  owner: string;
  /** ändern und Codes abrufen geht (eigene oder frische Team-Beziehung) */
  writable: boolean;
  createdAt: number;
  updatedAt: number;
  updatedBy: string | null;
  codes: CompanionBaseCode[];
}
export interface CompanionBaseList {
  bases: CompanionBase[];
  own: { count: number; max: number };
  codes: { readable: boolean; max: number };
}
/** Was die App von einer Basis an den Server schickt; `markerId` fehlt: unverändert */
export interface CompanionBaseFields {
  name: string;
  note: string;
  markerId?: number | null;
}
/** Höchstzahl geteilter Basen in einer Antwort (je sichtbarem Nutzer 20) */
export const BASES_LIST_MAX = 1000;

/** Wege mit dem Geräte-Token eines per Steam angemeldeten Nutzers (RCP-0052) */
export interface CompanionAccountApi {
  me(): Promise<CompanionMe>;
  revokeDevice(id: number): Promise<{ id: number; name: string }>;
  reportTeam(report: CompanionTeamReport): Promise<CompanionTeam>;
  team(relay: string): Promise<CompanionTeam>;
  /** RCP-0054: geteilte Marker und Zonen; fehlen sie (älterer Ersatz in Tests), gibt es keine Team-Einträge */
  /** `peek`: nur lesen, die Kennung gilt nicht als Meldung des Wipes (Nacharbeit RCP-0055) */
  mapItems?(relay: string, wipe: string, rev?: string, peek?: boolean): Promise<CompanionMapList>;
  createMapItem?(relay: string, wipe: string, fields: CompanionMapFields, peek?: boolean): Promise<CompanionMapItem>;
  updateMapItem?(
    relay: string,
    wipe: string,
    id: number,
    fields: CompanionMapFields,
    updatedAt: number,
    peek?: boolean,
  ): Promise<CompanionMapItem>;
  deleteMapItem?(relay: string, wipe: string, id: number, updatedAt: number, peek?: boolean): Promise<void>;
  /** RCP-0055: geteilte Basen und Türcodes; fehlen sie (älterer Ersatz in Tests), gibt es keine geteilten Basen */
  baseList?(relay: string, wipe: string, peek?: boolean): Promise<CompanionBaseList>;
  createBase?(relay: string, wipe: string, fields: CompanionBaseFields): Promise<CompanionBase>;
  updateBase?(
    relay: string,
    wipe: string,
    id: number,
    fields: CompanionBaseFields,
    updatedAt: number,
  ): Promise<CompanionBase>;
  deleteBase?(relay: string, wipe: string, id: number, updatedAt?: number): Promise<void>;
  createCode?(relay: string, wipe: string, baseId: number, label: string, code: string): Promise<CompanionBaseCode>;
  updateCode?(
    relay: string,
    wipe: string,
    baseId: number,
    codeId: number,
    label: string,
    code: string | null,
  ): Promise<CompanionBaseCode>;
  deleteCode?(relay: string, wipe: string, baseId: number, codeId: number): Promise<void>;
  /** Klartext genau eines Codes (eine Anfrage je Anzeigen oder Kopieren); nirgends gemerkt */
  readCode?(relay: string, wipe: string, baseId: number, codeId: number, peek?: boolean): Promise<string>;
  /** Löscht alle eigenen geteilten Basen und Codes am Server */
  deleteMyBases?(): Promise<{ bases: number; codes: number }>;
}

/** Ein gekoppelter Rust+-Account am Server (RCP-0057, `GET /api/v1/setup`); ohne Geheimnisse */
export interface CompanionSetupAccount {
  id: number;
  steamId: string;
  steamName: string;
  status: 'active' | 'expired';
  expiresAt: number;
  linkedAt: number;
  main: boolean;
  via: 'app' | 'piscord';
  servers: number[];
}

/** Ein gekoppelter Rust-Server am Server (RCP-0057) */
export interface CompanionSetupServer {
  id: number;
  name: string;
  active: boolean;
  pairedAt: number | null;
  accounts: number[];
}

/** Antwort von `GET /api/v1/setup` (RCP-0057) */
export interface CompanionSetup {
  accounts: CompanionSetupAccount[];
  servers: CompanionSetupServer[];
  connection: {
    server: { id: number; name: string } | null;
    connected: boolean;
    since: number | null;
    reason: string | null;
    main: number | null;
  };
  piscord: boolean;
  /** RCP-0059: Piscord am Server (Schalter, Identität, Stand); fehlt bei älteren Servern */
  piscordLink?: CompanionPiscordLink;
  /** RCP-0059: Automatik des aktiven Servers; fehlt bei älteren Servern */
  autoServer?: CompanionAutoServer;
}

/** Stand der Verbindung des Servers zu Piscord (RCP-0059); ohne Adresse, Code und Schlüssel */
export interface CompanionPiscordLink {
  /** auf dem Host ist eine Piscord-Adresse gesetzt */
  available: boolean;
  enabled: boolean;
  /** der Bot hat eine Identität (bei Piscord registriert) */
  identity: boolean;
  status: (typeof PISCORD_STATUS)[number];
  error: (typeof PISCORD_ERRORS)[number] | null;
  since: number | null;
  redeeming: boolean;
}

/** Automatik des aktiven Servers (RCP-0059) */
export interface CompanionAutoServer {
  enabled: boolean;
  hint: { code: (typeof AUTO_HINTS)[number]; server: string; at: number } | null;
  last: { at: number; server: { id: number; name: string } } | null;
}

export const PISCORD_STATUS = [
  'unavailable',
  'off',
  'connecting',
  'connected',
  'reconnecting',
  'needs_code',
  'failed',
] as const;
export const PISCORD_ERRORS = ['code_invalid', 'bot_removed', 'banned', 'rejected', 'protocol', 'internal'] as const;
export const AUTO_HINTS = ['unknown_server', 'not_linked', 'expired'] as const;
/** Form eines Bot-Codes aus Piscord; ein anderer geht nicht hinaus (wie `BOT_CODE_RE` des Servers) */
export const BOT_CODE_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** Höchstzahl der Accounts und Server, die die App aus `GET /api/v1/setup` annimmt */
export const SETUP_MAX = 500;

/**
 * Einrichtung des Servers (RCP-0057, nur für Betreiber; sonst 403 `not_operator`). `link` trägt den Code der
 * Facepunch-Anmeldung, ein Geheimnis: er geht nur in diesem Rumpf hinaus, die Antwort enthält ihn nie.
 */
export interface CompanionSetupApi {
  setup(): Promise<CompanionSetup>;
  setupLink(code: string, allowOther: boolean): Promise<{ renewed: boolean; account: CompanionSetupAccount }>;
  setupUnlink(id: number): Promise<{ unregistered: boolean }>;
  setupMain(id: number): Promise<CompanionSetupAccount>;
  setupServer(id: number): Promise<{ id: number; name: string }>;
  /**
   * RCP-0059: Piscord am Server an/aus; `code` (nur mit `enabled`) ist ein Bot-Code aus Piscord, ein Geheimnis: er
   * geht nur in diesem Rumpf hinaus, die Antwort enthält ihn nie
   */
  setupPiscord(
    enabled: boolean,
    code?: string,
  ): Promise<{ result: 'enabled' | 'disabled' | 'redeemed'; link: CompanionPiscordLink }>;
  /** RCP-0059: Automatik des aktiven Servers an/aus */
  setupAuto(enabled: boolean): Promise<CompanionAutoServer>;
}

/** Wege ohne Token: gibt es die Anmeldung per Steam, Token einlösen (RCP-0052) */
export interface CompanionPublicApi {
  /** `steam: false`: der Server bietet keine Anmeldung per Steam an (401 wie jeder Pfad ohne Token) */
  auth(): Promise<{ steam: boolean }>;
  exchange(input: { state: string; verifier: string; device: string; joinCode?: string }): Promise<CompanionIssued>;
}

/** Adresse, unter der die Anmeldung per Steam beginnt (Schritt 1); `challenge` = base64url(sha256(verifier)) */
export function steamStartUrl(address: string, challenge: string): string {
  return `${address}/auth/steam/start?challenge=${encodeURIComponent(challenge)}`;
}

/**
 * Was die App vom Companion-Server braucht; jede Methode wirft `CompanionError`. `relay` (RCP-0053): Relay-ID des
 * Rust-Servers, für den die Liste gilt (per Steam angemeldet immer); ohne Angabe die Sicht eines Tokens der
 * Kommandozeile (Haupt-Account auf dem aktiven Server des Companion-Servers).
 */
export interface CompanionApi extends Partial<CompanionSetupApi> {
  info(): Promise<CompanionInfo>;
  tracker(relay?: string): Promise<CompanionList>;
  /** Abschnitte eines getrackten Spielers; ohne `from` die ganze Aufbewahrung */
  history(playerId: string, from?: number, relay?: string): Promise<CompanionHistory>;
  track(ref: string, group: string, relay?: string): Promise<CompanionChange>;
  untrack(playerId: string, relay?: string): Promise<CompanionChange>;
  regroup(playerId: string, group: string, relay?: string): Promise<CompanionChange>;
  /** RCP-0053; fehlen sie (Tests mit älterem Ersatz), gibt es sie in der App nicht */
  renameGroup?(key: string, name: string, relay?: string): Promise<CompanionGroupChange>;
  removeGroup?(key: string, relay?: string): Promise<CompanionGroupChange>;
  resolve?(input: string, relay?: string): Promise<CompanionResolved>;
  players?(relay: string): Promise<CompanionPlayers>;
  bm?(relay: string): Promise<{ server: CompanionBmServer | null; observed: boolean }>;
  bmSearch?(relay: string, query: string): Promise<CompanionBmHit[]>;
  setBm?(relay: string, ref: string): Promise<CompanionBmServer>;
}

/**
 * Prüft und vereinheitlicht die eingetragene Adresse: nur `https://`, Ausnahme `http://` auf 127.0.0.1, `::1` oder
 * `localhost` (Tests, Server auf demselben PC). Ohne Benutzer, Passwort, Abfrage und Anker; ein Pfad (Reverse-Proxy
 * unter einem Unterordner) bleibt, ein angehängtes `/api/v1…` fällt weg. Ohne Schema gilt `https://`.
 */
export function parseCompanionAddress(raw: string): { ok: true; address: string } | { ok: false; text: string } {
  const bad = (text: string) => ({ ok: false as const, text });
  const text = raw.trim();
  if (!text) return bad('Bitte die Adresse des Companion-Servers eingeben, z. B. https://rc.example.org.');
  if (text.length > 300 || /[\s\p{C}\\]/u.test(text)) return bad('Das ist keine Adresse.');
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  // `scheme:` ohne `//` (z. B. `http:\\host`, `http:/x`, `javascript:…`) nicht umdeuten; `host:port` bleibt erlaubt
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/\\]+:\d+(?:\/|$)/.test(text)) {
    return bad('Das ist keine Adresse. Bitte in der Form https://rc.example.org eingeben.');
  }
  const withScheme = hasScheme ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return bad('Das ist keine Adresse.');
  }
  const host = url.hostname.toLowerCase();
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  if (url.protocol === 'http:' && !loopback) {
    return bad('Nur verschlüsselte Adressen (https://). http:// gilt nur für 127.0.0.1 und localhost.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return bad('Nur Adressen mit https:// sind möglich.');
  if (url.username || url.password) return bad('Die Adresse darf keinen Benutzernamen und kein Passwort enthalten.');
  if (url.search || url.hash || text.includes('?') || text.includes('#')) {
    return bad('Die Adresse darf keine Abfrage (?…) und keinen Anker (#…) enthalten.');
  }
  const path = url.pathname.replace(/\/api\/v1(?:\/.*)?$/i, '').replace(/\/+$/, '');
  const address = `${url.protocol}//${url.host}${path}`;
  if (address.length > 300) return bad('Die Adresse ist zu lang.');
  return { ok: true, address };
}

// --- Prüfung der Antworten ---

type Obj = Record<string, unknown>;
const invalid = (): never => {
  throw new CompanionError('invalid');
};
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : invalid());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : invalid());
const int = (v: unknown, min: number, max: number): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : invalid();
const time = (v: unknown): number => int(v, 0, TIME_MAX);
const timeOrNull = (v: unknown): number | null => (v === null ? null : time(v));
/** Text des Servers: eine druckbare Zeile, gekürzt; zu lang (über das Vierfache) gilt als unlesbar */
const str = (v: unknown, max: number, empty = false): string => {
  if (typeof v !== 'string' || v.length > max * 4) return invalid();
  const text = printable(v, max);
  return text || empty ? text : invalid();
};
const strOrNull = (v: unknown, max: number): string | null => (v === null ? null : str(v, max, true));
const bmId = (v: unknown): string => (typeof v === 'string' && BM_ID_RE.test(v) ? v : invalid());
const array = (v: unknown, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : invalid());

function bmServer(v: unknown): CompanionBmServer | null {
  if (v === null) return null;
  const o = obj(v);
  return { id: bmId(o.id), name: str(o.name, NAME_MAX) };
}

function battlemetrics(v: unknown): CompanionList['battlemetrics'] {
  const o = obj(v);
  return { enabled: bool(o.enabled), server: bmServer(o.server) };
}

/** `CompanionInfo` in der Form der API zurück (`parseInfo(infoToWire(i))` ergibt `i`): so speichert die App den Stand */
export function infoToWire(info: CompanionInfo): unknown {
  return {
    name: 'rust-companion',
    version: info.version,
    api: info.api,
    device: info.device,
    piscord: info.piscord,
    server: info.server === null ? null : { name: info.server },
    battlemetrics: info.battlemetrics,
    missing: info.missing,
  };
}

export function parseInfo(v: unknown): CompanionInfo {
  const o = obj(v);
  if (o.name !== 'rust-companion') return invalid();
  const api = int(o.api, 0, 1000);
  if (api !== COMPANION_API) throw new CompanionError('incompatible', { code: String(api) });
  const server = o.server === null ? null : str(obj(o.server).name, NAME_MAX);
  const missing = array(o.missing, 10).filter((m): m is CompanionMissing =>
    (MISSING as readonly unknown[]).includes(m),
  );
  return {
    version: str(o.version, 40),
    api,
    device: str(o.device, 32),
    piscord: bool(o.piscord),
    server,
    battlemetrics: battlemetrics(o.battlemetrics),
    missing: [...new Set(missing)],
  };
}

/** Besitzer und Herkunft eines Eintrags (RCP-0053): `self` oder ein Name (eine Zeile, höchstens 64 Zeichen) */
function ownership(mo: Obj): Pick<CompanionMember, 'owner' | 'owners' | 'origin'> {
  const owner = mo.owner === undefined ? null : str(mo.owner, 64);
  const owners = mo.owners === undefined ? [] : array(mo.owners, 64).map((x) => str(x, 64));
  const origin =
    mo.origin === undefined
      ? null
      : (ORIGINS as readonly unknown[]).includes(mo.origin)
        ? (mo.origin as CompanionOrigin)
        : invalid();
  return { owner, owners: [...new Set(owners)], origin };
}

/** Kandidaten einer Ablehnung `ambiguous` oder einer Auflösung (höchstens 50, IDs eindeutig) */
function candidates(v: unknown): CompanionCandidate[] {
  const list = array(v, 50).map((c): CompanionCandidate => {
    const o = obj(c);
    return {
      id: bmId(o.id),
      name: str(o.name, ITEM_NAME_MAX),
      online: o.online === undefined || o.online === null ? null : bool(o.online),
    };
  });
  if (new Set(list.map((c) => c.id)).size !== list.length) return invalid();
  return list;
}

export function parseResolved(v: unknown): CompanionResolved {
  const o = obj(v);
  return { name: str(o.name, NAME_MAX), candidates: candidates(o.candidates), text: str(o.text, TEXT_MAX, true) };
}

export function parseGroupChange(v: unknown): CompanionGroupChange {
  const o = obj(v);
  const result = o.result === 'renamed' || o.result === 'removed' ? o.result : invalid();
  let group: CompanionGroupChange['group'] = null;
  if (o.group !== null && o.group !== undefined) {
    const g = obj(o.group);
    group = { key: str(g.key, 64), name: str(g.name, 64), players: int(g.players, 0, 100_000) };
  }
  return { result, text: str(o.text, TEXT_MAX), group };
}

export function parsePlayers(v: unknown): CompanionPlayers {
  const o = obj(v);
  const players = array(o.players, MAX_ENTRIES).map((p) => {
    const x = obj(p);
    return {
      id: bmId(x.id),
      name: str(x.name, NAME_MAX),
      since: timeOrNull(x.since),
      sinceKnown: bool(x.sinceKnown),
      groups: array(x.groups, MAX_GROUPS).map((g) => str(g, 64)),
    };
  });
  if (new Set(players.map((p) => p.id)).size !== players.length) return invalid();
  return {
    server: bmServer(o.server),
    at: timeOrNull(o.at),
    ageMs: o.ageMs === null ? null : int(o.ageMs, 0, TIME_MAX),
    stale: bool(o.stale),
    reason: strOrNull(o.reason, TEXT_MAX),
    players,
    total: int(o.total, 0, 1_000_000),
    truncated: bool(o.truncated),
  };
}

export function parseBmHits(v: unknown): CompanionBmHit[] {
  const o = obj(v);
  return array(o.servers, 50).map((x) => {
    const s = obj(x);
    return {
      id: bmId(s.id),
      name: str(s.name, NAME_MAX),
      players: int(s.players, 0, 100_000),
      maxPlayers: int(s.maxPlayers, 0, 100_000),
    };
  });
}

export function parseList(v: unknown): CompanionList {
  const o = obj(v);
  let entries = 0;
  const groups = array(o.groups, MAX_GROUPS).map((g): CompanionGroup => {
    const go = obj(g);
    const members = array(go.members, MAX_ENTRIES).map((m): CompanionMember => {
      const mo = obj(m);
      return {
        id: bmId(mo.id),
        name: str(mo.name, NAME_MAX),
        online: bool(mo.online),
        since: timeOrNull(mo.since),
        sinceKnown: bool(mo.sinceKnown),
        lastSeen: timeOrNull(mo.lastSeen),
        changedAt: timeOrNull(mo.changedAt),
        // RCP-0053 (additiv): fehlt ein Feld, war es ein älterer Server; ist es da, gilt die strenge Prüfung
        ...ownership(mo),
        lastLogin: mo.lastLogin === undefined ? null : timeOrNull(mo.lastLogin),
        weekMs: mo.weekMs === undefined ? 0 : int(mo.weekMs, 0, 7 * 24 * 3_600_000 + 3_600_000),
      };
    });
    entries += members.length;
    if (entries > MAX_ENTRIES) return invalid();
    if (new Set(members.map((m) => m.id)).size !== members.length) return invalid();
    return {
      key: str(go.key, 64),
      name: str(go.name, 64),
      online: int(go.online, 0, 100_000),
      total: int(go.total, 0, 100_000),
      members,
    };
  });
  if (new Set(groups.map((g) => g.key)).size !== groups.length) return invalid();
  return {
    at: timeOrNull(o.at),
    ageMs: o.ageMs === null ? null : int(o.ageMs, 0, TIME_MAX),
    stale: bool(o.stale),
    reason: strOrNull(o.reason, TEXT_MAX),
    battlemetrics: battlemetrics(o.battlemetrics),
    server: o.server === undefined || o.server === null ? null : str(obj(o.server).name, NAME_MAX),
    groups,
    entries: int(o.entries, 0, 1_000_000),
    truncated: bool(o.truncated),
  };
}

export function parseHistory(v: unknown, playerId: string): CompanionHistory {
  const o = obj(v);
  if (bmId(o.id) !== playerId) return invalid();
  const sections = array(o.sections, MAX_SECTIONS).map((s): CompanionSection => {
    const so = obj(s);
    const start = time(so.start);
    const end = time(so.end);
    if (end < start) return invalid();
    return { online: bool(so.online), start, end };
  });
  return {
    id: playerId,
    name: str(o.name, ITEM_NAME_MAX),
    from: time(o.from),
    keepDays: int(o.keepDays, 1, 3650),
    gapMs: int(o.gapMs, 0, 24 * 3_600_000),
    battlemetrics: bmServer(o.battlemetrics),
    reason: strOrNull(o.reason, TEXT_MAX),
    sections,
    truncated: bool(o.truncated),
  };
}

const RESULTS = ['tracked', 'already', 'untracked', 'regrouped'] as const;

export function parseChange(v: unknown): CompanionChange {
  const o = obj(v);
  const result = (RESULTS as readonly unknown[]).includes(o.result)
    ? (o.result as CompanionChange['result'])
    : invalid();
  let player: CompanionChange['player'] = null;
  if (o.player !== null && o.player !== undefined) {
    const p = obj(o.player);
    player = {
      id: bmId(p.id),
      name: str(p.name, NAME_MAX),
      group: p.group === undefined || p.group === null ? null : str(p.group, 64, true),
    };
  }
  return { result, text: str(o.text, TEXT_MAX), player };
}

const steamId = (v: unknown): string => (typeof v === 'string' && STEAM_ID_RE.test(v) ? v : invalid());
const id = (v: unknown): number => int(v, 1, 2 ** 31);

export function parseMe(v: unknown): CompanionMe {
  const o = obj(v);
  const device = obj(o.device);
  const devices = array(o.devices, 100).map((d): CompanionDevice => {
    const x = obj(d);
    return {
      id: id(x.id),
      name: str(x.name, 32, true),
      createdAt: time(x.createdAt),
      lastUsed: timeOrNull(x.lastUsed),
      current: bool(x.current),
    };
  });
  if (new Set(devices.map((d) => d.id)).size !== devices.length) return invalid();
  return {
    steamId: o.steamId === null ? null : steamId(o.steamId),
    device: { id: id(device.id), name: str(device.name, 32, true) },
    devices,
    teams: array(o.teams, 100).map((t) => {
      const x = obj(t);
      return {
        server: str(x.server, NAME_MAX, true),
        reportedAt: time(x.reportedAt),
        ageMs: int(x.ageMs, 0, TIME_MAX),
        valid: bool(x.valid),
        members: int(x.members, 0, 1000),
        teammates: int(x.teammates, 0, 100_000),
      };
    }),
    tracker: { allowed: bool(obj(o.tracker).allowed) },
    operator: o.operator === undefined ? false : bool(o.operator),
  };
}

function parseSetupAccount(v: unknown): CompanionSetupAccount {
  const x = obj(v);
  return {
    id: id(x.id),
    steamId: steamId(x.steamId),
    steamName: str(x.steamName, NAME_MAX, true),
    status: oneOf(x.status, ['active', 'expired'] as const),
    expiresAt: time(x.expiresAt),
    linkedAt: time(x.linkedAt),
    main: bool(x.main),
    via: oneOf(x.via, ['app', 'piscord'] as const),
    servers: array(x.servers, SETUP_MAX).map(id),
  };
}

export function parseSetup(v: unknown): CompanionSetup {
  const o = obj(v);
  const accounts = array(o.accounts, SETUP_MAX).map(parseSetupAccount);
  const servers = array(o.servers, SETUP_MAX).map((s): CompanionSetupServer => {
    const x = obj(s);
    return {
      id: id(x.id),
      name: str(x.name, NAME_MAX, true),
      active: bool(x.active),
      pairedAt: timeOrNull(x.pairedAt),
      accounts: array(x.accounts, SETUP_MAX).map(id),
    };
  });
  if (new Set(accounts.map((a) => a.id)).size !== accounts.length) return invalid();
  if (new Set(servers.map((a) => a.id)).size !== servers.length) return invalid();
  const c = obj(o.connection);
  const server = c.server === null ? null : obj(c.server);
  return {
    accounts,
    servers,
    connection: {
      server: server ? { id: id(server.id), name: str(server.name, NAME_MAX, true) } : null,
      connected: bool(c.connected),
      since: timeOrNull(c.since),
      reason: strOrNull(c.reason, TEXT_MAX),
      main: c.main === null ? null : id(c.main),
    },
    piscord: bool(o.piscord),
    // RCP-0059: nur, wenn der Server die Felder kennt
    ...(o.piscordLink !== undefined && { piscordLink: parsePiscordLink(o.piscordLink) }),
    ...(o.autoServer !== undefined && { autoServer: parseAutoServer(o.autoServer) }),
  };
}

export function parsePiscordLink(v: unknown): CompanionPiscordLink {
  const o = obj(v);
  return {
    available: bool(o.available),
    enabled: bool(o.enabled),
    identity: bool(o.identity),
    status: oneOf(o.status, PISCORD_STATUS),
    error: o.error === null ? null : oneOf(o.error, PISCORD_ERRORS),
    since: timeOrNull(o.since),
    redeeming: bool(o.redeeming),
  };
}

export function parseAutoServer(v: unknown): CompanionAutoServer {
  const o = obj(v);
  const hint = o.hint === null ? null : obj(o.hint);
  const last = o.last === null ? null : obj(o.last);
  const server = last ? obj(last.server) : null;
  return {
    enabled: bool(o.enabled),
    hint: hint
      ? { code: oneOf(hint.code, AUTO_HINTS), server: str(hint.server, NAME_MAX, true), at: time(hint.at) }
      : null,
    last:
      last && server
        ? { at: time(last.at), server: { id: id(server.id), name: str(server.name, NAME_MAX, true) } }
        : null,
  };
}

export function parseTeam(v: unknown): CompanionTeam {
  const o = obj(v);
  let report: CompanionTeam['report'] = null;
  if (o.report !== null) {
    const r = obj(o.report);
    report = {
      at: time(r.at),
      ageMs: int(r.ageMs, 0, TIME_MAX),
      valid: bool(r.valid),
      members: int(r.members, 0, 1000),
    };
  }
  const teammates = array(o.teammates, 1000).map((t): CompanionTeammate => {
    const x = obj(t);
    return {
      steamId: steamId(x.steamId),
      name: str(x.name, 64, true),
      lastSeen: timeOrNull(x.lastSeen),
      bot: bool(x.bot),
      leader: bool(x.leader),
    };
  });
  if (new Set(teammates.map((t) => t.steamId)).size !== teammates.length) return invalid();
  return {
    server: strOrNull(o.server, NAME_MAX),
    report,
    validDays: int(o.validDays, 1, 3650),
    teammates,
  };
}

export function parseIssued(v: unknown): CompanionIssued {
  const o = obj(v);
  const token = typeof o.token === 'string' && COMPANION_TOKEN_RE.test(o.token) ? o.token : invalid();
  return { token, steamId: steamId(o.steamId), device: str(o.device, 32) };
}

export function parseAuth(v: unknown): { steam: boolean } {
  const o = obj(v);
  if (o.name !== 'rust-companion') return invalid();
  const api = int(o.api, 0, 1000);
  if (api !== COMPANION_API) throw new CompanionError('incompatible', { code: String(api) });
  const login = o.login === undefined ? undefined : obj(o.login);
  return { steam: login !== undefined && bool(login.steam) };
}

/** Fehlerkennung und Text eines abgelehnten Aufrufs; anderes gilt als unlesbar */
function parseRefusal(v: unknown): {
  code: string;
  text: string;
  attemptsLeft?: number;
  candidates?: CompanionCandidate[];
  item?: CompanionMapItem;
  base?: CompanionBase;
} {
  const o = obj(v);
  const code = typeof o.error === 'string' && /^[a-z_]{1,40}$/.test(o.error) ? o.error : invalid();
  const left = o.attemptsLeft;
  const attemptsLeft =
    typeof left === 'number' && Number.isInteger(left) && left >= 0 && left <= 100 ? { attemptsLeft: left } : {};
  // Kandidaten nur bei `ambiguous` (RCP-0053); unlesbare machen die ganze Antwort unlesbar
  const more = code === 'ambiguous' && o.candidates !== undefined ? { candidates: candidates(o.candidates) } : {};
  // aktueller Stand bei `changed` (RCP-0054); unlesbar macht die ganze Antwort unlesbar
  const item = code === 'changed' && o.item !== undefined ? { item: parseMapItem(o.item) } : {};
  const base = code === 'changed' && o.base !== undefined ? { base: parseBase(o.base) } : {};
  return { code, text: str(o.text, TEXT_MAX, true), ...attemptsLeft, ...more, ...item, ...base };
}

const coord = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6 ? v : invalid();
const coordOrNull = (v: unknown): number | null => (v === null ? null : coord(v));
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : invalid();

/** Ein geteilter Karteneintrag (RCP-0054): Typen, Auswahl, Längen; die Lage prüft `sharedmap.ts` gegen die Karte */
export function parseMapItem(v: unknown): CompanionMapItem {
  const o = obj(v);
  const id = typeof o.id === 'string' && /^[1-9]\d{0,9}$/.test(o.id) ? Number(o.id) : invalid();
  if (id > 2 ** 31) return invalid();
  const note =
    typeof o.note === 'string' && o.note.length <= NOTE_MAX * 4 ? cleanText(o.note, NOTE_MAX, true) : invalid();
  return {
    id,
    kind: oneOf(o.kind, ITEM_KINDS),
    name: str(o.name, ITEM_NAME_MAX),
    note,
    color: oneOf(o.color, Object.keys(ITEM_COLORS) as ItemColor[]),
    icon: oneOf(o.icon, ITEM_ICONS),
    x: coord(o.x),
    y: coord(o.y),
    x2: coordOrNull(o.x2),
    y2: coordOrNull(o.y2),
    radius: coordOrNull(o.radius),
    owner: str(o.owner, ITEM_NAME_MAX * 2),
    writable: bool(o.writable),
    createdAt: time(o.createdAt),
    updatedAt: time(o.updatedAt),
    updatedBy: strOrNull(o.updatedBy, ITEM_NAME_MAX * 2),
  };
}

export function parseMapList(v: unknown): CompanionMapList {
  const o = obj(v);
  const rev = typeof o.rev === 'string' && /^[\w-]{1,64}$/.test(o.rev) ? o.rev : invalid();
  if (bool(o.unchanged)) return { rev, unchanged: true };
  const own = obj(o.own);
  return {
    rev,
    unchanged: false,
    items: array(o.items, MAP_ITEMS_MAX).map(parseMapItem),
    own: { count: int(own.count, 0, MAP_ITEMS_MAX), max: int(own.max, 0, MAP_ITEMS_MAX) },
  };
}

const serverId = (v: unknown): number => {
  const n = typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v) ? Number(v) : invalid();
  return n > 2 ** 31 ? invalid() : n;
};
const viewOf = (v: unknown): { by: string; at: number } | null => {
  if (v === null) return null;
  const o = obj(v);
  return { by: str(o.by, BASE_NAME_MAX * 2), at: time(o.at) };
};
/** Ein geteilter Türcode ohne Wert (RCP-0055); trägt die Antwort einen Wert, gilt sie als unlesbar */
export function parseBaseCode(v: unknown): CompanionBaseCode {
  const o = obj(v);
  if ('code' in o || 'secret' in o) return invalid();
  return {
    id: serverId(o.id),
    label: str(o.label, CODE_LABEL_MAX),
    createdAt: time(o.createdAt),
    updatedAt: time(o.updatedAt),
    updatedBy: strOrNull(o.updatedBy, BASE_NAME_MAX * 2),
    lastViewed: viewOf(o.lastViewed),
  };
}
/** Eine geteilte Basis (RCP-0055): Typen, Längen, Anzahl */
export function parseBase(v: unknown): CompanionBase {
  const o = obj(v);
  const note =
    typeof o.note === 'string' && o.note.length <= BASE_NOTE_MAX * 4
      ? cleanText(o.note, BASE_NOTE_MAX, true)
      : invalid();
  return {
    id: serverId(o.id),
    name: str(o.name, BASE_NAME_MAX),
    note,
    markerId: o.markerId === null ? null : serverId(o.markerId),
    owner: str(o.owner, BASE_NAME_MAX * 2),
    writable: bool(o.writable),
    createdAt: time(o.createdAt),
    updatedAt: time(o.updatedAt),
    updatedBy: strOrNull(o.updatedBy, BASE_NAME_MAX * 2),
    codes: array(o.codes, CODES_MAX).map(parseBaseCode),
  };
}
export function parseBaseList(v: unknown): CompanionBaseList {
  const o = obj(v);
  const own = obj(o.own);
  const codes = obj(o.codes);
  return {
    bases: array(o.bases, BASES_LIST_MAX).map(parseBase),
    own: { count: int(own.count, 0, BASES_LIST_MAX), max: int(own.max, 0, BASES_LIST_MAX) },
    codes: { readable: bool(codes.readable), max: int(codes.max, 0, 100) },
  };
}

// --- Abruf ---

/** Liest höchstens `MAX_BYTES`; `null`: zu groß */
async function readLimited(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  const reader = res.body?.getReader();
  if (!reader) return '';
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Anfragen an den Server unter `address`; mit `token` in der Kopfzeile `Authorization`, mit `null` ohne (Anmeldung).
 * Eine ungeprüfte Adresse oder ein Token anderer Form gehen nicht hinaus.
 */
function requester(
  address: string,
  token: string | null,
  fetchImpl: typeof fetch,
): (method: string, path: string, body?: unknown) => Promise<unknown> {
  const checked = parseCompanionAddress(address);
  const usable = checked.ok && checked.address === address && (token === null || COMPANION_TOKEN_RE.test(token));

  return async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    if (!usable) throw new CompanionError('invalid', { code: 'Form' });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), method === 'GET' ? TIMEOUT_MS : WRITE_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent': 'rust-companion-desktop',
      };
      if (token !== null) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      let res: Response;
      try {
        res = await fetchImpl(`${address}${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          // keine Weiterleitung: das Token ginge sonst an einen anderen Host
          redirect: 'error',
          signal: abort.signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
      } catch {
        // Meldungen von `fetch` nennen womöglich die Adresse: nur die Art
        throw new CompanionError(abort.signal.aborted ? 'timeout' : 'unreachable');
      }
      if (res.status === 401) {
        await res.body?.cancel().catch(() => undefined);
        throw new CompanionError('unauthorized', { status: 401 });
      }
      if (res.status === 429) {
        await res.body?.cancel().catch(() => undefined);
        const seconds = Number(res.headers.get('Retry-After'));
        const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000;
        throw new CompanionError('limited', { status: 429, retryMs: Math.min(Math.max(wait, 1_000), 24 * 3_600_000) });
      }
      const type = (res.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
      let text: string | null;
      try {
        text = await readLimited(res);
      } catch {
        throw new CompanionError(abort.signal.aborted ? 'timeout' : 'unreachable', { status: res.status });
      }
      if (text === null) throw new CompanionError('invalid', { status: res.status, code: 'zu groß' });
      let json: unknown;
      try {
        if (type !== 'application/json') throw new Error('Typ');
        json = JSON.parse(text);
      } catch {
        // Reverse-Proxy ohne laufenden Dienst (502/503/504): nicht erreichbar; sonst unlesbar
        throw new CompanionError(res.status >= 502 && res.status <= 504 ? 'unreachable' : 'invalid', {
          status: res.status,
        });
      }
      if (res.status >= 200 && res.status < 300) return json;
      let refusal: ReturnType<typeof parseRefusal>;
      try {
        refusal = parseRefusal(json);
      } catch {
        throw new CompanionError('invalid', { status: res.status });
      }
      throw new CompanionError('refused', { status: res.status, ...refusal });
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Zugang zum Server unter `address` (geprüft mit `parseCompanionAddress`) mit diesem Geräte-Token. Ein Token anderer
 * Form oder eine ungeprüfte Adresse gehen nicht hinaus. Dazu die Wege eines per Steam angemeldeten Nutzers (RCP-0052).
 */
export function companionApi(
  address: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): CompanionApi & CompanionAccountApi {
  // ein leeres Token gilt nie (sonst fragte die App ohne Token)
  const call = requester(address, token || 'x', fetchImpl);

  const player = (id: string): string => (BM_ID_RE.test(id) ? id : invalid());
  /** Relay-ID, wie der Server sie annimmt (1 bis 128 druckbare Zeichen); eine andere geht nicht hinaus */
  const relayOk = (relay: string): string => (/^[\x21-\x7e]{1,128}$/.test(relay) ? relay : invalid());
  /** Abfrage `?relay=…` (RCP-0053); ohne Angabe keine (Token der Kommandozeile) */
  const q = (relay: string | undefined, more: string[] = []): string => {
    const parts = [...(relay === undefined ? [] : [`relay=${encodeURIComponent(relayOk(relay))}`]), ...more];
    return parts.length ? `?${parts.join('&')}` : '';
  };
  const withRelay = (body: Record<string, unknown>, relay: string | undefined) =>
    relay === undefined ? body : { relay: relayOk(relay), ...body };
  const groupKey = (key: string): string => (key.length > 0 && key.length <= 64 ? encodeURIComponent(key) : invalid());
  const server = (relay: string) => `/api/v1/servers/${encodeURIComponent(relayOk(relay))}`;
  /** `?relay=…&wipe=…` (RCP-0054/0055) */
  const qw = (relay: string, wipe: string, more: string[] = []) =>
    q(relay, [`wipe=${encodeURIComponent(wipeOk(wipe))}`, ...more]);

  return {
    info: async () => parseInfo(await call('GET', '/api/v1/info')),
    tracker: async (relay) => parseList(await call('GET', `/api/v1/tracker${q(relay)}`)),
    async history(playerId, from, relay) {
      const more = from === undefined ? [] : [`from=${Math.max(0, Math.floor(from))}`];
      return parseHistory(await call('GET', `/api/v1/tracker/${player(playerId)}/history${q(relay, more)}`), playerId);
    },
    track: async (ref, group, relay) =>
      parseChange(await call('POST', '/api/v1/tracker', withRelay({ ref, group }, relay))),
    untrack: async (playerId, relay) =>
      parseChange(await call('DELETE', `/api/v1/tracker/${player(playerId)}${q(relay)}`)),
    regroup: async (playerId, group, relay) =>
      parseChange(await call('PATCH', `/api/v1/tracker/${player(playerId)}${q(relay)}`, { group })),
    renameGroup: async (key, name, relay) =>
      parseGroupChange(await call('PATCH', `/api/v1/tracker/groups/${groupKey(key)}${q(relay)}`, { name })),
    removeGroup: async (key, relay) =>
      parseGroupChange(await call('DELETE', `/api/v1/tracker/groups/${groupKey(key)}${q(relay)}`)),
    resolve: async (input, relay) =>
      parseResolved(await call('POST', '/api/v1/tracker/resolve', withRelay({ input }, relay))),
    players: async (relay) => parsePlayers(await call('GET', `${server(relay)}/players`)),
    async bm(relay) {
      const o = obj(await call('GET', `${server(relay)}/bm`));
      return { server: bmServer(o.server), observed: bool(o.observed) };
    },
    bmSearch: async (relay, query) =>
      parseBmHits(await call('GET', `${server(relay)}/bm/search?q=${encodeURIComponent(query)}`)),
    async setBm(relay, ref) {
      const o = obj(await call('PUT', `${server(relay)}/bm`, { id: ref }));
      if (o.result !== 'mapped') return invalid();
      return bmServer(o.server) ?? invalid();
    },
    me: async () => parseMe(await call('GET', '/api/v1/me')),
    // RCP-0057: Einrichtung des Servers (nur Betreiber)
    setup: async () => parseSetup(await call('GET', '/api/v1/setup')),
    async setupLink(code, allowOther) {
      // nur genau die Form eines Codes geht hinaus, und nur in diesem Rumpf (nie in der Adresse)
      if (typeof code !== 'string' || code.length > 512 || !/^[A-Za-z0-9_-]{20,}$/.test(code)) return invalid();
      const o = obj(await call('POST', '/api/v1/setup/accounts', { code, allowOther: allowOther === true }));
      if (o.result !== 'linked' && o.result !== 'renewed') return invalid();
      return { renewed: o.result === 'renewed', account: parseSetupAccount(o.account) };
    },
    async setupUnlink(accountId) {
      const o = obj(await call('DELETE', `/api/v1/setup/accounts/${mapId(accountId)}`));
      if (o.result !== 'unlinked') return invalid();
      return { unregistered: bool(o.unregistered) };
    },
    async setupMain(accountId) {
      const o = obj(await call('PUT', '/api/v1/setup/main', { account: mapId(accountId) }));
      if (o.result !== 'main') return invalid();
      return parseSetupAccount(o.account);
    },
    async setupServer(serverId) {
      const o = obj(await call('PUT', '/api/v1/setup/server', { server: mapId(serverId) }));
      const srv = obj(o.server);
      if (o.result !== 'active') return invalid();
      return { id: id(srv.id), name: str(srv.name, NAME_MAX, true) };
    },
    async setupPiscord(enabled, code) {
      if (typeof enabled !== 'boolean') return invalid();
      // nur genau die Form eines Bot-Codes geht hinaus, nur in diesem Rumpf (nie in der Adresse), nur mit „an“
      if (code !== undefined && (!enabled || typeof code !== 'string' || !BOT_CODE_RE.test(code))) return invalid();
      const o = obj(await call('PUT', '/api/v1/setup/piscord', code === undefined ? { enabled } : { enabled, code }));
      const result = oneOf(o.result, ['enabled', 'disabled', 'redeemed'] as const);
      return { result, link: parsePiscordLink(o.piscordLink) };
    },
    async setupAuto(enabled) {
      if (typeof enabled !== 'boolean') return invalid();
      const o = obj(await call('PUT', '/api/v1/setup/auto', { enabled }));
      if (o.result !== 'auto') return invalid();
      return parseAutoServer(o.autoServer);
    },
    async revokeDevice(deviceId) {
      if (!Number.isInteger(deviceId) || deviceId < 1) return invalid();
      const o = obj(await call('DELETE', `/api/v1/me/devices/${deviceId}`));
      const d = obj(o.device);
      if (o.result !== 'revoked') return invalid();
      return { id: id(d.id), name: str(d.name, 32, true) };
    },
    async reportTeam(report) {
      // genau diese Felder; was der Aufrufer sonst mitgibt, geht nicht hinaus
      const body = {
        server: { relay: report.server.relay, name: report.server.name },
        members: report.members.map((m) => ({ steamId: m.steamId, name: m.name })),
        leader: report.leader ?? '0',
      };
      return parseTeam(await call('PUT', '/api/v1/team', body));
    },
    team: async (relay) => parseTeam(await call('GET', `/api/v1/team?relay=${encodeURIComponent(relay)}`)),
    // RCP-0054: geteilte Marker und Zonen
    async mapItems(relay, wipe, rev, peek) {
      const more = [
        `wipe=${encodeURIComponent(wipeOk(wipe))}`,
        ...(rev ? [`rev=${encodeURIComponent(rev)}`] : []),
        ...(peek ? ['peek=1'] : []),
      ];
      return parseMapList(await call('GET', `/api/v1/map/items${q(relay, more)}`));
    },
    async createMapItem(relay, wipe, f, peek) {
      const o = obj(
        await call('POST', `/api/v1/map/items${peek ? '?peek=1' : ''}`, {
          relay: relayOk(relay),
          wipe: wipeOk(wipe),
          ...fieldsOf(f),
        }),
      );
      if (o.result !== 'created') return invalid();
      return parseMapItem(o.item);
    },
    async updateMapItem(relay, wipe, itemId, f, updatedAt, peek) {
      const o = obj(
        await call(
          'PATCH',
          `/api/v1/map/items/${mapId(itemId)}${q(relay, [`wipe=${encodeURIComponent(wipeOk(wipe))}`, ...(peek ? ['peek=1'] : [])])}`,
          {
            ...fieldsOf(f),
            updatedAt,
          },
        ),
      );
      if (o.result !== 'updated') return invalid();
      return parseMapItem(o.item);
    },
    async deleteMapItem(relay, wipe, itemId, updatedAt, peek) {
      const more = [
        `wipe=${encodeURIComponent(wipeOk(wipe))}`,
        `updatedAt=${Math.max(0, Math.floor(updatedAt))}`,
        ...(peek ? ['peek=1'] : []),
      ];
      const o = obj(await call('DELETE', `/api/v1/map/items/${mapId(itemId)}${q(relay, more)}`));
      if (o.result !== 'deleted') return invalid();
    },
    // RCP-0055: geteilte Basen und Türcodes
    baseList: async (relay, wipe, peek) =>
      parseBaseList(await call('GET', `/api/v1/bases${qw(relay, wipe, peek ? ['peek=1'] : [])}`)),
    async createBase(relay, wipe, f) {
      const o = obj(
        await call('POST', '/api/v1/bases', { relay: relayOk(relay), wipe: wipeOk(wipe), ...baseFieldsOf(f) }),
      );
      if (o.result !== 'created') return invalid();
      return parseBase(o.base);
    },
    async updateBase(relay, wipe, baseId, f, updatedAt) {
      const o = obj(
        await call('PATCH', `/api/v1/bases/${mapId(baseId)}${qw(relay, wipe)}`, { ...baseFieldsOf(f), updatedAt }),
      );
      if (o.result !== 'updated') return invalid();
      return parseBase(o.base);
    },
    async deleteBase(relay, wipe, baseId, updatedAt) {
      const more = updatedAt === undefined ? [] : [`updatedAt=${Math.max(0, Math.floor(updatedAt))}`];
      const o = obj(await call('DELETE', `/api/v1/bases/${mapId(baseId)}${qw(relay, wipe, more)}`));
      if (o.result !== 'deleted') return invalid();
    },
    async createCode(relay, wipe, baseId, label, code) {
      // der Wert geht nur in diesem Rumpf hinaus; die Antwort enthält ihn nicht
      const o = obj(await call('POST', `/api/v1/bases/${mapId(baseId)}/codes${qw(relay, wipe)}`, { label, code }));
      if (o.result !== 'created') return invalid();
      return parseBaseCode(o.code);
    },
    async updateCode(relay, wipe, baseId, codeId, label, code) {
      const o = obj(
        await call(
          'PATCH',
          `/api/v1/bases/${mapId(baseId)}/codes/${mapId(codeId)}${qw(relay, wipe)}`,
          code === null ? { label } : { label, code },
        ),
      );
      if (o.result !== 'updated') return invalid();
      return parseBaseCode(o.code);
    },
    async deleteCode(relay, wipe, baseId, codeId) {
      const o = obj(await call('DELETE', `/api/v1/bases/${mapId(baseId)}/codes/${mapId(codeId)}${qw(relay, wipe)}`));
      if (o.result !== 'deleted') return invalid();
    },
    async readCode(relay, wipe, baseId, codeId, peek) {
      const o = obj(
        await call(
          'GET',
          `/api/v1/bases/${mapId(baseId)}/codes/${mapId(codeId)}${qw(relay, wipe, peek ? ['peek=1'] : [])}`,
        ),
      );
      // nur genau die Form eines Codes; sonst unlesbar (ohne den Inhalt weiterzugeben)
      return typeof o.code === 'string' && /^\d{4,8}$/.test(o.code) ? o.code : invalid();
    },
    async deleteMyBases() {
      const o = obj(await call('DELETE', '/api/v1/me/bases'));
      if (o.result !== 'deleted') return invalid();
      return { bases: int(o.bases, 0, 1_000_000), codes: int(o.codes, 0, 1_000_000) };
    },
  };
}

/** Wipe-Kennung, wie der Server sie annimmt; eine andere geht nicht hinaus */
const wipeOk = (wipe: string): string => (/^-?\d{1,20}:\d{1,6}:-?\d{1,13}$/.test(wipe) ? wipe : invalid());
const mapId = (id: number): number => (Number.isInteger(id) && id > 0 && id <= 2 ** 31 ? id : invalid());
/** Genau diese Felder eines Eintrags gehen an den Server (keine Sichtbarkeit, keine IDs der App) */
const fieldsOf = (f: CompanionMapFields): CompanionMapFields => ({
  kind: f.kind,
  name: f.name,
  note: f.note,
  color: f.color,
  icon: f.icon,
  x: f.x,
  y: f.y,
  x2: f.x2,
  y2: f.y2,
  radius: f.radius,
});

/** Genau diese Felder einer Basis gehen an den Server (keine Geräte, Kameras, IDs der App) */
const baseFieldsOf = (f: CompanionBaseFields): CompanionBaseFields =>
  ({
    name: f.name,
    note: f.note,
    ...(f.markerId !== undefined && { markerId: f.markerId === null ? null : String(mapId(f.markerId)) }),
  }) as CompanionBaseFields;

/** Wege ohne Token am Server unter `address` (RCP-0052): Anmeldung per Steam anbieten?, Token einlösen */
export function companionPublicApi(address: string, fetchImpl: typeof fetch = fetch): CompanionPublicApi {
  const call = requester(address, null, fetchImpl);
  return {
    async auth() {
      try {
        return parseAuth(await call('GET', '/api/v1/auth'));
      } catch (e) {
        // ohne Anmeldung antwortet der Server wie auf jeden Pfad ohne Token
        if (e instanceof CompanionError && e.kind === 'unauthorized') return { steam: false };
        throw e;
      }
    },
    exchange: async (input) =>
      parseIssued(
        await call('POST', '/api/v1/auth/token', {
          state: input.state,
          verifier: input.verifier,
          device: input.device,
          ...(input.joinCode ? { joinCode: input.joinCode } : {}),
        }),
      ),
  };
}
