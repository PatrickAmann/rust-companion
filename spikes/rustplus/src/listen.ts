// Step 3: listen for Rust+ pushes (server/entity pairing, alarms, death, team login) and store pairings.
//   pnpm listen [--seconds 600]
import { createRequire } from 'node:module';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, load, save } from './store.js';

const require = createRequire(import.meta.url);
const PushReceiverClient = require('@liamcottle/push-receiver/src/client') as new (
  androidId: string,
  securityToken: string,
  persistentIds: string[],
) => {
  on(event: string, cb: (data: any) => void): void;
  connect(): Promise<void>;
  destroy(): void;
};

const state = load();
if (!state.fcm) throw new Error('Erst pnpm register ausführen.');

const secondsArg = process.argv.indexOf('--seconds');
const seconds = secondsArg > 0 ? Number(process.argv[secondsArg + 1]) : 900;

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const client = new PushReceiverClient(state.fcm.androidId, state.fcm.securityToken, state.persistentIds ?? []);

client.on('ON_DATA_RECEIVED', (data: { appData?: { key: string; value: string }[]; persistentId?: string }) => {
  const app = Object.fromEntries((data.appData ?? []).map((e) => [e.key, e.value]));
  appendFileSync(join(dataDir, 'pushes.jsonl'),JSON.stringify({ at: new Date().toISOString(), app }) + '\n', { mode: 0o600 });
  let body: Record<string, any> = {};
  try {
    body = app.body ? JSON.parse(app.body) : {};
  } catch {
    // keep empty
  }
  const kind = `${app.channelId ?? '?'}/${body.type ?? '?'}`;
  console.log(`\n[${new Date().toLocaleTimeString('de-DE')}] Push ${kind}: ${app.title ?? ''} – ${app.message ?? ''}`);
  console.log(`  Felder im body: ${Object.keys(body).join(', ') || '–'}`);

  const s = load();
  if (data.persistentId) s.persistentIds = [...(s.persistentIds ?? []), data.persistentId].slice(-200);
  if (app.channelId === 'pairing' && body.type === 'server') {
    const relayId = String(body.id ?? '');
    s.servers = s.servers ?? {};
    s.servers[relayId] = {
      relayId,
      name: String(body.name ?? app.title ?? ''),
      playerId: String(body.playerId ?? ''),
      playerToken: String(body.playerToken ?? ''),
      raw: { ...body, playerToken: '<gespeichert>' },
    };
    console.log(`  → Server gekoppelt: ${s.servers[relayId]!.name} (Relay-ID ${relayId}, ip/port im Push: ${body.ip ?? '–'}/${body.port ?? '–'})`);
  }
  if (app.channelId === 'pairing' && body.type === 'entity') {
    s.entities = s.entities ?? {};
    const key = `${body.id}:${body.entityId}`;
    s.entities[key] = {
      relayId: String(body.id ?? ''),
      entityId: String(body.entityId ?? ''),
      entityType: String(body.entityType ?? ''),
      entityName: String(body.entityName ?? ''),
      raw: { ...body, playerToken: '<gespeichert>' },
    };
    console.log(`  → Gerät gekoppelt: ${body.entityName} (${body.entityType}) #${body.entityId}`);
  }
  save(s);
});

client.on('connect', () => console.log(`Verbunden mit Google (MCS). Warte ${seconds} s auf Pushes … (Strg+C beendet)`));
client.on('disconnect', () => console.log('Verbindung zu Google getrennt'));
await client.connect();
setTimeout(() => {
  client.destroy();
  process.exit(0);
}, seconds * 1000);
