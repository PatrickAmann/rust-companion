// Fetch the map image and monuments through the relay.
//   pnpm map  → data/map.jpg, data/map.json
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import protobuf from 'protobufjs';
import WebSocket from 'ws';
import { dataDir, load, protoPath } from './store.js';

const state = load();
const server = Object.values(state.servers ?? {}).at(-1);
if (!state.auth || !server) throw new Error('Erst auth, register und Pairing.');
const root = protobuf.parse(readFileSync(protoPath, 'utf8').replace(/\brequired\b/g, 'optional')).root;
const AppRequest = root.lookupType('rustplus.AppRequest');
const AppMessage = root.lookupType('rustplus.AppMessage');
const b64url = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ws = new WebSocket(`wss://companion-rust.facepunch.com/socket/${server.relayId}?v=${Date.now()}`, ['rustplus.auth.v1', b64url(state.auth.token)], {
  origin: 'https://app.playrust.com',
});
await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
const t0 = Date.now();
ws.send(AppRequest.encode(AppRequest.fromObject({ seq: 1, playerId: server.playerId, playerToken: Number(server.playerToken), getMap: {} })).finish());
ws.on('message', (data, bin) => {
  if (!bin) return;
  const msg = AppMessage.toObject(AppMessage.decode(data as Buffer), { longs: String, bytes: Buffer }) as any;
  if (msg.response?.seq !== 1) return;
  if (msg.response.error) throw new Error(msg.response.error.error);
  const map = msg.response.map;
  writeFileSync(join(dataDir, 'map.jpg'), map.jpgImage);
  const { jpgImage, ...meta } = map;
  writeFileSync(join(dataDir, 'map.json'), JSON.stringify(meta, null, 2));
  const kinds = [...new Set((map.monuments ?? []).map((m: any) => m.token))];
  console.log(`getMap in ${Date.now() - t0} ms: ${map.width}×${map.height} px, JPEG ${Math.round(jpgImage.length / 1024)} KB, Rand ${map.oceanMargin}, ${map.monuments?.length ?? 0} Monumente`);
  console.log(`Monument-Typen: ${kinds.slice(0, 30).join(', ')}`);
  ws.close();
  process.exit(0);
});
setTimeout(() => (console.log('Timeout'), process.exit(1)), 30_000);
