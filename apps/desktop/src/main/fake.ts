// Probe-Daten statt Facepunch, Google und Relay: für den Rauchtest und zum Entwickeln der Oberfläche ohne Steam.
// Der Hauptprozess nutzt sie nur ungepackt und nur mit RC_DESKTOP_FAKE=1.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BattlemetricsError, type Battlemetrics } from '@rust-companion/core/battlemetrics/ports.js';
import {
  CompanionError,
  type CompanionAccountApi,
  type CompanionApi,
  type CompanionCandidate,
  type CompanionList,
  type CompanionMember,
  type CompanionMapFields,
  type CompanionMapItem,
  type CompanionTeam,
  type CompanionTeamReport,
  type CompanionAutoServer,
  type CompanionPiscordLink,
  type CompanionSetup,
  type CompanionSetupAccount,
} from './companion-api.js';
import type { CompanionLoginPorts } from './companion.js';
import type { SteamNames } from './steamname.js';
import type { SteamWebApi } from './steamweb.js';
import {
  codeFromInput,
  RustPlusError,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from '@rust-companion/core/rustplus/ports.js';
import { packRay, samplePattern, SKY_RAY } from './camera-rays.js';
import { encodeRays, sampleScene } from './camera-rays-encode.js';
import { SCENE_FAR, SCENE_FOV, sceneRay } from './camera-scene.js';
import { createFakeDepot } from './fake-teambase.js';
import { probeMapImage } from './probe-image.js';
import type { ReleaseSource } from './update.js';

export const FAKE_CODE = 'probe-code-0123456789-abcdef';
/** Rust+-Token, das die gestellte Anmeldung der App liefert (RCP-0057: der Probe-Server prüft, dass es nie ankommt) */
export const FAKE_RUSTPLUS_TOKEN = 'probe-token';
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

/**
 * Probe-Kameras (Kennung → `controlFlags`): eine feste, eine schwenkbare (Maus + Feuern, wie eine echte PTZ-Kamera
 * laut RustPlusApi) und ein Geschütz (Maus, Feuern, Nachladen, Fadenkreuz).
 * Die Kennungen sind erfunden; jede andere beantwortet das Probe-Relay mit `not_found`.
 */
export const FAKE_CAMERAS: Record<string, number> = { PROBE1: 0, PROBEPTZ: 2 | 8, PROBETURM: 2 | 8 | 16 | 32 };
export const FAKE_CAMERA_SIZE = { width: 160, height: 90 };
/** Diese Probe-Kamera zeigt die gestellte Innenraum-Szene aus `camera-scene.ts` (RCP-0049) */
export const FAKE_INDOOR_CAMERA = 'PROBE1';
/** Abstand der Probe-Broadcasts und Anteil des Abtastkreises je Broadcast (ein ganzes Bild in rund 0,7 s) */
const FAKE_RAYS_MS = 120;
const FAKE_RAYS_PARTS = 6;
/** Kamera-Protokoll des Probe-Relays: darunter lehnt es wie ein echter Server mit `update_app` ab */
export const FAKE_CAMERA_VERSION = 1;
/** Baum-Zellen (Nummer, Stand), die das Probe-Relay nach einem Abo schickt, solange die App sie nicht als bekannt meldet */
export const FAKE_TREE_CELLS = [
  { index: 815, version: 3 },
  { index: 816, version: 1 },
] as const;

/** Zählwerk der Probe-Kameras (für Tests: jedes Abo muss wieder abbestellt sein) */
export interface FakeCameraState {
  subscribes: number;
  unsubscribes: number;
  /** Abos, die ein neues Abo verdrängt hat, ohne dass vorher abbestellt wurde */
  replaced: number;
  /** Gerade abonnierte Kamera */
  active: string | null;
  inputs: number;
  /** Gemeldete Drücke der linken Maustaste */
  primary: number;
  /** Davon an einem Geschütz (wäre ein Schuss) */
  fired: number;
  pan: { x: number; y: number };
  zoom: number;
  /** `version` des letzten `cameraSubscribe` (`null`: noch keines) */
  version: number | null;
  /** Abos, die an der Version gescheitert sind (`update_app`) */
  outdated: number;
  /** Zahl der im letzten `cameraSubscribe` als bekannt gemeldeten Baum-Zellen */
  knownTreeCells: number;
  /** Gesendete Broadcasts `cameraTrees` */
  trees: number;
}

/** Ein Strahl des Probe-Bildes: Himmel, gekachelter Boden und ein wandernder Pfeiler; Schwenk und Zoom verschieben es */
function probeRay(x: number, y: number, t: number, pan: { x: number; y: number }, zoom: number): number {
  const { width, height } = FAKE_CAMERA_SIZE;
  const horizon = height * 0.45 + pan.y;
  const pillar = (((t / 250 - pan.x) % width) + width) % width;
  if (Math.abs(x - pillar) < 3 * zoom && y < horizon + 22 * zoom && y > horizon - 14) return packRay(200, 60, 7);
  if (y >= horizon) return SKY_RAY;
  const depth = Math.min(1, (horizon - y) / Math.max(1, horizon));
  const cell = 14 * zoom;
  const odd = (Math.floor((x + pan.x + 10_000) / cell) + Math.floor((y - pan.y + 10_000) / (cell / 2))) % 2 === 0;
  return packRay(Math.round(900 - 800 * depth), Math.round(22 + 40 * depth), odd ? 5 : 3);
}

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
  /** Unechte Quelle des neuesten Release (RCP-0038): kein Netz; meldet `opts.release`, sonst nichts Neueres */
  release: ReleaseSource;
  /** Unechtes Battlemetrics (RCP-0041): kein Netz; nimmt nur Tokens an, die mit `probe-` beginnen */
  battlemetrics: (token: string) => Battlemetrics;
  /** Unechte Steam-Profilnamen (RCP-0046): kein Netz */
  steamNames: SteamNames;
  /** Unechte Steam Web API (RCP-0047): kein Netz; nimmt nur Schlüssel an, die mit `probe` beginnen */
  steamApi: SteamWebApi;
  /** Unechter Companion-Server (RCP-0051): im Speicher, kein Port; Adresse `FAKE_COMPANION.address` */
  companion: (address: string, token: string) => CompanionApi;
  /** Anmeldung am unechten Companion-Server (RCP-0052): ohne Fenster und ohne Steam */
  companionLogin: CompanionLoginPorts;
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
    /** Zählwerk der Probe-Kameras */
    cameras(): FakeCameraState;
    /** Zahl der Abfragen an die unechte Release-Quelle */
    releaseRequests(): number;
    /** Battlemetrics (RCP-0041): ein Probe-Spieler kommt online bzw. geht offline */
    bm(): boolean;
    /** Zahl der Anfragen an das unechte Battlemetrics */
    bmRequests(): number;
    /** Zahl der Anfragen nach einem unechten Steam-Profilnamen */
    steamRequests(): number;
    /** Zahl der Anfragen an die unechte Steam Web API */
    steamApiRequests(): number;
    /** Schaltet das Limit (HTTP 429) der unechten Community-Seite oder Web API an; `null`: beide aus */
    steamLimit(which: 'community' | 'api' | null): boolean;
    /**
     * Unechter Companion-Server: erreichbar (`ok`), nicht erreichbar (`down`) oder Token abgelehnt (`rejected`);
     * RCP-0052: Anmeldung per Steam an/aus (`steam`/`noSteam`), wer sich anmeldet (`self`/`other`), Dresh meldet
     * dich nicht mehr bzw. wieder als Teammitglied (`kicked`/`team`). `false` bei unbekanntem Wert.
     */
    companion(mode: FakeCompanionMode): boolean;
    /** Zahl der Anfragen an den unechten Companion-Server */
    companionRequests(): number;
    /** Rümpfe der Team-Meldungen an den unechten Companion-Server (RCP-0052), älteste zuerst */
    companionReports(): CompanionTeamReport[];
    /**
     * RCP-0057: Übergaben an `POST /setup/accounts` des unechten Servers: Zahl, ob jede genau den Code der gestellten
     * Anmeldung trug und ob je das eigene Rust+-Token der App darin stand (nie die Werte selbst). RCP-0059: Zahl der
     * Bot-Codes an `PUT /setup/piscord`
     */
    companionSetup(): {
      links: number;
      allCodes: boolean;
      sawToken: boolean;
      botCodes: number;
      /** RCP-0060: Felder im Token-Abruf außer `state`, `verifier`, `device` (etwa ein Beitrittscode) */
      extraFields: number;
    };
  };
  stop(): void;
}

export async function createFakePorts(
  opts: { now?: () => number; pushDelayMs?: number; mapSize?: number; release?: string } = {},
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
      return { steamId: FAKE_STEAM_ID, token: FAKE_RUSTPLUS_TOKEN, expiresAt: now() + 30 * DAY_MS };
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
          // Holz (zwei Stapel), Steine, Metallfragmente, hochwertiges Metall: echte IDs (shared/items.ts)
          items: [
            { itemId: -151838493, quantity: 1000, itemIsBlueprint: false },
            { itemId: -151838493, quantity: 3200, itemIsBlueprint: false },
            { itemId: -2099697608, quantity: 9800, itemIsBlueprint: false },
            { itemId: 69511070, quantity: 1100, itemIsBlueprint: false },
            { itemId: 317398316, quantity: 38, itemIsBlueprint: false },
            // RCP-0044: eine Blaupause (Garagentor) und eine ID, die die App nicht kennt
            { itemId: -148794216, quantity: 1, itemIsBlueprint: true },
            { itemId: 123456789, quantity: 3, itemIsBlueprint: false },
          ],
        },
      };
    }
    throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');
  };

  const cam: FakeCameraState = {
    subscribes: 0,
    unsubscribes: 0,
    replaced: 0,
    active: null,
    inputs: 0,
    primary: 0,
    fired: 0,
    pan: { x: 0, y: 0 },
    zoom: 1,
    version: null,
    outdated: 0,
    knownTreeCells: 0,
    trees: 0,
  };

  const relay: RustPlusRelay = {
    connect(_opts, events) {
      let closed = false;
      const self = { broadcast: (b: Record<string, unknown>) => void (closed || events.broadcast(b)) };
      /** Abo dieser Verbindung: der Server schickt Strahlen, bis abbestellt wird oder die Verbindung endet */
      let rays: NodeJS.Timeout | undefined;
      let offset = 0;
      const stopRays = () => {
        clearInterval(rays);
        rays = undefined;
        cam.active = null;
      };
      /** Wie der Server: Strahlen in der Reihenfolge des Abtastmusters, bereichskodiert (sonst „stored“) */
      const sendRays = () => {
        const pattern = samplePattern(FAKE_CAMERA_SIZE.width, FAKE_CAMERA_SIZE.height);
        const count = Math.ceil(pattern.cycleLength / FAKE_RAYS_PARTS);
        const t = now();
        const sampleOffset = offset;
        // RCP-0049: die feste Probe-Kamera hängt in einem Innenraum (Wände längs zum Blick, Kiste, ein Spieler)
        const indoor = cam.active === FAKE_INDOOR_CAMERA;
        const samples = sampleScene(pattern, sampleOffset, count, (x, y) =>
          indoor ? sceneRay(x, y, pattern.width, pattern.height, t) : probeRay(x, y, t, cam.pan, cam.zoom),
        );
        offset = (offset + count) % pattern.cycleLength;
        self.broadcast({
          cameraRays: {
            verticalFov: SCENE_FOV,
            // bei Nacht aufgenommen: die Strahlen sind davon unabhängig, nur der Himmel wird dunkel
            ...(indoor ? { timeOfDay: 0 } : {}),
            sampleOffset,
            sampleCount: count,
            sampleJitter: 0,
            jitterSeed: 0,
            rayData: encodeRays(samples, sampleOffset, pattern),
            distance: 250,
            // wie im Spiel können Spielernamen dabei sein; die App zeigt und speichert sie nicht
            entities: [
              {
                entityId: 77,
                type: 'Player',
                position: { x: 1, y: 0, z: 4 },
                rotation: { x: 0, y: 0, z: 0 },
                size: { x: 1, y: 2, z: 1 },
                name: 'Fremder <b>Spieler</b>',
              },
            ],
          },
        });
      };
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
          if ('cameraSubscribe' in body) {
            const ask = body.cameraSubscribe as { cameraId?: unknown; version?: unknown; knownTreeCells?: unknown };
            const id = String(ask.cameraId ?? '');
            const version = Number(ask.version ?? 0);
            cam.version = version;
            // wie der Server: erst die Version, dann die Kennung
            if (!(version >= FAKE_CAMERA_VERSION)) {
              cam.outdated++;
              throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"update_app"}');
            }
            const flags = Object.hasOwn(FAKE_CAMERAS, id) ? FAKE_CAMERAS[id] : undefined;
            if (flags === undefined) throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"not_found"}');
            cam.subscribes++;
            // Baum-Zellen, die die App nicht als bekannt meldet (`Nummer << 32 | Stand`), kommen als Broadcast
            const known = new Set(
              (Array.isArray(ask.knownTreeCells) ? (ask.knownTreeCells as unknown[]) : []).map((c) => String(c)),
            );
            cam.knownTreeCells = known.size;
            const cells = FAKE_TREE_CELLS.filter(
              (c) => !known.has(((BigInt(c.index) << 32n) | BigInt(c.version)).toString()),
            );
            if (cells.length > 0) {
              setTimeout(() => {
                if (closed || cam.active !== id) return;
                cam.trees++;
                self.broadcast({ cameraTrees: { cellSize: 100, gridSize: 40, radius: 500, cells } });
              }, 5).unref();
            }
            // ein erneutes Abo derselben Kamera ist das Erneuern; ein anderes verdrängt das bestehende
            if (cam.active !== null && cam.active !== id) cam.replaced++;
            if (cam.active !== id) {
              clearInterval(rays);
              cam.active = id;
              cam.pan = { x: 0, y: 0 };
              cam.zoom = 1;
              offset = 0;
              rays = setInterval(sendRays, FAKE_RAYS_MS);
              rays.unref();
              setTimeout(() => void (rays && sendRays()), 10).unref();
            }
            return {
              cameraSubscribeInfo: {
                ...FAKE_CAMERA_SIZE,
                nearPlane: 0.1,
                farPlane: SCENE_FAR,
                controlFlags: flags,
                // der Server gewährt höchstens, was er kann (ohne Rust-Premium: 1)
                version: Math.min(version, FAKE_CAMERA_VERSION),
              },
            };
          }
          if ('cameraUnsubscribe' in body) {
            cam.unsubscribes++;
            stopRays();
            return { success: {} };
          }
          if ('cameraInput' in body) {
            const input = body.cameraInput as { buttons?: unknown; mouseDelta?: { x?: unknown; y?: unknown } };
            if (cam.active === null) throw new RustPlusError('UNAVAILABLE', 'Relay-Fehler: {"error":"no_camera"}');
            cam.inputs++;
            if ((Number(input.buttons) & 1024) !== 0) {
              cam.primary++;
              if ((FAKE_CAMERAS[cam.active]! & 32) !== 0) cam.fired++;
              else cam.zoom = (cam.zoom % 4) + 1;
            }
            cam.pan.x += (Number(input.mouseDelta?.x) || 0) * 4;
            cam.pan.y = Math.max(-25, Math.min(25, cam.pan.y - (Number(input.mouseDelta?.y) || 0) * 2));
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
          if (rays) stopRays();
          if (live === self) live = undefined;
        },
      };
    },
  };

  let releaseRequests = 0;
  const bm = createFakeBm(now);
  const steam = createFakeSteamNames();
  const steamApi = createFakeSteamWeb();
  const companion = createFakeCompanion(now);
  const probe: FakePorts['probe'] = {
    companion: (mode) => companion.mode(mode),
    companionRequests: () => companion.requests(),
    companionReports: () => companion.reports(),
    companionSetup: () => companion.setupLinks(),
    releaseRequests: () => releaseRequests,
    bm: () => bm.toggle(),
    bmRequests: () => bm.requests(),
    steamRequests: () => steam.requests(),
    steamApiRequests: () => steamApi.requests(),
    steamLimit(which) {
      steam.limit(which === 'community');
      steamApi.limit(which === 'api');
      return true;
    },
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
    cameras: () => ({ ...cam, pan: { ...cam.pan } }),
  };
  const release: ReleaseSource = {
    async latest() {
      releaseRequests++;
      const tag = opts.release || 'v0.0.0';
      return {
        tag,
        prerelease: false,
        draft: false,
        assets: [`rust-companion-desktop-${tag.replace(/^v/, '')}-win-x64.zip`],
      };
    },
  };
  return {
    auth,
    push,
    relay,
    returnUrl: `${base}/return`,
    release,
    battlemetrics: bm.api,
    steamNames: steam.names,
    steamApi: steamApi.api,
    companion: companion.api,
    companionLogin: companion.login,
    probe,
    stop: () => server.close(),
  };
}

// --- Unechtes Battlemetrics (RCP-0041) ---

/** Token, den das unechte Battlemetrics annimmt (alles, was mit `probe-` beginnt) */
export const FAKE_BM_TOKEN = 'probe-bm-token-0123456789';
/** Der Name weicht vom Probe-Server ab: die Zuordnung geschieht in der Ansicht von Hand (Suche) */
export const FAKE_BM_SERVERS = [
  { id: '9000001', name: 'Probe-Server | Solo/Duo | Monthly [EU]', players: 42, maxPlayers: 100 },
  { id: '9000002', name: 'Probe-Server | Trio | Weekly', players: 17, maxPlayers: 150 },
];
/** Probe-Spieler mit Sitzungsdauer in Minuten; ein Name sieht aus wie HTML, einer hat keinen bekannten Beginn */
export const FAKE_BM_PLAYERS: { id: string; name: string; minutes: number | null }[] = [
  { id: '900101', name: 'Hannelore', minutes: 542 },
  { id: '900102', name: '[GER] Kraftwerk', minutes: 461 },
  { id: '900103', name: 'xX<b>RoofCamper</b>Xx', minutes: 192 },
  { id: '900105', name: '.psY', minutes: 37 },
  { id: '900106', name: 'noxx', minutes: 23 },
  { id: '900107', name: 'Namenlos', minutes: null },
];
/** Kommt und geht mit `probe.bm()` */
export const FAKE_BM_GUEST = { id: '900104', name: 'Bärbel' };
/** Nur über die ID zu finden, offline */
export const FAKE_BM_OFFLINE = { id: '900199', name: 'sprinkles' };
/** Offline, heißt fast wie ein Spieler, der online ist: die Namenssuche „noxx“ liefert zwei Kandidaten (RCP-0046) */
export const FAKE_BM_NAMESAKE = { id: '900198', name: 'noxx_tv' };
/**
 * Erfundene SteamIDs (unterhalb des Bereichs echter Konten). Der gewöhnliche Probe-Token (`probe-…`) darf nicht per
 * SteamID abgleichen (wie vermutlich ein Token ohne RCON-Zugriff); ein Token `probe-rcon-…` darf es.
 */
export const FAKE_STEAM = {
  /** Steam-Name „noxx“; mit Zugriff genau ein Treffer (der Spieler, der offline ist) */
  one: '76561190000000101',
  /** Steam-Name „Hannelore“; mit Zugriff zwei Treffer */
  two: '76561190000000102',
  /** Steam kennt den Namen „Niemand-hier“, Battlemetrics niemanden */
  nobody: '76561190000000103',
  /** Steam nennt keinen Namen */
  unknown: '76561190000000104',
};
const FAKE_STEAM_NAMES: Record<string, string> = {
  [FAKE_STEAM.one]: 'noxx',
  [FAKE_STEAM.two]: 'Hannelore',
  [FAKE_STEAM.nobody]: 'Niemand-hier',
};
const FAKE_BM_MATCHES: Record<string, string[]> = {
  [FAKE_STEAM.one]: [FAKE_BM_OFFLINE.id],
  [FAKE_STEAM.two]: ['900101', FAKE_BM_GUEST.id],
};

export function createFakeSteamNames(): { names: SteamNames; requests(): number; limit(on: boolean): void } {
  let requests = 0;
  let limited = false;
  return {
    names: {
      async name(steamId) {
        requests++;
        // wie die Community-Seite bei zu vielen Anfragen von einem Anschluss (RCP-0047)
        if (limited) return { ok: false, why: 'limited', retryMs: 60_000 };
        const name = FAKE_STEAM_NAMES[steamId];
        return name ? { ok: true, name } : { ok: false, why: 'unknown' };
      },
    },
    requests: () => requests,
    limit: (on) => void (limited = on),
  };
}

/** Schlüssel, den die unechte Steam Web API annimmt (alles, was mit `probe` beginnt; die Form erlaubt kein „-“) */
export const FAKE_STEAM_KEY = 'probe0123456789abcdef0123456789ab';
/** Name der Adresse …/id/<Name>, den die unechte Web API auflöst (zu `FAKE_STEAM.one`) */
export const FAKE_STEAM_VANITY = 'noxx-probe';

/** Unechte Steam Web API (RCP-0047): gleiche Namen wie die unechte Community-Seite, dazu eine auflösbare Adresse */
export function createFakeSteamWeb(): { api: SteamWebApi; requests(): number; limit(on: boolean): void } {
  let requests = 0;
  let limited = false;
  const check = (key: string) => {
    requests++;
    if (!key.startsWith('probe')) return { ok: false, why: 'rejected', detail: 'HTTP 403' } as const;
    return limited ? ({ ok: false, why: 'limited', retryMs: 60_000 } as const) : null;
  };
  return {
    api: {
      async summary(key, steamId) {
        const no = check(key);
        if (no) return no;
        const name = FAKE_STEAM_NAMES[steamId];
        return name ? { ok: true, name } : { ok: false, why: 'unknown' };
      },
      async vanity(key, name) {
        const no = check(key);
        if (no) return no;
        return name === FAKE_STEAM_VANITY ? { ok: true, steamId: FAKE_STEAM.one } : { ok: false, why: 'unknown' };
      },
    },
    requests: () => requests,
    limit: (on) => void (limited = on),
  };
}

export function createFakeBm(now: () => number = Date.now): {
  api: (token: string) => Battlemetrics;
  toggle(): boolean;
  requests(): number;
} {
  const t0 = now();
  let requests = 0;
  let guestSince: number | null = null;
  const online = () => [
    ...FAKE_BM_PLAYERS.map((p) => ({
      id: p.id,
      name: p.name,
      sessionStart: p.minutes === null ? null : t0 - p.minutes * 60_000,
    })),
    ...(guestSince === null ? [] : [{ ...FAKE_BM_GUEST, sessionStart: guestSince }]),
  ];
  return {
    api(token) {
      const check = () => {
        requests++;
        if (!token.startsWith('probe-')) {
          throw new BattlemetricsError('UNAUTHORIZED', 'Battlemetrics lehnt den Token ab (HTTP 401)');
        }
      };
      return {
        async searchServers(name) {
          check();
          return name.toLowerCase().includes('probe') ? FAKE_BM_SERVERS : [];
        },
        async server(id) {
          check();
          const server = FAKE_BM_SERVERS.find((s) => s.id === id);
          if (!server) throw new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht (HTTP 404)');
          return { server, players: server === FAKE_BM_SERVERS[0] ? online() : [] };
        },
        async player(id) {
          check();
          const here = online().find((p) => p.id === id);
          if (here) return { id, name: here.name, online: true, lastSeen: null };
          const known = [FAKE_BM_GUEST, FAKE_BM_OFFLINE, FAKE_BM_NAMESAKE].find((p) => p.id === id);
          if (!known) throw new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht (HTTP 404)');
          return { id, name: known.name, online: false, lastSeen: now() - 3 * HOUR_MS };
        },
        async matchSteamId(steamId) {
          check();
          if (!token.startsWith('probe-rcon-')) {
            throw new BattlemetricsError('UNAUTHORIZED', 'Battlemetrics lehnt den Token ab (HTTP 403)');
          }
          return (FAKE_BM_MATCHES[steamId] ?? []).map((id) => ({ id }));
        },
        async searchPlayers(name, serverId) {
          check();
          if (serverId !== FAKE_BM_SERVERS[0]!.id) return [];
          const q = name.toLowerCase();
          const here = online().map((p) => ({ id: p.id, name: p.name, online: true as const, lastSeen: null }));
          const away = [FAKE_BM_GUEST, FAKE_BM_OFFLINE, FAKE_BM_NAMESAKE]
            .filter((p) => !here.some((h) => h.id === p.id))
            .map((p) => ({ ...p, online: false as const, lastSeen: now() - 3 * HOUR_MS }));
          return [...here, ...away].filter((p) => p.name.toLowerCase().includes(q));
        },
      };
    },
    toggle() {
      guestSince = guestSince === null ? now() : null;
      return true;
    },
    requests: () => requests,
  };
}

/**
 * Gestellte Beobachtung der letzten 40 Tage bis gestern (Ortszeit), damit Wochenwerte und Raster etwas zeigen:
 * werktags abends beobachtet, am Wochenende ab mittags; online meist abends, an jedem dritten Tag gar nicht.
 */
export function fakeObserved(now: number): { online: boolean; start: number; end: number }[] {
  const out: { online: boolean; start: number; end: number }[] = [];
  for (let i = 40; i >= 1; i--) {
    const day = new Date(now);
    day.setDate(day.getDate() - i);
    const at = (h: number, m = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    const from = at(weekend ? 12 : 17);
    const to = at(23, 40);
    if (i % 3 === 0) {
      out.push({ online: false, start: from, end: to });
      continue;
    }
    const login = at(weekend ? 14 + (i % 2) : 19, (i * 7) % 50);
    const logout = at(weekend ? 23 : 21 + (i % 2), (i * 11) % 40);
    out.push({ online: false, start: from, end: login });
    out.push({ online: true, start: login, end: logout });
    out.push({ online: false, start: logout, end: to });
  }
  return out;
}

/** Probe-Gegner der Ansicht „Kämpfe“ (RCP-0048): erfundener Name mit Klammern und erfundene SteamID */
export const FAKE_FIGHT_ENEMY = { name: 'Probe Gegner (Eins)', steamId: '76561190000000042', key: '4242' };
/** Kennung eines Spielers ohne Namen im Probe-Log von `env` (RCP-0050: „Zuweisen …“) */
export const FAKE_FIGHT_UNKNOWN = '9001';
/** Ein anderer Spieler mit derselben Kennung wie `FAKE_FIGHT_ENEMY` (RCP-0050: Widerspruch) */
export const FAKE_FIGHT_REUSE = { name: 'Probe Gegner (Zwei)', steamId: '76561190000000043' };

/**
 * Zeilen für ein Probe-Log des Rust-Clients (RCP-0048), im Format des echten: Start mit Verbindung, eine
 * Todesmeldung, ein Kampf-Log mit dem Tod, einem Kill an einem Unbekannten und einem Treffer auf ein Bauteil.
 * Die Probe schreibt sie in eine eigene Datei im Datenordner, nie in einen Ordner des Spiels.
 */
export function createFakeRustLog(): { lines(kind: 'start' | 'death' | 'log' | 'env' | 'reuse', now: number): string } {
  const stamp = (at: number) => `${new Date(at).toISOString()}|0x1a2b|`;
  let diedAt: number | undefined;
  const tail = ['0', '1.00', '0.10s', '0.00m', '91'];
  /** Kopfzeile mit Zeitstempel und Datenzeilen, Spaltenbreite wie im Spiel: längster Eintrag plus ein Leerzeichen */
  const table = (now: number, data: (string | number)[][]): string => {
    const rows = [
      ['time', 'attacker', 'target', 'weapon', 'ammo', 'area', 'distance', 'old_hp', 'new_hp', 'info'],
      ...data,
    ].map(
      (r, i) =>
        [
          typeof r[0] === 'number' ? `${r[0].toFixed(2)}s` : String(r[0]),
          ...r.slice(1).map(String),
          ...(i === 0 ? ['hits', 'integrity', 'travel', 'mismatch', 'desync'] : tail),
        ] as string[],
    );
    const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)) + 1);
    const text = rows.map((r) => r.map((v, c) => v.padEnd(widths[c]!)).join('')).join('\n');
    return `${stamp(now)}${text}\nUnityEngine.DebugLogHandler:Internal_Log(LogType, LogOption, String, Object)\n\n`;
  };
  return {
    lines(kind, now) {
      if (kind === 'start') {
        return `${stamp(now - 60_000)}Probe-Client gestartet\n${stamp(now - 50_000)}Connecting: 192.0.2.10:28015\n`;
      }
      if (kind === 'death') {
        diedAt = now - 20_000;
        return `${stamp(diedAt)}You died: killed by ${FAKE_FIGHT_ENEMY.name} (${FAKE_FIGHT_ENEMY.steamId})\n`;
      }
      if (kind === 'reuse') {
        // RCP-0050: dieselbe Kennung tötet mich, die Todesmeldung nennt aber einen anderen Spieler (Widerspruch)
        return (
          `${stamp(now)}You died: killed by ${FAKE_FIGHT_REUSE.name} (${FAKE_FIGHT_REUSE.steamId})\n` +
          table(now + 1000, [
            [
              1,
              `player_${FAKE_FIGHT_ENEMY.key}`,
              'you',
              'm16a2.entity',
              'riflebullet',
              'head',
              '30.0m',
              '35.0',
              '0.0',
              'killed',
            ],
          ])
        );
      }
      if (kind === 'env') {
        // RCP-0050: Geschützturm und Wissenschaftler auf mich, ein erlegter Wissenschaftler, ein Wolf, ein Bauteil und ein unbekannter Spieler
        return table(now, [
          [48, 'autoturret_deployed', 'you', 'python.entity', 'N/A', 'generic', '10.9m', '56.6', '36.5', ''],
          [46.5, 'autoturret_deployed', 'you', 'python.entity', 'N/A', 'generic', '10.9m', '36.5', '20.1', ''],
          [40, 'scientistnpc_bradley', 'you', 'N/A', 'N/A', 'leg', '1.2m', '20.1', '12.0', ''],
          [39.2, 'you', 'scientistnpc_bradley', 'mp5.entity', 'pistolbullet', 'head', '2.0m', '45.0', '0.0', 'killed'],
          // ein Tier: zählt nicht
          [39, 'wolf2', 'you', 'N/A', 'N/A', 'leg', '1.2m', '12.0', '11.0', ''],
          [
            38,
            'you',
            'wall.external.high.stone',
            'mp5.entity',
            'pistolbullet',
            'generic',
            '5.0m',
            '500.0',
            '497.0',
            '',
          ],
          [
            12,
            `player_${FAKE_FIGHT_UNKNOWN}`,
            'you',
            'm16a2.entity',
            'riflebullet',
            'arm',
            '61.0m',
            '90.0',
            '72.4',
            '',
          ],
          [
            11.4,
            'you',
            `player_${FAKE_FIGHT_UNKNOWN}`,
            'mp5.entity',
            'pistolbullet',
            'stomach',
            '60.2m',
            '100.0',
            '81.0',
            '',
          ],
        ]);
      }
      // Sekunden zwischen dem Tod und diesem Aufruf
      const d = (now - (diedAt ?? now - 20_000)) / 1000;
      const enemy = `player_${FAKE_FIGHT_ENEMY.key}`;
      return table(now, [
        [d + 101, 'you', 'player_777', 'sks.entity', 'riflebullet', 'stomach', '82.4m', '100.0', '60.0', ''],
        [d + 99, 'you', 'roof.triangle', 'sks.entity', 'riflebullet', 'generic', '80.0m', '1000.0', '1000.0', ''],
        [d + 95, 'you', 'player_777', 'sks.entity', 'riflebullet', 'head', '82.0m', '60.0', '0.0', 'killed'],
        [d + 12.5, 'you', enemy, 'mp5.entity', 'pistolbullet', 'arm', '47.1m', '100.0', '88.8', ''],
        [d + 11.9, enemy, 'you', 'm16a2.entity', 'riflebullet', 'head', '49.2m', '99.1', '72.2', ''],
        [d + 11, 'you', enemy, 'mp5.entity', 'pistolbullet', 'head', '47.0m', '88.8', '60.2', ''],
        [
          d + 10.2,
          'you',
          'N/A',
          'mp5.entity',
          'pistolbullet',
          'generic',
          '52.1m',
          '0.0',
          '0.0',
          'projectile_los_detailed',
        ],
        [d + 3, enemy, 'you', 'm16a2.entity', 'riflebullet', 'arm', '48.8m', '72.2', '40.0', ''],
        [d + 0.2, enemy, 'you', 'm16a2.entity', 'riflebullet', 'head', '48.5m', '40.0', '0.0', 'killed'],
      ]);
    },
  };
}

// --- Unechter Companion-Server (RCP-0051) ---

/** Adresse und Geräte-Token, die der unechte Companion-Server annimmt (Token: alles, was mit `rc_probe` beginnt) */
export const FAKE_COMPANION = {
  address: 'https://probe.invalid',
  token: 'rc_probe-0123456789abcdefghij',
  device: 'probe-laptop',
  version: '0.6.0',
  bm: { id: '9000001', name: 'Probe-Server | Solo/Duo | Monthly [EU]' },
  /** Bot-Code aus Piscord, den der unechte Server annimmt (RCP-0059); jeder andere gilt als abgelehnt */
  botCode: 'probe-bot-code-2026',
  /** Rust+-Account des Servers (Bot): Dresh aus dem Probe-Team, auf dem Probe-Server; meldet sich auch selbst an */
  bot: '76561190000000002',
  botName: 'Dresh <b>Fumble</b>',
  relay: 'probe-relay-1',
  /** Ein anderer Steam-Account als der in der App gekoppelte (`probe('companion', 'other')`) */
  other: '76561190000000077',
};
const FAKE_COMPANION_MODES = [
  'ok',
  'down',
  'rejected',
  'steam',
  'noSteam',
  'self',
  'other',
  'kicked',
  'team',
  // RCP-0053: Team-Meldungen gelten nicht (`expired`) bzw. wieder (`valid`); Steam-Schlüssel am Server fehlt/da
  'expired',
  'valid',
  'noSteamKey',
  'steamKey',
  // RCP-0054: Team-Beziehung zu Dresh nicht mehr frisch (seine Karteneinträge nur lesen) bzw. wieder frisch
  'mapStale',
  'mapFresh',
  // RCP-0057: der Probe-Spieler ist Betreiber bzw. nicht
  'operator',
  'noOperator',
  // RCP-0059: keine Piscord-Adresse auf dem Host bzw. wieder eine; älterer Server ohne Schalter bzw. wieder neu; Bot
  // ohne Identität („Bot-Code nötig“); Hinweis der Automatik (Dresh spielt auf einem Server ohne Spieler-Token)
  'piscordUnavailable',
  'piscordAvailable',
  'piscordOld',
  'piscordNew',
  'piscordNoIdentity',
  'autoHint',
  // RCP-0060: der angemeldete Account steht nicht im Team eines Nutzers („Kein Zugang“) bzw. wieder; älterer Server, der
  // noch einen Beitrittscode verlangt, bzw. wieder neu; am Server ist kein Rust+-Account gekoppelt (Angebot „koppeln“)
  'noAccess',
  'access',
  'oldServer',
  'newServer',
  'setupEmpty',
] as const;
export type FakeCompanionMode = (typeof FAKE_COMPANION_MODES)[number];
/** Mitglieder des Probe-Teams (wie `teamInfo` in `createFakePorts`); so meldet der Bot sein Team */
const FAKE_TEAM = [FAKE_STEAM_ID, '76561190000000002', '76561190000000003'];

/**
 * Companion-Server im Speicher: Trackerliste in zwei Gruppen, Verlauf aus `fakeObserved`, Tracken nach BM-ID oder
 * Namen mit denselben Antworten wie der echte Server (nicht gefunden, mehrdeutig, schon getrackt). RCP-0053: Einträge
 * je Besitzer und Rust-Server; ein Steam-Nutzer sieht seine und die des Bots (Dresh), solange beide sich im Team
 * melden, und braucht eine Team-Meldung für `relay`. Vereinfachung: ein Token von Hand sieht alle Einträge des
 * Probe-Servers (aus Sicht des Bots).
 */
export function createFakeCompanion(now: () => number = Date.now): {
  api: (address: string, token: string) => CompanionApi & CompanionAccountApi;
  login: CompanionLoginPorts;
  mode(mode: FakeCompanionMode): boolean;
  requests(): number;
  reports(): CompanionTeamReport[];
  setupLinks(): { links: number; allCodes: boolean; sawToken: boolean; botCodes: number; extraFields: number };
} {
  const t0 = now();
  let mode: 'ok' | 'down' | 'rejected' = 'ok';
  let requests = 0;
  // --- Anmeldung per Steam und Team (RCP-0052) ---
  let steamLogin = true;
  let loginAs = FAKE_STEAM_ID;
  let kicked = false;
  const flows = new Map<string, { challenge: string; steamId: string }>();
  /** RCP-0060: unbekannte Accounts sind im Team (zugelassen) bzw. nicht; älterer Server mit Beitrittscode */
  let teamAccess = true;
  let oldServer = false;
  /** RCP-0060: Felder im Rumpf des Token-Abrufs außer `state`, `verifier`, `device` (die App schickt keine) */
  let extraFields = 0;
  type Device = { id: number; name: string; createdAt: number; lastUsed: number | null; revoked: boolean };
  const users = new Map<string, { devices: Device[] }>();
  /** Geräte-Token der Steam-Nutzer: Token → SteamID und Gerät */
  const sessions = new Map<string, { steamId: string; device: Device }>();
  const teamReports = new Map<
    string,
    Map<string, { at: number; name: string; members: Set<string>; leader: string }>
  >();
  const sent: CompanionTeamReport[] = [];
  let nextDevice = 2;
  /** Teilnehmer mit Team-Beziehung: nur der Bot (Dresh), solange beide sich gegenseitig melden */
  const teammates = (steamId: string, relay: string) => {
    const mine = teamReports.get(steamId)?.get(relay);
    const botHas = !kicked && FAKE_TEAM.includes(steamId) && steamId !== FAKE_COMPANION.bot;
    if (relay !== FAKE_COMPANION.relay || !mine || !mine.members.has(FAKE_COMPANION.bot) || !botHas) return [];
    return [
      {
        steamId: FAKE_COMPANION.bot,
        name: FAKE_COMPANION.botName,
        lastSeen: now() - 15_000,
        bot: true,
        leader: mine.leader === FAKE_COMPANION.bot,
      },
    ];
  };
  const teamView = (steamId: string, relay: string): CompanionTeam => {
    const mine = teamReports.get(steamId)?.get(relay);
    return {
      server: mine?.name ?? null,
      report: mine
        ? { at: mine.at, ageMs: Math.max(0, now() - mine.at), valid: reportsValid, members: mine.members.size }
        : null,
      validDays: 30,
      teammates: teammates(steamId, relay),
    };
  };
  const known = [
    ...FAKE_BM_PLAYERS.map((p) => ({ id: p.id, name: p.name, minutes: p.minutes, online: true })),
    ...[FAKE_BM_GUEST, FAKE_BM_OFFLINE, FAKE_BM_NAMESAKE].map((p) => ({ ...p, minutes: null, online: false })),
  ];
  type Row = { id: string; group: string; owner: string; relay: string; origin: 'app' | 'cli' | 'bot' };
  const relay0 = FAKE_COMPANION.relay;
  /** Dresh (Bot) trackt zwei Spieler, einen davon aus der alten Liste über Piscord; der Probe-Spieler einen */
  const rows: Row[] = [
    { id: '900101', group: 'Nachbarn Ost', owner: FAKE_COMPANION.bot, relay: relay0, origin: 'bot' },
    { id: FAKE_BM_OFFLINE.id, group: 'Nachbarn Ost', owner: FAKE_COMPANION.bot, relay: relay0, origin: 'app' },
    { id: '900103', group: 'Clan Süd', owner: FAKE_STEAM_ID, relay: relay0, origin: 'app' },
  ];
  const bmMap = new Map<string, { id: string; name: string }>([[relay0, FAKE_COMPANION.bm]]);
  let reportsValid = true;
  let steamKey = true;
  // --- Einrichtung (RCP-0057): Dresh ist früher per Piscord gekoppelt (läuft in 5 Tagen ab), zwei Server ---
  let operator = true;
  const setupLog = { links: 0, allCodes: true, sawToken: false, botCodes: 0 };
  // --- Piscord am Server (RCP-0059): Adresse gesetzt, an, verbunden; Automatik an ---
  let piscordAvailable = true;
  let piscordOld = false;
  const piscord = { enabled: true, identity: true, connectedAt: t0 - HOUR_MS };
  const auto: { enabled: boolean; hint: CompanionAutoServer['hint']; last: CompanionAutoServer['last'] } = {
    enabled: true,
    hint: null,
    last: { at: t0 - 2 * HOUR_MS, server: { id: 1, name: FAKE_SERVER } },
  };
  const piscordLink = (): CompanionPiscordLink => {
    const status: CompanionPiscordLink['status'] = !piscordAvailable
      ? 'unavailable'
      : !piscord.enabled
        ? 'off'
        : piscord.identity
          ? 'connected'
          : 'needs_code';
    return {
      available: piscordAvailable,
      enabled: piscordAvailable && piscord.enabled,
      identity: piscord.identity,
      status,
      error: null,
      since: status === 'connected' ? piscord.connectedAt : null,
      redeeming: false,
    };
  };
  type SetupRow = Omit<CompanionSetupAccount, 'main'>;
  const setupAccounts: SetupRow[] = [
    {
      id: 1,
      steamId: FAKE_COMPANION.bot,
      steamName: 'Dresh',
      status: 'active',
      expiresAt: t0 + 5 * DAY_MS,
      linkedAt: t0 - 9 * DAY_MS,
      via: 'piscord',
      servers: [1, 2],
    },
  ];
  const setupServers = [
    { id: 1, name: FAKE_SERVER, pairedAt: t0 - 9 * DAY_MS },
    { id: 2, name: 'Probe-Server 2 | Vanilla', pairedAt: t0 - 2 * DAY_MS },
  ];
  let setupActive = 1;
  let setupMain = 1;
  let nextSetupId = 2;
  const setupWire = (): CompanionSetup => {
    const accounts = setupAccounts.map((a) => ({ ...a, main: a.id === setupMain, servers: [...a.servers] }));
    const active = setupServers.find((x) => x.id === setupActive)!;
    return {
      accounts,
      servers: setupServers.map((x) => ({
        ...x,
        active: x.id === setupActive,
        accounts: accounts.filter((a) => a.servers.includes(x.id)).map((a) => a.id),
      })),
      connection: {
        server: { id: active.id, name: active.name },
        connected: true,
        since: t0 - HOUR_MS,
        reason: null,
        main: setupMain,
      },
      piscord: piscordAvailable && piscord.enabled,
      ...(!piscordOld && {
        piscordLink: piscordLink(),
        autoServer: { enabled: auto.enabled, hint: auto.enabled ? auto.hint : null, last: auto.last },
      }),
    };
  };
  // --- Geteilte Karteneinträge (RCP-0054) ---
  type MapRow = CompanionMapFields & {
    id: number;
    owner: string;
    relay: string;
    wipe: string;
    createdAt: number;
    updatedAt: number;
    updatedBy: string;
  };
  const mapRows: MapRow[] = [];
  let nextMapId = 1;
  let mapFresh = true;
  /** Zwei Einträge von Dresh je Wipe des Probe-Servers, beim ersten Abruf angelegt (die Wipe-Kennung kennt erst die App) */
  const seedMap = (wipe: string) => {
    if (mapRows.some((r) => r.owner === FAKE_COMPANION.bot && r.wipe === wipe)) return;
    const size = Number(wipe.split(':')[1]) || FAKE_MAP.mapSize;
    const at = (f: number) => Math.round(size * f);
    const base = { owner: FAKE_COMPANION.bot, relay: relay0, wipe, createdAt: t0 - HOUR_MS, updatedAt: t0 - HOUR_MS };
    mapRows.push(
      {
        ...base,
        id: nextMapId++,
        kind: 'marker',
        name: 'Dreshs Kiste',
        note: 'Schwefel im Keller',
        color: 'yellow',
        icon: 'box',
        x: at(0.42),
        y: at(0.58),
        x2: null,
        y2: null,
        radius: null,
        updatedBy: FAKE_COMPANION.bot,
      },
      {
        ...base,
        id: nextMapId++,
        kind: 'circle',
        name: 'Gefahr Ost',
        note: '',
        color: 'red',
        icon: 'pin',
        x: at(0.7),
        y: at(0.38),
        x2: null,
        y2: null,
        radius: 180,
        updatedBy: FAKE_COMPANION.bot,
      },
    );
  };
  // RCP-0055: geteilte Teambasis mit Codes (eigenes Modul); Dresh nur mit frischer Beziehung abrufbar wie seine Marker
  const depot = createFakeDepot({
    now,
    bot: FAKE_COMPANION.bot,
    botName: FAKE_COMPANION.botName,
    relay: relay0,
    fresh: () => mapFresh,
    botMarker: (wipe) => {
      seedMap(wipe);
      return mapRows.find((r) => r.owner === FAKE_COMPANION.bot && r.wipe === wipe && r.kind === 'marker')?.id ?? null;
    },
  });
  const refuse = (code: string, text: string, more: { candidates?: CompanionCandidate[] } = {}) =>
    new CompanionError('refused', { status: 409, code, text, ...more });
  const player = (p: (typeof known)[number], group: string | null) => ({ id: p.id, name: p.name, group });
  const lastSeen = t0 - 3 * HOUR_MS;
  /** Sicht: wer fragt (SteamID; Token von Hand = Bot), für welchen Rust-Server, welche Besitzer sind sichtbar */
  type Scope = { self: string; relay: string; owners: Set<string>; origin: 'app' | 'cli'; serverName: string };
  const visible = (sc: Scope) => rows.filter((r) => r.relay === sc.relay && sc.owners.has(r.owner));
  const groupName = (sc: Scope, raw: string) => {
    const text = raw.trim().slice(0, 32) || 'Allgemein';
    return visible(sc).find((r) => r.group.toLowerCase() === text.toLowerCase())?.group ?? text;
  };
  const ownerLabel = (sc: Scope, owner: string) =>
    owner === sc.self ? 'self' : owner === FAKE_COMPANION.bot ? FAKE_COMPANION.botName : 'Teammitglied';
  const sinceOf = (p: (typeof known)[number]) =>
    p.online ? (p.minutes === null ? t0 - 5 * 60_000 : t0 - p.minutes * 60_000) : null;
  const list = (sc: Scope): CompanionList => {
    const at = now() - 20_000;
    const mine = visible(sc);
    const keys = [...new Set(mine.map((r) => r.group.toLowerCase()))];
    return {
      at,
      ageMs: 20_000,
      stale: false,
      reason: null,
      battlemetrics: { enabled: true, server: bmMap.get(sc.relay) ?? null },
      server: sc.serverName,
      groups: keys.map((key) => {
        const inGroup = mine.filter((r) => r.group.toLowerCase() === key);
        const members = [...new Set(inGroup.map((r) => r.id))].map((id): CompanionMember => {
          const p = known.find((k) => k.id === id)!;
          const entries = inGroup.filter((r) => r.id === id);
          const owners = [...new Set(entries.map((r) => ownerLabel(sc, r.owner)))].sort(
            (a, b) => Number(b === 'self') - Number(a === 'self'),
          );
          const since = sinceOf(p);
          return {
            id: p.id,
            name: p.name,
            online: p.online,
            since,
            sinceKnown: p.online && p.minutes !== null,
            lastSeen: p.online ? at : lastSeen,
            changedAt: p.online ? since : lastSeen,
            owner: owners[0]!,
            owners,
            origin: entries[0]!.origin,
            lastLogin: p.online ? since : lastSeen - 90 * 60_000,
            weekMs: p.online ? (p.minutes ?? 5) * 60_000 + 3 * HOUR_MS : 2 * HOUR_MS,
          };
        });
        return {
          key,
          name: inGroup[0]!.group,
          online: members.filter((m) => m.online).length,
          total: members.length,
          members,
        };
      }),
      entries: mine.length,
      truncated: false,
    };
  };
  /** Kandidaten zu einem Namen (Teiltreffer, wie die Suche des echten Servers) */
  const candidatesFor = (name: string): CompanionCandidate[] =>
    known
      .filter((k) => k.name.toLowerCase().includes(name.toLowerCase()))
      .slice(0, 20)
      .map((k) => ({ id: k.id, name: k.name, online: k.online }));
  const reachable = (address: string) => {
    requests++;
    if (mode === 'down' || address !== FAKE_COMPANION.address) throw new CompanionError('unreachable');
  };
  const refused = (status: number, code: string, text: string) => new CompanionError('refused', { status, code, text });
  const api = (address: string, token: string): CompanionApi & CompanionAccountApi => {
    const check = () => {
      reachable(address);
      const session = sessions.get(token);
      if (mode === 'rejected' || !token.startsWith('rc_probe') || session?.device.revoked) {
        throw new CompanionError('unauthorized', { status: 401 });
      }
      if (session) session.device.lastUsed = now();
    };
    /**
     * Sicht auf die Trackerliste (RCP-0053): Steam-Nutzer immer mit `relay` und gültiger eigener Meldung dafür (sonst
     * 403 `no_report`), Token von Hand ohne `relay` als Bot auf dem Probe-Server
     */
    const access = (relay: string | undefined): Scope => {
      check();
      const session = sessions.get(token);
      if (!session) {
        if (relay !== undefined && relay !== relay0) throw refused(403, 'no_report', 'keine gültige Team-Meldung');
        const all = new Set([FAKE_COMPANION.bot, FAKE_STEAM_ID, FAKE_COMPANION.other]);
        return { self: FAKE_COMPANION.bot, relay: relay0, owners: all, origin: 'cli', serverName: FAKE_SERVER };
      }
      if (relay === undefined) throw refused(400, 'bad_request', '„relay“ fehlt (Relay-ID des Rust-Servers)');
      const mine = teamReports.get(session.steamId)?.get(relay);
      if (!mine || !reportsValid) {
        throw refused(403, 'no_report', 'keine gültige Team-Meldung für diesen Rust-Server: die App meldet ihr Team');
      }
      const owners = new Set([session.steamId, ...teammates(session.steamId, relay).map((m) => m.steamId)]);
      return { self: session.steamId, relay, owners, origin: 'app', serverName: mine.name };
    };
    const notFound = () => new CompanionError('refused', { status: 404, code: 'not_found', text: 'nicht gefunden' });
    const user = () => {
      check();
      const session = sessions.get(token);
      if (!session) throw refused(403, 'no_user', 'Token von der Kommandozeile gehört keinem Steam-Account');
      return session;
    };
    /** Geteilte Karteneinträge (RCP-0054): Sicht wie die Trackerliste, Dresh nur mit frischer Beziehung änderbar */
    const mapApi = (): Required<
      Pick<CompanionAccountApi, 'mapItems' | 'createMapItem' | 'updateMapItem' | 'deleteMapItem'>
    > => {
      const scope = (relay: string, wipe: string) => {
        const { steamId } = user();
        const mine = teamReports.get(steamId)?.get(relay);
        if (!mine || !reportsValid) {
          throw refused(403, 'no_report', 'Keine gültige Team-Meldung für diesen Rust-Server');
        }
        if (relay === relay0) seedMap(wipe);
        const mates = teammates(steamId, relay).map((m) => m.steamId);
        return { steamId, relay, wipe, visible: new Set([steamId, ...mates]) };
      };
      type Scope = ReturnType<typeof scope>;
      const label = (sc: Scope, who: string) =>
        who === sc.steamId ? 'self' : who === FAKE_COMPANION.bot ? FAKE_COMPANION.botName : 'Teammitglied';
      const wire = (sc: Scope, r: MapRow): CompanionMapItem => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        note: r.note,
        color: r.color,
        icon: r.icon,
        x: r.x,
        y: r.y,
        x2: r.x2,
        y2: r.y2,
        radius: r.radius,
        owner: label(sc, r.owner),
        writable: r.owner === sc.steamId || mapFresh,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        updatedBy: r.updatedBy === sc.steamId || sc.visible.has(r.updatedBy) ? label(sc, r.updatedBy) : null,
      });
      const shown = (sc: Scope) =>
        mapRows.filter((r) => r.relay === sc.relay && r.wipe === sc.wipe && sc.visible.has(r.owner));
      const find = (sc: Scope, id: number, expected: number) => {
        const r = shown(sc).find((x) => x.id === id);
        if (!r) throw notFound();
        if (r.owner !== sc.steamId && !mapFresh) {
          throw refuse('stale_team', `Nur lesen: Der Eintrag gehört ${label(sc, r.owner)}`);
        }
        if (r.updatedAt !== expected) {
          throw new CompanionError('refused', {
            status: 409,
            code: 'changed',
            text: 'Der Eintrag wurde inzwischen geändert',
            item: wire(sc, r),
          });
        }
        return r;
      };
      return {
        async mapItems(relay, wipe, rev) {
          const sc = scope(relay, wipe);
          const items = shown(sc).map((r) => wire(sc, r));
          const next = createHash('sha256').update(JSON.stringify(items)).digest('base64url').slice(0, 22);
          if (rev === next) return { rev: next, unchanged: true };
          const own = shown(sc).filter((r) => r.owner === sc.steamId).length;
          return { rev: next, unchanged: false, items, own: { count: own, max: 200 } };
        },
        async createMapItem(relay, wipe, fields) {
          const sc = scope(relay, wipe);
          const t = now();
          const row: MapRow = {
            ...fields,
            id: nextMapId++,
            owner: sc.steamId,
            relay,
            wipe,
            createdAt: t,
            updatedAt: t,
            updatedBy: sc.steamId,
          };
          mapRows.push(row);
          return wire(sc, row);
        },
        async updateMapItem(relay, wipe, id, fields, updatedAt) {
          const sc = scope(relay, wipe);
          const r = find(sc, id, updatedAt);
          Object.assign(r, fields, { updatedAt: Math.max(now(), r.updatedAt + 1), updatedBy: sc.steamId });
          return wire(sc, r);
        },
        async deleteMapItem(relay, wipe, id, updatedAt) {
          const sc = scope(relay, wipe);
          const r = find(sc, id, updatedAt);
          mapRows.splice(mapRows.indexOf(r), 1);
        },
      };
    };
    /**
     * RCP-0057: Betreiber? Nach `probe('companion', 'operator'|'noOperator')`; Vereinfachung: der Schalter gilt auch für
     * das Token von Hand (am echten Server ist ein Token der Kommandozeile immer Betreiber), Steam-Sitzungen nur für den
     * Probe-Spieler
     */
    const setupUser = (): string | null => {
      check();
      const session = sessions.get(token);
      if (!operator || (session && session.steamId !== FAKE_STEAM_ID)) {
        throw refused(403, 'not_operator', 'Den Server richten nur Betreiber des Companion-Servers ein');
      }
      return session?.steamId ?? null;
    };
    const setupAccount = (id: number) => {
      const a = setupAccounts.find((x) => x.id === id);
      if (!a) throw refused(404, 'not_found', 'keine Kopplung mit dieser Kennung');
      return a;
    };
    return {
      async setup() {
        setupUser();
        return setupWire();
      },
      async setupLink(code, allowOther) {
        const self = setupUser();
        setupLog.links += 1;
        if (code !== FAKE_CODE) setupLog.allCodes = false;
        if (code.includes(FAKE_RUSTPLUS_TOKEN)) setupLog.sawToken = true;
        if (code !== FAKE_CODE) throw refused(400, 'code_invalid', 'Die Anmeldung bei Facepunch war ungültig');
        await new Promise((r) => setTimeout(r, 50));
        // die gestellte Anmeldung meldet immer den Probe-Spieler an
        const steamId = FAKE_STEAM_ID;
        if (self !== null && self !== steamId && !allowOther) {
          throw refused(403, 'other_account', 'Im Fenster war ein anderer Steam-Account angemeldet als deiner');
        }
        const known = setupAccounts.find((a) => a.steamId === steamId);
        const row: SetupRow = known ?? {
          id: nextSetupId++,
          steamId,
          steamName: 'Probe-Spieler',
          status: 'active',
          expiresAt: 0,
          linkedAt: now(),
          via: 'app',
          servers: [1],
        };
        row.status = 'active';
        row.expiresAt = now() + 14 * DAY_MS;
        if (!known) setupAccounts.push(row);
        return { renewed: !!known, account: { ...row, main: row.id === setupMain } };
      },
      async setupUnlink(id) {
        setupUser();
        setupAccounts.splice(setupAccounts.indexOf(setupAccount(id)), 1);
        if (setupMain === id) setupMain = setupAccounts[0]?.id ?? 0;
        return { unregistered: true };
      },
      async setupMain(id) {
        setupUser();
        const a = setupAccount(id);
        if (a.status !== 'active' || !a.servers.includes(setupActive)) {
          throw refused(409, 'no_player', 'Der Account hat keine gültige Kopplung für den aktiven Server');
        }
        setupMain = id;
        return { ...a, main: true };
      },
      async setupServer(id) {
        setupUser();
        const srv = setupServers.find((x) => x.id === id);
        if (!srv) throw refused(404, 'not_found', 'kein Server mit dieser Kennung');
        setupActive = id;
        return { id: srv.id, name: srv.name };
      },
      async setupPiscord(enabled, code) {
        setupUser();
        if (piscordOld) throw refused(404, 'not_found', 'unbekannter Pfad');
        if (!piscordAvailable) throw refused(409, 'piscord_unavailable', 'Keine Piscord-Adresse auf dem Host');
        if (code !== undefined) {
          setupLog.botCodes += 1;
          await new Promise((r) => setTimeout(r, 50));
          if (code !== FAKE_COMPANION.botCode) {
            throw refused(400, 'bot_code_invalid', 'Piscord hat den Bot-Code abgelehnt');
          }
          piscord.identity = true;
        }
        piscord.enabled = enabled;
        if (enabled) piscord.connectedAt = now();
        return { result: code !== undefined ? 'redeemed' : enabled ? 'enabled' : 'disabled', link: piscordLink() };
      },
      async setupAuto(enabled) {
        setupUser();
        if (piscordOld) throw refused(404, 'not_found', 'unbekannter Pfad');
        auto.enabled = enabled;
        return { enabled, hint: enabled ? auto.hint : null, last: auto.last };
      },
      async me() {
        const { steamId, device } = user();
        const reports = [...(teamReports.get(steamId)?.entries() ?? [])];
        return {
          operator: operator && steamId === FAKE_STEAM_ID,
          steamId,
          device: { id: device.id, name: device.name },
          devices: (users.get(steamId)?.devices ?? [])
            .filter((d) => !d.revoked)
            .map((d) => ({
              id: d.id,
              name: d.name,
              createdAt: d.createdAt,
              lastUsed: d.lastUsed,
              current: d === device,
            })),
          teams: reports.map(([relay, r]) => ({
            server: r.name,
            reportedAt: r.at,
            ageMs: Math.max(0, now() - r.at),
            valid: true,
            members: r.members.size,
            teammates: teammates(steamId, relay).length,
          })),
          tracker: { allowed: steamId === FAKE_COMPANION.bot || teammates(steamId, FAKE_COMPANION.relay).length > 0 },
        };
      },
      async revokeDevice(id) {
        const { steamId } = user();
        const d = users.get(steamId)?.devices.find((x) => x.id === id && !x.revoked);
        if (!d) throw refused(404, 'not_found', 'kein eigenes, aktives Gerät mit dieser Nummer');
        d.revoked = true;
        return { id: d.id, name: d.name };
      },
      async reportTeam(body) {
        const { steamId } = user();
        sent.push(JSON.parse(JSON.stringify(body)) as CompanionTeamReport);
        if (!body.members.some((m) => m.steamId === steamId)) {
          throw refused(
            422,
            'wrong_account',
            'Deine SteamID steht nicht in der Meldung: in der App ist ein anderer Steam-Account gekoppelt als angemeldet',
          );
        }
        const relays = teamReports.get(steamId) ?? new Map();
        relays.set(body.server.relay, {
          at: now(),
          name: body.server.name,
          members: new Set(body.members.map((m) => m.steamId)),
          leader: body.leader ?? '0',
        });
        teamReports.set(steamId, relays);
        return teamView(steamId, body.server.relay);
      },
      async team(relay) {
        const { steamId } = user();
        return teamView(steamId, relay);
      },
      // RCP-0054: eigene Einträge und die von Dresh, solange beide sich melden (wie die Trackerliste)
      ...mapApi(),
      // RCP-0055: dieselbe Sicht wie bei den Markern
      ...depot.api(
        (relay) => {
          const { steamId } = user();
          const mine = teamReports.get(steamId)?.get(relay);
          if (!mine || !reportsValid)
            throw refused(403, 'no_report', 'Keine gültige Team-Meldung für diesen Rust-Server');
          return { steamId, visible: new Set([steamId, ...teammates(steamId, relay).map((m) => m.steamId)]) };
        },
        () => user().steamId,
      ),
      async info() {
        check();
        return {
          version: FAKE_COMPANION.version,
          api: 1,
          device: sessions.get(token)?.device.name ?? FAKE_COMPANION.device,
          piscord: true,
          server: FAKE_SERVER,
          battlemetrics: { enabled: true, server: FAKE_COMPANION.bm },
          missing: [],
        };
      },
      async tracker(relay) {
        return list(access(relay));
      },
      async history(id, _from, relay) {
        const sc = access(relay);
        const p = known.find((k) => k.id === id);
        if (!p || !visible(sc).some((r) => r.id === id)) throw notFound();
        return {
          id,
          name: p.name,
          from: now() - 90 * DAY_MS,
          keepDays: 90,
          gapMs: 300_000,
          battlemetrics: bmMap.get(sc.relay) ?? null,
          reason: null,
          sections: fakeObserved(now()),
          truncated: false,
        };
      },
      async track(ref, group, relay) {
        const sc = access(relay);
        const wanted = ref.trim().toLowerCase();
        let p = /^\d+$/.test(wanted)
          ? known.find((k) => k.id === wanted)
          : known.find((k) => k.name.toLowerCase() === wanted);
        if (!p && !/^\d+$/.test(wanted)) {
          const found = candidatesFor(wanted);
          const online = found.filter((c) => c.online);
          if (online.length > 1) {
            throw refuse('ambiguous', `mehrdeutig: ${online.length} Spieler online`, { candidates: online });
          }
          if (online.length === 1) p = known.find((k) => k.id === online[0]!.id);
          else if (found.length > 0) {
            throw refuse('ambiguous', `${found.length} Kandidat(en) gefunden, bitte wählen`, { candidates: found });
          }
        }
        if (!p) throw notFound();
        const name = groupName(sc, group);
        if (visible(sc).some((r) => r.id === p.id && r.group === name)) {
          return { result: 'already', text: `schon getrackt: ${p.name} (${name})`, player: player(p, name) };
        }
        rows.push({ id: p.id, group: name, owner: sc.self, relay: sc.relay, origin: sc.origin });
        return { result: 'tracked', text: `getrackt: ${p.name} (Gruppe ${name})`, player: player(p, name) };
      },
      async untrack(id, relay) {
        const sc = access(relay);
        const p = known.find((k) => k.id === id);
        const mine = visible(sc).filter((r) => r.id === id);
        if (!p || mine.length === 0) throw notFound();
        for (const r of mine) rows.splice(rows.indexOf(r), 1);
        return { result: 'untracked', text: `nicht mehr getrackt: ${p.name}`, player: player(p, null) };
      },
      async regroup(id, group, relay) {
        const sc = access(relay);
        const p = known.find((k) => k.id === id);
        const mine = visible(sc).filter((r) => r.id === id);
        if (!p || mine.length === 0) throw notFound();
        const name = groupName(sc, group);
        const first = mine[0]!;
        for (const r of mine.slice(1)) rows.splice(rows.indexOf(r), 1);
        first.group = name;
        return { result: 'regrouped', text: `Gruppe von ${p.name}: ${name}`, player: player(p, name) };
      },
      async renameGroup(key, name, relay) {
        const sc = access(relay);
        const mine = visible(sc).filter((r) => r.group.toLowerCase() === key);
        if (mine.length === 0)
          throw new CompanionError('refused', { status: 404, code: 'not_found', text: 'Gruppe nicht gefunden' });
        const target = groupName(sc, name);
        const old = mine[0]!.group;
        for (const r of mine) r.group = target;
        const players = new Set(
          visible(sc)
            .filter((r) => r.group === target)
            .map((r) => r.id),
        ).size;
        return {
          result: 'renamed',
          text: `Gruppe ${old} heißt jetzt ${target}`,
          group: { key: target.toLowerCase(), name: target, players },
        };
      },
      async removeGroup(key, relay) {
        const sc = access(relay);
        const mine = visible(sc).filter((r) => r.group.toLowerCase() === key);
        if (mine.length === 0)
          throw new CompanionError('refused', { status: 404, code: 'not_found', text: 'Gruppe nicht gefunden' });
        const old = mine[0]!.group;
        const players = new Set(mine.map((r) => r.id)).size;
        for (const r of mine) rows.splice(rows.indexOf(r), 1);
        return {
          result: 'removed',
          text: `Gruppe ${old} entfernt (${players} Spieler)`,
          group: { key, name: old, players },
        };
      },
      async resolve(input, relay) {
        access(relay);
        if (!steamKey) throw refuse('no_steam_key', 'Am Server ist kein Steam-Web-API-Schlüssel hinterlegt');
        const text = input.trim().replace(/^(?:https?:\/\/)?(?:www\.)?/i, '');
        const vanity = /^steamcommunity\.com\/id\/([^/]+)\/?$/i.exec(text)?.[1];
        const id =
          vanity !== undefined
            ? vanity === FAKE_STEAM_VANITY
              ? FAKE_STEAM.one
              : undefined
            : /^(?:steamcommunity\.com\/profiles\/)?(7656\d{13})\/?$/.exec(text)?.[1];
        if (vanity === undefined && id === undefined)
          throw refused(400, 'bad_request', 'Eingabe: SteamID64 oder Steam-Adresse');
        const name = id ? FAKE_STEAM_NAMES[id] : undefined;
        if (!name)
          throw new CompanionError('refused', { status: 404, code: 'not_found', text: 'Steam-Profil nicht gefunden' });
        const found = candidatesFor(name);
        return {
          name,
          candidates: found,
          text: found.length ? `${found.length} Kandidat(en) gefunden` : 'nicht gefunden',
        };
      },
      async players(relay) {
        const sc = access(relay);
        const at = now() - 20_000;
        const groups = new Map<string, string[]>();
        for (const r of visible(sc)) groups.set(r.id, [...new Set([...(groups.get(r.id) ?? []), r.group])]);
        const server = bmMap.get(sc.relay) ?? null;
        const online = server
          ? known
              .filter((k) => k.online)
              .map((k) => ({
                id: k.id,
                name: k.name,
                since: sinceOf(k),
                sinceKnown: k.minutes !== null,
                groups: groups.get(k.id) ?? [],
              }))
              .sort((a, b) => (a.since ?? 0) - (b.since ?? 0))
          : [];
        return {
          server,
          at: server ? at : null,
          ageMs: server ? 20_000 : null,
          stale: false,
          reason: server ? null : 'kein Server zugeordnet',
          players: online,
          total: online.length,
          truncated: false,
        };
      },
      async bm(relay) {
        const sc = access(relay);
        const server = bmMap.get(sc.relay) ?? null;
        return { server, observed: server !== null && rows.some((r) => r.relay === sc.relay) };
      },
      async bmSearch(relay, query) {
        access(relay);
        return FAKE_BM_SERVERS.filter((x) => x.name.toLowerCase().includes(query.toLowerCase()));
      },
      async setBm(relay, ref) {
        const sc = access(relay);
        const id = /(\d{1,12})\s*$/.exec(ref)?.[1];
        const server = FAKE_BM_SERVERS.find((x) => x.id === id);
        if (!server)
          throw new CompanionError('refused', {
            status: 404,
            code: 'not_found',
            text: 'Battlemetrics kennt diesen Server nicht',
          });
        bmMap.set(sc.relay, { id: server.id, name: server.name });
        return { id: server.id, name: server.name };
      },
    };
  };
  return {
    api,
    login: {
      public: (address) => ({
        async auth() {
          reachable(address);
          return { steam: steamLogin };
        },
        async exchange(input) {
          const { state, verifier, device } = input;
          if (Object.keys(input).some((k) => !['state', 'verifier', 'device'].includes(k))) extraFields += 1;
          reachable(address);
          if (!steamLogin) throw new CompanionError('unauthorized', { status: 401 });
          const flow = flows.get(state);
          const failed = refused(403, 'login_failed', 'Anmeldung ungültig oder abgelaufen; bitte neu anmelden');
          if (!flow) throw failed;
          if (createHash('sha256').update(verifier, 'utf8').digest('base64url') !== flow.challenge) {
            flows.delete(state);
            throw failed;
          }
          if (!users.has(flow.steamId)) {
            flows.delete(state);
            // RCP-0060: ein älterer Server verlangt noch einen Beitrittscode (die App hat kein Feld mehr)
            if (oldServer) {
              throw refused(403, 'join_code', 'Beitrittscode nötig (nur bei der ersten Anmeldung)');
            }
            // RCP-0060: Zulassung über das Team; sonst „Kein Zugang“
            if (!teamAccess) {
              throw refused(
                403,
                'no_access',
                'Kein Zugang: Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team einladen und melde dich dann erneut an',
              );
            }
            // zugelassen; ein zweites Gerät („Laptop“) gibt es schon, damit „Widerrufen“ etwas zu tun hat
            users.set(flow.steamId, {
              devices: [
                { id: 1, name: 'Laptop', createdAt: now() - 3 * DAY_MS, lastUsed: now() - DAY_MS, revoked: false },
              ],
            });
          }
          flows.delete(state);
          const d: Device = {
            id: nextDevice++,
            name: device.slice(0, 32),
            createdAt: now(),
            lastUsed: null,
            revoked: false,
          };
          users.get(flow.steamId)!.devices.push(d);
          const token = `rc_probe-steam-${d.id}-${randomBytes(12).toString('hex')}`;
          sessions.set(token, { steamId: flow.steamId, device: d });
          return { token, steamId: flow.steamId, device: d.name };
        },
      }),
      account: api,
      async window(address, startUrl) {
        // statt Steam: die „Anmeldung“ gelingt sofort für den gewählten Account (`probe('companion', 'self'|'other')`)
        if (address !== FAKE_COMPANION.address) return null;
        const challenge = new URL(startUrl).searchParams.get('challenge') ?? '';
        const state = randomBytes(32).toString('base64url');
        flows.set(state, { challenge, steamId: loginAs });
        await new Promise((r) => setTimeout(r, 50));
        return state;
      },
    },
    mode(next) {
      if (!(FAKE_COMPANION_MODES as readonly string[]).includes(next)) return false;
      if (next === 'ok' || next === 'down' || next === 'rejected') mode = next;
      if (next === 'steam' || next === 'noSteam') steamLogin = next === 'steam';
      if (next === 'self' || next === 'other') loginAs = next === 'self' ? FAKE_STEAM_ID : FAKE_COMPANION.other;
      if (next === 'kicked' || next === 'team') kicked = next === 'kicked';
      if (next === 'expired' || next === 'valid') reportsValid = next === 'valid';
      if (next === 'noSteamKey' || next === 'steamKey') steamKey = next === 'steamKey';
      if (next === 'mapStale' || next === 'mapFresh') mapFresh = next === 'mapFresh';
      if (next === 'operator' || next === 'noOperator') operator = next === 'operator';
      if (next === 'piscordUnavailable' || next === 'piscordAvailable') piscordAvailable = next === 'piscordAvailable';
      if (next === 'piscordOld' || next === 'piscordNew') piscordOld = next === 'piscordOld';
      if (next === 'piscordNoIdentity') piscord.identity = false;
      if (next === 'autoHint') auto.hint = { code: 'not_linked', server: 'Probe-Server 3 | Modded', at: now() };
      if (next === 'noAccess' || next === 'access') teamAccess = next === 'access';
      if (next === 'oldServer' || next === 'newServer') oldServer = next === 'oldServer';
      if (next === 'setupEmpty') setupAccounts.splice(0);
      return true;
    },
    setupLinks: () => ({ ...setupLog, extraFields }),
    requests: () => requests,
    reports: () => sent.map((r) => JSON.parse(JSON.stringify(r)) as CompanionTeamReport),
  };
}
