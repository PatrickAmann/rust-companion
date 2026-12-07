import protobuf from 'protobufjs';
import { describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { decodeMessage, encodeRequest, FacepunchRelay } from './relay.js';

describe('Relay-Protokoll', () => {
  it('kodiert einen AppRequest mit seq, playerId, playerToken und getInfo', () => {
    const bytes = encodeRequest({ seq: 3, playerId: '76561198000000001', playerToken: -12345, getInfo: {} });
    const reader = new protobuf.Reader(bytes);
    const fields: Record<number, unknown> = {};
    while (reader.pos < reader.len) {
      const tag = reader.uint32();
      const field = tag >>> 3;
      if (field === 1) fields[field] = reader.uint32();
      else if (field === 2) fields[field] = reader.uint64().toString();
      else if (field === 3) fields[field] = reader.int32();
      else if (field === 8) fields[field] = reader.bytes().length;
      else throw new Error(`unerwartetes Feld ${field}`);
    }
    expect(fields).toEqual({ 1: 3, 2: '76561198000000001', 3: -12345, 8: 0 });
  });

  it('dekodiert eine AppInfo-Antwort ohne queuedPlayers', () => {
    const message = {
      response: { seq: 3, info: { name: 'Test', players: 12, maxPlayers: 100 } },
    };
    const bytes = encodeResponse(message);
    const decoded = decodeMessage(bytes);
    expect(decoded.response).toMatchObject({ seq: 3, info: { name: 'Test', players: 12, maxPlayers: 100 } });
    expect(decoded.broadcast).toBeUndefined();
  });
});

/** Baut den AppMessage von Hand (Felder wie in proto/rustplus.proto), unabhängig von `relay.ts`. */
function encodeResponse(m: { response: { seq: number; info: { name: string; players: number; maxPlayers: number } } }) {
  const info = new protobuf.Writer().uint32(10).string(m.response.info.name);
  info.uint32(56).uint32(m.response.info.players).uint32(64).uint32(m.response.info.maxPlayers);
  const response = new protobuf.Writer().uint32(8).uint32(m.response.seq).uint32(50).bytes(info.finish());
  return new protobuf.Writer().uint32(10).bytes(response.finish()).finish();
}

describe('Relay-Keepalive', () => {
  const opts = { serverId: 's', token: 't', playerId: '1', playerToken: '2' };
  async function serve(autoPong: boolean) {
    const wss = new WebSocketServer({ port: 0, autoPong });
    await new Promise((r) => wss.once('listening', r));
    return { wss, baseUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}` };
  }
  const events = (log: string[]) => ({
    status: (s: string, reason?: string) => log.push(reason ? `${s}:${reason}` : s),
    broadcast: () => {},
  });

  it('schließt mit "keine Antwort", wenn das Pong ausbleibt', async () => {
    const { wss, baseUrl } = await serve(false);
    const log: string[] = [];
    new FacepunchRelay({ baseUrl, pingMs: 20, pongMs: 20 }).connect(opts, events(log));
    await vi.waitFor(() => expect(log).toContain('closed:keine Antwort'), { timeout: 2000 });
    wss.close();
  });

  it('bleibt offen, solange Pongs kommen, und close() beendet alle Timer ohne Statusmeldung', async () => {
    const { wss, baseUrl } = await serve(true);
    const log: string[] = [];
    const conn = new FacepunchRelay({ baseUrl, pingMs: 20, pongMs: 20 }).connect(opts, events(log));
    await vi.waitFor(() => expect(log).toContain('connected'));
    await new Promise((r) => setTimeout(r, 120));
    expect(log).toEqual(['connecting', 'connected']);
    conn.close();
    await new Promise((r) => setTimeout(r, 120));
    expect(log).toEqual(['connecting', 'connected']);
    wss.close();
  });
});
