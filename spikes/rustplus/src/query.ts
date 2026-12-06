// Step 4: connect through the Facepunch relay and query the paired server.
//   pnpm query [--server <relayId>] [--say "Text"] [--listen 60]
import protobuf from 'protobufjs';
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';
import { load, protoPath } from './store.js';

const state = load();
if (!state.auth) throw new Error('Erst pnpm auth ausführen.');
const servers = Object.values(state.servers ?? {});
if (servers.length === 0) throw new Error('Kein Server gekoppelt: pnpm listen laufen lassen und im Spiel koppeln.');

const opt = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const server = servers.find((s) => s.relayId === opt('--server')) ?? servers[servers.length - 1]!;
const say = opt('--say');
const listenSeconds = Number(opt('--listen') ?? 20);

// Facepunch no longer sends every proto2 `required` field (e.g. AppInfo.queuedPlayers) → parse all as optional.
const root = protobuf.parse(readFileSync(protoPath, 'utf8').replace(/\brequired\b/g, 'optional')).root;
const AppRequest = root.lookupType('rustplus.AppRequest');
const AppMessage = root.lookupType('rustplus.AppMessage');

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const url = `wss://companion-rust.facepunch.com/socket/${server.relayId}?v=${Date.now()}`;
console.log(`Verbinde mit ${server.name} über das Relay …`);
const ws = new WebSocket(url, ['rustplus.auth.v1', b64url(state.auth.token)], { origin: 'https://app.playrust.com' });

let seq = 0;
const pending = new Map<number, (msg: any) => void>();

function request(body: Record<string, unknown>): Promise<any> {
  seq += 1;
  const payload = AppRequest.fromObject({ seq, playerId: server.playerId, playerToken: Number(server.playerToken), ...body });
  const mySeq = seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout für ${Object.keys(body).join(',')}`)), 10_000);
    pending.set(mySeq, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    ws.send(AppRequest.encode(payload).finish());
  });
}

ws.on('message', (data, isBinary) => {
  if (!isBinary) {
    console.log(`(Text vom Relay: ${data.toString().slice(0, 200)})`);
    return;
  }
  const msg = AppMessage.toObject(AppMessage.decode(data as Buffer), { longs: String, enums: String, defaults: false }) as any;
  if (msg.response?.seq && pending.has(msg.response.seq)) {
    pending.get(msg.response.seq)!(msg.response);
    pending.delete(msg.response.seq);
  } else if (msg.broadcast) {
    console.log(`[Broadcast] ${JSON.stringify(msg.broadcast).slice(0, 400)}`);
  }
});
ws.on('close', (code, reason) => console.log(`Relay geschlossen: ${code} ${reason.toString()}`));
ws.on('unexpected-response', (_req, res) => {
  console.log(`Relay lehnt ab: HTTP ${res.statusCode}`);
  process.exit(1);
});
await new Promise<void>((resolve, reject) => {
  ws.once('open', () => resolve());
  ws.once('error', reject);
});
console.log('Verbunden.\n');

const show = (label: string, res: any) => {
  if (res.error) console.log(`${label}: FEHLER ${res.error.error}`);
  else console.log(`${label}: ${JSON.stringify(res, (k, v) => (k === 'seq' ? undefined : v)).slice(0, 1500)}\n`);
};

show('getInfo', await request({ getInfo: {} }));
show('getTime', await request({ getTime: {} }));
show('getTeamInfo', await request({ getTeamInfo: {} }));
const markers = await request({ getMapMarkers: {} });
const list = markers.mapMarkers?.markers ?? [];
const byType = list.reduce((acc: Record<string, number>, m: any) => ((acc[m.type] = (acc[m.type] ?? 0) + 1), acc), {});
console.log(`getMapMarkers: ${list.length} Marker ${JSON.stringify(byType)}\n`);

for (const e of Object.values(state.entities ?? {}).filter((x) => x.relayId === server.relayId)) {
  show(`getEntityInfo ${e.entityName} #${e.entityId}`, await request({ entityId: Number(e.entityId), getEntityInfo: {} }));
}

if (say) show('sendTeamMessage', await request({ sendTeamMessage: { message: say } }));

console.log(`Lausche ${listenSeconds} s auf Broadcasts (Teamchat, Teamänderungen, Geräte) …`);
setTimeout(() => {
  ws.close();
  process.exit(0);
}, listenSeconds * 1000);
