// Spike state in data/state.json (gitignored, mode 0600). Holds secrets: Rust+ token, FCM credentials, player tokens.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerPairing {
  relayId: string; // "id" from the pairing push, used for the relay socket
  name: string;
  playerId: string; // SteamID64
  playerToken: string;
  raw: unknown;
}

export interface EntityPairing {
  relayId: string;
  entityId: string;
  entityType: string;
  entityName: string;
  raw: unknown;
}

export interface State {
  auth?: { steamId: string; token: string; expiresAt: number | null; receivedAt: string };
  fcm?: { androidId: string; securityToken: string; fcmToken: string; expoPushToken: string; registeredAt?: string };
  persistentIds?: string[];
  servers?: Record<string, ServerPairing>;
  entities?: Record<string, EntityPairing>;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = join(root, 'data');
const file = join(dataDir, 'state.json');

export function load(): State {
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8')) as State;
}

export function save(state: State): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export const protoPath = join(root, 'rustplus.proto');

/** Payload of the Rust+ auth token: base64(json).signature */
export function parseAuthToken(token: string): { steamId: string | null; expiresAt: number | null } {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64').toString('utf8')) as Record<string, unknown>;
    return {
      steamId: payload.steamId != null ? String(payload.steamId) : null,
      expiresAt: typeof payload.exp === 'number' ? payload.exp : Number(payload.exp) || null,
    };
  } catch {
    return { steamId: null, expiresAt: null };
  }
}

export function mask(secret: string | undefined): string {
  if (!secret) return '–';
  return secret.length <= 8 ? '***' : `${secret.slice(0, 4)}…${secret.slice(-4)} (${secret.length} Zeichen)`;
}
