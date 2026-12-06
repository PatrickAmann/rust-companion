// Echte Umsetzung von RustPlusAuth/RustPlusPush gegen Facepunch, Google (FCM) und Expo.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  RustPlusError,
  type PushCredentials,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
} from './ports.js';

const API = 'https://companion-rust.facepunch.com';
const ORIGIN = 'https://app.playrust.com';
const FACEPUNCH_HEADERS = { origin: ORIGIN };
// Statische Datei der Web-App, damit diese den Code nicht selbst einlöst
const RETURN_URL = `${ORIGIN}/assets/yandex-browser-manifest.json`;

// Öffentliche Firebase-Konfiguration der Rust+-Android-App
const FIREBASE = {
  apiKey: 'AIzaSyB5y2y-Tzqb4-I4Qnlsh_9naYv_TD8pCvY',
  projectId: 'rust-companion-app',
  gcmSenderId: '976529667804',
  gmsAppId: '1:976529667804:android:d6f1ddeb4403b338fea619',
  androidPackageName: 'com.facepunch.rust.companion',
  androidPackageCert: 'E28D05345FB78A7A1A63D70F4A302DBF426CA5AD',
};
const EXPO_PROJECT_ID = '49451aca-a822-41e6-ad59-955718d0ff9c';
const PUSH_KIND_EXPO_V2 = 3;
const TIMEOUT_MS = 20_000;

const require = createRequire(import.meta.url);
const AndroidFCM = require('@liamcottle/push-receiver/src/android/fcm') as {
  register(...args: string[]): Promise<{ gcm: { androidId: string; securityToken: string }; fcm: { token: string } }>;
};
interface PushData {
  appData?: { key: string; value: string }[];
  persistentId?: string;
}
interface PushClient {
  on(event: 'ON_DATA_RECEIVED', cb: (data: PushData) => void): void;
  connect(): Promise<void>;
  destroy(): void;
}
const PushReceiverClient = require('@liamcottle/push-receiver/src/client') as new (
  androidId: string,
  securityToken: string,
  persistentIds: string[],
) => PushClient;

/** Liest den Code aus einer Adresse mit `#code=`/`?code=`; sonst gilt die Eingabe selbst als Code. */
export function codeFromInput(input: string): string {
  const trimmed = input.trim();
  const hash = trimmed.includes('#') ? trimmed.slice(trimmed.indexOf('#') + 1) : '';
  const fromHash = new URLSearchParams(hash).get('code');
  if (fromHash) return fromHash;
  try {
    const fromQuery = new URL(trimmed).searchParams.get('code');
    if (fromQuery) return fromQuery;
  } catch {
    // keine Adresse, also der Code selbst
  }
  return trimmed;
}

/** Ablauf (ms seit Epoche) aus dem Token `base64(json).signatur`; null, wenn nicht lesbar. */
export function tokenExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new RustPlusError('UNAVAILABLE', `${host}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    // Der Antworttext kann Geheimnisse spiegeln: nur den Statuscode melden
    const code = res.status >= 400 && res.status < 500 ? 'CODE_INVALID' : 'UNAVAILABLE';
    throw new RustPlusError(code, `${host}: HTTP ${res.status}`);
  }
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    throw new RustPlusError('UNAVAILABLE', `${host}: Antwort ist kein JSON`);
  }
}

export class FacepunchAuth implements RustPlusAuth {
  loginUrl(): string {
    return `${API}/login-direct?${new URLSearchParams({ returnUrl: RETURN_URL })}`;
  }

  async exchange(input: string): Promise<{ steamId: string; token: string; expiresAt: number }> {
    const data = (await postJson(`${API}/login/exchange`, { code: codeFromInput(input) }, FACEPUNCH_HEADERS)) as Record<
      string,
      unknown
    > | null;
    const token = String(data?.token ?? data?.Token ?? '');
    const steamId = String(data?.steamId ?? data?.SteamId ?? '');
    const expiresAt = tokenExpiry(token);
    if (!token || !steamId || expiresAt === null) {
      throw new RustPlusError('UNAVAILABLE', 'login/exchange: unerwartete Antwort');
    }
    return { steamId, token, expiresAt };
  }

  async steamName(steamId: string): Promise<string | null> {
    try {
      const res = await fetch(`https://steamcommunity.com/profiles/${encodeURIComponent(steamId)}/?xml=1`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const match = /<steamID>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/steamID>/s.exec(await res.text());
      return match?.[1]?.trim() || null;
    } catch {
      return null;
    }
  }
}

interface FacepunchPushCredentials {
  androidId: string;
  securityToken: string;
  expoPushToken: string;
  deviceId: string;
}

function asCredentials(creds: PushCredentials): FacepunchPushCredentials {
  const { androidId, securityToken, expoPushToken, deviceId } = creds;
  if (![androidId, securityToken, expoPushToken, deviceId].every((v) => typeof v === 'string')) {
    throw new Error('Push-Zugangsdaten unvollständig');
  }
  return creds as unknown as FacepunchPushCredentials;
}

export class FacepunchPush implements RustPlusPush {
  async register(token: string): Promise<PushCredentials> {
    let fcm;
    try {
      fcm = await AndroidFCM.register(
        FIREBASE.apiKey,
        FIREBASE.projectId,
        FIREBASE.gcmSenderId,
        FIREBASE.gmsAppId,
        FIREBASE.androidPackageName,
        FIREBASE.androidPackageCert,
      );
    } catch (e) {
      throw new RustPlusError('UNAVAILABLE', `FCM-Registrierung: ${e instanceof Error ? e.message : String(e)}`);
    }
    const expo = (await postJson('https://exp.host/--/api/v2/push/getExpoPushToken', {
      type: 'fcm',
      deviceId: randomUUID(),
      development: false,
      appId: FIREBASE.androidPackageName,
      deviceToken: fcm.fcm.token,
      projectId: EXPO_PROJECT_ID,
    })) as { data?: { expoPushToken?: string } } | null;
    const expoPushToken = expo?.data?.expoPushToken;
    if (!expoPushToken) throw new RustPlusError('UNAVAILABLE', 'Expo: kein Push-Token in der Antwort');
    const deviceId = randomUUID();
    await postJson(
      `${API}/api/push/register`,
      { AuthToken: token, DeviceId: deviceId, PushKind: PUSH_KIND_EXPO_V2, PushToken: expoPushToken },
      FACEPUNCH_HEADERS,
    );
    return {
      androidId: String(fcm.gcm.androidId),
      securityToken: String(fcm.gcm.securityToken),
      expoPushToken,
      deviceId,
    };
  }

  async unregister(token: string, creds: PushCredentials): Promise<void> {
    await postJson(
      `${API}/api/push/unregister`,
      { AuthToken: token, DeviceId: asCredentials(creds).deviceId },
      FACEPUNCH_HEADERS,
    );
  }

  async listen(creds: PushCredentials, onPush: (p: PushNotification) => void): Promise<{ stop(): Promise<void> }> {
    const { androidId, securityToken } = asCredentials(creds);
    // Zugestellte Nachrichten merkt sich nur der Prozess; nach einem Neustart liefert Google Wiederholungen
    const persistentIds: string[] = [];
    const client = new PushReceiverClient(androidId, securityToken, persistentIds);
    client.on('ON_DATA_RECEIVED', (data) => {
      if (data.persistentId) persistentIds.push(data.persistentId);
      const app = Object.fromEntries((data.appData ?? []).map((e) => [e.key, e.value]));
      let body: Record<string, unknown> = {};
      try {
        body = app.body ? (JSON.parse(app.body) as Record<string, unknown>) : {};
      } catch {
        // Rohdaten ohne lesbaren body weiterreichen
      }
      onPush({ channel: app.channelId ?? '', title: app.title ?? '', message: app.message ?? '', body });
    });
    await client.connect();
    return {
      stop: async () => {
        client.destroy();
      },
    };
  }
}
