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
  const push: RustPlusPush = {
    register: async () => ({ probe: true }),
    unregister: async () => {},
    async listen(_creds, _opts, onPush) {
      // wie ein Pairing im Spiel kurz nach der Kopplung: ein Server und ein Gerät
      const timer = setTimeout(() => {
        onPush(pairing('probe-push-1', { type: 'server', playerId: FAKE_STEAM_ID, playerToken: '12345' }));
        onPush(pairing('probe-push-2', { type: 'entity', entityId: '4711', entityType: 1, entityName: 'Licht Base' }));
      }, opts.pushDelayMs ?? 600);
      return { stop: async () => clearTimeout(timer) };
    },
  };

  const relay: RustPlusRelay = {
    connect(_opts, events) {
      let closed = false;
      const timer = setTimeout(() => events.status('connected'), 50);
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
          if ('getTeamInfo' in body) {
            return {
              teamInfo: {
                leaderSteamId: '76561190000000002',
                members: [
                  { steamId: FAKE_STEAM_ID, name: 'Probe-Spieler', x: 1800, y: 2300, isOnline: true, isAlive: true },
                  {
                    steamId: '76561190000000002',
                    name: 'Dresh <b>Fumble</b>',
                    x: 2100,
                    y: 2200,
                    isOnline: true,
                    isAlive: false,
                  },
                  { steamId: '76561190000000003', name: 'Kalle', x: 0, y: 0, isOnline: false, isAlive: false },
                ],
              },
            };
          }
          return {};
        },
        close() {
          closed = true;
          clearTimeout(timer);
        },
      };
    },
  };

  return { auth, push, relay, returnUrl: `${base}/return`, stop: () => server.close() };
}
