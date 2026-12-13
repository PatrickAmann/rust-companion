// Anmeldung per Steam am Companion-Server (RCP-0052): OpenID 2.0 von Hand, ohne Abhängigkeit.
//
// 1. `GET /auth/steam/start?challenge=<base64url(sha256(verifier))>`: Vorgang mit zufälliger `state` (10 min,
//    höchstens 2000 offen), Cookie zur Bindung an den Browser, Weiterleitung zu Steam. `return_to` und `realm` kommen
//    nur aus `RC_API_PUBLIC_URL`, nie aus der Anfrage (keine offene Weiterleitung).
// 2. `GET /auth/steam/return?state=…&openid.…`: alle Prüfungen der Antwort, dann `check_authentication` bei Steam;
//    erst danach gilt die SteamID. Weiter zu `/auth/done?state=…`.
// 3. `POST /api/v1/auth/token` mit `state`, `verifier`, `device`, `joinCode`: Prüfwert, Vorgang, Beitrittscode
//    (nur beim ersten Mal, konstante Zeit), dann ein Geräte-Token.
//
// Im Log stehen nur feste Texte und interne Nutzer-/Geräte-Nummern: keine SteamID, kein Code, keine Adresse.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import { STEAM_OPENID_ENDPOINT, type SteamOpenId } from './steam-openid.js';
import type { TokenStore } from './tokens.js';
import type { UserStore } from './users.js';

export interface LoginLimits {
  /** offene Vorgänge (gestartet, noch nicht eingelöst und nicht abgelaufen) */
  flowsMax: number;
  /** Gültigkeit eines Vorgangs ab dem Start */
  flowMs: number;
  /** Alter einer `response_nonce` höchstens, und so weit darf sie in der Zukunft liegen */
  nonceMaxAgeMs: number;
  nonceFutureMs: number;
  /** gemerkte Nonces höchstens (ist der Speicher voll, wird abgelehnt) */
  noncesMax: number;
  /** falsche Beitrittscodes je Vorgang */
  joinAttempts: number;
  /** falsche Beitrittscodes insgesamt je Stunde (ein einzelner Account erreicht das nie: `joinFailsPerAccount`) */
  joinFailsPerHour: number;
  /** falsche Beitrittscodes je SteamID; erreicht: 24 h keine Codeprüfung für diese SteamID */
  joinFailsPerAccount: number;
  /** gemerkte SteamIDs mit falschen Codes höchstens (darüber fällt die älteste weg) */
  joinAccountsMax: number;
  /** Anfragen je Vorgang an Rücksprung, `done` und Token (laufen nicht über den Eimer der Adresse) */
  flowRequests: number;
  /** nicht widerrufene Geräte je Nutzer */
  devicesPerUser: number;
}

export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  flowsMax: 2000,
  flowMs: 10 * 60_000,
  nonceMaxAgeMs: 5 * 60_000,
  nonceFutureMs: 60_000,
  noncesMax: 5000,
  joinAttempts: 3,
  joinFailsPerHour: 100,
  joinFailsPerAccount: 5,
  joinAccountsMax: 10_000,
  flowRequests: 30,
  devicesPerUser: 20,
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const IDENTIFIER_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select';
const CLAIMED_ID_RE = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656\d{13})$/;
/** 32 Byte als base64url ohne Auffüllung */
const B64_32 = /^[A-Za-z0-9_-]{43}$/;
const NONCE_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)[\x21-\x7e]{0,200}$/;
/** Felder, die Steam signiert haben muss, sonst könnte die Rückfrage unsignierte Werte durchlassen */
const MUST_SIGN = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle'];
/** Cookie bei `http://` (nur 127.0.0.1/localhost); bei `https://` `__Host-rc_login` mit `Path=/` (RCP-0052, Nacharbeit) */
export const COOKIE = 'rc_login';
export const COOKIE_SECURE = '__Host-rc_login';

/** Ergebnis für eine Seite unter `/auth/` */
export type AuthPage =
  | { kind: 'redirect'; location: string; cookie?: string }
  | { kind: 'page'; status: number; text: string; headers?: Record<string, string>; cookie?: string };

/** Ergebnis von `POST /api/v1/auth/token` */
export interface TokenReply {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export const PAGE_DONE = 'Anmeldung abgeschlossen, dieses Fenster schließt sich.';
export const PAGE_FAILED = 'Anmeldung fehlgeschlagen. Bitte in der App erneut versuchen.';
const PAGE_BUSY = 'Gerade sind zu viele Anmeldungen offen. Bitte später erneut versuchen.';
const LOGIN_FAILED = { error: 'login_failed', text: 'Anmeldung ungültig oder abgelaufen; bitte neu anmelden' };

interface Flow {
  challenge: string;
  /** SHA-256 des Cookies, das den Vorgang an den Browser bindet */
  binding: Buffer;
  startedAt: number;
  status: 'pending' | 'checking' | 'verified' | 'failed';
  steamId?: string;
  wrongCodes: number;
  /** Anfragen an Rücksprung, `done` und Token */
  requests: number;
}

/** Öffentliche Adresse: `https://<host>[:<port>][/<pfad>]` ohne Schrägstrich am Ende; nur Pfad ist hier wichtig */
export interface PublicUrl {
  /** ohne Schrägstrich am Ende */
  base: string;
  /** Pfadteil ohne Schrägstrich am Ende, `''` für die Wurzel */
  path: string;
  secure: boolean;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export interface Login {
  readonly publicUrl: PublicUrl;
  start(query: URLSearchParams): AuthPage;
  ret(query: URLSearchParams, cookieHeader: string | undefined): Promise<AuthPage>;
  done(query: URLSearchParams): AuthPage;
  token(body: Record<string, unknown>): TokenReply;
  /**
   * Bekannter, laufender Vorgang? Dann zählt die Anfrage gegen dessen eigene kleine Grenze statt gegen den Eimer der
   * Adresse: `ok`, `limited` (Grenze des Vorgangs erreicht) oder `unknown` (dann gilt der Eimer der Adresse).
   */
  admit(state: string): 'ok' | 'limited' | 'unknown';
  /** Zeitgeber aufräumen (gesammelte Ablehnungen werden vorher geschrieben) */
  close(): void;
}

export function createLogin(opts: {
  publicUrl: PublicUrl;
  joinCode: string;
  users: UserStore;
  /**
   * SteamIDs aus `RC_API_OPERATORS` (RCP-0057): werden beim Anmelden Betreiber und brauchen dafür keinen
   * Beitrittscode (der Mensch am Host hat sie ausdrücklich genannt)
   */
  operators?: ReadonlySet<string>;
  tokens: TokenStore;
  steam: SteamOpenId;
  log: Log;
  now?: () => number;
  limits?: Partial<LoginLimits>;
}): Login {
  const { publicUrl, users, tokens, steam, log } = opts;
  const now = opts.now ?? Date.now;
  const limits = { ...DEFAULT_LOGIN_LIMITS, ...opts.limits };
  const joinHash = sha256(opts.joinCode);
  const flows = new Map<string, Flow>();
  /** gesehene Nonces bis zu ihrem Ablauf */
  const nonces = new Map<string, number>();
  /** Zeitpunkte falscher Beitrittscodes der letzten Stunde */
  let joinFails: number[] = [];
  /** falsche Codes je SteamID der letzten 24 h, und bis wann für sie keine Codeprüfung läuft */
  const accountFails = new Map<string, { at: number[]; lockedUntil: number }>();
  const cookieName = publicUrl.secure ? COOKIE_SECURE : COOKIE;
  // `__Host-` verlangt Secure, Path=/ und keine Domain: eine Nachbar-Subdomain kann es nicht setzen
  const cookiePath = publicUrl.secure ? '/' : `${publicUrl.path}/auth/`;
  const returnTo = (state: string) => `${publicUrl.base}/auth/steam/return?state=${state}`;
  const doneUrl = (state: string) => `${publicUrl.base}/auth/done?state=${state}`;
  const cookie = (value: string, maxAge: number) =>
    `${cookieName}=${value}; Path=${cookiePath}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${publicUrl.secure ? '; Secure' : ''}`;
  const clearCookie = cookie('', 0);

  // abgelehnte Anmeldungen: höchstens eine Zeile je Minute, mit den Gründen (feste Kennungen); was in der Minute
  // danach kommt, schreibt ein Zeitgeber nach (die Zahl geht nicht verloren)
  const failures = new Map<string, number>();
  let failuresLogged = -Infinity;
  let flushTimer: NodeJS.Timeout | undefined;
  function flushFailures(): void {
    flushTimer = undefined;
    if (failures.size === 0) return;
    const total = [...failures.values()].reduce((a, b) => a + b, 0);
    log('api', `${total} Anmeldung(en) abgelehnt (${[...failures.keys()].sort().join(', ')})`);
    failures.clear();
    failuresLogged = now();
  }
  function failed(reason: string): void {
    failures.set(reason, (failures.get(reason) ?? 0) + 1);
    const wait = failuresLogged + 60_000 - now();
    if (wait <= 0) return flushFailures();
    flushTimer ??= setTimeout(flushFailures, wait);
    flushTimer.unref();
  }

  function purge(): void {
    const t = now();
    for (const [state, f] of flows) if (t - f.startedAt >= limits.flowMs) flows.delete(state);
    for (const [nonce, until] of nonces) if (until <= t) nonces.delete(nonce);
    joinFails = joinFails.filter((at) => t - at < HOUR);
    for (const [id, a] of accountFails) {
      a.at = a.at.filter((at) => t - at < DAY);
      if (a.at.length === 0 && a.lockedUntil <= t) accountFails.delete(id);
    }
  }

  /** Platz für einen neuen Vorgang: verdrängt den ältesten unbestätigten (nie einen bestätigten); `false`, wenn keiner */
  function room(): boolean {
    if (flows.size < limits.flowsMax) return true;
    for (const status of ['failed', 'pending', 'checking'] as const) {
      for (const [state, f] of flows) {
        if (f.status === status) {
          flows.delete(state);
          return true;
        }
      }
    }
    return false;
  }

  /** Cookies dieses Namens aus der Kopfzeile */
  const cookiesOf = (header: string | undefined) =>
    (header ?? '')
      .split(';')
      .map((c) => c.trim())
      .filter((c) => c.startsWith(`${cookieName}=`))
      .map((c) => c.slice(cookieName.length + 1));

  const live = (state: string): Flow | undefined => {
    purge();
    return B64_32.test(state) ? flows.get(state) : undefined;
  };

  /** Prüft die OpenID-Antwort ohne Steam; liefert die SteamID oder den Grund der Ablehnung */
  function inspect(query: URLSearchParams, state: string): { steamId: string } | { reason: string } {
    const fields = [...query].filter(([k]) => k.startsWith('openid.'));
    const keys = fields.map(([k]) => k);
    if (new Set(keys).size !== keys.length || query.getAll('state').length !== 1) return { reason: 'doppelt' };
    const get = (k: string) => query.get(`openid.${k}`);
    if (get('ns') !== OPENID_NS || get('mode') !== 'id_res') return { reason: 'modus' };
    if (get('op_endpoint') !== STEAM_OPENID_ENDPOINT) return { reason: 'endpunkt' };
    if (get('return_to') !== returnTo(state)) return { reason: 'return_to' };
    const claimed = get('claimed_id') ?? '';
    const m = CLAIMED_ID_RE.exec(claimed);
    if (!m || get('identity') !== claimed) return { reason: 'claimed_id' };
    const signed = (get('signed') ?? '').split(',');
    if (!MUST_SIGN.every((f) => signed.includes(f)) || !get('sig') || !get('assoc_handle')) {
      return { reason: 'signatur' };
    }
    const nonce = get('response_nonce') ?? '';
    const n = NONCE_RE.exec(nonce);
    const at = n ? Date.parse(n[1]!) : NaN;
    const t = now();
    if (!Number.isFinite(at) || t - at > limits.nonceMaxAgeMs || at - t > limits.nonceFutureMs) {
      return { reason: 'nonce_zeit' };
    }
    if (nonces.has(nonce)) return { reason: 'nonce_doppelt' };
    if (nonces.size >= limits.noncesMax) return { reason: 'nonce_speicher' };
    // gemerkt bis sicher abgelaufen, schon vor der Rückfrage: ein gleichzeitiger zweiter Rücksprung scheitert
    nonces.set(nonce, Math.max(at, t) + limits.nonceMaxAgeMs + limits.nonceFutureMs);
    return { steamId: m[1]! };
  }

  return {
    publicUrl,

    start(query) {
      purge();
      const challenge = query.get('challenge') ?? '';
      if (query.getAll('challenge').length !== 1 || !B64_32.test(challenge)) {
        failed('challenge');
        return { kind: 'page', status: 400, text: PAGE_FAILED };
      }
      if (!room()) {
        failed('voll');
        return { kind: 'page', status: 503, text: PAGE_BUSY, headers: { 'Retry-After': '60' } };
      }
      const state = randomBytes(32).toString('base64url');
      const binding = randomBytes(32).toString('base64url');
      flows.set(state, {
        challenge,
        binding: sha256(binding),
        startedAt: now(),
        status: 'pending',
        wrongCodes: 0,
        requests: 0,
      });
      const target = new URL(STEAM_OPENID_ENDPOINT);
      target.search = new URLSearchParams({
        'openid.ns': OPENID_NS,
        'openid.mode': 'checkid_setup',
        'openid.return_to': returnTo(state),
        'openid.realm': publicUrl.base,
        'openid.identity': IDENTIFIER_SELECT,
        'openid.claimed_id': IDENTIFIER_SELECT,
      }).toString();
      return { kind: 'redirect', location: target.toString(), cookie: cookie(binding, limits.flowMs / 1000) };
    },

    async ret(query, cookieHeader) {
      const state = query.get('state') ?? '';
      const flow = live(state);
      if (!flow) {
        failed('state');
        return { kind: 'page', status: 400, text: PAGE_FAILED, cookie: clearCookie };
      }
      // ein schon eingelöster, geprüfter oder gescheiterter Vorgang bleibt, wie er ist
      if (flow.status !== 'pending') {
        failed('state_benutzt');
        return { kind: 'redirect', location: doneUrl(state), cookie: clearCookie };
      }
      const fail = (reason: string): AuthPage => {
        flow.status = 'failed';
        failed(reason);
        return { kind: 'redirect', location: doneUrl(state), cookie: clearCookie };
      };
      // genau ein Cookie: mehrere gleichen Namens deuten auf ein untergeschobenes
      const presented = cookiesOf(cookieHeader);
      if (presented.length !== 1 || !same(sha256(presented[0]!), flow.binding)) return fail('cookie');
      const checked = inspect(query, state);
      if ('reason' in checked) return fail(checked.reason);
      flow.status = 'checking';
      const fields = [...query].filter(([k]) => k.startsWith('openid.'));
      const verdict = await steam.check(fields);
      if (verdict !== 'valid') return fail(verdict === 'unreachable' ? 'steam_nicht_erreichbar' : 'steam_ungueltig');
      // inzwischen abgelaufen?
      if (live(state) !== flow) return fail('state');
      flow.status = 'verified';
      flow.steamId = checked.steamId;
      return { kind: 'redirect', location: doneUrl(state), cookie: clearCookie };
    },

    done(query) {
      const flow = live(query.get('state') ?? '');
      return flow?.status === 'verified'
        ? { kind: 'page', status: 200, text: PAGE_DONE }
        : { kind: 'page', status: 200, text: PAGE_FAILED };
    },

    token(body) {
      const text = (k: string, max: number) => {
        const v = body[k];
        if (v === undefined) return undefined;
        return typeof v === 'string' && v.length <= max ? v : null;
      };
      const state = text('state', 100);
      const verifier = text('verifier', 100);
      const rawDevice = text('device', 200);
      const joinCode = text('joinCode', 200);
      const device = rawDevice ? printable(rawDevice, 32) : '';
      if (!state || !verifier || !B64_32.test(verifier) || joinCode === null || !device) {
        return {
          status: 400,
          body: {
            error: 'bad_request',
            text: '„state“, „verifier“ (32 Byte base64url) und „device“ (Name des Geräts) nötig; „joinCode“ als Text',
          },
        };
      }
      const flow = live(state);
      if (!flow || flow.status !== 'verified' || !flow.steamId) {
        failed('token_state');
        return { status: 403, body: LOGIN_FAILED };
      }
      if (!same(createHash('sha256').update(verifier, 'utf8').digest(), Buffer.from(flow.challenge, 'base64url'))) {
        flows.delete(state);
        failed('verifier');
        return { status: 403, body: LOGIN_FAILED };
      }
      const steamId = flow.steamId;
      let user = users.bySteamId(steamId);
      if (user && user.blockedAt !== null) {
        flows.delete(state);
        failed('gesperrt');
        return {
          status: 403,
          body: { error: 'blocked', text: 'Dieser Steam-Account ist am Companion-Server gesperrt' },
        };
      }
      let admitted = false;
      // RCP-0057: in `RC_API_OPERATORS` genannt: Betreiber, zugelassen ohne Beitrittscode
      if (opts.operators?.has(steamId)) {
        const before = user;
        users.setOperator(steamId, true, true);
        user = users.bySteamId(steamId)!;
        if (!before?.operator) log('api', `Nutzer #${user.id} ist Betreiber (RC_API_OPERATORS)`);
      }
      // Nacharbeit RCP-0053: ein früherer Haupt-Account ohne Beitrittscode braucht ihn jetzt
      if (!user || user.admittedBy === 'revoked') {
        const mine = accountFails.get(steamId);
        if (mine && mine.lockedUntil > now()) {
          failed('beitrittscode_account');
          return {
            status: 429,
            body: { error: 'rate_limited', text: 'Zu viele falsche Beitrittscodes; bitte später erneut versuchen' },
            headers: { 'Retry-After': String(Math.max(1, Math.ceil((mine.lockedUntil - now()) / 1000))) },
          };
        }
        if (joinFails.length >= limits.joinFailsPerHour) {
          const wait = HOUR - (now() - joinFails[0]!);
          failed('beitrittscode_grenze');
          return {
            status: 429,
            body: { error: 'rate_limited', text: 'Zu viele falsche Beitrittscodes; bitte später erneut versuchen' },
            headers: { 'Retry-After': String(Math.max(1, Math.ceil(wait / 1000))) },
          };
        }
        if (!joinCode) {
          return {
            status: 403,
            body: {
              error: 'join_code',
              text: 'Beitrittscode nötig (nur bei der ersten Anmeldung)',
              attemptsLeft: limits.joinAttempts - flow.wrongCodes,
            },
          };
        }
        if (!same(sha256(joinCode), joinHash)) {
          joinFails.push(now());
          const entry = accountFails.get(steamId) ?? { at: [], lockedUntil: 0 };
          accountFails.delete(steamId);
          entry.at.push(now());
          if (entry.at.length >= limits.joinFailsPerAccount) {
            entry.at = [];
            entry.lockedUntil = now() + DAY;
          }
          accountFails.set(steamId, entry);
          // Speicher begrenzt: die am längsten nicht berührte SteamID fällt weg
          while (accountFails.size > limits.joinAccountsMax) accountFails.delete(accountFails.keys().next().value!);
          flow.wrongCodes += 1;
          const left = limits.joinAttempts - flow.wrongCodes;
          if (left <= 0) flows.delete(state);
          failed('beitrittscode');
          return {
            status: 403,
            body: {
              error: 'join_code',
              text: left > 0 ? 'Beitrittscode falsch' : 'Beitrittscode falsch; bitte neu anmelden',
              attemptsLeft: Math.max(0, left),
            },
          };
        }
        user = users.admit(steamId);
        admitted = true;
      }
      if (users.devices(user.id).length >= limits.devicesPerUser) {
        flows.delete(state);
        failed('zu_viele_geraete');
        return {
          status: 409,
          body: {
            error: 'too_many_devices',
            text: `Höchstens ${limits.devicesPerUser} Geräte je Steam-Account; bitte ein Gerät abmelden`,
          },
        };
      }
      flows.delete(state);
      const issued = tokens.issue(user.id, device);
      users.seen(user.id);
      if (admitted) log('api', `Nutzer #${user.id} mit Beitrittscode zugelassen`);
      log('api', `Nutzer #${user.id} angemeldet (Gerät #${issued.id})`);
      return { status: 200, body: { token: issued.token, steamId, device } };
    },

    admit(state) {
      const flow = live(state);
      if (!flow) return 'unknown';
      flow.requests += 1;
      return flow.requests > limits.flowRequests ? 'limited' : 'ok';
    },

    close() {
      clearTimeout(flushTimer);
      flushFailures();
    },
  };
}

/**
 * Prüft `RC_API_PUBLIC_URL`: nur `https://`, Ausnahme `http://` für 127.0.0.1, localhost und [::1]; ohne
 * Zugangsdaten, Abfrage und Anker; Pfad nur aus einfachen Zeichen. `undefined`, wenn die Angabe nicht passt.
 */
export function parsePublicUrl(text: string): PublicUrl | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return undefined;
  if (url.username || url.password || url.search || url.hash || text.includes('?') || text.includes('#')) {
    return undefined;
  }
  // der Pfad so, wie er dasteht: keine Kodierung, keine Punkte, die `URL` still wegrechnet
  if (!/^https?:\/\/[^/?#\\]+(\/[A-Za-z0-9._~-]+)*\/?$/i.test(text)) return undefined;
  if (
    text
      .split('/')
      .slice(3)
      .some((p) => p === '.' || p === '..')
  )
    return undefined;
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^(\/[A-Za-z0-9._~-]+)*$/.test(path)) return undefined;
  return { base: `${url.origin}${path}`, path, secure: url.protocol === 'https:' };
}
