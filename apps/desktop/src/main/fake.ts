// Probe-Daten statt Facepunch, Google und Relay: für den Rauchtest und zum Entwickeln der Oberfläche ohne Steam.
// Der Hauptprozess nutzt sie nur ungepackt und nur mit RC_DESKTOP_FAKE=1.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  codeFromInput,
  RustPlusError,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '@rust-companion/core/rustplus/ports.js';
import { probeMapImage } from './probe-image.js';

export const FAKE_CODE = 'probe-code-0123456789-abcdef';
export const FAKE_STEAM_ID = '76561190000000001';
export const FAKE_SERVER = 'Probe-Server | Solo/Duo | Monthly';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Probe-Karte: 800 × 800 Pixel mit 100 Pixeln Meer ringsum für 3750 m Spielwelt */
export const FAKE_MAP = { width: 800, height: 800, oceanMargin: 100, mapSize: 3750 };
/**
 * Maße der Probe-Karte zu einer anderen Kartengröße (`RC_DESKTOP_FAKE_MAP`, z. B. 6000): 0,4 Pixel je Meter und
 * ein Zehntel Meer ringsum, also ein großes Bild wie bei echten Servern (zum Prüfen von Tempo und Knotenzahl).
 */
export function fakeMap(mapSize: number | undefined): typeof FAKE_MAP {
  if (!mapSize || !Number.isFinite(mapSize) || mapSize < 1000 || mapSize > 8000 || mapSize === FAKE_MAP.mapSize) {
    return FAKE_MAP;
  }
  const land = Math.round(mapSize * 0.4);
  const oceanMargin = Math.round(land / 8);
  return { width: land + 2 * oceanMargin, height: land + 2 * oceanMargin, oceanMargin, mapSize };
}
/** Probe-Monumente; der letzte Token ist der App unbekannt (erscheint bereinigt) */
export const FAKE_MONUMENTS = [
  { token: 'launchsite', x: 2900, y: 2800 },
  { token: 'airfield_display_name', x: 900, y: 2600 },
  { token: 'outpost', x: 1700, y: 1500 },
  { token: 'harbor_display_name', x: 600, y: 1300 },
  { token: 'train_tunnel_display_name', x: 2000, y: 1900 },
  { token: 'large_oil_rig', x: 3500, y: 300 },
  { token: 'probe_ruins_display_name', x: 2600, y: 1100 },
];
/** Probe-Geräte: Entity-IDs, Art (`AppEntityType`) und Name der Kopplung */
export const FAKE_DEVICES = [
  { entityId: '4711', entityType: 1, entityName: 'Licht Base' },
  { entityId: '4712', entityType: 2, entityName: 'Alarm Kern' },
  { entityId: '4713', entityType: 3, entityName: 'Haupt-TC' },
  // im Spiel zerstört: Rust+ antwortet mit einem Fehler
  { entityId: '4714', entityType: 1, entityName: 'Tor alt' },
] as const;

const LOGIN_PAGE = `<!doctype html><html lang="de"><meta charset="utf-8"><title>Probe-Anmeldung</title>
<body style="font:14px system-ui;padding:32px;background:#16181c;color:#eceef1">
<h1 style="font-size:18px">Probe-Anmeldung</h1>
<p>Diese Seite ersetzt den Facepunch-Login. Es werden keine Daten gesendet.</p>
<p><a id="login" href="/go" style="color:#9db2ff">Anmelden (Probe)</a></p>
</body></html>`;

export interface FakePorts {
  auth: RustPlusAuth;
  push: RustPlusPush;
  relay: RustPlusRelay;
  returnUrl: string;
  /** Auslöser für Probe-Ereignisse (Rauchtest, Entwicklung) */
  probe: {
    /** Alarm-Push des Probe-Servers; `false`, solange niemand zuhört */
    alarm(): boolean;
    /** Kalle kommt online bzw. geht wieder (Broadcast `teamChanged`) */
    team(): boolean;
    /** Der Probe-Spieler stirbt bzw. respawnt (Broadcast `teamChanged`) */
    death(): boolean;
    /**
     * Gestellte Vorgeschichte für die Session-Statistik (RCP-0035): Team-Stände im Abstand von 15 s über drei
     * Sitzungen der letzten zwei Tage. Der Probe-Spieler läuft eine Runde über die Karte, Dresh pendelt und stirbt
     * dreimal, Kalle steht lange still. Der letzte Stand ist der von jetzt; das Probe-Team steht danach genau so.
     */
    session(): { at: number; team: unknown }[];
    /** Nachricht im Teamchat (Broadcast `teamMessage`) */
    chat(text: string): boolean;
    /** Von der App in den Teamchat gesendete Texte */
    sent(): string[];
  };
  stop(): void;
}

export async function createFakePorts(
  opts: { now?: () => number; pushDelayMs?: number; mapSize?: number } = {},
): Promise<FakePorts> {
  const now = opts.now ?? Date.now;
  const world = fakeMap(opts.mapSize);
  const server = createServer((req, res) => {
    if (req.url === '/go') {
      // wie Facepunch: Weiterleitung des Servers auf den Rücksprung mit Code
      res.writeHead(302, { location: `/return#code=${FAKE_CODE}` }).end();
    } else if (req.url?.startsWith('/return')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    } else {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(LOGIN_PAGE);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const auth: RustPlusAuth = {
    loginUrl: () => `${base}/login`,
    async exchange(input) {
      if (codeFromInput(input) !== FAKE_CODE) throw new RustPlusError('CODE_INVALID', 'Probe: falscher Code');
      return { steamId: FAKE_STEAM_ID, token: 'probe-token', expiresAt: now() + 30 * DAY_MS };
    },
    steamName: async () => 'Probe-Spieler',
    history: async () => [],
  };

  const pairing = (id: string, body: Record<string, unknown>): PushNotification => ({
    id,
    channel: 'pairing',
    title: FAKE_SERVER,
    message: 'Tap to pair',
    body: { id: 'probe-relay-1', name: FAKE_SERVER, ...body },
  });
  let listener: ((p: PushNotification) => void) | undefined;
  let alarms = 0;
  const push: RustPlusPush = {
    register: async () => ({ probe: true }),
    unregister: async () => {},
    async listen(_creds, _opts, onPush) {
      listener = onPush;
      // wie Pairings im Spiel kurz nach der Kopplung: ein Server und seine Geräte
      const timer = setTimeout(() => {
        onPush(pairing('probe-push-1', { type: 'server', playerId: FAKE_STEAM_ID, playerToken: '12345' }));
        FAKE_DEVICES.forEach((d, i) => onPush(pairing(`probe-push-${i + 2}`, { type: 'entity', ...d })));
      }, opts.pushDelayMs ?? 600);
      return {
        stop: async () => {
          clearTimeout(timer);
          if (listener === onPush) listener = undefined;
        },
      };
    },
  };

  /** Zustand des Schalters; bleibt über Verbindungen hinweg */
  let light = false;
  /** Probe-Team: Kalle ist anfangs offline */
  let kalleOnline = false;
  let selfAlive = true;
  const seconds = (ms: number) => Math.floor(ms / 1000);
  const started = now();
  /** `spawnTime` und `deathTime` des Probe-Teams (Sekunden seit Epoche) */
  const times = {
    self: { spawn: seconds(started - 2 * HOUR_MS), death: 0 },
    dresh: { spawn: seconds(started - 3 * HOUR_MS), death: seconds(started - 5 * 60_000) },
    kalle: { spawn: seconds(started - 26 * HOUR_MS), death: 0 },
  };
  /** Probe-Bild erst rechnen, wenn es gebraucht wird */
  let mapImage: Uint8Array | undefined;
  const BASE = { x: 1800, y: 2300 };
  const DRESH = { x: 2100, y: 2200 };
  const KALLE = { x: 900, y: 1200 };
  const person = (
    steamId: string,
    name: string,
    p: { x: number; y: number },
    isOnline: boolean,
    isAlive: boolean,
    t: { spawn: number; death: number },
  ) => ({ steamId, name, x: p.x, y: p.y, isOnline, isAlive, spawnTime: t.spawn, deathTime: t.death });
  const teamInfo = () => ({
    leaderSteamId: '76561190000000002',
    members: [
      person(FAKE_STEAM_ID, 'Probe-Spieler', BASE, true, selfAlive, times.self),
      person('76561190000000002', 'Dresh <b>Fumble</b>', DRESH, true, false, times.dresh),
      person('76561190000000003', 'Kalle', kalleOnline ? KALLE : { x: 0, y: 0 }, kalleOnline, true, times.kalle),
    ],
  });

  /** Punkt nach `meters` auf dem geschlossenen Weg durch `route` */
  const along = (route: { x: number; y: number }[], meters: number) => {
    const legs = route.map((a, i) => {
      const b = route[(i + 1) % route.length]!;
      return { a, b, len: Math.hypot(b.x - a.x, b.y - a.y) };
    });
    const total = legs.reduce((sum, l) => sum + l.len, 0);
    let rest = ((meters % total) + total) % total;
    for (const l of legs) {
      if (rest <= l.len) {
        const k = l.len === 0 ? 0 : rest / l.len;
        return { x: l.a.x + (l.b.x - l.a.x) * k, y: l.a.y + (l.b.y - l.a.y) * k };
      }
      rest -= l.len;
    }
    return route[0]!;
  };
  function session(): { at: number; team: unknown }[] {
    const end = now();
    const STEP = 15_000;
    const MIN = 60_000;
    // Runde des Probe-Spielers: Basis, Outpost, Hafen, Airfield, Basis (rund 3,8 km)
    const lap = [BASE, { x: 1700, y: 1500 }, { x: 900, y: 1400 }, { x: 900, y: 2600 }];
    const lapLength = 800 + 806 + 1200 + 949;
    // Dresh pendelt zwischen Basis und Launch Site (hin und zurück 425 s)
    const swing = [DRESH, { x: 2900, y: 2800 }];
    const square = [KALLE, { x: 1100, y: 1200 }, { x: 1100, y: 1400 }, { x: 900, y: 1400 }];
    const selfTimes = { spawn: seconds(end - 50 * HOUR_MS), death: 0 };
    const dresh = { spawn: seconds(end - 50 * HOUR_MS), death: 0 };
    const out: { at: number; team: unknown }[] = [];
    /** Sitzungen: Beginn und Dauer vor jetzt, Tode von Dresh (Minuten nach Beginn), Kalle online von/bis */
    const sessions = [
      { from: 46 * 60, minutes: 120, deaths: [50], kalle: null },
      { from: 22 * 60, minutes: 180, deaths: [70, 140], kalle: [0, 180] },
      { from: 90, minutes: 90, deaths: [85], kalle: [0, 25] },
    ];
    for (const s of sessions) {
      const start = end - s.from * MIN;
      // der Probe-Spieler läuft ganze Runden und steht die letzten 10 min an der Basis
      const walk = (s.minutes - 10) * MIN;
      const laps = Math.max(1, Math.floor(((walk / 1000) * 5) / lapLength));
      /** Beginn von Dreshs laufendem Leben und ob er gerade tot ist (30 s nach einem Tod) */
      let phase = start;
      let deadUntil = 0;
      let deathAt: { x: number; y: number } | undefined;
      const pending = [...s.deaths];
      for (let at = start; at <= end && at <= start + s.minutes * MIN; at += STEP) {
        const t = at - start;
        const me = t >= walk ? BASE : along(lap, (t / walk) * laps * lapLength);
        if (pending.length > 0 && t >= pending[0]! * MIN) {
          pending.shift();
          deathAt = along(swing, ((at - phase) / 425_000) * 2000);
          dresh.death = seconds(at);
          deadUntil = at + 30_000;
        }
        // nach dem letzten Tod der Vorgeschichte bleibt Dresh tot (wie im Probe-Team)
        const last = s === sessions[2] && pending.length === 0 && deathAt !== undefined;
        const isDead = deathAt !== undefined && (last || at < deadUntil);
        if (deathAt && !isDead) {
          // Respawn an der Basis
          deathAt = undefined;
          dresh.spawn = seconds(at);
          phase = at;
        }
        const him = isDead ? deathAt! : along(swing, ((at - phase) / 425_000) * 2000);
        const kalleOn = !!s.kalle && t >= s.kalle[0]! * MIN && t < s.kalle[1]! * MIN;
        // Kalle steht die erste Stunde still und läuft danach ein Viereck ab
        const kalle = !kalleOn
          ? { x: 0, y: 0 }
          : t < 60 * MIN && s.minutes > 90
            ? KALLE
            : along(square, (t / 1000) * 4);
        out.push({
          at,
          team: {
            leaderSteamId: '76561190000000002',
            members: [
              person(FAKE_STEAM_ID, 'Probe-Spieler', me, true, true, selfTimes),
              person('76561190000000002', 'Dresh <b>Fumble</b>', him, true, !isDead, { ...dresh }),
              person('76561190000000003', 'Kalle', kalle, kalleOn, true, times.kalle),
            ],
          },
        });
      }
    }
    // das Probe-Team steht ab jetzt so wie im letzten Stand
    selfAlive = true;
    kalleOnline = false;
    times.self = selfTimes;
    times.dresh = { ...dresh };
    return out;
  }
  /** Bestehende Verbindung des Probe-Relays */
  let live: { broadcast(b: Record<string, unknown>): void } | undefined;
  const sent: string[] = [];
  /** Upkeep des Probe-TC: 7 h 40 min ab Start */
  const upkeepUntil = Math.floor((now() + (7 * 60 + 40) * 60_000) / 1000);
  const entity = (id: number): Record<string, unknown> => {
    if (id === 4711) return { type: 1, payload: { value: light } };
    if (id === 4712) return { type: 2, payload: { value: false } };
    if (id === 4713) {
      return {
        type: 3,
        payload: {
          value: false,
          capacity: 24,
          hasProtection: true,
          protectionExpiry: upkeepUntil,
          items: [
            { itemId: -151838493, quantity: 1000, itemIsBlueprint: false },
            { itemId: -151838493, quantity: 3200, itemIsBlueprint: false },
            { itemId: -2099697608, quantity: 9800, itemIsBlueprint: false },
            { itemId: 69511070, quantity: 1100, itemIsBlueprint: false },
            { itemId: 317398316, quantity: 38, itemIsBlueprint: false },
          ],
        },
      };
    }
    throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');
  };

  const relay: RustPlusRelay = {
    connect(_opts, events) {
      let closed = false;
      const self = { broadcast: (b: Record<string, unknown>) => void (closed || events.broadcast(b)) };
      const timer = setTimeout(() => {
        live = self;
        events.status('connected');
      }, 50);
      return {
        async request(body) {
          if (closed) throw new RustPlusError('UNAVAILABLE', 'geschlossen');
          if ('getInfo' in body) {
            return {
              info: {
                name: FAKE_SERVER,
                players: 42,
                maxPlayers: 100,
                queuedPlayers: 3,
                mapSize: world.mapSize,
                seed: 1337,
                // fester Zeitpunkt (Tagesbeginn vor fünf Tagen), damit der Wipe über Abfragen und Neustarts derselbe bleibt
                wipeTime: (Math.floor(now() / DAY_MS) - 5) * 86_400,
              },
            };
          }
          if ('getTime' in body) {
            return { time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 7, sunset: 20, time: 14.37 } };
          }
          if ('getTeamInfo' in body) return { teamInfo: teamInfo() };
          if ('getMap' in body) {
            mapImage ??= new Uint8Array(probeMapImage(world.width, world.oceanMargin));
            return {
              map: {
                width: world.width,
                height: world.height,
                oceanMargin: world.oceanMargin,
                // im Protokoll heißt das Feld so; die Probe liefert ein PNG (siehe `probe-image.ts`)
                jpgImage: mapImage,
                monuments: FAKE_MONUMENTS,
              },
            };
          }
          if ('getMapMarkers' in body) {
            return {
              mapMarkers: {
                markers: [
                  { id: 1, type: 'Player', x: 1800, y: 2300, steamId: FAKE_STEAM_ID },
                  { id: 2, type: 'VendingMachine', x: 1750, y: 1450, name: 'Probe-Automat <i>x</i>' },
                  // eine Art, die die App nicht kennt: wird nicht gezeigt
                  { id: 3, type: 9, x: 1000, y: 1000 },
                ],
              },
            };
          }
          if ('sendTeamMessage' in body) {
            sent.push(String((body.sendTeamMessage as { message?: unknown }).message ?? ''));
            return { success: {} };
          }
          if ('getEntityInfo' in body) return { entityInfo: entity(Number(body.entityId)) };
          if ('setEntityValue' in body) {
            const id = Number(body.entityId);
            if (id !== 4711) entity(4714);
            light = (body.setEntityValue as { value?: unknown }).value === true;
            // wie der Server: nach dem Schalten folgt der Broadcast mit dem neuen Zustand
            setTimeout(() => {
              if (!closed) events.broadcast({ entityChanged: { entityId: id, payload: { value: light } } });
            }, 30);
            return { success: {} };
          }
          return {};
        },
        close() {
          closed = true;
          clearTimeout(timer);
          if (live === self) live = undefined;
        },
      };
    },
  };

  const probe: FakePorts['probe'] = {
    alarm() {
      if (!listener) return false;
      listener({
        id: `probe-alarm-${++alarms}`,
        channel: 'alarm',
        title: 'Alarm Kern',
        message: 'Your base is under attack!',
        body: { id: 'probe-relay-1', name: FAKE_SERVER, type: 'alarm' },
      });
      // wie im Spiel: der Smart Alarm meldet sich auch über die Verbindung
      live?.broadcast({ entityChanged: { entityId: 4712, payload: { value: true } } });
      return true;
    },
    team() {
      if (!live) return false;
      kalleOnline = !kalleOnline;
      live.broadcast({ teamChanged: { playerId: FAKE_STEAM_ID, teamInfo: teamInfo() } });
      return true;
    },
    death() {
      if (!live) return false;
      selfAlive = !selfAlive;
      if (selfAlive) times.self.spawn = seconds(now());
      else times.self.death = seconds(now());
      live.broadcast({ teamChanged: { playerId: FAKE_STEAM_ID, teamInfo: teamInfo() } });
      return true;
    },
    session,
    chat(text) {
      if (!live) return false;
      live.broadcast({
        teamMessage: { message: { steamId: '76561190000000002', name: 'Dresh', message: text, time: 0 } },
      });
      return true;
    },
    sent: () => [...sent],
  };
  return { auth, push, relay, returnUrl: `${base}/return`, probe, stop: () => server.close() };
}
