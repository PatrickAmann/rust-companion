import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeFromInput, FacepunchAuth, tokenExpiry, tokenSteamId } from './facepunch.js';

describe('codeFromInput', () => {
  it('liest den Code aus dem Fragment', () => {
    expect(codeFromInput('https://app.playrust.com/assets/x.json#code=abc_DEF-123')).toBe('abc_DEF-123');
  });
  it('liest den Code aus der Query', () => {
    expect(codeFromInput(' https://app.playrust.com/x?code=abc123 ')).toBe('abc123');
  });
  it('nimmt sonst die Eingabe selbst', () => {
    expect(codeFromInput(' abc123 ')).toBe('abc123');
  });
});

describe('tokenExpiry', () => {
  it('liest exp (Sekunden) als ms', () => {
    const token = `${Buffer.from(JSON.stringify({ exp: 1_800_000_000 })).toString('base64')}.sig`;
    expect(tokenExpiry(token)).toBe(1_800_000_000_000);
  });
  it('liefert null bei unlesbarem Token', () => {
    expect(tokenExpiry('müll')).toBeNull();
    expect(tokenExpiry(`${Buffer.from('{}').toString('base64')}.sig`)).toBeNull();
  });
  it('liest exp auch als Zahlen-String', () => {
    expect(tokenExpiry(`${Buffer.from('{"exp":"1800000000"}').toString('base64')}.sig`)).toBe(1_800_000_000_000);
  });
});

describe('tokenSteamId', () => {
  const token = (json: string) => `${Buffer.from(json).toString('base64')}.sig`;
  it('liest die SteamID ohne Genauigkeitsverlust', () => {
    expect(tokenSteamId(token('{"steamId":76561198000000001}'))).toBe('76561198000000001');
    expect(tokenSteamId(token('{"steamId":"76561198000000001"}'))).toBe('76561198000000001');
  });
  it('liefert null ohne SteamID', () => {
    expect(tokenSteamId(token('{}'))).toBeNull();
  });
});

describe('FacepunchAuth.history', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubFetch = (body: unknown) =>
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 200 }));

  it('übernimmt gültige Einträge und überspringt Nicht-Objekte', async () => {
    stubFetch([
      null,
      'text',
      { notificationId: 'n1', date: '2026-12-07T10:00:00Z', title: 't', body: 'm', data: '{"type":"server","id":"x"}' },
      { notificationId: 'n2', data: 'kein json' },
    ]);
    const entries = await new FacepunchAuth().history('tok');
    expect(entries.map((e) => e.id)).toEqual(['n1', 'n2']);
    expect(entries[0]).toMatchObject({ at: Date.parse('2026-12-07T10:00:00Z'), message: 'm' });
    expect(entries[0]!.body).toEqual({ type: 'server', id: 'x' });
    expect(entries[1]!.body).toEqual({});
  });

  it('eine Antwort, die kein Array ist, ist UNAVAILABLE', async () => {
    stubFetch({ error: 'x' });
    await expect(new FacepunchAuth().history('tok')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
