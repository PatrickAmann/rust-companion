import { describe, expect, it } from 'vitest';
import {
  checkinRequestBody,
  generateFirebaseFid,
  installationRequest,
  parseCheckinResponse,
  parseInstallationResponse,
  parseRegisterResponse,
  registerFcm,
  registerRequest,
  type FirebaseConfig,
} from './fcm.js';

const cfg: FirebaseConfig = {
  apiKey: 'key',
  projectId: 'proj',
  gcmSenderId: '123',
  gmsAppId: '1:123:android:abc',
  androidPackageName: 'com.example',
  androidPackageCert: 'CERT',
};

describe('FCM-Registrierung (reine Teile)', () => {
  it('baut die Installationsanfrage', () => {
    const { url, init } = installationRequest(cfg, 'fid1');
    expect(url).toBe('https://firebaseinstallations.googleapis.com/v1/projects/proj/installations');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('key');
    expect(JSON.parse(init.body as string)).toEqual({
      fid: 'fid1',
      appId: '1:123:android:abc',
      authVersion: 'FIS_v2',
      sdkVersion: 'a:17.0.0',
    });
  });

  it('erzeugt eine Firebase-ID mit Kopf 0111 ohne Füllzeichen', () => {
    const fid = generateFirebaseFid();
    expect(fid).toHaveLength(23);
    expect(fid).not.toContain('=');
    expect(Buffer.from(fid, 'base64')[0]! >> 4).toBe(0b0111);
  });

  it('liest das AuthToken der Installation', () => {
    expect(parseInstallationResponse('{"authToken":{"token":"abc"}}')).toBe('abc');
    expect(() => parseInstallationResponse('{}')).toThrow();
    expect(() => parseInstallationResponse('kein json')).toThrow();
  });

  it('kodiert den Check-in wie protobufjs mit checkin.proto', () => {
    // Referenz: AndroidCheckinRequest aus checkin.proto, mit protobufjs kodiert
    expect(checkinRequestBody().toString('hex')).toBe('221560036a110802120b36332e302e333233342e3018017003b00100');
  });

  it('liest androidId und securityToken (fixed64) aus der Check-in-Antwort', () => {
    const id = Buffer.alloc(8);
    id.writeBigUInt64LE(5123456789012345678n);
    const token = Buffer.alloc(8);
    token.writeBigUInt64LE(18446744073709551615n);
    const body = Buffer.concat([
      Buffer.from([0x08, 0x01]), // stats_ok
      Buffer.from([0x39]),
      id,
      Buffer.from([0x41]),
      token,
    ]);
    expect(parseCheckinResponse(body)).toEqual({
      androidId: '5123456789012345678',
      securityToken: '18446744073709551615',
    });
    expect(() => parseCheckinResponse(Buffer.from([0x08, 0x01]))).toThrow();
    expect(() => parseCheckinResponse(Buffer.from([0x39, 1, 2]))).toThrow();
  });

  it('springt über Felder mit Längenangabe (Feld 11 kurz, Feld 12 zweibytig)', () => {
    const id = Buffer.alloc(8);
    id.writeBigUInt64LE(5123456789012345678n);
    const token = Buffer.alloc(8);
    token.writeBigUInt64LE(18446744073709551615n);
    const body = Buffer.concat([
      Buffer.from([0x08, 0x01, 0x18, 0x01, 0x39]),
      id,
      Buffer.from([0x41]),
      token,
      Buffer.from([0x5a, 31]), // Feld 11, Länge 31
      Buffer.alloc(31, 0x61),
      Buffer.from([0x62, 0xf7, 0x01]), // Feld 12, Länge 247
      Buffer.alloc(247, 0x62),
    ]);
    expect(parseCheckinResponse(body)).toEqual({
      androidId: '5123456789012345678',
      securityToken: '18446744073709551615',
    });
    expect(() => parseCheckinResponse(body.subarray(0, body.length - 1))).toThrow();
  });

  it('baut die Registrierung mit AidLogin und Formularfeldern', () => {
    const { url, init } = registerRequest(cfg, { androidId: '11', securityToken: '22' }, 'iat');
    expect(url).toBe('https://android.clients.google.com/c2dm/register3');
    expect((init.headers as Record<string, string>).Authorization).toBe('AidLogin 11:22');
    const form = new URLSearchParams(init.body as string);
    expect(form.get('device')).toBe('11');
    expect(form.get('sender')).toBe('123');
    expect(form.get('X-Goog-Firebase-Installations-Auth')).toBe('iat');
  });

  it('liest den FCM-Token oder meldet Fehler', () => {
    expect(parseRegisterResponse('token=abc:def')).toBe('abc:def');
    expect(parseRegisterResponse('Error=PHONE_REGISTRATION_ERROR')).toBeNull();
    expect(parseRegisterResponse('')).toBeNull();
  });

  it('bricht mit abgebrochenem Signal ohne Netz ab', async () => {
    const signal = AbortSignal.abort();
    await expect(registerFcm(cfg, signal)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
