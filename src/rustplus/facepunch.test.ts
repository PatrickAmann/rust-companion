import { describe, expect, it } from 'vitest';
import { codeFromInput, tokenExpiry } from './facepunch.js';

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
});
