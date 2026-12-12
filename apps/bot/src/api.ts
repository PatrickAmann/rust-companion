// API des Companion-Servers (RCP-0051): JSON über `node:http`, gedacht hinter einem Reverse-Proxy, der TLS macht.
// Jede Anfrage braucht ein Geräte-Token (`Authorization: Bearer …`). Die Trackerliste ist dieselbe wie in Piscord.
// Nie in Antworten oder im Log: Rust+-Token, Spieler-Token, Push-Zugangsdaten, Battlemetrics-Token, SteamIDs,
// Geräte-Token.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppTracker } from '@rust-companion/core/app.js';
import type { BmTrackOutcome } from '@rust-companion/core/bm.js';
import { GAP_MS, KEEP_DAYS } from '@rust-companion/core/bmhistory.js';
import type { Log } from '@rust-companion/core/log.js';
import type { TokenStore } from './tokens.js';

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
const ROUTES: { re: RegExp; methods: string[]; name: string }[] = [
  { re: /^\/api\/v1\/info$/, methods: ['GET'], name: 'info' },
  { re: /^\/api\/v1\/tracker$/, methods: ['GET', 'POST'], name: 'tracker' },
  { re: new RegExp(`^/api/v1/tracker/${PLAYER_ID}$`), methods: ['DELETE', 'PATCH'], name: 'player' },
  { re: new RegExp(`^/api/v1/tracker/${PLAYER_ID}/history$`), methods: ['GET'], name: 'history' },
];

/** Status und Fehlerkennung je Ergebnis des Kerns, das keine Änderung ist */
const OUTCOME_STATUS: Record<string, number> = {
  not_found: 404,
  ambiguous: 409,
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
  /** läuft der Server mit Piscord? */
  piscord: boolean;
  log: Log;
  now?: () => number;
  limits?: Partial<ApiLimits>;
}): ApiServer {
  const { tracker, tokens, version, log } = opts;
  const now = opts.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const byAddress = buckets(limits.perAddress, now);
  const byToken = buckets(limits.perToken, now);
  const writesByToken = buckets(limits.writesPerToken, now);
  let rejected = 0;
  let rejectedLogged = -Infinity;
  /** Anfragen, deren Rumpf ganz gelesen wurde */
  const consumed = new WeakSet<http.IncomingMessage>();
  /** Hat die Anfrage einen Rumpf, der nicht (ganz) gelesen wurde? Dann schließt die Verbindung nach der Antwort. */
  const unread = (req: http.IncomingMessage) =>
    !consumed.has(req) &&
    (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0);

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
  function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') {
      return Promise.reject(new HttpError(415, 'unsupported_media_type', 'Nur Content-Type: application/json'));
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    const tooLarge = () => new HttpError(413, 'too_large', `Rumpf höchstens ${limits.bodyBytes} Byte`);
    if (declared > limits.bodyBytes) return Promise.reject(tooLarge());
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      let done = false;
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > limits.bodyBytes) {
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

  function info(device: string) {
    const server = tracker.active();
    const mapping = bmServer();
    const missing: string[] = [];
    if (!server) missing.push('rustServer');
    if (!tracker.enabled) missing.push('battlemetrics');
    else if (server && !mapping) missing.push('bmServer');
    return {
      name: 'rust-companion',
      version,
      api: API_VERSION,
      device,
      piscord: opts.piscord,
      server: server ? { name: server.name } : null,
      battlemetrics: { enabled: tracker.enabled, server: mapping },
      missing,
    };
  }

  function trackerList() {
    const state = tracker.state();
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
        members: members.map((m) => ({
          id: m.id,
          name: m.name,
          online: m.online,
          since: m.since,
          sinceKnown: m.known,
          lastSeen: m.lastSeen,
          changedAt: m.online ? m.since : m.lastSeen,
        })),
      };
    });
    return {
      at: state.at,
      ageMs: state.at === null ? null : Math.max(0, t - state.at),
      stale: state.stale,
      reason: state.reason,
      battlemetrics: { enabled: tracker.enabled, server: bmServer() },
      groups,
      entries,
      truncated: entries > limits.trackedMax,
    };
  }

  function history(id: string, query: URLSearchParams) {
    const raw = query.get('from');
    const keepFrom = now() - KEEP_DAYS * DAY;
    let from = keepFrom;
    if (raw !== null) {
      if (!/^\d{1,15}$/.test(raw)) throw new HttpError(400, 'bad_request', '„from“ muss ms seit Epoche sein');
      from = Math.max(Number(raw), 0);
    }
    const found = tracker.history(id, from, limits.sectionsMax);
    if (!found) throw new HttpError(404, 'not_found', 'nicht getrackt');
    return {
      id,
      name: found.name,
      from,
      keepDays: KEEP_DAYS,
      gapMs: GAP_MS,
      battlemetrics: found.bm ? { id: found.bm.bmId, name: found.bm.name } : null,
      reason: found.bm ? null : tracker.enabled ? 'kein Server zugeordnet' : 'Battlemetrics ist nicht eingerichtet',
      sections: found.sections,
      truncated: found.truncated,
    };
  }

  /** Antwort auf eine Änderung; schreibt erfolgreiche Änderungen mit dem Namen des Geräts ins Log */
  function changed(res: http.ServerResponse, device: string, r: BmTrackOutcome, ok: number, what: string): void {
    if (r.code === 'tracked' || r.code === 'already' || r.code === 'untracked' || r.code === 'regrouped') {
      if (r.code !== 'already')
        log('api', `${device}: ${what} ${r.player?.id ?? '?'}${r.player?.group ? ` (Gruppe ${r.player.group})` : ''}`);
      return send(res, r.code === 'already' ? 200 : ok, { result: r.code, text: r.text, player: r.player ?? null });
    }
    const status = OUTCOME_STATUS[r.code] ?? 500;
    send(res, status, { error: r.code, text: r.text }, r.code === 'limited' ? { 'Retry-After': '60' } : {});
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse, device: string): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    const found = ROUTES.map((r) => ({ r, m: r.re.exec(url.pathname) })).find((x) => x.m);
    if (!found) throw new HttpError(404, 'not_found', 'unbekannter Pfad');
    if (!found.r.methods.includes(method)) {
      throw new HttpError(405, 'method_not_allowed', 'Methode nicht erlaubt', { Allow: found.r.methods.join(', ') });
    }
    const write = method !== 'GET';
    if (write) {
      const wait = writesByToken.take(device);
      if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Änderungen', { 'Retry-After': seconds(wait) });
    }
    const id = found.m![1];
    if (found.r.name === 'info') return send(res, 200, info(device));
    if (found.r.name === 'history') return send(res, 200, history(id!, url.searchParams));
    if (found.r.name === 'tracker' && method === 'GET') return send(res, 200, trackerList());
    if (found.r.name === 'tracker') {
      const body = await readJson(req);
      const ref = field(body, 'ref', 200)?.trim();
      const group = field(body, 'group', 200) ?? '';
      if (!ref)
        throw new HttpError(400, 'bad_request', '„ref“ fehlt (BM-Spieler-ID, Adresse …/players/<ID> oder Name)');
      return changed(res, device, await tracker.track(ref, group), 201, 'getrackt');
    }
    if (method === 'DELETE') return changed(res, device, tracker.untrack(id!), 200, 'nicht mehr getrackt');
    const body = await readJson(req);
    const group = field(body, 'group', 200);
    if (group === undefined) throw new HttpError(400, 'bad_request', '„group“ fehlt (leer: Allgemein)');
    return changed(res, device, tracker.regroup(id!, group), 200, 'Gruppe geändert');
  }

  const seconds = (ms: number) => String(Math.max(1, Math.ceil(ms / 1000)));

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Rumpf, der nicht gelesen wurde: `send` schließt die Verbindung nach der Antwort (`unread`)
    try {
      if ((req.url ?? '').length > limits.urlBytes) throw new HttpError(414, 'uri_too_long', 'Adresse zu lang');
      // erst das Token: gültige Token laufen nur über ihren eigenen Eimer, nie über den der Adresse. Immer dieselbe
      // Arbeit: ohne Kopfzeile wird ein leeres Token geprüft.
      const header = req.headers.authorization ?? '';
      const presented = /^Bearer +(\S+)$/i.exec(header)?.[1] ?? '';
      const who = tokens.verify(presented);
      if (!who) {
        // nur Anfragen ohne gültiges Token belasten den Eimer der Adresse
        const wait = byAddress.take(req.socket.remoteAddress ?? '');
        if (wait) throw new HttpError(429, 'rate_limited', 'zu viele Anfragen', { 'Retry-After': seconds(wait) });
        rejected += 1;
        const t = now();
        if (t - rejectedLogged >= 60_000) {
          log('api', `${rejected} Anfrage(n) ohne gültiges Geräte-Token abgelehnt`);
          rejected = 0;
          rejectedLogged = t;
        }
        return send(res, 401, UNAUTHORIZED, { 'WWW-Authenticate': 'Bearer' });
      }
      const tokenWait = byToken.take(who.name);
      if (tokenWait) {
        throw new HttpError(429, 'rate_limited', 'zu viele Anfragen', { 'Retry-After': seconds(tokenWait) });
      }
      await route(req, res, who.name);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.code, text: e.text }, e.headers);
      log('api', `Anfrage fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
      send(res, 500, { error: 'internal', text: 'interner Fehler' });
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
      return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
