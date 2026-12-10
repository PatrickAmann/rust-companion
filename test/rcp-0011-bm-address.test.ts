// RCP-0011-info: BattlemetricsApi.server() liefert ip/queryPort aus attributes.ip/attributes.portQuery (fetch ersetzt)
import { describe, expect, it, vi } from 'vitest';
import { BattlemetricsApi } from '../packages/core/src/battlemetrics/api.js';

const SID = '32425690';

function api(attributes: Record<string, unknown>) {
  const body = {
    data: { type: 'server', id: SID, attributes: { name: 'RustForNoobs', players: 1, maxPlayers: 200, ...attributes } },
    included: [],
  };
  const fetchImpl = vi.fn(
    async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  );
  return new BattlemetricsApi('TOKEN', fetchImpl as unknown as typeof fetch);
}

describe('RCP-0011-info BattlemetricsApi Adresse', () => {
  it('[Schnittstelle BmServer] ip und queryPort aus attributes.ip und attributes.portQuery', async () => {
    const { server } = await api({ ip: '168.100.161.54', port: 28019, portQuery: 28020 }).server(SID);
    expect(server.ip).toBe('168.100.161.54');
    expect(server.queryPort).toBe(28020);
  });

  it.each([0, 65536, -1, 99999])('[Schnittstelle BmServer] ungültiger Port %s: keine Adresse', async (port) => {
    const { server } = await api({ ip: '168.100.161.54', portQuery: port }).server(SID);
    expect(server.ip).toBeUndefined();
    expect(server.queryPort).toBeUndefined();
  });

  it('[Schnittstelle BmServer] fehlende IP: keine Adresse', async () => {
    const { server } = await api({ portQuery: 28020 }).server(SID);
    expect(server.ip).toBeUndefined();
    expect(server.queryPort).toBeUndefined();
  });

  it('[Schnittstelle BmServer] fehlender portQuery: keine Adresse', async () => {
    const { server } = await api({ ip: '168.100.161.54' }).server(SID);
    expect(server.ip).toBeUndefined();
    expect(server.queryPort).toBeUndefined();
  });
});
