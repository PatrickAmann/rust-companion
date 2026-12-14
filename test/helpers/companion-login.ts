// Gemeinsamer Aufbau der Tests zu RCP-0052: Bot-Kern ohne Kopplung, API mit Anmeldung per Steam, gestelltes Steam.
// Nur 127.0.0.1 an Port 0; Steam ist ein Port im Speicher, es gibt keine Anfrage nach außen.
// RCP-0060: kein Beitrittscode mehr. `signIn` lässt den Account vorher zu (wie „früher zugelassen“), damit Tests, die
// nicht die Zulassung prüfen, mehrere Nutzer anmelden können; `admit: false` prüft die echte Regel.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApiServer, type ApiLimits } from '../../apps/bot/src/api.js';
import { createAutoServer, type AutoServer } from '../../apps/bot/src/autoserver.js';
import type { PiscordControl } from '../../apps/bot/src/piscord-switch.js';
import { createLogin, parsePublicUrl, type LoginLimits } from '../../apps/bot/src/login.js';
import { createSharedMap, type SharedMap } from '../../apps/bot/src/mapitems.js';
import { createSharedBases, type SharedBases } from '../../apps/bot/src/sharedbases.js';
import { STEAM_OPENID_ENDPOINT, type SteamOpenId } from '../../apps/bot/src/steam-openid.js';
import { createTeams, type BotStand } from '../../apps/bot/src/teams.js';
import { createTokenStore } from '../../apps/bot/src/tokens.js';
import { createUserStore } from '../../apps/bot/src/users.js';
import { createApp, type App } from '../../packages/core/src/app.js';
import type { Battlemetrics } from '../../packages/core/src/battlemetrics/ports.js';
import type { RustPlusAuth, RustPlusPush, RustPlusRelay } from '../../packages/core/src/rustplus/ports.js';
import type { SteamLookup } from '../../apps/bot/src/steamweb.js';
import { openDb, type Db } from '../../packages/core/src/db/index.js';
import { accounts, bmServers, rustState, serverPlayers, servers } from '../../packages/core/src/db/schema.js';

export const T0 = Date.parse('2026-12-13T10:00:00Z');
export const RELAY = 'relay-geheim-52';
export const PUBLIC = 'https://companion.example.org/rc';
export const ALICE = '76561198000000001';
export const BOB = '76561198000000002';
export const CARL = '76561198000000003';
export const DORA = '76561198000000004';

const never = () => {
  throw new Error('nicht erwartet');
};

export class FakeSteam implements SteamOpenId {
  calls: [string, string][][] = [];
  verdict: 'valid' | 'invalid' | 'unreachable' = 'valid';
  async check(fields: [string, string][]) {
    this.calls.push(fields);
    return this.verdict;
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Reply {
  status: number;
  text: string;
  json: Record<string, any> | null;
  headers: Headers;
}

export interface Harness {
  db: Db;
  dir: string;
  time: { t: number };
  logs: string[];
  steam: FakeSteam;
  bot: { stand: BotStand | undefined };
  key: Buffer;
  tokens: ReturnType<typeof createTokenStore>;
  users: ReturnType<typeof createUserStore>;
  teams: ReturnType<typeof createTeams>;
  base: string;
  /** Token von der Kommandozeile („laptop“) */
  cli: string;
  /** Kern des Bots (RCP-0053) */
  app: App;
  /** Geteilte Karteneinträge (RCP-0054) */
  map: SharedMap;
  /** Geteilte Basen und Türcodes (RCP-0055) */
  bases: SharedBases;
  /** RCP-0059: Automatik des aktiven Servers (nur mit `autoServer`) */
  auto: AutoServer | undefined;
  close(): Promise<void>;
  /** Anfrage an den Server; `p` ist der Pfad, wie der Server ihn sieht */
  call(
    method: string,
    p: string,
    o?: { body?: unknown; raw?: string; auth?: string | null; cookie?: string },
  ): Promise<Reply>;
}

export async function harness(
  o: {
    publicUrl?: string;
    limits?: Partial<ApiLimits>;
    loginLimits?: Partial<LoginLimits>;
    /** ohne Anmeldung (wie RCP-0051) */
    noLogin?: boolean;
    db?: Db;
    dir?: string;
    noServer?: boolean;
    /** Battlemetrics des Kerns (RCP-0053); ohne: ein einfacher Ersatz */
    bm?: Battlemetrics;
    /** Haupt-Account des Bots (RCP-0053): SteamID eines gekoppelten Rust+-Accounts mit Spieler-Token für `RELAY` */
    main?: string;
    /** Steam Web API des Servers (RCP-0053) */
    steamLookup?: SteamLookup;
    /** Zeitzone der Woche (RCP-0053) */
    timeZone?: string;
    /** Schlüssel der geteilten Türcodes (RCP-0055); `null`: keiner; ohne Angabe: zufällig */
    codeKey?: Buffer | null;
    /** RCP-0057: Facepunch, Push und Relay des Kerns (ohne Angabe: jeder Aufruf ist ein Fehler) */
    auth?: RustPlusAuth;
    push?: RustPlusPush;
    relay?: RustPlusRelay;
    /** RCP-0057: Wege der Einrichtung (`/api/v1/setup…`) einschalten */
    setup?: boolean;
    /** RCP-0057: `RC_API_OPERATORS` */
    operators?: string[];
    /** RCP-0057: Kern ohne Chat (Server ohne Piscord) */
    withoutChat?: boolean;
    /** RCP-0059: Schalter für Piscord (`PUT /setup/piscord`) */
    piscordControl?: PiscordControl;
    /** RCP-0059: Automatik des aktiven Servers; Zahl = Pause zwischen zwei Wechseln in ms */
    autoServer?: boolean | number;
  } = {},
): Promise<Harness> {
  const dir = o.dir ?? mkdtempSync(path.join(tmpdir(), 'rc-0052-'));
  const db = o.db ?? openDb(path.join(dir, 'rc.sqlite'));
  if (!o.db && !o.noServer) {
    db.insert(servers).values({ relayId: RELAY, name: 'Mein Rust-Server' }).run();
    db.insert(rustState).values({ key: 'activeServer', value: RELAY }).run();
    db.insert(bmServers).values({ relayId: RELAY, bmId: '32425690', name: 'Probe-Server BM' }).run();
  }
  const time = { t: T0 };
  const now = () => time.t;
  const logs: string[] = [];
  if (o.main) {
    db.insert(accounts)
      .values({
        fingerprint: 'fp:main',
        steamId: o.main,
        steamName: 'Haupt',
        token: 'TOKEN-GEHEIM',
        expiresAt: T0 + 365 * 24 * 3_600_000,
        push: { geheim: 'PUSH-GEHEIM' },
        status: 'active',
        pushIds: [],
        reminded: false,
        linkedAt: T0,
      })
      .run();
    db.insert(serverPlayers)
      .values({ fingerprint: 'fp:main', relayId: RELAY, playerId: o.main, playerToken: '-1' })
      .run();
  }
  const ref: { teams?: ReturnType<typeof createTeams> } = {};
  const app = createApp({
    chat: {
      connect: async () => {},
      close: async () => {},
      send: async () => 1,
      edit: async () => {},
      delete: async () => {},
      upload: async () => 'u',
      openDm: async () => 1,
      memberName: () => undefined,
      memberRole: () => undefined,
      channels: () => [],
      onChannels: () => {},
      onMessage: () => {},
      onStatus: () => {},
    },
    db,
    auth: o.auth ?? {
      loginUrl: () => 'https://example.invalid',
      exchange: never,
      steamName: never,
      history: async () => [],
    },
    push: o.push ?? { register: never, unregister: never, listen: never },
    relay: o.relay ?? { connect: never },
    ...(o.withoutChat && { withoutChat: true }),
    bm: o.bm ?? {
      searchServers: async () => [],
      server: async (id: string) => ({
        server: { id, name: 'Probe-Server BM', players: 0, maxPlayers: 100, ip: '192.0.2.1', queryPort: 28015 },
        players: [],
      }),
      player: async (id: string) => ({ id, name: `Spieler ${id}`, online: false, lastSeen: null }),
    },
    version: '9.9.9',
    now,
    log: (l: string) => logs.push(l),
    // RCP-0053: Teammitglieder aus den Team-Meldungen (wie `service.ts`)
    teammates: (userId: number, relayId: string, f?: { fresh?: boolean }) =>
      (ref.teams?.teammates(userId, relayId, f) ?? []).flatMap((m) =>
        m.userId === null ? [] : [{ userId: m.userId, name: m.name }],
      ),
    trackerApi: true,
    ownerValid: (userId: number, relayId: string) =>
      ref.teams ? ref.teams.own(userId, relayId)?.valid === true && ref.teams.active(userId) : true,
    ...(o.timeZone && { timeZone: o.timeZone }),
  } as never) as App;
  const steam = new FakeSteam();
  const bot: { stand: BotStand | undefined } = { stand: undefined };
  const key = randomBytes(32);
  const tokens = createTokenStore(db, now);
  const users = createUserStore(db, now);
  const teams = createTeams({ db, key, now, bot: () => bot.stand });
  ref.teams = teams;
  const log = (area: string, text: string) => logs.push(`${area}: ${text}`);
  const publicUrl = parsePublicUrl(o.publicUrl ?? PUBLIC)!;
  const login = createLogin({
    publicUrl,
    users,
    // RCP-0060: Zulassung über das Team wie im Dienst
    team: (steamId) => teams.admits(steamId),
    tokens,
    steam,
    log,
    now,
    limits: o.loginLimits,
    ...(o.operators && { operators: new Set(o.operators) }),
  });
  const map = createSharedMap({ db, teams, now });
  const bases = createSharedBases({
    db,
    map,
    key: o.codeKey === null ? undefined : (o.codeKey ?? randomBytes(32)),
    now,
  });
  const auto = o.autoServer
    ? createAutoServer({
        db,
        setup: app.setup,
        log,
        now,
        ...(typeof o.autoServer === 'number' && { minMs: o.autoServer }),
      })
    : undefined;
  const server = createApiServer({
    tracker: app.tracker,
    tokens,
    version: '9.9.9',
    piscord: false,
    log,
    now,
    limits: o.limits,
    ...(o.noLogin ? {} : { account: { login, users, teams, map, bases } }),
    ...(o.steamLookup && { steam: o.steamLookup }),
    ...(o.setup && { setup: app.setup }),
    ...(o.piscordControl && { piscordControl: o.piscordControl }),
    ...(auto && { autoServer: auto }),
  });
  const port = await server.listen('127.0.0.1', 0);
  const base = `http://127.0.0.1:${port}`;
  const added = tokens.add('laptop');
  const cli = added.ok ? added.token : '';
  const call: Harness['call'] = async (method, p, c = {}) => {
    const headers: Record<string, string> = {};
    if (c.auth) headers.authorization = c.auth;
    if (c.cookie) headers.cookie = c.cookie;
    let body: string | undefined;
    if (c.raw !== undefined || c.body !== undefined) {
      body = c.raw ?? JSON.stringify(c.body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    const text = await res.text();
    let json: Record<string, any> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, any>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, text, json, headers: res.headers };
  };
  return {
    db,
    dir,
    time,
    logs,
    steam,
    bot,
    key,
    tokens,
    users,
    teams,
    base,
    cli,
    app,
    map,
    bases,
    auto,
    close: () => {
      auto?.stop();
      return server.close();
    },
    call,
  };
}

export const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
export const newVerifier = () => randomBytes(32).toString('base64url');

/** Die Antwort, die Steam beim Rücksprung anhängt; `patch` ändert einzelne Felder (`null` entfernt) */
export function steamAnswer(
  returnTo: string,
  steamId: string,
  t: number,
  patch: Record<string, string | null> = {},
): URLSearchParams {
  const fields: Record<string, string | null> = {
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'id_res',
    'openid.op_endpoint': STEAM_OPENID_ENDPOINT,
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${steamId}`,
    'openid.return_to': returnTo,
    'openid.response_nonce': `${new Date(t).toISOString().replace(/\.\d+Z$/, 'Z')}${randomBytes(6).toString('hex')}`,
    'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    'openid.sig': 'c2lnbmF0dXI=',
    ...patch,
  };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== null) p.append(k, v);
  return p;
}

/** Pfad (wie der Server ihn sieht) aus einer Adresse unter der öffentlichen Adresse; der Proxy schneidet den Pfadteil ab */
export function local(url: string, publicUrl = PUBLIC): string {
  if (!url.startsWith(`${publicUrl}/`)) throw new Error(`nicht unter der öffentlichen Adresse: ${url}`);
  return url.slice(publicUrl.length);
}

export interface Started {
  state: string;
  verifier: string;
  cookie: string;
  returnTo: string;
  start: Reply;
}

/** Schritt 1: Start; liefert `state` (aus `return_to`), Cookie und Prüfwert */
export async function start(h: Harness, publicUrl = PUBLIC): Promise<Started> {
  const verifier = newVerifier();
  const r = await h.call('GET', `/auth/steam/start?challenge=${challengeOf(verifier)}`);
  if (r.status !== 302) throw new Error(`Start: ${r.status}`);
  const steam = new URL(r.headers.get('location')!);
  const returnTo = steam.searchParams.get('openid.return_to')!;
  const state = new URL(returnTo).searchParams.get('state')!;
  const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  void publicUrl;
  return { state, verifier, cookie, returnTo, start: r };
}

/** Schritt 2: Rücksprung von Steam mit Antwort (ggf. verändert) */
export async function back(
  h: Harness,
  s: Started,
  steamId: string,
  o: {
    patch?: Record<string, string | null>;
    cookie?: string | null;
    answer?: URLSearchParams;
    publicUrl?: string;
  } = {},
): Promise<Reply> {
  const answer = o.answer ?? steamAnswer(s.returnTo, steamId, h.time.t, o.patch);
  const url = `${s.returnTo}&${answer.toString()}`;
  return h.call('GET', local(url, o.publicUrl), o.cookie === null ? {} : { cookie: o.cookie ?? s.cookie });
}

/** Schritt 3: Token holen; `extra`: weitere Felder im Rumpf (etwa `joinCode` einer älteren App, RCP-0060) */
export function redeem(
  h: Harness,
  s: Started,
  o: { device?: string; verifier?: string; extra?: Record<string, unknown> } = {},
): Promise<Reply> {
  return h.call('POST', '/api/v1/auth/token', {
    body: {
      state: s.state,
      verifier: o.verifier ?? s.verifier,
      device: o.device ?? 'Laptop',
      ...o.extra,
    },
  });
}

/**
 * Ganzer Ablauf; liefert das Geräte-Token. `admit` (Standard an): ein noch unbekannter Account wird vorher über das
 * Team zugelassen (RCP-0060), damit Tests mit mehreren Nutzern nicht an der Zulassung hängen; `false`: echte Regel.
 */
export async function signIn(h: Harness, steamId: string, o: { device?: string; admit?: boolean } = {}) {
  if (o.admit !== false && !h.users.bySteamId(steamId)) h.users.admit(steamId, 'team');
  const s = await start(h);
  const r = await back(h, s, steamId);
  if (r.status !== 302) throw new Error(`Rücksprung: ${r.status}`);
  const t = await redeem(h, s, { device: o.device });
  if (t.status !== 200) throw new Error(`Token: ${t.status} ${t.text}`);
  return t.json!.token as string;
}

/** Kleiner Reverse-Proxy wie im Betrieb: schneidet den Pfadteil `prefix` ab und reicht alles andere weiter */
export async function stripProxy(
  prefix: string,
  target: () => string,
): Promise<{ base: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url !== prefix && !url.startsWith(`${prefix}/`)) {
      res.writeHead(404).end();
      return;
    }
    const up = new URL(target());
    const forward = http.request(
      {
        host: up.hostname,
        port: up.port,
        method: req.method,
        path: url.slice(prefix.length) || '/',
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    forward.on('error', () => res.writeHead(502).end());
    req.pipe(forward);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
