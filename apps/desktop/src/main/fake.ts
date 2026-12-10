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

export const FAKE_CODE = 'probe-code-0123456789-abcdef';
export const FAKE_STEAM_ID = '76561190000000001';
export const FAKE_SERVER = 'Probe-Server | Solo/Duo | Monthly';
const DAY_MS = 24 * 3_600_000;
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
    /** Nachricht im Teamchat (Broadcast `teamMessage`) */
    chat(text: string): boolean;
    /** Von der App in den Teamchat gesendete Texte */
    sent(): string[];
  };
  stop(): void;
}

export async function createFakePorts(opts: { now?: () => number; pushDelayMs?: number } = {}): Promise<FakePorts> {
  const now = opts.now ?? Date.now;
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
  const teamInfo = () => ({
    leaderSteamId: '76561190000000002',
    members: [
      { steamId: FAKE_STEAM_ID, name: 'Probe-Spieler', x: 1800, y: 2300, isOnline: true, isAlive: true },
      { steamId: '76561190000000002', name: 'Dresh <b>Fumble</b>', x: 2100, y: 2200, isOnline: true, isAlive: false },
      {
        steamId: '76561190000000003',
        name: 'Kalle',
        x: kalleOnline ? 900 : 0,
        y: kalleOnline ? 1200 : 0,
        isOnline: kalleOnline,
        isAlive: true,
      },
    ],
  });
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
                mapSize: 3750,
                seed: 1337,
                wipeTime: Math.floor((now() - 5 * DAY_MS) / 1000),
              },
            };
          }
          if ('getTime' in body) {
            return { time: { dayLengthMinutes: 60, timeScale: 1, sunrise: 7, sunset: 20, time: 14.37 } };
          }
          if ('getTeamInfo' in body) return { teamInfo: teamInfo() };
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
