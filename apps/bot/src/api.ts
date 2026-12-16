// API des Companion-Servers (RCP-0051): JSON über `node:http`, gedacht hinter einem Reverse-Proxy, der TLS macht.
// Jede Anfrage braucht ein Geräte-Token (`Authorization: Bearer …`). Die Trackerliste ist dieselbe wie in Piscord.
// Nie in Antworten oder im Log: Rust+-Token, Spieler-Token, Push-Zugangsdaten, Battlemetrics-Token, SteamIDs,
// Geräte-Token.
// RCP-0052 (nur mit `account`, also `RC_API_PUBLIC_URL`): Anmeldung per Steam unter `/auth/`
// und `POST /api/v1/auth/token` ohne Token, eigene Geräte (`/api/v1/me`), Team-Meldung (`/api/v1/team`). SteamIDs
// gehen nur an den Nutzer selbst und an Teilnehmer mit Team-Beziehung; im Log nie, Nutzer dort nur als Nummer.
// Der Reverse-Proxy reicht Pfade ohne den Pfadteil von `RC_API_PUBLIC_URL` weiter: der Server sieht immer `/api/…`
// und `/auth/…`; den Pfadteil braucht er nur für die Adressen, die er selbst baut (Rücksprung, Cookie).
// RCP-0053: Die Trackerliste gilt je Nutzer und Rust-Server (`relay`); sichtbar sind eigene Einträge und die der
// aktuellen Teammitglieder. Token der Kommandozeile handeln als Nutzer des Haupt-Accounts auf dem aktiven Server.
// Zuordnung und Online-Liste je Rust-Server unter `/api/v1/servers/<relay>/…`, Auflösen von Steam-Eingaben mit dem
// Schlüssel des Betreibers (`RC_STEAM_KEY`). Die eingegebene SteamID wird nur für die Anfrage an Steam genutzt.
// RCP-0054: Im Team geteilte Marker und Zonen der Karte unter `/api/v1/map/items` (nur per Steam angemeldet, mit
// gültiger eigener Team-Meldung für den Rust-Server). Namen und Notizen der Einträge stehen nie im Log.
// RCP-0055: Im Team geteilte Basen und Türcodes unter `/api/v1/bases`. Listen tragen nur Bezeichnungen der Codes; den
// Klartext genau eines Codes liefert `GET /api/v1/bases/<id>/codes/<code-id>`, nur mit frischer Team-Beziehung zum
// Besitzer, eng begrenzt. Codes und Notizen stehen nie im Log, Codes in keiner Fehlermeldung.
// RCP-0057: Einrichtung des Servers unter `/api/v1/setup…`, nur für Betreiber (`api_users.operator`, Token der
// Kommandozeile gelten als Betreiber): Rust+-Accounts koppeln (Code der Facepunch-Anmeldung im Rumpf, ein
// Geheimnis: nie im Log, in keiner Antwort, eng begrenzt), entkoppeln, Haupt-Account und aktiver Server.
// RCP-0059: Piscord an/aus und Bot-Code einlösen (`PUT /api/v1/setup/piscord`; der Code ist ein Geheimnis wie oben),
// Automatik des aktiven Servers (`PUT /api/v1/setup/auto`; folgt den Team-Meldungen des Haupt-Accounts).
// RCP-0060: kein Beitrittscode mehr; zugelassen wird beim Token-Abruf über das Team (`login.ts`). `GET /api/v1/auth`
// behält seine Form (ältere Apps prüfen sie streng).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppSetup, AppTracker, SetupAccount } from '@rust-companion/core/app.js';
import type { BmScope, BmTrackOutcome } from '@rust-companion/core/bm.js';
import { GAP_MS, KEEP_DAYS } from '@rust-companion/core/bmhistory.js';
import type { Log } from '@rust-companion/core/log.js';
import { CODE_PATTERN, printable } from '@rust-companion/core/rustplus/ports.js';
import type { AutoServer } from './autoserver.js';
import type { AuthPage, Login } from './login.js';
import { BOT_CODE_RE, type PiscordControl, type PiscordSetOutcome } from './piscord-switch.js';
import {
  MAP_LIMITS,
  mapRev,
  parseMapFields,
  wipeSize,
  type MapAccess,
  type MapRow,
  type SharedMap,
} from './mapitems.js';
import {
  BASE_LIMITS,
  parseBaseFields,
  parseCodeFields,
  type CodeInfo,
  type ListedBase,
  type SharedBases,
} from './sharedbases.js';
import { TEAM_MEMBERS_MAX, TEAM_VALID_MS, type Teams } from './teams.js';
import type { TokenStore } from './tokens.js';
import { STEAM_ID_RE, type UserStore } from './users.js';
import { parseSteamInput, type SteamFailure, type SteamLookup } from './steamweb.js';

export const API_VERSION = 1;
const DAY = 24 * 3_600_000;

export interface ApiLimits {
  /** Rumpf schreibender Anfragen */
  bodyBytes: number;
  /** größte Antwort; darüber 500 statt der Daten */
  responseBytes: number;
  /** Länge von Pfad und Abfrage */
  urlBytes: number;
  /**
   * Anfragen ohne gültiges Token je Adresse: Vorrat und Nachschub je Sekunde. Gültige Token belasten den Eimer nie und
   * werden von ihm nie gebremst (hinter dem Reverse-Proxy haben alle dieselbe Adresse).
   */
  perAddress: { burst: number; perSec: number };
  /** Anfragen je Geräte-Token */
  perToken: { burst: number; perSec: number };
  /** schreibende Anfragen je Geräte-Token (zusätzlich) */
  writesPerToken: { burst: number; perSec: number };
  /**
   * Zeit für die Kopfzeilen, für das Empfangen der ganzen Anfrage, Leerlauf einer Verbindung. Der Leerlauf deckt auch
   * die Bearbeitung ab (Tracken per ID fragt Battlemetrics mit 15 s Frist) und muss deshalb länger sein.
   */
  headersTimeoutMs: number;
  requestTimeoutMs: number;
  idleMs: number;
  maxConnections: number;
  /** höchstens so viele Einträge der Trackerliste und Abschnitte im Verlauf */
  trackedMax: number;
  sectionsMax: number;
  /** Rumpf einer Team-Meldung (RCP-0052: bis 64 Mitglieder mit Namen) */
  teamBodyBytes: number;
  /** Team-Meldungen je Nutzer (RCP-0052; statt der Grenze für Änderungen) */
  teamReportsPerUser: { burst: number; perSec: number };
  /**
   * Suchen je Nutzer (RCP-0053; Token der Kommandozeile je Token): Tracken per Name, Auflösen per Steam, Suche nach
   * dem Battlemetrics-Server. Teure Anfragen an Battlemetrics und Steam.
   */
  searchesPerUser: { burst: number; perSec: number };
  /** Anfragen an Battlemetrics je Nutzer (Nacharbeit RCP-0053): Tracken per ID, Zuordnen, eigener Abruf */
  bmPerUser: { burst: number; perSec: number };
  /** Auflösungen per Steam je Nutzer und Tag (Nacharbeit RCP-0053, Kontingent der Steam Web API) */
  resolvesPerUserDay: { burst: number; perSec: number };
  /** höchstens so viele Spieler in `GET /servers/<relay>/players` */
  onlineMax: number;
  /** Änderungen an geteilten Karteneinträgen je Nutzer (RCP-0054; statt der Grenze für Änderungen je Token) */
  mapWritesPerUser: { burst: number; perSec: number };
  /** Änderungen an geteilten Basen und Codes je Nutzer (RCP-0055) */
  baseWritesPerUser: { burst: number; perSec: number };
  /** Abrufe von Türcodes im Klartext je Nutzer (RCP-0055) */
  codeRevealsPerUser: { burst: number; perSec: number };
  /** Abrufe je Türcode und Nutzer (RCP-0055) */
  codeRevealsPerCode: { burst: number; perSec: number };
  /** Rumpf beim Anlegen und Ändern einer Basis (Notiz bis 2000 Zeichen) */
  baseBodyBytes: number;
  /** Rumpf der Einrichtung (RCP-0057; Code der Facepunch-Anmeldung) */
  setupBodyBytes: number;
  /** Kopplungen je Betreiber (RCP-0057): jede kostet Anfragen bei Facepunch, Google und Expo */
  setupLinksPerUser: { burst: number; perSec: number };
  /** Versuche, einen Bot-Code einzulösen, je Betreiber (RCP-0059) */
  setupBotCodesPerUser: { burst: number; perSec: number };
}

export const DEFAULT_LIMITS: ApiLimits = {
  bodyBytes: 4096,
  responseBytes: 1024 * 1024,
  urlBytes: 2048,
  perAddress: { burst: 120, perSec: 2 },
  perToken: { burst: 60, perSec: 1 },
  writesPerToken: { burst: 10, perSec: 1 / 6 },
  headersTimeoutMs: 5_000,
  requestTimeoutMs: 10_000,
  idleMs: 30_000,
  maxConnections: 64,
  trackedMax: 500,
  sectionsMax: 5000,
  teamBodyBytes: 16 * 1024,
  teamReportsPerUser: { burst: 20, perSec: 1 / 30 },
  searchesPerUser: { burst: 10, perSec: 10 / 60 },
  bmPerUser: { burst: 20, perSec: 20 / 60 },
  resolvesPerUserDay: { burst: 200, perSec: 200 / 86_400 },
  onlineMax: 500,
  mapWritesPerUser: { burst: 60, perSec: 1 },
  baseWritesPerUser: { burst: 30, perSec: 1 / 2 },
  codeRevealsPerUser: { burst: 30, perSec: 30 / 600 },
  codeRevealsPerCode: { burst: 10, perSec: 10 / 600 },
  baseBodyBytes: 16 * 1024,
  setupBodyBytes: 1024,
  setupLinksPerUser: { burst: 5, perSec: 5 / 3600 },
  setupBotCodesPerUser: { burst: 5, perSec: 5 / 3600 },
};

export interface ApiServer {
  /** Lauscht; liefert den tatsächlichen Port (Port 0 in Tests) */
  listen(host: string, port: number): Promise<number>;
  close(): Promise<void>;
}

/** Eimer je Schlüssel: Vorrat `burst`, Nachschub `perSec`; `take` liefert 0 oder die Wartezeit in ms */
function buckets(limit: { burst: number; perSec: number }, now: () => number) {
  const map = new Map<string, { tokens: number; at: number }>();
  const level = (b: { tokens: number; at: number }, t: number) =>
    Math.min(limit.burst, b.tokens + (Math.max(0, t - b.at) / 1000) * limit.perSec);
  return {
    take(key: string): number {
      const t = now();
      if (map.size > 10_000) for (const [k, b] of map) if (level(b, t) >= limit.burst) map.delete(k);
      const b = map.get(key) ?? { tokens: limit.burst, at: t };
      const tokens = level(b, t);
      if (tokens < 1) {
        map.set(key, { tokens, at: t });
        return Math.ceil(((1 - tokens) / limit.perSec) * 1000);
      }
      map.set(key, { tokens: tokens - 1, at: t });
      return 0;
    },
  };
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly text: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(code);
  }
}

const UNAUTHORIZED = { error: 'unauthorized', text: 'Geräte-Token fehlt oder ist ungültig' };
const PLAYER_ID = '(\\d{1,12})';
/** Relay-ID im Pfad (URL-kodiert) */
const RELAY_PATH = '([^/]{1,400})';
const ROUTES: { re: RegExp; methods: string[]; name: string; account?: true }[] = [
  { re: /^\/api\/v1\/info$/, methods: ['GET'], name: 'info' },
  { re: /^\/api\/v1\/tracker$/, methods: ['GET', 'POST'], name: 'tracker' },
  // RCP-0053
  { re: /^\/api\/v1\/tracker\/resolve$/, methods: ['POST'], name: 'resolve' },
  { re: /^\/api\/v1\/tracker\/groups\/([^/]{1,400})$/, methods: ['PATCH', 'DELETE'], name: 'group' },
  { re: new RegExp(`^/api/v1/servers/${RELAY_PATH}/bm$`), methods: ['GET', 'PUT'], name: 'bm' },
  { re: new RegExp(`^/api/v1/servers/${RELAY_PATH}/bm/search$`), methods: ['GET'], name: 'bmsearch' },
  { re: new RegExp(`^/api/v1/servers/${RELAY_PATH}/players$`), methods: ['GET'], name: 'players' },
  { re: new RegExp(`^/api/v1/tracker/${PLAYER_ID}$`), methods: ['DELETE', 'PATCH'], name: 'player' },
  { re: new RegExp(`^/api/v1/tracker/${PLAYER_ID}/history$`), methods: ['GET'], name: 'history' },
  // RCP-0052, nur mit Anmeldung per Steam
  { re: /^\/api\/v1\/me$/, methods: ['GET'], name: 'me', account: true },
  { re: /^\/api\/v1\/me\/devices\/(\d{1,12})$/, methods: ['DELETE'], name: 'device', account: true },
  { re: /^\/api\/v1\/team$/, methods: ['GET', 'PUT'], name: 'team', account: true },
  // RCP-0054, nur mit Anmeldung per Steam
  { re: /^\/api\/v1\/map\/items$/, methods: ['GET', 'POST'], name: 'mapitems', account: true },
  { re: /^\/api\/v1\/map\/items\/(\d{1,12})$/, methods: ['PATCH', 'DELETE'], name: 'mapitem', account: true },
  // RCP-0055, nur mit Anmeldung per Steam
  { re: /^\/api\/v1\/bases$/, methods: ['GET', 'POST'], name: 'bases', account: true },
  { re: /^\/api\/v1\/bases\/(\d{1,12})$/, methods: ['PATCH', 'DELETE'], name: 'base', account: true },
  { re: /^\/api\/v1\/bases\/(\d{1,12})\/codes$/, methods: ['POST'], name: 'basecodes', account: true },
  {
    re: /^\/api\/v1\/bases\/(\d{1,12})\/codes\/(\d{1,12})$/,
    methods: ['GET', 'PATCH', 'DELETE'],
    name: 'basecode',
    account: true,
  },
  { re: /^\/api\/v1\/me\/bases$/, methods: ['DELETE'], name: 'mybases', account: true },
  // RCP-0057, nur für Betreiber
  { re: /^\/api\/v1\/setup$/, methods: ['GET'], name: 'setup' },
  { re: /^\/api\/v1\/setup\/accounts$/, methods: ['POST'], name: 'setupaccounts' },
  { re: /^\/api\/v1\/setup\/accounts\/(\d{1,12})$/, methods: ['DELETE'], name: 'setupaccount' },
  { re: /^\/api\/v1\/setup\/main$/, methods: ['PUT'], name: 'setupmain' },
  { re: /^\/api\/v1\/setup\/server$/, methods: ['PUT'], name: 'setupserver' },
  // RCP-0059, nur für Betreiber
  { re: /^\/api\/v1\/setup\/piscord$/, methods: ['PUT'], name: 'setuppiscord' },
  { re: /^\/api\/v1\/setup\/auto$/, methods: ['PUT'], name: 'setupauto' },
];
const SETUP_ROUTES = new Set([
  'setup',
  'setupaccounts',
  'setupaccount',
  'setupmain',
  'setupserver',
  'setuppiscord',
  'setupauto',
]);
/** RCP-0057: Antwort an Nicht-Betreiber, auf allen Wegen der Einrichtung gleich (auch vor jeder Prüfung des Rumpfs) */
const NOT_OPERATOR = { error: 'not_operator', text: 'Den Server richten nur Betreiber des Companion-Servers ein' };
const MAP_ROUTES = new Set(['mapitems', 'mapitem']);
const BASE_ROUTES = new Set(['bases', 'base', 'basecodes', 'basecode', 'mybases']);
/** Wege ohne Token (RCP-0052, nur mit Anmeldung per Steam) und ihre Methode */
const PUBLIC: Record<string, string> = {
  '/api/v1/auth': 'GET',
  '/api/v1/auth/token': 'POST',
  '/auth/steam/start': 'GET',
  '/auth/steam/return': 'GET',
  '/auth/done': 'GET',
};
/** Kopfzeilen jeder Antwort unter `/auth/` und auf `/api/v1/auth…` */
const AUTH_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
};
/** Relay-ID eines Rust-Servers, wie die App sie meldet: druckbares ASCII ohne Leerzeichen */
const RELAY_RE = /^[\x21-\x7e]{1,128}$/;
const NO_USER = { error: 'no_user', text: 'Token von der Kommandozeile gehört keinem Steam-Account' };
const NO_REPORT = {
  error: 'no_report',
  text: 'Keine gültige Team-Meldung für diesen Rust-Server: die App meldet das Team, sobald sie verbunden ist',
};

/** Ein geprüftes Geräte-Token: Token der Kommandozeile (`userId` `null`) oder Gerät eines Nutzers */
interface Who {
  id: number;
  name: string;
  userId: number | null;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const page = (text: string) =>
  `<!doctype html>\n<html lang="de"><head><meta charset="utf-8"><title>rust-companion</title></head><body><p>${escapeHtml(text)}</p></body></html>\n`;

/** Status und Fehlerkennung je Ergebnis des Kerns, das keine Änderung ist */
const OUTCOME_STATUS: Record<string, number> = {
  not_found: 404,
  ambiguous: 409,
  too_many: 409,
  too_many_servers: 409,
  stale_team: 409,
  no_server: 409,
  no_mapping: 409,
  no_data: 409,
  limited: 503,
  off: 503,
  bm_error: 502,
};

export function createApiServer(opts: {
  tracker: AppTracker;
  tokens: TokenStore;
  version: string;
  /** läuft der Server mit Piscord? (mit `piscordControl`: eingeschaltet und verfügbar) */
  piscord: boolean;
  /** RCP-0059: Piscord zur Laufzeit an/aus, Bot-Code einlösen; ohne: `PUT /setup/piscord` gibt es nicht */
  piscordControl?: PiscordControl;
  /** RCP-0059: aktiver Server folgt dem Haupt-Account; ohne: `PUT /setup/auto` gibt es nicht */
  autoServer?: AutoServer;
  log: Log;
  now?: () => number;
  limits?: Partial<ApiLimits>;
  /** Anmeldung per Steam, Nutzer und Teams (RCP-0052); ohne: wie RCP-0051 (Geräte von Nutzern gelten dann nicht) */
  account?: { login: Login; users: UserStore; teams: Teams; map?: SharedMap; bases?: SharedBases };
  /** Steam Web API mit dem Schlüssel des Betreibers (RCP-0053, `RC_STEAM_KEY`); ohne: 409 `no_steam_key` */
  steam?: SteamLookup;
  /** Einrichtung des Servers (RCP-0057); ohne: die Wege `/api/v1/setup…` gibt es nicht */
  setup?: AppSetup;
}): ApiServer {
  const { tracker, tokens, version, log, account, steam, setup, piscordControl, autoServer } = opts;
  /** RCP-0059: Piscord eingeschaltet (bzw. ohne Schalter: konfiguriert) */
  const piscordOn = () => (piscordControl ? piscordControl.state().enabled : opts.piscord);
  const now = opts.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const byAddress = buckets(limits.perAddress, now);
  const byToken = buckets(limits.perToken, now);
  const writesByToken = buckets(limits.writesPerToken, now);
  const teamByUser = buckets(limits.teamReportsPerUser, now);
  const searches = buckets(limits.searchesPerUser, now);
  const bmByUser = buckets(limits.bmPerUser, now);
  const resolvesPerDay = buckets(limits.resolvesPerUserDay, now);
  const mapWrites = buckets(limits.mapWritesPerUser, now);
  const baseWrites = buckets(limits.baseWritesPerUser, now);
  const revealsByUser = buckets(limits.codeRevealsPerUser, now);
  const revealsByCode = buckets(limits.codeRevealsPerCode, now);
  const setupLinks = buckets(limits.setupLinksPerUser, now);
  const botCodes = buckets(limits.setupBotCodesPerUser, now);
  /** Betreiber mit laufender Kopplung (RCP-0057): höchstens eine je Betreiber */
  const linkingBy = new Set<string>();
  /** eigene Abrufe der Online-Liste je Nutzer und Rust-Server (Nacharbeit RCP-0053) */
  const ownFetch = new Map<string, { at: number; online: Awaited<ReturnType<AppTracker['servers']['fetch']>> }>();
  /** Pause nach HTTP 429 von Steam; Zustand „Schlüssel abgelehnt“ fürs Log (eine Zeile je Wechsel) */
  let steamPausedUntil = 0;
  let steamRejected = false;
  let rejected = 0;
  let rejectedLogged = -Infinity;
  let rejectedTimer: NodeJS.Timeout | undefined;
  function flushRejected(): void {
    rejectedTimer = undefined;
    if (rejected === 0) return;
    log('api', `${rejected} Anfrage(n) ohne gültiges Geräte-Token abgelehnt`);
    rejected = 0;
    rejectedLogged = now();
  }
  /** Anfragen, deren Rumpf ganz gelesen wurde */
  const consumed = new WeakSet<http.IncomingMessage>();
  /** Hat die Anfrage einen Rumpf, der nicht (ganz) gelesen wurde? Dann schließt die Verbindung nach der Antwort. */
  const unread = (req: http.IncomingMessage) =>
    !consumed.has(req) &&
    (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0);

  /** Antwort unter `/auth/`: Weiterleitung oder schlichte Seite, immer mit `AUTH_HEADERS` */
  function sendPage(res: http.ServerResponse, p: AuthPage): void {
    if (res.headersSent) return void res.destroy();
    const cookie = p.cookie ? { 'Set-Cookie': p.cookie } : {};
    const close = unread(res.req) ? { Connection: 'close' } : {};
    if (p.kind === 'redirect') {
      res.writeHead(302, { ...AUTH_HEADERS, Location: p.location, 'Content-Length': '0', ...cookie, ...close });
      return void res.end();
    }
    const html = page(p.text);
    res.writeHead(p.status, {
      ...AUTH_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(html)),
      ...p.headers,
      ...cookie,
      ...close,
    });
    res.end(html);
  }

  function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    let text = JSON.stringify(body);
    if (Buffer.byteLength(text) > limits.responseBytes) {
      status = 500;
      text = JSON.stringify({ error: 'too_large', text: 'Antwort zu groß' });
    }
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(text)),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
      ...(unread(res.req) && { Connection: 'close' }),
    });
    res.end(text);
  }

  /** Liest den Rumpf als JSON-Objekt; nur `application/json`, höchstens `bodyBytes` */
  function readJson(req: http.IncomingMessage, max = limits.bodyBytes): Promise<Record<string, unknown>> {
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') {
      return Promise.reject(new HttpError(415, 'unsupported_media_type', 'Nur Content-Type: application/json'));
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    const tooLarge = () => new HttpError(413, 'too_large', `Rumpf höchstens ${max} Byte`);
    if (declared > max) return Promise.reject(tooLarge());
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      let done = false;
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > max) {
          done = true;
          req.pause();
          return reject(tooLarge());
        }
        parts.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        consumed.add(req);
        let value: unknown;
        try {
          value = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch {
          return reject(new HttpError(400, 'bad_request', 'Rumpf ist kein JSON'));
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return reject(new HttpError(400, 'bad_request', 'Rumpf muss ein JSON-Objekt sein'));
        }
        resolve(value as Record<string, unknown>);
      });
      req.on('error', () => {
        if (!done) reject(new HttpError(400, 'bad_request', 'Rumpf nicht lesbar'));
        done = true;
      });
    });
  }

  /** Text-Feld des Rumpfs; `undefined`, wenn es fehlt */
  function field(body: Record<string, unknown>, name: string, max: number): string | undefined {
    const value = body[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.length > max) {
      throw new HttpError(400, 'bad_request', `„${name}“ muss Text mit höchstens ${max} Zeichen sein`);
    }
    return value;
  }

  const bmServer = () => {
    const m = tracker.mapping();
    return m ? { id: m.bmId, name: m.name } : null;
  };

  /**
   * `/info`; `hidden` (RCP-0052, Nacharbeit): Gerät eines Nutzers ohne Team-Beziehung zum Bot. Dann weder der aktive
   * Rust-Server noch die BM-Zuordnung, und `missing` sagt nichts darüber (leer).
   */
  function info(device: string, hidden = false) {
    const server = hidden ? undefined : tracker.active();
    const mapping = hidden ? null : bmServer();
    const missing: string[] = [];
    if (!hidden) {
      if (!server) missing.push('rustServer');
      if (!tracker.enabled) missing.push('battlemetrics');
      else if (server && !mapping) missing.push('bmServer');
    }
    return {
      name: 'rust-companion',
      version,
      api: API_VERSION,
      device,
      piscord: piscordOn(),
      server: server ? { name: server.name } : null,
      battlemetrics: { enabled: tracker.enabled, server: mapping },
      missing,
      // RCP-0052: nur mit Anmeldung per Steam (fehlt das Feld, gibt es keine)
      ...(account && { login: { steam: true } }),
    };
  }

  /** Name eines Besitzers in Antworten: `self` oder Name des Teammitglieds (RCP-0053) */
  const ownerLabel = (scope: BmScope, owner: number) =>
    owner === scope.owner ? 'self' : (scope.ownerName?.(owner) ?? 'Teammitglied');

  /** Liste ohne Sicht (Token der Kommandozeile ohne Haupt-Account oder aktiven Server) */
  function emptyList() {
    return {
      at: null,
      ageMs: null,
      stale: false,
      reason: tracker.enabled ? 'kein Server gekoppelt' : 'Battlemetrics ist nicht eingerichtet',
      battlemetrics: { enabled: tracker.enabled, server: null },
      server: null,
      weekStart: tracker.weekStart(),
      groups: [],
      entries: 0,
      truncated: false,
    };
  }

  function trackerList(scope: BmScope) {
    const state = tracker.scoped(scope).state();
    const mapping = tracker.servers.mapping(scope.relayId);
    const from = tracker.weekStart();
    const ids = [...new Set(state.groups.flatMap((g) => g.members.map((m) => m.id)))];
    // Nacharbeit RCP-0053: Verlauf erst ab dem frühesten sichtbaren Eintrag je Spieler (kein Leck fremden Trackings)
    const floors = new Map(state.groups.flatMap((g) => g.members.map((m) => [m.id, m.trackedSince] as const)));
    const summary = mapping ? tracker.summary(ids, mapping.bmId, from, floors) : undefined;
    const t = now();
    let left = limits.trackedMax;
    /** Einträge aller Gruppen (ein Spieler in zwei Gruppen zählt zweimal) */
    let entries = 0;
    const groups = state.groups.map((g) => {
      entries += g.members.length;
      const members = g.members.slice(0, Math.max(0, left));
      left -= members.length;
      return {
        key: g.key,
        name: g.name,
        online: g.members.filter((m) => m.online).length,
        total: g.members.length,
        members: members.map((m) => {
          const owners = [...new Set(m.owners.map((o) => ownerLabel(scope, o)))].sort(
            (a, b) => Number(b === 'self') - Number(a === 'self'),
          );
          const seen = summary?.get(m.id);
          return {
            id: m.id,
            name: m.name,
            online: m.online,
            since: m.since,
            sinceKnown: m.known,
            lastSeen: m.lastSeen,
            changedAt: m.online ? m.since : m.lastSeen,
            // RCP-0053
            owner: owners[0] ?? 'self',
            owners,
            origin: m.origin,
            lastLogin: m.online ? m.since : (seen?.lastLogin ?? null),
            weekMs: seen?.onlineMs ?? 0,
          };
        }),
      };
    });
    return {
      at: state.at,
      ageMs: state.at === null ? null : Math.max(0, t - state.at),
      stale: state.stale,
      reason: state.reason,
      battlemetrics: { enabled: tracker.enabled, server: mapping ? { id: mapping.bmId, name: mapping.name } : null },
      server: scope.serverName === undefined ? null : { name: scope.serverName },
      weekStart: from,
      groups,
      entries,
      truncated: entries > limits.trackedMax,
    };
  }

  function history(scope: BmScope, id: string, query: URLSearchParams) {
    const raw = query.get('from');
    const keepFrom = now() - KEEP_DAYS * DAY;
    let from = keepFrom;
    if (raw !== null) {
      if (!/^\d{1,15}$/.test(raw)) throw new HttpError(400, 'bad_request', '„from“ muss ms seit Epoche sein');
      from = Math.max(Number(raw), 0);
    }
    const member = tracker
      .scoped(scope)
      .state()
      .groups.flatMap((g) => g.members)
      .find((m) => m.id === id);
    if (!member) throw new HttpError(404, 'not_found', 'nicht getrackt');
    // Nacharbeit RCP-0053: nie vor dem frühesten sichtbaren Eintrag dieses Spielers
    from = Math.max(from, member.trackedSince);
    const bm = tracker.servers.mapping(scope.relayId);
    const raw2 = bm ? tracker.sections(id, bm.bmId, from, limits.sectionsMax) : { sections: [], truncated: false };
    const found = {
      truncated: raw2.truncated,
      sections: raw2.sections.map((x) => (x.start < from ? { ...x, start: from } : x)),
    };
    return {
      id,
      name: member.name,
      from,
      keepDays: KEEP_DAYS,
      gapMs: GAP_MS,
      battlemetrics: bm ? { id: bm.bmId, name: bm.name } : null,
      reason: bm ? null : tracker.enabled ? 'kein Server zugeordnet' : 'Battlemetrics ist nicht eingerichtet',
      sections: found.sections,
      truncated: found.truncated,
    };
  }

  /** Antwort auf eine Änderung; schreibt erfolgreiche Änderungen mit dem Namen des Geräts ins Log */
  function changed(res: http.ServerResponse, device: string, r: BmTrackOutcome, ok: number, what: string): void {
    if (r.code === 'tracked' || r.code === 'already' || r.code === 'untracked' || r.code === 'regrouped') {
      if (r.code !== 'already')
        log('api', `${device}: ${what} ${r.player?.id ?? '?'}${r.player?.group ? ` (Gruppe ${r.player.group})` : ''}`);
      return send(res, r.code === 'already' ? 200 : ok, {
        result: r.code,
        text: r.text,
        player: r.player ?? null,
        ...(r.skipped && { skipped: r.skipped }),
      });
    }
    if (r.code === 'renamed' || r.code === 'removed') {
      log('api', `${device}: ${what} (${r.group?.players ?? 0} Spieler)`);
      return send(res, ok, {
        result: r.code,
        text: r.text,
        group: r.group ?? null,
        ...(r.skipped && { skipped: r.skipped }),
      });
    }
    const status = OUTCOME_STATUS[r.code] ?? 500;
    send(
      res,
      status,
      {
        error: r.code,
        text: r.text,
        ...(r.candidates && { candidates: r.candidates }),
        ...(r.skipped && { skipped: r.skipped }),
      },
      r.code === 'limited' ? { 'Retry-After': '60' } : {},
    );
  }

  /** Schlüssel der Grenzen je Nutzer (Nacharbeit RCP-0053): Token der Kommandozeile handeln als Haupt-Account */
  const userKey = (who: Who) => {
    if (who.userId !== null) return `u${who.userId}`;
    const main = tracker.mainUser();
    return main === undefined ? `t${who.id}` : `u${main}`;
  };
  /** Bremse für Suchen (RCP-0053): je Nutzer */
  function searchSlot(who: Who): void {
    const wait = searches.take(userKey(who));
    if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Suchen', { 'Retry-After': seconds(wait) });
  }
  /** Bremse für Anfragen an Battlemetrics (Nacharbeit RCP-0053): Tracken per ID, Zuordnen, eigener Abruf; je Nutzer */
  function bmSlot(who: Who): void {
    const wait = bmByUser.take(userKey(who));
    if (wait)
      throw new HttpError(429, 'rate_limited', 'zu viele Anfragen an Battlemetrics', { 'Retry-After': seconds(wait) });
  }

  /**
   * Sicht des Geräts auf einen Rust-Server (RCP-0053). Token der Kommandozeile: Haupt-Account auf dem aktiven Server
   * (`relay` nur gleich diesem). Nutzer: `relay` ist Pflicht (sonst 400, RCP-0056: der Übergang über die
   * Team-Beziehung zum Bot ist entfallen), nur mit gültiger eigener Team-Meldung dafür (sonst 403 `no_report`).
   * `undefined`: Token der Kommandozeile ohne Haupt-Account oder aktiven Server.
   */
  function scopeFor(who: Who, relay: string | null): BmScope | undefined {
    if (relay !== null && !RELAY_RE.test(relay)) throw new HttpError(400, 'bad_request', '„relay“: 1 bis 128 Zeichen');
    if (who.userId === null) {
      const scope = tracker.mainScope('cli');
      if (relay !== null && relay !== scope?.relayId) throw new HttpError(403, NO_REPORT.error, NO_REPORT.text);
      return scope;
    }
    const user = userOf(who);
    if (relay === null) throw new HttpError(400, 'bad_request', '„relay“ fehlt (Relay-ID des Rust-Servers)');
    const own = account!.teams.own(user.id, relay);
    if (!own?.valid) throw new HttpError(403, NO_REPORT.error, NO_REPORT.text);
    return tracker.scope(user.id, relay, { origin: 'app', serverName: own.serverName });
  }

  /**
   * Wie `scopeFor`, aber ohne Sicht (nur Token der Kommandozeile) ein Fehler: 409 `no_server`, beim Entfernen,
   * Ändern und im Verlauf 404 wie bisher (es gibt nichts Sichtbares)
   */
  function scopeOrFail(who: Who, relay: string | null, missing: 'no_server' | 'not_found' = 'no_server'): BmScope {
    const scope = scopeFor(who, relay);
    if (scope) return scope;
    if (missing === 'not_found') throw new HttpError(404, 'not_found', 'nicht gefunden');
    throw new HttpError(409, 'no_server', 'kein Server gekoppelt');
  }

  /** Relay-ID aus dem Pfad (URL-kodiert) */
  function relayOfPath(raw: string): string {
    try {
      return decodeURIComponent(raw);
    } catch {
      throw new HttpError(400, 'bad_request', 'Relay-ID unlesbar');
    }
  }

  /** Antwort auf einen Fehler der Steam Web API; nie Adresse oder Schlüssel, nur Art und Statuscode */
  function steamFailed(r: SteamFailure): never {
    if (r.why === 'unknown') throw new HttpError(404, 'not_found', 'Steam-Profil nicht gefunden');
    if (r.why === 'limited') {
      steamPausedUntil = now() + r.retryMs;
      log('api', 'Steam: Limit erreicht, Pause');
      throw new HttpError(503, 'limited', 'Steam: Limit erreicht', { 'Retry-After': seconds(r.retryMs) });
    }
    if (r.why === 'rejected') {
      if (!steamRejected) log('api', `Steam: Schlüssel abgelehnt (${r.detail ?? 'unbekannt'})`);
      steamRejected = true;
      throw new HttpError(502, 'steam_error', 'Steam lehnt den Schlüssel des Servers ab');
    }
    log('api', `Steam nicht erreichbar (${r.detail ?? 'unbekannt'})`);
    throw new HttpError(502, 'steam_error', 'Steam nicht erreichbar');
  }

  /** `POST /tracker/resolve` (RCP-0053): Steam-Eingabe → Profilname → Kandidaten; die SteamID bleibt nirgends */
  async function resolve(who: Who, body: Record<string, unknown>) {
    const relay = field(body, 'relay', 128) ?? null;
    const input = field(body, 'input', 200)?.trim();
    if (!input) throw new HttpError(400, 'bad_request', '„input“ fehlt (SteamID64 oder Steam-Profiladresse)');
    const scope = scopeOrFail(who, relay);
    if (!steam) throw new HttpError(409, 'no_steam_key', 'Am Server ist kein Steam-Web-API-Schlüssel hinterlegt');
    const parsed = parseSteamInput(input);
    if (!parsed) {
      throw new HttpError(
        400,
        'bad_request',
        'Eingabe: SteamID64, steamcommunity.com/profiles/<SteamID64> oder steamcommunity.com/id/<Name>',
      );
    }
    searchSlot(who);
    const dayWait = resolvesPerDay.take(userKey(who));
    if (dayWait) {
      throw new HttpError(429, 'rate_limited', 'Tagesgrenze für Auflösungen per Steam erreicht', {
        'Retry-After': seconds(dayWait),
      });
    }
    if (now() < steamPausedUntil) {
      throw new HttpError(503, 'limited', 'Steam: Limit erreicht', {
        'Retry-After': seconds(steamPausedUntil - now()),
      });
    }
    let steamId: string;
    if ('vanity' in parsed) {
      const r = await steam.vanity(parsed.vanity);
      if (!r.ok) steamFailed(r);
      steamId = r.steamId;
    } else steamId = parsed.steamId;
    const r = await steam.summary(steamId);
    if (!r.ok) steamFailed(r);
    steamRejected = false;
    const name = printable(r.name, 64);
    if (!name) throw new HttpError(404, 'not_found', 'Steam-Profil ohne Namen');
    if (!tracker.servers.mapping(scope.relayId)) await tracker.servers.autoMap(scope.relayId, scope.serverName);
    const found = await tracker.scoped(scope).candidates(name);
    if (found.code === 'ambiguous' || found.code === 'not_found') {
      return { name, candidates: found.candidates ?? [], text: found.text };
    }
    const status = OUTCOME_STATUS[found.code] ?? 500;
    throw new HttpError(status, found.code, found.text, found.code === 'limited' ? { 'Retry-After': '60' } : {});
  }

  /** `GET /servers/<relay>/players` (RCP-0053): letzter Abruf, Gruppen der Sicht je Spieler */
  async function onlinePlayers(who: Who, scope: BmScope) {
    const mapping = tracker.servers.mapping(scope.relayId);
    const state = tracker.scoped(scope).state();
    const groups = new Map<string, string[]>();
    for (const g of state.groups) {
      for (const m of g.members) groups.set(m.id, [...(groups.get(m.id) ?? []), g.name]);
    }
    let online;
    if (ownView(scope)) online = await tracker.servers.online(scope.relayId);
    else {
      // Nacharbeit RCP-0053: ohne eigene sichtbare Einträge ein eigener Abruf (höchstens 1 je Minute je Nutzer und
      // Server): sein Alter sagt nichts darüber, ob andere diesen Server beobachten
      const key = `${userKey(who)}\u0000${scope.relayId}`;
      const cached = ownFetch.get(key);
      if (cached && now() - cached.at < 60_000) online = cached.online;
      else {
        bmSlot(who);
        online = await tracker.servers.fetch(scope.relayId);
        if (ownFetch.size > 5000) ownFetch.clear();
        ownFetch.set(key, { at: now(), online });
      }
    }
    const t = now();
    const players = (online?.players ?? []).slice(0, limits.onlineMax).map((p) => ({
      id: p.id,
      name: p.name,
      since: p.since,
      sinceKnown: p.known,
      groups: groups.get(p.id) ?? [],
    }));
    return {
      server: mapping ? { id: mapping.bmId, name: mapping.name } : null,
      at: online?.at ?? null,
      ageMs: online ? Math.max(0, t - online.at) : null,
      stale: online !== undefined && t - online.at > 5 * 60_000,
      reason: online ? null : tracker.servers.reason(scope.relayId),
      players,
      total: online?.players.length ?? 0,
      truncated: (online?.players.length ?? 0) > limits.onlineMax,
    };
  }

  /** Hat die Sicht eigene oder sichtbare Einträge auf dem Server, oder ist es der aktive Server des Bots? */
  function ownView(scope: BmScope): boolean {
    if (tracker.active()?.relayId === scope.relayId) return true;
    return tracker.scoped(scope).state().groups.length > 0;
  }

  /** Bezeichnung des Geräts im Log: Name des Tokens der Kommandozeile, bei Nutzern nur Nummern (RCP-0052) */
  const label = (who: Who) => (who.userId === null ? who.name : `Nutzer #${who.userId} (Gerät #${who.id})`);

  /** Steam-Account des Geräts; Token der Kommandozeile haben keinen */
  function userOf(who: Who) {
    if (who.userId === null || !account) throw new HttpError(403, NO_USER.error, NO_USER.text);
    const user = account.users.byId(who.userId);
    if (!user) throw new HttpError(403, NO_USER.error, NO_USER.text);
    return user;
  }

  function teamView(userId: number, relayId: string) {
    const own = account!.teams.own(userId, relayId);
    const t = now();
    return {
      server: own ? own.serverName : null,
      report: own
        ? { at: own.reportedAt, ageMs: Math.max(0, t - own.reportedAt), valid: own.valid, members: own.members }
        : null,
      validDays: TEAM_VALID_MS / (24 * 3_600_000),
      teammates: account!.teams.teammates(userId, relayId).map((m) => ({
        steamId: m.steamId,
        name: m.name,
        lastSeen: m.lastSeen,
        bot: m.bot,
        leader: m.leader,
      })),
    };
  }

  function me(who: Who) {
    const t = now();
    if (who.userId === null) {
      return {
        steamId: null,
        device: { id: who.id, name: who.name },
        devices: [],
        teams: [],
        tracker: { allowed: true },
        // RCP-0057: Token der Kommandozeile gelten als Betreiber
        operator: true,
      };
    }
    const user = userOf(who);
    return {
      steamId: user.steamId,
      // RCP-0057
      operator: user.operator && user.blockedAt === null,
      device: { id: who.id, name: who.name },
      devices: account!.users.devices(user.id).map((d) => ({ ...d, current: d.id === who.id })),
      teams: account!.teams.ownAll(user.id).map((r) => ({
        server: r.serverName,
        reportedAt: r.reportedAt,
        ageMs: Math.max(0, t - r.reportedAt),
        valid: r.valid,
        members: r.members,
        teammates: account!.teams.teammates(user.id, r.relayId).length,
      })),
      // RCP-0056: ohne Bedeutung mehr für die Trackerliste; bleibt, weil die App das Feld streng prüft
      tracker: { allowed: account!.teams.withBot(user.id) },
    };
  }

  /** Prüft eine Team-Meldung (RCP-0052); wirft 400 mit Grund */
  function teamInput(body: Record<string, unknown>) {
    const bad = (text: string) => new HttpError(400, 'bad_request', text);
    const server = body.server;
    if (!server || typeof server !== 'object' || Array.isArray(server)) throw bad('„server“ fehlt');
    const { relay, name } = server as Record<string, unknown>;
    if (typeof relay !== 'string' || !RELAY_RE.test(relay)) throw bad('„server.relay“: 1 bis 128 Zeichen');
    if (typeof name !== 'string' || name.length > 200)
      throw bad('„server.name“ muss Text mit höchstens 200 Zeichen sein');
    const members = body.members;
    if (!Array.isArray(members) || members.length < 1 || members.length > TEAM_MEMBERS_MAX) {
      throw bad(`„members“: 1 bis ${TEAM_MEMBERS_MAX} Mitglieder`);
    }
    const list = members.map((m: unknown) => {
      const o = (m && typeof m === 'object' && !Array.isArray(m) ? m : {}) as Record<string, unknown>;
      if (typeof o.steamId !== 'string' || !STEAM_ID_RE.test(o.steamId)) throw bad('„members[].steamId“: SteamID64');
      if (typeof o.name !== 'string' || o.name.length > 200) throw bad('„members[].name“: Text, höchstens 200 Zeichen');
      return { steamId: o.steamId, name: printable(o.name, 64) };
    });
    if (new Set(list.map((m) => m.steamId)).size !== list.length) throw bad('„members“: SteamID doppelt');
    let leader: string | null = null;
    if (body.leader !== undefined && body.leader !== null && body.leader !== '' && body.leader !== '0') {
      if (typeof body.leader !== 'string' || !list.some((m) => m.steamId === body.leader)) {
        throw bad('„leader“: SteamID eines gemeldeten Mitglieds, "0" oder weglassen');
      }
      leader = body.leader;
    }
    return { relayId: relay, serverName: printable(name, 100) || 'Rust-Server', members: list, leader };
  }

  function relayParam(query: URLSearchParams): string {
    const relay = query.get('relay');
    if (relay === null || query.getAll('relay').length !== 1 || !RELAY_RE.test(relay)) {
      throw new HttpError(400, 'bad_request', '„relay“ fehlt (Relay-ID des Rust-Servers)');
    }
    return relay;
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse, who: Who): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    const found = ROUTES.filter(
      (r) =>
        (setup !== undefined || !SETUP_ROUTES.has(r.name)) &&
        (!r.account ||
          (account &&
            (account.map || !MAP_ROUTES.has(r.name)) &&
            ((account.map && account.bases) || !BASE_ROUTES.has(r.name)))),
    )
      .map((r) => ({ r, m: r.re.exec(url.pathname) }))
      .find((x) => x.m);
    if (!found) throw new HttpError(404, 'not_found', 'unbekannter Pfad');
    if (!found.r.methods.includes(method)) {
      throw new HttpError(405, 'method_not_allowed', 'Methode nicht erlaubt', { Allow: found.r.methods.join(', ') });
    }
    const name = found.r.name;
    if (SETUP_ROUTES.has(name)) return setupRoute(req, res, who, method, name, found.m!);
    if (name === 'team' && method === 'PUT') {
      const user = userOf(who);
      const wait = teamByUser.take(String(user.id));
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Team-Meldungen', { 'Retry-After': seconds(wait) });
      const input = teamInput(await readJson(req, limits.teamBodyBytes));
      if (account!.teams.report(user.id, user.steamId, input) === 'wrong_account') {
        throw new HttpError(
          422,
          'wrong_account',
          'Deine SteamID steht nicht in der Meldung: in der App ist ein anderer Steam-Account gekoppelt als angemeldet',
        );
      }
      // RCP-0059: der aktive Server folgt dem Haupt-Account (nur dessen Meldungen zählen)
      autoServer?.reported(user.steamId, input.relayId, input.serverName);
      return send(res, 200, teamView(user.id, input.relayId));
    }
    if (name === 'mapitems' || name === 'mapitem') return mapRoute(req, res, who, method, url, found.m![1]);
    if (BASE_ROUTES.has(name)) return baseRoute(req, res, who, method, url, name, found.m!);
    const write = method !== 'GET';
    if (write) {
      const wait = writesByToken.take(String(who.id));
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Änderungen', { 'Retry-After': seconds(wait) });
    }
    const id = found.m![1];
    const device = label(who);
    if (name === 'info') {
      const hidden = who.userId !== null && !account?.teams.withBot(who.userId);
      return send(res, 200, info(who.name, hidden));
    }
    if (name === 'me') return send(res, 200, me(who));
    if (name === 'team') return send(res, 200, teamView(userOf(who).id, relayParam(url.searchParams)));
    if (name === 'device') {
      const user = userOf(who);
      const revoked = account!.users.revokeDevice(user.id, Number(id));
      if (!revoked) throw new HttpError(404, 'not_found', 'kein eigenes, aktives Gerät mit dieser Nummer');
      log('api', `Nutzer #${user.id}: Gerät #${revoked.id} abgemeldet`);
      return send(res, 200, { result: 'revoked', device: { id: revoked.id, name: revoked.name } });
    }
    const relayQuery = () => {
      const all = url.searchParams.getAll('relay');
      if (all.length > 1) throw new HttpError(400, 'bad_request', '„relay“ nur einmal');
      return all[0] ?? null;
    };
    if (name === 'history') {
      return send(res, 200, history(scopeOrFail(who, relayQuery(), 'not_found'), id!, url.searchParams));
    }
    if (name === 'tracker' && method === 'GET') {
      const scope = scopeFor(who, relayQuery());
      return send(res, 200, scope ? trackerList(scope) : emptyList());
    }
    if (name === 'tracker') {
      const body = await readJson(req);
      const ref = field(body, 'ref', 200)?.trim();
      const group = field(body, 'group', 200) ?? '';
      const relay = field(body, 'relay', 128) ?? null;
      if (!ref)
        throw new HttpError(400, 'bad_request', '„ref“ fehlt (BM-Spieler-ID, Adresse …/players/<ID> oder Name)');
      const scope = scopeOrFail(who, relay);
      // Namen kosten Suchen bei Battlemetrics (RCP-0053)
      if (!/^\d{1,12}$/.test(ref) && !/battlemetrics\.com\/players\/\d/i.test(ref)) searchSlot(who);
      else bmSlot(who);
      return changed(res, device, await tracker.scoped(scope).track(ref, group), 201, 'getrackt');
    }
    if (name === 'resolve') return send(res, 200, await resolve(who, await readJson(req)));
    if (name === 'group') {
      let key: string;
      try {
        key = decodeURIComponent(id!);
      } catch {
        throw new HttpError(400, 'bad_request', 'Gruppe unlesbar');
      }
      const scope = scopeOrFail(who, relayQuery(), 'not_found');
      const list = tracker.scoped(scope);
      if (method === 'DELETE') return changed(res, device, list.removeGroup(key), 200, 'Gruppe entfernt');
      const body = await readJson(req);
      const groupName = field(body, 'name', 200)?.trim();
      if (!groupName) throw new HttpError(400, 'bad_request', '„name“ fehlt');
      return changed(res, device, list.renameGroup(key, groupName), 200, 'Gruppe umbenannt');
    }
    if (name === 'bm' || name === 'bmsearch' || name === 'players') {
      const scope = scopeOrFail(who, relayOfPath(id!));
      if (name === 'players') return send(res, 200, await onlinePlayers(who, scope));
      if (name === 'bmsearch') {
        const q = (url.searchParams.get('q') ?? scope.serverName ?? '').trim();
        if (!q || q.length > 100) throw new HttpError(400, 'bad_request', '„q“: 1 bis 100 Zeichen');
        searchSlot(who);
        const r = await tracker.servers.search(q);
        if ('servers' in r) return send(res, 200, { servers: r.servers });
        const headers: Record<string, string> = r.code === 'limited' ? { 'Retry-After': '60' } : {};
        throw new HttpError(OUTCOME_STATUS[r.code] ?? 500, r.code, r.text, headers);
      }
      if (method === 'GET') {
        const m = tracker.servers.mapping(scope.relayId);
        return send(res, 200, {
          server: m ? { id: m.bmId, name: m.name } : null,
          // Nacharbeit RCP-0053: nur aus der eigenen Sicht (eigene oder sichtbare Einträge, aktiver Server des Bots)
          observed: m !== undefined && ownView(scope) && tracker.servers.observed().includes(m.bmId),
        });
      }
      const body = await readJson(req);
      const ref = field(body, 'id', 200)?.trim();
      if (!ref) throw new HttpError(400, 'bad_request', '„id“ fehlt (BM-Server-ID oder Adresse)');
      // Nacharbeit RCP-0053: eine bestehende Zuordnung ändert nur, wer mit allen Besitzern von Einträgen auf diesem
      // Rust-Server frisch im Team ist (für den aktiven Server zählt der Haupt-Account als Besitzer)
      if (tracker.servers.mapping(scope.relayId)) {
        const owners = new Set(tracker.servers.owners(scope.relayId));
        const main = tracker.mainUser();
        if (main !== undefined && tracker.active()?.relayId === scope.relayId) owners.add(main);
        const allowed = scope.writable ?? [scope.owner];
        if ([...owners].some((o) => !allowed.includes(o))) {
          throw new HttpError(
            403,
            'mapping_locked',
            'Die Zuordnung ändern nur Nutzer, die mit allen anderen Trackern dieses Servers im Team sind; sonst der Betreiber',
          );
        }
      }
      bmSlot(who);
      const r = await tracker.servers.setMapping(scope.relayId, ref);
      if (r.code !== 'mapped') {
        const status = r.code === 'bad_request' ? 400 : (OUTCOME_STATUS[r.code] ?? 500);
        throw new HttpError(status, r.code, r.text, r.code === 'limited' ? { 'Retry-After': '60' } : {});
      }
      log('api', `${device}: Battlemetrics-Zuordnung für ${scope.serverName ?? 'Rust-Server'}: ${r.bmId}`);
      return send(res, 200, { result: 'mapped', server: { id: r.bmId, name: r.name } });
    }
    const scope = scopeOrFail(who, relayQuery(), 'not_found');
    const list = tracker.scoped(scope);
    if (method === 'DELETE') return changed(res, device, list.untrack(id!), 200, 'nicht mehr getrackt');
    const body = await readJson(req);
    const group = field(body, 'group', 200);
    if (group === undefined) throw new HttpError(400, 'bad_request', '„group“ fehlt (leer: Allgemein)');
    return changed(res, device, list.regroup(id!, group), 200, 'Gruppe geändert');
  }

  const seconds = (ms: number) => String(Math.max(1, Math.ceil(ms / 1000)));

  /** RCP-0057: Betreiber? Token der Kommandozeile immer; Nutzer mit Rolle und ohne Sperre */
  function isOperator(who: Who): boolean {
    if (who.userId === null) return true;
    const user = account?.users.byId(who.userId);
    return user !== undefined && user.operator && user.blockedAt === null;
  }

  const accountWire = (a: SetupAccount) => ({
    id: a.id,
    steamId: a.steamId,
    steamName: printable(a.steamName, 64),
    status: a.status,
    expiresAt: a.expiresAt,
    linkedAt: a.linkedAt,
    main: a.main,
    via: a.via,
    servers: a.servers,
  });

  /** Ganzzahlige Kennung im Rumpf (`account`, `server`) */
  function idField(body: Record<string, unknown>, name: string): number {
    const v = body[name];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 2 ** 31) {
      throw new HttpError(400, 'bad_request', `„${name}“: Kennung aus GET /api/v1/setup`);
    }
    return v;
  }

  /**
   * Wege der Einrichtung (RCP-0057). Erst die Rolle (403 `not_operator`, auf allen Wegen gleich), dann Grenzen und
   * Rumpf. Der Rumpf von `POST /setup/accounts` trägt den Code der Facepunch-Anmeldung: er steht nie im Log und in
   * keiner Antwort; Fehler des Rumpfs nennen ihn nicht.
   */
  async function setupRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    who: Who,
    method: string,
    name: string,
    m: RegExpExecArray,
  ): Promise<void> {
    if (!isOperator(who)) throw new HttpError(403, NOT_OPERATOR.error, NOT_OPERATOR.text);
    const core = setup!;
    const device = label(who);
    if (name === 'setup') {
      return send(res, 200, {
        accounts: core.accounts().map(accountWire),
        servers: core.servers(),
        connection: core.status(),
        piscord: piscordOn(),
        // RCP-0059: fehlen die Felder, kennt der Server sie nicht (ältere Version)
        ...(piscordControl && { piscordLink: piscordControl.state() }),
        ...(autoServer && { autoServer: autoServer.state() }),
      });
    }
    if (name === 'setuppiscord' && !piscordControl) throw new HttpError(404, 'not_found', 'unbekannter Pfad');
    if (name === 'setupauto' && !autoServer) throw new HttpError(404, 'not_found', 'unbekannter Pfad');
    const wait = writesByToken.take(String(who.id));
    if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Änderungen', { 'Retry-After': seconds(wait) });
    if (name === 'setupaccounts') {
      const key = who.userId === null ? `t${who.id}` : `u${who.userId}`;
      if (linkingBy.has(key)) throw new HttpError(409, 'busy', 'Eine Kopplung läuft schon');
      const body = await readJson(req, limits.setupBodyBytes);
      const code = body.code;
      if (typeof code !== 'string' || code.length > 512 || !CODE_PATTERN.test(code)) {
        throw new HttpError(
          400,
          'bad_request',
          '„code“ fehlt oder hat nicht die Form eines Codes der Facepunch-Anmeldung',
        );
      }
      if (body.allowOther !== undefined && typeof body.allowOther !== 'boolean') {
        throw new HttpError(400, 'bad_request', '„allowOther“: true oder false');
      }
      // erst ein brauchbarer Rumpf zählt gegen die Grenze der Kopplungen (jede kostet Anfragen bei Facepunch)
      const linkWait = setupLinks.take(key);
      if (linkWait) {
        throw new HttpError(429, 'rate_limited', 'zu viele Kopplungen', { 'Retry-After': seconds(linkWait) });
      }
      // Nutzer: nur der eigene Steam-Account, außer ausdrücklich bestätigt; Token der Kommandozeile haben keinen
      const own = who.userId === null ? undefined : account?.users.byId(who.userId)?.steamId;
      const accept = own === undefined || body.allowOther === true ? undefined : (steamId: string) => steamId === own;
      linkingBy.add(key);
      let r;
      try {
        r = await core.link(code, accept ? { accept } : {});
      } finally {
        linkingBy.delete(key);
      }
      if (r.code === 'linked') {
        log('api', `${device}: Rust+-Account #${r.account.id} ${r.renewal ? 'erneuert' : 'gekoppelt'}`);
        return send(res, r.renewal ? 200 : 201, {
          result: r.renewal ? 'renewed' : 'linked',
          account: accountWire(r.account),
        });
      }
      if (r.code === 'other_account') {
        throw new HttpError(
          403,
          'other_account',
          'Im Fenster war ein anderer Steam-Account angemeldet als deiner; einen anderen Account koppelst du nur nach ausdrücklicher Bestätigung',
        );
      }
      if (r.code === 'code_invalid') {
        throw new HttpError(
          400,
          'code_invalid',
          'Die Anmeldung bei Facepunch war ungültig oder abgelaufen; bitte neu anmelden',
        );
      }
      if (r.code === 'locked') {
        // RCP-0069: Facepunch hat abgelehnt (HTTP 423/429); bis dahin löst der Server keinen Code ein
        throw new HttpError(
          423,
          'link_locked',
          'Facepunch nimmt gerade keine Registrierung an; bitte später erneut versuchen',
          {
            'Retry-After': seconds(r.until - now()),
          },
        );
      }
      if (r.code === 'push_failed') {
        throw new HttpError(
          502,
          'push_failed',
          'Die Push-Registrierung bei Facepunch ist fehlgeschlagen; die Anmeldung ist verbraucht, bitte neu anmelden',
        );
      }
      if (r.code === 'conflict') throw new HttpError(409, 'conflict', 'Der Account ist schon anders gekoppelt');
      throw new HttpError(502, 'facepunch_error', 'Facepunch ist nicht erreichbar; bitte später erneut versuchen');
    }
    if (name === 'setupaccount') {
      const r = await core.unlink(Number(m[1]));
      if (r.code === 'not_found') throw new HttpError(404, 'not_found', 'keine Kopplung mit dieser Kennung');
      log('api', `${device}: Rust+-Account #${m[1]} entkoppelt`);
      return send(res, 200, { result: 'unlinked', unregistered: r.unregistered });
    }
    const body = await readJson(req, limits.setupBodyBytes);
    if (name === 'setupmain') {
      const r = core.setMain(idField(body, 'account'));
      if (r.code === 'not_found') throw new HttpError(404, 'not_found', 'keine Kopplung mit dieser Kennung');
      if (r.code === 'no_player') {
        throw new HttpError(
          409,
          'no_player',
          'Der Account hat keine gültige Kopplung mit Spieler-Token für den aktiven Server (im Spiel mit dem Server koppeln)',
        );
      }
      log('api', `${device}: Haupt-Account #${r.account.id}`);
      return send(res, 200, { result: 'main', account: accountWire(r.account) });
    }
    if (name === 'setuppiscord') return setupPiscord(res, who, device, body);
    if (name === 'setupauto') {
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'bad_request', '„enabled“: true oder false');
      const state = autoServer!.setEnabled(body.enabled);
      log('api', `${device}: Automatik des aktiven Servers ${body.enabled ? 'an' : 'aus'}`);
      return send(res, 200, { result: 'auto', autoServer: state });
    }
    const r = core.useServer(idField(body, 'server'));
    if (r.code === 'not_found') throw new HttpError(404, 'not_found', 'kein Server mit dieser Kennung');
    // RCP-0059: die Handwahl gilt; die Automatik wartet danach ihre Pause ab
    autoServer?.manual();
    log('api', `${device}: aktiver Server ${r.server.name}`);
    return send(res, 200, { result: 'active', server: r.server });
  }

  /**
   * RCP-0059: Piscord an/aus, optional mit Bot-Code. Der Code ist ein Geheimnis: nur im Rumpf, nie im Log, in keiner
   * Antwort; Fehlertexte nennen ihn nicht. Ein abgelehnter Code ändert nichts, der Dienst läuft weiter.
   */
  async function setupPiscord(
    res: http.ServerResponse,
    who: Who,
    device: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'bad_request', '„enabled“: true oder false');
    const code = body.code;
    if (code !== undefined && (typeof code !== 'string' || !BOT_CODE_RE.test(code))) {
      throw new HttpError(400, 'bad_request', '„code“ hat nicht die Form eines Bot-Codes aus Piscord');
    }
    if (code !== undefined && !body.enabled) {
      throw new HttpError(400, 'bad_request', '„code“ nur mit „enabled“: true');
    }
    const control = piscordControl!;
    if (!control.state().available) {
      throw new HttpError(
        409,
        'piscord_unavailable',
        'Auf dem Host ist keine Piscord-Adresse gesetzt (RC_PISCORD_URL); erst danach lässt sich Piscord einschalten',
      );
    }
    if (code !== undefined) {
      const key = who.userId === null ? `t${who.id}` : `u${who.userId}`;
      const wait = botCodes.take(key);
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Bot-Codes', { 'Retry-After': seconds(wait) });
    }
    const r: PiscordSetOutcome = await control.set(body.enabled, code as string | undefined);
    if (r.code === 'ok') {
      log(
        'api',
        `${device}: Piscord ${r.result === 'disabled' ? 'ausgeschaltet' : r.result === 'redeemed' ? 'mit neuem Bot-Code eingeschaltet' : 'eingeschaltet'}`,
      );
      return send(res, 200, { result: r.result, piscordLink: r.state });
    }
    if (r.code === 'busy') throw new HttpError(409, 'busy', 'Eine Änderung an Piscord läuft schon');
    if (r.code === 'unavailable') throw new HttpError(409, 'piscord_unavailable', 'Keine Piscord-Adresse auf dem Host');
    if (r.code === 'code_invalid') {
      throw new HttpError(
        400,
        'bot_code_invalid',
        'Piscord hat den Bot-Code abgelehnt (ungültig, abgelaufen oder schon benutzt); erzeuge in Piscord unter Bots einen neuen',
      );
    }
    if (r.code === 'unreachable') {
      throw new HttpError(504, 'piscord_unreachable', 'Piscord ist nicht erreichbar; nichts geändert');
    }
    throw new HttpError(502, 'piscord_refused', `Piscord hat die Anmeldung abgelehnt (${r.error}); nichts geändert`);
  }

  /** Ein geteilter Karteneintrag in der Form der API, aus der Sicht `a` (RCP-0054) */
  const mapWire = (a: MapAccess, row: MapRow) => ({
    id: String(row.id),
    kind: row.kind,
    name: row.name,
    note: row.note,
    color: row.color,
    icon: row.icon,
    x: row.x,
    y: row.y,
    x2: row.x2,
    y2: row.y2,
    radius: row.radius,
    owner: row.ownerId === a.userId ? 'self' : (a.names.get(row.ownerId) ?? 'Teammitglied'),
    writable: a.writable.has(row.ownerId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // nur Namen der eigenen Sicht; wer sonst zuletzt geändert hat, bleibt offen
    updatedBy: row.updatedBy === a.userId ? 'self' : (a.names.get(row.updatedBy) ?? null),
  });

  /**
   * `/api/v1/map/items…` (RCP-0054): nur Geräte von Nutzern, mit gültiger eigener Team-Meldung für `relay`. Fremde
   * und unbekannte Einträge antworten gleich (404); `rev` ist ein Hash der eigenen Sicht.
   */
  async function mapRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    who: Who,
    method: string,
    url: URL,
    rawId: string | undefined,
  ): Promise<void> {
    const map = account!.map!;
    const user = userOf(who);
    if (method !== 'GET') {
      const wait = mapWrites.take(String(user.id));
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Änderungen', { 'Retry-After': seconds(wait) });
    }
    const body = method === 'POST' || method === 'PATCH' ? await readJson(req) : {};
    const param = (key: string): string | undefined => {
      const all = url.searchParams.getAll(key);
      if (all.length > 1) throw new HttpError(400, 'bad_request', `„${key}“ nur einmal`);
      return all[0];
    };
    const relay = method === 'POST' ? body.relay : param('relay');
    const wipe = method === 'POST' ? body.wipe : param('wipe');
    if (typeof relay !== 'string' || !RELAY_RE.test(relay)) {
      throw new HttpError(400, 'bad_request', '„relay“ fehlt (Relay-ID des Rust-Servers)');
    }
    const size = typeof wipe === 'string' ? wipeSize(wipe) : undefined;
    if (typeof wipe !== 'string' || size === undefined) {
      throw new HttpError(400, 'bad_request', '„wipe“ fehlt (Kennung Seed:Größe:Wipe-Zeit)');
    }
    const fields = () => {
      const { relay: _r, wipe: _w, updatedAt: _u, ...rest } = body;
      const parsed = parseMapFields(rest, size);
      if (!parsed.ok) throw new HttpError(400, 'bad_request', parsed.text);
      return parsed.fields;
    };
    // erst die Eingabe, dann die Meldung, dann der Eintrag: fremde und unbekannte IDs laufen denselben Weg
    const input = method === 'POST' || method === 'PATCH' ? fields() : undefined;
    let expected: number | undefined;
    if (method === 'PATCH') {
      const v = body.updatedAt;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        throw new HttpError(400, 'bad_request', '„updatedAt“ fehlt (bearbeiteter Stand)');
      }
      expected = v;
    } else if (method === 'DELETE') {
      const v = param('updatedAt');
      if (v !== undefined) {
        if (!/^\d{1,15}$/.test(v)) throw new HttpError(400, 'bad_request', '„updatedAt“: ms seit Epoche');
        expected = Number(v);
      }
    }
    const own = account!.teams.own(user.id, relay);
    if (!own?.valid) throw new HttpError(403, NO_REPORT.error, NO_REPORT.text);
    account!.bases?.cleanup();
    map.cleanup();
    // Nacharbeit RCP-0055: `peek=1` liest nur (Stand „letzter bekannter Wipe“ der App), meldet keine Kennung; der Weg
    // der Karte löst nie das Löschen geteilter Codes aus
    if (param('peek') !== '1') map.seen(user.id, relay, wipe);
    const a = map.access(user.id, relay);
    const device = label(who);
    if (method === 'GET') {
      const items = map.list(a, wipe).map((row) => mapWire(a, row));
      const rev = mapRev(items);
      if (param('rev') === rev) return send(res, 200, { rev, unchanged: true });
      return send(res, 200, {
        rev,
        unchanged: false,
        items,
        own: { count: map.ownCount(user.id, relay, wipe), max: MAP_LIMITS.perWipe },
      });
    }
    const id = rawId === undefined ? 0 : Number(rawId);
    const r =
      method === 'POST'
        ? map.create(a, wipe, input!)
        : method === 'PATCH'
          ? map.update(a, wipe, id, input!, expected!)
          : map.remove(a, wipe, id, expected);
    if (r.code === 'ok') {
      const what = method === 'POST' ? 'angelegt' : method === 'PATCH' ? 'geändert' : 'gelöscht';
      log('api', `${device}: Karteneintrag #${r.row.id} ${what}`);
      if (method === 'DELETE') return send(res, 200, { result: 'deleted', id: String(r.row.id) });
      return send(res, method === 'POST' ? 201 : 200, {
        result: method === 'POST' ? 'created' : 'updated',
        item: mapWire(a, r.row),
      });
    }
    if (r.code === 'not_found') throw new HttpError(404, 'not_found', 'Eintrag nicht gefunden');
    if (r.code === 'bad_request') throw new HttpError(400, 'bad_request', r.text);
    if (r.code === 'changed') {
      return send(res, 409, {
        error: 'changed',
        text: 'Der Eintrag wurde inzwischen geändert',
        item: mapWire(a, r.row),
      });
    }
    if (r.code === 'stale_team') {
      throw new HttpError(
        409,
        'stale_team',
        `Nur lesen: Der Eintrag gehört ${r.owner}. Ändern geht erst wieder, wenn eure beiden Apps in den letzten 24 Stunden am Companion-Server waren`,
      );
    }
    if (r.code === 'too_many_servers') {
      throw new HttpError(
        409,
        'too_many_servers',
        `Du teilst schon Marker auf ${MAP_LIMITS.servers} Rust-Servern; lösch dort erst welche`,
      );
    }
    throw new HttpError(409, 'too_many', r.text);
  }

  /** Name eines Nutzers aus der Sicht `a`: `self`, Name eines sichtbaren Teammitglieds oder `null` */
  const nameIn = (a: MapAccess, userId: number): string | null =>
    userId === a.userId ? 'self' : (a.names.get(userId) ?? null);
  /** Ein Code ohne Wert, in der Form der API (RCP-0055) */
  const codeWire = (a: MapAccess, c: CodeInfo & { lastViewed?: { userId: number; at: number } | null }) => ({
    id: String(c.id),
    label: c.label,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    updatedBy: nameIn(a, c.updatedBy),
    // Abrufe von Nutzern außerhalb der Sicht sieht nur der Besitzer der Basis, ohne Namen (Nacharbeit RCP-0055)
    lastViewed: c.lastViewed
      ? { by: nameIn(a, c.lastViewed.userId) ?? 'ehemaliges Teammitglied', at: c.lastViewed.at }
      : null,
  });
  /** Eine geteilte Basis in der Form der API, aus der Sicht `a`; die Codes nur mit Bezeichnung */
  const baseWire = (a: MapAccess, b: ListedBase) => ({
    id: String(b.row.id),
    name: b.row.name,
    note: b.row.note,
    markerId: b.markerId === null ? null : String(b.markerId),
    owner: b.row.ownerId === a.userId ? 'self' : (a.names.get(b.row.ownerId) ?? 'Teammitglied'),
    writable: b.writable,
    createdAt: b.row.createdAt,
    updatedAt: b.row.updatedAt,
    updatedBy: nameIn(a, b.row.updatedBy),
    codes: b.codes.map((c) => codeWire(a, c)),
  });

  /**
   * `/api/v1/bases…` (RCP-0055): nur Geräte von Nutzern, mit gültiger eigener Team-Meldung für `relay`. Lesen mit
   * Team-Beziehung; Ändern fremder Basen und Codes und jeder Abruf eines Codes nur mit frischer Beziehung (403
   * `stale_team`). Fremde und unbekannte IDs antworten gleich (404). Codes nie in einer Liste, nie in einem Fehler.
   */
  async function baseRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    who: Who,
    method: string,
    url: URL,
    name: string,
    m: RegExpExecArray,
  ): Promise<void> {
    const bases = account!.bases!;
    const map = account!.map!;
    const user = userOf(who);
    const device = label(who);
    const reveal = name === 'basecode' && method === 'GET';
    if (reveal) {
      const wait = revealsByUser.take(String(user.id));
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Abrufe von Codes', { 'Retry-After': seconds(wait) });
    } else if (method !== 'GET') {
      const wait = baseWrites.take(String(user.id));
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Änderungen', { 'Retry-After': seconds(wait) });
    }
    if (name === 'mybases') {
      const r = bases.removeAllOf(user.id);
      log('api', `${device}: alle eigenen geteilten Basen gelöscht (${r.bases} Basen, ${r.codes} Codes)`);
      return send(res, 200, { result: 'deleted', bases: r.bases, codes: r.codes });
    }
    const body = method === 'POST' || method === 'PATCH' ? await readJson(req, limits.baseBodyBytes) : {};
    const param = (key: string): string | undefined => {
      const all = url.searchParams.getAll(key);
      if (all.length > 1) throw new HttpError(400, 'bad_request', `„${key}“ nur einmal`);
      return all[0];
    };
    const viaBody = name === 'bases' && method === 'POST';
    const relay = viaBody ? body.relay : param('relay');
    const wipe = viaBody ? body.wipe : param('wipe');
    if (typeof relay !== 'string' || !RELAY_RE.test(relay)) {
      throw new HttpError(400, 'bad_request', '„relay“ fehlt (Relay-ID des Rust-Servers)');
    }
    if (typeof wipe !== 'string' || wipeSize(wipe) === undefined) {
      throw new HttpError(400, 'bad_request', '„wipe“ fehlt (Kennung Seed:Größe:Wipe-Zeit)');
    }
    // erst die Eingabe, dann die Meldung, dann die Basis: fremde und unbekannte IDs laufen denselben Weg
    let fields: ReturnType<typeof parseBaseFields> | undefined;
    let codeFields: ReturnType<typeof parseCodeFields> | undefined;
    if (name === 'bases' && method === 'POST') fields = parseBaseFields(body, false);
    if (name === 'base' && method === 'PATCH') fields = parseBaseFields(body, true);
    if (name === 'basecodes') codeFields = parseCodeFields(body, true);
    if (name === 'basecode' && method === 'PATCH') codeFields = parseCodeFields(body, false);
    if (fields && !fields.ok) throw new HttpError(400, 'bad_request', fields.text);
    if (codeFields && !codeFields.ok) throw new HttpError(400, 'bad_request', codeFields.text);
    let expected: number | undefined;
    if (name === 'base' && method === 'PATCH') {
      const v = body.updatedAt;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        throw new HttpError(400, 'bad_request', '„updatedAt“ fehlt (bearbeiteter Stand)');
      }
      expected = v;
    } else if (name === 'base' && method === 'DELETE') {
      const v = param('updatedAt');
      if (v !== undefined) {
        if (!/^\d{1,15}$/.test(v)) throw new HttpError(400, 'bad_request', '„updatedAt“: ms seit Epoche');
        expected = Number(v);
      }
    }
    const own = account!.teams.own(user.id, relay);
    if (!own?.valid) throw new HttpError(403, NO_REPORT.error, NO_REPORT.text);
    bases.cleanup();
    map.cleanup();
    // Nacharbeit RCP-0055: `peek=1` liest nur; sonst zählt die Meldung für die Bestätigung des Wipes (zweimal dieselbe
    // neue Kennung, 60 s auseinander), erst dann gehen Codes früherer Wipes
    if (param('peek') !== '1') {
      map.seen(user.id, relay, wipe);
      bases.reported(user.id, relay, wipe);
    }
    const a = map.access(user.id, relay);
    const baseId = m[1] === undefined ? 0 : Number(m[1]);
    const codeId = m[2] === undefined ? 0 : Number(m[2]);
    const NOT_FOUND = new HttpError(404, 'not_found', 'Basis oder Code nicht gefunden');
    const stale = (owner: string, what: 'code' | 'change') =>
      new HttpError(
        403,
        'stale_team',
        what === 'code'
          ? `Der Code gehört zur Basis von ${owner}. Codes gibt der Companion-Server nur heraus, wenn eure beiden Apps in den letzten 24 Stunden hier waren`
          : `Nur lesen: Die Basis gehört ${owner}. Ändern geht erst wieder, wenn eure beiden Apps in den letzten 24 Stunden am Companion-Server waren`,
      );
    const UNAVAILABLE = new HttpError(
      503,
      'codes_unavailable',
      'Türcodes sind an diesem Companion-Server gerade nicht lesbar (Schlüsseldatei fehlt oder passt nicht); der Betreiber muss sie wiederherstellen',
    );

    if (name === 'bases' && method === 'GET') {
      const list = bases.list(a, wipe).map((b) => baseWire(a, b));
      return send(res, 200, {
        bases: list,
        own: { count: bases.ownCount(user.id, relay, wipe), max: BASE_LIMITS.perWipe },
        codes: { readable: bases.codesReadable(), max: BASE_LIMITS.codesPerBase },
      });
    }
    if (name === 'bases' || name === 'base') {
      const f = fields?.ok ? fields.fields : undefined;
      const r =
        method === 'POST'
          ? bases.create(a, wipe, f!)
          : method === 'PATCH'
            ? bases.update(a, wipe, baseId, f!, expected!)
            : bases.remove(a, wipe, baseId, expected);
      if (r.code === 'ok') {
        const what = method === 'POST' ? 'angelegt' : method === 'PATCH' ? 'geändert' : 'gelöscht';
        log('api', `${device}: Basis #${r.base.id} ${what}`);
        if (method === 'DELETE') return send(res, 200, { result: 'deleted', id: String(r.base.id) });
        const listed = bases.visibleBase(a, wipe, r.base.id)!;
        return send(res, method === 'POST' ? 201 : 200, {
          result: method === 'POST' ? 'created' : 'updated',
          base: baseWire(a, listed),
        });
      }
      if (r.code === 'not_found') throw NOT_FOUND;
      if (r.code === 'bad_request') throw new HttpError(400, 'bad_request', r.text);
      if (r.code === 'stale_team') throw stale(r.owner, 'change');
      if (r.code === 'changed') {
        return send(res, 409, {
          error: 'changed',
          text: 'Die Basis wurde inzwischen geändert',
          base: baseWire(a, bases.visibleBase(a, wipe, r.base.id)!),
        });
      }
      if (r.code === 'name_taken')
        throw new HttpError(409, 'name_taken', 'Eine geteilte Basis mit diesem Namen gibt es schon');
      if (r.code === 'too_many_servers') {
        throw new HttpError(
          409,
          'too_many_servers',
          `Du teilst schon Basen auf ${BASE_LIMITS.servers} Rust-Servern; lösch dort erst welche`,
        );
      }
      throw new HttpError(409, 'too_many', r.text);
    }
    if (reveal) {
      const r = bases.reveal(
        a,
        wipe,
        baseId,
        codeId,
        // je Code und Nutzer: fremde Abrufe sperren den Besitzer nie (Nacharbeit RCP-0055)
        () => revealsByCode.take(`${codeId}:${user.id}`) === 0,
      );
      if (r === undefined) {
        throw new HttpError(429, 'rate_limited', 'Du hast diesen Code gerade zu oft abgerufen', {
          'Retry-After': '60',
        });
      }
      if (r.code === 'not_found') throw NOT_FOUND;
      if (r.code === 'stale_team') throw stale(r.owner, 'code');
      if (r.code === 'codes_unavailable') {
        if (r.why === 'unreadable') log('api', `Türcode #${codeId} nicht entschlüsselbar (Schlüssel passt nicht?)`);
        throw UNAVAILABLE;
      }
      log('api', `${device}: Türcode #${codeId} (Basis #${baseId}) abgerufen`);
      return send(res, 200, { code: r.value }, { 'Cache-Control': 'no-store' });
    }
    const c = codeFields?.ok ? codeFields : undefined;
    const r =
      name === 'basecodes'
        ? bases.createCode(a, wipe, baseId, c!.label, c!.code!)
        : method === 'PATCH'
          ? bases.updateCode(a, wipe, baseId, codeId, c!.label, c!.code)
          : bases.removeCode(a, wipe, baseId, codeId);
    if (r.code === 'ok') {
      const what = name === 'basecodes' ? 'angelegt' : method === 'PATCH' ? 'geändert' : 'gelöscht';
      log('api', `${device}: Türcode #${r.info.id} (Basis #${baseId}) ${what}`);
      if (method === 'DELETE') return send(res, 200, { result: 'deleted', id: String(r.info.id) });
      return send(res, name === 'basecodes' ? 201 : 200, {
        result: name === 'basecodes' ? 'created' : 'updated',
        code: codeWire(a, r.info),
      });
    }
    if (r.code === 'not_found') throw NOT_FOUND;
    if (r.code === 'stale_team') throw stale(r.owner, 'change');
    if (r.code === 'codes_unavailable') throw UNAVAILABLE;
    throw new HttpError(409, 'too_many', r.text);
  }

  /**
   * Wege ohne Token (RCP-0052): Anmeldung per Steam. Anfragen zu einem bekannten, laufenden Vorgang (`state` im
   * Rücksprung, in `done` und im Token-Abruf) zählen nur gegen dessen eigene kleine Grenze: ein begonnener Vorgang kommt
   * zu Ende, auch wenn andere den gemeinsamen Eimer der Adresse leeren. Alles andere belastet den Eimer der Adresse wie
   * Anfragen ohne Token.
   */
  async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const { login } = account!;
    const isPage = url.pathname.startsWith('/auth/');
    const reject = (status: number, code: string, text: string, headers: Record<string, string>) =>
      isPage
        ? sendPage(res, { kind: 'page', status, text: `${text}.`, headers })
        : send(res, status, { error: code, text }, { ...AUTH_HEADERS, ...headers });
    const method = req.method ?? 'GET';
    const allowed = PUBLIC[url.pathname]!;
    if (method !== allowed) {
      const wait = byAddress.take(req.socket.remoteAddress ?? '');
      if (wait) return reject(429, 'rate_limited', 'Zu viele Anfragen', { 'Retry-After': seconds(wait) });
      return reject(405, 'method_not_allowed', 'Methode nicht erlaubt', { Allow: allowed });
    }
    let body: Record<string, unknown> | undefined;
    let bodyError: HttpError | undefined;
    let state: string | null = null;
    if (url.pathname === '/auth/steam/return' || url.pathname === '/auth/done') state = url.searchParams.get('state');
    if (url.pathname === '/api/v1/auth/token') {
      try {
        body = await readJson(req);
        if (typeof body.state === 'string') state = body.state;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        bodyError = e;
      }
    }
    const gate = state === null ? 'unknown' : login.admit(state);
    if (gate === 'limited')
      return reject(429, 'rate_limited', 'Zu viele Anfragen zu dieser Anmeldung', { 'Retry-After': '60' });
    if (gate === 'unknown') {
      const wait = byAddress.take(req.socket.remoteAddress ?? '');
      if (wait) return reject(429, 'rate_limited', 'Zu viele Anfragen', { 'Retry-After': seconds(wait) });
    }
    if (url.pathname === '/auth/steam/start') return sendPage(res, login.start(url.searchParams));
    if (url.pathname === '/auth/steam/return')
      return sendPage(res, await login.ret(url.searchParams, req.headers.cookie));
    if (url.pathname === '/auth/done') return sendPage(res, login.done(url.searchParams));
    if (url.pathname === '/api/v1/auth') {
      return send(res, 200, { name: 'rust-companion', api: API_VERSION, login: { steam: true } }, AUTH_HEADERS);
    }
    if (bodyError) return send(res, bodyError.status, { error: bodyError.code, text: bodyError.text }, AUTH_HEADERS);
    const r = login.token(body!);
    return send(res, r.status, r.body, { ...AUTH_HEADERS, ...r.headers });
  }

  /** Antworten auf öffentliche Wege tragen immer die Sicherheits-Kopfzeilen, auch bei 414 und 500 */
  const isPublic = (raw: string | undefined) =>
    account !== undefined && /^\/(?:auth\/|api\/v1\/auth(?:[/?]|$))/.test(raw ?? '');

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Rumpf, der nicht gelesen wurde: `send` schließt die Verbindung nach der Antwort (`unread`)
    try {
      if ((req.url ?? '').length > limits.urlBytes) throw new HttpError(414, 'uri_too_long', 'Adresse zu lang');
      if (account) {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (Object.hasOwn(PUBLIC, url.pathname)) return await publicRoute(req, res, url);
      }
      // erst das Token: gültige Token laufen nur über ihren eigenen Eimer, nie über den der Adresse. Immer dieselbe
      // Arbeit: ohne Kopfzeile wird ein leeres Token geprüft.
      const header = req.headers.authorization ?? '';
      const presented = /^Bearer +(\S+)$/i.exec(header)?.[1] ?? '';
      const verified = tokens.verify(presented);
      // Geräte von Nutzern gelten nur mit eingeschalteter Anmeldung (RCP-0052)
      const who = verified && (verified.userId === null || account) ? verified : undefined;
      if (!who) {
        // nur Anfragen ohne gültiges Token belasten den Eimer der Adresse
        const wait = byAddress.take(req.socket.remoteAddress ?? '');
        if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Anfragen', { 'Retry-After': seconds(wait) });
        rejected += 1;
        const later = rejectedLogged + 60_000 - now();
        if (later <= 0) flushRejected();
        else {
          // die Zahl der folgenden Minute schreibt ein Zeitgeber nach (Nacharbeit RCP-0052)
          rejectedTimer ??= setTimeout(flushRejected, later);
          rejectedTimer.unref();
        }
        return send(res, 401, UNAUTHORIZED, { 'WWW-Authenticate': 'Bearer' });
      }
      const tokenWait = byToken.take(String(who.id));
      if (tokenWait) {
        throw new HttpError(429, 'rate_limited', 'zu viele Anfragen', { 'Retry-After': seconds(tokenWait) });
      }
      await route(req, res, who);
    } catch (e) {
      const extra = isPublic(req.url) ? AUTH_HEADERS : {};
      if (e instanceof HttpError)
        return send(res, e.status, { error: e.code, text: e.text }, { ...extra, ...e.headers });
      log('api', `Anfrage fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
      send(res, 500, { error: 'internal', text: 'interner Fehler' }, extra);
    }
  }

  const server = http.createServer(
    { maxHeaderSize: 8192, connectionsCheckingInterval: 1000, requestTimeout: limits.requestTimeoutMs },
    (req, res) => void handle(req, res),
  );
  server.headersTimeout = limits.headersTimeoutMs;
  server.requestTimeout = limits.requestTimeoutMs;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  server.maxConnections = limits.maxConnections;
  server.setTimeout(limits.idleMs, (socket) => socket.destroy());

  return {
    listen(host, port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host, port }, () => {
          server.off('error', reject);
          resolve((server.address() as AddressInfo).port);
        });
      });
    },
    close() {
      clearTimeout(rejectedTimer);
      flushRejected();
      account?.login.close();
      return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
