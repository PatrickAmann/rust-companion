// FCM-Registrierung als Rust+-Android-App in drei Schritten (Firebase-Installation, GCM-Check-in, c2dm/register3).
// Protokoll nach @liamcottle/push-receiver (src/android/fcm.js, src/gcm), aber ohne dessen endlose Wiederholung:
// jede Anfrage bricht mit dem übergebenen Signal ab, danach läuft nichts weiter.
import { randomBytes } from 'node:crypto';
import { RustPlusError } from './ports.js';

export interface FirebaseConfig {
  apiKey: string;
  projectId: string;
  gcmSenderId: string;
  gmsAppId: string;
  androidPackageName: string;
  androidPackageCert: string;
}

export interface FcmRegistration {
  gcm: { androidId: string; securityToken: string };
  fcm: { token: string };
}

const CHECKIN_URL = 'https://android.clients.google.com/checkin';
const REGISTER_URL = 'https://android.clients.google.com/c2dm/register3';
const REGISTER_RETRIES = 5;
const REGISTER_RETRY_DELAY_MS = 1000;
const FIREBASE_CLIENT =
  'android-min-sdk/23 fire-core/20.0.0 device-name/a21snnxx device-brand/samsung device-model/a21s android-installer/com.android.vending fire-android/30 fire-installations/17.0.0 fire-fcm/22.0.0 android-platform/ kotlin/1.9.23 android-target-sdk/34';

/** Firebase-ID: 17 Zufallsbytes, die ersten 4 Bit = 0b0111, Base64 ohne Füllzeichen. */
export function generateFirebaseFid(): string {
  const buf = randomBytes(17);
  buf[0] = 0b01110000 | (buf[0]! & 0b00001111);
  return buf.toString('base64').replace(/=/g, '');
}

export function installationRequest(cfg: FirebaseConfig, fid: string): { url: string; init: RequestInit } {
  return {
    url: `https://firebaseinstallations.googleapis.com/v1/projects/${cfg.projectId}/installations`,
    init: {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Android-Package': cfg.androidPackageName,
        'X-Android-Cert': cfg.androidPackageCert,
        'x-firebase-client': FIREBASE_CLIENT,
        'x-firebase-client-log-type': '3',
        'x-goog-api-key': cfg.apiKey,
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 11; SM-A217F Build/RP1A.200720.012)',
      },
      body: JSON.stringify({ fid, appId: cfg.gmsAppId, authVersion: 'FIS_v2', sdkVersion: 'a:17.0.0' }),
    },
  };
}

export function parseInstallationResponse(text: string): string {
  let token: unknown;
  try {
    token = (JSON.parse(text) as { authToken?: { token?: unknown } } | null)?.authToken?.token;
  } catch {
    // unten gemeldet
  }
  if (typeof token !== 'string' || !token) throw new Error('Firebase-Installation: kein AuthToken in der Antwort');
  return token;
}

function varint(value: number): number[] {
  const out: number[] = [];
  let v = value;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

const field = (num: number, wire: number) => varint(num * 8 + wire);
const lengthDelimited = (num: number, payload: number[]) => [...field(num, 2), ...varint(payload.length), ...payload];

/**
 * Protobuf `AndroidCheckinRequest` für ein neues Gerät (Chrome-Browser, wie die Bibliothek):
 * checkin{type=3, chrome_build{platform=2, chrome_version, channel=1}}, version=3, user_serial_number=0
 */
export function checkinRequestBody(): Buffer {
  const chromeBuild = [
    ...field(1, 0),
    ...varint(2),
    ...lengthDelimited(2, [...Buffer.from('63.0.3234.0')]),
    ...field(3, 0),
    ...varint(1),
  ];
  const checkin = [...field(12, 0), ...varint(3), ...lengthDelimited(13, chromeBuild)];
  return Buffer.from([...lengthDelimited(4, checkin), ...field(14, 0), ...varint(3), ...field(22, 0), ...varint(0)]);
}

/** Liest `android_id` (Feld 7) und `security_token` (Feld 8, beide fixed64) aus `AndroidCheckinResponse`. */
export function parseCheckinResponse(buf: Uint8Array): { androidId: string; securityToken: string } {
  const data = Buffer.from(buf);
  const found = new Map<number, string>();
  let pos = 0;
  const readVarint = (): number => {
    let result = 0;
    let shift = 1;
    for (;;) {
      const byte = data[pos++];
      if (byte === undefined) throw new Error('Check-in-Antwort abgeschnitten');
      result += (byte & 0x7f) * shift;
      if (!(byte & 0x80)) return result;
      shift *= 128;
    }
  };
  while (pos < data.length) {
    const tag = readVarint();
    const num = Math.floor(tag / 8);
    const wire = tag & 7;
    if (wire === 0) readVarint();
    else if (wire === 1) {
      if (pos + 8 > data.length) throw new Error('Check-in-Antwort abgeschnitten');
      found.set(num, data.readBigUInt64LE(pos).toString());
      pos += 8;
    } else if (wire === 2) {
      const length = readVarint();
      if (pos + length > data.length) throw new Error('Check-in-Antwort abgeschnitten');
      pos += length;
    } else if (wire === 5) {
      if (pos + 4 > data.length) throw new Error('Check-in-Antwort abgeschnitten');
      pos += 4;
    } else throw new Error('Check-in-Antwort: unbekannter Feldtyp');
  }
  const androidId = found.get(7);
  const securityToken = found.get(8);
  if (!androidId || !securityToken) throw new Error('Check-in-Antwort ohne androidId/securityToken');
  return { androidId, securityToken };
}

export function registerRequest(
  cfg: FirebaseConfig,
  gcm: { androidId: string; securityToken: string },
  installationAuthToken: string,
): { url: string; init: RequestInit } {
  const form = new URLSearchParams({
    device: gcm.androidId,
    app: cfg.androidPackageName,
    cert: cfg.androidPackageCert,
    app_ver: '1',
    'X-subtype': cfg.gcmSenderId,
    'X-app_ver': '1',
    'X-osv': '29',
    'X-cliv': 'fiid-21.1.1',
    'X-gmsv': '220217001',
    'X-scope': '*',
    'X-Goog-Firebase-Installations-Auth': installationAuthToken,
    'X-gms_app_id': cfg.gmsAppId,
    'X-Firebase-Client': FIREBASE_CLIENT,
    'X-Firebase-Client-Log-Type': '1',
    'X-app_ver_name': '1',
    target_ver: '31',
    sender: cfg.gcmSenderId,
  });
  return {
    url: REGISTER_URL,
    init: {
      method: 'POST',
      headers: {
        Authorization: `AidLogin ${gcm.androidId}:${gcm.securityToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    },
  };
}

/** Antwort `token=<fcm-token>` oder `Error=<grund>`; null bei Fehler. */
export function parseRegisterResponse(text: string): string | null {
  if (text.includes('Error')) return null;
  return /^token=(.+)$/m.exec(text)?.[1]?.trim() || null;
}

async function send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (e) {
    throw new RustPlusError('UNAVAILABLE', `${host}: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Antworttexte können Geheimnisse spiegeln: nur der Statuscode wird gemeldet
  if (!res.ok) throw new RustPlusError('UNAVAILABLE', `${host}: HTTP ${res.status}`);
  return res;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

/** Registriert ein neues Gerät bei FCM; bricht mit `signal` ab (`RustPlusError('UNAVAILABLE')`). */
export async function registerFcm(cfg: FirebaseConfig, signal: AbortSignal): Promise<FcmRegistration> {
  try {
    const install = installationRequest(cfg, generateFirebaseFid());
    const installationAuthToken = parseInstallationResponse(
      await (await send(install.url, install.init, signal)).text(),
    );

    const checkin = await send(
      CHECKIN_URL,
      { method: 'POST', headers: { 'Content-Type': 'application/x-protobuf' }, body: checkinRequestBody() },
      signal,
    );
    const gcm = parseCheckinResponse(new Uint8Array(await checkin.arrayBuffer()));

    const register = registerRequest(cfg, gcm, installationAuthToken);
    for (let attempt = 0; ; attempt++) {
      const token = parseRegisterResponse(await (await send(register.url, register.init, signal)).text());
      if (token) return { gcm, fcm: { token } };
      if (attempt >= REGISTER_RETRIES) throw new Error('c2dm/register3 abgelehnt');
      await sleep(REGISTER_RETRY_DELAY_MS, signal);
    }
  } catch (e) {
    throw e instanceof RustPlusError
      ? e
      : new RustPlusError('UNAVAILABLE', `FCM-Registrierung: ${e instanceof Error ? e.message : String(e)}`);
  }
}
