import { describe, expect, it } from 'vitest';
import { codeFromInput, tokenExpiry, tokenSteamId } from './facepunch.js';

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
