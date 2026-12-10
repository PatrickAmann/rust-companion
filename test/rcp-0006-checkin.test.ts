import { describe, expect, it } from 'vitest';
import { parseCheckinResponse } from '../packages/core/src/rustplus/fcm.js';

// Eigener Protobuf-Encoder für nachgebaute Antworten (keine echten Zugangsdaten).
const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
};
const tag = (num: number, wire: number): number[] => varint(num * 8 + wire);
const fVarint = (num: number, v: number): number[] => [...tag(num, 0), ...varint(v)];
const fFixed64 = (num: number, v: bigint): number[] => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return [...tag(num, 1), ...b];
};
const fFixed32 = (num: number, v: number): number[] => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return [...tag(num, 5), ...b];
};
const fBytes = (num: number, len: number, fill = 0x41): number[] => [
  ...tag(num, 2),
  ...varint(len),
  ...new Array<number>(len).fill(fill),
];
const buf = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

const ID = 4611686018427387905n;
const TOKEN = 1234567890123456789n;
const f7 = fFixed64(7, ID);
const f8 = fFixed64(8, TOKEN);
const expected = { androidId: ID.toString(), securityToken: TOKEN.toString() };

describe('RCP-0006 Check-in-Antwort lesen', () => {
  it('Kriterium 1/Reproduktion: Aufbau der echten Antwort (Felder 1,3,7,8,11 Länge 31,12 Länge 247)', () => {
    const body = buf(fVarint(1, 1), fVarint(3, 1234567), f7, f8, fBytes(11, 31), fBytes(12, 247));
    expect(parseCheckinResponse(body)).toEqual(expected);
  });

  it('Kriterium 1: Feld mit einbyteriger Länge vor 7/8', () => {
    expect(parseCheckinResponse(buf(fVarint(1, 1), fBytes(11, 31), f7, f8))).toEqual(expected);
  });

  it('Kriterium 1: Feld mit zweibyteriger Länge vor 7/8', () => {
    expect(parseCheckinResponse(buf(fBytes(12, 247), f7, f8))).toEqual(expected);
  });

  it('Kriterium 1: Feld mit Länge zwischen 7 und 8', () => {
    expect(parseCheckinResponse(buf(f7, fBytes(11, 31), f8))).toEqual(expected);
    expect(parseCheckinResponse(buf(f7, fBytes(12, 300), f8))).toEqual(expected);
  });

  it('Kriterium 1: Feld mit Länge nach 7/8', () => {
    expect(parseCheckinResponse(buf(f7, f8, fBytes(11, 31), fBytes(12, 247)))).toEqual(expected);
  });

  it('Kriterium 2: mehrere aufeinanderfolgende Felder mit Länge, Längen 0, 127, 128, 16384', () => {
    const body = buf(
      fBytes(11, 31),
      fBytes(12, 0),
      fBytes(13, 127),
      fBytes(14, 128),
      f7,
      fBytes(15, 16384),
      fBytes(16, 5),
      f8,
    );
    expect(parseCheckinResponse(body)).toEqual(expected);
  });

  it('Kriterium 2: fixed32 (Wiretyp 5) wird korrekt übersprungen (bestehendes Verhalten)', () => {
    expect(parseCheckinResponse(buf(fFixed32(9, 0xdeadbeef), f7, fBytes(11, 31), fFixed32(10, 1), f8))).toEqual(
      expected,
    );
  });

  it('Kriterium 1: Werte über 2^63 werden vorzeichenlos geliefert', () => {
    const big = 18446744073709551615n;
    const big2 = 9223372036854775808n;
    const r = parseCheckinResponse(buf(fBytes(11, 31), fFixed64(7, big), fBytes(12, 200), fFixed64(8, big2)));
    expect(r).toEqual({ androidId: '18446744073709551615', securityToken: '9223372036854775808' });
  });

  it('Fehler: abgeschnittene Antwort mitten im Feld mit Länge', () => {
    const full = buf(fBytes(12, 247), f7, f8);
    expect(() => parseCheckinResponse(full.slice(0, 100))).toThrow(Error);
  });

  it('Fehler: Feld mit Länge reicht über das Ende der Antwort hinaus', () => {
    expect(() => parseCheckinResponse(buf(f7, f8, fBytes(12, 247).slice(0, 50)))).toThrow(Error);
  });

  it('Fehler: abgeschnittenes fixed64', () => {
    expect(() => parseCheckinResponse(buf(f7, f8).slice(0, 14))).toThrow(Error);
  });

  it('Fehler: Feld 7 fehlt (trotz Feldern mit Länge)', () => {
    expect(() => parseCheckinResponse(buf(fBytes(11, 31), f8, fBytes(12, 247)))).toThrow(Error);
  });

  it('Fehler: Feld 8 fehlt (trotz Feldern mit Länge)', () => {
    expect(() => parseCheckinResponse(buf(fBytes(11, 31), f7, fBytes(12, 247)))).toThrow(Error);
  });
});
